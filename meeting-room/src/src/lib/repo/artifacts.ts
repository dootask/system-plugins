import { createHash } from 'node:crypto'
import { deleteRecordingFiles } from '#/lib/audio'
import { getDb } from '#/lib/db'
import { AppError } from '#/lib/errors'
import type {
  ActionItemDTO,
  ActionItemInput,
  ArtifactDTO,
  ArtifactKind,
  ArtifactMeta,
  ArtifactStatus,
  SaveSummaryInput,
  TranscriptionStatus,
} from '#/lib/types'

export interface ArtifactRow {
  id: number
  booking_id: number
  kind: string
  content: string
  audio_url: string
  action_items: string
  status: string
  error_msg: string
  duration_sec: number
  mime_type: string
  file_size: number
  meta_json: string
  created_by: number
  created_at: number
  updated_at: number
}

const VALID_STATUSES = new Set<ArtifactStatus>([
  'recording',
  'uploaded',
  'transcribing',
  'ready',
  'failed',
])

function normalizeKind(raw: string): ArtifactKind {
  if (raw === 'note') return 'notes'
  if (
    raw === 'recording' ||
    raw === 'transcript' ||
    raw === 'notes' ||
    raw === 'summary'
  ) {
    return raw
  }
  return 'notes'
}

function normalizeStatus(raw: string | undefined): ArtifactStatus {
  if (raw && VALID_STATUSES.has(raw as ArtifactStatus)) {
    return raw as ArtifactStatus
  }
  return 'ready'
}

function parseMetaJson(raw: string | undefined): ArtifactMeta {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ArtifactMeta
    }
  } catch {
    /* ignore */
  }
  return {}
}

function parseActionItems(raw: string | undefined): Array<ActionItemDTO> {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const items: Array<ActionItemDTO> = []
    for (let i = 0; i < parsed.length; i++) {
      const entry = parsed[i] as Record<string, unknown> | null
      if (!entry || typeof entry !== 'object') continue
      const title = typeof entry.title === 'string' ? entry.title.trim() : ''
      if (!title) continue
      const id =
        typeof entry.id === 'string' && entry.id.trim()
          ? entry.id.trim()
          : generateStableActionItemId(i, title)
      const item: ActionItemDTO = {
        id,
        title,
        taskCreated: Boolean(entry.taskCreated),
      }
      if (typeof entry.ownerName === 'string' && entry.ownerName.trim()) {
        item.ownerName = entry.ownerName.trim()
      }
      if (
        typeof entry.ownerId === 'number' &&
        Number.isInteger(entry.ownerId) &&
        entry.ownerId > 0
      ) {
        item.ownerId = entry.ownerId
      }
      if (typeof entry.dueDate === 'string' && entry.dueDate.trim()) {
        item.dueDate = entry.dueDate.trim()
      }
      if (
        typeof entry.taskId === 'number' &&
        Number.isInteger(entry.taskId) &&
        entry.taskId > 0
      ) {
        item.taskId = entry.taskId
      }
      items.push(item)
    }
    return items
  } catch {
    return []
  }
}

function parseStringArray(val: unknown): Array<string> {
  if (!Array.isArray(val)) return []
  return val
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((s) => s.length > 0)
}

export function generateStableActionItemId(
  index: number,
  title: string,
  ownerName?: string,
  dueDate?: string,
  usedIds?: Set<string>,
): string {
  const hash = createHash('sha256')
    .update(
      `${index}|${title.trim()}|${(ownerName ?? '').trim()}|${(dueDate ?? '').trim()}`,
    )
    .digest('hex')
    .slice(0, 8)
  let candidate = `act_${hash}`
  let suffix = 1
  while (usedIds?.has(candidate)) {
    candidate = `act_${hash}_${suffix++}`
  }
  return candidate
}

export function toArtifactDTO(row: ArtifactRow): ArtifactDTO {
  const kind = normalizeKind(row.kind)
  const meta = parseMetaJson(row.meta_json)
  const dto: ArtifactDTO = {
    id: row.id,
    bookingId: row.booking_id,
    kind,
    content: row.content,
    audioUrl: row.audio_url,
    actionItems: parseActionItems(row.action_items),
    status: normalizeStatus(row.status),
    errorMsg: row.error_msg || '',
    durationSec: Number.isFinite(row.duration_sec) ? row.duration_sec : 0,
    mimeType: row.mime_type || '',
    fileSize: Number.isFinite(row.file_size) ? row.file_size : 0,
    meta,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (kind === 'summary') {
    dto.decisions = parseStringArray(meta.decisions)
    dto.openQuestions = parseStringArray(meta.openQuestions)
  }
  return dto
}

export function getArtifactRowById(id: number): ArtifactRow | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM meeting_artifacts WHERE id = ?')
    .get(id) as ArtifactRow | undefined
  return row ?? null
}

export function getArtifactById(id: number): ArtifactDTO | null {
  const row = getArtifactRowById(id)
  return row ? toArtifactDTO(row) : null
}

export function listArtifactsByBooking(bookingId: number): Array<ArtifactDTO> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM meeting_artifacts WHERE booking_id = ? ORDER BY created_at ASC, id ASC',
    )
    .all(bookingId) as Array<ArtifactRow>
  return rows.map(toArtifactDTO)
}

export function createArtifact(input: {
  bookingId: number
  kind: ArtifactKind
  content?: string
  audioUrl?: string
  actionItems?: Array<ActionItemDTO> | Array<unknown>
  status?: ArtifactStatus
  errorMsg?: string
  durationSec?: number
  mimeType?: string
  fileSize?: number
  meta?: ArtifactMeta
  createdBy?: number
  nowMs?: number
}): ArtifactDTO {
  const db = getDb()
  const now = input.nowMs ?? Date.now()
  const res = db
    .prepare(
      `
      INSERT INTO meeting_artifacts (
        booking_id, kind, content, audio_url, action_items,
        status, error_msg, duration_sec, mime_type, file_size, meta_json,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    )
    .run(
      input.bookingId,
      input.kind,
      input.content ?? '',
      input.audioUrl ?? '',
      JSON.stringify(input.actionItems ?? []),
      input.status ?? 'ready',
      input.errorMsg ?? '',
      Math.max(0, Math.round(input.durationSec ?? 0)),
      input.mimeType ?? '',
      Math.max(0, Math.round(input.fileSize ?? 0)),
      JSON.stringify(input.meta ?? {}),
      input.createdBy ?? 0,
      now,
      now,
    )
  const row = getArtifactRowById(Number(res.lastInsertRowid))!
  return toArtifactDTO(row)
}

export function updateArtifact(
  id: number,
  patch: {
    content?: string
    audioUrl?: string
    actionItems?: Array<ActionItemDTO>
    status?: ArtifactStatus
    errorMsg?: string
    durationSec?: number
    mimeType?: string
    fileSize?: number
    meta?: ArtifactMeta
    updatedAt?: number
  },
): ArtifactDTO | null {
  const existing = getArtifactRowById(id)
  if (!existing) return null

  const db = getDb()
  const now = patch.updatedAt ?? Date.now()
  db.prepare(
    `
    UPDATE meeting_artifacts
    SET content = ?,
        audio_url = ?,
        action_items = ?,
        status = ?,
        error_msg = ?,
        duration_sec = ?,
        mime_type = ?,
        file_size = ?,
        meta_json = ?,
        updated_at = ?
    WHERE id = ?
  `,
  ).run(
    patch.content !== undefined ? patch.content : existing.content,
    patch.audioUrl !== undefined ? patch.audioUrl : existing.audio_url,
    patch.actionItems !== undefined
      ? JSON.stringify(patch.actionItems)
      : existing.action_items,
    patch.status !== undefined ? patch.status : existing.status,
    patch.errorMsg !== undefined ? patch.errorMsg : existing.error_msg,
    patch.durationSec !== undefined
      ? Math.max(0, Math.round(patch.durationSec))
      : existing.duration_sec,
    patch.mimeType !== undefined ? patch.mimeType : existing.mime_type,
    patch.fileSize !== undefined
      ? Math.max(0, Math.round(patch.fileSize))
      : existing.file_size,
    patch.meta !== undefined ? JSON.stringify(patch.meta) : existing.meta_json,
    now,
    id,
  )

  const updated = getArtifactRowById(id)
  return updated ? toArtifactDTO(updated) : null
}

/** 更新或创建会议笔记（同一会议仅保留一份最新 notes）。 */
export function upsertBookingNotes(
  bookingId: number,
  content: string,
  createdBy: number,
  nowMs: number = Date.now(),
): ArtifactDTO {
  const db = getDb()
  const tx = db.transaction(() => {
    const existingRows = db
      .prepare(
        `
        SELECT * FROM meeting_artifacts
        WHERE booking_id = ? AND kind IN ('notes', 'note')
        ORDER BY updated_at DESC, id DESC
      `,
      )
      .all(bookingId) as Array<ArtifactRow>

    if (existingRows.length > 0) {
      const target = existingRows[0]
      db.prepare(
        `
        UPDATE meeting_artifacts
        SET kind = 'notes', content = ?, status = 'ready', updated_at = ?
        WHERE id = ?
      `,
      ).run(content, nowMs, target.id)
      // 清理意外重复行
      for (const extra of existingRows.slice(1)) {
        db.prepare('DELETE FROM meeting_artifacts WHERE id = ?').run(extra.id)
      }
      return toArtifactDTO(getArtifactRowById(target.id)!)
    }

    return createArtifact({
      bookingId,
      kind: 'notes',
      content,
      status: 'ready',
      createdBy,
      nowMs,
    })
  })
  return tx.immediate()
}

/** 为指定录音创建或更新关联的 transcript（通过 meta.recordingId 关联）。 */
export function upsertTranscriptForRecording(
  bookingId: number,
  recordingId: number,
  content: string,
  options?: {
    title?: string
    language?: string
    createdBy?: number
    nowMs?: number
  },
): ArtifactDTO {
  const db = getDb()
  const now = options?.nowMs ?? Date.now()

  const tx = db.transaction(() => {
    const rows = db
      .prepare(
        `
        SELECT * FROM meeting_artifacts
        WHERE booking_id = ? AND kind = 'transcript'
        ORDER BY created_at ASC, id ASC
      `,
      )
      .all(bookingId) as Array<ArtifactRow>

    const existing = rows.find((r) => {
      const meta = parseMetaJson(r.meta_json)
      return Number(meta.recordingId) === recordingId
    })

    const nextMeta: ArtifactMeta = {
      ...(existing ? parseMetaJson(existing.meta_json) : {}),
      recordingId,
    }
    if (options?.title) nextMeta.title = options.title
    if (options?.language) nextMeta.language = options.language

    if (existing) {
      db.prepare(
        `
        UPDATE meeting_artifacts
        SET content = ?, status = 'ready', error_msg = '', meta_json = ?, updated_at = ?
        WHERE id = ?
      `,
      ).run(content, JSON.stringify(nextMeta), now, existing.id)
      return toArtifactDTO(getArtifactRowById(existing.id)!)
    }

    return createArtifact({
      bookingId,
      kind: 'transcript',
      content,
      status: 'ready',
      meta: nextMeta,
      createdBy: options?.createdBy ?? 0,
      nowMs: now,
    })
  })

  return tx.immediate()
}

function normalizeActionItemInputs(
  inputs: Array<ActionItemInput> | undefined,
  existingMap: Map<string, ActionItemDTO>,
): Array<ActionItemDTO> {
  if (!Array.isArray(inputs)) return []
  const usedIds = new Set<string>()
  const result: Array<ActionItemDTO> = []

  for (let i = 0; i < inputs.length; i++) {
    const raw = inputs[i] as Partial<ActionItemInput> | null | undefined
    if (!raw || typeof raw !== 'object') continue
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title) continue

    const ownerName =
      typeof raw.ownerName === 'string' && raw.ownerName.trim()
        ? raw.ownerName.trim().slice(0, 100)
        : undefined
    const dueDate =
      typeof raw.dueDate === 'string' && raw.dueDate.trim()
        ? raw.dueDate.trim().slice(0, 64)
        : undefined
    const ownerId =
      raw.ownerId !== undefined &&
      Number.isInteger(Number(raw.ownerId)) &&
      Number(raw.ownerId) > 0
        ? Number(raw.ownerId)
        : undefined

    let id =
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, 64)
        : generateStableActionItemId(i, title, ownerName, dueDate, usedIds)
    if (usedIds.has(id)) {
      id = generateStableActionItemId(i, title, ownerName, dueDate, usedIds)
    }
    usedIds.add(id)

    const prev = existingMap.get(id)
    const taskCreated =
      raw.taskCreated !== undefined
        ? Boolean(raw.taskCreated)
        : (prev?.taskCreated ?? false)
    const taskId =
      raw.taskId !== undefined &&
      Number.isInteger(Number(raw.taskId)) &&
      Number(raw.taskId) > 0
        ? Number(raw.taskId)
        : taskCreated
          ? prev?.taskId
          : undefined

    const item: ActionItemDTO = {
      id,
      title: title.slice(0, 500),
      taskCreated,
    }
    if (ownerName !== undefined) item.ownerName = ownerName
    if (ownerId !== undefined) item.ownerId = ownerId
    if (dueDate !== undefined) item.dueDate = dueDate
    if (taskId !== undefined) item.taskId = taskId
    result.push(item)
  }

  return result
}

/** 持久化会议纪要（同会议只保留一份最新 summary，覆盖更新）。 */
export function upsertBookingSummary(
  bookingId: number,
  input: SaveSummaryInput,
  createdBy: number,
  nowMs: number = Date.now(),
): ArtifactDTO {
  const summaryMarkdown =
    typeof input.summaryMarkdown === 'string'
      ? input.summaryMarkdown.trim()
      : ''
  if (!summaryMarkdown) {
    throw new AppError(400, '会议纪要内容 summaryMarkdown 不能为空', {
      code: 'INVALID_SUMMARY',
    })
  }

  const decisions = parseStringArray(input.decisions)
  const openQuestions = parseStringArray(input.openQuestions)

  const db = getDb()
  const tx = db.transaction(() => {
    const existingRows = db
      .prepare(
        `
        SELECT * FROM meeting_artifacts
        WHERE booking_id = ? AND kind = 'summary'
        ORDER BY updated_at DESC, id DESC
      `,
      )
      .all(bookingId) as Array<ArtifactRow>

    const existingMap = new Map<string, ActionItemDTO>()
    if (existingRows.length > 0) {
      for (const prevItem of parseActionItems(existingRows[0].action_items)) {
        existingMap.set(prevItem.id, prevItem)
      }
    }

    const actionItems = normalizeActionItemInputs(
      input.actionItems,
      existingMap,
    )
    const meta: ArtifactMeta = {
      decisions,
      openQuestions,
    }

    if (existingRows.length > 0) {
      const target = existingRows[0]
      db.prepare(
        `
        UPDATE meeting_artifacts
        SET content = ?, action_items = ?, status = 'ready', error_msg = '',
            meta_json = ?, updated_at = ?
        WHERE id = ?
      `,
      ).run(
        summaryMarkdown,
        JSON.stringify(actionItems),
        JSON.stringify(meta),
        nowMs,
        target.id,
      )
      for (const extra of existingRows.slice(1)) {
        db.prepare('DELETE FROM meeting_artifacts WHERE id = ?').run(extra.id)
      }
      return toArtifactDTO(getArtifactRowById(target.id)!)
    }

    return createArtifact({
      bookingId,
      kind: 'summary',
      content: summaryMarkdown,
      actionItems,
      status: 'ready',
      meta,
      createdBy,
      nowMs,
    })
  })

  return tx.immediate()
}

/** 更新会议纪要中指定行动项的任务创建标记。 */
export function updateSummaryActionItem(
  bookingId: number,
  itemId: string,
  patch: { taskCreated: boolean; taskId?: number },
  nowMs: number = Date.now(),
): ArtifactDTO {
  const db = getDb()
  const tx = db.transaction(() => {
    const row = db
      .prepare(
        `
        SELECT * FROM meeting_artifacts
        WHERE booking_id = ? AND kind = 'summary'
        ORDER BY updated_at DESC, id DESC
        LIMIT 1
      `,
      )
      .get(bookingId) as ArtifactRow | undefined

    if (!row) {
      throw new AppError(404, '该会议尚未生成会议纪要', {
        code: 'SUMMARY_NOT_FOUND',
      })
    }

    const items = parseActionItems(row.action_items)
    const idx = items.findIndex((it) => it.id === itemId)
    if (idx === -1) {
      throw new AppError(404, '未找到对应的行动项', {
        code: 'ACTION_ITEM_NOT_FOUND',
      })
    }

    const updatedItem: ActionItemDTO = {
      ...items[idx],
      taskCreated: Boolean(patch.taskCreated),
    }
    if (patch.taskId !== undefined) {
      const tid = Number(patch.taskId)
      if (Number.isInteger(tid) && tid > 0) {
        updatedItem.taskId = tid
      }
    } else if (!updatedItem.taskCreated) {
      delete updatedItem.taskId
    }
    items[idx] = updatedItem

    db.prepare(
      `
      UPDATE meeting_artifacts
      SET action_items = ?, updated_at = ?
      WHERE id = ?
    `,
    ).run(JSON.stringify(items), nowMs, row.id)

    return toArtifactDTO(getArtifactRowById(row.id)!)
  })

  return tx.immediate()
}

/** 删除 artifact，若为 recording 则同步删除关联 transcript 与磁盘录音目录。 */
export function deleteArtifactCascade(
  bookingId: number,
  artifactId: number,
): { deleted: boolean; deletedIds: Array<number> } {
  const db = getDb()
  const deletedIds: Array<number> = []

  const tx = db.transaction((): boolean => {
    const target = getArtifactRowById(artifactId)
    if (!target || target.booking_id !== bookingId) {
      throw new AppError(404, '会议产物不存在', { code: 'ARTIFACT_NOT_FOUND' })
    }

    const isRecording = target.kind === 'recording'
    if (isRecording) {
      const transcripts = db
        .prepare(
          `
          SELECT id, meta_json FROM meeting_artifacts
          WHERE booking_id = ? AND kind = 'transcript'
        `,
        )
        .all(bookingId) as Array<{ id: number; meta_json: string }>
      for (const tr of transcripts) {
        const meta = parseMetaJson(tr.meta_json)
        if (Number(meta.recordingId) === artifactId) {
          db.prepare('DELETE FROM meeting_artifacts WHERE id = ?').run(tr.id)
          deletedIds.push(tr.id)
        }
      }
    }

    db.prepare('DELETE FROM meeting_artifacts WHERE id = ?').run(artifactId)
    deletedIds.push(artifactId)
    return isRecording
  })

  const wasRecording = tx.immediate()

  if (wasRecording) {
    deleteRecordingFiles(bookingId, artifactId)
  }

  return { deleted: true, deletedIds }
}

export function computeTranscriptionStatus(
  recordings: Array<ArtifactDTO>,
): TranscriptionStatus {
  if (recordings.length === 0) return 'none'
  if (recordings.some((r) => r.status === 'transcribing')) {
    return 'transcribing'
  }
  if (recordings.some((r) => r.status === 'uploaded')) {
    return 'pending'
  }
  if (recordings.some((r) => r.status === 'recording')) {
    return 'recording'
  }
  const readyCount = recordings.filter((r) => r.status === 'ready').length
  const failedCount = recordings.filter((r) => r.status === 'failed').length
  if (failedCount > 0 && readyCount > 0) return 'partial_failed'
  if (failedCount > 0) return 'failed'
  return 'ready'
}

export function groupBookingArtifacts(artifacts: Array<ArtifactDTO>): {
  recordings: Array<ArtifactDTO>
  transcripts: Array<ArtifactDTO>
  notes: ArtifactDTO | null
  summary: ArtifactDTO | null
  transcriptText: string
  transcriptionStatus: TranscriptionStatus
} {
  const recordings: Array<ArtifactDTO> = []
  const transcripts: Array<ArtifactDTO> = []
  let notes: ArtifactDTO | null = null
  let summary: ArtifactDTO | null = null

  for (const a of artifacts) {
    if (a.kind === 'recording') {
      recordings.push(a)
    } else if (a.kind === 'transcript') {
      transcripts.push(a)
    } else if (a.kind === 'notes') {
      notes = a
    } else {
      summary = a
    }
  }

  const transcriptText = transcripts
    .map((t) => t.content.trim())
    .filter((s) => s.length > 0)
    .join('\n\n')

  return {
    recordings,
    transcripts,
    notes,
    summary,
    transcriptText,
    transcriptionStatus: computeTranscriptionStatus(recordings),
  }
}

/** 扫描遗留 uploaded 或卡住超过阈值（默认 15 分钟）的 transcribing 录音记录。 */
export function findPendingOrStuckRecordings(
  nowMs: number = Date.now(),
  stuckThresholdMs: number = 15 * 60_000,
): Array<ArtifactRow> {
  const db = getDb()
  const cutoff = nowMs - stuckThresholdMs
  return db
    .prepare(
      `
      SELECT * FROM meeting_artifacts
      WHERE kind = 'recording'
        AND (
          status = 'uploaded'
          OR (status = 'transcribing' AND updated_at <= ?)
        )
      ORDER BY updated_at ASC, id ASC
    `,
    )
    .all(cutoff) as Array<ArtifactRow>
}
