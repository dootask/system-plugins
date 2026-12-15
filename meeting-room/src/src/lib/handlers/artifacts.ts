import {
  MAX_AUDIO_UPLOAD_BYTES,
  buildAudioStreamResponse,
  buildRecordingAudioUrl,
  ensureArtifactRecordingDir,
  listChunkFiles,
  mergeRecordingChunks,
  mimeTypeForExtension,
  probeAudioDurationSec,
  resolveAudioExtension,
  resolvePlayableAudioFile,
  saveChunkFile,
  saveUploadedAudioFile,
  sumFilesSize,
  artifactRecordingDir,
} from '#/lib/audio'
import {
  badRequest,
  forbidden,
  notFound,
  readJson,
  requireUser,
  requireUserWithQueryToken,
  tokenFrom,
} from '#/lib/auth'
import { getAiCapabilities } from '#/lib/dootask-server'
import { AppError, errorResponse } from '#/lib/errors'
import { notifyMeetingSummaryShared } from '#/lib/notify'
import {
  createArtifact,
  deleteArtifactCascade,
  getArtifactById,
  getArtifactRowById,
  groupBookingArtifacts,
  listArtifactsByBooking,
  updateArtifact,
  updateSummaryActionItem,
  upsertBookingNotes,
  upsertBookingSummary,
} from '#/lib/repo/artifacts'
import { getBookingRowById, toBookingDTO } from '#/lib/repo/bookings'
import type { BookingRow } from '#/lib/repo/bookings'
import { getRoomRowById, toPublicRoomDTO } from '#/lib/repo/rooms'
import {
  enqueueTranscription,
  waitForTranscription,
} from '#/lib/transcriber'
import type {
  AuthUser,
  SaveSummaryInput,
  ShareSummaryInput,
  TranscribeInput,
} from '#/lib/types'

function parsePositiveId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const n = Number.parseInt(raw, 10)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function parseBookingAttendeeIds(row: BookingRow): Array<number> {
  try {
    const parsed = JSON.parse(row.attendee_ids)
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

function isBookingParticipant(booking: BookingRow, user: AuthUser): boolean {
  if (user.isAdmin) return true
  if (booking.organizer_id === user.userid) return true
  return parseBookingAttendeeIds(booking).includes(user.userid)
}

function canViewBooking(booking: BookingRow, user: AuthUser): boolean {
  if (booking.is_private !== 1) return true
  return isBookingParticipant(booking, user)
}

function parseFormBoolean(raw: FormDataEntryValue | null, fallback: boolean): boolean {
  if (raw === null || typeof raw !== 'string') return fallback
  const s = raw.trim().toLowerCase()
  if (s === 'false' || s === '0' || s === 'no') return false
  if (s === 'true' || s === '1' || s === 'yes') return true
  return fallback
}

function parseNonNegativeInt(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.round(n)
}

function isBlobLike(val: FormDataEntryValue | null): val is File {
  return (
    val !== null &&
    typeof val === 'object' &&
    typeof (val as Blob).arrayBuffer === 'function'
  )
}

/** 1. GET /api/bookings/$id/artifacts */
export async function handleGetBookingArtifacts(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!canViewBooking(booking, auth)) {
      return forbidden('无权查看该私密会议的录音与纪要')
    }

    const capabilities = await getAiCapabilities(tokenFrom(request))
    const grouped = groupBookingArtifacts(listArtifactsByBooking(bookingId))

    return Response.json({
      capabilities,
      recordings: grouped.recordings,
      transcripts: grouped.transcripts,
      notes: grouped.notes,
      summary: grouped.summary,
      transcriptionStatus: grouped.transcriptionStatus,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 2. POST /api/bookings/$id/recordings/start */
export async function handleStartRecording(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可开始录音')
    }

    const body = await readJson<{ title?: string; mimeType?: string }>(request)
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 200)
        : ''
    const mimeType =
      typeof body?.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim().slice(0, 100)
        : 'audio/webm'

    const created = createArtifact({
      bookingId,
      kind: 'recording',
      content: title,
      status: 'recording',
      mimeType,
      meta: {
        title: title || undefined,
        chunks: [],
        merged: false,
      },
      createdBy: auth.userid,
    })

    const audioUrl = buildRecordingAudioUrl(bookingId, created.id)
    const artifact = updateArtifact(created.id, { audioUrl }) ?? created
    ensureArtifactRecordingDir(bookingId, artifact.id)

    return Response.json({ artifact }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 3. POST /api/bookings/$id/recordings/$artifactId/chunks */
export async function handleUploadRecordingChunk(
  request: Request,
  rawId: string,
  rawArtifactId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  const artifactId = parsePositiveId(rawArtifactId)
  if (!bookingId || !artifactId) {
    return badRequest('无效的预约或录音 ID', 'INVALID_ID')
  }

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可上传录音分片')
    }

    const existing = getArtifactById(artifactId)
    if (
      !existing ||
      existing.bookingId !== bookingId ||
      existing.kind !== 'recording'
    ) {
      return notFound('录音记录不存在', 'ARTIFACT_NOT_FOUND')
    }
    if (existing.status !== 'recording') {
      return badRequest('该录音已结束，无法继续追加分片', 'RECORDING_CLOSED')
    }

    let form: FormData
    try {
      form = await request.formData()
    } catch {
      return badRequest('请以 multipart/form-data 上传录音分片', 'INVALID_BODY')
    }

    const fileEntry = form.get('chunk') ?? form.get('file')
    if (!isBlobLike(fileEntry) || fileEntry.size <= 0) {
      return badRequest('缺少有效的音频分片文件（chunk/file）', 'MISSING_FILE')
    }

    const existingChunks = Array.isArray(existing.meta.chunks)
      ? existing.meta.chunks.filter((c): c is string => typeof c === 'string')
      : listChunkFiles(bookingId, artifactId)

    const rawSeq = form.get('seq')
    let seq: number
    if (rawSeq === null || String(rawSeq).trim() === '') {
      seq = existingChunks.length + 1
    } else {
      const parsed = Number(String(rawSeq).trim())
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 9999) {
        return badRequest('seq 必须为 1~9999 的正整数', 'INVALID_SEQ')
      }
      seq = parsed
    }

    const durationSec = parseNonNegativeInt(form.get('durationSec'))
    const buf = Buffer.from(await fileEntry.arrayBuffer())
    if (buf.byteLength <= 0) {
      return badRequest('录音分片内容不能为空', 'EMPTY_FILE')
    }

    const dir = ensureArtifactRecordingDir(bookingId, artifactId)
    const targetName = `chunk_${String(seq).padStart(4, '0')}.webm`
    const otherChunks = existingChunks.filter((c) => c !== targetName)
    const projectedSize = sumFilesSize(dir, otherChunks) + buf.byteLength
    if (projectedSize > MAX_AUDIO_UPLOAD_BYTES) {
      throw new AppError(413, '录音总大小不能超过 200MB', {
        code: 'FILE_TOO_LARGE',
      })
    }

    const saved = await saveChunkFile(bookingId, artifactId, seq, buf)
    const nextChunks = [...new Set([...existingChunks, saved.filename])].sort(
      (a, b) => a.localeCompare(b),
    )
    const totalSize = sumFilesSize(dir, nextChunks)

    const updated =
      updateArtifact(artifactId, {
        fileSize: totalSize,
        durationSec:
          durationSec !== undefined
            ? Math.max(existing.durationSec, durationSec)
            : existing.durationSec,
        meta: {
          ...existing.meta,
          chunks: nextChunks,
        },
      }) ?? existing

    return Response.json({
      artifact: updated,
      seq,
      chunksCount: nextChunks.length,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 4. POST /api/bookings/$id/recordings/$artifactId/finish */
export async function handleFinishRecording(
  request: Request,
  rawId: string,
  rawArtifactId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  const artifactId = parsePositiveId(rawArtifactId)
  if (!bookingId || !artifactId) {
    return badRequest('无效的预约或录音 ID', 'INVALID_ID')
  }

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可结束录音')
    }

    const existing = getArtifactById(artifactId)
    if (
      !existing ||
      existing.bookingId !== bookingId ||
      existing.kind !== 'recording'
    ) {
      return notFound('录音记录不存在', 'ARTIFACT_NOT_FOUND')
    }

    const body = await readJson<{
      durationSec?: number
      autoTranscribe?: boolean
    }>(request)
    const autoTranscribe = body?.autoTranscribe !== false
    const providedDuration = parseNonNegativeInt(body?.durationSec)

    const diskChunks = listChunkFiles(bookingId, artifactId)
    const metaChunks = Array.isArray(existing.meta.chunks)
      ? existing.meta.chunks.filter((c): c is string => typeof c === 'string')
      : []
    const chunks = [...new Set([...metaChunks, ...diskChunks])].sort((a, b) =>
      a.localeCompare(b),
    )

    if (chunks.length === 0) {
      return badRequest('尚未上传任何录音分片，无法结束录音', 'NO_AUDIO_CHUNKS')
    }

    const mergeResult = await mergeRecordingChunks(bookingId, artifactId, chunks)
    let durationSec = providedDuration ?? existing.durationSec
    if (durationSec <= 0 && mergeResult.filename) {
      const targetPath = `${artifactRecordingDir(bookingId, artifactId)}/${mergeResult.filename}`
      durationSec = await probeAudioDurationSec(targetPath)
    }

    const nextMeta = {
      ...existing.meta,
      chunks,
      merged: mergeResult.merged,
      filename: mergeResult.filename,
    }
    if (!mergeResult.filename) {
      delete nextMeta.filename
    }

    const artifact =
      updateArtifact(artifactId, {
        status: 'uploaded',
        errorMsg: '',
        durationSec,
        fileSize: mergeResult.fileSize,
        audioUrl:
          existing.audioUrl || buildRecordingAudioUrl(bookingId, artifactId),
        meta: nextMeta,
      }) ?? existing

    if (autoTranscribe) {
      const caps = await getAiCapabilities(tokenFrom(request))
      if (!caps.hostUpgradeRequired) {
        enqueueTranscription(artifact.id, { operatorToken: tokenFrom(request) })
      }
    }

    return Response.json({ artifact })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 5. POST /api/bookings/$id/recordings/upload */
export async function handleUploadRecording(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可上传会议录音')
    }

    let form: FormData
    try {
      form = await request.formData()
    } catch {
      return badRequest('请以 multipart/form-data 上传音频文件', 'INVALID_BODY')
    }

    const fileEntry = form.get('file')
    if (!isBlobLike(fileEntry) || fileEntry.size <= 0) {
      return badRequest('请提供非空的音频文件（file）', 'MISSING_FILE')
    }

    if (fileEntry.size > MAX_AUDIO_UPLOAD_BYTES) {
      throw new AppError(413, '单次上传音频大小不能超过 200MB', {
        code: 'FILE_TOO_LARGE',
      })
    }

    const fileName = fileEntry.name || ''
    const ext = resolveAudioExtension(fileName, fileEntry.type)
    if (!ext) {
      return badRequest(
        '不支持的音频格式，仅支持 mp3/m4a/wav/webm/ogg/flac/mp4/mpeg/mpga/aac/amr/opus',
        'UNSUPPORTED_AUDIO_FORMAT',
      )
    }

    const rawTitle = form.get('title')
    const title =
      typeof rawTitle === 'string' && rawTitle.trim()
        ? rawTitle.trim().slice(0, 200)
        : fileName
          ? fileName.replace(/\.[^.]+$/, '').slice(0, 200)
          : ''
    const providedDuration = parseNonNegativeInt(form.get('durationSec'))
    const autoTranscribe = parseFormBoolean(form.get('autoTranscribe'), true)
    const mimeType =
      fileEntry.type && fileEntry.type.trim()
        ? fileEntry.type.trim()
        : mimeTypeForExtension(ext)

    const buf = Buffer.from(await fileEntry.arrayBuffer())
    if (buf.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
      throw new AppError(413, '单次上传音频大小不能超过 200MB', {
        code: 'FILE_TOO_LARGE',
      })
    }

    const created = createArtifact({
      bookingId,
      kind: 'recording',
      content: title,
      status: 'uploaded',
      mimeType,
      fileSize: buf.byteLength,
      durationSec: providedDuration ?? 0,
      meta: {
        title: title || undefined,
        originalName: fileName || undefined,
        ext,
      },
      createdBy: auth.userid,
    })

    const saved = await saveUploadedAudioFile(bookingId, created.id, ext, buf)
    let durationSec = providedDuration ?? 0
    if (durationSec <= 0) {
      durationSec = await probeAudioDurationSec(saved.filePath)
    }

    const artifact =
      updateArtifact(created.id, {
        audioUrl: buildRecordingAudioUrl(bookingId, created.id),
        fileSize: saved.size,
        durationSec,
        meta: {
          ...created.meta,
          filename: saved.filename,
          ext,
        },
      }) ?? created

    if (autoTranscribe) {
      const caps = await getAiCapabilities(tokenFrom(request))
      if (!caps.hostUpgradeRequired) {
        enqueueTranscription(artifact.id, { operatorToken: tokenFrom(request) })
      }
    }

    return Response.json({ artifact }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 6. GET /api/bookings/$id/recordings/$artifactId/audio */
export async function handleStreamRecordingAudio(
  request: Request,
  rawId: string,
  rawArtifactId: string,
): Promise<Response> {
  const auth = await requireUserWithQueryToken(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  const artifactId = parsePositiveId(rawArtifactId)
  if (!bookingId || !artifactId) {
    return badRequest('无效的预约或录音 ID', 'INVALID_ID')
  }

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!canViewBooking(booking, auth)) {
      return forbidden('无权播放该私密会议的录音')
    }

    const artifact = getArtifactById(artifactId)
    if (
      !artifact ||
      artifact.bookingId !== bookingId ||
      artifact.kind !== 'recording'
    ) {
      return notFound('录音记录不存在', 'ARTIFACT_NOT_FOUND')
    }

    const resolved = resolvePlayableAudioFile(
      bookingId,
      artifactId,
      artifact.meta,
      artifact.mimeType,
    )
    if (!resolved) {
      return notFound('录音音频文件不存在', 'AUDIO_FILE_NOT_FOUND')
    }

    return buildAudioStreamResponse(
      resolved.filePath,
      resolved.mimeType,
      request.headers.get('range'),
    )
  } catch (err) {
    return errorResponse(err)
  }
}

/** 7. POST /api/bookings/$id/transcribe */
export async function handleTranscribeBooking(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可触发语音转写')
    }

    const body = (await readJson<TranscribeInput>(request)) ?? {}
    const language =
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 32)
        : undefined
    const rawWait = Number(body.waitSeconds ?? 0)
    const waitSeconds = Number.isFinite(rawWait)
      ? Math.max(0, Math.min(25, rawWait))
      : 0

    const token = tokenFrom(request)
    const queuedIds: Array<number> = []
    const waitIds: Array<number> = []

    if (body.artifactId !== undefined) {
      const targetId = Number(body.artifactId)
      if (!Number.isInteger(targetId) || targetId <= 0) {
        return badRequest('无效的 artifactId 参数', 'INVALID_ID')
      }
      const target = getArtifactById(targetId)
      if (
        !target ||
        target.bookingId !== bookingId ||
        target.kind !== 'recording'
      ) {
        return notFound('录音记录不存在', 'ARTIFACT_NOT_FOUND')
      }
      if (target.status === 'recording') {
        return badRequest('录音尚未结束，请先结束录音再转写', 'RECORDING_IN_PROGRESS')
      }

      if (target.status === 'ready') {
        // 显式指定已就绪录音时允许重新完整转写
        const nextMeta = { ...target.meta }
        delete nextMeta.completedSegments
        delete nextMeta.completedSegmentIndices
        updateArtifact(target.id, {
          status: 'uploaded',
          errorMsg: '',
          meta: nextMeta,
        })
      } else if (target.status === 'failed') {
        // 失败重试保留已完成分段进度实现断点续传
        updateArtifact(target.id, {
          status: 'uploaded',
          errorMsg: '',
        })
      }

      if (target.status !== 'transcribing') {
        enqueueTranscription(target.id, { language, operatorToken: token })
        queuedIds.push(target.id)
      }
      waitIds.push(target.id)
    } else {
      const all = groupBookingArtifacts(listArtifactsByBooking(bookingId))
      for (const rec of all.recordings) {
        if (rec.status === 'uploaded' || rec.status === 'failed') {
          if (rec.status === 'failed') {
            updateArtifact(rec.id, { status: 'uploaded', errorMsg: '' })
          }
          enqueueTranscription(rec.id, { language, operatorToken: token })
          queuedIds.push(rec.id)
          waitIds.push(rec.id)
        } else if (rec.status === 'transcribing') {
          waitIds.push(rec.id)
        }
      }
    }

    if (waitSeconds > 0 && waitIds.length > 0) {
      await waitForTranscription(waitIds, Math.round(waitSeconds * 1000))
    }

    const latest = groupBookingArtifacts(listArtifactsByBooking(bookingId))
    return Response.json({
      queuedIds,
      status: latest.transcriptionStatus,
      recordings: latest.recordings,
      transcriptText: latest.transcriptText,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 8. PUT /api/bookings/$id/notes */
export async function handlePutBookingNotes(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可编辑会议笔记')
    }

    const body = await readJson<{ content?: unknown }>(request)
    if (!body || typeof body.content !== 'string') {
      return badRequest('请求体必须包含字符串类型的 content 字段', 'INVALID_BODY')
    }

    const notes = upsertBookingNotes(bookingId, body.content, auth.userid)
    return Response.json({ notes })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 9. GET /api/bookings/$id/context */
export async function handleGetBookingContext(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!canViewBooking(booking, auth)) {
      return forbidden('无权读取该私密会议的上下文与转写内容')
    }

    const bookingDto = toBookingDTO(booking, auth)
    const roomRow = getRoomRowById(booking.room_id)
    const room = roomRow ? toPublicRoomDTO(roomRow) : null
    const grouped = groupBookingArtifacts(listArtifactsByBooking(bookingId))

    return Response.json({
      booking: bookingDto,
      room,
      recordings: grouped.recordings,
      transcripts: grouped.transcripts,
      transcriptText: grouped.transcriptText,
      notes: grouped.notes,
      summary: grouped.summary,
      transcriptionStatus: grouped.transcriptionStatus,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 10. POST /api/bookings/$id/summary */
export async function handleSaveBookingSummary(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可保存会议纪要')
    }

    const body = await readJson<SaveSummaryInput>(request)
    if (!body || typeof body !== 'object') {
      return badRequest('请求体必须为合法的 JSON 对象', 'INVALID_BODY')
    }

    const summary = upsertBookingSummary(bookingId, body, auth.userid)
    return Response.json({ summary })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 11. PATCH /api/bookings/$id/summary/action-items/$itemId */
export async function handlePatchSummaryActionItem(
  request: Request,
  rawId: string,
  rawItemId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')
  const itemId = rawItemId.trim()
  if (!itemId) return badRequest('无效的行动项 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可更新行动项状态')
    }

    const body = await readJson<{ taskCreated?: unknown; taskId?: unknown }>(
      request,
    )
    if (!body || typeof body.taskCreated !== 'boolean') {
      return badRequest('taskCreated 必须为布尔值', 'INVALID_BODY')
    }

    let taskId: number | undefined
    if (body.taskId !== undefined && body.taskId !== null) {
      const parsed = Number(body.taskId)
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return badRequest('taskId 必须为正整数', 'INVALID_TASK_ID')
      }
      taskId = parsed
    }

    const summary = updateSummaryActionItem(bookingId, itemId, {
      taskCreated: body.taskCreated,
      taskId,
    })
    return Response.json({ summary })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 12. POST /api/bookings/$id/summary/share */
export async function handleShareBookingSummary(
  request: Request,
  rawId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  if (!bookingId) return badRequest('无效的预约 ID', 'INVALID_ID')

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')
    if (!isBookingParticipant(booking, auth)) {
      return forbidden('仅会议发起人、参会人或管理员可发送会议纪要')
    }

    const grouped = groupBookingArtifacts(listArtifactsByBooking(bookingId))
    if (!grouped.summary) {
      return notFound('该会议尚未生成会议纪要', 'SUMMARY_NOT_FOUND')
    }

    const body = (await readJson<ShareSummaryInput>(request)) ?? {}
    const includeAttendees = body.includeAttendees !== false
    const recipientSet = new Set<number>()

    if (includeAttendees) {
      if (booking.organizer_id > 0) recipientSet.add(booking.organizer_id)
      for (const uid of parseBookingAttendeeIds(booking)) {
        recipientSet.add(uid)
      }
    }

    if (Array.isArray(body.extraUserIds)) {
      for (const rawUid of body.extraUserIds) {
        const uid = Number(rawUid)
        if (Number.isInteger(uid) && uid > 0) {
          recipientSet.add(uid)
        }
      }
    }

    const recipients = [...recipientSet]
    if (recipients.length === 0) {
      return Response.json({ sentCount: 0, recipients: [] })
    }

    const sentCount = await notifyMeetingSummaryShared({
      bookingId: booking.id,
      title: booking.title,
      roomName: booking.room_name || undefined,
      roomFloor: booking.room_floor || undefined,
      startMs: booking.start_ms,
      endMs: booking.end_ms,
      summaryMarkdown: grouped.summary.content,
      decisions: grouped.summary.decisions ?? [],
      openQuestions: grouped.summary.openQuestions ?? [],
      actionItems: grouped.summary.actionItems,
      recipients,
      operatorToken: tokenFrom(request),
    })

    return Response.json({ sentCount, recipients })
  } catch (err) {
    return errorResponse(err)
  }
}

/** 13. DELETE /api/bookings/$id/artifacts/$artifactId */
export async function handleDeleteBookingArtifact(
  request: Request,
  rawId: string,
  rawArtifactId: string,
): Promise<Response> {
  const auth = await requireUser(request)
  if (auth instanceof Response) return auth
  const bookingId = parsePositiveId(rawId)
  const artifactId = parsePositiveId(rawArtifactId)
  if (!bookingId || !artifactId) {
    return badRequest('无效的预约或产物 ID', 'INVALID_ID')
  }

  try {
    const booking = getBookingRowById(bookingId)
    if (!booking) return notFound('预约不存在', 'BOOKING_NOT_FOUND')

    const artifactRow = getArtifactRowById(artifactId)
    if (!artifactRow || artifactRow.booking_id !== bookingId) {
      return notFound('会议产物不存在', 'ARTIFACT_NOT_FOUND')
    }

    const canDelete =
      auth.isAdmin ||
      booking.organizer_id === auth.userid ||
      (artifactRow.created_by > 0 && artifactRow.created_by === auth.userid)
    if (!canDelete) {
      return forbidden('仅创建者、会议发起人或管理员可删除该记录')
    }

    deleteArtifactCascade(bookingId, artifactId)
    return Response.json({ deleted: true })
  } catch (err) {
    return errorResponse(err)
  }
}
