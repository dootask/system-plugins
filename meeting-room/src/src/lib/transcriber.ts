import { existsSync, rmSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import {
  TRANSCRIBE_SPLIT_BYTES,
  TRANSCRIBE_SPLIT_DURATION_SEC,
  artifactRecordingDir,
  isFfmpegAvailable,
  listChunkFiles,
  mimeTypeForExtension,
  probeAudioDurationSec,
  resolvePlayableAudioFile,
  splitAudioForTranscription,
} from '#/lib/audio'
import { transcribeAudio } from '#/lib/dootask-server'
import { notifyTranscriptionReady } from '#/lib/notify'
import {
  findPendingOrStuckRecordings,
  getArtifactById,
  getArtifactRowById,
  updateArtifact,
  upsertTranscriptForRecording,
} from '#/lib/repo/artifacts'
import { getBookingRowById } from '#/lib/repo/bookings'
import type { BookingRow } from '#/lib/repo/bookings'
import type { ArtifactMeta } from '#/lib/types'

const TRANSCRIBER_KEY = Symbol.for('meeting-room.transcriber.singleton')
const DEFAULT_STUCK_THRESHOLD_MS = 15 * 60_000
const MAX_PROMPT_CHARS = 600

export interface TranscribeJob {
  artifactId: number
  language?: string
  operatorToken?: string | null
}

interface TranscriberState {
  queue: Array<TranscribeJob>
  queuedIds: Set<number>
  running: boolean
  activeArtifactId: number | null
  waiters: Map<number, Set<() => void>>
  splitBytesThreshold: number
  splitDurationSec: number
}

function getTranscriberState(): TranscriberState {
  const g = globalThis as unknown as Record<
    symbol,
    TranscriberState | undefined
  >
  return (g[TRANSCRIBER_KEY] ??= {
    queue: [],
    queuedIds: new Set(),
    running: false,
    activeArtifactId: null,
    waiters: new Map(),
    splitBytesThreshold: TRANSCRIBE_SPLIT_BYTES,
    splitDurationSec: TRANSCRIBE_SPLIT_DURATION_SEC,
  })
}

/** 测试钩子：自定义长音频切片触发阈值，传 null 恢复默认（18MB / 480s）。 */
export function setTranscribeSplitThresholdsForTesting(
  options: { bytes?: number; durationSec?: number } | null,
): void {
  const s = getTranscriberState()
  if (options === null) {
    s.splitBytesThreshold = TRANSCRIBE_SPLIT_BYTES
    s.splitDurationSec = TRANSCRIBE_SPLIT_DURATION_SEC
    return
  }
  if (options.bytes !== undefined) s.splitBytesThreshold = options.bytes
  if (options.durationSec !== undefined) {
    s.splitDurationSec = options.durationSec
  }
}

/** 测试钩子：清空队列与等待句柄并恢复默认阈值。 */
export function resetTranscriberForTesting(): void {
  const s = getTranscriberState()
  s.queue.length = 0
  s.queuedIds.clear()
  s.running = false
  s.activeArtifactId = null
  for (const callbacks of s.waiters.values()) {
    for (const cb of callbacks) cb()
  }
  s.waiters.clear()
  s.splitBytesThreshold = TRANSCRIBE_SPLIT_BYTES
  s.splitDurationSec = TRANSCRIBE_SPLIT_DURATION_SEC
}

/**
 * 拼装 Whisper 热词 prompt：会议主题 + 发起人/参会人姓名，截断至 <= 600 字符，
 * 显著提升中文会议专有名词与人名识别率。
 */
export function buildWhisperPrompt(booking: BookingRow): string {
  const names = new Set<string>()
  const orgName = booking.organizer_name.trim()
  if (orgName) names.add(orgName)
  try {
    const parsed = JSON.parse(booking.attendee_names)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const v of Object.values(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) {
          names.add(v.trim())
        }
      }
    }
  } catch {
    /* ignore */
  }

  const parts: Array<string> = []
  const title = booking.title.trim()
  if (title) parts.push(`会议主题：${title}`)
  if (names.size > 0) parts.push(`参会人：${[...names].join('、')}`)
  const prompt = parts.join('。')
  return prompt.length > MAX_PROMPT_CHARS
    ? prompt.slice(0, MAX_PROMPT_CHARS)
    : prompt
}

function notifyWaiters(artifactId: number): void {
  const s = getTranscriberState()
  const callbacks = s.waiters.get(artifactId)
  if (!callbacks) return
  s.waiters.delete(artifactId)
  for (const cb of callbacks) {
    try {
      cb()
    } catch {
      /* ignore */
    }
  }
}

function isArtifactInFlight(artifactId: number): boolean {
  const s = getTranscriberState()
  return s.activeArtifactId === artifactId || s.queuedIds.has(artifactId)
}

/**
 * 将录音 artifact 加入进程内单实例转写队列并立即异步触发执行。
 * 若已在队列或正在转写中则去重返回 false。
 */
export function enqueueTranscription(
  artifactId: number,
  options?: { language?: string; operatorToken?: string | null },
): boolean {
  const s = getTranscriberState()
  if (s.activeArtifactId === artifactId || s.queuedIds.has(artifactId)) {
    return false
  }
  s.queuedIds.add(artifactId)
  s.queue.push({
    artifactId,
    language: options?.language,
    operatorToken: options?.operatorToken ?? null,
  })
  if (!s.running) {
    queueMicrotask(() => {
      void drainQueue()
    })
  }
  return true
}

/**
 * 等待指定的一组录音转写任务完成或超时（用于 POST /api/bookings/$id/transcribe 的 waitSeconds）。
 * 返回 true 表示全部已结束（ready/failed/不存在），false 表示等待超时。
 */
export async function waitForTranscription(
  artifactIds: Array<number>,
  timeoutMs: number,
): Promise<boolean> {
  const unique = [...new Set(artifactIds.filter((id) => id > 0))]
  if (unique.length === 0 || timeoutMs <= 0) return true

  const pending = () => unique.filter((id) => isArtifactInFlight(id))
  if (pending().length === 0) return true

  const s = getTranscriberState()
  return new Promise<boolean>((resolvePromise) => {
    let settled = false
    const cleanups: Array<() => void> = []

    const finish = (done: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const fn of cleanups) fn()
      resolvePromise(done)
    }

    const checkDone = () => {
      if (pending().length === 0) {
        finish(true)
      }
    }

    for (const id of unique) {
      if (!isArtifactInFlight(id)) continue
      let set = s.waiters.get(id)
      if (!set) {
        set = new Set()
        s.waiters.set(id, set)
      }
      set.add(checkDone)
      cleanups.push(() => {
        const cur = s.waiters.get(id)
        if (cur) {
          cur.delete(checkDone)
          if (cur.size === 0) s.waiters.delete(id)
        }
      })
    }

    const timer = setTimeout(() => finish(false), timeoutMs)
    // 防止注册前已瞬时完成
    checkDone()
  })
}

async function drainQueue(): Promise<void> {
  const s = getTranscriberState()
  if (s.running) return
  s.running = true

  try {
    while (s.queue.length > 0) {
      const job = s.queue.shift()!
      s.queuedIds.delete(job.artifactId)
      s.activeArtifactId = job.artifactId
      try {
        await processSingleRecording(job)
      } catch (err) {
        console.error(
          '[meeting-room] transcriber unexpected error:',
          (err as Error).message,
        )
      } finally {
        s.activeArtifactId = null
        notifyWaiters(job.artifactId)
      }
    }
  } finally {
    s.running = false
    // 防止边界竞争导致尾部新入队任务未启动
    if (s.queue.length > 0) {
      queueMicrotask(() => {
        void drainQueue()
      })
    }
  }
}

async function processSingleRecording(job: TranscribeJob): Promise<void> {
  const artifact = getArtifactById(job.artifactId)
  if (!artifact || artifact.kind !== 'recording') return

  const booking = getBookingRowById(artifact.bookingId)
  if (!booking) return

  const language = job.language?.trim() || artifact.meta.language || undefined
  const prompt = buildWhisperPrompt(booking)

  let meta: ArtifactMeta = { ...artifact.meta }
  if (language) meta.language = language

  updateArtifact(artifact.id, {
    status: 'transcribing',
    errorMsg: '',
    meta,
    updatedAt: Date.now(),
  })

  const completedSegments: Record<string, string> =
    meta.completedSegments && typeof meta.completedSegments === 'object'
      ? { ...meta.completedSegments }
      : {}

  const saveSegmentProgress = (
    idx: number,
    text: string,
    totalSegments: number,
  ) => {
    completedSegments[String(idx)] = text
    meta = {
      ...meta,
      completedSegments: { ...completedSegments },
      completedSegmentIndices: Object.keys(completedSegments)
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n))
        .sort((a, b) => a - b),
      totalSegments,
    }
    if (getArtifactRowById(artifact.id)) {
      updateArtifact(artifact.id, {
        status: 'transcribing',
        meta,
        updatedAt: Date.now(),
      })
    }
  }

  try {
    const dir = artifactRecordingDir(artifact.bookingId, artifact.id)
    const unmergedChunks =
      !meta.merged && !meta.filename
        ? Array.isArray(meta.chunks) && meta.chunks.length > 1
          ? meta.chunks.filter((c) => existsSync(resolve(dir, c)))
          : listChunkFiles(artifact.bookingId, artifact.id)
        : []

    let fullText = ''
    let probedDurationSec = artifact.durationSec

    if (unmergedChunks.length > 1) {
      // 优雅降级：无 ffmpeg 或合并失败时逐片转写，支持断点续传
      const parts: Array<string> = []
      for (let i = 0; i < unmergedChunks.length; i++) {
        if (!getArtifactRowById(artifact.id)) return // 转写中途被删除
        const key = String(i)
        let segText = Object.prototype.hasOwnProperty.call(
          completedSegments,
          key,
        )
          ? completedSegments[key]
          : undefined
        if (segText === undefined) {
          const filename = unmergedChunks[i]
          const chunkPath = resolve(dir, filename)
          const ext = extname(filename).replace(/^\./, '').toLowerCase()
          const res = await transcribeAudio({
            filePath: chunkPath,
            filename,
            mimeType: mimeTypeForExtension(ext, artifact.mimeType || 'audio/webm'),
            language,
            prompt,
            operatorToken: job.operatorToken,
          })
          segText = res.text.trim()
          saveSegmentProgress(i, segText, unmergedChunks.length)
        }
        if (segText) parts.push(segText)
      }
      fullText = parts.join('\n')
    } else {
      const audioFile = resolvePlayableAudioFile(
        artifact.bookingId,
        artifact.id,
        meta,
        artifact.mimeType,
      )
      if (!audioFile) {
        throw new Error('未找到录音音频文件，请重新上传或录制')
      }

      const fileSize = statSync(audioFile.filePath).size
      const hasFfmpeg = await isFfmpegAvailable()
      if (probedDurationSec <= 0 && hasFfmpeg) {
        probedDurationSec = await probeAudioDurationSec(audioFile.filePath)
      }

      const s = getTranscriberState()
      const needsSplit =
        hasFfmpeg &&
        (fileSize > s.splitBytesThreshold ||
          probedDurationSec > s.splitDurationSec)

      if (needsSplit) {
        const segDir = resolve(dir, '_segments')
        try {
          const segments = await splitAudioForTranscription(
            audioFile.filePath,
            segDir,
            s.splitDurationSec,
          )
          const parts: Array<string> = []
          for (let i = 0; i < segments.length; i++) {
            if (!getArtifactRowById(artifact.id)) return
            const key = String(i)
            let segText = Object.prototype.hasOwnProperty.call(
              completedSegments,
              key,
            )
              ? completedSegments[key]
              : undefined
            if (segText === undefined) {
              const seg = segments[i]
              const res = await transcribeAudio({
                filePath: seg.filePath,
                filename: seg.filename,
                mimeType: seg.mimeType,
                language,
                prompt,
                operatorToken: job.operatorToken,
              })
              segText = res.text.trim()
              saveSegmentProgress(i, segText, segments.length)
            }
            if (segText) parts.push(segText)
          }
          fullText = parts.join('\n')
        } finally {
          rmSync(segDir, { recursive: true, force: true })
        }
      } else {
        if (!getArtifactRowById(artifact.id)) return
        const res = await transcribeAudio({
          filePath: audioFile.filePath,
          filename: audioFile.filename,
          mimeType: audioFile.mimeType,
          language,
          prompt,
          operatorToken: job.operatorToken,
        })
        fullText = res.text.trim()
      }
    }

    // 最终落库前再检查一次是否被中途删除
    if (!getArtifactRowById(artifact.id)) return

    const now = Date.now()
    upsertTranscriptForRecording(artifact.bookingId, artifact.id, fullText, {
      title: meta.title || artifact.content || undefined,
      language,
      createdBy: artifact.createdBy,
      nowMs: now,
    })

    updateArtifact(artifact.id, {
      status: 'ready',
      errorMsg: '',
      durationSec: probedDurationSec > 0 ? probedDurationSec : artifact.durationSec,
      meta,
      updatedAt: now,
    })

    const recipientUserId =
      artifact.createdBy > 0 ? artifact.createdBy : booking.organizer_id
    if (recipientUserId > 0) {
      await notifyTranscriptionReady({
        bookingId: booking.id,
        title: booking.title,
        roomName: booking.room_name || undefined,
        roomFloor: booking.room_floor || undefined,
        startMs: booking.start_ms,
        endMs: booking.end_ms,
        recipientUserId,
        recordingTitle: meta.title || artifact.content || undefined,
        transcriptPreview: fullText,
        operatorToken: job.operatorToken,
      }).catch((e) => {
        console.error(
          '[meeting-room] transcription ready notify error:',
          (e as Error).message,
        )
      })
    }
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : '语音转写失败，请稍后重试'
    if (getArtifactRowById(artifact.id)) {
      updateArtifact(artifact.id, {
        status: 'failed',
        errorMsg: message.slice(0, 1000),
        meta,
        updatedAt: Date.now(),
      })
    }
  }
}

/**
 * 定时任务自愈扫描：将遗留 uploaded 或卡住超过 15 分钟的 transcribing 录音重新入队。
 */
export function recoverStuckTranscriptions(
  nowMs: number = Date.now(),
  stuckThresholdMs: number = DEFAULT_STUCK_THRESHOLD_MS,
): { recoveredIds: Array<number>; queuedIds: Array<number> } {
  const candidates = findPendingOrStuckRecordings(nowMs, stuckThresholdMs)
  const recoveredIds: Array<number> = []
  const queuedIds: Array<number> = []

  for (const row of candidates) {
    if (isArtifactInFlight(row.id)) continue
    if (row.status === 'transcribing') {
      updateArtifact(row.id, {
        status: 'uploaded',
        errorMsg: '',
        updatedAt: nowMs,
      })
      recoveredIds.push(row.id)
    }
    if (enqueueTranscription(row.id)) {
      queuedIds.push(row.id)
    }
  }

  return { recoveredIds, queuedIds }
}
