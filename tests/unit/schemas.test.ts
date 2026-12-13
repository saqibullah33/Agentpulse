import { describe, expect, it } from 'vitest'
import { agentEventSchema, runTopic, telemetryTopic } from '@/lib/shared/events'
import { createRunSchema, isActive, runIdSchema, updateRunSchema } from '@/lib/shared/runs'
import { loadConfig } from '../../worker/config'

describe('run input validation', () => {
  it('applies defaults', () => {
    expect(createRunSchema.parse({ task: '  Research replay  ' })).toEqual({
      task: 'Research replay',
      mode: 'simulated',
      stepIntervalMs: 2000,
      persist: true,
      ttlSeconds: null,
    })
  })

  it.each([
    [{ task: 'ab' }],
    [{ task: 'x'.repeat(501) }],
    [{ task: 'valid task', mode: 'gpt' }],
    [{ task: 'valid task', stepIntervalMs: 249 }],
    [{ task: 'valid task', stepIntervalMs: 15001 }],
    [{ task: 'valid task', ttlSeconds: 0 }],
    [{ task: 'valid task', ttlSeconds: 259201 }],
    [{ task: 'valid task', ttlSeconds: 1.5 }],
    [{ task: 'valid task', owner_id: 'someone-else' }],
    [{ task: 'valid task', status: 'completed' }],
  ])('rejects %j', (input) => {
    expect(createRunSchema.safeParse(input).success).toBe(false)
  })

  it('accepts the TTL bounds Supabase documents', () => {
    expect(createRunSchema.safeParse({ task: 'valid task', ttlSeconds: 1 }).success).toBe(true)
    expect(createRunSchema.safeParse({ task: 'valid task', ttlSeconds: 259200 }).success).toBe(true)
  })

  it('only lets live settings be patched', () => {
    expect(updateRunSchema.safeParse({ stepIntervalMs: 500 }).success).toBe(true)
    expect(updateRunSchema.safeParse({ ttlSeconds: null }).success).toBe(true)
    expect(updateRunSchema.safeParse({}).success).toBe(false)
    expect(updateRunSchema.safeParse({ status: 'completed' }).success).toBe(false)
    expect(updateRunSchema.safeParse({ task: 'new task' }).success).toBe(false)
  })

  it('validates run ids', () => {
    expect(runIdSchema.safeParse('00000000-0000-4000-8000-000000000000').success).toBe(true)
    expect(runIdSchema.safeParse("1' or '1'='1").success).toBe(false)
  })

  it('knows which statuses are active', () => {
    expect(['queued', 'running', 'completed', 'failed', 'cancelled'].map((s) => isActive(s as never))).toEqual([true, true, false, false, false])
  })
})

describe('events', () => {
  it('derives topics from the run id', () => {
    expect(runTopic('abc')).toBe('agent-run:abc')
    expect(telemetryTopic('abc')).toBe('agent-run:abc:telemetry')
  })

  it('rejects malformed events', () => {
    const valid = {
      id: 'e1', runId: 'r', seq: 1, type: 'task.completed', title: 'done', ts: 1, totalSteps: null, final: true,
      persist: { requested: true, ttl: null },
    }
    expect(agentEventSchema.safeParse(valid).success).toBe(true)
    expect(agentEventSchema.safeParse({ ...valid, seq: 0 }).success).toBe(false)
    expect(agentEventSchema.safeParse({ ...valid, type: 'nope' }).success).toBe(false)
    expect(agentEventSchema.safeParse({ ...valid, id: '' }).success).toBe(false)
  })
})

describe('worker config', () => {
  const supabase = { NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'key' }

  it('falls back to mock mode when credentials are missing', () => {
    expect(loadConfig({}).mode).toBe('mock')
    expect(loadConfig({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }).mode).toBe('mock')
    expect(loadConfig({ SUPABASE_SERVICE_ROLE_KEY: 'key' }).mode).toBe('mock')
    expect(loadConfig({ ...supabase, SUPABASE_SERVICE_ROLE_KEY: '' }).mode).toBe('mock')
  })

  it('uses Supabase when both are set, unless mock is forced', () => {
    expect(loadConfig(supabase).mode).toBe('supabase')
    expect(loadConfig({ ...supabase, AGENTPULSE_MODE: 'mock' }).mode).toBe('mock')
  })

  it('treats the OpenAI key as optional', () => {
    expect(loadConfig(supabase).openaiApiKey).toBeUndefined()
    expect(loadConfig({ ...supabase, OPENAI_API_KEY: 'sk', OPENAI_MODEL: 'm' })).toMatchObject({ openaiApiKey: 'sk', openaiModel: 'm' })
  })
})
