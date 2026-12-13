import 'server-only'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { supabasePublishableKey, supabaseUrl } from './mode'

/** A Supabase client acting as the signed-in user. Every query goes through RLS. */
export async function createUserClient() {
  const cookieStore = await cookies()
  return createServerClient(
    supabaseUrl()!,
    supabasePublishableKey()!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (toSet) => {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options)
        },
      },
    }
  )
}
