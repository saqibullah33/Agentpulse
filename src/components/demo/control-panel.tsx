'use client'

import { Play, RotateCcw, Square, Unplug, PlugZap, WifiOff, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import type { Demo } from '@/hooks/use-demo'
import {
  REPLAY_LIMIT_MAX,
  REPLAY_LIMIT_MIN,
  STEP_INTERVAL_MAX_MS,
  STEP_INTERVAL_MIN_MS,
  TTL_MAX_SECONDS,
} from '@/lib/shared/events'
import { isActive } from '@/lib/shared/runs'
import { ttlLabel } from './format'

const TTL_PRESETS: (number | null)[] = [5, 15, 60, 3600, null]

function Field({ label, value, hint, children }: { label: string; value: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="font-mono text-xs tabular-nums">{value}</span>
      </div>
      <div className="mt-2">{children}</div>
      {hint && <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function ControlPanel({ demo }: { demo: Demo }) {
  const { settings, actions, status, viewers, busy, guide, config } = demo
  const active = status !== null && isActive(status)
  const hasRun = demo.run !== null
  const anyOnline = [viewers.standard, viewers.replay].some((v) => v?.socketOpen)
  const anyOffline = [viewers.standard, viewers.replay].some((v) => v && !v.socketOpen)
  const single = (v: number | readonly number[]) => (typeof v === 'number' ? v : v[0])

  return (
    <section aria-label="Controls" className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-end gap-3 p-4">
        <div className="min-w-[240px] flex-1">
          <label htmlFor="task" className="text-xs font-medium text-muted-foreground">Agent task</label>
          <Input
            id="task"
            className="mt-1.5"
            value={settings.task}
            maxLength={500}
            disabled={active}
            onChange={(e) => actions.updateSettings({ task: e.target.value })}
          />
        </div>
        <div>
          <span className="text-xs font-medium text-muted-foreground">Agent</span>
          <div className="mt-1.5 flex rounded-lg border p-0.5" role="radiogroup" aria-label="Agent type">
            {(['simulated', 'openai'] as const).map((mode) => {
              const unavailable = mode === 'openai' && !config?.openaiConfigured
              return (
                <button
                  key={mode}
                  role="radio"
                  aria-checked={settings.mode === mode}
                  disabled={active || unavailable}
                  title={unavailable ? 'Set OPENAI_API_KEY on the server and worker to enable' : undefined}
                  onClick={() => actions.updateSettings({ mode })}
                  className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    settings.mode === mode ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {mode === 'simulated' ? 'Simulated' : 'OpenAI'}
                </button>
              )
            })}
          </div>
        </div>
        <div className="flex gap-2">
          {active ? (
            <Button variant="destructive" size="lg" onClick={actions.stop}>
              <Square /> Stop agent
            </Button>
          ) : (
            <Button size="lg" disabled={busy || guide.running || settings.task.trim().length < 3} onClick={() => void actions.start()}>
              <Play /> Start agent
            </Button>
          )}
          <Button variant="outline" size="lg" disabled={busy || guide.running} onClick={() => void actions.runGuide()}>
            <Sparkles /> Guided demo
          </Button>
          <Button variant="ghost" size="lg" disabled={busy || !hasRun} onClick={() => void actions.reset()}>
            <RotateCcw /> Reset
          </Button>
        </div>
      </div>

      <div className="grid gap-x-8 gap-y-5 border-t p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Agent speed" value={`${(settings.stepIntervalMs / 1000).toFixed(2)} s / step`} hint={settings.mode === 'openai' ? 'Simulated agent only. The OpenAI agent publishes as the model works.' : 'Applies to the running agent within a moment.'}>
          <Slider
            aria-label="Agent step interval"
            min={STEP_INTERVAL_MIN_MS}
            max={5000}
            step={250}
            value={[Math.min(settings.stepIntervalMs, 5000)]}
            onValueChange={(v) => actions.updateSettings({ stepIntervalMs: Math.min(STEP_INTERVAL_MAX_MS, single(v)) })}
          />
        </Field>
        <Field label="Replay limit" value={`${settings.replayLimit} msgs`} hint={`Sent on the Replay viewer's next join. Documented range ${REPLAY_LIMIT_MIN}–${REPLAY_LIMIT_MAX}.`}>
          <Slider
            aria-label="Replay limit"
            min={REPLAY_LIMIT_MIN}
            max={REPLAY_LIMIT_MAX}
            step={1}
            value={[settings.replayLimit]}
            onValueChange={(v) => actions.updateSettings({ replayLimit: single(v) })}
          />
        </Field>
        <Field label="Message TTL" value={ttlLabel(settings.ttlSeconds)} hint={`How long Replay can return each message (max ${TTL_MAX_SECONDS.toLocaleString()} s).`}>
          <div className="flex gap-1" role="radiogroup" aria-label="Message TTL">
            {TTL_PRESETS.map((ttl) => (
              <button
                key={String(ttl)}
                role="radio"
                aria-checked={settings.ttlSeconds === ttl}
                disabled={!settings.persist}
                onClick={() => actions.updateSettings({ ttlSeconds: ttl })}
                className={`h-7 flex-1 rounded-md border text-[11px] font-medium transition-colors disabled:opacity-40 ${
                  settings.ttlSeconds === ttl ? 'border-primary/60 bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {ttl === null ? 'max' : ttl < 60 ? `${ttl}s` : ttl < 3600 ? `${ttl / 60}m` : `${ttl / 3600}h`}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Persist messages" value={settings.persist ? 'persist: on' : 'persist: off'} hint="Off = plain Broadcast. Nothing sent while off can be replayed.">
          <Switch
            aria-label="Persist messages"
            checked={settings.persist}
            onCheckedChange={(checked) => actions.updateSettings({ persist: checked })}
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t p-4">
        <span className="mr-1 text-xs font-medium text-muted-foreground">Both viewers</span>
        <Button variant="outline" disabled={!hasRun || !anyOnline} onClick={() => void actions.disconnectBoth()}>
          <Unplug /> Disconnect both
        </Button>
        <Button variant="outline" disabled={!hasRun || !anyOffline} onClick={actions.reconnectBoth}>
          <PlugZap /> Reconnect both
        </Button>
        <Button variant="outline" disabled={!hasRun || !anyOnline} onClick={() => actions.networkFailure(6000)}>
          <WifiOff /> Simulate network failure (6 s)
        </Button>
        <p className="ml-auto max-w-md text-[11px] leading-snug text-muted-foreground">
          Disconnect closes each viewer&apos;s real WebSocket. The agent runs in a separate worker process and never notices.
        </p>
      </div>
    </section>
  )
}
