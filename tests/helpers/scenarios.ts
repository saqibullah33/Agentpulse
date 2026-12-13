import { afterAll, beforeAll, expect, it } from 'vitest'
import { summarize } from '../../src/lib/shared/stats'
import { makeViewer, sleep, until, type TestEnv, type TestViewer } from './env'

/**
 * The delivery scenarios. The same assertions run against the mock Realtime
 * server (tests/mock) and against a real Supabase stack (tests/integration).
 */
export function deliveryScenarios(start: () => Promise<TestEnv>) {
  let env: TestEnv
  const viewers: TestViewer[] = []
  const track = (v: TestViewer) => (viewers.push(v), v)

  beforeAll(async () => {
    env = await start()
  })

  afterAll(async () => {
    await Promise.all(viewers.map((v) => v.viewer.destroy()))
    await env?.close()
  })

  const live = (v: TestViewer) => v.snap().connection === 'live'
  const has = (v: TestViewer, seq: number) => Boolean(v.snap().stats.received[seq])
  const finished = async (user: Awaited<ReturnType<TestEnv['newUser']>>, id: string) =>
    ['completed', 'cancelled', 'failed'].includes((await user.getRun(id)).status)

  async function startPair(input: Parameters<Awaited<ReturnType<TestEnv['newUser']>>['createRun']>[0] = {}) {
    const user = await env.newUser()
    const since = Date.now() - 2000
    const run = await user.createRun({ ...input, stepIntervalMs: 15_000 })
    const standard = track(makeViewer(env, user, run.id, 'standard'))
    const replay = track(makeViewer(env, user, run.id, 'replay', { replaySince: since }))
    standard.viewer.connect()
    replay.viewer.connect()
    await until(() => live(standard) && live(replay), 'both viewers joined')
    // The run was created slow so both viewers are joined before step 2; now speed it up.
    await user.updateRun(run.id, { stepIntervalMs: input.stepIntervalMs ?? 300 })
    return { user, run, standard, replay, since }
  }

  it('delivers every event live to connected viewers', async () => {
    const { user, run, standard, replay } = await startPair({ stepIntervalMs: 250 })
    await until(() => finished(user, run.id), 'run finished', 30_000)
    await until(() => has(standard, 14) && has(replay, 14), 'last event delivered')

    for (const v of [standard, replay]) {
      const s = summarize(v.snap().stats, 14)
      expect(s.missed).toBe(0)
      expect(s.coveragePct).toBe(100)
    }
    // The standard viewer never asks for replay, so nothing can be flagged replayed.
    expect(standard.snap().stats.replayed).toBe(0)
    expect(standard.seqs()).toEqual(Array.from({ length: 14 }, (_, i) => String(i + 1)))
    const final = await user.getRun(run.id)
    expect(final.status).toBe('completed')
    expect(final.events_published).toBe(14)
    expect(final.events_persisted).toBe(14)
    expect(final.final_report).toContain('simulated agent')
  })

  it('closes the real WebSocket; the agent keeps running; only Replay recovers the gap', async () => {
    const { user, run, standard, replay } = await startPair()
    await until(() => has(standard, 3) && has(replay, 3), 'first events live')

    await Promise.all([standard.viewer.disconnect(), replay.viewer.disconnect()])
    expect(standard.snap().socketOpen).toBe(false)
    expect(replay.snap().socketOpen).toBe(false)
    expect(standard.viewer.network.openSockets).toBe(0)
    expect(replay.viewer.network.openSockets).toBe(0)
    const publishedAtDisconnect = (await user.getRun(run.id)).events_published
    const liveBefore = standard.snap().stats.live

    // Independent execution: the publisher advances with zero viewers connected.
    await until(async () => (await user.getRun(run.id)).events_published >= publishedAtDisconnect + 4, 'agent kept publishing')
    expect(standard.snap().stats.deliveries).toBe(liveBefore)
    expect(replay.snap().stats.replayed).toBe(0)

    standard.viewer.connect()
    replay.viewer.connect()
    await until(() => live(standard) && live(replay), 'both rejoined')
    await until(() => finished(user, run.id), 'run finished', 30_000)
    await until(() => has(standard, 14) && has(replay, 14), 'tail delivered live')
    await sleep(300)

    const std = summarize(standard.snap().stats, 14)
    const rep = summarize(replay.snap().stats, 14)

    // Standard Broadcast: the gap is permanent.
    expect(std.replayed).toBe(0)
    expect(std.missed).toBeGreaterThanOrEqual(4)
    expect(std.recoveryPct).toBe(0)
    // Replay: every event present, the gap filled by messages Realtime marked as replayed.
    expect(rep.missed).toBe(0)
    expect(rep.replayed).toBeGreaterThanOrEqual(4)
    expect(rep.recoveryPct).toBe(100)
    expect(replay.seqs().map((s) => parseInt(s))).toEqual(Array.from({ length: 14 }, (_, i) => i + 1))
    // The replayed ones are exactly the ones the standard viewer is missing (plus none live).
    const replayedSeqs = replay.seqs().filter((s) => s.endsWith('R')).map((s) => parseInt(s))
    expect(replayedSeqs).toEqual(std.missingSeqs)
    // Replay metadata came from the server.
    const replayLog = replay.logs.find((l) => l.kind === 'replay_received')
    expect((replayLog?.payload as { meta: { replayed: boolean; id: string } }).meta.replayed).toBe(true)
    expect((replayLog?.payload as { meta: { id: string } }).meta.id).toMatch(/[0-9a-f-]{36}/)
    // Both got live events after reconnecting.
    expect(standard.seqs()).toContain('14')
    expect(replay.seqs()).toContain('14')
    expect(replay.snap().lastReconnectMs).not.toBeNull()
    expect(standard.logs.some((l) => l.kind === 'ws_close')).toBe(true)
    expect(standard.logs.some((l) => l.kind === 'channel_rejoined')).toBe(true)
  })

  it('discards duplicates when a replay window overlaps events already held', async () => {
    const { user, run, standard, replay } = await startPair()
    await until(() => has(replay, 4), 'first events live')
    await replay.viewer.disconnect()
    await until(async () => (await user.getRun(run.id)).events_published >= 7, 'gap created')
    replay.viewer.connect()
    await until(() => finished(user, run.id), 'run finished', 30_000)
    await until(() => has(replay, 14) && has(standard, 14), 'tail delivered')
    await sleep(300)

    const snap = replay.snap()
    // The cursor overlaps by design, so Realtime re-sends events the viewer already has.
    expect(snap.stats.duplicates).toBeGreaterThan(0)
    expect(snap.stats.deliveries).toBe(snap.stats.live + snap.stats.replayed + snap.stats.duplicates)
    const ids = snap.events.map((d) => d.event.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(summarize(snap.stats, 14).missed).toBe(0)
  })

  it('recovers after a simulated network failure using the SDK auto-reconnect', async () => {
    const { user, run, standard, replay } = await startPair()
    await until(() => has(standard, 2) && has(replay, 2), 'first events live')

    standard.viewer.simulateNetworkFailure(1500)
    replay.viewer.simulateNetworkFailure(1500)
    expect(standard.viewer.network.openSockets).toBe(0)
    expect(replay.viewer.network.openSockets).toBe(0)

    await until(() => finished(user, run.id), 'run finished', 30_000)
    await until(() => has(standard, 14) && has(replay, 14), 'tail delivered live')
    await sleep(300)

    const std = summarize(standard.snap().stats, 14)
    const rep = summarize(replay.snap().stats, 14)
    expect(std.missed).toBeGreaterThanOrEqual(2)
    expect(std.replayed).toBe(0)
    expect(rep.missed).toBe(0)
    expect(rep.replayed).toBeGreaterThanOrEqual(2)
    for (const v of [standard, replay]) {
      const close = v.logs.find((l) => l.kind === 'ws_close')
      expect((close?.payload as { wasClean: boolean }).wasClean).toBe(false)
      expect(v.logs.some((l) => l.kind === 'ws_error')).toBe(true)
      expect(v.logs.some((l) => l.kind === 'channel_rejoined')).toBe(true)
    }
  })

  it('lets a late joiner recover a finished run; a standard late joiner gets nothing', async () => {
    const user = await env.newUser()
    const since = Date.now() - 2000
    const run = await user.createRun({ stepIntervalMs: 250 })
    await until(() => finished(user, run.id), 'run finished', 30_000)

    const lateReplay = track(makeViewer(env, user, run.id, 'replay', { replaySince: since }))
    const lateStandard = track(makeViewer(env, user, run.id, 'standard'))
    lateReplay.viewer.connect()
    lateStandard.viewer.connect()
    await until(() => live(lateReplay) && live(lateStandard), 'late viewers joined')
    await until(() => lateReplay.snap().stats.replayed === 14, 'replay delivered')
    await sleep(300)

    // Oldest first, all flagged replayed.
    expect(lateReplay.seqs()).toEqual(Array.from({ length: 14 }, (_, i) => `${i + 1}R`))
    const order = lateReplay.logs.filter((l) => l.kind === 'replay_received').map((l) => (l.payload as { payload: { seq: number } }).payload.seq)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(lateStandard.snap().stats.deliveries).toBe(0)
  })

  it('honours the replay limit', async () => {
    const user = await env.newUser()
    const since = Date.now() - 2000
    const run = await user.createRun({ stepIntervalMs: 250 })
    await until(() => finished(user, run.id), 'run finished', 30_000)

    const limited = track(makeViewer(env, user, run.id, 'replay', { replaySince: since, replayLimit: 5 }))
    limited.viewer.connect()
    await until(() => live(limited), 'joined')
    await until(() => limited.snap().stats.replayed >= 5, 'replay delivered')
    await sleep(500)
    expect(limited.snap().stats.replayed).toBe(5)
    // The limit keeps the most recent messages.
    expect(limited.seqs()).toEqual(['10R', '11R', '12R', '13R', '14R'])
  })

  it('never requests more than the documented maximum of 100 replayed messages', async () => {
    // The viewer clamps the limit itself. Whether the server rejects a larger value is
    // not asserted: local Realtime v2.190.3 accepted limit 101 and replayed 101 messages.
    const user = await env.newUser()
    const run = await user.createRun({ stepIntervalMs: 15_000 })
    const tooMany = track(makeViewer(env, user, run.id, 'replay', { replaySince: Date.now() - 1000, replayLimit: 101 }))
    tooMany.viewer.connect()
    await until(() => live(tooMany), 'joined')
    expect(tooMany.snap().replay?.limit).toBe(100)
    await user.stopRun(run.id)
  })

  it('does not replay messages whose TTL has expired', async () => {
    const user = await env.newUser()
    const since = Date.now() - 2000
    const run = await user.createRun({ stepIntervalMs: 250, ttlSeconds: 1 })
    await until(async () => (await user.getRun(run.id)).events_published >= 3, 'first events published')
    // Switch the rest of the run to maximum retention.
    await user.updateRun(run.id, { ttlSeconds: null })
    await until(() => finished(user, run.id), 'run finished', 30_000)
    const final = await user.getRun(run.id)
    expect(final.events_persisted).toBe(14)
    await sleep(2200)

    const late = track(makeViewer(env, user, run.id, 'replay', { replaySince: since }))
    late.viewer.connect()
    await until(() => live(late), 'joined')
    await until(() => has(late, 14), 'replay delivered')
    await sleep(300)

    const snap = late.snap()
    // Acknowledged as persisted, but past their TTL: gone from Replay.
    expect(has(late, 1)).toBe(false)
    expect(has(late, 2)).toBe(false)
    expect(has(late, 3)).toBe(false)
    const ttlOne = snap.events.filter((d) => d.event.persist.ttl === 1)
    expect(ttlOne).toEqual([])
    expect(snap.events.every((d) => d.replayed)).toBe(true)
    expect(snap.events.length).toBeGreaterThanOrEqual(8)
  })

  it('cannot replay events that were broadcast without persist', async () => {
    const user = await env.newUser()
    const since = Date.now() - 2000
    const run = await user.createRun({ stepIntervalMs: 250, persist: false })
    await until(async () => (await user.getRun(run.id)).events_published >= 5, 'non-persistent events published')
    await user.updateRun(run.id, { persist: true })
    await until(() => finished(user, run.id), 'run finished', 30_000)

    const late = track(makeViewer(env, user, run.id, 'replay', { replaySince: since }))
    late.viewer.connect()
    await until(() => live(late), 'joined')
    await until(() => has(late, 14), 'replay delivered')
    await sleep(300)

    const events = late.snap().events
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((d) => d.event.persist.requested)).toBe(true)
    for (let seq = 1; seq <= 5; seq++) expect(has(late, seq)).toBe(false)
    const final = await user.getRun(run.id)
    expect(final.events_persisted).toBe(events.length)
    expect(final.events_published).toBe(14)
  })

  it('refuses access to another user’s run channel', async () => {
    const owner = await env.newUser()
    const intruder = await env.newUser()
    const run = await owner.createRun({ stepIntervalMs: 15_000 })

    for (const kind of ['standard', 'replay'] as const) {
      const v = track(makeViewer(env, intruder, run.id, kind, { replaySince: Date.now() - 5000 }))
      v.viewer.connect()
      await until(() => v.logs.some((l) => l.kind === 'channel_error'), `${kind} intruder rejected`)
      const error = v.logs.find((l) => l.kind === 'channel_error')!
      expect(error.summary).toMatch(/Unauthorized/i)
      expect(v.snap().connection).not.toBe('live')
      expect(v.snap().stats.deliveries).toBe(0)
    }
    // RLS hides the row too.
    await expect(intruder.getRun(run.id)).rejects.toThrow()
    await owner.stopRun(run.id)
  })

  it('reports a persistence failure when a viewer tries to persist', async () => {
    const user = await env.newUser()
    const run = await user.createRun({ stepIntervalMs: 15_000 })
    const v = track(makeViewer(env, user, run.id, 'standard'))
    v.viewer.connect()
    await until(() => live(v), 'joined')

    expect(await v.viewer.sendPing(false)).toBe('ok')
    expect(await v.viewer.sendPing(true)).toBe('persistence_unauthorized')
    expect(v.logs.filter((l) => l.kind === 'broadcast_sent')).toHaveLength(2)
    expect(v.logs.filter((l) => l.kind === 'persist_ack')).toHaveLength(2)
    await user.stopRun(run.id)
  })

  it('stops a run on request and publishes a final cancelled event', async () => {
    const { user, run, standard } = await startPair({ stepIntervalMs: 400 })
    await until(() => has(standard, 2), 'run under way')
    await user.stopRun(run.id)
    await until(() => finished(user, run.id), 'run stopped')
    const final = await user.getRun(run.id)
    expect(final.status).toBe('cancelled')
    expect(final.events_published).toBeLessThan(14)
    await until(() => standard.snap().events.some((d) => d.event.type === 'task.cancelled'), 'cancel event delivered')
  })
}
