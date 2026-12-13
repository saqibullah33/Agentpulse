'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Demo } from '@/hooks/use-demo'
import { ViewerPanel } from './viewer-panel'

export function Experiments({ demo }: { demo: Demo }) {
  const { viewers, actions, run, published, telemetry } = demo
  const [ping, setPing] = useState<{ plain?: string; persist?: string }>({})
  const late = viewers.late
  const canPing = viewers.replay?.connection === 'live'

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section aria-label="Late joiner" className="rounded-xl border bg-card p-4">
        <h2 className="text-sm font-semibold">Late-joining viewer</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Opens a brand-new WebSocket that has never seen this run. With Replay it asks Supabase for everything since the run
          was created (up to the replay limit, minus anything past its TTL). Without Replay it starts from nothing.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" disabled={!run} onClick={() => actions.addLateJoiner('replay')}>Join late with Replay</Button>
          <Button variant="outline" disabled={!run} onClick={() => actions.addLateJoiner('standard')}>Join late without Replay</Button>
          {late && <Button variant="ghost" onClick={actions.removeLateJoiner}>Remove</Button>}
        </div>
        {late && (
          <div className="mt-4">
            <ViewerPanel
              id="late"
              compact
              title={late.kind === 'replay' ? 'Late joiner · Replay' : 'Late joiner · standard'}
              subtitle={late.kind === 'replay' ? `replay: { since: run start, limit: ${late.replay?.limit} }` : 'No replay requested'}
              snapshot={late}
              published={published}
              manifest={telemetry?.manifest ?? []}
            />
          </div>
        )}
      </section>

      <section aria-label="Persistence authorization" className="rounded-xl border bg-card p-4">
        <h2 className="text-sm font-semibold">Persistence authorization</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Your account may broadcast on its own run channel, but no RLS policy grants it the{' '}
          <code className="font-mono">persistence</code> extension — only the worker can store messages. Send a broadcast from
          the Replay viewer&apos;s socket both ways and compare the acknowledgements.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" disabled={!canPing} onClick={async () => setPing({ ...ping, plain: await actions.sendPing('replay', false) })}>
            Send broadcast
          </Button>
          <Button variant="outline" disabled={!canPing} onClick={async () => setPing({ ...ping, persist: await actions.sendPing('replay', true) })}>
            Send with persist: true
          </Button>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-2 font-mono text-xs">
          <div className="rounded-lg bg-background/60 px-3 py-2">
            <dt className="font-sans text-[11px] text-muted-foreground">Broadcast ack</dt>
            <dd data-testid="ping-plain" className="mt-1">{ping.plain ?? '—'}</dd>
          </div>
          <div className="rounded-lg bg-background/60 px-3 py-2">
            <dt className="font-sans text-[11px] text-muted-foreground">Persist ack</dt>
            <dd data-testid="ping-persist" className={`mt-1 ${ping.persist && ping.persist !== 'ok' ? 'text-missed' : ''}`}>{ping.persist ?? '—'}</dd>
          </div>
        </dl>
        {!canPing && <p className="mt-3 text-[11px] text-muted-foreground">Needs a run with the Replay viewer connected.</p>}

        <h3 className="mt-6 text-sm font-semibold">Try next</h3>
        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted-foreground">
          <li><span className="text-foreground">Expiry:</span> set TTL to 5 s, disconnect both for 10 s, reconnect — the gap stays open on both sides.</li>
          <li><span className="text-foreground">Non-persistent:</span> switch Persist off mid-run while disconnected — those events are gone for everyone.</li>
          <li><span className="text-foreground">Limit:</span> set Replay limit to 3, disconnect for 6+ events — only the newest 3 come back.</li>
          <li><span className="text-foreground">Reload the page:</span> both viewers start from nothing; only Replay rebuilds the run.</li>
        </ul>
      </section>
    </div>
  )
}
