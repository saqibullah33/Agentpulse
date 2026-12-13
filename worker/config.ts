export type RuntimeMode = 'supabase' | 'mock'

export interface WorkerConfig {
  mode: RuntimeMode
  supabaseUrl: string | undefined
  serviceRoleKey: string | undefined
  openaiApiKey: string | undefined
  openaiModel: string
  port: number
  pollIntervalMs: number
  maxConcurrentRuns: number
}

export const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini'
export const DEFAULT_MOCK_PORT = 54400

export function loadConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || undefined
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || undefined
  const forcedMock = env.AGENTPULSE_MODE === 'mock'
  const mode: RuntimeMode = !forcedMock && supabaseUrl && serviceRoleKey ? 'supabase' : 'mock'
  return {
    mode,
    supabaseUrl,
    serviceRoleKey,
    openaiApiKey: env.OPENAI_API_KEY || undefined,
    openaiModel: env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
    port: Number(env.WORKER_PORT || env.PORT || DEFAULT_MOCK_PORT),
    pollIntervalMs: Number(env.WORKER_POLL_INTERVAL_MS || 1000),
    maxConcurrentRuns: Number(env.WORKER_MAX_CONCURRENT_RUNS || 4),
  }
}
