import { z } from 'zod'
import {
  STEP_INTERVAL_MAX_MS,
  STEP_INTERVAL_MIN_MS,
  TTL_MAX_SECONDS,
  TTL_MIN_SECONDS,
  type RunStatus,
} from './events'

export const agentModes = ['simulated', 'openai'] as const
export type AgentMode = (typeof agentModes)[number]

export interface AgentRun {
  id: string
  owner_id: string
  task: string
  mode: AgentMode
  status: RunStatus
  step_interval_ms: number
  persist: boolean
  ttl_seconds: number | null
  stop_requested: boolean
  total_steps: number | null
  events_published: number
  events_persisted: number
  persist_failures: number
  final_report: string | null
  sources: { title: string; url: string }[]
  error: string | null
  worker_id: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  heartbeat_at: string | null
}

const stepInterval = z.number().int().min(STEP_INTERVAL_MIN_MS).max(STEP_INTERVAL_MAX_MS)
const ttl = z.number().int().min(TTL_MIN_SECONDS).max(TTL_MAX_SECONDS).nullable()

export const createRunSchema = z
  .object({
    task: z.string().trim().min(3).max(500),
    mode: z.enum(agentModes).default('simulated'),
    stepIntervalMs: stepInterval.default(2000),
    persist: z.boolean().default(true),
    ttlSeconds: ttl.default(null),
  })
  .strict()

export type CreateRunInput = z.infer<typeof createRunSchema>

export const updateRunSchema = z
  .object({
    stepIntervalMs: stepInterval.optional(),
    persist: z.boolean().optional(),
    ttlSeconds: ttl.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'No settings to update' })

export type UpdateRunInput = z.infer<typeof updateRunSchema>

export const runIdSchema = z.string().uuid()

export const isActive = (status: RunStatus) => status === 'queued' || status === 'running'
