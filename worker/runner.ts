import type { RealtimeClient } from '@supabase/realtime-js'
import type { AgentRun } from '../src/lib/shared/runs'
import type { RunStatus } from '../src/lib/shared/events'
import { createOpenAIAgent } from './agents/openai'
import { simulatedAgent } from './agents/simulated'
import type { Agent } from './agents/types'
import { RunPublisher, type StepDraft } from './publisher'
import type { RunStore } from './store'

export interface RunnerDeps {
  store: RunStore
  realtime: RealtimeClient
  workerId: string
  openai: { apiKey: string | undefined; model: string }
  log?: (message: string) => void
}

const SETTINGS_POLL_MS = 400

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })

function pickAgent(run: AgentRun, deps: RunnerDeps): Agent {
  if (run.mode === 'simulated') return simulatedAgent
  if (!deps.openai.apiKey) {
    throw new Error('OPENAI_API_KEY is not set on the worker; use the simulated agent or add the key')
  }
  return createOpenAIAgent(deps.openai.apiKey, deps.openai.model)
}

/**
 * Executes one run to completion. It has no knowledge of who is watching:
 * viewers connecting or disconnecting cannot affect it.
 */
export async function executeRun(claimed: AgentRun, deps: RunnerDeps): Promise<RunStatus> {
  const { store } = deps
  const log = deps.log ?? (() => undefined)
  const abort = new AbortController()
  let publisher: RunPublisher | null = null
  let settings = claimed
  let status: RunStatus = 'running'
  let totalSteps: number | null = null

  const refresh = async () => {
    const fresh = await store.get(claimed.id)
    if (!fresh) {
      abort.abort()
      return
    }
    settings = fresh
    if (fresh.stop_requested) abort.abort()
  }

  const emit = async (draft: StepDraft) => {
    if (!publisher) return
    const { event, ack } = await publisher.publish(
      draft,
      { persist: settings.persist, ttlSeconds: settings.ttl_seconds },
      totalSteps
    )
    log(`run ${claimed.id.slice(0, 8)} #${event.seq} ${event.type} persist=${settings.persist ? (settings.ttl_seconds ?? 'max') : 'off'} ack=${ack}`)
    const c = publisher.counters
    await Promise.all([
      publisher.sendTelemetry(draft.final ? status : 'running', totalSteps),
      store.update(claimed.id, {
        events_published: c.published,
        events_persisted: c.persistedOk,
        persist_failures: c.persistFailures,
        heartbeat_at: new Date().toISOString(),
      }),
    ])
  }

  // An agent can sit in one long await (a model call); poll so a stop still aborts it.
  // It never writes `settings`: a slow response here must not overwrite a newer refresh().
  const stopWatcher = setInterval(() => {
    store
      .get(claimed.id)
      .then((fresh) => (!fresh || fresh.stop_requested) && abort.abort())
      .catch(() => undefined)
  }, SETTINGS_POLL_MS * 2)

  try {
    const agent = pickAgent(claimed, deps)
    totalSteps = agent.totalSteps
    await store.update(claimed.id, { total_steps: totalSteps })
    publisher = await RunPublisher.open(deps.realtime, claimed.id, deps.workerId)
    /**
     * Wait one step interval. Settings are re-read while waiting, so a speed
     * change or a stop request takes effect within SETTINGS_POLL_MS.
     */
    const pace = async () => {
      const started = Date.now()
      while (!abort.signal.aborted) {
        await refresh()
        const remaining = settings.step_interval_ms - (Date.now() - started)
        if (remaining <= 0 || abort.signal.aborted) break
        await sleep(Math.min(remaining, SETTINGS_POLL_MS), abort.signal)
      }
    }

    // One interval before step 1, so viewers that open with the run are joined in time.
    await pace()
    const iterator = agent.run(claimed, { signal: abort.signal, pace })

    let result: { report: string; sources: { title: string; url: string }[] } | null = null
    // Once the final event is out the run is completed: a late stop must not drop the report.
    const stopped = () => abort.signal.aborted && status !== 'completed'
    while (true) {
      await refresh()
      if (stopped()) break
      const next = await iterator.next()
      if (next.done) {
        result = next.value
        break
      }
      if (stopped()) break
      if (next.value.final) status = 'completed'
      await emit(next.value)
    }

    if (stopped()) {
      status = 'cancelled'
      await emit({ type: 'task.cancelled', title: 'Task cancelled', detail: 'Stopped by the run owner', final: true })
      await store.update(claimed.id, { status, finished_at: new Date().toISOString() })
    } else {
      status = 'completed'
      await store.update(claimed.id, {
        status,
        final_report: result?.report ?? null,
        sources: result?.sources ?? [],
        finished_at: new Date().toISOString(),
      })
      await publisher.sendTelemetry(status, totalSteps)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const stopped = abort.signal.aborted
    status = stopped ? 'cancelled' : 'failed'
    log(`run ${claimed.id.slice(0, 8)} ${status}: ${message}`)
    try {
      await emit(
        stopped
          ? { type: 'task.cancelled', title: 'Task cancelled', detail: 'Stopped by the run owner', final: true }
          : { type: 'task.failed', title: 'Task failed', detail: message.slice(0, 300), final: true }
      )
    } catch {
      // the channel may be the thing that failed
    }
    await store
      .update(claimed.id, {
        status,
        error: stopped ? null : message.slice(0, 1000),
        finished_at: new Date().toISOString(),
      })
      .catch(() => undefined)
  } finally {
    clearInterval(stopWatcher)
    await publisher?.close()
  }
  return status
}
