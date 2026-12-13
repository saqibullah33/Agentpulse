import { defineConfig, devices } from '@playwright/test'

/**
 * Two targets, never mixed:
 *   npm run test:e2e           app + worker in MOCK mode (no Supabase needed)
 *   npm run test:e2e:supabase  app + worker against the Supabase project in .env.local (local stack or hosted)
 */
const target = process.env.E2E_TARGET === 'supabase' ? 'supabase' : 'mock'
const webPort = target === 'mock' ? 3100 : 3200
const workerPort = target === 'mock' ? 54410 : 54420
const env: Record<string, string> =
  target === 'mock'
    ? { AGENTPULSE_MODE: 'mock', MOCK_API_URL: `http://127.0.0.1:${workerPort}`, WORKER_PORT: String(workerPort) }
    : { WORKER_PORT: String(workerPort) }

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 1000 },
  },
  projects: [{ name: target, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } }],
  webServer: [
    {
      command: 'npx tsx worker/index.ts',
      url: `http://127.0.0.1:${workerPort}/health`,
      env,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx next dev --port ${webPort}`,
      url: `http://localhost:${webPort}/api/config`,
      env,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
})
