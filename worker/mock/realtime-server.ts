/**
 * MOCK Realtime server — development stand-in used ONLY when no Supabase
 * credentials are configured (AGENTPULSE_MODE=mock).
 *
 * It speaks enough of Realtime protocol 2.0.0 for the unmodified supabase-js
 * client to connect, join private channels, broadcast with `persist`, and
 * receive replayed messages with `meta.replayed`. Persisted messages live in
 * this process's memory, playing the part of `realtime.messages`.
 *
 * It is not Supabase and proves nothing about Supabase. The integration tests
 * in tests/integration run the same scenarios against a real Realtime server.
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  decodeFrame,
  encodeTextFrame,
  encodeUserBroadcast,
} from '../../src/lib/realtime/frame-codec'
import {
  REPLAY_LIMIT_DEFAULT,
  REPLAY_LIMIT_MAX,
  TTL_MAX_SECONDS,
  TTL_MIN_SECONDS,
} from '../../src/lib/shared/events'

export interface MockIdentity {
  role: 'service' | 'user'
  userId: string | null
}

export interface MockAuthorizer {
  /** Resolve the apikey / access token presented by a connection. */
  identify(token: string | null): MockIdentity | null
  canRead(identity: MockIdentity, topic: string): boolean
  canBroadcast(identity: MockIdentity, topic: string): boolean
  canPersist(identity: MockIdentity, topic: string): boolean
}

interface StoredMessage {
  id: string
  topic: string
  event: string
  payload: unknown
  insertedAt: number
  expiresAt: number
}

interface Membership {
  joinRef: string | null
  identity: MockIdentity
  private: boolean
  self: boolean
  ack: boolean
}

interface Connection {
  socket: WebSocket
  apikey: string | null
  topics: Map<string, Membership>
}

export class MockRealtimeServer {
  private wss = new WebSocketServer({ noServer: true })
  private connections = new Set<Connection>()
  private messages: StoredMessage[] = []
  private sweeper: NodeJS.Timeout

  constructor(private authorizer: MockAuthorizer) {
    this.wss.on('connection', (socket, req) => this.onConnection(socket, req))
    this.sweeper = setInterval(() => this.sweep(), 60_000)
    this.sweeper.unref()
  }

  attach(server: HttpServer): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const { pathname } = new URL(req.url ?? '/', 'http://localhost')
      if (pathname !== '/realtime/v1/websocket') {
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req))
    })
  }

  close(): void {
    clearInterval(this.sweeper)
    for (const c of this.connections) c.socket.terminate()
    this.wss.close()
  }

  /** Test helper: number of messages currently retained. */
  get retained(): number {
    return this.messages.length
  }

  purgeTopic(topic: string): void {
    this.messages = this.messages.filter((m) => m.topic !== topic)
  }

  private sweep() {
    const now = Date.now()
    this.messages = this.messages.filter((m) => m.expiresAt > now)
  }

  private onConnection(socket: WebSocket, req: IncomingMessage) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const conn: Connection = { socket, apikey: url.searchParams.get('apikey'), topics: new Map() }
    this.connections.add(conn)
    socket.binaryType = 'arraybuffer'
    socket.on('close', () => this.connections.delete(conn))
    socket.on('error', () => this.connections.delete(conn))
    socket.on('message', (data, isBinary) => {
      try {
        const frame = decodeFrame(isBinary ? (data as ArrayBuffer) : data.toString())
        this.onFrame(conn, frame)
      } catch {
        // malformed frame: ignore, as a server would log and drop
      }
    })
  }

  private reply(conn: Connection, frame: { joinRef: string | null; ref: string | null; topic: string }, status: 'ok' | 'error', response: unknown) {
    if (conn.socket.readyState !== 1) return
    conn.socket.send(encodeTextFrame(frame.joinRef, frame.ref, frame.topic, 'phx_reply', { status, response }))
  }

  private onFrame(conn: Connection, frame: ReturnType<typeof decodeFrame>) {
    if (frame.topic === 'phoenix' && frame.event === 'heartbeat') {
      this.reply(conn, frame, 'ok', {})
      return
    }
    const topic = frame.topic.replace(/^realtime:/, '')

    if (frame.event === 'phx_join') {
      this.onJoin(conn, frame, topic)
    } else if (frame.event === 'phx_leave') {
      conn.topics.delete(topic)
      this.reply(conn, frame, 'ok', {})
    } else if (frame.event === 'access_token') {
      // token refresh: nothing to do in the mock
    } else if (frame.event === 'broadcast') {
      this.onBroadcast(conn, frame, topic)
    }
  }

  private onJoin(conn: Connection, frame: ReturnType<typeof decodeFrame>, topic: string) {
    const payload = (frame.payload ?? {}) as {
      access_token?: string
      config?: {
        private?: boolean
        broadcast?: { ack?: boolean; self?: boolean; replay?: { since?: number; limit?: number } }
      }
    }
    const identity = this.authorizer.identify(payload.access_token ?? conn.apikey)
    const config = payload.config ?? {}
    const replay = config.broadcast?.replay

    if (!config.private) {
      if (replay) {
        this.reply(conn, frame, 'error', { reason: 'UnableToReplayMessages: replay requires a private channel' })
        return
      }
    } else if (!identity || !this.authorizer.canRead(identity, topic)) {
      this.reply(conn, frame, 'error', {
        reason: `Unauthorized: You do not have permissions to read from this Channel topic: ${topic}`,
      })
      return
    }

    if (replay) {
      const limit = replay.limit ?? REPLAY_LIMIT_DEFAULT
      if (
        typeof replay.since !== 'number' ||
        replay.since < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > REPLAY_LIMIT_MAX
      ) {
        this.reply(conn, frame, 'error', { reason: 'UnableToReplayMessages: invalid replay params' })
        return
      }
    }

    conn.topics.set(topic, {
      joinRef: frame.joinRef,
      identity: identity ?? { role: 'user', userId: null },
      private: config.private === true,
      self: config.broadcast?.self === true,
      ack: config.broadcast?.ack === true,
    })
    this.reply(conn, frame, 'ok', { postgres_changes: [] })

    if (replay && typeof replay.since === 'number') {
      const now = Date.now()
      const limit = replay.limit ?? REPLAY_LIMIT_DEFAULT
      // Most recent `limit` unexpired messages after `since`, delivered oldest first.
      const eligible = this.messages
        .filter((m) => m.topic === topic && m.insertedAt >= replay.since! && m.expiresAt > now)
        .slice(-limit)
      for (const m of eligible) {
        conn.socket.send(
          encodeUserBroadcast(frame.topic, m.event, m.payload, { id: m.id, replayed: true })
        )
      }
    }
  }

  private onBroadcast(conn: Connection, frame: ReturnType<typeof decodeFrame>, topic: string) {
    const membership = conn.topics.get(topic)
    if (!membership) return

    let userEvent = frame.userEvent ?? ''
    let userPayload = frame.payload
    let persist: unknown = frame.meta?.persist
    if (frame.kind === 'text') {
      const p = (frame.payload ?? {}) as { event?: string; payload?: unknown; persist?: unknown }
      userEvent = p.event ?? ''
      userPayload = p.payload
      persist = p.persist
    }

    if (!this.authorizer.canBroadcast(membership.identity, topic)) {
      if (membership.ack) this.reply(conn, frame, 'error', { error: 'unauthorized' })
      return
    }

    if (persist !== undefined && persist !== false) {
      if (!this.authorizer.canPersist(membership.identity, topic)) {
        this.reply(conn, frame, 'error', { error: 'persistence_unauthorized' })
        return
      }
      let ttl = TTL_MAX_SECONDS
      if (typeof persist === 'object' && persist !== null) {
        const requested = (persist as { ttl?: unknown }).ttl
        if (
          typeof requested !== 'number' ||
          !Number.isInteger(requested) ||
          requested < TTL_MIN_SECONDS ||
          requested > TTL_MAX_SECONDS
        ) {
          this.reply(conn, frame, 'error', { error: 'persistence_invalid_ttl' })
          return
        }
        ttl = requested
      }
      const now = Date.now()
      this.messages.push({
        id: randomUUID(),
        topic,
        event: userEvent,
        payload: userPayload,
        insertedAt: now,
        expiresAt: now + ttl * 1000,
      })
    }

    for (const other of this.connections) {
      const m = other.topics.get(topic)
      // As in Realtime, a public and a private channel with the same topic never see each other.
      if (!m || m.private !== membership.private || other.socket.readyState !== 1) continue
      if (other === conn && !membership.self) continue
      other.socket.send(encodeUserBroadcast(frame.topic, userEvent, userPayload))
    }
    if (membership.ack) this.reply(conn, frame, 'ok', {})
  }
}
