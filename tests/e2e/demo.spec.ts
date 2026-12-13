import { expect, test, type Page, type WebSocket } from '@playwright/test'

/**
 * End-to-end through the real UI. The same spec runs against the mock target
 * and the Supabase target; the project name says which one a result is about.
 */

const num = async (page: Page, testId: string) => Number((await page.getByTestId(testId).innerText()).split('/')[0].trim())

async function open(page: Page) {
  const sockets: { ws: WebSocket; closed: boolean }[] = []
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/realtime/v1/websocket')) return
    const entry = { ws, closed: false }
    sockets.push(entry)
    ws.on('close', () => (entry.closed = true))
  })
  await page.goto('/')
  const guest = page.getByRole('button', { name: 'Continue as guest' })
  const controls = page.getByRole('button', { name: 'Start agent' })
  await expect(guest.or(controls)).toBeVisible()
  if (await guest.isVisible()) await guest.click()
  await expect(controls).toBeVisible()
  return { openSockets: () => sockets.filter((s) => !s.closed).length, sockets }
}

async function setSpeed(page: Page, stepsFromFastest: number) {
  const slider = page.getByRole('slider', { name: 'Agent step interval' })
  await slider.focus()
  await page.keyboard.press('Home')
  for (let i = 0; i < stepsFromFastest; i++) await page.keyboard.press('ArrowRight')
}

test.beforeEach(async ({ page }, testInfo) => {
  const badge = page.getByTestId('mode-badge')
  await page.goto('/')
  await expect(badge).toContainText(testInfo.project.name === 'mock' ? 'MOCK MODE' : 'Connected to Supabase Realtime')
})

test('closed WebSocket: standard Broadcast loses the gap, Replay recovers it', async ({ page }) => {
  const { openSockets } = await open(page)
  await setSpeed(page, 3) // 1 s per step

  await page.getByRole('button', { name: 'Start agent' }).click()
  await expect(page.getByTestId('viewer-standard')).toHaveAttribute('data-connection', 'live')
  await expect(page.getByTestId('viewer-replay')).toHaveAttribute('data-connection', 'live')
  // Two viewer sockets + one control socket for publisher counters.
  await expect.poll(openSockets).toBe(3)

  await expect.poll(() => num(page, 'viewer-standard-live')).toBeGreaterThanOrEqual(3)
  await expect.poll(() => num(page, 'viewer-replay-live')).toBeGreaterThanOrEqual(3)

  await page.getByRole('button', { name: 'Disconnect both' }).click()
  await expect(page.getByTestId('viewer-standard-status')).toContainText('WebSocket closed')
  await expect(page.getByTestId('viewer-replay-status')).toContainText('WebSocket closed')
  // The browser really closed both viewer sockets; only the control socket remains.
  await expect.poll(openSockets).toBe(1)

  const liveAtDisconnect = await num(page, 'viewer-standard-live')
  const publishedAtDisconnect = await num(page, 'published-count')
  // The agent keeps going with nobody watching.
  await expect.poll(() => num(page, 'published-count'), { timeout: 30_000 }).toBeGreaterThanOrEqual(publishedAtDisconnect + 4)
  expect(await num(page, 'viewer-standard-live')).toBe(liveAtDisconnect)
  expect(await num(page, 'viewer-replay-live')).toBe(liveAtDisconnect)
  expect(await num(page, 'viewer-replay-replayed')).toBe(0)

  await page.getByRole('button', { name: 'Reconnect both' }).click()
  await expect(page.getByTestId('viewer-standard')).toHaveAttribute('data-connection', 'live')
  await expect(page.getByTestId('viewer-replay')).toHaveAttribute('data-connection', 'live')
  await expect(page.getByTestId('run-status')).toHaveText('completed', { timeout: 60_000 })
  await expect.poll(() => num(page, 'viewer-replay-missed')).toBe(0)

  // Standard: permanent gap, nothing replayed.
  expect(await num(page, 'viewer-standard-missed')).toBeGreaterThanOrEqual(4)
  expect(await num(page, 'viewer-standard-replayed')).toBe(0)
  await expect(page.getByTestId('viewer-standard-missed-row').first()).toBeVisible()
  // Replay: gap filled by messages flagged by the server.
  expect(await num(page, 'viewer-replay-replayed')).toBeGreaterThanOrEqual(4)
  await expect(page.getByTestId('viewer-replay-recovery')).toHaveText('100%')
  await expect(page.getByTestId('viewer-replay').locator('[data-delivery="replayed"]').first()).toBeVisible()
  expect(await page.getByTestId('viewer-standard').locator('[data-delivery="replayed"]').count()).toBe(0)
  // Both went back to live delivery after reconnecting.
  expect(await num(page, 'viewer-standard-live')).toBeGreaterThan(liveAtDisconnect)
  expect(await num(page, 'viewer-replay-live')).toBeGreaterThan(liveAtDisconnect)
  await expect(page.getByTestId('verdict')).toBeVisible()
  expect(await num(page, 'verdict-replay-missed')).toBe(0)

  // Inspector: socket lifecycle and the raw replay metadata.
  const entries = page.getByTestId('inspector-entry')
  await expect(entries.and(page.locator('[data-kind="ws_close"]')).first()).toBeAttached()
  await expect(entries.and(page.locator('[data-kind="channel_rejoined"]')).first()).toBeAttached()
  await expect(entries.and(page.locator('[data-kind="persist_ack"][data-source="publisher"]')).first()).toBeAttached()
  const replayEntry = entries.and(page.locator('[data-kind="replay_received"]')).first()
  await replayEntry.locator('button').first().click()
  await expect(replayEntry.locator('pre')).toContainText('"replayed": true')
  await expect(page.getByRole('region', { name: 'Final report' })).toContainText('simulated agent')
})

test('guided demo runs the whole comparison unattended', async ({ page }) => {
  await open(page)
  await setSpeed(page, 1)
  await page.getByRole('button', { name: 'Guided demo' }).click()
  await expect(page.getByTestId('guide')).toHaveAttribute('data-step', '3', { timeout: 30_000 })
  await expect(page.getByTestId('viewer-replay-status')).toContainText('WebSocket closed')
  await expect(page.getByTestId('guide')).toHaveAttribute('data-step', '6', { timeout: 90_000 })
  expect(await num(page, 'verdict-standard-missed')).toBeGreaterThanOrEqual(5)
  expect(await num(page, 'verdict-replay-missed')).toBe(0)
  expect(await num(page, 'verdict-replay-recovered')).toBeGreaterThanOrEqual(5)
})

test('simulated network failure: sockets drop uncleanly and the SDK reconnects by itself', async ({ page }) => {
  await open(page)
  await setSpeed(page, 2)
  await page.getByRole('button', { name: 'Start agent' }).click()
  await expect.poll(() => num(page, 'viewer-replay-live')).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', { name: /Simulate network failure/ }).click()
  await expect(page.getByTestId('viewer-standard')).not.toHaveAttribute('data-connection', 'live')
  await expect(page.getByTestId('run-status')).toHaveText('completed', { timeout: 60_000 })
  await expect(page.getByTestId('viewer-replay')).toHaveAttribute('data-connection', 'live')
  await expect.poll(() => num(page, 'viewer-replay-missed')).toBe(0)
  expect(await num(page, 'viewer-replay-replayed')).toBeGreaterThanOrEqual(3)
  expect(await num(page, 'viewer-standard-missed')).toBeGreaterThanOrEqual(3)
  await expect(page.locator('[data-testid="inspector-entry"][data-kind="ws_error"]').first()).toBeAttached()
})

test('late joiner and persistence authorization', async ({ page }) => {
  await open(page)
  await setSpeed(page, 0)
  await page.getByRole('button', { name: 'Start agent' }).click()
  await expect(page.getByTestId('viewer-replay')).toHaveAttribute('data-connection', 'live')

  // A viewer may broadcast, but may not persist.
  await page.getByRole('button', { name: 'Send broadcast', exact: true }).click()
  await expect(page.getByTestId('ping-plain')).toHaveText('ok')
  await page.getByRole('button', { name: 'Send with persist: true' }).click()
  await expect(page.getByTestId('ping-persist')).toHaveText('persistence_unauthorized')

  await expect(page.getByTestId('run-status')).toHaveText('completed', { timeout: 60_000 })

  await page.getByRole('button', { name: 'Join late with Replay' }).click()
  await expect.poll(() => num(page, 'viewer-late-replayed')).toBe(14)
  expect(await num(page, 'viewer-late-live')).toBe(0)

  await page.getByRole('button', { name: 'Join late without Replay' }).click()
  await expect(page.getByTestId('viewer-late')).toHaveAttribute('data-connection', 'live')
  await page.waitForTimeout(1500)
  expect(await num(page, 'viewer-late-replayed')).toBe(0)
  expect(await num(page, 'viewer-late-missed')).toBe(14)
})

test('API validates input and requires a signed-in user', async ({ page, playwright, baseURL }) => {
  await open(page)
  const bad = await page.request.post('/api/runs', { data: { task: 'x', stepIntervalMs: 5 } })
  expect(bad.status()).toBe(400)
  const unknownField = await page.request.post('/api/runs', { data: { task: 'A valid task', owner_id: 'someone-else' } })
  expect(unknownField.status()).toBe(400)
  const missing = await page.request.get('/api/runs/00000000-0000-4000-8000-000000000000')
  expect(missing.status()).toBe(404)

  const anonymous = await playwright.request.newContext({ baseURL })
  const denied = await anonymous.post('/api/runs', { data: { task: 'A valid task' } })
  expect(denied.status()).toBe(401)
  await anonymous.dispose()
})
