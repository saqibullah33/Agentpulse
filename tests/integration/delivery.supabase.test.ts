import { describe } from 'vitest'
import { startSupabaseEnv, supabaseEnvAvailable } from '../helpers/env'
import { deliveryScenarios } from '../helpers/scenarios'

// REAL: these run against the Supabase project in the environment (local stack or hosted).
describe.skipIf(!supabaseEnvAvailable())('delivery scenarios [REAL Supabase Realtime]', () => {
  deliveryScenarios(startSupabaseEnv)
})
