import { badRequest, readJson } from '#/lib/auth'
import { errorResponse } from '#/lib/errors'
import {
  checkinFromDisplay,
  endEarlyFromDisplay,
  getDisplayState,
  quickBookFromDisplay,
} from '#/lib/repo/bookings'

export async function handleGetDisplay(
  request: Request,
  token: string,
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const rawTz = url.searchParams.get('tzOffset')
    const tzOffset =
      rawTz !== null && rawTz.trim() !== '' && Number.isFinite(Number(rawTz))
        ? Math.trunc(Number(rawTz))
        : undefined
    const state = getDisplayState(token, { tzOffset })
    return Response.json(state)
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleDisplayQuickBook(
  request: Request,
  token: string,
): Promise<Response> {
  const body = await readJson<{ durationMinutes?: number; title?: string }>(
    request,
  )
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }
  try {
    const item = quickBookFromDisplay(token, {
      durationMinutes: Number(body.durationMinutes),
      title: body.title,
    })
    return Response.json({ item }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleDisplayCheckin(token: string): Promise<Response> {
  try {
    const item = checkinFromDisplay(token)
    return Response.json({ item })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleDisplayEndEarly(token: string): Promise<Response> {
  try {
    const item = endEarlyFromDisplay(token)
    return Response.json({ item })
  } catch (err) {
    return errorResponse(err)
  }
}
