'use client'

import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

/** Called once with the runtime config from /api/config (publishable key only). */
export function configureBrowserSupabase(url: string, publishableKey: string): SupabaseClient {
  client ??= createBrowserClient(url, publishableKey)
  return client
}

/** Browser Supabase client. Null in mock mode or before configuration. */
export const getBrowserSupabase = (): SupabaseClient | null => client
