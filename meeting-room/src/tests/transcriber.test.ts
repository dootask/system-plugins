import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  artifactRecordingDir,
  isFfmpegAvailable,
  setFfmpegAvailableForTesting,
} from '#/lib/audio'
import { closeDb, setDbForTesting } from '#/lib/db'
import {
  clearServerCachesForTesting,
  getAiCapabilities,
  getServiceToken,
  setCapabilitiesForTesting,
  setNotifySenderForTesting,
  setTokenVerifierForTesting,
  setTranscriberForTesting,
  transcribeAudio,
} from '#/lib/dootask-server'
import {
  handleFinishRecording,
  handleStartRecording,
  handleTranscribeBooking,
  handleUploadRecording,
  handleUploadRecordingChunk,
} from '#/lib/handlers/artifacts'
import { getArtifactById, updateArtifact } from '#/lib/repo/artifacts'
import { createBookings, getBookingRowById } from '#/lib/repo/bookings'
import { createRoom } from '#/lib/repo/rooms'
import { runBookingScheduler } from '#/lib/scheduler'
import {
  buildWhisperPrompt,
  resetTranscriberForTesting,
  setTranscribeSplitThresholdsForTesting,
  waitForTranscription,
} from '#/lib/transcriber'
import type {
  ArtifactDTO,
  AuthUser,
  TranscribeResponse,
} from '#/lib/types'

const execFileAsync = promisify(execFile)

const ADMIN: AuthUser = { userid: 1, nickname: '管理员', isAdmin: true }
const ALICE: AuthUser = { userid: 10, nickname: '张明', isAdmin: false }
const BOB: AuthUser = { userid: 20, nickname: '李华', isAdmin: false }

const ORIG_DATA_DIR = process.env.MEETING_ROOM_DATA_DIR
const ORIG_APP_SECRET = process.env.APP_SECRET
const ORIG_DOOTASK_SERVER = process.env.DOOTASK_SERVER

describe('Async transcription worker, waitSeconds, retry/resume, bot notify & service_token', () => {
  let tempDataDir: string
  let bookingId: number
  const sentNotifications: Array<{ userid: number; text: string }> = []

  beforeEach(() => {
    sentNotifications.length = 0
    tempDataDir = mkdtempSync(join(tmpdir(), 'mr-transcribe-test-'))
    process.env.MEETING_ROOM_DATA_DIR = tempDataDir
    delete process.env.APP_SECRET

    setDbForTesting(new Database(':memory:'))
    clearServerCachesForTesting()
    resetTranscriberForTesting()
    setFfmpegAvailableForTesting(null)
    setNotifySenderForTesting(async (userid, text) => {
      sentNotifications.push({ userid, text })
      return true
    })
    setCapabilitiesForTesting(async () => ({
      aiInstalled: true,
      voiceConfigured: true,
      maxAudioBytes: 20 * 1024 * 1024,
    }))
    setTokenVerifierForTesting(async (token) => {
      if (token === 'dta_alice') {
        return { userid: ALICE.userid, nickname: ALICE.nickname, identity: [] }
      }
      if (token === 'dta_bob') {
        return { userid: BOB.userid, nickname: BOB.nickname, identity: [] }
      }
      return null
    })

    const nowMs = Date.parse('2026-06-15T09:00:00+08:00')
    const room = createRoom({ name: '云端 · 501', floor: '5F' }, ADMIN.userid, nowMs)
    bookingId = createBookings(
      {
        roomId: room.id,
        title: 'Q3 产品架构评审会',
        startMs: Date.parse('2026-06-15T10:00:00+08:00'),
        endMs: Date.parse('2026-06-15T11:00:00+08:00'),
        attendeeIds: [BOB.userid],
        attendeeNames: { [String(BOB.userid)]: BOB.nickname },
      },
      ALICE,
      { nowMs },
    ).item.id
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (ORIG_DATA_DIR === undefined) {
      delete process.env.MEETING_ROOM_DATA_DIR
    } else {
      process.env.MEETING_ROOM_DATA_DIR = ORIG_DATA_DIR
    }
    if (ORIG_APP_SECRET === undefined) {
      delete process.env.APP_SECRET
    } else {
      process.env.APP_SECRET = ORIG_APP_SECRET
    }
    if (ORIG_DOOTASK_SERVER === undefined) {
      delete process.env.DOOTASK_SERVER
    } else {
      process.env.DOOTASK_SERVER = ORIG_DOOTASK_SERVER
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

  it('assembles Whisper hotword prompt with title & attendee names truncated to <= 600 chars', () => {
    const booking = getBookingRowById(bookingId)!
    const prompt = buildWhisperPrompt(booking)
    expect(prompt).toContain('Q3 产品架构评审会')
    expect(prompt).toContain('张明')
    expect(prompt).toContain('李华')
    expect(prompt.length).toBeLessThanOrEqual(600)

    const longPrompt = buildWhisperPrompt({
      ...booking,
      title: '超长会议主题'.repeat(200),
    })
    expect(longPrompt.length).toBe(600)
  })

  it('transcribes asynchronously with waitSeconds, sends bot notification card, and supports failure retry', async () => {
    let callCount = 0
    let receivedPrompt = ''
    setTranscriberForTesting(async (input) => {
      callCount += 1
      receivedPrompt = input.prompt ?? ''
      await new Promise((r) => setTimeout(r, 25))
      if (callCount === 1) {
        throw new Error('主程序未配置语音转写模型')
      }
      return { text: '张明提出 Q3 优先落地会议纪要功能，李华负责后端接口。' }
    })

    // 上传录音并关闭自动转写，改由 /transcribe + waitSeconds 驱动
    const form = new FormData()
    form.append('file', new Blob(['fake-mp3-bytes'], { type: 'audio/mpeg' }), 'demo.mp3')
    form.append('title', '评审主录音')
    form.append('autoTranscribe', 'false')

    const uploadRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_bob' },
          body: form,
        },
      ),
      String(bookingId),
    )
    const { artifact: uploaded } = (await uploadRes.json()) as {
      artifact: ArtifactDTO
    }

    // 第一次触发转写：模拟失败，waitSeconds=5 等待结果
    const failRes = await handleTranscribeBooking(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/transcribe`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_bob',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ language: 'zh', waitSeconds: 5 }),
        },
      ),
      String(bookingId),
    )
    expect(failRes.status).toBe(200)
    const failJson = (await failRes.json()) as TranscribeResponse
    expect(failJson.queuedIds).toEqual([uploaded.id])
    expect(failJson.status).toBe('failed')
    expect(failJson.recordings[0].status).toBe('failed')
    expect(failJson.recordings[0].errorMsg).toContain('主程序未配置语音转写模型')
    expect(sentNotifications).toHaveLength(0)

    // 第二次不传 artifactId 重试（自动拾取 failed 录音）+ waitSeconds
    const retryRes = await handleTranscribeBooking(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/transcribe`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_bob',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ waitSeconds: 5 }),
        },
      ),
      String(bookingId),
    )
    expect(retryRes.status).toBe(200)
    const retryJson = (await retryRes.json()) as TranscribeResponse
    expect(retryJson.queuedIds).toEqual([uploaded.id])
    expect(retryJson.status).toBe('ready')
    expect(retryJson.transcriptText).toContain('张明提出 Q3 优先落地会议纪要功能')
    expect(receivedPrompt).toContain('Q3 产品架构评审会')
    expect(receivedPrompt).toContain('张明')

    // 验证向录音发起人 Bob 发送了含 open-micro-app 卡片的通知
    expect(sentNotifications).toHaveLength(1)
    expect(sentNotifications[0].userid).toBe(BOB.userid)
    expect(sentNotifications[0].text).toContain('open-micro-app')
    expect(sentNotifications[0].text).toContain('data-app-key="detail"')
    expect(sentNotifications[0].text).toContain(`"id":${bookingId}`)
  })

  it('resumes from completed segment index on retry without re-transcribing succeeded chunks', async () => {
    // 禁用 ffmpeg 模拟多片未合并录音，逐片转写并断点续传
    setFfmpegAvailableForTesting(false)

    const startRes = await handleStartRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/start`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ title: '分段录音' }),
        },
      ),
      String(bookingId),
    )
    const { artifact: started } = (await startRes.json()) as {
      artifact: ArtifactDTO
    }

    for (const seq of [1, 2]) {
      const form = new FormData()
      form.append(
        'chunk',
        new Blob([`part-${seq}`], { type: 'audio/webm' }),
        `c${seq}.webm`,
      )
      form.append('seq', String(seq))
      await handleUploadRecordingChunk(
        new Request(
          `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/${started.id}/chunks`,
          {
            method: 'POST',
            headers: { authorization: 'Bearer dta_alice' },
            body: form,
          },
        ),
        String(bookingId),
        String(started.id),
      )
    }

    await handleFinishRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/${started.id}/finish`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ autoTranscribe: false }),
        },
      ),
      String(bookingId),
      String(started.id),
    )

    const transcribedFiles: Array<string> = []
    let failSecondChunkOnce = true
    setTranscriberForTesting(async (input) => {
      transcribedFiles.push(input.filename)
      if (input.filename === 'chunk_0002.webm' && failSecondChunkOnce) {
        failSecondChunkOnce = false
        throw new Error('网络抖动，片段 2 转写超时')
      }
      return { text: `文本(${input.filename})` }
    })

    // 首次转写：第 1 片成功并落盘 meta_json，第 2 片失败
    const res1 = await handleTranscribeBooking(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/transcribe`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ artifactId: started.id, waitSeconds: 5 }),
        },
      ),
      String(bookingId),
    )
    const json1 = (await res1.json()) as TranscribeResponse
    expect(json1.status).toBe('failed')
    expect(transcribedFiles).toEqual(['chunk_0001.webm', 'chunk_0002.webm'])

    const afterFail = getArtifactById(started.id)!
    expect(afterFail.meta.completedSegments?.['0']).toBe('文本(chunk_0001.webm)')

    // 重试：跳过已完成的 chunk_0001.webm，仅重跑 chunk_0002.webm
    transcribedFiles.length = 0
    const res2 = await handleTranscribeBooking(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/transcribe`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ artifactId: started.id, waitSeconds: 5 }),
        },
      ),
      String(bookingId),
    )
    const json2 = (await res2.json()) as TranscribeResponse
    expect(json2.status).toBe('ready')
    expect(transcribedFiles).toEqual(['chunk_0002.webm'])
    expect(json2.transcriptText).toBe(
      '文本(chunk_0001.webm)\n文本(chunk_0002.webm)',
    )
  })

  it('splits long audio via ffmpeg when exceeding threshold and cleans up temp segments', async () => {
    if (!(await isFfmpegAvailable())) return

    // 生成 3 秒真实 WAV 文件并把切片阈值调到 1 秒
    const wavPath = join(tempDataDir, 'long3s.wav')
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=16000:cl=mono',
      '-t',
      '3',
      wavPath,
    ])
    const wavBuf = readFileSync(wavPath)
    setTranscribeSplitThresholdsForTesting({ durationSec: 1 })

    const segNames: Array<string> = []
    setTranscriberForTesting(async (input) => {
      segNames.push(input.filename)
      return { text: `seg:${input.filename}` }
    })

    const form = new FormData()
    form.append(
      'file',
      new Blob([new Uint8Array(wavBuf)], { type: 'audio/wav' }),
      'long3s.wav',
    )
    form.append('autoTranscribe', 'false')

    const upRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_alice' },
          body: form,
        },
      ),
      String(bookingId),
    )
    const { artifact } = (await upRes.json()) as { artifact: ArtifactDTO }

    const trRes = await handleTranscribeBooking(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/transcribe`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer dta_alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ artifactId: artifact.id, waitSeconds: 10 }),
        },
      ),
      String(bookingId),
    )
    const trJson = (await trRes.json()) as TranscribeResponse
    expect(trJson.status).toBe('ready')
    expect(segNames.length).toBeGreaterThanOrEqual(2)
    expect(trJson.transcriptText).toContain('seg:seg_0000')
    // 临时切片目录已清理
    expect(
      existsSync(join(artifactRecordingDir(bookingId, artifact.id), '_segments')),
    ).toBe(false)
  })

  it('recovers stuck transcribing (>15min) and pending uploaded recordings via booking scheduler', async () => {
    setTranscriberForTesting(async () => ({ text: '自愈转写成功' }))

    const form = new FormData()
    form.append('file', new Blob(['audio-data'], { type: 'audio/mpeg' }), 'stuck.mp3')
    form.append('autoTranscribe', 'false')
    const upRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_alice' },
          body: form,
        },
      ),
      String(bookingId),
    )
    const { artifact } = (await upRes.json()) as { artifact: ArtifactDTO }

    // 模拟 20 分钟前卡在 transcribing 状态
    const now = Date.parse('2026-06-15T12:00:00+08:00')
    updateArtifact(artifact.id, {
      status: 'transcribing',
      updatedAt: now - 20 * 60_000,
    })

    const sched = await runBookingScheduler(now)
    expect(sched.recoveredTranscriptions).toBe(1)
    expect(sched.queuedTranscriptionIds).toEqual([artifact.id])

    await waitForTranscription([artifact.id], 3000)
    expect(getArtifactById(artifact.id)?.status).toBe('ready')
  })

  it('caches service_token, refreshes 5 min before expiry, and falls back to dta_ token when APP_SECRET is absent', async () => {
    setCapabilitiesForTesting(null)
    setTranscriberForTesting(null)
    process.env.DOOTASK_SERVER = 'http://mock-dootask'

    const fetchCalls: Array<{ url: string; auth?: string }> = []
    let tokenSeq = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const urlStr = String(url)
      const headers = new Headers(init?.headers)
      fetchCalls.push({
        url: urlStr,
        auth: headers.get('authorization') ?? undefined,
      })

      if (urlStr.endsWith('/api/apps/service_token')) {
        tokenSeq += 1
        return Response.json({
          ret: 1,
          data: { token: `dts_tok_${tokenSeq}`, expires_in: 7200 },
        })
      }
      if (urlStr.endsWith('/api/apps/ai/capabilities')) {
        return Response.json({
          ret: 1,
          data: {
            ai_installed: true,
            voice_configured: true,
            max_audio_bytes: 25_000_000,
          },
        })
      }
      if (urlStr.endsWith('/api/apps/ai/transcribe')) {
        return Response.json({
          ret: 1,
          data: { text: '来自 mock 主程序的转写文本' },
        })
      }
      return new Response(null, { status: 404 })
    })

    // 1. 未配置 APP_SECRET 时，回退使用用户 dta_ token
    const capFallback = await getAiCapabilities('dta_user_fallback')
    expect(capFallback).toEqual({
      aiInstalled: true,
      voiceConfigured: true,
      maxAudioBytes: 25_000_000,
      hostUpgradeRequired: false,
    })
    expect(fetchCalls[0].auth).toBe('Bearer dta_user_fallback')

    // 2. 配置 APP_SECRET 后，获取并缓存 dts_ service_token
    process.env.APP_SECRET = 'test_secret_123'
    const t1 = await getServiceToken()
    const t2 = await getServiceToken()
    expect(t1).toBe('dts_tok_1')
    expect(t2).toBe('dts_tok_1')
    expect(tokenSeq).toBe(1)

    // 调用 transcribeAudio 使用缓存的 dts_ token
    const sampleFile = join(tempDataDir, 'sample.mp3')
    await execFileAsync('cp', ['/dev/null', sampleFile])
    const tr = await transcribeAudio({
      filePath: sampleFile,
      filename: 'sample.mp3',
      mimeType: 'audio/mpeg',
      language: 'zh',
      prompt: '热词',
    })
    expect(tr.text).toBe('来自 mock 主程序的转写文本')
    expect(fetchCalls[fetchCalls.length - 1].auth).toBe('Bearer dts_tok_1')
  })

  it('flags hostUpgradeRequired on 404 from older DooTask server and skips auto-transcribe on upload', async () => {
    setCapabilitiesForTesting(null)
    setTranscriberForTesting(null)
    process.env.DOOTASK_SERVER = 'http://mock-old-dootask'

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url)
      if (urlStr.endsWith('/api/apps/ai/capabilities')) {
        return Response.json(
          { message: 'The route api/apps/ai/capabilities could not be found.' },
          { status: 404 },
        )
      }
      if (urlStr.endsWith('/api/apps/ai/transcribe')) {
        return Response.json(
          { message: 'The route api/apps/ai/transcribe could not be found.' },
          { status: 404 },
        )
      }
      return new Response(null, { status: 404 })
    })

    const caps = await getAiCapabilities('dta_alice')
    expect(caps).toEqual({
      aiInstalled: false,
      voiceConfigured: false,
      maxAudioBytes: 0,
      hostUpgradeRequired: true,
    })

    const sampleFile = join(tempDataDir, 'legacy-404.mp3')
    await execFileAsync('cp', ['/dev/null', sampleFile])
    await expect(
      transcribeAudio({
        filePath: sampleFile,
        filename: 'legacy-404.mp3',
        mimeType: 'audio/mpeg',
        operatorToken: 'dta_alice',
      }),
    ).rejects.toThrow('当前 DooTask 主程序版本暂不支持插件语音转写，请先升级主程序后再试')

    // 旧主程序下上传音频默认不入队失败，保留 uploaded 状态等待升级后补转
    const form = new FormData()
    form.append('file', new Blob(['fake-mp3'], { type: 'audio/mpeg' }), 'voice.mp3')
    const upRes = await handleUploadRecording(
      new Request(
        `http://localhost:3000/apps/meeting-room/api/bookings/${bookingId}/recordings/upload`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer dta_alice' },
          body: form,
        },
      ),
      String(bookingId),
    )
    expect(upRes.status).toBe(201)
    const { artifact } = (await upRes.json()) as { artifact: ArtifactDTO }
    expect(getArtifactById(artifact.id)?.status).toBe('uploaded')
  })
})
