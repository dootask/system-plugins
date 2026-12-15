import type { ConflictInfo } from '#/lib/types'

export class AppError extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: unknown
  readonly conflict?: ConflictInfo
  readonly extra?: Record<string, unknown>

  constructor(
    status: number,
    message: string,
    options?: {
      code?: string
      details?: unknown
      conflict?: ConflictInfo
      extra?: Record<string, unknown>
    },
  ) {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = options?.code
    this.details = options?.details
    this.conflict = options?.conflict
    this.extra = options?.extra
  }
}

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    const body: Record<string, unknown> = { error: err.message }
    if (err.code) body.code = err.code
    if (err.details !== undefined) body.details = err.details
    if (err.conflict !== undefined) body.conflict = err.conflict
    if (err.extra) Object.assign(body, err.extra)
    return Response.json(body, { status: err.status })
  }
  console.error('[meeting-room] unexpected error:', err)
  return Response.json(
    { error: '服务器内部错误', code: 'INTERNAL_ERROR' },
    { status: 500 },
  )
}
