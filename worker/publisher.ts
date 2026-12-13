import { randomUUID } from 'node:crypto'
import type { RealtimeChannel, RealtimeClient } from '@supabase/realtime-js'
import {
  AGENT_EVENT,
  MANIFEST_CAP,
  TELEMETRY_EVENT,
  runTopic,
  telemetryTopic,
  type AgentEvent,
  type AgentEventType,
  type ManifestEntry,
  type PublisherTelemetry,
  type RunStatus,
} from '../src/lib/shared/events'

export interface StepDraft {
  type: AgentEventType
  title: string
  detail?: string
  data?: Record<string, unknown>
  final?: boolean
}

export interface PersistSetting {
  persist: boolean
  ttlSeconds: number | null
}

function joined(channel: RealtimeChannel, label: string, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: join timed out`)), timeoutMs)
    channel.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        clearTimeout(timer)
        resolve()
      } else if (status === 'CHANNEL_ERROR') {
        // The SDK retries joins; only give up when the timer fires.
        console.warn(`[publisher] ${label}: ${err?.message ?? 'channel error'}`)
      }
    })
  })
}

/**
 * Publishes one run's execution events over Supabase Realtime Broadcast.
 *
 * Events are sent with `ack: true`, so each send() resolves only once Realtime
 * has stored the message (or reports why it could not). Nothing is written to
 * an application table: Realtime's own storage is the only copy.
 */
export class RunPublisher {
  private events: RealtimeChannel
  private telemetry: RealtimeChannel
  private seq = 0
  private persistedOk = 0
  private persistFailures = 0
  private manifest: ManifestEntry[] = []

  private constructor(
    private client: RealtimeClient,
    private runId: string,
    private workerId: string
  ) {
    const config = { private: true, broadcast: { ack: true, self: false } }
    this.events = client.channel(runTopic(runId), { config })
    this.telemetry = client.channel(telemetryTopic(runId), { config })
  }

  static async open(client: RealtimeClient, runId: string, workerId: string): Promise<RunPublisher> {
    const publisher = new RunPublisher(client, runId, workerId)
    await Promise.all([
      joined(publisher.events, 'events channel'),
      joined(publisher.telemetry, 'telemetry channel'),
    ])
    return publisher
  }

  get counters() {
    return { published: this.seq, persistedOk: this.persistedOk, persistFailures: this.persistFailures }
  }

  async publish(
    draft: StepDraft,
    setting: PersistSetting,
    totalSteps: number | null
  ): Promise<{ event: AgentEvent; ack: string }> {
    const event: AgentEvent = {
      id: randomUUID(),
      runId: this.runId,
      seq: ++this.seq,
      type: draft.type,
      title: draft.title,
      detail: draft.detail,
      data: draft.data,
      ts: Date.now(),
      totalSteps,
      final: draft.final === true,
      persist: { requested: setting.persist, ttl: setting.persist ? setting.ttlSeconds : null },
    }

    const persist = !setting.persist
      ? undefined
      : setting.ttlSeconds === null
        ? true
        : { ttl: setting.ttlSeconds }

    const started = Date.now()
    let ack: string
    try {
      const result = await this.events.send({
        type: 'broadcast',
        event: AGENT_EVENT,
        payload: event,
        ...(persist === undefined ? {} : { persist }),
      })
      ack = typeof result === 'string' ? result : 'error'
    } catch (error) {
      ack = error instanceof Error ? error.message : 'error'
    }

    if (setting.persist) {
      if (ack === 'ok') this.persistedOk++
      else this.persistFailures++
    }
    this.manifest.push({
      seq: event.seq,
      sentAt: event.ts,
      persistRequested: setting.persist,
      ttl: event.persist.ttl,
      ack,
      ackMs: Date.now() - started,
    })
    if (this.manifest.length > MANIFEST_CAP) this.manifest.shift()
    return { event, ack }
  }

  /** Publisher counters for the dashboard. Deliberately not persisted and content-free. */
  async sendTelemetry(status: RunStatus, totalSteps: number | null): Promise<void> {
    const payload: PublisherTelemetry = {
      runId: this.runId,
      workerId: this.workerId,
      status,
      published: this.seq,
      persistedOk: this.persistedOk,
      persistFailures: this.persistFailures,
      totalSteps,
      manifest: this.manifest,
      emittedAt: Date.now(),
    }
    try {
      await this.telemetry.send({ type: 'broadcast', event: TELEMETRY_EVENT, payload })
    } catch {
      // telemetry is best effort
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      this.client.removeChannel(this.events),
      this.client.removeChannel(this.telemetry),
    ])
  }
}
