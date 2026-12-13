import type { Agent } from './types'

const SOURCES = [
  { title: 'Supabase Docs — Realtime Broadcast', url: 'https://supabase.com/docs/guides/realtime/broadcast' },
  { title: 'Supabase — Realtime Replay', url: 'https://supabase.com/features/realtime-replay' },
  { title: 'Supabase Docs — Realtime Authorization', url: 'https://supabase.com/docs/guides/realtime/authorization' },
  { title: 'Supabase Docs — Realtime Protocol', url: 'https://supabase.com/docs/guides/realtime/protocol' },
]

/**
 * A deterministic agent: fixed steps, no API calls, no credits.
 * The content is canned; the Realtime traffic it produces is real.
 */
export const simulatedAgent: Agent = {
  totalSteps: 14,
  async *run(run, ctx) {
    const report = [
      `# ${run.task}`,
      '',
      'This report was produced by the simulated agent (canned content, no model call).',
      '',
      '- Broadcast delivers messages only to clients connected at that moment.',
      '- With `persist`, Realtime stores the message and can replay it to private channels that join later.',
      '- Replayed messages carry `meta.replayed: true`, so clients can tell recovery from live delivery.',
    ].join('\n')

    yield { type: 'agent.initialized', title: 'Agent initialized', detail: 'Runtime ready, tools loaded: web_search, calculator' }
    await ctx.pace()
    yield { type: 'task.received', title: 'Task received', detail: run.task }
    await ctx.pace()
    yield { type: 'plan.created', title: 'Plan created', detail: 'Search → gather sources → run tools → analyse → write report', data: { steps: 5 } }
    await ctx.pace()
    yield { type: 'search.started', title: 'Web search started', detail: 'Query: "Supabase Realtime Replay broadcast persistence"', data: { tool: 'web_search' } }
    await ctx.pace()
    yield { type: 'sources.retrieved', title: 'Sources retrieved', detail: `${SOURCES.length} documents found`, data: { sources: SOURCES } }
    await ctx.pace()
    yield { type: 'search.started', title: 'Follow-up search started', detail: 'Query: "realtime replay limits ttl retention"', data: { tool: 'web_search' } }
    await ctx.pace()
    yield { type: 'sources.retrieved', title: 'Follow-up sources retrieved', detail: '2 additional passages', data: { passages: 2 } }
    await ctx.pace()
    yield { type: 'tool.completed', title: 'Tool execution completed', detail: 'calculator: 72 h × 3600 = 259,200 s maximum TTL', data: { tool: 'calculator', result: 259200 } }
    await ctx.pace()
    yield { type: 'tool.completed', title: 'Tool execution completed', detail: 'extract_facts: 6 facts extracted from sources', data: { tool: 'extract_facts', facts: 6 } }
    await ctx.pace()
    yield { type: 'data.analyzed', title: 'Data analyzed', detail: 'Cross-checked claims across sources; no conflicts found' }
    await ctx.pace()
    yield { type: 'report.drafting', title: 'Drafting report', detail: 'Outline: summary, how it works, limits' }
    await ctx.pace()
    yield { type: 'report.drafting', title: 'Drafting report', detail: 'Writing sections and citations' }
    await ctx.pace()
    yield { type: 'report.generated', title: 'Report generated', detail: `${report.length} characters, ${SOURCES.length} citations` }
    await ctx.pace()
    yield { type: 'task.completed', title: 'Task completed', detail: 'Final report saved to the run record', final: true }
    return { report, sources: SOURCES }
  },
}
