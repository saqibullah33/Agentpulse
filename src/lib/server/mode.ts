import 'server-only'

export type AppMode = 'supabase' | 'mock'

/**
 * Read configuration at request time. Next.js inlines literal
 * `process.env.NEXT_PUBLIC_*` references at build time; a computed lookup is not
 * inlined, so one built image works with whatever environment it is started in.
 */
export const env = (name: string): string | undefined => process.env[name] || undefined

export const supabaseUrl = () => env('NEXT_PUBLIC_SUPABASE_URL')
export const supabasePublishableKey = () => env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')

export function getMode(): AppMode {
  if (env('AGENTPULSE_MODE') === 'mock') return 'mock'
  return supabaseUrl() && supabasePublishableKey() ? 'supabase' : 'mock'
}

/** Where the Next.js server reaches the worker's mock API (mock mode only). */
export const mockApiUrl = () => env('MOCK_API_URL') || 'http://127.0.0.1:54400'

export const MOCK_USER_COOKIE = 'ap_mock_user'
