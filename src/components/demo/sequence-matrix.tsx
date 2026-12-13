'use client'

import type { ViewerSnapshot } from '@/lib/realtime/viewer'
import type { ManifestEntry } from '@/lib/shared/events'
import { summarize } from '@/lib/shared/stats'
import { pct } from './format'

const CELL: Record<string, string> = {
  live: 'bg-live',
  replayed: 'bg-replayed',
  missed: 'bg-missed',
  pending: 'bg-pending',
}

function Row({ label, snapshot, total, published }: { label: string; snapshot: ViewerSnapshot | undefined; total: number; published: number }) {
  const summary = snapshot ? summarize(snapshot.stats, published) : null
  return (
    <div className="flex items-center gap-3">
      <span className="w-36 shrink-0 text-xs font-medium">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1" role="img" aria-label={`${label}: ${summary?.live ?? 0} live, ${summary?.replayed ?? 0} replayed, ${summary?.missed ?? 0} missed`}>
        {Array.from({ length: total }, (_, i) => {
          const seq = i + 1
          const state = seq > published ? 'pending' : (snapshot?.stats.received[seq] ?? 'missed')
          return (
            <span
              key={seq}
              title={`#${seq}: ${state}`}
              className={`flex h-6 w-6 items-center justify-center rounded text-[10px] font-semibold tabular-nums ${CELL[state]} ${state === 'pending' ? 'text-muted-foreground' : 'text-black/80'}`}
            >
              {seq}
            </span>
          )
        })}
      </div>
      <span className="w-28 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
        {summary ? `${summary.published - summary.missed}/${summary.published} held` : '—'}
      </span>
    </div>
  )
}

export function SequenceMatrix({
  standard,
  replay,
  published,
  totalSteps,
  manifest,
  finished,
}: {
  standard: ViewerSnapshot | undefined
  replay: ViewerSnapshot | undefined
  published: number
  totalSteps: number | null
  manifest: ManifestEntry[]
  finished: boolean
}) {
  const total = Math.max(totalSteps ?? 0, published)
  const std = standard ? summarize(standard.stats, published) : null
  const rep = replay ? summarize(replay.stats, published) : null
  const persistOff = manifest.filter((m) => !m.persistRequested).length
  const showVerdict = std && rep && published > 0 && (std.missed > 0 || rep.replayed > 0)

  return (
    <section aria-label="Recovery comparison" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Recovery comparison — by sequence number</h2>
        <ul className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
          {[
            ['bg-live', 'Received live'],
            ['bg-replayed', 'Replayed by Realtime'],
            ['bg-missed', 'Missed'],
            ['bg-pending', 'Not published yet'],
          ].map(([color, label]) => (
            <li key={label} className="flex items-center gap-1.5">
              <span className={`size-2.5 rounded-sm ${color}`} aria-hidden /> {label}
            </li>
          ))}
        </ul>
      </div>

      {total === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Each published event gets a cell per viewer once a run starts.</p>
      ) : (
        <div className="mt-4 space-y-2">
          <Row label="Standard Broadcast" snapshot={standard} total={total} published={published} />
          <Row label="Broadcast + Replay" snapshot={replay} total={total} published={published} />
        </div>
      )}

      {showVerdict && (
        <div data-testid="verdict" className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-2">
          <p className="text-sm">
            <span className="font-medium">Standard Broadcast</span> is missing{' '}
            <span data-testid="verdict-standard-missed" className="font-mono text-missed">{std.missed}</span> of {std.published} events
            and recovered <span className="font-mono">{std.replayed}</span>. Broadcast alone has no memory of what was sent while the socket was closed.
          </p>
          <p className="text-sm">
            <span className="font-medium">Broadcast + Replay</span> recovered{' '}
            <span data-testid="verdict-replay-recovered" className="font-mono text-replayed">{rep.replayed}</span> events through Replay
            (recovery {pct(rep.recoveryPct)}) and is missing <span data-testid="verdict-replay-missed" className="font-mono">{rep.missed}</span>
            {rep.missed > 0
              ? replay?.connection !== 'live'
                ? ' — it will ask for them when it rejoins.'
                : persistOff > 0
                  ? ' — events sent without persist, or past their TTL or the replay limit, cannot be replayed.'
                  : ' — check the TTL and replay limit: expired or over-limit messages are not replayed.'
              : '.'}
            {finished && rep.missed === 0 ? ' Complete history, no application event table.' : ''}
          </p>
        </div>
      )}
    </section>
  )
}
