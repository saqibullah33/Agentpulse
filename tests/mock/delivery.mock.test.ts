import { describe } from 'vitest'
import { startMockEnv } from '../helpers/env'
import { deliveryScenarios } from '../helpers/scenarios'

// MOCK: these run against worker/mock/realtime-server.ts, not Supabase.
describe('delivery scenarios [MOCK Realtime server]', () => {
  deliveryScenarios(startMockEnv)
})
