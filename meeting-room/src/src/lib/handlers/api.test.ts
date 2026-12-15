import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, setDbForTesting } from '#/lib/db'
import {
  clearServerCachesForTesting,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
} from '#/lib/dootask-server'
import {
  handleAvailableRooms,
  handleCreateBooking,
  handleGetBooking,
  handleListBookings,
} from '#/lib/handlers/bookings'
import {
  handleDisplayQuickBook,
  handleGetDisplay,
} from '#/lib/handlers/display'
import {
  handleCreateRoom,
  handleDeleteRoom,
  handleListRooms,
} from '#/lib/handlers/rooms'
import {
  handleGetMe,
  handleGetSettings,
  handlePatchSettings,
} from '#/lib/handlers/system'

const ORIG_NODE_ENV = process.env.NODE_ENV
const ORIG_ADMIN_IDS = process.env.MEETING_ROOM_ADMIN_USER_IDS

function makeReq(
  path: string,
  options?: { method?: string; token?: string; body?: unknown },
): Request {
  const headers = new Headers()
  if (options?.token) headers.set('authorization', `Bearer ${options.token}`)
  if (options?.body !== undefined) {
    headers.set('content-type', 'application/json')
  }
  return new Request(`http://localhost:3000/apps/meeting-room${path}`, {
    method: options?.method ?? 'GET',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
}

describe('HTTP API handlers & auth', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test'
    delete process.env.MEETING_ROOM_ADMIN_USER_IDS
    setDbForTesting(new Database(':memory:'))
    clearServerCachesForTesting()
    setNotifySenderForTesting(async () => true)
    setTokenVerifierForTesting(async (token) => {
      if (token === 'dta_admin') {
        return {
          userid: 1,
          nickname: '系统管理员',
          email: 'admin@example.com',
          identity: ['admin'],
        }
      }
      if (token === 'dta_member') {
        return {
          userid: 2,
          nickname: '普通成员',
          email: 'member@example.com',
          identity: [],
        }
      }
      return null
    })
  })

  afterEach(() => {
    process.env.NODE_ENV = ORIG_NODE_ENV
    if (ORIG_ADMIN_IDS === undefined) {
      delete process.env.MEETING_ROOM_ADMIN_USER_IDS
    } else {
      process.env.MEETING_ROOM_ADMIN_USER_IDS = ORIG_ADMIN_IDS
    }
    setTokenVerifierForTesting(null)
    setNotifySenderForTesting(null)
    clearServerCachesForTesting()
    closeDb()
  })

  it('returns 401 in production without token, and falls back to demo admin in dev', async () => {
    // 非 production 无 token → 本地演示管理员
    const devRes = await handleGetMe(makeReq('/api/me'))
    expect(devRes.status).toBe(200)
    const devJson = (await devRes.json()) as {
      user: { userid: number; isAdmin: boolean }
      settings: { autoReleaseEnabled: boolean }
      version: string
    }
    expect(devJson.user.isAdmin).toBe(true)
    expect(devJson.settings.autoReleaseEnabled).toBe(false)
    expect(devJson.version).toBeTruthy()

    // production 无 token → 401
    process.env.NODE_ENV = 'production'
    const prodNoToken = await handleGetMe(makeReq('/api/me'))
    expect(prodNoToken.status).toBe(401)

    // production 无效 token → 401
    const prodBadToken = await handleGetMe(
      makeReq('/api/me', { token: 'dta_invalid' }),
    )
    expect(prodBadToken.status).toBe(401)

    // production 有效 token → 按 identity 判定管理员
    const prodMember = await handleGetMe(
      makeReq('/api/me', { token: 'dta_member' }),
    )
    expect(prodMember.status).toBe(200)
    const memberJson = (await prodMember.json()) as {
      user: { userid: number; isAdmin: boolean }
    }
    expect(memberJson.user.userid).toBe(2)
    expect(memberJson.user.isAdmin).toBe(false)

    // 配置 MEETING_ROOM_ADMIN_USER_IDS 覆盖管理员判定
    process.env.MEETING_ROOM_ADMIN_USER_IDS = '2'
    const promoted = await handleGetMe(
      makeReq('/api/me', { token: 'dta_member' }),
    )
    const promotedJson = (await promoted.json()) as {
      user: { isAdmin: boolean }
    }
    expect(promotedJson.user.isAdmin).toBe(true)
  })

  it('enforces admin RBAC on settings & rooms and supports ISO dates on /api/bookings/available', async () => {
    // 普通成员访问 settings 返回 403
    const forbiddenSettings = await handleGetSettings(
      makeReq('/api/settings', { token: 'dta_member' }),
    )
    expect(forbiddenSettings.status).toBe(403)

    // 管理员更新配置成功
    const patchRes = await handlePatchSettings(
      makeReq('/api/settings', {
        method: 'PATCH',
        token: 'dta_admin',
        body: { autoReleaseEnabled: true, autoReleaseMinutes: 20 },
      }),
    )
    expect(patchRes.status).toBe(200)
    const patchJson = (await patchRes.json()) as {
      settings: { autoReleaseEnabled: boolean; autoReleaseMinutes: number }
    }
    expect(patchJson.settings.autoReleaseEnabled).toBe(true)
    expect(patchJson.settings.autoReleaseMinutes).toBe(20)

    // 管理员创建房间
    const createRoomRes = await handleCreateRoom(
      makeReq('/api/rooms', {
        method: 'POST',
        token: 'dta_admin',
        body: {
          name: '清风 · 302',
          floor: '3F',
          capacity: 8,
          tags: ['投屏', '视频会议'],
        },
      }),
    )
    expect(createRoomRes.status).toBe(201)
    const roomJson = (await createRoomRes.json()) as {
      item: { id: number; displayToken: string }
    }
    const roomId = roomJson.item.id
    const displayToken = roomJson.item.displayToken

    // 普通成员拉房间列表不返回 displayToken
    const memberRoomsRes = await handleListRooms(
      makeReq('/api/rooms', { token: 'dta_member' }),
    )
    const memberRoomsJson = (await memberRoomsRes.json()) as {
      items: Array<{ id: number; displayToken?: string }>
    }
    expect(memberRoomsJson.items).toHaveLength(1)
    expect(memberRoomsJson.items[0].displayToken).toBeUndefined()

    // 构造明天 10:00–11:00（Asia/Shanghai）时间，供 ISO 字符串测试
    const tomorrow = new Date(Date.now() + 86_400_000)
    const yyyy = tomorrow.getUTCFullYear()
    const mm = String(tomorrow.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(tomorrow.getUTCDate()).padStart(2, '0')
    const startIso = `${yyyy}-${mm}-${dd}T10:00:00+08:00`
    const endIso = `${yyyy}-${mm}-${dd}T11:00:00+08:00`

    // 查询空闲房间（使用 ISO 字符串）
    const availBefore = await handleAvailableRooms(
      makeReq(
        `/api/bookings/available?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}&minCapacity=6&tag=${encodeURIComponent('视频会议')}`,
        { token: 'dta_member' },
      ),
    )
    expect(availBefore.status).toBe(200)
    const availBeforeJson = (await availBefore.json()) as {
      items: Array<{ id: number }>
    }
    expect(availBeforeJson.items.map((r) => r.id)).toEqual([roomId])

    // 创建私密预约
    const bookRes = await handleCreateBooking(
      makeReq('/api/bookings', {
        method: 'POST',
        token: 'dta_member',
        body: {
          roomId,
          title: '客户方案沟通',
          start: startIso,
          end: endIso,
          isPrivate: true,
        },
      }),
    )
    expect(bookRes.status).toBe(201)
    const bookJson = (await bookRes.json()) as { item: { id: number } }

    // 预约后同一时段空闲房间为空
    const availAfter = await handleAvailableRooms(
      makeReq(
        `/api/bookings/available?start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}`,
        { token: 'dta_member' },
      ),
    )
    const availAfterJson = (await availAfter.json()) as {
      items: Array<{ id: number }>
    }
    expect(availAfterJson.items).toHaveLength(0)

    // 列表查询 + 详情查询
    const listRes = await handleListBookings(
      makeReq(`/api/bookings?date=${yyyy}-${mm}-${dd}&mine=1`, {
        token: 'dta_member',
      }),
    )
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; title: string }>
    }
    expect(listJson.items).toHaveLength(1)
    expect(listJson.items[0].title).toBe('客户方案沟通')

    const detailRes = await handleGetBooking(
      makeReq(`/api/bookings/${bookJson.item.id}`, { token: 'dta_member' }),
      String(bookJson.item.id),
    )
    expect(detailRes.status).toBe(200)

    // 管理员删除有未来预约的房间应返回 409
    const delRes = await handleDeleteRoom(
      makeReq(`/api/rooms/${roomId}`, {
        method: 'DELETE',
        token: 'dta_admin',
      }),
      String(roomId),
    )
    expect(delRes.status).toBe(409)

    // 门口屏免登录访问与快速预订
    const dispRes = await handleGetDisplay(
      makeReq(`/api/display/${displayToken}`),
      displayToken,
    )
    expect(dispRes.status).toBe(200)

    const quickRes = await handleDisplayQuickBook(
      makeReq(`/api/display/${displayToken}/quick-book`, {
        method: 'POST',
        body: { durationMinutes: 15 },
      }),
      displayToken,
    )
    expect(quickRes.status).toBe(201)
  })
})
