import { randomUUID } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse, connection } from 'next/server'
import { MOCK_USER_COOKIE, env, getMode, mockApiUrl, supabasePublishableKey, supabaseUrl } from '@/lib/server/mode'

export interface PublicConfig {
  mode: 'supabase' | 'mock'
  /** Supabase project URL for the browser Auth client; null in mock mode. */
  supabaseUrl: string | null
  realtimeUrl: string
  apikey: string
  /** Mock mode only: an opaque mock identity. Supabase mode uses the Auth session instead. */
  mockToken: string | null
  openaiConfigured: boolean
  workerReachable: boolean | null
}

/** Runtime configuration for the browser. Only values that are safe to publish. */
export async function GET(request: Request) {
  // Always answer from the runtime environment, never from a build-time prerender.
  await connection()
  const mode = getMode()
  const openaiConfigured = Boolean(env('OPENAI_API_KEY'))

  if (mode === 'supabase') {
    const config: PublicConfig = {
      mode,
      supabaseUrl: supabaseUrl()!,
      realtimeUrl: supabaseUrl()!.replace(/^http/, 'ws') + '/realtime/v1',
      apikey: supabasePublishableKey()!,
      mockToken: null,
      openaiConfigured,
      workerReachable: null,
    }
    return NextResponse.json(config)
  }

  const cookieStore = await cookies()
  let userId = cookieStore.get(MOCK_USER_COOKIE)?.value
  if (!userId) {
    userId = randomUUID()
    cookieStore.set(MOCK_USER_COOKIE, userId, { httpOnly: true, sameSite: 'lax', path: '/' })
  }
  const workerReachable = await fetch(`${mockApiUrl()}/health`, { cache: 'no-store' })
    .then((r) => r.ok)
    .catch(() => false)

  // The mock Realtime server listens on the worker's port, on the host the browser used for this page.
  const hostHeader = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? 'localhost'
  const pageHost = new URL(`http://${hostHeader.split(',')[0].trim()}`).hostname
  const publicUrl =
    env('NEXT_PUBLIC_MOCK_REALTIME_URL') ||
    `ws://${pageHost}:${new URL(mockApiUrl()).port || 54400}/realtime/v1`
  const config: PublicConfig = {
    mode,
    supabaseUrl: null,
    realtimeUrl: publicUrl,
    apikey: 'mock-publishable-key',
    mockToken: `mock-user:${userId}`,
    openaiConfigured,
    workerReachable,
  }
  return NextResponse.json(config)
}
