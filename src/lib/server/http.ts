import 'server-only'
import { NextResponse } from 'next/server'
import { ZodError, type ZodType } from 'zod'
import { runIdSchema } from '@/lib/shared/runs'
import { ApiError } from './runs'

export function errorResponse(error: unknown) {
  if (error instanceof ApiError) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      { error: 'Invalid request', issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      { status: 400 }
    )
  }
  console.error('[api] unexpected error:', error)
  return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
}

export async function parseBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw new ApiError(400, 'Request body must be JSON')
  }
  return schema.parse(body)
}

export function parseRunId(id: string): string {
  if (!runIdSchema.safeParse(id).success) throw new ApiError(404, 'Run not found')
  return id
}
