import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { artifactRecordingDir } from '#/lib/audio'
import { closeDb, setDbForTesting } from '#/lib/db'
import {
  clearServerCachesForTesting,
  setCapabilitiesForTesting,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
  setTranscriberForTesting,
} from '#/lib/dootask-server'
import {
  handleDeleteBookingArtifact,
  handleGetBookingArtifacts,
  handleGetBookingContext,
  handlePatchSummaryActionItem,
  handlePutBookingNotes,
  handleSaveBookingSummary,
  handleShareBookingSummary,
  handleTranscribeBooking,
  handleUploadRecording,
} from '#/lib/handlers/artifacts'
import { listArtifactsByBooking } from '#/lib/repo/artifacts'
import { createBookings } from '#/lib/repo/bookings'
import { createRoom } from '#/lib/repo/rooms'
import { resetTranscriberForTesting } from '#/lib/transcriber'
import type {
  ArtifactDTO,
  AuthUser,
  BookingArtifactsResponse,
  BookingContextResponse,
  ShareSummaryResponse,
} from '#/lib/types'

const ADMIN: AuthUser = { userid: 1, nickname: '管理员', isAdmin: true }
const ALICE: AuthUser = { userid: 10, nickname: 'Alice', isAdmin: false }
const BOB: AuthUser = { userid: 20, nickname: 'Bob', isAdmin: false }
const CAROL: AuthUser = { userid: 30, nickname: 'Carol', isAdmin: false }
const DAVE: AuthUser = { userid: 40, nickname: 'Dave', isAdmin: false }

const ORIG_DATA_DIR = process.env.MEETING_ROOM_DATA_DIR

function makeJsonReq(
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

describe('Artifacts, notes, context, summary, action-items, share & cascade delete', () => {
  let tempDataDir: string
  let publicBookingId: number
  let privateBookingId: number
  const sentMessages: Array<{ userid: number; text: string }> = []

  beforeEach(() => {
    sentMessages.length = 0
    tempDataDir = mkdtempSync(join(tmpdir(), 'mr-summary-test-'))
    process.env.MEETING_ROOM_DATA_DIR = tempDataDir

    setDbForTesting(new Database(':memory:'))
    clearServerCachesForTesting()
    resetTranscriberForTesting()
    setNotifySenderForTesting(async (userid, text) => {
      sentMessages.push({ userid, text })
      return true
    })
    setCapabilitiesForTesting(async () => ({
      aiInstalled: true,
      voiceConfigured: true,
      maxAudioBytes: 20 * 1024 * 1024,
    }))
    setTranscriberForTesting(async () => ({
      text: '会议确认下周三发布 v0.2.0 版本。',
    }))
    setTokenVerifierForTesting(async (token) => {
      if (token === 'dta_admin') {
        return { userid: ADMIN.userid, nickname: ADMIN.nickname, identity: ['admin'] }
      }
      if (token === 'dta_alice') {
        return { userid: ALICE.userid, nickname: ALICE.nickname, identity: [] }
      }
      if (token === 'dta_bob') {
        return { userid: BOB.userid, nickname: BOB.nickname, identity: [] }
      }
      if (token === 'dta_carol') {
        return { userid: CAROL.userid, nickname: CAROL.nickname, identity: [] }
      }
      if (token === 'dta_dave') {
        return { userid: DAVE.userid, nickname: DAVE.nickname, identity: [] }
      }
      return null
    })

    const nowMs = Date.parse('2026-06-15T09:00:00+08:00')
    const room = createRoom({ name: '星辰 · 801', floor: '8F', capacity: 20 }, ADMIN.userid, nowMs)

    publicBookingId = createBookings(
      {
        roomId: room.id,
        title: 'v0.2.0 发版同步会',
        startMs: Date.parse('2026-06-15T10:00:00+08:00'),
        endMs: Date.parse('2026-06-15T11:00:00+08:00'),
        attendeeIds: [BOB.userid, DAVE.userid],
        attendeeNames: {
          [String(BOB.userid)]: BOB.nickname,
          [String(DAVE.userid)]: DAVE.nickname,
        },
      },
      ALICE,
      { nowMs },
    ).item.id

    privateBookingId = createBookings(
      {
        roomId: room.id,
        title: '机密预算评估',
        startMs: Date.parse('2026-06-15T14:00:00+08:00'),
        endMs: Date.parse('2026-06-15T15:00:00+08:00'),
        attendeeIds: [BOB.userid],
        attendeeNames: { [String(BOB.userid)]: BOB.nickname },
        isPrivate: true,
      },
      ALICE,
      { nowMs },
    ).item.id
  })

  afterEach(() => {
    if (ORIG_DATA_DIR === undefined) {
      delete process.env.MEETING_ROOM_DATA_DIR
    } else {
      process.env.MEETING_ROOM_DATA_DIR = ORIG_DATA_DIR
    }
    setTokenVerifierForTesting(null)
    setNotifySenderForTesting(null)
    setCapabilitiesForTesting(null)
    setTranscriberForTesting(null)
    clearServerCachesForTesting()
    resetTranscriberForTesting()
    closeDb()
    rmSync(tempDataDir, { recursive: true, force: true })
  })

  it('saves and updates notes, enforces participant-only write, and isolates private context (403)', async () => {
    // 非参会人 Carol 写笔记被拒（403）
    const forbiddenNotes = await handlePutBookingNotes(
      makeJsonReq(`/api/bookings/${publicBookingId}/notes`, {
        method: 'PUT',
        token: 'dta_carol',
        body: { content: '外部修改' },
      }),
      String(publicBookingId),
    )
    expect(forbiddenNotes.status).toBe(403)

    // 参会人 Bob 保存笔记，随后更新覆盖（仅保留一份）
    const note1Res = await handlePutBookingNotes(
      makeJsonReq(`/api/bookings/${privateBookingId}/notes`, {
        method: 'PUT',
        token: 'dta_bob',
        body: { content: '初版要点：控制人力成本' },
      }),
      String(privateBookingId),
    )
    expect(note1Res.status).toBe(200)
    const { notes: n1 } = (await note1Res.json()) as { notes: ArtifactDTO }
    expect(n1.kind).toBe('notes')
    expect(n1.content).toBe('初版要点：控制人力成本')

    const note2Res = await handlePutBookingNotes(
      makeJsonReq(`/api/bookings/${privateBookingId}/notes`, {
        method: 'PUT',
        token: 'dta_alice',
        body: { content: '定稿要点：预算锁定 200 万' },
      }),
      String(privateBookingId),
    )
    expect(note2Res.status).toBe(200)
    const { notes: n2 } = (await note2Res.json()) as { notes: ArtifactDTO }
    expect(n2.id).toBe(n1.id)
    expect(n2.content).toBe('定稿要点：预算锁定 200 万')

    // 私密会议上下文（get-meeting-transcript）权限隔离：非参会人 Carol 403
    const carolCtx = await handleGetBookingContext(
      makeJsonReq(`/api/bookings/${privateBookingId}/context`, {
        token: 'dta_carol',
      }),
      String(privateBookingId),
    )
    expect(carolCtx.status).toBe(403)

    const carolArtifacts = await handleGetBookingArtifacts(
      makeJsonReq(`/api/bookings/${privateBookingId}/artifacts`, {
        token: 'dta_carol',
      }),
      String(privateBookingId),
    )
    expect(carolArtifacts.status).toBe(403)

    // 参会人 Bob 与管理员均可正常拉取完整上下文
    for (const tok of ['dta_alice', 'dta_bob', 'dta_admin']) {
      const ctxRes = await handleGetBookingContext(
        makeJsonReq(`/api/bookings/${privateBookingId}/context`, {
          token: tok,
        }),
        String(privateBookingId),
      )
      expect(ctxRes.status).toBe(200)
      const ctx = (await ctxRes.json()) as BookingContextResponse
      expect(ctx.booking.title).toBe('机密预算评估')
      expect(ctx.room?.name).toBe('星辰 · 801')
      expect(ctx.notes?.content).toBe('定稿要点：预算锁定 200 万')
      expect(ctx.transcriptionStatus).toBe('none')
    }

    // 公开会议允许非参会人查看 artifacts 与 context
    const publicArtRes = await handleGetBookingArtifacts(
      makeJsonReq(`/api/bookings/${publicBookingId}/artifacts`, {
        token: 'dta_carol',
      }),
      String(publicBookingId),
    )
    expect(publicArtRes.status).toBe(200)
    const publicArt = (await publicArtRes.json()) as BookingArtifactsResponse
    expect(publicArt.capabilities.voiceConfigured).toBe(true)
    expect(publicArt.transcriptionStatus).toBe('none')
  })

  it('saves summary with stable action-item IDs, patches action-item task state, and shares via bot', async () => {
    // 首次保存纪要（两个行动项未传 id）
    const saveRes1 = await handleSaveBookingSummary(
      makeJsonReq(`/api/bookings/${publicBookingId}/summary`, {
        method: 'POST',
        token: 'dta_alice',
        body: {
          summaryMarkdown: '## 核心纪要\n确定下周三发布会议室 v0.2.0。',
          decisions: ['开启语音转写异步队列', '门口屏保持免登录'],
          openQuestions: ['是否需要导出 PDF 纪要？'],
          actionItems: [
            { title: '完成后端 API 单测', ownerName: 'Bob', ownerId: BOB.userid, dueDate: '2026-06-18' },
            { title: '验收前端录音波形组件', ownerName: 'Dave', dueDate: '2026-06-19' },
          ],
        },
      }),
      String(publicBookingId),
    )
    expect(saveRes1.status).toBe(200)
    const { summary: s1 } = (await saveRes1.json()) as { summary: ArtifactDTO }
    expect(s1.kind).toBe('summary')
    expect(s1.decisions).toEqual(['开启语音转写异步队列', '门口屏保持免登录'])
    expect(s1.openQuestions).toEqual(['是否需要导出 PDF 纪要？'])
    expect(s1.actionItems).toHaveLength(2)
    expect(s1.actionItems[0].id).toMatch(/^act_[a-f0-9]{8}$/)
    expect(s1.actionItems[0].taskCreated).toBe(false)

    const firstItemId = s1.actionItems[0].id

    // PATCH 标记行动项已建任务
    const patchRes = await handlePatchSummaryActionItem(
      makeJsonReq(
        `/api/bookings/${publicBookingId}/summary/action-items/${firstItemId}`,
        {
          method: 'PATCH',
          token: 'dta_bob',
          body: { taskCreated: true, taskId: 9527 },
        },
      ),
      String(publicBookingId),
      firstItemId,
    )
    expect(patchRes.status).toBe(200)
    const { summary: patched } = (await patchRes.json()) as {
      summary: ArtifactDTO
    }
    expect(patched.actionItems[0].taskCreated).toBe(true)
    expect(patched.actionItems[0].taskId).toBe(9527)

    // 不存在的行动项返回 404
    const missingItemRes = await handlePatchSummaryActionItem(
      makeJsonReq(
        `/api/bookings/${publicBookingId}/summary/action-items/act_missing`,
        {
          method: 'PATCH',
          token: 'dta_bob',
          body: { taskCreated: true },
        },
      ),
      String(publicBookingId),
      'act_missing',
    )
    expect(missingItemRes.status).toBe(404)

    // 再次保存同会议纪要：覆盖更新且仅保留一份，且相同行动项稳定 ID 保留 taskCreated 状态
    const saveRes2 = await handleSaveBookingSummary(
      makeJsonReq(`/api/bookings/${publicBookingId}/summary`, {
        method: 'POST',
        token: 'dta_alice',
        body: {
          summaryMarkdown: '## 核心纪要（更新）\n确认周三下午 3 点上线。',
          decisions: ['开启语音转写异步队列'],
          actionItems: [
            { title: '完成后端 API 单测', ownerName: 'Bob', ownerId: BOB.userid, dueDate: '2026-06-18' },
          ],
        },
      }),
      String(publicBookingId),
    )
    expect(saveRes2.status).toBe(200)
    const { summary: s2 } = (await saveRes2.json()) as { summary: ArtifactDTO }
    expect(s2.id).toBe(s1.id)
    expect(s2.actionItems[0].id).toBe(firstItemId)
    expect(s2.actionItems[0].taskCreated).toBe(true)
    expect(s2.actionItems[0].taskId).toBe(9527)

    const summaryRows = listArtifactsByBooking(publicBookingId).filter(
      (a) => a.kind === 'summary',
    )
    expect(summaryRows).toHaveLength(1)

    // 分享纪要卡片（默认 includeAttendees=true + extraUserIds）
    const shareRes = await handleShareBookingSummary(
      makeJsonReq(`/api/bookings/${publicBookingId}/summary/share`, {
        method: 'POST',
        token: 'dta_alice',
        body: { extraUserIds: [CAROL.userid, BOB.userid] },
      }),
      String(publicBookingId),
    )
    expect(shareRes.status).toBe(200)
    const shareJson = (await shareRes.json()) as ShareSummaryResponse
    expect(shareJson.sentCount).toBe(4)
    expect(shareJson.recipients.sort((a, b) => a - b)).toEqual([
      ALICE.userid,
      BOB.userid,
      CAROL.userid,
      DAVE.userid,
    ])
    expect(sentMessages).toHaveLength(4)
    expect(sentMessages[0].text).toContain('会议纪要：v0.2.0 发版同步会')
    expect(sentMessages[0].text).toContain('完成后端 API 单测')
    expect(sentMessages[0].text).toContain('open-micro-app')
    expect(sentMessages[0].text).toContain(`"id":${publicBookingId}`)
  })

  it('deletes recording with permission checks and cascades linked transcript + disk directory', async () => {
    // Bob 上传录音并转写成功
    const form = new FormData()
    form.append('file', new Blob(['audio-content'], { type: 'audio/mpeg' }), 'rec.mp3')
    form.append('autoTranscribe', 'false')

    const upRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${publicBookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_bob' },
          body: form,
        },
      ),
      String(publicBookingId),
    )
    const { artifact: rec } = (await upRes.json()) as { artifact: ArtifactDTO }

    await handleTranscribeBooking(
      makeJsonReq(`/api/bookings/${publicBookingId}/transcribe`, {
        method: 'POST',
        token: 'dta_bob',
        body: { artifactId: rec.id, waitSeconds: 5 },
      }),
      String(publicBookingId),
    )

    const recDir = artifactRecordingDir(publicBookingId, rec.id)
    expect(existsSync(recDir)).toBe(true)
    const beforeDelete = listArtifactsByBooking(publicBookingId)
    expect(beforeDelete.some((a) => a.kind === 'recording')).toBe(true)
    expect(beforeDelete.some((a) => a.kind === 'transcript')).toBe(true)

    // 另一参会人 Dave（非创建者、非发起人、非管理员）删除返回 403
    const daveDel = await handleDeleteBookingArtifact(
      makeJsonReq(`/api/bookings/${publicBookingId}/artifacts/${rec.id}`, {
        method: 'DELETE',
        token: 'dta_dave',
      }),
      String(publicBookingId),
      String(rec.id),
    )
    expect(daveDel.status).toBe(403)

    // 会议发起人 Alice 删除成功，联动清理 transcript 与磁盘目录
    const aliceDel = await handleDeleteBookingArtifact(
      makeJsonReq(`/api/bookings/${publicBookingId}/artifacts/${rec.id}`, {
        method: 'DELETE',
        token: 'dta_alice',
      }),
      String(publicBookingId),
      String(rec.id),
    )
    expect(aliceDel.status).toBe(200)
    expect(await aliceDel.json()).toEqual({ deleted: true })

    expect(listArtifactsByBooking(publicBookingId)).toEqual([])
    expect(existsSync(recDir)).toBe(false)
  })
})
