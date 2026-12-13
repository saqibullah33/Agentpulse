import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js'
import { AGENT_EVENT, PING_EVENT, REPLAY_LIMIT_MAX, REPLAY_LIMIT_MIN, agentEventSchema } from '../shared/events'
import { applyDelivery, emptyViewerStats, type Delivery, type ViewerStats } from '../shared/stats'
import { decodeFrame } from './frame-codec'
import {
  NetworkController,
  createInstrumentedTransport,
  type WebSocketCtor,
} from './instrumented-socket'

export type ViewerKind = 'standard' | 'replay'
export type ConnectionState = 'idle' | 'connecting' | 'joining' | 'live' | 'offline' | 'error'

export type LogKind =
  | 'ws_connecting'
  | 'ws_open'
  | 'ws_close'
  | 'ws_error'
  | 'channel_joining'
  | 'channel_joined'
  | 'channel_rejoined'
  | 'channel_error'
  | 'broadcast_sent'
  | 'persist_ack'
  | 'broadcast_received'
  | 'replay_received'
  | 'frame_out'
  | 'frame_in'

export interface LogEntry {
  id: string
  ts: number
  source: string
  kind: LogKind
  summary: string
  payload?: unknown
}

export interface ViewerSnapshot {
  name: string
  kind: ViewerKind
  connection: ConnectionState
  socketOpen: boolean
  stats: ViewerStats
  joins: number
  /** ms from the reconnect starting to the channel being joined again. */
  lastReconnectMs: number | null
  /** ms from the reconnect starting to the last replayed message of that join. */
  lastRecoveryMs: number | null
  lastDisconnectAt: number | null
  lastError: string | null
  replay: { since: number; limit: number } | null
  events: Delivery[]
}

export interface ViewerOptions {
  name: string
  kind: ViewerKind
  /** e.g. wss://<ref>.supabase.co/realtime/v1 */
  realtimeUrl: string
  apikey: string
  getAccessToken: () => Promise<string | null>
  topic: string
  /** Replay viewers only: where the first join starts replaying from (epoch ms). */
  replaySince?: number
  replayLimit?: number
  /**
   * Replay viewers only. The `since` cursor is the publisher timestamp of the last
   * event received, minus this overlap, so that clock differences cannot open a gap.
   * Overlapping deliveries are discarded by event id.
   */
  cursorOverlapMs?: number
  onLog?: (entry: LogEntry) => void
  onChange?: (snapshot: ViewerSnapshot) => void
  WebSocketImpl?: WebSocketCtor
  logFrames?: boolean
}

let logCounter = 0

export class Viewer {
  readonly name: string
  readonly kind: ViewerKind
  readonly network = new NetworkController()

  private client: RealtimeClient
  private channel: RealtimeChannel | null = null
  private opts: ViewerOptions
  private stats = emptyViewerStats()
  private events: Delivery[] = []
  private connection: ConnectionState = 'idle'
  private socketOpen = false
  private joins = 0
  private reconnectStartedAt: number | null = null
  private lastReconnectMs: number | null = null
  private lastRecoveryMs: number | null = null
  private lastDisconnectAt: number | null = null
  private lastError: string | null = null
  private replayLimit: number
  private replaySince: number
  private wantConnected = false
  private destroyed = false

  constructor(opts: ViewerOptions) {
    this.opts = opts
    this.name = opts.name
    this.kind = opts.kind
    this.replayLimit = opts.replayLimit ?? 25
    this.replaySince = opts.replaySince ?? Date.now()

    const transport = createInstrumentedTransport(
      {
        onConnecting: (url) => {
          if (this.wantConnected) this.setConnection('connecting')
          this.log('ws_connecting', 'WebSocket connecting', { url })
        },
        onOpen: (url) => {
          this.socketOpen = true
          this.log('ws_open', 'WebSocket opened', { url })
          this.emit()
        },
        onClose: (info) => {
          this.socketOpen = false
          this.lastDisconnectAt = Date.now()
          this.setConnection('offline')
          this.log(
            'ws_close',
            `WebSocket closed (code ${info.code}${info.wasClean ? ', clean' : ', unclean'})`,
            info
          )
          if (info.simulated) {
            // The SDK reconnects by itself; measure from the moment the line dropped.
            this.reconnectStartedAt = Date.now()
            this.moveReplayCursor()
          }
        },
        onError: (message) => {
          this.lastError = message
          this.log('ws_error', `Connection error: ${message}`, { message })
          this.emit()
        },
        onSend: (data) => {
          if (!opts.logFrames) return
          const frame = decodeFrame(data)
          if (frame.event === 'heartbeat') return
          this.log('frame_out', `→ ${frame.event}${frame.userEvent ? `:${frame.userEvent}` : ''}`, redactFrame(frame))
        },
        onMessage: (data) => {
          if (!opts.logFrames) return
          const frame = decodeFrame(data)
          if (frame.topic === 'phoenix') return
          this.log('frame_in', `← ${frame.event}${frame.userEvent ? `:${frame.userEvent}` : ''}`, frame)
        },
      },
      this.network,
      opts.WebSocketImpl
    )

    this.client = new RealtimeClient(opts.realtimeUrl, {
      params: { apikey: opts.apikey },
      accessToken: opts.getAccessToken,
      transport: transport as never,
      reconnectAfterMs: (tries: number) => [250, 500, 1000, 2000][tries - 1] ?? 3000,
      timeout: 8000,
    })
  }

  /** Open the WebSocket and join the channel (or re-open and rejoin after disconnect()). */
  connect(): void {
    if (this.destroyed) return
    this.wantConnected = true
    this.network.restore()
    this.reconnectStartedAt = Date.now()
    if (this.channel && this.client.isConnected()) return
    // A fresh channel per connection: the join carries the current replay cursor.
    const previous = this.channel
    this.channel = null
    const open = async () => {
      // Resolve the user's token before joining; a join sent without it is rejected by channel RLS.
      await this.client.setAuth().catch(() => undefined)
      if (this.destroyed || !this.wantConnected || this.channel) return
      this.channel = this.buildChannel()
      this.setConnection('connecting')
      this.subscribe(this.channel)
    }
    if (previous) void this.client.removeChannel(previous).catch(() => undefined).then(open)
    else void open()
  }

  /** Close the real WebSocket. Nothing is received until connect() is called again. */
  async disconnect(): Promise<void> {
    this.wantConnected = false
    await this.client.disconnect(1000, 'viewer disconnected by user')
    this.setConnection('offline')
  }

  /** Drop the socket uncleanly and keep the network unreachable for `ms`. The SDK reconnects on its own. */
  simulateNetworkFailure(ms: number): void {
    if (!this.channel) return
    this.wantConnected = true
    this.network.dropFor(ms)
  }

  /** Applies from the next join. */
  setReplayLimit(limit: number): void {
    this.replayLimit = limit
    this.moveReplayCursor()
    this.emit()
  }

  /** A viewer may broadcast on its run channel, but RLS does not let it persist. */
  async sendPing(persist: boolean): Promise<string> {
    if (!this.channel) return 'not joined'
    const payload = { from: this.name, at: Date.now() }
    this.log('broadcast_sent', `Broadcast sent: ${PING_EVENT}${persist ? ' (persist requested)' : ''}`, {
      event: PING_EVENT,
      payload,
      persist,
    })
    const result = await this.channel.send({
      type: 'broadcast',
      event: PING_EVENT,
      payload,
      ...(persist ? { persist: true } : {}),
    })
    const text = typeof result === 'string' ? result : JSON.stringify(result)
    this.log('persist_ack', `Acknowledgement: ${text}`, { result, persist })
    return text
  }

  snapshot(): ViewerSnapshot {
    return {
      name: this.name,
      kind: this.kind,
      connection: this.connection,
      socketOpen: this.socketOpen,
      stats: this.stats,
      joins: this.joins,
      lastReconnectMs: this.lastReconnectMs,
      lastRecoveryMs: this.lastRecoveryMs,
      lastDisconnectAt: this.lastDisconnectAt,
      lastError: this.lastError,
      replay: this.kind === 'replay' ? this.currentReplay() : null,
      events: this.events,
    }
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    this.wantConnected = false
    try {
      if (this.channel) await this.client.removeChannel(this.channel)
      await this.client.disconnect()
    } catch {
      // socket already gone
    }
    this.channel = null
  }

  private currentReplay(): { since: number; limit: number } {
    const overlap = this.opts.cursorOverlapMs ?? 1500
    const since =
      this.stats.lastEventTs === null
        ? this.replaySince
        : Math.max(this.replaySince, this.stats.lastEventTs - overlap)
    // Stay inside the documented range ourselves: Realtime v2.190.3 was observed to
    // return more than 100 messages when asked, so the server is not relied on to enforce it.
    const limit = Math.min(REPLAY_LIMIT_MAX, Math.max(REPLAY_LIMIT_MIN, Math.trunc(this.replayLimit)))
    return { since, limit }
  }

  private joinConfig() {
    return {
      private: true,
      broadcast:
        this.kind === 'replay'
          ? { ack: true, self: false, replay: this.currentReplay() }
          : { ack: true, self: false },
      presence: { enabled: false },
      postgres_changes: [],
    }
  }

  /**
   * The SDK rejoins with the payload of the original join. Before a rejoin the
   * replay cursor is advanced so Realtime only replays what this viewer lacks.
   */
  private moveReplayCursor(): void {
    if (this.kind !== 'replay' || !this.channel) return
    this.channel.updateJoinPayload({ config: this.joinConfig() })
  }

  private buildChannel(): RealtimeChannel {
    const config = this.joinConfig()
    const channel = this.client.channel(this.opts.topic, {
      config: { private: true, broadcast: config.broadcast },
    })
    channel.on('broadcast', { event: AGENT_EVENT }, (message) => this.onBroadcast(message))
    return channel
  }

  private subscribe(channel: RealtimeChannel): void {
    this.log('channel_joining', `Joining ${this.opts.topic}`, { topic: this.opts.topic, config: this.joinConfig() })
    channel.subscribe((status, err) => {
      if (this.destroyed) return
      if (status === 'SUBSCRIBED') {
        this.joins += 1
        const rejoin = this.joins > 1
        if (this.reconnectStartedAt !== null) {
          this.lastReconnectMs = Date.now() - this.reconnectStartedAt
        }
        this.lastError = null
        this.setConnection('live')
        this.log(
          rejoin ? 'channel_rejoined' : 'channel_joined',
          `Channel ${rejoin ? 'rejoined' : 'joined'}: ${this.opts.topic}`,
          {
            topic: this.opts.topic,
            private: true,
            replay: this.kind === 'replay' ? this.currentReplay() : 'not requested',
            joinMs: this.lastReconnectMs,
          }
        )
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        this.lastError = err?.message ?? status
        if (this.wantConnected && !this.network.offline) this.setConnection('error')
        this.log('channel_error', `Channel ${status}: ${err?.message ?? 'no details'}`, {
          status,
          message: err?.message,
        })
      } else if (status === 'CLOSED') {
        if (this.connection !== 'offline') this.setConnection('offline')
      }
    })
  }

  private onBroadcast(message: { event: string; payload?: unknown; meta?: { replayed?: boolean; id?: string } }) {
    const parsed = agentEventSchema.safeParse(message.payload)
    if (!parsed.success) return
    const replayed = message.meta?.replayed === true
    const delivery: Delivery = {
      event: parsed.data,
      replayed,
      messageId: message.meta?.id ?? null,
      receivedAt: Date.now(),
    }
    const { stats, duplicate } = applyDelivery(this.stats, delivery)
    this.stats = stats
    if (!duplicate) this.events = [...this.events, delivery].sort((a, b) => a.event.seq - b.event.seq)
    if (replayed && this.reconnectStartedAt !== null) {
      this.lastRecoveryMs = Date.now() - this.reconnectStartedAt
    }
    this.log(
      replayed ? 'replay_received' : 'broadcast_received',
      `${replayed ? 'Replay' : 'Broadcast'} received: #${parsed.data.seq} ${parsed.data.type}${duplicate ? ' (duplicate, discarded)' : ''}`,
      { event: message.event, meta: message.meta ?? null, payload: message.payload, duplicate }
    )
    this.emit()
  }

  private setConnection(next: ConnectionState) {
    this.connection = next
    this.emit()
  }

  private emit() {
    this.opts.onChange?.(this.snapshot())
  }

  private log(kind: LogKind, summary: string, payload?: unknown) {
    this.opts.onLog?.({
      id: `${this.name}-${++logCounter}`,
      ts: Date.now(),
      source: this.name,
      kind,
      summary,
      payload,
    })
  }
}

/** Never show a user's JWT in the inspector. */
function redactFrame<T extends { payload: unknown }>(frame: T): T {
  const payload = frame.payload
  if (payload && typeof payload === 'object' && 'access_token' in payload) {
    return { ...frame, payload: { ...(payload as object), access_token: '<redacted>' } }
  }
  return frame
}
