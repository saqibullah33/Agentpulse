/**
 * MOCK run API — the in-memory counterpart of the `agent_runs` table and its
 * RLS policies. Only reachable from the Next.js server in mock mode.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRunSchema, runIdSchema, updateRunSchema } from '../../src/lib/shared/runs'
import type { MemoryRunStore } from '../store'
import type { MockAuthorizer, MockIdentity } from './realtime-server'

export const MOCK_USER_PREFIX = 'mock-user:'

export function createMockAuthorizer(store: MemoryRunStore, serviceKey: string): MockAuthorizer {
  const owns = (identity: MockIdentity, topic: string) => {
    const match = /^agent-run:([0-9a-f-]{36})(:telemetry)?$/.exec(topic)
    return !!match && identity.userId !== null && store.ownerOf(match[1]) === identity.userId
  }
  return {
    identify(token) {
      if (!token) return null
      if (token === serviceKey) return { role: 'service', userId: null }
      if (token.startsWith(MOCK_USER_PREFIX)) return { role: 'user', userId: token.slice(MOCK_USER_PREFIX.length) }
      return null
    },
    canRead: (identity, topic) => identity.role === 'service' || owns(identity, topic),
    canBroadcast: (identity, topic) =>
      identity.role === 'service' || (!topic.endsWith(':telemetry') && owns(identity, topic)),
    // Mirrors the SQL: no persistence policy exists for end users.
    canPersist: (identity) => identity.role === 'service',
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 16_384) throw new Error('payload too large')
    chunks.push(chunk as Buffer)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export function createMockApi(store: MemoryRunStore, onDelete: (runId: string) => void) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/mock/runs')) return false
    const userId = req.headers['x-mock-user']
    if (typeof userId !== 'string' || !runIdSchema.safeParse(userId).success) {
      send(res, 401, { error: 'Not signed in' })
      return true
    }
    const [, , , id, action] = url.pathname.split('/')

    try {
      if (!id) {
        if (req.method === 'GET') return send(res, 200, { runs: store.listFor(userId) }), true
        if (req.method === 'POST') {
          const input = createRunSchema.parse(await readJson(req))
          const run = store.create(userId, {
            task: input.task,
            mode: input.mode,
            step_interval_ms: input.stepIntervalMs,
            persist: input.persist,
            ttl_seconds: input.ttlSeconds,
          })
          return send(res, 201, { run }), true
        }
        return send(res, 405, { error: 'Method not allowed' }), true
      }

      const run = await store.get(id)
      // Same answer for "missing" and "not yours", like RLS.
      if (!run || run.owner_id !== userId) return send(res, 404, { error: 'Run not found' }), true

      if (action === 'stop' && req.method === 'POST') {
        await store.update(id, { stop_requested: true })
        return send(res, 200, { run: await store.get(id) }), true
      }
      if (!action && req.method === 'GET') return send(res, 200, { run }), true
      if (!action && req.method === 'PATCH') {
        const input = updateRunSchema.parse(await readJson(req))
        await store.update(id, {
          ...(input.stepIntervalMs !== undefined ? { step_interval_ms: input.stepIntervalMs } : {}),
          ...(input.persist !== undefined ? { persist: input.persist } : {}),
          ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
        })
        return send(res, 200, { run: await store.get(id) }), true
      }
      if (!action && req.method === 'DELETE') {
        await store.update(id, { stop_requested: true })
        store.delete(id)
        onDelete(id)
        return send(res, 200, { ok: true }), true
      }
      return send(res, 405, { error: 'Method not allowed' }), true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Bad request'
      const status = message === 'active run limit reached' ? 429 : 400
      return send(res, status, { error: status === 429 ? 'You already have 3 active runs' : 'Invalid request' }), true
    }
  }
}
