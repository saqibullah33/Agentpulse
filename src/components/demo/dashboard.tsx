'use client'

import { AnimatePresence, motion } from 'motion/react'
import { Activity, LogOut, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useDemo } from '@/hooks/use-demo'
import { isActive } from '@/lib/shared/runs'
import { AuthGate } from './auth-gate'
import { ControlPanel } from './control-panel'
import { Experiments } from './experiments'
import { Inspector } from './inspector'
import { PublisherPanel } from './publisher-panel'
import { SequenceMatrix } from './sequence-matrix'
import { ViewerPanel } from './viewer-panel'

export function Dashboard() {
  const demo = useDemo()
  const { config, auth, viewers, actions, published, telemetry, run, status, guide } = demo
  const manifest = telemetry?.manifest ?? []
  const replayCfg = viewers.replay?.replay

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-[1400px] flex-col gap-4 px-4 pb-16 sm:px-6">
      <header className="flex flex-wrap items-center gap-3 py-4">
        <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Activity className="size-5" />
        </span>
        <div className="mr-auto">
          <h1 className="text-base leading-tight font-semibold">AgentPulse</h1>
          <p className="text-xs text-muted-foreground">Supabase Realtime Replay — what a closed WebSocket costs, with and without it</p>
        </div>
        {config && (
          <span
            data-testid="mode-badge"
            className={`rounded-md border px-2 py-1 text-[11px] font-medium ${
              config.mode === 'supabase' ? 'border-primary/40 text-primary' : 'border-warn/50 text-warn'
            }`}
          >
            {config.mode === 'supabase' ? 'Connected to Supabase Realtime' : 'MOCK MODE — local stand-in, not Supabase'}
          </span>
        )}
        {config?.mode === 'supabase' && auth === 'ready' && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {demo.userLabel}
            <Button variant="ghost" size="icon-sm" aria-label="Sign out" onClick={() => void actions.signOut()}>
              <LogOut />
            </Button>
          </div>
        )}
      </header>

      {config?.mode === 'mock' && (
        <p className="rounded-lg border border-warn/40 bg-warn/5 px-4 py-2.5 text-xs leading-relaxed">
          <strong className="font-semibold text-warn">Mock mode.</strong> No Supabase credentials are configured, so viewers connect to a
          mock Realtime server run by the local worker. The app code path is identical, but nothing here is evidence about Supabase.
          Set <code className="font-mono">NEXT_PUBLIC_SUPABASE_URL</code>, <code className="font-mono">NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> and{' '}
          <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> to run against the real thing.
          {config.workerReachable === false && (
            <span className="mt-1 block text-missed">The worker is not reachable — start it with <code className="font-mono">npm run worker</code> (or <code className="font-mono">npm run dev</code>, which starts both).</span>
          )}
        </p>
      )}

      {auth === 'loading' && !demo.error && <p className="py-24 text-center text-sm text-muted-foreground">Loading…</p>}
      {auth === 'loading' && demo.error && <p role="alert" className="py-24 text-center text-sm text-destructive">{demo.error}</p>}
      {auth === 'signed_out' && <AuthGate demo={demo} />}

      {auth === 'ready' && (
        <>
          <AnimatePresence>
            {demo.error && (
              <motion.div
                role="alert"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="flex items-center gap-3 rounded-lg border border-missed/40 bg-missed/10 px-4 py-2.5 text-sm"
              >
                <span className="flex-1">{demo.error}</span>
                <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={actions.dismissError}><X /></Button>
              </motion.div>
            )}
          </AnimatePresence>

          <ControlPanel demo={demo} />

          <AnimatePresence>
            {guide.caption && (
              <motion.div
                data-testid="guide"
                data-step={guide.step}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden rounded-lg border border-primary/40 bg-primary/10"
              >
                <p className="flex items-center gap-3 px-4 py-3 text-sm" aria-live="polite">
                  <span className="rounded bg-primary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary-foreground">
                    {guide.running ? `STEP ${guide.step}/5` : 'DONE'}
                  </span>
                  {guide.caption}
                </p>
              </motion.div>
            )}
          </AnimatePresence>

          <PublisherPanel demo={demo} />

          <div className="grid gap-4 lg:grid-cols-2">
            <ViewerPanel
              id="standard"
              title="Standard Broadcast"
              subtitle="Private channel, no replay. Receives only while its socket is open."
              snapshot={viewers.standard}
              published={published}
              manifest={manifest}
              onDisconnect={() => void actions.disconnect('standard')}
              onReconnect={() => actions.reconnect('standard')}
            />
            <ViewerPanel
              id="replay"
              title="Broadcast + Replay"
              subtitle={
                replayCfg
                  ? `Same channel, joined with replay: { since, limit: ${replayCfg.limit} }`
                  : 'Same channel, joined with replay: { since, limit }'
              }
              snapshot={viewers.replay}
              published={published}
              manifest={manifest}
              onDisconnect={() => void actions.disconnect('replay')}
              onReconnect={() => actions.reconnect('replay')}
            />
          </div>

          <SequenceMatrix
            standard={viewers.standard}
            replay={viewers.replay}
            published={published}
            totalSteps={telemetry?.totalSteps ?? run?.total_steps ?? null}
            manifest={manifest}
            finished={status !== null && !isActive(status)}
          />

          {run?.final_report && (
            <section aria-label="Final report" className="rounded-xl border bg-card p-4">
              <h2 className="text-sm font-semibold">Final report <span className="font-normal text-muted-foreground">— stored on the run row in Postgres</span></h2>
              <pre className="thin-scroll mt-3 max-h-64 overflow-auto font-sans text-sm leading-relaxed whitespace-pre-wrap">{run.final_report}</pre>
              {run.sources.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2 text-xs">
                  {run.sources.map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noreferrer" className="rounded-md border px-2 py-1 text-muted-foreground hover:text-foreground">{s.title}</a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <Inspector logs={demo.logs} onClear={actions.clearLogs} />
          <Experiments key={run?.id ?? 'none'} demo={demo} />
        </>
      )}
    </div>
  )
}
