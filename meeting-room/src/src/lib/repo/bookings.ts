import { randomUUID } from 'node:crypto'
import { getDb } from '#/lib/db'
import { AppError } from '#/lib/errors'
import { listArtifactsByBooking } from '#/lib/repo/artifacts'
import {
  getRoomRowByDisplayToken,
  getRoomRowById,
  toPublicRoomDTO,
  toRoomDTO,
} from '#/lib/repo/rooms'
import type { RoomRow } from '#/lib/repo/rooms'
import { getGlobalSettings } from '#/lib/repo/settings'
import {
  dayRangeMs,
  formatLocalDate,
  getLocalDateParts,
  isWithinOpenHours,
  todayRangeMs,
} from '#/lib/time'
import type {
  ArtifactDTO,
  AuthUser,
  BookingDTO,
  BookingSource,
  BookingStatus,
  ConflictInfo,
  CreateBookingInput,
  DisplayBookingDTO,
  PublicRoomDTO,
  RepeatMode,
  RoomDTO,
  UpdateBookingInput,
} from '#/lib/types'

export interface BookingRow {
  id: number
  room_id: number
  series_id: string | null
  title: string
  start_ms: number
  end_ms: number
  organizer_id: number
  organizer_name: string
  attendee_ids: string
  attendee_names: string
  agenda: string
  is_private: number
  remind_minutes: number
  reminded_at: number | null
  with_video: number
  meeting_url: string
  status: string
  checked_in_at: number | null
  checked_in_by: number | null
  source: string
  created_at: number
  updated_at: number
  room_name?: string
  room_floor?: string
}

function parseAttendeeIds(raw: string): Array<number> {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
    }
  } catch {
    /* ignore */
  }
  return []
}

function parseAttendeeNames(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v
      }
      return out
    }
  } catch {
    /* ignore */
  }
  return {}
}

function sanitizeAttendeeIds(ids?: Array<number>): Array<number> {
  if (!ids) return []
  const set = new Set<number>()
  for (const raw of ids) {
    const n = Number(raw)
    if (Number.isInteger(n) && n > 0) set.add(n)
  }
  return [...set]
}

function canViewPrivateBooking(
  row: {
    is_private: number
    organizer_id: number
    attendee_ids: string
  },
  viewer: AuthUser | null,
): boolean {
  if (row.is_private !== 1) return true
  if (!viewer) return false
  if (viewer.isAdmin) return true
  if (viewer.userid === row.organizer_id) return true
  return parseAttendeeIds(row.attendee_ids).includes(viewer.userid)
}

export function toBookingDTO(
  row: BookingRow,
  viewer: AuthUser | null,
): BookingDTO {
  const isPrivate = row.is_private === 1
  const attendeeIds = parseAttendeeIds(row.attendee_ids)
  const attendeeNames = parseAttendeeNames(row.attendee_names)
  const visible = canViewPrivateBooking(row, viewer)

  const dto: BookingDTO = {
    id: row.id,
    roomId: row.room_id,
    seriesId: row.series_id,
    title: visible ? row.title : '',
    startMs: row.start_ms,
    endMs: row.end_ms,
    organizerId: row.organizer_id,
    organizerName: row.organizer_name,
    attendeeIds: visible ? attendeeIds : [],
    attendeeNames: visible ? attendeeNames : {},
    agenda: visible ? row.agenda : '',
    isPrivate,
    masked: !visible,
    remindMinutes: row.remind_minutes,
    remindedAt: row.reminded_at,
    withVideo: row.with_video === 1,
    meetingUrl: visible ? row.meeting_url : '',
    status: row.status as BookingStatus,
    checkedInAt: row.checked_in_at,
    checkedInBy: row.checked_in_by,
    source: row.source as BookingSource,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.room_name !== undefined) dto.roomName = row.room_name
  if (row.room_floor !== undefined) dto.roomFloor = row.room_floor
  return dto
}

export function toDisplayBookingDTO(row: BookingRow): DisplayBookingDTO {
  const isPrivate = row.is_private === 1
  return {
    id: row.id,
    roomId: row.room_id,
    title: isPrivate ? '' : row.title,
    startMs: row.start_ms,
    endMs: row.end_ms,
    organizerId: row.organizer_id,
    organizerName: row.organizer_name,
    isPrivate,
    masked: isPrivate,
    status: row.status as BookingStatus,
    checkedInAt: row.checked_in_at,
    source: row.source as BookingSource,
  }
}

function toConflictInfo(
  row: Pick<
    BookingRow,
    | 'id'
    | 'title'
    | 'start_ms'
    | 'end_ms'
    | 'organizer_name'
    | 'is_private'
    | 'organizer_id'
    | 'attendee_ids'
  >,
  viewer: AuthUser | null,
): ConflictInfo {
  const visible = canViewPrivateBooking(row, viewer)
  return {
    id: row.id,
    title: visible ? row.title : '',
    startMs: row.start_ms,
    endMs: row.end_ms,
    organizerName: row.organizer_name,
    isPrivate: row.is_private === 1,
  }
}

function buildOccurrenceSlots(
  startMs: number,
  endMs: number,
  repeat: RepeatMode,
  repeatCount: number,
  tzOffset?: number,
): Array<{ startMs: number; endMs: number }> {
  const duration = endMs - startMs
  const slots: Array<{ startMs: number; endMs: number }> = [
    { startMs, endMs },
  ]
  if (repeat === 'none' || repeatCount <= 1) {
    return slots
  }

  let curStart = startMs
  while (slots.length < repeatCount) {
    if (repeat === 'weekly') {
      curStart += 7 * 86_400_000
      slots.push({ startMs: curStart, endMs: curStart + duration })
    } else {
      // workdays: 跳过周六(6)、周日(0)
      curStart += 86_400_000
      const dow = getLocalDateParts(curStart, tzOffset).dayOfWeek
      if (dow !== 0 && dow !== 6) {
        slots.push({ startMs: curStart, endMs: curStart + duration })
      }
    }
  }
  return slots
}

function validateBookingSlot(
  startMs: number,
  endMs: number,
  room: RoomRow,
  settings: ReturnType<typeof getGlobalSettings>,
  nowMs: number,
  tzOffset?: number,
): void {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    throw new AppError(400, '结束时间必须晚于开始时间', {
      code: 'INVALID_TIME_RANGE',
    })
  }
  const durationMs = endMs - startMs
  if (durationMs < 60_000) {
    throw new AppError(400, '预订时长不能少于 1 分钟', {
      code: 'DURATION_TOO_SHORT',
    })
  }
  if (durationMs > settings.maxDurationMinutes * 60_000) {
    throw new AppError(
      400,
      `单次预订时长不能超过 ${settings.maxDurationMinutes} 分钟`,
      { code: 'DURATION_EXCEEDED' },
    )
  }
  if (endMs <= nowMs) {
    throw new AppError(400, '不能预订已经结束的过去时段', {
      code: 'TIME_IN_PAST',
    })
  }
  const maxFutureMs = nowMs + settings.maxAdvanceDays * 86_400_000
  if (startMs > maxFutureMs) {
    throw new AppError(
      400,
      `最多只能提前 ${settings.maxAdvanceDays} 天预订会议室`,
      { code: 'ADVANCE_DAYS_EXCEEDED' },
    )
  }
  if (
    !isWithinOpenHours(startMs, endMs, room.open_start, room.open_end, tzOffset)
  ) {
    throw new AppError(
      400,
      `所选时段超出会议室开放时间（${room.open_start}-${room.open_end}）`,
      { code: 'OUTSIDE_OPEN_HOURS' },
    )
  }
}

export function getBookingRowById(id: number): BookingRow | null {
  const db = getDb()
  const row = db
    .prepare(
      `
      SELECT b.*, r.name AS room_name, r.floor AS room_floor
      FROM bookings b
      LEFT JOIN rooms r ON r.id = b.room_id
      WHERE b.id = ?
    `,
    )
    .get(id) as BookingRow | undefined
  return row ?? null
}

export function listBookings(
  filters: {
    date?: string
    tzOffset?: number
    fromMs?: number
    toMs?: number
    roomId?: number
    mine?: boolean
    includeCancelled?: boolean
  },
  viewer: AuthUser,
): Array<BookingDTO> {
  const db = getDb()
  const where: Array<string> = []
  const params: Array<unknown> = []

  let rangeStart = filters.fromMs
  let rangeEnd = filters.toMs

  if (filters.date) {
    const range = dayRangeMs(filters.date, filters.tzOffset)
    if (!range) {
      throw new AppError(400, 'date 参数格式必须为 YYYY-MM-DD', {
        code: 'INVALID_DATE',
      })
    }
    rangeStart = range.startMs
    rangeEnd = range.endMs
  }

  if (rangeStart !== undefined && rangeEnd !== undefined) {
    if (rangeStart >= rangeEnd) {
      throw new AppError(400, '时间区间无效（fromMs 必须小于 toMs）', {
        code: 'INVALID_TIME_RANGE',
      })
    }
    // 查询与区间有重叠的预约
    where.push('b.start_ms < ? AND b.end_ms > ?')
    params.push(rangeEnd, rangeStart)
  } else if (rangeStart !== undefined) {
    where.push('b.end_ms > ?')
    params.push(rangeStart)
  } else if (rangeEnd !== undefined) {
    where.push('b.start_ms < ?')
    params.push(rangeEnd)
  }

  if (filters.roomId !== undefined) {
    where.push('b.room_id = ?')
    params.push(filters.roomId)
  }

  if (!filters.includeCancelled) {
    where.push(`b.status IN ('confirmed', 'ended_early')`)
  }

  const sql = `
    SELECT b.*, r.name AS room_name, r.floor AS room_floor
    FROM bookings b
    LEFT JOIN rooms r ON r.id = b.room_id
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY b.start_ms ASC, b.id ASC
  `

  let rows = db.prepare(sql).all(...params) as Array<BookingRow>

  if (filters.mine) {
    rows = rows.filter(
      (r) =>
        r.organizer_id === viewer.userid ||
        parseAttendeeIds(r.attendee_ids).includes(viewer.userid),
    )
  }

  return rows.map((r) => toBookingDTO(r, viewer))
}

export function findAvailableRooms(options: {
  startMs: number
  endMs: number
  minCapacity?: number
  tag?: string
  floor?: string
  includeDisplayToken?: boolean
}): Array<RoomDTO> {
  if (
    !Number.isFinite(options.startMs) ||
    !Number.isFinite(options.endMs) ||
    options.startMs >= options.endMs
  ) {
    throw new AppError(400, '查询空闲会议室需要有效的开始与结束时间', {
      code: 'INVALID_TIME_RANGE',
    })
  }

  const db = getDb()
  const rows = db
    .prepare(
      `
      SELECT r.*
      FROM rooms r
      WHERE r.enabled = 1
        AND NOT EXISTS (
          SELECT 1
          FROM bookings b
          WHERE b.room_id = r.id
            AND b.status = 'confirmed'
            AND b.start_ms < ?
            AND b.end_ms > ?
        )
      ORDER BY r.sort_order ASC, r.id ASC
    `,
    )
    .all(options.endMs, options.startMs) as Array<RoomRow>

  const includeDisplayToken = options.includeDisplayToken ?? false
  const tagFilter = options.tag?.trim()
  const floorFilter = options.floor?.trim().toLowerCase()
  const minCap = options.minCapacity

  return rows
    .map((r) => toRoomDTO(r, includeDisplayToken))
    .filter((room) => {
      if (minCap !== undefined && room.capacity < minCap) return false
      if (tagFilter && !room.tags.includes(tagFilter)) return false
      if (floorFilter && room.floor.trim().toLowerCase() !== floorFilter) {
        return false
      }
      return true
    })
}

export function createBookings(
  input: CreateBookingInput,
  actor: AuthUser,
  options?: { nowMs?: number },
): {
  item: BookingDTO
  items: Array<BookingDTO>
  skippedDates: Array<string>
  room: RoomDTO
} {
  const nowMs = options?.nowMs ?? Date.now()
  const title = (typeof input.title === 'string' ? input.title : '').trim()
  if (!title || title.length > 200) {
    throw new AppError(400, '会议主题不能为空且不超过 200 字', {
      code: 'INVALID_TITLE',
    })
  }

  const roomId = Number(input.roomId)
  if (!Number.isInteger(roomId) || roomId <= 0) {
    throw new AppError(400, '请选择有效的会议室', { code: 'INVALID_ROOM_ID' })
  }

  const rawRepeat: string = input.repeat ?? 'none'
  if (rawRepeat !== 'none' && rawRepeat !== 'workdays' && rawRepeat !== 'weekly') {
    throw new AppError(400, 'repeat 仅支持 none / workdays / weekly', {
      code: 'INVALID_REPEAT',
    })
  }
  const repeat: RepeatMode = rawRepeat

  const repeatCount =
    repeat === 'none' ? 1 : Number(input.repeatCount ?? 1)
  if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 12) {
    throw new AppError(400, 'repeatCount 必须为 1~12 的整数', {
      code: 'INVALID_REPEAT_COUNT',
    })
  }

  const remindMinutes =
    input.remindMinutes !== undefined ? Number(input.remindMinutes) : 15
  if (
    !Number.isInteger(remindMinutes) ||
    remindMinutes < 0 ||
    remindMinutes > 1440
  ) {
    throw new AppError(400, 'remindMinutes 必须为 0~1440 的整数', {
      code: 'INVALID_REMIND_MINUTES',
    })
  }

  const source: BookingSource =
    input.source === 'ai' || input.source === 'display' ? input.source : 'app'
  const attendeeIds = sanitizeAttendeeIds(input.attendeeIds)
  const attendeeNames = input.attendeeNames ?? {}
  const agenda = (input.agenda ?? '').trim().slice(0, 2000)
  const isPrivate = input.isPrivate ? 1 : 0
  const withVideo = input.withVideo ? 1 : 0
  const meetingUrl = (input.meetingUrl ?? '').trim().slice(0, 500)

  const settings = getGlobalSettings()
  const slots = buildOccurrenceSlots(
    input.startMs,
    input.endMs,
    repeat,
    repeatCount,
    input.tzOffset,
  )

  const db = getDb()
  const conflictStmt = db.prepare(`
    SELECT id, title, start_ms, end_ms, organizer_name, is_private, organizer_id, attendee_ids
    FROM bookings
    WHERE room_id = ?
      AND status = 'confirmed'
      AND start_ms < ?
      AND end_ms > ?
    ORDER BY start_ms ASC
    LIMIT 1
  `)

  const insertStmt = db.prepare(`
    INSERT INTO bookings (
      room_id, series_id, title, start_ms, end_ms,
      organizer_id, organizer_name, attendee_ids, attendee_names,
      agenda, is_private, remind_minutes, reminded_at,
      with_video, meeting_url, status, checked_in_at, checked_in_by,
      source, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, NULL,
      ?, ?, 'confirmed', NULL, NULL,
      ?, ?, ?
    )
  `)

  const tx = db.transaction(() => {
    const room = getRoomRowById(roomId)
    if (!room) {
      throw new AppError(404, '会议室不存在', { code: 'ROOM_NOT_FOUND' })
    }
    if (room.enabled !== 1) {
      throw new AppError(400, '该会议室当前处于停用状态，无法预订', {
        code: 'ROOM_DISABLED',
      })
    }

    for (const slot of slots) {
      validateBookingSlot(
        slot.startMs,
        slot.endMs,
        room,
        settings,
        nowMs,
        input.tzOffset,
      )
    }

    const toInsert: Array<{ startMs: number; endMs: number }> = []
    const skippedDates: Array<string> = []
    let firstConflict: ConflictInfo | undefined

    for (const slot of slots) {
      const hit = conflictStmt.get(roomId, slot.endMs, slot.startMs) as
        | Pick<
            BookingRow,
            | 'id'
            | 'title'
            | 'start_ms'
            | 'end_ms'
            | 'organizer_name'
            | 'is_private'
            | 'organizer_id'
            | 'attendee_ids'
          >
        | undefined
      if (hit) {
        const info = toConflictInfo(hit, actor)
        if (!firstConflict) firstConflict = info
        if (repeat !== 'none' && repeatCount > 1 && input.skipConflicts) {
          skippedDates.push(formatLocalDate(slot.startMs, input.tzOffset))
          continue
        }
        throw new AppError(409, '该会议室在所选时段已被预订', {
          code: 'BOOKING_CONFLICT',
          conflict: info,
        })
      }
      toInsert.push(slot)
    }

    if (toInsert.length === 0) {
      throw new AppError(409, '所选周期内所有时段均存在冲突，未能创建预约', {
        code: 'BOOKING_CONFLICT',
        conflict: firstConflict,
        extra: { skippedDates },
      })
    }

    const seriesId = repeat !== 'none' && repeatCount > 1 ? randomUUID() : null
    const attendeeIdsJson = JSON.stringify(attendeeIds)
    const attendeeNamesJson = JSON.stringify(attendeeNames)
    const createdIds: Array<number> = []

    for (const slot of toInsert) {
      const res = insertStmt.run(
        roomId,
        seriesId,
        title,
        slot.startMs,
        slot.endMs,
        actor.userid,
        actor.nickname,
        attendeeIdsJson,
        attendeeNamesJson,
        agenda,
        isPrivate,
        remindMinutes,
        withVideo,
        meetingUrl,
        source,
        nowMs,
        nowMs,
      )
      createdIds.push(Number(res.lastInsertRowid))
    }

    const items = createdIds.map((id) =>
      toBookingDTO(getBookingRowById(id)!, actor),
    )

    return {
      item: items[0],
      items,
      skippedDates,
      room: toRoomDTO(room, false),
    }
  })

  return tx.immediate()
}

export function getBookingDetail(
  id: number,
  viewer: AuthUser,
): { item: BookingDTO; artifacts: Array<ArtifactDTO> } {
  const row = getBookingRowById(id)
  if (!row) {
    throw new AppError(404, '预约不存在', { code: 'BOOKING_NOT_FOUND' })
  }
  const item = toBookingDTO(row, viewer)
  const artifacts = item.masked ? [] : listArtifactsByBooking(id)
  return { item, artifacts }
}

export function updateBooking(
  id: number,
  patch: UpdateBookingInput,
  actor: AuthUser,
  options?: { nowMs?: number },
): { item: BookingDTO; room: RoomDTO; previousAttendeeIds: Array<number> } {
  const nowMs = options?.nowMs ?? Date.now()
  const db = getDb()
  const settings = getGlobalSettings()

  const tx = db.transaction(() => {
    const existing = getBookingRowById(id)
    if (!existing) {
      throw new AppError(404, '预约不存在', { code: 'BOOKING_NOT_FOUND' })
    }
    if (!actor.isAdmin && existing.organizer_id !== actor.userid) {
      throw new AppError(403, '仅预约发起人或管理员可修改该预约', {
        code: 'FORBIDDEN',
      })
    }
    if (existing.status !== 'confirmed') {
      throw new AppError(400, '仅可修改已确认状态的预约', {
        code: 'BOOKING_NOT_EDITABLE',
      })
    }

    const roomId =
      patch.roomId !== undefined ? Number(patch.roomId) : existing.room_id
    const room = getRoomRowById(roomId)
    if (!room) {
      throw new AppError(404, '目标会议室不存在', { code: 'ROOM_NOT_FOUND' })
    }
    if (room.enabled !== 1) {
      throw new AppError(400, '目标会议室当前处于停用状态', {
        code: 'ROOM_DISABLED',
      })
    }

    const title =
      patch.title !== undefined ? patch.title.trim() : existing.title
    if (!title || title.length > 200) {
      throw new AppError(400, '会议主题不能为空且不超过 200 字', {
        code: 'INVALID_TITLE',
      })
    }

    const startMs =
      patch.startMs !== undefined ? patch.startMs : existing.start_ms
    const endMs = patch.endMs !== undefined ? patch.endMs : existing.end_ms
    const timeChanged =
      startMs !== existing.start_ms || endMs !== existing.end_ms
    const roomChanged = roomId !== existing.room_id

    if (timeChanged || roomChanged) {
      validateBookingSlot(
        startMs,
        endMs,
        room,
        settings,
        nowMs,
        patch.tzOffset,
      )
    }

    const remindMinutes =
      patch.remindMinutes !== undefined
        ? Number(patch.remindMinutes)
        : existing.remind_minutes
    if (
      !Number.isInteger(remindMinutes) ||
      remindMinutes < 0 ||
      remindMinutes > 1440
    ) {
      throw new AppError(400, 'remindMinutes 必须为 0~1440 的整数', {
        code: 'INVALID_REMIND_MINUTES',
      })
    }

    const conflict = db
      .prepare(
        `
        SELECT id, title, start_ms, end_ms, organizer_name, is_private, organizer_id, attendee_ids
        FROM bookings
        WHERE room_id = ?
          AND id != ?
          AND status = 'confirmed'
          AND start_ms < ?
          AND end_ms > ?
        ORDER BY start_ms ASC
        LIMIT 1
      `,
      )
      .get(roomId, id, endMs, startMs) as
      | Pick<
          BookingRow,
          | 'id'
          | 'title'
          | 'start_ms'
          | 'end_ms'
          | 'organizer_name'
          | 'is_private'
          | 'organizer_id'
          | 'attendee_ids'
        >
      | undefined

    if (conflict) {
      throw new AppError(409, '该会议室在目标时段已被预订', {
        code: 'BOOKING_CONFLICT',
        conflict: toConflictInfo(conflict, actor),
      })
    }

    const previousAttendeeIds = parseAttendeeIds(existing.attendee_ids)
    const attendeeIds =
      patch.attendeeIds !== undefined
        ? sanitizeAttendeeIds(patch.attendeeIds)
        : previousAttendeeIds
    const attendeeNames =
      patch.attendeeNames !== undefined
        ? patch.attendeeNames
        : parseAttendeeNames(existing.attendee_names)
    const agenda =
      patch.agenda !== undefined
        ? patch.agenda.trim().slice(0, 2000)
        : existing.agenda
    const isPrivate =
      patch.isPrivate !== undefined
        ? patch.isPrivate
          ? 1
          : 0
        : existing.is_private
    const withVideo =
      patch.withVideo !== undefined
        ? patch.withVideo
          ? 1
          : 0
        : existing.with_video
    const meetingUrl =
      patch.meetingUrl !== undefined
        ? patch.meetingUrl.trim().slice(0, 500)
        : existing.meeting_url

    // 开始时间或提醒分钟变更时重置提醒标记
    const remindedAt =
      startMs !== existing.start_ms || remindMinutes !== existing.remind_minutes
        ? null
        : existing.reminded_at

    db.prepare(
      `
      UPDATE bookings
      SET room_id = ?, title = ?, start_ms = ?, end_ms = ?,
          attendee_ids = ?, attendee_names = ?, agenda = ?,
          is_private = ?, remind_minutes = ?, reminded_at = ?,
          with_video = ?, meeting_url = ?, updated_at = ?
      WHERE id = ?
    `,
    ).run(
      roomId,
      title,
      startMs,
      endMs,
      JSON.stringify(attendeeIds),
      JSON.stringify(attendeeNames),
      agenda,
      isPrivate,
      remindMinutes,
      remindedAt,
      withVideo,
      meetingUrl,
      nowMs,
      id,
    )

    const updated = toBookingDTO(getBookingRowById(id)!, actor)
    return {
      item: updated,
      room: toRoomDTO(room, false),
      previousAttendeeIds,
    }
  })

  return tx.immediate()
}

export function cancelBooking(
  id: number,
  scope: 'single' | 'series',
  actor: AuthUser,
  options?: { nowMs?: number },
): {
  item: BookingDTO
  cancelledIds: Array<number>
  room: RoomDTO | null
} {
  const nowMs = options?.nowMs ?? Date.now()
  const db = getDb()

  const tx = db.transaction(() => {
    const existing = getBookingRowById(id)
    if (!existing) {
      throw new AppError(404, '预约不存在', { code: 'BOOKING_NOT_FOUND' })
    }
    if (!actor.isAdmin && existing.organizer_id !== actor.userid) {
      throw new AppError(403, '仅预约发起人或管理员可取消该预约', {
        code: 'FORBIDDEN',
      })
    }

    const cancelledIds: Array<number> = []

    if (scope === 'series' && existing.series_id) {
      const targets = db
        .prepare(
          `
          SELECT id
          FROM bookings
          WHERE series_id = ?
            AND status = 'confirmed'
            AND (start_ms > ? OR id = ?)
          ORDER BY start_ms ASC
        `,
        )
        .all(existing.series_id, nowMs, id) as Array<{ id: number }>

      if (targets.length === 0) {
        throw new AppError(400, '该系列中无可取消的预约', {
          code: 'BOOKING_NOT_CANCELLABLE',
        })
      }

      const cancelStmt = db.prepare(
        `UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      )
      for (const t of targets) {
        cancelStmt.run(nowMs, t.id)
        cancelledIds.push(t.id)
      }
    } else {
      if (existing.status !== 'confirmed') {
        throw new AppError(400, '该预约当前状态无法取消', {
          code: 'BOOKING_NOT_CANCELLABLE',
        })
      }
      db.prepare(
        `UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?`,
      ).run(nowMs, id)
      cancelledIds.push(id)
    }

    const updated = toBookingDTO(getBookingRowById(id)!, actor)
    const roomRow = getRoomRowById(existing.room_id)
    return {
      item: updated,
      cancelledIds,
      room: roomRow ? toRoomDTO(roomRow, false) : null,
    }
  })

  return tx.immediate()
}

export function endBookingEarly(
  id: number,
  options: { actor?: AuthUser; bypassAuth?: boolean; nowMs?: number },
): BookingDTO {
  const nowMs = options.nowMs ?? Date.now()
  const db = getDb()

  const tx = db.transaction(() => {
    const existing = getBookingRowById(id)
    if (!existing) {
      throw new AppError(404, '预约不存在', { code: 'BOOKING_NOT_FOUND' })
    }
    if (!options.bypassAuth) {
      const actor = options.actor
      if (!actor || (!actor.isAdmin && existing.organizer_id !== actor.userid)) {
        throw new AppError(403, '仅预约发起人或管理员可提前结束该预约', {
          code: 'FORBIDDEN',
        })
      }
    }
    if (existing.status !== 'confirmed') {
      throw new AppError(400, '仅可提前结束已确认状态的预约', {
        code: 'BOOKING_NOT_ACTIVE',
      })
    }
    if (nowMs < existing.start_ms || nowMs >= existing.end_ms) {
      throw new AppError(400, '仅可提前结束正在进行中的预约', {
        code: 'BOOKING_NOT_IN_PROGRESS',
      })
    }

    // 收缩结束时间为当前时间（且不早于 start_ms + 60000，也不超过原 end_ms）
    const newEndMs = Math.min(
      existing.end_ms,
      Math.max(nowMs, existing.start_ms + 60_000),
    )

    db.prepare(
      `
      UPDATE bookings
      SET end_ms = ?, status = 'ended_early', updated_at = ?
      WHERE id = ?
    `,
    ).run(newEndMs, nowMs, id)

    return toBookingDTO(getBookingRowById(id)!, options.actor ?? null)
  })

  return tx.immediate()
}

export function checkinBooking(
  id: number,
  options: {
    actor?: AuthUser
    checkedInBy: number
    bypassAuth?: boolean
    nowMs?: number
  },
): BookingDTO {
  const nowMs = options.nowMs ?? Date.now()
  const db = getDb()

  const tx = db.transaction(() => {
    const existing = getBookingRowById(id)
    if (!existing) {
      throw new AppError(404, '预约不存在', { code: 'BOOKING_NOT_FOUND' })
    }
    if (!options.bypassAuth) {
      const actor = options.actor
      const attendees = parseAttendeeIds(existing.attendee_ids)
      const allowed =
        actor &&
        (actor.isAdmin ||
          existing.organizer_id === actor.userid ||
          attendees.includes(actor.userid))
      if (!allowed) {
        throw new AppError(403, '仅发起人、参会人或管理员可签到', {
          code: 'FORBIDDEN',
        })
      }
    }
    if (existing.status !== 'confirmed') {
      throw new AppError(400, '仅可对已确认的预约签到', {
        code: 'BOOKING_NOT_ACTIVE',
      })
    }

    const earliestCheckin = existing.start_ms - 15 * 60_000
    if (nowMs < earliestCheckin) {
      throw new AppError(400, '会议开始前 15 分钟起才可签到', {
        code: 'CHECKIN_TOO_EARLY',
      })
    }
    if (nowMs >= existing.end_ms) {
      throw new AppError(400, '会议已结束，无法签到', {
        code: 'BOOKING_ALREADY_ENDED',
      })
    }

    // 已签到时幂等返回
    if (existing.checked_in_at !== null) {
      return toBookingDTO(existing, options.actor ?? null)
    }

    db.prepare(
      `
      UPDATE bookings
      SET checked_in_at = ?, checked_in_by = ?, updated_at = ?
      WHERE id = ?
    `,
    ).run(nowMs, options.checkedInBy, nowMs, id)

    return toBookingDTO(getBookingRowById(id)!, options.actor ?? null)
  })

  return tx.immediate()
}

// ---- 门口平板屏免登录业务 ----

const QUICK_BOOK_DURATIONS = new Set([15, 30, 45, 60])

export function getDisplayState(
  displayToken: string,
  options?: { nowMs?: number; tzOffset?: number },
): {
  room: PublicRoomDTO
  nowMs: number
  currentBooking: DisplayBookingDTO | null
  nextBooking: DisplayBookingDTO | null
  todayBookings: Array<DisplayBookingDTO>
  settings: { autoReleaseEnabled: boolean; autoReleaseMinutes: number }
} {
  const nowMs = options?.nowMs ?? Date.now()
  const room = getRoomRowByDisplayToken(displayToken)
  if (!room) {
    throw new AppError(404, '无效的门口屏访问令牌', {
      code: 'DISPLAY_TOKEN_NOT_FOUND',
    })
  }

  const db = getDb()
  const { startMs: dayStart, endMs: dayEnd } = todayRangeMs(
    nowMs,
    options?.tzOffset,
  )

  const todayRows = db
    .prepare(
      `
      SELECT *
      FROM bookings
      WHERE room_id = ?
        AND status IN ('confirmed', 'ended_early')
        AND start_ms < ?
        AND end_ms > ?
      ORDER BY start_ms ASC, id ASC
    `,
    )
    .all(room.id, dayEnd, dayStart) as Array<BookingRow>

  const currentRow =
    todayRows.find(
      (b) =>
        b.status === 'confirmed' && b.start_ms <= nowMs && b.end_ms > nowMs,
    ) ?? null

  const nextRow =
    todayRows.find((b) => b.status === 'confirmed' && b.start_ms > nowMs) ??
    null

  const globalSettings = getGlobalSettings()

  return {
    room: toPublicRoomDTO(room),
    nowMs,
    currentBooking: currentRow ? toDisplayBookingDTO(currentRow) : null,
    nextBooking: nextRow ? toDisplayBookingDTO(nextRow) : null,
    todayBookings: todayRows.map(toDisplayBookingDTO),
    settings: {
      autoReleaseEnabled: globalSettings.autoReleaseEnabled,
      autoReleaseMinutes: globalSettings.autoReleaseMinutes,
    },
  }
}

export function quickBookFromDisplay(
  displayToken: string,
  input: { durationMinutes: number; title?: string },
  options?: { nowMs?: number },
): DisplayBookingDTO {
  const nowMs = options?.nowMs ?? Date.now()
  const durationMinutes = Number(input.durationMinutes)
  if (!QUICK_BOOK_DURATIONS.has(durationMinutes)) {
    throw new AppError(400, '快速预订时长仅支持 15 / 30 / 45 / 60 分钟', {
      code: 'INVALID_DURATION',
    })
  }

  const title = (typeof input.title === 'string' ? input.title : '').trim().slice(0, 200) || '临时会议'
  const startMs = nowMs
  const endMs = nowMs + durationMinutes * 60_000

  const db = getDb()
  const tx = db.transaction(() => {
    const room = getRoomRowByDisplayToken(displayToken)
    if (!room) {
      throw new AppError(404, '无效的门口屏访问令牌', {
        code: 'DISPLAY_TOKEN_NOT_FOUND',
      })
    }
    if (room.enabled !== 1) {
      throw new AppError(400, '该会议室当前处于停用状态', {
        code: 'ROOM_DISABLED',
      })
    }

    const conflict = db
      .prepare(
        `
        SELECT id, title, start_ms, end_ms, organizer_name, is_private, organizer_id, attendee_ids
        FROM bookings
        WHERE room_id = ?
          AND status = 'confirmed'
          AND start_ms < ?
          AND end_ms > ?
        ORDER BY start_ms ASC
        LIMIT 1
      `,
      )
      .get(room.id, endMs, startMs) as
      | Pick<
          BookingRow,
          | 'id'
          | 'title'
          | 'start_ms'
          | 'end_ms'
          | 'organizer_name'
          | 'is_private'
          | 'organizer_id'
          | 'attendee_ids'
        >
      | undefined

    if (conflict) {
      throw new AppError(409, '与接下来的会议时段冲突，请缩短时长', {
        code: 'BOOKING_CONFLICT',
        conflict: toConflictInfo(conflict, null),
      })
    }

    const res = db
      .prepare(
        `
        INSERT INTO bookings (
          room_id, series_id, title, start_ms, end_ms,
          organizer_id, organizer_name, attendee_ids, attendee_names,
          agenda, is_private, remind_minutes, reminded_at,
          with_video, meeting_url, status, checked_in_at, checked_in_by,
          source, created_at, updated_at
        ) VALUES (
          ?, NULL, ?, ?, ?,
          0, '门口屏快速预订', '[]', '{}',
          '', 0, 0, NULL,
          0, '', 'confirmed', ?, 0,
          'display', ?, ?
        )
      `,
      )
      .run(room.id, title, startMs, endMs, nowMs, nowMs, nowMs)

    const created = getBookingRowById(Number(res.lastInsertRowid))!
    return toDisplayBookingDTO(created)
  })

  return tx.immediate()
}

export function checkinFromDisplay(
  displayToken: string,
  options?: { nowMs?: number },
): DisplayBookingDTO {
  const nowMs = options?.nowMs ?? Date.now()
  const room = getRoomRowByDisplayToken(displayToken)
  if (!room) {
    throw new AppError(404, '无效的门口屏访问令牌', {
      code: 'DISPLAY_TOKEN_NOT_FOUND',
    })
  }

  const db = getDb()
  // 允许为当前进行中或 15 分钟内即将开始的预约签到
  const target = db
    .prepare(
      `
      SELECT *
      FROM bookings
      WHERE room_id = ?
        AND status = 'confirmed'
        AND start_ms <= ?
        AND end_ms > ?
      ORDER BY start_ms ASC
      LIMIT 1
    `,
    )
    .get(room.id, nowMs + 15 * 60_000, nowMs) as BookingRow | undefined

  if (!target) {
    throw new AppError(404, '当前没有可签到的进行中预约', {
      code: 'NO_ACTIVE_BOOKING',
    })
  }

  checkinBooking(target.id, { checkedInBy: 0, bypassAuth: true, nowMs })
  return toDisplayBookingDTO(getBookingRowById(target.id)!)
}

export function endEarlyFromDisplay(
  displayToken: string,
  options?: { nowMs?: number },
): DisplayBookingDTO {
  const nowMs = options?.nowMs ?? Date.now()
  const room = getRoomRowByDisplayToken(displayToken)
  if (!room) {
    throw new AppError(404, '无效的门口屏访问令牌', {
      code: 'DISPLAY_TOKEN_NOT_FOUND',
    })
  }

  const db = getDb()
  const current = db
    .prepare(
      `
      SELECT *
      FROM bookings
      WHERE room_id = ?
        AND status = 'confirmed'
        AND start_ms <= ?
        AND end_ms > ?
      ORDER BY start_ms ASC
      LIMIT 1
    `,
    )
    .get(room.id, nowMs, nowMs) as BookingRow | undefined

  if (!current) {
    throw new AppError(404, '当前没有进行中的预约', {
      code: 'NO_ACTIVE_BOOKING',
    })
  }

  endBookingEarly(current.id, { bypassAuth: true, nowMs })
  return toDisplayBookingDTO(getBookingRowById(current.id)!)
}
