'use client'

import { motion } from 'motion/react'
import { Cpu } from 'lucide-react'
import type { Demo } from '@/hooks/use-demo'
import { time } from './format'

const STATUS_STYLE: Record<string, string> = {
  queued: 'bg-warn/15 text-warn',
  running: 'bg-primary/15 text-primary',
  completed: 'bg-live/15 text-live',
  failed: 'bg-missed/15 text-missed',
  cancelled: 'bg-muted text-muted-foreground',
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className={`mt-0.5 font-mono text-lg tabular-nums ${tone ?? ''}`}>{value}</dd>
    </div>
  )
}

export function PublisherPanel({ demo }: { demo: Demo }) {
  const { run, telemetry, status, published } = demo
  const total = telemetry?.totalSteps ?? run?.total_steps ?? null
  const persisted = Math.max(telemetry?.persistedOk ?? 0, run?.events_persisted ?? 0)
  const failures = Math.max(telemetry?.persistFailures ?? 0, run?.persist_failures ?? 0)
  const progress = total ? Math.min(100, (published / total) * 100) : status === 'running' ? 50 : 0

  return (
    <section aria-label="Publisher" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-8 items-center justify-center rounded-lg bg-secondary"><Cpu className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">Publisher — agent worker</h2>
          <p className="truncate text-xs text-muted-foreground">
            {run ? run.task : 'No run yet. Start the agent or run the guided demo.'}
          </p>
        </div>
        {status && (
          <span data-testid="run-status" className={`rounded-md px-2 py-1 text-xs font-medium capitalize ${STATUS_STYLE[status]}`}>
            {status}
          </span>
        )}
      </div>

      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100} aria-label="Agent progress">
        <motion.div className="h-full rounded-full bg-primary" animate={{ width: `${progress}%` }} transition={{ type: 'spring', stiffness: 120, damping: 22 }} />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Stat label="Events published" value={<span data-testid="published-count">{published}{total ? <span className="text-sm text-muted-foreground"> / {total}</span> : null}</span>} />
        <Stat label="Persisted (acknowledged)" value={persisted} tone="text-replayed" />
        <Stat label="Sent without persist" value={Math.max(0, published - persisted - failures)} />
        <Stat label="Persistence failures" value={failures} tone={failures ? 'text-missed' : ''} />
        <Stat label="Last publish" value={<span className="text-sm">{time(telemetry?.manifest.at(-1)?.sentAt)}</span>} />
      </dl>
      <p className="mt-3 text-[11px] leading-snug text-muted-foreground">
        These are the publisher&apos;s own counters, reported on a separate control channel that carries no event content
        and is never persisted. Everything in the viewer panels below is counted from what each viewer&apos;s socket actually received.
        {telemetry?.workerId ? <span className="ml-1 font-mono">{telemetry.workerId}</span> : null}
      </p>
      {run?.error && <p role="alert" className="mt-3 rounded-md bg-missed/10 px-3 py-2 text-xs text-missed">{run.error}</p>}
    </section>
  )
}
