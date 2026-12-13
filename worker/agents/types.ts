import type { AgentRun } from '../../src/lib/shared/runs'
import type { StepDraft } from '../publisher'

export interface AgentContext {
  /** Wait one step interval (re-read from the run so speed changes apply live). */
  pace(): Promise<void>
  signal: AbortSignal
}

export interface AgentResult {
  report: string
  sources: { title: string; url: string }[]
}

export interface Agent {
  /** Known number of events, or null when the agent decides as it goes. */
  totalSteps: number | null
  run(run: AgentRun, ctx: AgentContext): AsyncGenerator<StepDraft, AgentResult, void>
}
