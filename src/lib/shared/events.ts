import { z } from 'zod'

/** Broadcast event names used on the run channels. */
export const AGENT_EVENT = 'agent_step'
export const TELEMETRY_EVENT = 'publisher_stats'
export const PING_EVENT = 'viewer_ping'

/** Private topic carrying the agent's execution events (persisted by the worker). */
export const runTopic = (runId: string) => `agent-run:${runId}`
/** Private topic carrying publisher counters only. Never persisted, never replayed. */
export const telemetryTopic = (runId: string) => `agent-run:${runId}:telemetry`

/** Limits documented for Realtime Replay GA (supabase-js >= 2.119, Realtime >= 2.180). */
export const REPLAY_LIMIT_MIN = 1
export const REPLAY_LIMIT_MAX = 100
export const REPLAY_LIMIT_DEFAULT = 25
export const TTL_MIN_SECONDS = 1
export const TTL_MAX_SECONDS = 259_200 // 72 hours
export const STEP_INTERVAL_MIN_MS = 250
export const STEP_INTERVAL_MAX_MS = 15_000

export const agentEventTypes = [
  'agent.initialized',
  'task.received',
  'plan.created',
  'search.started',
  'sources.retrieved',
  'tool.completed',
  'data.analyzed',
  'report.drafting',
  'report.generated',
  'task.completed',
  'task.failed',
  'task.cancelled',
] as const

export type AgentEventType = (typeof agentEventTypes)[number]

export const agentEventSchema = z.object({
  /** Application-level unique id, used for deduplication across live + replayed deliveries. */
  id: z.string().min(1),
  runId: z.string().min(1),
  /** 1-based, gapless per run. Used to detect missed events. */
  seq: z.number().int().positive(),
  type: z.enum(agentEventTypes),
  title: z.string(),
  detail: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  /** Publisher clock, epoch ms. */
  ts: z.number(),
  /** Known up front for the simulated agent; null while a real agent is still working. */
  totalSteps: z.number().int().positive().nullable(),
  final: z.boolean(),
  /** How the publisher asked Realtime to store this message. */
  persist: z.object({
    requested: z.boolean(),
    ttl: z.number().int().positive().nullable(),
  }),
})

export type AgentEvent = z.infer<typeof agentEventSchema>

/** One line of the publisher's manifest: delivery facts about a sequence number, no content. */
export const manifestEntrySchema = z.object({
  seq: z.number().int().positive(),
  sentAt: z.number(),
  persistRequested: z.boolean(),
  ttl: z.number().int().positive().nullable(),
  /** Result of send() with ack: 'ok' or a Realtime error code such as persistence_unauthorized. */
  ack: z.string(),
  ackMs: z.number(),
})

export type ManifestEntry = z.infer<typeof manifestEntrySchema>

export const runStatuses = ['queued', 'running', 'completed', 'failed', 'cancelled'] as const
export type RunStatus = (typeof runStatuses)[number]

export const telemetrySchema = z.object({
  runId: z.string(),
  workerId: z.string(),
  status: z.enum(runStatuses),
  published: z.number().int().nonnegative(),
  persistedOk: z.number().int().nonnegative(),
  persistFailures: z.number().int().nonnegative(),
  totalSteps: z.number().int().positive().nullable(),
  /** Most recent entries (capped), oldest first. */
  manifest: z.array(manifestEntrySchema),
  emittedAt: z.number(),
})

export type PublisherTelemetry = z.infer<typeof telemetrySchema>

export const MANIFEST_CAP = 150
