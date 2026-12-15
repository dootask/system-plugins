import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, ensureBuiltinSeeded, setDbForTesting } from '#/lib/db'
import { AppError } from '#/lib/errors'
import { cancelBooking, createBookings } from '#/lib/repo/bookings'
import {
  createRoom,
  deleteRoom,
  getRoomById,
  listRooms,
  updateRoom,
} from '#/lib/repo/rooms'
import type { AuthUser } from '#/lib/types'

const ADMIN: AuthUser = {
  userid: 1,
  nickname: '管理员',
  isAdmin: true,
}

// 固定在 2026-06-15 09:00 Asia/Shanghai (UTC+8)
const BASE_NOW = Date.parse('2026-06-15T09:00:00+08:00')
const SLOT_START = Date.parse('2026-06-15T10:00:00+08:00')
const SLOT_END = Date.parse('2026-06-15T11:00:00+08:00')

describe('rooms repository & seeding', () => {
  beforeEach(() => {
    delete process.env.MEETING_ROOM_SKIP_SEED
    setDbForTesting(new Database(':memory:'))
  })

  afterEach(() => {
    delete process.env.MEETING_ROOM_SKIP_SEED
    closeDb()
  })

  it('seeds 5 builtin sample rooms idempotently and respects MEETING_ROOM_SKIP_SEED', () => {
    process.env.MEETING_ROOM_SKIP_SEED = 'true'
    const db1 = new Database(':memory:')
    setDbForTesting(db1, { seed: true })
    expect(listRooms()).toHaveLength(0)

    delete process.env.MEETING_ROOM_SKIP_SEED
    const seededFirst = ensureBuiltinSeeded(db1)
    expect(seededFirst).toBe(true)
    const rooms = listRooms({ includeDisplayToken: true })
    expect(rooms).toHaveLength(5)
    for (const r of rooms) {
      expect(r.displayToken).toMatch(/^[0-9a-f]{32}$/)
    }

    // 再次触发保持幂等，不重复播种
    const seededSecond = ensureBuiltinSeeded(db1)
    expect(seededSecond).toBe(false)
    expect(listRooms()).toHaveLength(5)
  })

  it('supports room CRUD, hides displayToken for non-admin, and regenerates displayToken', () => {
    const created = createRoom(
      {
        name: '青松 · 401',
        floor: '4F',
        capacity: 10,
        tags: ['投屏', '白板', '投屏'],
        description: '测试会议室',
        openStart: '08:30',
        openEnd: '21:00',
        sortOrder: 5,
      },
      ADMIN.userid,
      BASE_NOW,
    )

    expect(created.id).toBeGreaterThan(0)
    expect(created.name).toBe('青松 · 401')
    expect(created.tags).toEqual(['投屏', '白板'])
    expect(created.displayToken).toMatch(/^[0-9a-f]{32}$/)

    // 非管理员不可见 displayToken
    const publicList = listRooms({ includeDisplayToken: false })
    expect(publicList).toHaveLength(1)
    expect(publicList[0].displayToken).toBeUndefined()

    // 管理员可见 displayToken
    const adminList = listRooms({ includeDisplayToken: true })
    expect(adminList[0].displayToken).toBe(created.displayToken)

    // 更新房间信息并停用 + 刷新 displayToken
    const updated = updateRoom(
      created.id,
      {
        name: '青松 · 401A',
        capacity: 12,
        enabled: false,
        regenerateDisplayToken: true,
      },
      BASE_NOW + 1000,
    )
    expect(updated.name).toBe('青松 · 401A')
    expect(updated.capacity).toBe(12)
    expect(updated.enabled).toBe(false)
    expect(updated.displayToken).not.toBe(created.displayToken)
    expect(updated.displayToken).toMatch(/^[0-9a-f]{32}$/)

    // 默认不返回停用房间，仅 includeDisabled=true 返回
    expect(listRooms()).toHaveLength(0)
    expect(listRooms({ includeDisabled: true })).toHaveLength(1)
  })

  it('blocks room deletion when active/future confirmed bookings exist, and allows deletion after cancellation', () => {
    const room = createRoom({ name: '凌云 · 601', capacity: 8 }, ADMIN.userid, BASE_NOW)

    const { item: booking } = createBookings(
      {
        roomId: room.id,
        title: '季度复盘',
        startMs: SLOT_START,
        endMs: SLOT_END,
      },
      ADMIN,
      { nowMs: BASE_NOW },
    )

    // 存在未来 confirmed 预约时应返回 409 拦截
    try {
      deleteRoom(room.id, BASE_NOW)
      expect.unreachable('should have thrown 409')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).status).toBe(409)
      expect((err as AppError).code).toBe('ROOM_HAS_ACTIVE_BOOKINGS')
    }

    // 取消该预约后可正常删除（同时级联清理历史记录）
    cancelBooking(booking.id, 'single', ADMIN, { nowMs: BASE_NOW })
    deleteRoom(room.id, BASE_NOW)
    expect(getRoomById(room.id)).toBeNull()
  })
})
