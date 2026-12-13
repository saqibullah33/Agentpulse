import type { AgentEvent, ManifestEntry } from './events'

/**
 * Per-viewer delivery accounting.
 *
 * Everything here is derived from what actually arrived on the viewer's own
 * WebSocket. `replayed` is taken from Realtime's `meta.replayed` flag, never
 * inferred locally. Publisher-side numbers are passed in separately.
 */
export interface ViewerStats {
  /** seq -> how the first copy of that event arrived. */
  received: Record<number, 'live' | 'replayed'>
  seenIds: Record<string, true>
  live: number
  replayed: number
  duplicates: number
  deliveries: number
  lastReceivedAt: number | null
  lastSeq: number
  /** Highest publisher timestamp seen, used as the Replay `since` cursor. */
  lastEventTs: number | null
}

export const emptyViewerStats = (): ViewerStats => ({
  received: {},
  seenIds: {},
  live: 0,
  replayed: 0,
  duplicates: 0,
  deliveries: 0,
  lastReceivedAt: null,
  lastSeq: 0,
  lastEventTs: null,
})

export interface Delivery {
  event: AgentEvent
  /** `meta.replayed === true` as reported by Supabase Realtime. */
  replayed: boolean
  /** `meta.id`: the message id assigned by Realtime, when present. */
  messageId: string | null
  receivedAt: number
}

export function applyDelivery(
  stats: ViewerStats,
  delivery: Delivery
): { stats: ViewerStats; duplicate: boolean } {
  const { event, replayed, receivedAt } = delivery
  const base = { ...stats, deliveries: stats.deliveries + 1, lastReceivedAt: receivedAt }
  if (stats.seenIds[event.id]) {
    return { stats: { ...base, duplicates: stats.duplicates + 1 }, duplicate: true }
  }
  return {
    duplicate: false,
    stats: {
      ...base,
      seenIds: { ...stats.seenIds, [event.id]: true },
      received: { ...stats.received, [event.seq]: replayed ? 'replayed' : 'live' },
      live: stats.live + (replayed ? 0 : 1),
      replayed: stats.replayed + (replayed ? 1 : 0),
      lastSeq: Math.max(stats.lastSeq, event.seq),
      lastEventTs: Math.max(stats.lastEventTs ?? 0, event.ts),
    },
  }
}

export interface ViewerSummary {
  published: number
  live: number
  replayed: number
  duplicates: number
  /** Published events this viewer has not received by any means. */
  missed: number
  /** Events that did not arrive live (missed + replayed). */
  notLive: number
  /** Share of not-live events that Replay brought back. null when nothing was missed. */
  recoveryPct: number | null
  /** Share of all published events the viewer holds. */
  coveragePct: number | null
  missingSeqs: number[]
}

export function summarize(stats: ViewerStats, published: number): ViewerSummary {
  const total = Math.max(published, stats.lastSeq)
  const missingSeqs: number[] = []
  for (let seq = 1; seq <= total; seq++) if (!stats.received[seq]) missingSeqs.push(seq)
  const missed = missingSeqs.length
  const notLive = missed + stats.replayed
  return {
    published: total,
    live: stats.live,
    replayed: stats.replayed,
    duplicates: stats.duplicates,
    missed,
    notLive,
    recoveryPct: notLive === 0 ? null : Math.round((stats.replayed / notLive) * 1000) / 10,
    coveragePct: total === 0 ? null : Math.round(((total - missed) / total) * 1000) / 10,
    missingSeqs,
  }
}

export type SeqState = 'live' | 'replayed' | 'missed' | 'pending'

/** Why a missing event could not come back, according to the publisher's manifest. */
export function explainMissing(entry: ManifestEntry | undefined, now: number): string {
  if (!entry) return 'not received'
  if (!entry.persistRequested) return 'sent without persist — never stored for Replay'
  if (entry.ack !== 'ok') return `persistence failed (${entry.ack})`
  if (entry.ttl !== null && now > entry.sentAt + entry.ttl * 1000) return `expired (ttl ${entry.ttl}s)`
  return 'persisted — eligible for Replay'
}
