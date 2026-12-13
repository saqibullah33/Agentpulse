import { describe, expect, it } from 'vitest'
import type { AgentEvent, ManifestEntry } from '@/lib/shared/events'
import { applyDelivery, emptyViewerStats, explainMissing, summarize, type ViewerStats } from '@/lib/shared/stats'

const event = (seq: number, id = `e${seq}`): AgentEvent => ({
  id,
  runId: 'run',
  seq,
  type: 'agent.initialized',
  title: `step ${seq}`,
  ts: 1000 + seq,
  totalSteps: 10,
  final: false,
  persist: { requested: true, ttl: null },
})

const feed = (stats: ViewerStats, seqs: number[], replayed: boolean) =>
  seqs.reduce((s, seq) => applyDelivery(s, { event: event(seq), replayed, messageId: null, receivedAt: 5000 + seq }).stats, stats)

describe('viewer stats', () => {
  it('counts live deliveries and reports no gap', () => {
    const summary = summarize(feed(emptyViewerStats(), [1, 2, 3], false), 3)
    expect(summary).toMatchObject({ live: 3, replayed: 0, missed: 0, recoveryPct: null, coveragePct: 100 })
  })

  it('detects a gap from sequence numbers', () => {
    const summary = summarize(feed(emptyViewerStats(), [1, 2, 6], false), 6)
    expect(summary.missingSeqs).toEqual([3, 4, 5])
    expect(summary).toMatchObject({ missed: 3, recoveryPct: 0, coveragePct: 50 })
  })

  it('counts events published after the last one received as missed', () => {
    expect(summarize(feed(emptyViewerStats(), [1], false), 4).missingSeqs).toEqual([2, 3, 4])
  })

  it('classifies by the server replay flag and computes recovery', () => {
    let stats = feed(emptyViewerStats(), [1, 2], false)
    stats = feed(stats, [3, 4, 5], true)
    stats = feed(stats, [6], false)
    expect(stats.received).toEqual({ 1: 'live', 2: 'live', 3: 'replayed', 4: 'replayed', 5: 'replayed', 6: 'live' })
    expect(summarize(stats, 6)).toMatchObject({ live: 3, replayed: 3, missed: 0, recoveryPct: 100 })
  })

  it('reports partial recovery', () => {
    let stats = feed(emptyViewerStats(), [1], false)
    stats = feed(stats, [4, 5], true)
    expect(summarize(stats, 5)).toMatchObject({ missed: 2, replayed: 2, recoveryPct: 50 })
  })

  it('discards duplicates by application event id and keeps the first classification', () => {
    let stats = feed(emptyViewerStats(), [1, 2], false)
    const again = applyDelivery(stats, { event: event(2), replayed: true, messageId: 'm', receivedAt: 9000 })
    expect(again.duplicate).toBe(true)
    stats = again.stats
    expect(stats).toMatchObject({ live: 2, replayed: 0, duplicates: 1, deliveries: 3, lastReceivedAt: 9000 })
    expect(stats.received[2]).toBe('live')
  })

  it('tracks the newest publisher timestamp for the replay cursor', () => {
    const stats = feed(emptyViewerStats(), [3, 1], false)
    expect(stats.lastEventTs).toBe(1003)
    expect(stats.lastSeq).toBe(3)
  })

  it('does not mutate its input', () => {
    const before = emptyViewerStats()
    feed(before, [1], false)
    expect(before).toEqual(emptyViewerStats())
  })
})

describe('explainMissing', () => {
  const entry = (over: Partial<ManifestEntry>): ManifestEntry =>
    ({ seq: 1, id: 'e1', sentAt: 1000, persistRequested: true, ttl: null, ack: 'ok', ackMs: 2, ...over }) as ManifestEntry

  it('explains each reason a message cannot be replayed', () => {
    expect(explainMissing(undefined, 0)).toBe('not received')
    expect(explainMissing(entry({ persistRequested: false }), 2000)).toMatch(/without persist/)
    expect(explainMissing(entry({ ack: 'persistence_unauthorized' }), 2000)).toMatch(/persistence failed/)
    expect(explainMissing(entry({ ttl: 5 }), 7000)).toMatch(/expired/)
    expect(explainMissing(entry({ ttl: 5 }), 5000)).toMatch(/eligible/)
    expect(explainMissing(entry({}), 10 ** 9)).toMatch(/eligible/)
  })
})
