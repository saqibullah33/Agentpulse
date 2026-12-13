import OpenAI from 'openai'
import type { StepDraft } from '../publisher'
import type { Agent, AgentResult } from './types'

const INSTRUCTIONS = [
  'You are a research agent. Use web search to find current, reliable sources,',
  'then write a concise report (under 350 words) in Markdown with a short summary,',
  'key findings as bullets, and the sources you relied on.',
].join(' ')

/**
 * A real agent on the OpenAI Responses API with the built-in web search tool.
 * Stream events from the API are mapped onto AgentPulse execution events.
 */
export function createOpenAIAgent(apiKey: string, model: string): Agent {
  const client = new OpenAI({ apiKey })

  return {
    totalSteps: null,
    async *run(run, ctx): AsyncGenerator<StepDraft, AgentResult, void> {
      yield { type: 'agent.initialized', title: 'Agent initialized', detail: `OpenAI Responses API · ${model}`, data: { model } }
      yield { type: 'task.received', title: 'Task received', detail: run.task }

      const stream = await client.responses.create(
        {
          model,
          instructions: INSTRUCTIONS,
          input: run.task,
          tools: [{ type: 'web_search' }],
          stream: true,
        },
        { signal: ctx.signal }
      )

      let report = ''
      let lastDraftAt = 0
      let draftedChars = 0
      const sources = new Map<string, { title: string; url: string }>()

      for await (const event of stream) {
        switch (event.type) {
          case 'response.web_search_call.searching':
            yield { type: 'search.started', title: 'Web search started', data: { itemId: event.item_id } }
            break
          case 'response.output_item.done': {
            const item = event.item
            if (item.type === 'web_search_call') {
              const action = (item as { action?: { type?: string; query?: string; url?: string } }).action
              yield {
                type: 'sources.retrieved',
                title: 'Sources retrieved',
                detail: action?.query ? `Query: "${action.query}"` : action?.url,
                data: { action: action?.type ?? 'search' },
              }
              yield { type: 'tool.completed', title: 'Tool execution completed', detail: 'web_search', data: { tool: 'web_search', status: item.status } }
            } else if (item.type === 'reasoning') {
              yield { type: 'data.analyzed', title: 'Data analyzed', detail: 'Model finished a reasoning pass' }
            }
            break
          }
          case 'response.output_text.delta': {
            report += event.delta
            const now = Date.now()
            if (now - lastDraftAt > 1500) {
              lastDraftAt = now
              draftedChars = report.length
              yield { type: 'report.drafting', title: 'Drafting report', detail: `${draftedChars} characters so far` }
            }
            break
          }
          case 'response.output_text.annotation.added': {
            const a = event.annotation as { type?: string; url?: string; title?: string }
            if (a.type === 'url_citation' && a.url) sources.set(a.url, { title: a.title ?? a.url, url: a.url })
            break
          }
          case 'response.incomplete':
            throw new Error(`OpenAI response incomplete: ${event.response.incomplete_details?.reason ?? 'unknown reason'}`)
          case 'response.failed':
            throw new Error(event.response.error?.message ?? 'OpenAI response failed')
          case 'error':
            throw new Error(event.message)
          case 'response.completed':
            yield {
              type: 'data.analyzed',
              title: 'Data analyzed',
              detail: `${event.response.usage?.total_tokens ?? 0} tokens used`,
              data: { usage: event.response.usage ?? null },
            }
            break
        }
      }

      const list = [...sources.values()]
      yield { type: 'report.generated', title: 'Report generated', detail: `${report.length} characters, ${list.length} citations` }
      yield { type: 'task.completed', title: 'Task completed', detail: 'Final report saved to the run record', final: true }
      return { report, sources: list }
    },
  }
}
