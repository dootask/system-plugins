import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, setDbForTesting } from '#/lib/db'
import { AppError } from '#/lib/errors'
import { createArtifact } from '#/lib/repo/artifacts'
import {
  cancelBooking,
  checkinBooking,
  checkinFromDisplay,
  createBookings,
  endBookingEarly,
  endEarlyFromDisplay,
  findAvailableRooms,
  getBookingDetail,
  getDisplayState,
  listBookings,
  quickBookFromDisplay,
  updateBooking,
} from '#/lib/repo/bookings'
import { createRoom } from '#/lib/repo/rooms'
import type { AuthUser, RoomDTO } from '#/lib/types'

const ADMIN: AuthUser = { userid: 1, nickname: '管理员', isAdmin: true }
const ALICE: AuthUser = { userid: 10, nickname: 'Alice', isAdmin: false }
const BOB: AuthUser = { userid: 20, nickname: 'Bob', isAdmin: false }
const CAROL: AuthUser = { userid: 30, nickname: 'Carol', isAdmin: false }

// 2026-06-15 是周一（Asia/Shanghai UTC+8）
const MON_0900 = Date.parse('2026-06-15T09:00:00+08:00')
const MON_1000 = Date.parse('2026-06-15T10:00:00+08:00')
const MON_1030 = Date.parse('2026-06-15T10:30:00+08:00')
const MON_1100 = Date.parse('2026-06-15T11:00:00+08:00')
const MON_1200 = Date.parse('2026-06-15T12:00:00+08:00')

describe('bookings repository', () => {
  let roomA: RoomDTO
  let roomB: RoomDTO

  beforeEach(() => {
    setDbForTesting(new Database(':memory:'))
    roomA = createRoom(
      {
        name: '竹林 · 301',
        floor: '3F',
        capacity: 6,
        tags: ['投屏', '白板'],
      },
      ADMIN.userid,
      MON_0900,
    )
    roomB = createRoom(
      {
        name: '云端 · 501',
        floor: '5F',
        capacity: 12,
        tags: ['投屏', '视频会议'],
      },
      ADMIN.userid,
      MON_0900,
    )
  })

  afterEach(() => {
    closeDb()
  })

  it('prevents overlapping bookings in transaction while allowing adjacent slots', () => {
    const first = createBookings(
      {
        roomId: roomA.id,
        title: '产品评审',
        startMs: MON_1000,
        endMs: MON_1100,
      },
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(first.item.id).toBeGreaterThan(0)

    // 重叠时段（10:30–11:30）必须返回 409 且带 conflict
    try {
      createBookings(
        {
          roomId: roomA.id,
          title: '技术同步',
          startMs: MON_1030,
          endMs: MON_1100 + 30 * 60_000,
        },
        BOB,
        { nowMs: MON_0900 },
      )
      expect.unreachable('should have thrown 409')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      const appErr = err as AppError
      expect(appErr.status).toBe(409)
      expect(appErr.code).toBe('BOOKING_CONFLICT')
      expect(appErr.conflict?.id).toBe(first.item.id)
      expect(appErr.conflict?.title).toBe('产品评审')
    }

    // 首尾相接（11:00–12:00）允许创建
    const adjacent = createBookings(
      {
        roomId: roomA.id,
        title: '设计评审',
        startMs: MON_1100,
        endMs: MON_1200,
      },
      BOB,
      { nowMs: MON_0900 },
    )
    expect(adjacent.item.startMs).toBe(MON_1100)

    // 修改自身不与自身冲突，但移到别人时段会 409
    const selfUpdated = updateBooking(
      first.item.id,
      { title: '产品深度评审', startMs: MON_1000, endMs: MON_1030 },
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(selfUpdated.item.title).toBe('产品深度评审')

    expect(() =>
      updateBooking(
        first.item.id,
        { startMs: MON_1100, endMs: MON_1200 },
        ALICE,
        { nowMs: MON_0900 },
      ),
    ).toThrow(AppError)
  })

  it('supports recurring bookings (workdays/weekly), atomic conflict abort, skipConflicts, and series cancel', () => {
    // 先占住周二（2026-06-16）10:00–11:00
    const tueStart = Date.parse('2026-06-16T10:00:00+08:00')
    const tueEnd = Date.parse('2026-06-16T11:00:00+08:00')
    createBookings(
      {
        roomId: roomA.id,
        title: '周二固定会',
        startMs: tueStart,
        endMs: tueEnd,
      },
      BOB,
      { nowMs: MON_0900 },
    )

    // 默认原子校验：连续 4 个工作日遇周二冲突 → 整批回滚（0 条新增）
    expect(() =>
      createBookings(
        {
          roomId: roomA.id,
          title: '每日站会',
          startMs: MON_1000,
          endMs: MON_1100,
          repeat: 'workdays',
          repeatCount: 4,
        },
        ALICE,
        { nowMs: MON_0900 },
      ),
    ).toThrow(AppError)
    expect(listBookings({ roomId: roomA.id }, ADMIN)).toHaveLength(1)

    // 开启 skipConflicts：跳过周二，创建周一/周三/周四 3 场，返回 skippedDates
    const created = createBookings(
      {
        roomId: roomA.id,
        title: '每日站会',
        startMs: MON_1000,
        endMs: MON_1100,
        repeat: 'workdays',
        repeatCount: 4,
        skipConflicts: true,
      },
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(created.items).toHaveLength(3)
    expect(created.skippedDates).toEqual(['2026-06-16'])
    expect(created.item.seriesId).toBeTruthy()
    expect(
      created.items.every((b) => b.seriesId === created.item.seriesId),
    ).toBe(true)

    // 周五（2026-06-19）起连续 2 个工作日 → 第二场跳过周末落在下周一（2026-06-22）
    const friStart = Date.parse('2026-06-19T14:00:00+08:00')
    const friEnd = Date.parse('2026-06-19T15:00:00+08:00')
    const crossWeekend = createBookings(
      {
        roomId: roomB.id,
        title: '跨周末工作日站会',
        startMs: friStart,
        endMs: friEnd,
        repeat: 'workdays',
        repeatCount: 2,
      },
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(crossWeekend.items[1].startMs).toBe(
      Date.parse('2026-06-22T14:00:00+08:00'),
    )

    // 取消单场 vs 取消系列未开始场次
    const singleCancel = cancelBooking(
      created.items[0].id,
      'single',
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(singleCancel.cancelledIds).toEqual([created.items[0].id])
    expect(singleCancel.item.status).toBe('cancelled')

    const seriesCancel = cancelBooking(
      created.items[1].id,
      'series',
      ALICE,
      { nowMs: MON_0900 },
    )
    expect(seriesCancel.cancelledIds).toEqual([
      created.items[1].id,
      created.items[2].id,
    ])
  })

  it('masks private bookings and artifacts for unauthorized viewers, while showing full details to organizer, attendees, and admin', () => {
    const { item } = createBookings(
      {
        roomId: roomA.id,
        title: '核心薪酬保密讨论',
        startMs: MON_1000,
        endMs: MON_1100,
        attendeeIds: [BOB.userid],
        attendeeNames: { [String(BOB.userid)]: BOB.nickname },
        agenda: '仅管理层可见议程',
        isPrivate: true,
        withVideo: true,
        meetingUrl: 'https://meet.example.com/secret',
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    createArtifact({
      bookingId: item.id,
      kind: 'summary',
      content: '机密纪要内容',
      createdBy: ALICE.userid,
      nowMs: MON_1000,
    })

    // 外部无关人 Carol 列表和详情都被脱敏，且 artifacts 为空
    const carolList = listBookings({ date: '2026-06-15' }, CAROL)
    expect(carolList).toHaveLength(1)
    expect(carolList[0].masked).toBe(true)
    expect(carolList[0].title).toBe('')
    expect(carolList[0].agenda).toBe('')
    expect(carolList[0].attendeeIds).toEqual([])
    expect(carolList[0].attendeeNames).toEqual({})
    expect(carolList[0].meetingUrl).toBe('')

    const carolDetail = getBookingDetail(item.id, CAROL)
    expect(carolDetail.item.masked).toBe(true)
    expect(carolDetail.artifacts).toEqual([])

    // 发起人 Alice、参会人 Bob、管理员均可看到完整信息与 artifacts
    for (const viewer of [ALICE, BOB, ADMIN]) {
      const detail = getBookingDetail(item.id, viewer)
      expect(detail.item.masked).toBe(false)
      expect(detail.item.title).toBe('核心薪酬保密讨论')
      expect(detail.item.agenda).toBe('仅管理层可见议程')
      expect(detail.item.attendeeIds).toEqual([BOB.userid])
      expect(detail.artifacts).toHaveLength(1)
    }

    // 门口屏也强制脱敏私密预约
    const display = getDisplayState(roomA.displayToken!, { nowMs: MON_1030 })
    expect(display.currentBooking?.masked).toBe(true)
    expect(display.currentBooking?.title).toBe('')
  })

  it('supports end-early shrinking endMs and immediately freeing room for next booking', () => {
    const { item } = createBookings(
      {
        roomId: roomA.id,
        title: '架构评审',
        startMs: MON_1000,
        endMs: MON_1200,
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    // 未开始时不能提前结束
    expect(() =>
      endBookingEarly(item.id, { actor: ALICE, nowMs: MON_0900 }),
    ).toThrow(AppError)

    // 非发起人且非管理员无权提前结束
    expect(() =>
      endBookingEarly(item.id, { actor: BOB, nowMs: MON_1030 }),
    ).toThrow(AppError)

    // 10:30 发起人提前结束 → endMs 收缩为 10:30，status = ended_early
    const ended = endBookingEarly(item.id, { actor: ALICE, nowMs: MON_1030 })
    expect(ended.status).toBe('ended_early')
    expect(ended.endMs).toBe(MON_1030)

    // 房间立刻可被他人预订 10:30–11:30
    const next = createBookings(
      {
        roomId: roomA.id,
        title: '临时对齐',
        startMs: MON_1030,
        endMs: MON_1100,
      },
      BOB,
      { nowMs: MON_1030 },
    )
    expect(next.item.status).toBe('confirmed')
  })

  it('supports checkin by organizer/attendee/admin with window & permission checks', () => {
    const { item } = createBookings(
      {
        roomId: roomA.id,
        title: '需求沟通',
        startMs: MON_1000,
        endMs: MON_1100,
        attendeeIds: [BOB.userid],
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    // 开会前 16 分钟不可签到
    expect(() =>
      checkinBooking(item.id, {
        actor: ALICE,
        checkedInBy: ALICE.userid,
        nowMs: MON_1000 - 16 * 60_000,
      }),
    ).toThrow(AppError)

    // 无关人 Carol 无权签到
    expect(() =>
      checkinBooking(item.id, {
        actor: CAROL,
        checkedInBy: CAROL.userid,
        nowMs: MON_1000,
      }),
    ).toThrow(AppError)

    // 参会人 Bob 在会前 10 分钟签到成功
    const checkinTime = MON_1000 - 10 * 60_000
    const checked = checkinBooking(item.id, {
      actor: BOB,
      checkedInBy: BOB.userid,
      nowMs: checkinTime,
    })
    expect(checked.checkedInAt).toBe(checkinTime)
    expect(checked.checkedInBy).toBe(BOB.userid)

    // 重复签到保持幂等
    const checkedAgain = checkinBooking(item.id, {
      actor: ALICE,
      checkedInBy: ALICE.userid,
      nowMs: MON_1000 + 60_000,
    })
    expect(checkedAgain.checkedInAt).toBe(checkinTime)
    expect(checkedAgain.checkedInBy).toBe(BOB.userid)
  })

  it('supports doorway display quick-book, conflict blocking, display checkin, and display end-early', () => {
    // 安排 10:30–11:00 的预约
    const { item: upcoming } = createBookings(
      {
        roomId: roomA.id,
        title: '部门周会',
        startMs: MON_1030,
        endMs: MON_1100,
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    // 10:00 在门口屏点「使用 45 分钟」→ 与 10:30 的会议冲突，应报 409
    try {
      quickBookFromDisplay(
        roomA.displayToken!,
        { durationMinutes: 45 },
        { nowMs: MON_1000 },
      )
      expect.unreachable('should have thrown 409')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).status).toBe(409)
      expect((err as AppError).conflict?.id).toBe(upcoming.id)
    }

    // 10:00 点「使用 30 分钟」→ 恰好 10:00–10:30 不冲突，创建成功且自动签到
    const quick = quickBookFromDisplay(
      roomA.displayToken!,
      { durationMinutes: 30, title: '临时站会' },
      { nowMs: MON_1000 },
    )
    expect(quick.source).toBe('display')
    expect(quick.title).toBe('临时站会')
    expect(quick.checkedInAt).toBe(MON_1000)

    // 10:10 门口屏查看状态并提前结束
    const state = getDisplayState(roomA.displayToken!, {
      nowMs: MON_1000 + 10 * 60_000,
    })
    expect(state.currentBooking?.id).toBe(quick.id)
    expect(state.nextBooking?.id).toBe(upcoming.id)
    expect(state.todayBookings).toHaveLength(2)

    const ended = endEarlyFromDisplay(roomA.displayToken!, {
      nowMs: MON_1000 + 10 * 60_000,
    })
    expect(ended.status).toBe('ended_early')

    // 10:32 为下一场在门口屏签到（checked_in_by = 0）
    const checked = checkinFromDisplay(roomA.displayToken!, {
      nowMs: MON_1030 + 2 * 60_000,
    })
    expect(checked.id).toBe(upcoming.id)
    expect(checked.checkedInAt).toBe(MON_1030 + 2 * 60_000)
  })

  it('finds available rooms filtered by time, minCapacity, tag, and floor', () => {
    createBookings(
      {
        roomId: roomA.id,
        title: '占用竹林',
        startMs: MON_1000,
        endMs: MON_1100,
      },
      ALICE,
      { nowMs: MON_0900 },
    )

    // 10:00–11:00 仅 roomB 空闲
    const avail1 = findAvailableRooms({ startMs: MON_1000, endMs: MON_1100 })
    expect(avail1.map((r) => r.id)).toEqual([roomB.id])

    // 11:00–12:00 两间均空闲，按条件筛选
    const availAll = findAvailableRooms({ startMs: MON_1100, endMs: MON_1200 })
    expect(availAll).toHaveLength(2)

    const byCap = findAvailableRooms({
      startMs: MON_1100,
      endMs: MON_1200,
      minCapacity: 10,
    })
    expect(byCap.map((r) => r.id)).toEqual([roomB.id])

    const byTag = findAvailableRooms({
      startMs: MON_1100,
      endMs: MON_1200,
      tag: '白板',
    })
    expect(byTag.map((r) => r.id)).toEqual([roomA.id])

    const byFloor = findAvailableRooms({
      startMs: MON_1100,
      endMs: MON_1200,
      floor: '5f',
    })
    expect(byFloor.map((r) => r.id)).toEqual([roomB.id])
  })
})
