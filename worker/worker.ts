import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { RealtimeClient } from '@supabase/realtime-js'
import { createClient } from '@supabase/supabase-js'
import WebSocket from 'ws'
import { runTopic, telemetryTopic } from '../src/lib/shared/events'
import type { WorkerConfig } from './config'
import { createMockApi, createMockAuthorizer } from './mock/api'
import { MockRealtimeServer } from './mock/realtime-server'
import { executeRun } from './runner'
import { MemoryRunStore, SupabaseRunStore, type RunStore } from './store'

export interface RunningWorker {
  mode: WorkerConfig['mode']
  port: number
  workerId: string
  stop(): Promise<void>
}

/**
 * Starts the agent worker.
 *  - supabase mode: polls `agent_runs` with the service role and publishes to Supabase Realtime.
 *  - mock mode: hosts the mock Realtime server + mock run API in this process and publishes to it.
 */
export async function startWorker(config: WorkerConfig, log: (m: string) => void = console.log): Promise<RunningWorker> {
  const workerId = `worker-${randomUUID().slice(0, 8)}`
  let store: RunStore
  let realtime: RealtimeClient
  let mockRealtime: MockRealtimeServer | null = null
  let mockApi: ReturnType<typeof createMockApi> | null = null

  const server: Server = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, mode: config.mode, workerId, activeRuns: active.size }))
      return
    }
    if (mockApi && (await mockApi(req, res))) return
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
  })
  const active = new Set<string>()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : config.port

  if (config.mode === 'supabase') {
    const db = createClient(config.supabaseUrl!, config.serviceRoleKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { transport: WebSocket as never },
    })
    store = new SupabaseRunStore(db)
    realtime = db.realtime
  } else {
    const serviceKey = `mock-service-${randomBytes(18).toString('hex')}`
    const memory = new MemoryRunStore()
    mockRealtime = new MockRealtimeServer(createMockAuthorizer(memory, serviceKey))
    mockRealtime.attach(server)
    mockApi = createMockApi(memory, (runId) => {
      mockRealtime?.purgeTopic(runTopic(runId))
      mockRealtime?.purgeTopic(telemetryTopic(runId))
    })
    store = memory
    realtime = new RealtimeClient(`ws://127.0.0.1:${port}/realtime/v1`, {
      params: { apikey: serviceKey },
      transport: WebSocket as never,
    })
  }

  let stopped = false
  let failures = 0
  const tick = async () => {
    if (stopped) return
    try {
      while (active.size < config.maxConcurrentRuns) {
        const run = await store.claimNext(workerId)
        if (!run) break
        active.add(run.id)
        log(`[${workerId}] claimed run ${run.id} (${run.mode})`)
        void executeRun(run, {
          store,
          realtime,
          workerId,
          openai: { apiKey: config.openaiApiKey, model: config.openaiModel },
          log: (m) => log(`[${workerId}] ${m}`),
        })
          .then((status) => log(`[${workerId}] run ${run.id} finished: ${status}`))
          .finally(() => active.delete(run.id))
      }
      failures = 0
    } catch (error) {
      failures++
      if (failures === 1 || failures % 30 === 0) {
        log(`[${workerId}] queue poll failed: ${error instanceof Error ? error.message : error}`)
      }
    }
  }
  const timer = setInterval(tick, config.pollIntervalMs)
  void tick()

  log(
    config.mode === 'supabase'
      ? `[${workerId}] SUPABASE mode — publishing to ${config.supabaseUrl} (health on :${port})`
      : `[${workerId}] MOCK mode — no Supabase credentials found. Mock Realtime + run API on :${port}`
  )

  return {
    mode: config.mode,
    port,
    workerId,
    async stop() {
      stopped = true
      clearInterval(timer)
      await realtime.disconnect()
      mockRealtime?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
