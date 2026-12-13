import 'server-only'
import { cookies } from 'next/headers'
import type { AgentRun, CreateRunInput, UpdateRunInput } from '@/lib/shared/runs'
import { MOCK_USER_COOKIE, getMode, mockApiUrl } from './mode'
import { createUserClient } from './supabase'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

export interface RunsBackend {
  create(input: CreateRunInput): Promise<AgentRun>
  get(id: string): Promise<AgentRun>
  update(id: string, patch: UpdateRunInput): Promise<AgentRun>
  stop(id: string): Promise<AgentRun>
  remove(id: string): Promise<void>
}

const toColumns = (patch: UpdateRunInput) => ({
  ...(patch.stepIntervalMs !== undefined ? { step_interval_ms: patch.stepIntervalMs } : {}),
  ...(patch.persist !== undefined ? { persist: patch.persist } : {}),
  ...(patch.ttlSeconds !== undefined ? { ttl_seconds: patch.ttlSeconds } : {}),
})

async function supabaseBackend(): Promise<RunsBackend> {
  const db = await createUserClient()
  const { data, error } = await db.auth.getUser()
  if (error || !data.user) throw new ApiError(401, 'Not signed in')

  const one = async (query: PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>) => {
    const { data: row, error: queryError } = await query
    if (queryError) {
      if (queryError.message.includes('active run limit')) throw new ApiError(429, 'You already have 3 active runs')
      console.error('[runs] query failed:', queryError.code, queryError.message)
      throw new ApiError(500, 'Database request failed')
    }
    if (!row) throw new ApiError(404, 'Run not found')
    return row as AgentRun
  }

  return {
    create: (input) =>
      one(
        db
          .from('agent_runs')
          .insert({
            task: input.task,
            mode: input.mode,
            step_interval_ms: input.stepIntervalMs,
            persist: input.persist,
            ttl_seconds: input.ttlSeconds,
          })
          .select()
          .maybeSingle()
      ),
    get: (id) => one(db.from('agent_runs').select().eq('id', id).maybeSingle()),
    update: (id, patch) => one(db.from('agent_runs').update(toColumns(patch)).eq('id', id).select().maybeSingle()),
    stop: (id) => one(db.from('agent_runs').update({ stop_requested: true }).eq('id', id).select().maybeSingle()),
    remove: async (id) => {
      // Ask the worker to stop first; the row (not Realtime's stored messages) is then deleted.
      await db.from('agent_runs').update({ stop_requested: true }).eq('id', id)
      const { error: deleteError } = await db.from('agent_runs').delete().eq('id', id)
      if (deleteError) throw new ApiError(500, 'Database request failed')
    },
  }
}

async function mockBackend(): Promise<RunsBackend> {
  const userId = (await cookies()).get(MOCK_USER_COOKIE)?.value
  if (!userId) throw new ApiError(401, 'Not signed in')

  const call = async (path: string, method: string, body?: unknown) => {
    let res: Response
    try {
      res = await fetch(`${mockApiUrl()}/mock/runs${path}`, {
        method,
        headers: { 'x-mock-user': userId, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      })
    } catch {
      throw new ApiError(503, 'The agent worker is not running. Start it with `npm run worker`.')
    }
    const json = (await res.json().catch(() => ({}))) as { run?: AgentRun; error?: string }
    if (!res.ok) throw new ApiError(res.status, json.error ?? 'Request failed')
    return json
  }

  return {
    create: async (input) => (await call('', 'POST', input)).run!,
    get: async (id) => (await call(`/${id}`, 'GET')).run!,
    update: async (id, patch) => (await call(`/${id}`, 'PATCH', patch)).run!,
    stop: async (id) => (await call(`/${id}/stop`, 'POST')).run!,
    remove: async (id) => void (await call(`/${id}`, 'DELETE')),
  }
}

export const getRunsBackend = (): Promise<RunsBackend> =>
  getMode() === 'supabase' ? supabaseBackend() : mockBackend()
