import { NextResponse } from 'next/server'
import { errorResponse, parseBody, parseRunId } from '@/lib/server/http'
import { getRunsBackend } from '@/lib/server/runs'
import { updateRunSchema } from '@/lib/shared/runs'

type Ctx = RouteContext<'/api/runs/[id]'>

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const id = parseRunId((await ctx.params).id)
    return NextResponse.json({ run: await (await getRunsBackend()).get(id) })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const id = parseRunId((await ctx.params).id)
    const patch = await parseBody(request, updateRunSchema)
    return NextResponse.json({ run: await (await getRunsBackend()).update(id, patch) })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const id = parseRunId((await ctx.params).id)
    await (await getRunsBackend()).remove(id)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return errorResponse(error)
  }
}
