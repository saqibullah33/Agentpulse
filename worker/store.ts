import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgentRun } from '../src/lib/shared/runs'

export type RunPatch = Partial<Omit<AgentRun, 'id' | 'owner_id' | 'created_at'>>

/** What the worker needs from wherever run metadata lives. */
export interface RunStore {
  claimNext(workerId: string): Promise<AgentRun | null>
  get(id: string): Promise<AgentRun | null>
  update(id: string, patch: RunPatch): Promise<void>
}

/** Postgres-backed store using the service role. Server-side only. */
export class SupabaseRunStore implements RunStore {
  constructor(private db: SupabaseClient) {}

  async claimNext(workerId: string): Promise<AgentRun | null> {
    const { data: candidates, error } = await this.db
      .from('agent_runs')
      .select('id')
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(1)
    if (error) throw new Error(`claim query failed: ${error.message}`)
    const candidate = candidates?.[0]
    if (!candidate) return null

    const now = new Date().toISOString()
    // The status filter makes the claim atomic when several workers race.
    const { data, error: claimError } = await this.db
      .from('agent_runs')
      .update({ status: 'running', worker_id: workerId, started_at: now, heartbeat_at: now })
      .eq('id', candidate.id)
      .eq('status', 'queued')
      .select()
      .maybeSingle()
    if (claimError) throw new Error(`claim update failed: ${claimError.message}`)
    return (data as AgentRun | null) ?? null
  }

  async get(id: string): Promise<AgentRun | null> {
    const { data, error } = await this.db.from('agent_runs').select().eq('id', id).maybeSingle()
    if (error) throw new Error(`run lookup failed: ${error.message}`)
    return (data as AgentRun | null) ?? null
  }

  async update(id: string, patch: RunPatch): Promise<void> {
    const { error } = await this.db.from('agent_runs').update(patch).eq('id', id)
    if (error) throw new Error(`run update failed: ${error.message}`)
  }
}

/** In-memory store for mock mode. Mirrors the constraints of the SQL schema. */
export class MemoryRunStore implements RunStore {
  private runs = new Map<string, AgentRun>()

  create(ownerId: string, input: Pick<AgentRun, 'task' | 'mode' | 'step_interval_ms' | 'persist' | 'ttl_seconds'>): AgentRun {
    const active = [...this.runs.values()].filter(
      (r) => r.owner_id === ownerId && (r.status === 'queued' || r.status === 'running')
    )
    if (active.length >= 3) throw new Error('active run limit reached')
    const run: AgentRun = {
      id: randomUUID(),
      owner_id: ownerId,
      ...input,
      status: 'queued',
      stop_requested: false,
      total_steps: null,
      events_published: 0,
      events_persisted: 0,
      persist_failures: 0,
      final_report: null,
      sources: [],
      error: null,
      worker_id: null,
      created_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
      heartbeat_at: null,
    }
    this.runs.set(run.id, run)
    return run
  }

  ownerOf(id: string): string | null {
    return this.runs.get(id)?.owner_id ?? null
  }

  listFor(ownerId: string): AgentRun[] {
    return [...this.runs.values()]
      .filter((r) => r.owner_id === ownerId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }

  delete(id: string): void {
    this.runs.delete(id)
  }

  async claimNext(workerId: string): Promise<AgentRun | null> {
    const next = [...this.runs.values()]
      .filter((r) => r.status === 'queued')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
    if (!next) return null
    const now = new Date().toISOString()
    Object.assign(next, { status: 'running', worker_id: workerId, started_at: now, heartbeat_at: now })
    return { ...next }
  }

  async get(id: string): Promise<AgentRun | null> {
    const run = this.runs.get(id)
    return run ? { ...run } : null
  }

  async update(id: string, patch: RunPatch): Promise<void> {
    const run = this.runs.get(id)
    if (run) Object.assign(run, patch)
  }
}
