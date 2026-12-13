import { env } from '@/lib/server/mode'
import { NextResponse } from 'next/server'
import { errorResponse, parseBody } from '@/lib/server/http'
import { ApiError, getRunsBackend } from '@/lib/server/runs'
import { createRunSchema } from '@/lib/shared/runs'

export async function POST(request: Request) {
  try {
    const input = await parseBody(request, createRunSchema)
    if (input.mode === 'openai' && !env('OPENAI_API_KEY')) {
      throw new ApiError(400, 'The OpenAI agent needs OPENAI_API_KEY on the server. Use the simulated agent instead.')
    }
    const backend = await getRunsBackend()
    return NextResponse.json({ run: await backend.create(input) }, { status: 201 })
  } catch (error) {
    return errorResponse(error)
  }
}
