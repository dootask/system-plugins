import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  artifactRecordingDir,
  isFfmpegAvailable,
  setFfmpegAvailableForTesting,
} from '#/lib/audio'
import { closeDb, setDbForTesting } from '#/lib/db'
import {
  clearServerCachesForTesting,
  setCapabilitiesForTesting,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
  setTranscriberForTesting,
} from '#/lib/dootask-server'
import {
  handleFinishRecording,
  handleStartRecording,
  handleStreamRecordingAudio,
  handleUploadRecording,
  handleUploadRecordingChunk,
} from '#/lib/handlers/artifacts'
import { createBookings } from '#/lib/repo/bookings'
import { createRoom } from '#/lib/repo/rooms'
import { resetTranscriberForTesting } from '#/lib/transcriber'
import type { ArtifactDTO, AuthUser } from '#/lib/types'

const execFileAsync = promisify(execFile)

const ADMIN: AuthUser = { userid: 1, nickname: '管理员', isAdmin: true }
const ALICE: AuthUser = { userid: 10, nickname: 'Alice', isAdmin: false }
const BOB: AuthUser = { userid: 20, nickname: 'Bob', isAdmin: false }
const CAROL: AuthUser = { userid: 30, nickname: 'Carol', isAdmin: false }

const ORIG_NODE_ENV = process.env.NODE_ENV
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

async function generateSilentWebmBuffer(
  dir: string,
  name: string,
  durationSec = 1,
): Promise<Buffer> {
  const outPath = join(dir, name)
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=16000:cl=mono`,
    '-t',
    String(durationSec),
    '-c:a',
    'libopus',
    '-b:a',
    '24k',
    outPath,
  ])
  return readFileSync(outPath)
}

describe('Recording chunks (start/chunks/finish) & audio upload + Range playback', () => {
  let tempDataDir: string
  let publicBookingId: number
  let privateBookingId: number

  beforeEach(() => {
    process.env.NODE_ENV = 'test'
    tempDataDir = mkdtempSync(join(tmpdir(), 'mr-audio-test-'))
    process.env.MEETING_ROOM_DATA_DIR = tempDataDir

    setDbForTesting(new Database(':memory:'))
    clearServerCachesForTesting()
    resetTranscriberForTesting()
    setFfmpegAvailableForTesting(null)
    setNotifySenderForTesting(async () => true)
    setCapabilitiesForTesting(async () => ({
      aiInstalled: true,
      voiceConfigured: true,
      maxAudioBytes: 20 * 1024 * 1024,
    }))
    setTranscriberForTesting(async () => ({ text: '测试转写文本' }))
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
      return null
    })

    const nowMs = Date.parse('2026-06-15T09:00:00+08:00')
    const room = createRoom({ name: '竹林 · 301', floor: '3F' }, ADMIN.userid, nowMs)
    publicBookingId = createBookings(
      {
        roomId: room.id,
        title: '周会讨论',
        startMs: Date.parse('2026-06-15T10:00:00+08:00'),
        endMs: Date.parse('2026-06-15T11:00:00+08:00'),
        attendeeIds: [BOB.userid],
        attendeeNames: { [String(BOB.userid)]: BOB.nickname },
      },
      ALICE,
      { nowMs },
    ).item.id

    privateBookingId = createBookings(
      {
        roomId: room.id,
        title: '保密评审',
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
    process.env.NODE_ENV = ORIG_NODE_ENV
    if (ORIG_DATA_DIR === undefined) {
      delete process.env.MEETING_ROOM_DATA_DIR
    } else {
      process.env.MEETING_ROOM_DATA_DIR = ORIG_DATA_DIR
    }
    setFfmpegAvailableForTesting(null)
    setTokenVerifierForTesting(null)
    setNotifySenderForTesting(null)
    setCapabilitiesForTesting(null)
    setTranscriberForTesting(null)
    clearServerCachesForTesting()
    resetTranscriberForTesting()
    closeDb()
    rmSync(tempDataDir, { recursive: true, force: true })
  })

  it('supports start -> chunks -> finish with ffmpeg merge and enforces participant permissions', async () => {
    // 非参会人 Carol 无法开始录音
    const forbiddenStart = await handleStartRecording(
      makeJsonReq(`/api/bookings/${publicBookingId}/recordings/start`, {
        method: 'POST',
        token: 'dta_carol',
        body: { title: '非法录音' },
      }),
      String(publicBookingId),
    )
    expect(forbiddenStart.status).toBe(403)

    // 参会人 Bob 开始录音
    const startRes = await handleStartRecording(
      makeJsonReq(`/api/bookings/${publicBookingId}/recordings/start`, {
        method: 'POST',
        token: 'dta_bob',
        body: { title: '上半场录音', mimeType: 'audio/webm' },
      }),
      String(publicBookingId),
    )
    expect(startRes.status).toBe(201)
    const { artifact: started } = (await startRes.json()) as {
      artifact: ArtifactDTO
    }
    expect(started.status).toBe('recording')
    expect(started.kind).toBe('recording')
    expect(started.audioUrl).toBe(
      `/apps/meeting-room/api/bookings/${publicBookingId}/recordings/${started.id}/audio`,
    )

    // 未上传任何分片直接 finish 返回 400
    const emptyFinish = await handleFinishRecording(
      makeJsonReq(
        `/api/bookings/${publicBookingId}/recordings/${started.id}/finish`,
        {
          method: 'POST',
          token: 'dta_bob',
          body: { autoTranscribe: false },
        },
      ),
      String(publicBookingId),
      String(started.id),
    )
    expect(emptyFinish.status).toBe(400)

    const hasFfmpeg = await isFfmpegAvailable()
    const chunk1Buf = hasFfmpeg
      ? await generateSilentWebmBuffer(tempDataDir, 'gen1.webm', 1)
      : Buffer.from('FAKE_WEBM_CHUNK_1')
    const chunk2Buf = hasFfmpeg
      ? await generateSilentWebmBuffer(tempDataDir, 'gen2.webm', 1)
      : Buffer.from('FAKE_WEBM_CHUNK_2')

    // 上传分片 1（字段 chunk）
    const form1 = new FormData()
    form1.append(
      'chunk',
      new Blob([new Uint8Array(chunk1Buf)], { type: 'audio/webm' }),
      'c1.webm',
    )
    form1.append('seq', '1')
    form1.append('durationSec', '30')
    const chunk1Res = await handleUploadRecordingChunk(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${publicBookingId}/recordings/${started.id}/chunks`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_bob' },
          body: form1,
        },
      ),
      String(publicBookingId),
      String(started.id),
    )
    expect(chunk1Res.status).toBe(200)
    const c1Json = (await chunk1Res.json()) as {
      seq: number
      chunksCount: number
      artifact: ArtifactDTO
    }
    expect(c1Json.seq).toBe(1)
    expect(c1Json.chunksCount).toBe(1)
    expect(c1Json.artifact.durationSec).toBe(30)

    // 上传分片 2（字段 file）
    const form2 = new FormData()
    form2.append(
      'file',
      new Blob([new Uint8Array(chunk2Buf)], { type: 'audio/webm' }),
      'c2.webm',
    )
    form2.append('seq', '2')
    form2.append('durationSec', '65')
    const chunk2Res = await handleUploadRecordingChunk(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${publicBookingId}/recordings/${started.id}/chunks`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_bob' },
          body: form2,
        },
      ),
      String(publicBookingId),
      String(started.id),
    )
    expect(chunk2Res.status).toBe(200)
    const c2Json = (await chunk2Res.json()) as {
      seq: number
      chunksCount: number
    }
    expect(c2Json.chunksCount).toBe(2)

    const recDir = artifactRecordingDir(publicBookingId, started.id)
    expect(existsSync(join(recDir, 'chunk_0001.webm'))).toBe(true)
    expect(existsSync(join(recDir, 'chunk_0002.webm'))).toBe(true)

    // finish 合并落盘（autoTranscribe=false 便于精确断言 uploaded 状态）
    const finishRes = await handleFinishRecording(
      makeJsonReq(
        `/api/bookings/${publicBookingId}/recordings/${started.id}/finish`,
        {
          method: 'POST',
          token: 'dta_bob',
          body: { durationSec: 70, autoTranscribe: false },
        },
      ),
      String(publicBookingId),
      String(started.id),
    )
    expect(finishRes.status).toBe(200)
    const { artifact: finished } = (await finishRes.json()) as {
      artifact: ArtifactDTO
    }
    expect(finished.status).toBe('uploaded')
    expect(finished.durationSec).toBe(70)
    expect(finished.meta.chunks).toEqual(['chunk_0001.webm', 'chunk_0002.webm'])
    if (hasFfmpeg) {
      expect(finished.meta.merged).toBe(true)
      expect(finished.meta.filename).toBe('merged.webm')
      expect(existsSync(join(recDir, 'merged.webm'))).toBe(true)
    }

    // finish 后再追加分片应拒绝
    const lateForm = new FormData()
    lateForm.append('chunk', new Blob(['late'], { type: 'audio/webm' }), 'c3.webm')
    lateForm.append('seq', '3')
    const lateRes = await handleUploadRecordingChunk(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${publicBookingId}/recordings/${started.id}/chunks`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_bob' },
          body: lateForm,
        },
      ),
      String(publicBookingId),
      String(started.id),
    )
    expect(lateRes.status).toBe(400)
  })

  it('gracefully preserves chunks when ffmpeg is unavailable during finish', async () => {
    setFfmpegAvailableForTesting(false)

    const startRes = await handleStartRecording(
      makeJsonReq(`/api/bookings/${publicBookingId}/recordings/start`, {
        method: 'POST',
        token: 'dta_alice',
        body: { title: '无 ffmpeg 录音' },
      }),
      String(publicBookingId),
    )
    const { artifact } = (await startRes.json()) as { artifact: ArtifactDTO }

    for (const seq of [1, 2]) {
      const form = new FormData()
      form.append(
        'chunk',
        new Blob([`chunk-data-${seq}`], { type: 'audio/webm' }),
        `c${seq}.webm`,
      )
      form.append('seq', String(seq))
      await handleUploadRecordingChunk(
        new Request(
          `http://localhost:3000/apps/meeting-room/api/bookings/${publicBookingId}/recordings/${artifact.id}/chunks`,
          {
            method: 'POST',
            headers: { authorization: 'Bearer dta_alice' },
            body: form,
          },
        ),
        String(publicBookingId),
        String(artifact.id),
      )
    }

    const finishRes = await handleFinishRecording(
      makeJsonReq(
        `/api/bookings/${publicBookingId}/recordings/${artifact.id}/finish`,
        {
          method: 'POST',
          token: 'dta_alice',
          body: { autoTranscribe: false },
        },
      ),
      String(publicBookingId),
      String(artifact.id),
    )
    expect(finishRes.status).toBe(200)
    const { artifact: finished } = (await finishRes.json()) as {
      artifact: ArtifactDTO
    }
    expect(finished.status).toBe('uploaded')
    expect(finished.meta.merged).toBe(false)
    expect(finished.meta.chunks).toEqual(['chunk_0001.webm', 'chunk_0002.webm'])
    expect(finished.fileSize).toBe(
      Buffer.byteLength('chunk-data-1') + Buffer.byteLength('chunk-data-2'),
    )
  })

  it('validates upload format and supports audio playback with Bearer, ?token=, and HTTP Range 206', async () => {
    // 拒绝非法扩展名
    const badForm = new FormData()
    badForm.append('file', new Blob(['not-audio'], { type: 'text/plain' }), 'notes.txt')
    const badRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${privateBookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_alice' },
          body: badForm,
        },
      ),
      String(privateBookingId),
    )
    expect(badRes.status).toBe(400)

    // 上传合法 mp3 文件（64 字节便于精确验证 Range）
    const audioPayload = Buffer.from(
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!@',
    )
    const uploadForm = new FormData()
    uploadForm.append(
      'file',
      new Blob([new Uint8Array(audioPayload)], { type: 'audio/mpeg' }),
      'meeting-rec.mp3',
    )
    uploadForm.append('title', '完整会议录音')
    uploadForm.append('durationSec', '120')
    uploadForm.append('autoTranscribe', 'false')

    const uploadRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${privateBookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_alice' },
          body: uploadForm,
        },
      ),
      String(privateBookingId),
    )
    expect(uploadRes.status).toBe(201)
    const { artifact } = (await uploadRes.json()) as { artifact: ArtifactDTO }
    expect(artifact.status).toBe('uploaded')
    expect(artifact.mimeType).toBe('audio/mpeg')
    expect(artifact.fileSize).toBe(audioPayload.byteLength)
    expect(artifact.durationSec).toBe(120)

    const audioPath = `/api/bookings/${privateBookingId}/recordings/${artifact.id}/audio`

    // 私密会议非参会人 Carol 播放被拒绝（403）
    const carolAudio = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}?token=dta_carol`),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(carolAudio.status).toBe(403)

    // production 下无 token 返回 401
    process.env.NODE_ENV = 'production'
    const noTokenRes = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}`),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(noTokenRes.status).toBe(401)

    // 支持 ?token= 全量播放（200）
    const fullRes = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}?token=dta_bob`),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('accept-ranges')).toBe('bytes')
    expect(fullRes.headers.get('content-type')).toBe('audio/mpeg')
    expect(fullRes.headers.get('content-length')).toBe(
      String(audioPayload.byteLength),
    )
    const fullBytes = Buffer.from(await fullRes.arrayBuffer())
    expect(fullBytes.equals(audioPayload)).toBe(true)

    // 支持 Authorization: Bearer + Range: bytes=10-19（206 Partial Content）
    const rangeRes = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}`, {
        headers: {
          authorization: 'Bearer dta_alice',
          range: 'bytes=10-19',
        },
      }),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('content-range')).toBe(
      `bytes 10-19/${audioPayload.byteLength}`,
    )
    expect(rangeRes.headers.get('content-length')).toBe('10')
    const sliceText = Buffer.from(await rangeRes.arrayBuffer()).toString('utf8')
    expect(sliceText).toBe('ABCDEFGHIJ')

    // 后缀 Range: bytes=-4
    const suffixRes = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}?token=dta_alice`, {
        headers: { range: 'bytes=-4' },
      }),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(suffixRes.status).toBe(206)
    expect(Buffer.from(await suffixRes.arrayBuffer()).toString('utf8')).toBe(
      'yz!@',
    )

    // 越界 Range 返回 416
    const badRangeRes = await handleStreamRecordingAudio(
      new Request(`http://localhost:3000/apps/meeting-room${audioPath}?token=dta_alice`, {
        headers: { range: 'bytes=999-1000' },
      }),
      String(privateBookingId),
      String(artifact.id),
    )
    expect(badRangeRes.status).toBe(416)
  })
})
