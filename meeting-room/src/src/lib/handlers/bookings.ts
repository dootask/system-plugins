import { badRequest, readJson, requireUser, tokenFrom } from '#/lib/auth'
import { resolveUsers } from '#/lib/dootask-server'
import { errorResponse } from '#/lib/errors'
import {
  notifyBookingCancelled,
  notifyBookingCreated,
  notifyBookingUpdated,
} from '#/lib/notify'
import {
  cancelBooking,
  checkinBooking,
  createBookings,
  endBookingEarly,
  findAvailableRooms,
  getBookingDetail,
  listBookings,
  updateBooking,
} from '#/lib/repo/bookings'
import { parseTimestampParam } from '#/lib/time'
import type { CreateBookingInput, UpdateBookingInput } from '#/lib/types'

function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const n = Number.parseInt(raw, 10)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function parseOptionalInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : undefined
}

async function enrichAttendeeNames(
  attendeeIds: Array<number> | undefined,
  providedNames: Record<string, string> | undefined,
  token: string | null,
): Promise<Record<string, string> | undefined> {
  if (!attendeeIds) return providedNames
  const names: Record<string, string> = { ...(providedNames ?? {}) }
  const missing = attendeeIds.filter(
    (id) => Number.isInteger(id) && id > 0 && !names[String(id)],
  )
  if (missing.length > 0) {
    const resolved = await resolveUsers(missing, token)
    for (const id of missing) {
      const user = resolved[id] as { nickname?: string } | undefined
      names[String(id)] = user?.nickname || `用户#${id}`
    }
  }
  return names
}

export async function handleListBookings(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  try {
    const url = new URL(request.url)
    const sp = url.searchParams
    const date = sp.get('date') || undefined
    const tzOffset = parseOptionalInt(sp.get('tzOffset'))
    const fromMs = parseTimestampParam(sp.get('fromMs')) ?? undefined
    const toMs = parseTimestampParam(sp.get('toMs')) ?? undefined
    const roomIdRaw = sp.get('roomId')
    let roomId: number | undefined
    if (roomIdRaw !== null && roomIdRaw.trim() !== '') {
      const parsed = parsePositiveId(roomIdRaw.trim())
      if (!parsed) return badRequest('无效的 roomId 参数', 'INVALID_ROOM_ID')
      roomId = parsed
    }
    const mine = sp.get('mine') === '1'
    const includeCancelled = sp.get('includeCancelled') === '1'

    const items = listBookings(
      { date, tzOffset, fromMs, toMs, roomId, mine, includeCancelled },
      auth,
    )
    return Response.json({ items })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleAvailableRooms(
  request: Request,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  try {
    const url = new URL(request.url)
    const sp = url.searchParams
    const startMs = parseTimestampParam(sp.get('startMs') ?? sp.get('start'))
    const endMs = parseTimestampParam(sp.get('endMs') ?? sp.get('end'))
    if (!startMs || !endMs || startMs >= endMs) {
      return badRequest(
        '请提供有效的 startMs/start 与 endMs/end 时间参数（结束时间需晚于开始时间）',
        'INVALID_TIME_RANGE',
      )
    }

    const minCapacity = parseOptionalInt(sp.get('minCapacity'))
    const tag = sp.get('tag') || undefined
    const floor = sp.get('floor') || undefined

    const items = findAvailableRooms({
      startMs,
      endMs,
      minCapacity,
      tag,
      floor,
      includeDisplayToken: auth.isAdmin,
    })

    return Response.json({ startMs, endMs, items })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleCreateBooking(request: Request): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const body = await readJson<
    Partial<CreateBookingInput> & { start?: string; end?: string }
  >(request)
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }

  try {
    const startMs = parseTimestampParam(body.startMs ?? body.start)
    const endMs = parseTimestampParam(body.endMs ?? body.end)
    if (!startMs || !endMs) {
      return badRequest('请提供有效的开始与结束时间', 'INVALID_TIME_RANGE')
    }

    const token = tokenFrom(request)
    const attendeeNames = await enrichAttendeeNames(
      body.attendeeIds,
      body.attendeeNames,
      token,
    )

    const result = createBookings(
      {
        roomId: Number(body.roomId),
        title: String(body.title ?? ''),
        startMs,
        endMs,
        attendeeIds: body.attendeeIds,
        attendeeNames,
        agenda: body.agenda,
        isPrivate: body.isPrivate,
        remindMinutes: body.remindMinutes,
        withVideo: body.withVideo,
        meetingUrl: body.meetingUrl,
        repeat: body.repeat,
        repeatCount: body.repeatCount,
        skipConflicts: body.skipConflicts,
        source: body.source,
        tzOffset: body.tzOffset,
      },
      auth,
    )

    // 异步发送通知卡片，不阻断主请求
    void notifyBookingCreated(result.items, result.room, auth, token).catch(
      (e) => {
        console.error('[meeting-room] create notify failed:', (e as Error).message)
      },
    )

    return Response.json(
      {
        item: result.item,
        items: result.items,
        skippedDates: result.skippedDates,
      },
      { status: 201 },
    )
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleGetBooking(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的预约 ID', 'INVALID_ID')
  try {
    const detail = getBookingDetail(id, auth)
    return Response.json(detail)
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleUpdateBooking(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的预约 ID', 'INVALID_ID')
  const body = await readJson<
    UpdateBookingInput & { start?: string; end?: string }
  >(request)
  if (!body || typeof body !== 'object') {
    return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
  }

  try {
    const startMs =
      body.startMs !== undefined || body.start !== undefined
        ? (parseTimestampParam(body.startMs ?? body.start) ?? undefined)
        : undefined
    const endMs =
      body.endMs !== undefined || body.end !== undefined
        ? (parseTimestampParam(body.endMs ?? body.end) ?? undefined)
        : undefined
    if (
      (body.startMs !== undefined || body.start !== undefined) &&
      startMs === undefined
    ) {
      return badRequest('无效的开始时间', 'INVALID_TIME_RANGE')
    }
    if (
      (body.endMs !== undefined || body.end !== undefined) &&
      endMs === undefined
    ) {
      return badRequest('无效的结束时间', 'INVALID_TIME_RANGE')
    }

    const token = tokenFrom(request)
    const attendeeNames = await enrichAttendeeNames(
      body.attendeeIds,
      body.attendeeNames,
      token,
    )

    const result = updateBooking(
      id,
      {
        ...body,
        startMs,
        endMs,
        attendeeNames,
      },
      auth,
    )

    void notifyBookingUpdated(
      result.item,
      result.room,
      auth,
      result.previousAttendeeIds,
      token,
    ).catch((e) => {
      console.error('[meeting-room] update notify failed:', (e as Error).message)
    })

    return Response.json({ item: result.item })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleCancelBooking(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的预约 ID', 'INVALID_ID')

  const body = await readJson<{ scope?: string }>(request)
  const scope = body?.scope === 'series' ? 'series' : 'single'

  try {
    const result = cancelBooking(id, scope, auth)
    const token = tokenFrom(request)
    void notifyBookingCancelled(
      result.item,
      result.cancelledIds.length,
      result.room,
      auth,
      token,
    ).catch((e) => {
      console.error('[meeting-room] cancel notify failed:', (e as Error).message)
    })

    return Response.json({
      item: result.item,
      cancelledIds: result.cancelledIds,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleEndBookingEarly(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的预约 ID', 'INVALID_ID')
  try {
    const item = endBookingEarly(id, { actor: auth })
    return Response.json({ item })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function handleCheckinBooking(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const id = parsePositiveId(rawId)
  if (!id) return badRequest('无效的预约 ID', 'INVALID_ID')
  try {
    const item = checkinBooking(id, {
      actor: auth,
      checkedInBy: auth.userid,
    })
    return Response.json({ item })
  } catch (err) {
    return errorResponse(err)
  }
}
