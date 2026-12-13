'use client'

import { Check, ChevronRight, Copy, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { LogEntry, LogKind } from '@/lib/realtime/viewer'
import { time } from './format'

const KIND: Record<LogKind, { label: string; tone: string; group: string }> = {
  ws_connecting: { label: 'WS CONNECTING', tone: 'text-muted-foreground', group: 'socket' },
  ws_open: { label: 'WS OPENED', tone: 'text-primary', group: 'socket' },
  ws_close: { label: 'WS CLOSED', tone: 'text-missed', group: 'socket' },
  ws_error: { label: 'ERROR', tone: 'text-missed', group: 'socket' },
  channel_joining: { label: 'JOINING', tone: 'text-muted-foreground', group: 'channel' },
  channel_joined: { label: 'JOINED', tone: 'text-primary', group: 'channel' },
  channel_rejoined: { label: 'REJOINED', tone: 'text-primary', group: 'channel' },
  channel_error: { label: 'CHANNEL ERROR', tone: 'text-missed', group: 'channel' },
  broadcast_sent: { label: 'SENT', tone: 'text-warn', group: 'publish' },
  persist_ack: { label: 'ACK', tone: 'text-warn', group: 'publish' },
  broadcast_received: { label: 'LIVE', tone: 'text-live', group: 'receive' },
  replay_received: { label: 'REPLAYED', tone: 'text-replayed', group: 'receive' },
  frame_out: { label: 'FRAME ↑', tone: 'text-muted-foreground', group: 'frames' },
  frame_in: { label: 'FRAME ↓', tone: 'text-muted-foreground', group: 'frames' },
}

const GROUPS = [
  ['socket', 'Socket'],
  ['channel', 'Channel'],
  ['publish', 'Sent + acks'],
  ['receive', 'Received'],
  ['frames', 'Raw frames'],
] as const

function Entry({ entry }: { entry: LogEntry }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const kind = KIND[entry.kind]
  const json = useMemo(() => (open ? JSON.stringify(entry.payload ?? null, null, 2) : ''), [open, entry.payload])

  return (
    <li data-testid="inspector-entry" data-kind={entry.kind} data-source={entry.source} className="border-b border-border/50">
      <button
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-xs hover:bg-muted/40"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight className={`size-3 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
        <time className="shrink-0 text-muted-foreground">{time(entry.ts)}</time>
        <span className="w-20 shrink-0 truncate text-muted-foreground">{entry.source}</span>
        <span className={`w-28 shrink-0 font-semibold ${kind.tone}`}>{kind.label}</span>
        <span className="min-w-0 flex-1 truncate">{entry.summary}</span>
      </button>
      {open && (
        <div className="relative bg-background/70 px-3 py-2">
          <Button
            variant="ghost"
            size="xs"
            className="absolute top-2 right-3"
            onClick={async () => {
              await navigator.clipboard.writeText(json)
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
          >
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy JSON'}
          </Button>
          <pre className="thin-scroll max-h-72 overflow-auto pr-24 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">{json}</pre>
        </div>
      )}
    </li>
  )
}

export function Inspector({ logs, onClear }: { logs: LogEntry[]; onClear: () => void }) {
  const [groups, setGroups] = useState<Record<string, boolean>>({ socket: true, channel: true, publish: true, receive: true, frames: false })
  const [source, setSource] = useState('all')
  const [follow, setFollow] = useState(true)
  const listRef = useRef<HTMLDivElement>(null)

  const sources = useMemo(() => ['all', ...new Set(logs.map((l) => l.source))], [logs])
  const visible = useMemo(
    () => logs.filter((l) => groups[KIND[l.kind].group] && (source === 'all' || l.source === source)),
    [logs, groups, source]
  )

  useEffect(() => {
    if (follow && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [visible.length, follow])

  return (
    <section aria-label="WebSocket inspector" className="rounded-xl border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b p-3">
        <h2 className="mr-2 text-sm font-semibold">WebSocket inspector</h2>
        {GROUPS.map(([key, label]) => (
          <button
            key={key}
            aria-pressed={groups[key]}
            onClick={() => setGroups((g) => ({ ...g, [key]: !g[key] }))}
            className={`h-6 rounded-md border px-2 text-[11px] font-medium transition-colors ${
              groups[key] ? 'border-primary/50 bg-primary/10 text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
        <label className="ml-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          Source
          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="h-6 rounded-md border bg-background px-1.5 text-[11px] text-foreground"
          >
            {sources.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[var(--primary)]" />
          Follow
        </label>
        <Button variant="ghost" size="xs" onClick={onClear}><Trash2 /> Clear</Button>
      </header>
      <div ref={listRef} className="thin-scroll h-80 overflow-y-auto" role="log" aria-label="Inspector entries">
        {visible.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            Socket, channel and message activity for every connection appears here. Click an entry for its raw JSON.
          </p>
        ) : (
          <ol>{visible.map((entry) => <Entry key={entry.id} entry={entry} />)}</ol>
        )}
      </div>
      <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
        LIVE vs REPLAYED comes from <code className="font-mono">meta.replayed</code> on the message as delivered by Supabase Realtime.
        Publisher SENT/ACK entries are reported by the worker; it is a separate process.
      </p>
    </section>
  )
}
