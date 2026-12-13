'use client'

import { AnimatePresence, motion } from 'motion/react'
import { History, Radio, Unplug, PlugZap } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ViewerSnapshot } from '@/lib/realtime/viewer'
import type { ManifestEntry } from '@/lib/shared/events'
import { explainMissing, summarize } from '@/lib/shared/stats'
import { ms, pct, time } from './format'

const CONNECTION: Record<ViewerSnapshot['connection'], { label: string; dot: string }> = {
  idle: { label: 'Not connected', dot: 'bg-pending' },
  connecting: { label: 'Connecting…', dot: 'bg-warn animate-pulse' },
  joining: { label: 'Joining…', dot: 'bg-warn animate-pulse' },
  live: { label: 'WebSocket open · joined', dot: 'bg-primary' },
  offline: { label: 'WebSocket closed', dot: 'bg-missed' },
  error: { label: 'Channel error · retrying', dot: 'bg-missed animate-pulse' },
}

function Metric({ label, value, tone, testId }: { label: string; value: React.ReactNode; tone?: string; testId?: string }) {
  return (
    <div className="rounded-lg bg-background/60 px-3 py-2">
      <dt className="text-[11px] leading-tight text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className={`mt-1 font-mono text-base tabular-nums ${tone ?? ''}`}>{value}</dd>
    </div>
  )
}

export interface ViewerPanelProps {
  id: string
  title: string
  subtitle: string
  snapshot: ViewerSnapshot | undefined
  published: number
  manifest: ManifestEntry[]
  onDisconnect?: () => void
  onReconnect?: () => void
  footer?: React.ReactNode
  compact?: boolean
}

export function ViewerPanel({ id, title, subtitle, snapshot, published, manifest, onDisconnect, onReconnect, footer, compact }: ViewerPanelProps) {
  const isReplay = snapshot?.kind === 'replay' || id === 'replay'
  const summary = snapshot ? summarize(snapshot.stats, published) : null
  const connection = CONNECTION[snapshot?.connection ?? 'idle']
  const listRef = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => Date.now())
  const online = snapshot?.connection === 'live'

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const rowCount = (snapshot?.events.length ?? 0) + (summary?.missed ?? 0)
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [rowCount])

  // Timeline rows: what arrived, plus explicit gaps for sequence numbers that did not.
  const bySeq = new Map(snapshot?.events.map((d) => [d.event.seq, d]) ?? [])
  const manifestBySeq = new Map(manifest.map((m) => [m.seq, m]))
  const rows = Array.from({ length: summary?.published ?? 0 }, (_, i) => i + 1)

  return (
    <section
      aria-label={title}
      data-testid={`viewer-${id}`}
      data-connection={snapshot?.connection ?? 'idle'}
      className={`flex min-w-0 flex-col rounded-xl border bg-card ${isReplay ? 'border-primary/30' : ''}`}
    >
      <header className="flex items-start gap-3 border-b p-4">
        <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${isReplay ? 'bg-primary/15 text-primary' : 'bg-secondary'}`}>
          {isReplay ? <History className="size-4" /> : <Radio className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
          <p className="mt-2 flex items-center gap-2 text-xs" data-testid={`viewer-${id}-status`}>
            <span className={`size-2 rounded-full ${connection.dot}`} aria-hidden />
            {connection.label}
          </p>
        </div>
        {snapshot && onDisconnect && onReconnect && (
          online || snapshot.socketOpen ? (
            <Button variant="outline" size="sm" onClick={onDisconnect} aria-label={`Disconnect ${title}`}>
              <Unplug /> Disconnect
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={onReconnect} aria-label={`Reconnect ${title}`}>
              <PlugZap /> Reconnect
            </Button>
          )
        )}
      </header>

      <dl className={`grid gap-2 p-4 ${compact ? 'grid-cols-4' : 'grid-cols-2 sm:grid-cols-4'}`}>
        <Metric label="Received live" value={summary?.live ?? 0} tone="text-live" testId={`viewer-${id}-live`} />
        <Metric label="Replayed" value={summary?.replayed ?? 0} tone={summary?.replayed ? 'text-replayed' : ''} testId={`viewer-${id}-replayed`} />
        <Metric label="Missed" value={summary?.missed ?? 0} tone={summary?.missed ? 'text-missed' : ''} testId={`viewer-${id}-missed`} />
        <Metric label="Recovery" value={pct(summary?.recoveryPct ?? null)} testId={`viewer-${id}-recovery`} />
        {!compact && (
          <>
            <Metric label="Duplicates discarded" value={summary?.duplicates ?? 0} testId={`viewer-${id}-duplicates`} />
            <Metric label="Published (publisher)" value={summary?.published ?? 0} />
            <Metric label="Reconnect time" value={<span className="text-sm">{ms(snapshot?.lastReconnectMs)}</span>} />
            <Metric label="Last event received" value={<span className="text-sm">{time(snapshot?.stats.lastReceivedAt)}</span>} />
          </>
        )}
      </dl>

      <div ref={listRef} className={`thin-scroll overflow-y-auto border-t ${compact ? 'h-56' : 'h-[26rem]'}`} role="log" aria-label={`${title} events`}>
        {rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {snapshot ? 'Waiting for the first event…' : 'Events appear here once a run starts.'}
          </p>
        ) : (
          <ol className="divide-y divide-border/60">
            <AnimatePresence initial={false}>
              {rows.map((seq) => {
                const delivery = bySeq.get(seq)
                if (!delivery) {
                  return (
                    <motion.li
                      key={`gap-${seq}`}
                      data-testid={`viewer-${id}-missed-row`}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="flex items-center gap-3 bg-missed/5 px-4 py-2 text-xs"
                    >
                      <span className="w-7 font-mono text-missed tabular-nums">#{seq}</span>
                      <span className="rounded border border-missed/40 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-missed">MISSED</span>
                      <span className="text-muted-foreground">{explainMissing(manifestBySeq.get(seq), now)}</span>
                    </motion.li>
                  )
                }
                const { event, replayed } = delivery
                return (
                  <motion.li
                    key={event.id}
                    data-testid={`viewer-${id}-event`}
                    data-delivery={replayed ? 'replayed' : 'live'}
                    initial={{ opacity: 0, x: replayed ? 12 : 0, backgroundColor: replayed ? 'oklch(0.78 0.16 158 / 0.25)' : 'oklch(0.72 0.13 245 / 0.18)' }}
                    animate={{ opacity: 1, x: 0, backgroundColor: 'oklch(0 0 0 / 0)' }}
                    transition={{ duration: 0.9 }}
                    className="flex items-start gap-3 px-4 py-2"
                  >
                    <span className="w-7 pt-0.5 font-mono text-xs text-muted-foreground tabular-nums">#{event.seq}</span>
                    <span
                      className={`mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${
                        replayed ? 'bg-replayed/15 text-replayed' : 'bg-live/15 text-live'
                      }`}
                      title={replayed ? 'meta.replayed === true (set by Supabase Realtime)' : 'Delivered live over the open socket'}
                    >
                      {replayed ? 'REPLAYED' : 'LIVE'}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-tight">{event.title}</p>
                      {event.detail && <p className="mt-0.5 truncate text-xs text-muted-foreground">{event.detail}</p>}
                    </div>
                    <time className="pt-0.5 font-mono text-[11px] text-muted-foreground">{time(delivery.receivedAt).slice(0, 8)}</time>
                  </motion.li>
                )
              })}
            </AnimatePresence>
          </ol>
        )}
      </div>
      {footer && <div className="border-t p-3">{footer}</div>}
    </section>
  )
}
