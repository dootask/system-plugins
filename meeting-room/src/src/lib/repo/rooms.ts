import { randomBytes } from 'node:crypto'
import { deleteBookingRecordingFiles } from '#/lib/audio'
import { getDb } from '#/lib/db'
import { AppError } from '#/lib/errors'
import { parseHHMM } from '#/lib/time'
import type {
  CreateRoomInput,
  PublicRoomDTO,
  RoomDTO,
  UpdateRoomInput,
} from '#/lib/types'

export interface RoomRow {
  id: number
  name: string
  floor: string
  capacity: number
  tags: string
  description: string
  image_url: string
  open_start: string
  open_end: string
  enabled: number
  sort_order: number
  display_token: string
  created_by: number
  created_at: number
  updated_at: number
}

export function generateDisplayToken(): string {
  return randomBytes(16).toString('hex')
}

function parseTags(raw: string): Array<string> {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    /* ignore */
  }
  return []
}

function sanitizeTags(tags: Array<string> | undefined): Array<string> {
  if (!tags) return []
  const set = new Set<string>()
  for (const t of tags) {
    const s = String(t).trim()
    if (s) set.add(s.slice(0, 32))
  }
  return [...set]
}

export function toRoomDTO(row: RoomRow, includeDisplayToken: boolean): RoomDTO {
  const dto: RoomDTO = {
    id: row.id,
    name: row.name,
    floor: row.floor,
    capacity: row.capacity,
    tags: parseTags(row.tags),
    description: row.description,
    imageUrl: row.image_url,
    openStart: row.open_start,
    openEnd: row.open_end,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (includeDisplayToken) {
    dto.displayToken = row.display_token
  }
  return dto
}

export function toPublicRoomDTO(row: RoomRow): PublicRoomDTO {
  const { displayToken: _omit, ...pub } = toRoomDTO(row, false)
  return pub
}

function validateOpenRange(openStart: string, openEnd: string): void {
  const s = parseHHMM(openStart)
  const e = parseHHMM(openEnd)
  if (s === null || e === null) {
    throw new AppError(400, '开放时间格式必须为 HH:MM', {
      code: 'INVALID_OPEN_HOURS',
    })
  }
  if (s >= e) {
    throw new AppError(400, '开放结束时间必须晚于开始时间', {
      code: 'INVALID_OPEN_HOURS',
    })
  }
}

export function listRooms(options?: {
  includeDisabled?: boolean
  includeDisplayToken?: boolean
}): Array<RoomDTO> {
  const db = getDb()
  const includeDisabled = options?.includeDisabled ?? false
  const includeDisplayToken = options?.includeDisplayToken ?? false
  const sql = includeDisabled
    ? 'SELECT * FROM rooms ORDER BY sort_order ASC, id ASC'
    : 'SELECT * FROM rooms WHERE enabled = 1 ORDER BY sort_order ASC, id ASC'
  const rows = db.prepare(sql).all() as Array<RoomRow>
  return rows.map((r) => toRoomDTO(r, includeDisplayToken))
}

export function getRoomRowById(id: number): RoomRow | null {
  const db = getDb()
  const row = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as
    | RoomRow
    | undefined
  return row ?? null
}

export function getRoomById(
  id: number,
  options?: { includeDisplayToken?: boolean },
): RoomDTO | null {
  const row = getRoomRowById(id)
  if (!row) return null
  return toRoomDTO(row, options?.includeDisplayToken ?? false)
}

export function getRoomRowByDisplayToken(token: string): RoomRow | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM rooms WHERE display_token = ?')
    .get(trimmed) as RoomRow | undefined
  return row ?? null
}

export function createRoom(
  input: CreateRoomInput,
  createdBy: number,
  nowMs: number = Date.now(),
): RoomDTO {
  const name = (typeof input.name === 'string' ? input.name : '').trim()
  if (!name || name.length > 100) {
    throw new AppError(400, '会议室名称不能为空且不超过 100 字', {
      code: 'INVALID_ROOM_NAME',
    })
  }

  const floor = (input.floor ?? '').trim().slice(0, 50)
  const capacity = input.capacity ?? 6
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10_000) {
    throw new AppError(400, '容纳人数必须为正整数', {
      code: 'INVALID_CAPACITY',
    })
  }

  const openStart = (input.openStart ?? '08:00').trim()
  const openEnd = (input.openEnd ?? '20:00').trim()
  validateOpenRange(openStart, openEnd)

  const tags = sanitizeTags(input.tags)
  const description = (input.description ?? '').trim().slice(0, 500)
  const imageUrl = (input.imageUrl ?? '').trim().slice(0, 500)
  const enabled = input.enabled === false ? 0 : 1
  const sortOrder = Number.isInteger(input.sortOrder) ? input.sortOrder! : 0
  const displayToken = generateDisplayToken()

  const db = getDb()
  const res = db
    .prepare(
      `
      INSERT INTO rooms (
        name, floor, capacity, tags, description, image_url,
        open_start, open_end, enabled, sort_order, display_token,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    )
    .run(
      name,
      floor,
      capacity,
      JSON.stringify(tags),
      description,
      imageUrl,
      openStart,
      openEnd,
      enabled,
      sortOrder,
      displayToken,
      createdBy,
      nowMs,
      nowMs,
    )

  const created = getRoomRowById(Number(res.lastInsertRowid))!
  return toRoomDTO(created, true)
}

export function updateRoom(
  id: number,
  patch: UpdateRoomInput,
  nowMs: number = Date.now(),
): RoomDTO {
  const existing = getRoomRowById(id)
  if (!existing) {
    throw new AppError(404, '会议室不存在', { code: 'ROOM_NOT_FOUND' })
  }

  const name =
    patch.name !== undefined ? patch.name.trim() : existing.name
  if (!name || name.length > 100) {
    throw new AppError(400, '会议室名称不能为空且不超过 100 字', {
      code: 'INVALID_ROOM_NAME',
    })
  }

  const floor =
    patch.floor !== undefined
      ? patch.floor.trim().slice(0, 50)
      : existing.floor
  const capacity =
    patch.capacity !== undefined ? patch.capacity : existing.capacity
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10_000) {
    throw new AppError(400, '容纳人数必须为正整数', {
      code: 'INVALID_CAPACITY',
    })
  }

  const openStart =
    patch.openStart !== undefined
      ? patch.openStart.trim()
      : existing.open_start
  const openEnd =
    patch.openEnd !== undefined ? patch.openEnd.trim() : existing.open_end
  validateOpenRange(openStart, openEnd)

  const tags =
    patch.tags !== undefined
      ? JSON.stringify(sanitizeTags(patch.tags))
      : existing.tags
  const description =
    patch.description !== undefined
      ? patch.description.trim().slice(0, 500)
      : existing.description
  const imageUrl =
    patch.imageUrl !== undefined
      ? patch.imageUrl.trim().slice(0, 500)
      : existing.image_url
  const enabled =
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled
  const sortOrder =
    patch.sortOrder !== undefined && Number.isInteger(patch.sortOrder)
      ? patch.sortOrder
      : existing.sort_order
  const displayToken = patch.regenerateDisplayToken
    ? generateDisplayToken()
    : existing.display_token

  const db = getDb()
  db.prepare(
    `
    UPDATE rooms
    SET name = ?, floor = ?, capacity = ?, tags = ?, description = ?,
        image_url = ?, open_start = ?, open_end = ?, enabled = ?,
        sort_order = ?, display_token = ?, updated_at = ?
    WHERE id = ?
  `,
  ).run(
    name,
    floor,
    capacity,
    tags,
    description,
    imageUrl,
    openStart,
    openEnd,
    enabled,
    sortOrder,
    displayToken,
    nowMs,
    id,
  )

  return toRoomDTO(getRoomRowById(id)!, true)
}

export function deleteRoom(id: number, nowMs: number = Date.now()): void {
  const db = getDb()
  let bookingIds: Array<number> = []
  const tx = db.transaction(() => {
    const existing = getRoomRowById(id)
    if (!existing) {
      throw new AppError(404, '会议室不存在', { code: 'ROOM_NOT_FOUND' })
    }
    const active = db
      .prepare(
        `
        SELECT COUNT(*) AS cnt
        FROM bookings
        WHERE room_id = ? AND status = 'confirmed' AND end_ms > ?
      `,
      )
      .get(id, nowMs) as { cnt: number }
    if (active.cnt > 0) {
      throw new AppError(
        409,
        `该会议室仍有 ${active.cnt} 场未结束的已确认预约，请先取消后再删除`,
        {
          code: 'ROOM_HAS_ACTIVE_BOOKINGS',
          details: { activeCount: active.cnt },
        },
      )
    }
    bookingIds = (
      db
        .prepare('SELECT id FROM bookings WHERE room_id = ?')
        .all(id) as Array<{ id: number }>
    ).map((r) => r.id)
    db.prepare('DELETE FROM rooms WHERE id = ?').run(id)
  })
  tx.immediate()
  for (const bookingId of bookingIds) {
    deleteBookingRecordingFiles(bookingId)
  }
}
