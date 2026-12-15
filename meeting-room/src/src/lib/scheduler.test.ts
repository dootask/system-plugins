import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, setDbForTesting } from '#/lib/db'
import { setNotifySenderForTesting } from '#/lib/dootask-server'
import {
  checkinBooking,
  createBookings,
  getBookingDetail,
} from '#/lib/repo/bookings'
import { createRoom } from '#/lib/repo/rooms'
import { updateGlobalSettings } from '#/lib/repo/settings'
import { runBookingScheduler } from '#/lib/scheduler'
import type { AuthUser } from '#/lib/types'

const ADMIN: AuthUser = { userid: 1, nickname: '管理员', isAdmin: true }
const ALICE: AuthUser = { userid: 10, nickname: 'Alice', isAdmin: false }
const BOB: AuthUser = { userid: 20, nickname: 'Bob', isAdmin: false }

const MON_0900 = Date.parse('2026-06-15T09:00:00+08:00')
const MON_1000 = Date.parse('2026-06-15T10:00:00+08:00')
const MON_1100 = Date.parse('2026-06-15T11:00:00+08:00')

describe('booking scheduler (pre-meeting reminders & anti-squatting auto-release)', () => {
  const sentMessages: Array<{ userid: number; text: string }> = []

  beforeEach(() => {
    sentMessages.length = 0
    setDbForTesting(new Database(':memory:'))
    setNotifySenderForTesting(async (userid, text) => {
      sentMessages.push({ userid, text })
      return true
    })
  })

  afterEach(() => {
    setNotifySenderForTesting(null)
    closeDb()
  })

  it('sends pre-meeting reminders once and writes reminded_at to avoid duplicates', async () => {
    const room = createRoom(
      { name: '竹林 · 301', floor: '3F', capacity: 6 },
      ADMIN.userid,
      MON_0900,
    )
    const { item } = createBookings(
      {
        roomId: room.id,
        title: '迭代计划会',
        startMs: MON_1000,
        endMs: MON_1100,
        attendeeIds: [BOB.userid],
        remindMinutes: 15,
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    // 09:40（距开始 20 分钟）尚不到提醒点
    const r1 = await runBookingScheduler(Date.parse('2026-06-15T09:40:00+08:00'))
    expect(r1.reminded).toBe(0)
    expect(sentMessages).toHaveLength(0)

    // 09:46（距开始 14 分钟）触发提醒，通知发起人 + 参会人
    const r2 = await runBookingScheduler(Date.parse('2026-06-15T09:46:00+08:00'))
    expect(r2.reminded).toBe(1)
    expect(r2.remindedIds).toEqual([item.id])
    expect(sentMessages.map((m) => m.userid).sort((a, b) => a - b)).toEqual([
      ALICE.userid,
      BOB.userid,
    ])
    expect(sentMessages[0].text).toContain('open-micro-app')
    expect(sentMessages[0].text).toContain('data-app-id="meeting-room"')
    expect(sentMessages[0].text).toContain('data-app-key="detail"')

    // 09:47 再跑不会重复提醒
    sentMessages.length = 0
    const r3 = await runBookingScheduler(Date.parse('2026-06-15T09:47:00+08:00'))
    expect(r3.reminded).toBe(0)
    expect(sentMessages).toHaveLength(0)

    const detail = getBookingDetail(item.id, ALICE)
    expect(detail.item.remindedAt).toBe(Date.parse('2026-06-15T09:46:00+08:00'))
  })

  it('auto-releases unchecked-in ongoing bookings only when auto_release_enabled is true and spares checked-in bookings', async () => {
    const room1 = createRoom({ name: '竹林 · 301', capacity: 6 }, ADMIN.userid, MON_0900)
    const room2 = createRoom({ name: '清风 · 302', capacity: 8 }, ADMIN.userid, MON_0900)

    const { item: unchecked } = createBookings(
      {
        roomId: room1.id,
        title: '未签到会议',
        startMs: MON_1000,
        endMs: MON_1100,
        remindMinutes: 0,
      },
      ALICE,
      { nowMs: MON_0900 },
    )
    const { item: checked } = createBookings(
      {
        roomId: room2.id,
        title: '已签到会议',
        startMs: MON_1000,
        endMs: MON_1100,
        remindMinutes: 0,
      },
      BOB,
      { nowMs: MON_0900 },
    )

    // Bob 准时签到
    checkinBooking(checked.id, {
      actor: BOB,
      checkedInBy: BOB.userid,
      nowMs: MON_1000 + 2 * 60_000,
    })

    const at1020 = Date.parse('2026-06-15T10:20:00+08:00')

    // 默认 auto_release_enabled = false，不释放
    const resDisabled = await runBookingScheduler(at1020)
    expect(resDisabled.autoReleased).toBe(0)
    expect(getBookingDetail(unchecked.id, ADMIN).item.status).toBe('confirmed')

    // 开启防占坑自动释放（15 分钟）
    updateGlobalSettings({ autoReleaseEnabled: true, autoReleaseMinutes: 15 })

    // 10:14 尚未超期
    const resBeforeGrace = await runBookingScheduler(
      Date.parse('2026-06-15T10:14:00+08:00'),
    )
    expect(resBeforeGrace.autoReleased).toBe(0)

    // 10:20 超期：未签到的被自动释放并通知发起人，已签到的不受影响
    const resReleased = await runBookingScheduler(at1020)
    expect(resReleased.autoReleased).toBe(1)
    expect(resReleased.autoReleasedIds).toEqual([unchecked.id])
    expect(getBookingDetail(unchecked.id, ADMIN).item.status).toBe(
      'auto_released',
    )
    expect(getBookingDetail(checked.id, ADMIN).item.status).toBe('confirmed')
    expect(sentMessages).toHaveLength(1)
    expect(sentMessages[0].userid).toBe(ALICE.userid)
    expect(sentMessages[0].text).toContain('超时自动释放')
  })
})
