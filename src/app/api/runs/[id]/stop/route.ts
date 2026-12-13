import { NextResponse } from 'next/server'
import { errorResponse, parseRunId } from '@/lib/server/http'
import { getRunsBackend } from '@/lib/server/runs'

export async function POST(_request: Request, ctx: RouteContext<'/api/runs/[id]/stop'>) {
  try {
    const id = parseRunId((await ctx.params).id)
    return NextResponse.json({ run: await (await getRunsBackend()).stop(id) })
  } catch (error) {
    return errorResponse(error)
  }
}
