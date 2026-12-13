import { createClient } from '@supabase/supabase-js'
import WebSocket from 'ws'
import type { AgentRun, CreateRunInput, UpdateRunInput } from '../../src/lib/shared/runs'
import { Viewer, type LogEntry, type ViewerKind, type ViewerSnapshot } from '../../src/lib/realtime/viewer'
import { runTopic } from '../../src/lib/shared/events'
import { MOCK_USER_PREFIX } from '../../worker/mock/api'
import { loadConfig } from '../../worker/config'
import { startWorker, type RunningWorker } from '../../worker/worker'
import { randomUUID } from 'node:crypto'

export interface TestUser {
  token: string
  createRun(input?: Partial<CreateRunInput>): Promise<AgentRun>
  getRun(id: string): Promise<AgentRun>
  updateRun(id: string, patch: UpdateRunInput): Promise<void>
  stopRun(id: string): Promise<void>
}

export interface TestEnv {
  label: string
  realtimeUrl: string
  apikey: string
  worker: RunningWorker
  newUser(): Promise<TestUser>
  close(): Promise<void>
}

const quiet = () => undefined

export async function startMockEnv(): Promise<TestEnv> {
  const worker = await startWorker(
    { ...loadConfig({ AGENTPULSE_MODE: 'mock' }), port: 0, pollIntervalMs: 100 },
    quiet
  )
  const base = `http://127.0.0.1:${worker.port}/mock/runs`
  return {
    label: 'mock',
    realtimeUrl: `ws://127.0.0.1:${worker.port}/realtime/v1`,
    apikey: 'mock-publishable-key',
    worker,
    async newUser() {
      const id = randomUUID()
      const call = async (path: string, method: string, body?: unknown) => {
        const res = await fetch(base + path, {
          method,
          headers: { 'x-mock-user': id, 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error)
        return json
      }
      return {
        token: MOCK_USER_PREFIX + id,
        createRun: async (input) => (await call('', 'POST', { task: 'Test task', stepIntervalMs: 250, ...input })).run,
        getRun: async (runId) => (await call(`/${runId}`, 'GET')).run,
        updateRun: async (runId, patch) => void (await call(`/${runId}`, 'PATCH', patch)),
        stopRun: async (runId) => void (await call(`/${runId}/stop`, 'POST')),
      }
    },
    close: () => worker.stop(),
  }
}

export function supabaseEnvAvailable(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
      process.env.SUPABASE_SERVICE_ROLE_KEY
  )
}

export async function startSupabaseEnv(): Promise<TestEnv> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!
  const worker = await startWorker({ ...loadConfig(process.env), port: 0, pollIntervalMs: 200 }, quiet)
  return {
    label: 'supabase',
    realtimeUrl: url.replace(/^http/, 'ws') + '/realtime/v1',
    apikey: publishable,
    worker,
    async newUser() {
      const db = createClient(url, publishable, { auth: { persistSession: false } })
      const { data, error } = await db.auth.signInAnonymously()
      if (error || !data.session) throw new Error(`anonymous sign-in failed: ${error?.message}`)
      const must = <T>(r: { data: T; error: { message: string } | null }) => {
        if (r.error) throw new Error(r.error.message)
        return r.data
      }
      return {
        token: data.session.access_token,
        createRun: async (input) =>
          must(
            await db
              .from('agent_runs')
              .insert({
                task: input?.task ?? 'Test task',
                mode: input?.mode ?? 'simulated',
                step_interval_ms: input?.stepIntervalMs ?? 250,
                persist: input?.persist ?? true,
                ttl_seconds: input?.ttlSeconds ?? null,
              })
              .select()
              .single()
          ) as AgentRun,
        getRun: async (id) => must(await db.from('agent_runs').select().eq('id', id).single()) as AgentRun,
        updateRun: async (id, patch) => {
          must(
            await db
              .from('agent_runs')
              .update({
                ...(patch.stepIntervalMs !== undefined ? { step_interval_ms: patch.stepIntervalMs } : {}),
                ...(patch.persist !== undefined ? { persist: patch.persist } : {}),
                ...(patch.ttlSeconds !== undefined ? { ttl_seconds: patch.ttlSeconds } : {}),
              })
              .eq('id', id)
          )
        },
        stopRun: async (id) => {
          must(await db.from('agent_runs').update({ stop_requested: true }).eq('id', id))
        },
      }
    },
    close: () => worker.stop(),
  }
}

export interface TestViewer {
  viewer: Viewer
  logs: LogEntry[]
  snap(): ViewerSnapshot
  seqs(): string[]
}

export function makeViewer(
  env: TestEnv,
  user: TestUser,
  runId: string,
  kind: ViewerKind,
  extra: { replaySince?: number; replayLimit?: number; name?: string } = {}
): TestViewer {
  const logs: LogEntry[] = []
  const viewer = new Viewer({
    name: extra.name ?? kind,
    kind,
    realtimeUrl: env.realtimeUrl,
    apikey: env.apikey,
    getAccessToken: async () => user.token,
    topic: runTopic(runId),
    replaySince: extra.replaySince,
    replayLimit: extra.replayLimit,
    WebSocketImpl: WebSocket as never,
    onLog: (e) => logs.push(e),
  })
  return {
    viewer,
    logs,
    snap: () => viewer.snapshot(),
    /** e.g. ['1', '2', '3R', '4R', '5'] — R marks meta.replayed. */
    seqs: () => viewer.snapshot().events.map((d) => `${d.event.seq}${d.replayed ? 'R' : ''}`),
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(40)
  }
  throw new Error(`timed out waiting for: ${what}`)
}
