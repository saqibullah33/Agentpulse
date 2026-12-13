'use client'

import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicConfig } from '@/app/api/config/route'
import { configureBrowserSupabase, getBrowserSupabase } from '@/lib/client/supabase'
import { Viewer, type LogEntry, type ViewerKind, type ViewerSnapshot } from '@/lib/realtime/viewer'
import {
  REPLAY_LIMIT_DEFAULT,
  TELEMETRY_EVENT,
  runTopic,
  telemetrySchema,
  telemetryTopic,
  type PublisherTelemetry,
} from '@/lib/shared/events'
import { isActive, type AgentMode, type AgentRun } from '@/lib/shared/runs'

export type ViewerId = 'standard' | 'replay' | 'late'

export interface DemoSettings {
  task: string
  mode: AgentMode
  stepIntervalMs: number
  replayLimit: number
  persist: boolean
  ttlSeconds: number | null
}

export interface GuideState {
  running: boolean
  step: number
  caption: string
}

export type AuthState = 'loading' | 'signed_out' | 'ready'

const DEFAULT_SETTINGS: DemoSettings = {
  task: 'Research how Supabase Realtime Replay recovers missed Broadcast messages',
  mode: 'simulated',
  stepIntervalMs: 2000,
  replayLimit: REPLAY_LIMIT_DEFAULT,
  persist: true,
  ttlSeconds: null,
}

const RUN_KEY = 'agentpulse:run'
const LOG_CAP = 800
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`)
  return json as T
}

export function useDemo() {
  const [config, setConfig] = useState<PublicConfig | null>(null)
  const [auth, setAuth] = useState<AuthState>('loading')
  const [userLabel, setUserLabel] = useState<string | null>(null)
  const [run, setRun] = useState<AgentRun | null>(null)
  const [telemetry, setTelemetry] = useState<PublisherTelemetry | null>(null)
  const [viewers, setViewers] = useState<Partial<Record<ViewerId, ViewerSnapshot>>>({})
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [settings, setSettings] = useState<DemoSettings>(DEFAULT_SETTINGS)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [guide, setGuide] = useState<GuideState>({ running: false, step: 0, caption: '' })

  const viewerRefs = useRef<Partial<Record<ViewerId, Viewer>>>({})
  const control = useRef<{ client: RealtimeClient; channel: RealtimeChannel } | null>(null)
  const configRef = useRef<PublicConfig | null>(null)
  const runRef = useRef<AgentRun | null>(null)
  const telemetryRef = useRef<PublisherTelemetry | null>(null)
  const viewersRef = useRef<Partial<Record<ViewerId, ViewerSnapshot>>>({})
  const settingsRef = useRef(settings)
  const loggedSeq = useRef(0)
  const guideToken = useRef(0)
  const logBuffer = useRef<LogEntry[]>([])
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    settingsRef.current = settings
  }, [settings])

  const pushLog = useCallback((entry: LogEntry) => {
    logBuffer.current.push(entry)
    if (flushTimer.current) return
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null
      const pending = logBuffer.current
      logBuffer.current = []
      setLogs((prev) => [...prev, ...pending].slice(-LOG_CAP))
    }, 80)
  }, [])

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    const cfg = configRef.current
    if (!cfg) return null
    if (cfg.mode === 'mock') return cfg.mockToken
    const { data } = await getBrowserSupabase()!.auth.getSession()
    return data.session?.access_token ?? null
  }, [])

  // ---- bootstrap: config + auth -------------------------------------------------
  useEffect(() => {
    let cancelled = false
    let unsubscribe: (() => void) | undefined
    ;(async () => {
      try {
        const cfg = await api<PublicConfig>('/api/config')
        if (cancelled) return
        configRef.current = cfg
        setConfig(cfg)
        if (cfg.mode === 'mock') {
          setUserLabel('Mock user')
          setAuth('ready')
          return
        }
        const supabase = configureBrowserSupabase(cfg.supabaseUrl!, cfg.apikey)
        const { data } = await supabase.auth.getSession()
        if (cancelled) return
        const label = (u: { email?: string | null; is_anonymous?: boolean } | undefined) =>
          u ? (u.is_anonymous ? 'Guest' : (u.email ?? 'Signed in')) : null
        setUserLabel(label(data.session?.user))
        setAuth(data.session ? 'ready' : 'signed_out')
        const sub = supabase.auth.onAuthStateChange((_event, session) => {
          setUserLabel(label(session?.user))
          setAuth(session ? 'ready' : 'signed_out')
        })
        unsubscribe = () => sub.data.subscription.unsubscribe()
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load configuration')
      }
    })()
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [])

  // ---- realtime plumbing --------------------------------------------------------
  const onViewerChange = useCallback((id: ViewerId, snapshot: ViewerSnapshot) => {
    viewersRef.current = { ...viewersRef.current, [id]: snapshot }
    setViewers(viewersRef.current)
  }, [])

  const createViewer = useCallback(
    (id: ViewerId, kind: ViewerKind, target: AgentRun, name: string) => {
      const cfg = configRef.current!
      const viewer: Viewer = new Viewer({
        name,
        kind,
        realtimeUrl: cfg.realtimeUrl,
        apikey: cfg.apikey,
        getAccessToken,
        topic: runTopic(target.id),
        // Replay from just before the run was created: everything this run ever persisted.
        replaySince: Date.parse(target.created_at) - 2000,
        replayLimit: settingsRef.current.replayLimit,
        logFrames: true,
        onLog: pushLog,
        // A replaced viewer may still emit while its socket closes; ignore it.
        onChange: (snapshot) => viewerRefs.current[id] === viewer && onViewerChange(id, snapshot),
      })
      viewerRefs.current[id] = viewer
      onViewerChange(id, viewer.snapshot())
      return viewer
    },
    [getAccessToken, onViewerChange, pushLog]
  )

  const refreshRun = useCallback(async (id: string) => {
    try {
      const { run: fresh } = await api<{ run: AgentRun }>(`/api/runs/${id}`)
      if (runRef.current?.id === id) {
        runRef.current = fresh
        setRun(fresh)
      }
      return fresh
    } catch {
      return null
    }
  }, [])

  const openControl = useCallback(
    (target: AgentRun) => {
      const cfg = configRef.current!
      // Control-plane connection: publisher counters only. It is never used to
      // deliver or recover agent events, and the viewer controls do not touch it.
      const client = new RealtimeClient(cfg.realtimeUrl, {
        params: { apikey: cfg.apikey },
        accessToken: getAccessToken,
      })
      const channel = client.channel(telemetryTopic(target.id), { config: { private: true } })
      channel.on('broadcast', { event: TELEMETRY_EVENT }, (message) => {
        const parsed = telemetrySchema.safeParse(message.payload)
        if (!parsed.success || parsed.data.runId !== runRef.current?.id) return
        const t = parsed.data
        telemetryRef.current = t
        setTelemetry(t)
        for (const entry of t.manifest) {
          if (entry.seq <= loggedSeq.current) continue
          loggedSeq.current = entry.seq
          pushLog({
            id: `pub-sent-${t.runId}-${entry.seq}`,
            ts: entry.sentAt,
            source: 'publisher',
            kind: 'broadcast_sent',
            summary: `Broadcast sent: #${entry.seq}${entry.persistRequested ? ` · persist ${entry.ttl ? `{ ttl: ${entry.ttl} }` : 'true'}` : ' · no persist'}`,
            payload: { seq: entry.seq, persist: entry.persistRequested ? (entry.ttl ? { ttl: entry.ttl } : true) : undefined, reportedBy: 'publisher telemetry' },
          })
          pushLog({
            id: `pub-ack-${t.runId}-${entry.seq}`,
            ts: entry.sentAt + entry.ackMs,
            source: 'publisher',
            kind: 'persist_ack',
            summary: entry.persistRequested
              ? `Persistence acknowledgement #${entry.seq}: ${entry.ack} (${entry.ackMs} ms)`
              : `Acknowledgement #${entry.seq}: ${entry.ack} — not persisted`,
            payload: { ...entry, reportedBy: 'publisher telemetry' },
          })
        }
        if (!isActive(t.status)) void refreshRun(t.runId)
      })
      control.current = { client, channel }
      void client
        .setAuth()
        .catch(() => undefined)
        .then(() => {
          if (control.current?.channel !== channel) return
          channel.subscribe((state) => {
            // Counters are only broadcast on change, so read the run row once in case it already finished.
            if (state === 'SUBSCRIBED') void refreshRun(target.id)
          })
        })
    },
    [getAccessToken, pushLog, refreshRun]
  )

  const teardown = useCallback(async () => {
    guideToken.current++
    setGuide({ running: false, step: 0, caption: '' })
    const all = Object.values(viewerRefs.current)
    viewerRefs.current = {}
    await Promise.allSettled(all.map((v) => v?.destroy()))
    if (control.current) {
      const { client, channel } = control.current
      control.current = null
      await client.removeChannel(channel).catch(() => undefined)
      await client.disconnect().catch(() => undefined)
    }
    viewersRef.current = {}
    telemetryRef.current = null
    loggedSeq.current = 0
    setViewers({})
    setTelemetry(null)
  }, [])

  const attach = useCallback(
    (target: AgentRun) => {
      runRef.current = target
      setRun(target)
      localStorage.setItem(RUN_KEY, target.id)
      openControl(target)
      createViewer('standard', 'standard', target, 'standard').connect()
      createViewer('replay', 'replay', target, 'replay').connect()
    },
    [createViewer, openControl]
  )

  // Resume the last run after a page reload. Both viewers start from nothing:
  // only the Replay viewer can get the earlier events back.
  useEffect(() => {
    if (auth !== 'ready' || runRef.current) return
    const saved = localStorage.getItem(RUN_KEY)
    if (!saved) return
    let cancelled = false
    api<{ run: AgentRun }>(`/api/runs/${saved}`)
      .then(({ run: existing }) => {
        if (cancelled || runRef.current) return
        setSettings((s) => ({
          ...s,
          task: existing.task,
          mode: existing.mode,
          stepIntervalMs: existing.step_interval_ms,
          persist: existing.persist,
          ttlSeconds: existing.ttl_seconds,
        }))
        attach(existing)
      })
      .catch(() => localStorage.removeItem(RUN_KEY))
    return () => {
      cancelled = true
    }
  }, [auth, attach])

  useEffect(() => () => void teardown(), [teardown])

  // ---- actions ------------------------------------------------------------------
  const guarded = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setError(null)
    try {
      return await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      return undefined
    }
  }, [])

  const start = useCallback(async () => {
    setBusy(true)
    const created = await guarded(async () => {
      const previous = runRef.current
      if (previous && isActive(telemetryRef.current?.status ?? previous.status)) {
        await api(`/api/runs/${previous.id}/stop`, { method: 'POST' }).catch(() => undefined)
      }
      await teardown()
      setLogs([])
      logBuffer.current = []
      const s = settingsRef.current
      const { run: fresh } = await api<{ run: AgentRun }>('/api/runs', {
        method: 'POST',
        body: JSON.stringify({
          task: s.task,
          mode: s.mode,
          stepIntervalMs: s.stepIntervalMs,
          persist: s.persist,
          ttlSeconds: s.ttlSeconds,
        }),
      })
      attach(fresh)
      return fresh
    })
    setBusy(false)
    return created
  }, [attach, guarded, teardown])

  const stop = useCallback(async () => {
    const id = runRef.current?.id
    if (!id) return
    guideToken.current++
    setGuide((g) => ({ ...g, running: false }))
    await guarded(async () => {
      const { run: fresh } = await api<{ run: AgentRun }>(`/api/runs/${id}/stop`, { method: 'POST' })
      runRef.current = fresh
      setRun(fresh)
    })
  }, [guarded])

  const reset = useCallback(async () => {
    setBusy(true)
    const id = runRef.current?.id
    await teardown()
    runRef.current = null
    setRun(null)
    setLogs([])
    logBuffer.current = []
    setError(null)
    localStorage.removeItem(RUN_KEY)
    if (id) await api(`/api/runs/${id}`, { method: 'DELETE' }).catch(() => undefined)
    setBusy(false)
  }, [teardown])

  const disconnect = useCallback(async (id: ViewerId) => {
    await viewerRefs.current[id]?.disconnect()
  }, [])

  const reconnect = useCallback((id: ViewerId) => {
    const viewer = viewerRefs.current[id]
    if (!viewer) return
    if (viewer.kind === 'replay') viewer.setReplayLimit(settingsRef.current.replayLimit)
    viewer.connect()
  }, [])

  const disconnectBoth = useCallback(async () => {
    await Promise.all([disconnect('standard'), disconnect('replay')])
  }, [disconnect])

  const reconnectBoth = useCallback(() => {
    reconnect('standard')
    reconnect('replay')
  }, [reconnect])

  const networkFailure = useCallback((ms: number) => {
    for (const id of ['standard', 'replay'] as const) viewerRefs.current[id]?.simulateNetworkFailure(ms)
  }, [])

  const updateSettings = useCallback(
    (patch: Partial<DemoSettings>) => {
      setSettings((s) => ({ ...s, ...patch }))
      if (patch.replayLimit !== undefined) {
        for (const v of Object.values(viewerRefs.current)) {
          if (v?.kind === 'replay') v.setReplayLimit(patch.replayLimit)
        }
      }
      const current = runRef.current
      const live: Record<string, unknown> = {}
      if (patch.stepIntervalMs !== undefined) live.stepIntervalMs = patch.stepIntervalMs
      if (patch.persist !== undefined) live.persist = patch.persist
      if (patch.ttlSeconds !== undefined) live.ttlSeconds = patch.ttlSeconds
      if (current && isActive(telemetryRef.current?.status ?? current.status) && Object.keys(live).length) {
        void guarded(() => api(`/api/runs/${current.id}`, { method: 'PATCH', body: JSON.stringify(live) }))
      }
    },
    [guarded]
  )

  const addLateJoiner = useCallback(
    (kind: ViewerKind) => {
      const target = runRef.current
      if (!target) return
      void viewerRefs.current.late?.destroy()
      createViewer('late', kind, target, `late-${kind}`).connect()
    },
    [createViewer]
  )

  const removeLateJoiner = useCallback(() => {
    void viewerRefs.current.late?.destroy()
    delete viewerRefs.current.late
    const next = { ...viewersRef.current }
    delete next.late
    viewersRef.current = next
    setViewers(next)
  }, [])

  const sendPing = useCallback(async (id: ViewerId, persist: boolean) => {
    return (await viewerRefs.current[id]?.sendPing(persist)) ?? 'not connected'
  }, [])

  const clearLogs = useCallback(() => {
    logBuffer.current = []
    setLogs([])
  }, [])

  /** Scripted version of the headline demo, using the same controls a person would click. */
  const runGuide = useCallback(async () => {
    const token = ++guideToken.current
    const alive = () => guideToken.current === token
    const say = (step: number, caption: string) => alive() && setGuide({ running: true, step, caption })
    const published = () => Math.max(telemetryRef.current?.published ?? 0, runRef.current?.events_published ?? 0)
    const finished = () => !isActive(telemetryRef.current?.status ?? runRef.current?.status ?? 'running')
    const waitFor = async (check: () => boolean, timeoutMs = 60_000) => {
      const deadline = Date.now() + timeoutMs
      while (alive() && !check() && Date.now() < deadline) await sleep(150)
      return alive() && check()
    }

    say(1, 'Starting the agent. Both viewers open their own WebSocket and join the same private channel.')
    // The guide's gap is 5+ events; keep the Replay limit large enough to recover all of it.
    const forGuide = (s: DemoSettings): DemoSettings => ({
      ...s,
      mode: 'simulated',
      persist: true,
      ttlSeconds: null,
      stepIntervalMs: Math.min(s.stepIntervalMs, 1500),
      replayLimit: Math.max(s.replayLimit, REPLAY_LIMIT_DEFAULT),
    })
    setSettings(forGuide)
    settingsRef.current = forGuide(settingsRef.current)
    const created = await start()
    // start() tears down the previous run, which cancels any guide; re-arm this one.
    if (guideToken.current === token + 1) guideToken.current = token
    if (!created || !alive()) return setGuide({ running: false, step: 0, caption: '' })

    say(2, 'Both viewers are receiving live events from the worker.')
    if (!(await waitFor(() => published() >= 3 && (viewersRef.current.standard?.stats.live ?? 0) >= 3))) return
    const mark = published()

    say(3, 'Closing both WebSockets. The agent has no idea — it keeps publishing.')
    await disconnectBoth()
    if (!(await waitFor(() => published() >= mark + 5 || finished()))) return

    say(4, 'Reconnecting both viewers. Standard Broadcast has a permanent gap; Replay asks Supabase for what it missed.')
    reconnectBoth()
    if (!(await waitFor(() => viewersRef.current.replay?.connection === 'live' && viewersRef.current.standard?.connection === 'live'))) return
    await sleep(1200)

    say(5, 'Both viewers are live again. Watch the remaining events arrive on both sides.')
    await waitFor(finished, 120_000)
    if (alive()) setGuide({ running: false, step: 6, caption: 'Done. Compare the two columns: same publisher, same channel — only Replay filled the gap.' })
  }, [disconnectBoth, reconnectBoth, start])

  const signInGuest = useCallback(
    () =>
      guarded(async () => {
        const { error: e } = await getBrowserSupabase()!.auth.signInAnonymously()
        if (e) throw new Error(e.message)
      }),
    [guarded]
  )

  const signInEmail = useCallback(
    (email: string, password: string, create: boolean) =>
      guarded(async () => {
        const supabase = getBrowserSupabase()!
        const { data, error: e } = create
          ? await supabase.auth.signUp({ email, password })
          : await supabase.auth.signInWithPassword({ email, password })
        if (e) throw new Error(e.message)
        if (create && !data.session) throw new Error('Check your inbox to confirm your email, then sign in.')
      }),
    [guarded]
  )

  const signOut = useCallback(async () => {
    await reset()
    await getBrowserSupabase()?.auth.signOut()
  }, [reset])

  const status = telemetry?.status ?? run?.status ?? null
  const published = Math.max(telemetry?.published ?? 0, run?.events_published ?? 0)

  return {
    config,
    auth,
    userLabel,
    run,
    status,
    published,
    telemetry,
    viewers,
    logs,
    settings,
    error,
    busy,
    guide,
    actions: {
      start,
      stop,
      reset,
      disconnect,
      reconnect,
      disconnectBoth,
      reconnectBoth,
      networkFailure,
      updateSettings,
      addLateJoiner,
      removeLateJoiner,
      sendPing,
      clearLogs,
      runGuide,
      signInGuest,
      signInEmail,
      signOut,
      dismissError: () => setError(null),
    },
  }
}

export type Demo = ReturnType<typeof useDemo>
