import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  ListTodo,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react'
import { SimpleMarkdown } from '#/components/SimpleMarkdown'
import {
  ApiError,
  deleteBookingArtifactApi,
  fetchBookingArtifacts,
  getRecordingAudioUrl,
  patchSummaryActionItemApi,
  saveBookingNotesApi,
  shareBookingSummaryApi,
  transcribeBookingApi,
  uploadRecordingFileApi,
} from '#/lib/api'
import { copyTextToClipboard, formatBookingTimeLine } from '#/lib/client-time'
import {
  confirmDialog,
  createHostTask,
  openAIAssistant,
  toastError,
  toastInfo,
  toastSuccess,
  toastWarning,
} from '#/lib/dootask'
import { useLocale, useT } from '#/lib/i18n'
import {
  formatDurationMMSS,
  useRecordingManager,
} from '#/lib/recording-manager'
import type {
  ActionItemDTO,
  AiCapabilitiesDTO,
  ArtifactDTO,
  AuthUser,
  BookingDTO,
  RoomDTO,
} from '#/lib/types'

const POLL_INTERVAL_MS = 3_000
const DEFAULT_MAX_AUDIO_BYTES = 200 * 1024 * 1024

export interface MeetingAiPanelProps {
  booking: BookingDTO
  room?: RoomDTO
  currentUser: AuthUser | null
  nowMs: number
  canOperate: boolean
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(0)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function parseDueDateToTimes(dueDate?: string): [string, string] | undefined {
  if (!dueDate) return undefined
  const trimmed = dueDate.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return [`${trimmed} 09:00`, `${trimmed} 18:00`]
  }
  const dtMatch = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/.exec(trimmed)
  if (dtMatch) {
    const formatted = `${dtMatch[1]} ${dtMatch[2]}`
    return [formatted, formatted]
  }
  return undefined
}

function resolveActionItemOwnerId(
  item: ActionItemDTO,
  booking: BookingDTO,
): number | undefined {
  if (item.ownerId && item.ownerId > 0) return item.ownerId
  const name = item.ownerName?.trim()
  if (!name) return undefined
  if (booking.organizerName.trim() === name && booking.organizerId > 0) {
    return booking.organizerId
  }
  for (const [uidStr, attendeeName] of Object.entries(booking.attendeeNames)) {
    if (attendeeName.trim() === name) {
      const uid = Number(uidStr)
      if (Number.isInteger(uid) && uid > 0) return uid
    }
  }
  return undefined
}

function RecordingAudioPlayer({
  bookingId,
  artifactId,
}: {
  bookingId: number
  artifactId: number
}) {
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void getRecordingAudioUrl(bookingId, artifactId).then((url) => {
      if (active) setSrc(url)
    })
    return () => {
      active = false
    }
  }, [bookingId, artifactId])

  if (!src) {
    return <div className="h-9 w-full rounded-lg bg-fill animate-bone" />
  }

  return (
    <audio
      controls
      preload="metadata"
      src={src}
      className="mr-audio-player"
    />
  )
}

export function MeetingAiPanel({
  booking,
  room,
  currentUser,
  nowMs,
  canOperate,
}: MeetingAiPanelProps) {
  const t = useT()
  const locale = useLocale()
  const {
    session,
    finishedVersionByBooking,
    start: startGlobalRecording,
    pause: pauseGlobalRecording,
    resume: resumeGlobalRecording,
    stop: stopGlobalRecording,
  } = useRecordingManager()

  const isRecordingThisBooking = session?.bookingId === booking.id
  const activeSession = isRecordingThisBooking ? session : null
  const finishedVersion = finishedVersionByBooking[booking.id] ?? 0

  const isUpcoming = booking.status === 'confirmed' && booking.startMs > nowMs
  const [expanded, setExpanded] = useState<boolean>(
    () => !isUpcoming || isRecordingThisBooking,
  )
  const userToggledRef = useRef(false)
  const mountedRef = useRef(true)

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [capabilities, setCapabilities] = useState<AiCapabilitiesDTO | null>(
    null,
  )
  const [recordings, setRecordings] = useState<Array<ArtifactDTO>>([])
  const [transcripts, setTranscripts] = useState<Array<ArtifactDTO>>([])
  const [notes, setNotes] = useState<ArtifactDTO | null>(null)
  const [summary, setSummary] = useState<ArtifactDTO | null>(null)

  // Notes editor state
  const [notesOpen, setNotesOpen] = useState(false)
  const [notesDraft, setNotesDraft] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const lastServerNotesRef = useRef('')
  const notesDirtyRef = useRef(false)

  // Transcript viewer state
  const [transcriptExpanded, setTranscriptExpanded] = useState(false)
  const [transcriptCopied, setTranscriptCopied] = useState(false)

  // Action busy states
  const [uploadingAudio, setUploadingAudio] = useState(false)
  const [transcribingIds, setTranscribingIds] = useState<Record<number, boolean>>(
    {},
  )
  const [deletingIds, setDeletingIds] = useState<Record<number, boolean>>({})
  const [convertingItemId, setConvertingItemId] = useState<string | null>(null)
  const [sharingSummary, setSharingSummary] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const lastFocusRefreshRef = useRef(0)
  const seenFinishedRef = useRef<{ bookingId: number; version: number }>({
    bookingId: booking.id,
    version: finishedVersion,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Reset panel state when switching bookings
  useEffect(() => {
    userToggledRef.current = false
    const nextUpcoming =
      booking.status === 'confirmed' && booking.startMs > Date.now()
    setExpanded(!nextUpcoming || session?.bookingId === booking.id)
    setTranscriptExpanded(false)
    setNotesOpen(false)
    notesDirtyRef.current = false
    lastServerNotesRef.current = ''
    setNotesDraft('')
  }, [booking.id, booking.startMs, booking.status, session?.bookingId])

  // Auto-expand when this booking enters active recording
  useEffect(() => {
    if (isRecordingThisBooking) {
      setExpanded(true)
    }
  }, [isRecordingThisBooking])

  const loadArtifacts = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false
      if (!silent) setLoading(true)
      else setRefreshing(true)
      try {
        const res = await fetchBookingArtifacts(booking.id)
        if (!mountedRef.current) return
        setCapabilities(res.capabilities)
        setRecordings(res.recordings)
        setTranscripts(res.transcripts)
        setNotes(res.notes)
        setSummary(res.summary)

        const serverNotesText = res.notes?.content ?? ''
        if (!notesDirtyRef.current) {
          setNotesDraft(serverNotesText)
        }
        lastServerNotesRef.current = serverNotesText

        const hasArtifacts =
          res.recordings.length > 0 ||
          Boolean(serverNotesText.trim()) ||
          Boolean(res.summary)
        if (hasArtifacts && !userToggledRef.current) {
          setExpanded(true)
        }
      } catch {
        /* keep existing state silently on background refresh */
      } finally {
        if (mountedRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [booking.id],
  )

  useEffect(() => {
    void loadArtifacts()
  }, [loadArtifacts])

  // 全局录音管理器结束本场预约的录音后，立即静默刷新 artifacts 并衔接转写轮询
  useEffect(() => {
    const prev = seenFinishedRef.current
    if (prev.bookingId !== booking.id) {
      seenFinishedRef.current = {
        bookingId: booking.id,
        version: finishedVersion,
      }
      return
    }
    if (finishedVersion > prev.version) {
      seenFinishedRef.current = {
        bookingId: booking.id,
        version: finishedVersion,
      }
      void loadArtifacts({ silent: true })
    }
  }, [booking.id, finishedVersion, loadArtifacts])

  // Silent refresh when returning to foreground while panel is expanded
  useEffect(() => {
    if (!expanded) return
    const triggerRefresh = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 1500) return
      lastFocusRefreshRef.current = now
      void loadArtifacts({ silent: true })
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerRefresh()
      }
    }
    window.addEventListener('focus', triggerRefresh)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('focus', triggerRefresh)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [expanded, loadArtifacts])

  const hostUpgradeRequired = Boolean(capabilities?.hostUpgradeRequired)

  // Lightweight 3s polling while any recording is uploaded/transcribing
  const hasPendingTranscription = useMemo(
    () =>
      recordings.some(
        (r) =>
          r.status === 'transcribing' ||
          (r.status === 'uploaded' && !hostUpgradeRequired),
      ),
    [hostUpgradeRequired, recordings],
  )

  useEffect(() => {
    if (!hasPendingTranscription || isRecordingThisBooking) return
    const intervalId = window.setInterval(() => {
      void loadArtifacts({ silent: true })
    }, POLL_INTERVAL_MS)
    return () => window.clearInterval(intervalId)
  }, [hasPendingTranscription, isRecordingThisBooking, loadArtifacts])

  const mergedTranscript = useMemo(() => {
    return transcripts
      .map((item) => item.content.trim())
      .filter((text) => text.length > 0)
      .join('\n\n')
  }, [transcripts])

  const hasSavedNotes = Boolean(notes?.content.trim())
  const hasMaterialForAi = mergedTranscript.length > 0 || hasSavedNotes
  const hasAnyArtifact =
    recordings.length > 0 || hasSavedNotes || Boolean(summary)

  const headerBadge = useMemo(() => {
    if (isRecordingThisBooking) {
      return {
        label: t('ai.badgeRecording'),
        cls: 'bg-danger-soft text-danger-text',
      }
    }
    if (hasPendingTranscription) {
      return {
        label: t('ai.badgeTranscribing'),
        cls: 'bg-info-soft text-info-text',
      }
    }
    if (summary) {
      return {
        label: t('ai.badgeHasSummary'),
        cls: 'bg-primary-soft text-primary-text',
      }
    }
    if (recordings.length > 0) {
      return {
        label: t('ai.badgeRecordsCount', { count: recordings.length }),
        cls: 'bg-ai-soft text-ai-text',
      }
    }
    if (hasSavedNotes) {
      return {
        label: t('ai.badgeNotesReady'),
        cls: 'bg-ai-soft text-ai-text',
      }
    }
    return {
      label: t('ai.badgeEmpty'),
      cls: 'bg-ai-soft text-ai-text',
    }
  }, [
    hasPendingTranscription,
    hasSavedNotes,
    isRecordingThisBooking,
    recordings.length,
    summary,
    t,
  ])

  const canDeleteRecording = (rec: ArtifactDTO): boolean => {
    if (!currentUser) return false
    return (
      currentUser.isAdmin ||
      booking.organizerId === currentUser.userid ||
      (rec.createdBy > 0 && rec.createdBy === currentUser.userid)
    )
  }

  // ---- A1. Live Web Recording (delegated to root RecordingManager) ----
  const handleStartRecording = async () => {
    await startGlobalRecording(booking.id, booking.title)
  }

  const handlePauseOrResume = () => {
    if (!activeSession) return
    if (activeSession.status === 'recording') {
      pauseGlobalRecording()
    } else if (activeSession.status === 'paused') {
      resumeGlobalRecording()
    }
  }

  // ---- A2. Audio File Upload ----
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    const maxBytes = capabilities?.maxAudioBytes || DEFAULT_MAX_AUDIO_BYTES
    if (file.size > maxBytes) {
      void toastError(
        t('ai.fileTooLarge', { mb: Math.round(maxBytes / (1024 * 1024)) }),
      )
      return
    }

    setUploadingAudio(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('autoTranscribe', hostUpgradeRequired ? 'false' : 'true')
      await uploadRecordingFileApi(booking.id, fd)
      void toastSuccess(t('ai.uploadSuccess'))
      await loadArtifacts({ silent: true })
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) setUploadingAudio(false)
    }
  }

  // ---- A3. Text Notes ----
  const handleSaveNotes = async () => {
    setSavingNotes(true)
    try {
      const res = await saveBookingNotesApi(booking.id, notesDraft)
      setNotes(res.notes)
      lastServerNotesRef.current = res.notes.content
      notesDirtyRef.current = false
      void toastSuccess(t('ai.notesSaved'))
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) setSavingNotes(false)
    }
  }

  // ---- B. Transcribe & Delete Recording ----
  const handleTranscribeRecording = async (artifactId: number) => {
    if (hostUpgradeRequired) {
      void toastWarning(t('ai.hostUpgradeRequiredToast'))
      return
    }
    setTranscribingIds((prev) => ({ ...prev, [artifactId]: true }))
    try {
      await transcribeBookingApi(booking.id, { artifactId })
      void toastInfo(t('ai.transcribeQueued'))
      await loadArtifacts({ silent: true })
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) {
        setTranscribingIds((prev) => ({ ...prev, [artifactId]: false }))
      }
    }
  }

  const handleDeleteRecording = async (artifactId: number) => {
    const ok = await confirmDialog({
      title: t('ai.deleteRecordingConfirmTitle'),
      content: t('ai.deleteRecordingConfirmDesc'),
      okText: t('common.delete'),
      cancelText: t('common.cancel'),
      okType: 'danger',
    })
    if (!ok) return

    setDeletingIds((prev) => ({ ...prev, [artifactId]: true }))
    try {
      await deleteBookingArtifactApi(booking.id, artifactId)
      void toastSuccess(t('ai.deleteRecordingSuccess'))
      await loadArtifacts({ silent: true })
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) {
        setDeletingIds((prev) => ({ ...prev, [artifactId]: false }))
      }
    }
  }

  const handleCopyTranscript = async () => {
    if (!mergedTranscript) return
    const ok = await copyTextToClipboard(mergedTranscript)
    if (ok) {
      setTranscriptCopied(true)
      void toastSuccess(t('ai.transcriptCopied'))
      window.setTimeout(() => {
        if (mountedRef.current) setTranscriptCopied(false)
      }, 2000)
    }
  }

  // ---- C. AI Assistant Launch, Action Items -> Tasks, Share Summary ----
  const handleLaunchAi = async () => {
    const prompt = t('ai.promptTemplate', {
      id: booking.id,
      title: booking.title,
    })
    await openAIAssistant({ prompt, send: true })
  }

  const handleManualRefresh = async () => {
    await loadArtifacts({ silent: true })
    void toastInfo(t('ai.refreshed'))
  }

  const handleConvertActionItem = async (item: ActionItemDTO) => {
    setConvertingItemId(item.id)
    try {
      const ownerId = resolveActionItemOwnerId(item, booking)
      const times = parseDueDateToTimes(item.dueDate)
      const timeLine = formatBookingTimeLine(
        booking.startMs,
        booking.endMs,
        t,
        locale,
        nowMs,
      )
      const roomName = room?.name ?? booking.roomName ?? `#${booking.roomId}`

      const htmlParts = [
        `<p><strong>${escapeHtml(t('ai.taskSourceLabel'))}：</strong>${escapeHtml(booking.title)} (#${booking.id})</p>`,
        `<p><strong>${escapeHtml(t('ai.taskRoomLabel'))}：</strong>${escapeHtml(roomName)}</p>`,
        `<p><strong>${escapeHtml(t('ai.taskTimeLabel'))}：</strong>${escapeHtml(timeLine)}</p>`,
      ]
      if (item.dueDate && !times) {
        htmlParts.push(
          `<p><strong>${escapeHtml(t('ai.taskDueLabel'))}：</strong>${escapeHtml(item.dueDate)}</p>`,
        )
      }

      const opened = await createHostTask({
        name: item.title,
        content: htmlParts.join(''),
        owner: ownerId ? [ownerId] : undefined,
        times,
      })

      if (opened) {
        const res = await patchSummaryActionItemApi(booking.id, item.id, {
          taskCreated: true,
        })
        setSummary(res.summary)
        void toastSuccess(t('ai.taskCreatedSuccess'))
      }
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) setConvertingItemId(null)
    }
  }

  const handleShareSummary = async () => {
    const ok = await confirmDialog({
      title: t('ai.shareConfirmTitle'),
      content: t('ai.shareConfirmDesc'),
      okText: t('ai.shareSummaryBtn'),
      cancelText: t('common.cancel'),
      okType: 'primary',
    })
    if (!ok) return

    setSharingSummary(true)
    try {
      const res = await shareBookingSummaryApi(booking.id, {
        includeAttendees: true,
      })
      if (res.sentCount > 0) {
        void toastSuccess(t('ai.shareSuccess', { count: res.sentCount }))
      } else {
        void toastInfo(t('ai.shareNoRecipients'))
      }
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      if (mountedRef.current) setSharingSummary(false)
    }
  }

  const renderRecordingStatusBadge = (rec: ArtifactDTO) => {
    if (rec.status === 'recording') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger-text">
          <span className="mr-rec-dot h-1.5 w-1.5 rounded-full bg-danger" />
          {t('ai.status.recording')}
        </span>
      )
    }
    if (rec.status === 'uploaded') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-medium text-info-text">
          {!hostUpgradeRequired ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : null}
          {t('ai.status.uploaded')}
        </span>
      )
    }
    if (rec.status === 'transcribing') {
      const total =
        typeof rec.meta.totalSegments === 'number' && rec.meta.totalSegments > 1
          ? rec.meta.totalSegments
          : 0
      const done =
        total > 0 && rec.meta.completedSegments
          ? Object.keys(rec.meta.completedSegments).length
          : 0
      const label =
        total > 0
          ? t('ai.status.transcribingProgress', { done, total })
          : t('ai.status.transcribing')
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ai-soft px-2 py-0.5 text-[11px] font-medium text-ai-text">
          <Loader2 className="h-3 w-3 animate-spin" />
          {label}
        </span>
      )
    }
    if (rec.status === 'ready') {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary-text">
          <Check className="h-3 w-3" />
          {t('ai.status.ready')}
        </span>
      )
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger-text">
        <AlertCircle className="h-3 w-3" />
        {t('ai.status.failed')}
      </span>
    )
  }

  const decisions = summary?.decisions ?? []
  const openQuestions = summary?.openQuestions ?? []
  const actionItems = summary?.actionItems ?? []
  const summaryBody = summary?.content.trim() ?? ''
  const hasStructuredLists =
    decisions.length > 0 || openQuestions.length > 0 || actionItems.length > 0

  const notesChanged = notesDraft !== lastServerNotesRef.current
  const showNotesSection = notesOpen || (hasSavedNotes && !canOperate)

  return (
    <section className="mt-3.5 min-w-0 max-w-full overflow-hidden rounded-2xl bg-block p-4">
      {/* 折叠标题栏 */}
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true
          setExpanded((v) => !v)
        }}
        className="flex w-full min-w-0 items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-ai-text" />
          <span className="truncate text-[14px] font-semibold text-foreground">
            {t('ai.title')}
          </span>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${headerBadge.cls}`}
          >
            {headerBadge.label}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-text-3">
          {expanded ? t('ai.collapse') : t('ai.expand')}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </span>
      </button>

      {expanded ? (
        <div className="mt-3 flex min-w-0 flex-col gap-3 border-t border-separator pt-3">
          {loading ? (
            <div className="flex flex-col gap-2">
              <div className="h-9 w-full rounded-xl bg-canvas animate-bone" />
              <div className="h-16 w-full rounded-xl bg-canvas animate-bone" />
            </div>
          ) : (
            <>
              {/* A. 录音与音频采集区（仅参与者/组织者/管理员可见） */}
              {canOperate ? (
                <div className="flex min-w-0 flex-col gap-2.5">
                  {activeSession ? (
                    /* 紧凑录制条（与全局 RecordingManager 实时同步） */
                    <div className="flex min-w-0 flex-col gap-2 rounded-xl bg-canvas p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full bg-danger ${
                              activeSession.status === 'recording'
                                ? 'mr-rec-dot'
                                : 'opacity-45'
                            }`}
                          />
                          <span className="font-mono text-[14px] font-semibold tabular-nums text-foreground">
                            {formatDurationMMSS(activeSession.elapsedSec)}
                          </span>
                          <span className="truncate text-[12px] text-text-2">
                            {activeSession.status === 'starting'
                              ? t('ai.startingRecording')
                              : activeSession.status === 'finishing'
                                ? t('ai.recordingFinishing')
                                : activeSession.status === 'paused'
                                  ? t('ai.recordingPaused')
                                  : activeSession.savedChunks > 0
                                    ? t('ai.savedChunksCount', {
                                        count: activeSession.savedChunks,
                                      })
                                    : t('ai.recordingLive')}
                          </span>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {activeSession.status === 'recording' ||
                          activeSession.status === 'paused' ? (
                            <button
                              type="button"
                              onClick={handlePauseOrResume}
                              className="inline-flex h-8 items-center gap-1 rounded-lg bg-fill px-2.5 text-[12px] font-medium text-foreground mr-hover-fill transition-colors"
                            >
                              {activeSession.status === 'paused' ? (
                                <>
                                  <Play className="h-3.5 w-3.5" />
                                  {t('ai.recordingResume')}
                                </>
                              ) : (
                                <>
                                  <Pause className="h-3.5 w-3.5" />
                                  {t('ai.recordingPause')}
                                </>
                              )}
                            </button>
                          ) : null}

                          <button
                            type="button"
                            disabled={
                              activeSession.status === 'starting' ||
                              activeSession.status === 'finishing'
                            }
                            onClick={() => void stopGlobalRecording()}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-danger px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {activeSession.status === 'finishing' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Square className="h-3 w-3 fill-current" />
                            )}
                            {t('ai.recordingStop')}
                          </button>
                        </div>
                      </div>

                      {/* 移动端温和提示 */}
                      <p className="m-0 text-[11px] leading-relaxed text-text-3 md:hidden">
                        {t('ai.recordingMobileHint')}
                      </p>
                    </div>
                  ) : (
                    /* 简洁 3 入口按钮组 */
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={uploadingAudio}
                        onClick={() => void handleStartRecording()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-[13px] font-medium text-white mr-hover-primary transition-colors disabled:opacity-50"
                      >
                        <Mic className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('ai.startRecording')}</span>
                      </button>

                      <button
                        type="button"
                        disabled={uploadingAudio}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-canvas px-3 text-[13px] font-medium text-foreground mr-hover-fill transition-colors disabled:opacity-50"
                      >
                        {uploadingAudio ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5 shrink-0 text-text-2" />
                        )}
                        <span>
                          {uploadingAudio
                            ? t('ai.uploadingAudio')
                            : t('ai.uploadAudio')}
                        </span>
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="audio/*,.mp3,.m4a,.wav,.webm,.ogg,.flac,.mp4"
                        onChange={(e) => void handleFileChange(e)}
                        className="hidden"
                      />

                      <button
                        type="button"
                        onClick={() => setNotesOpen((v) => !v)}
                        className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors ${
                          notesOpen || hasSavedNotes
                            ? 'bg-primary-soft text-primary-text'
                            : 'bg-canvas text-text-2 mr-hover-fill hover:text-foreground'
                        }`}
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                        <span>{t('ai.textNotes')}</span>
                        {hasSavedNotes && !notesOpen ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-brand" />
                        ) : null}
                      </button>
                    </div>
                  )}

                  {/* 可折叠文字记录编辑区 */}
                  {notesOpen ? (
                    <div className="flex min-w-0 flex-col gap-2 rounded-xl bg-canvas p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-text-2">
                          {t('ai.notesLabel')}
                        </span>
                        <button
                          type="button"
                          disabled={savingNotes || !notesChanged}
                          onClick={() => void handleSaveNotes()}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-brand px-3 text-[12px] font-medium text-white mr-hover-primary transition-colors disabled:opacity-45"
                        >
                          {savingNotes ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : null}
                          {savingNotes ? t('common.saving') : t('ai.saveNotes')}
                        </button>
                      </div>
                      <textarea
                        value={notesDraft}
                        onChange={(e) => {
                          notesDirtyRef.current = true
                          setNotesDraft(e.target.value)
                        }}
                        rows={4}
                        placeholder={t('ai.notesPlaceholder')}
                        className="mr-field-textarea"
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 非参与者只读展示文字记录 */}
              {!canOperate && showNotesSection && notes?.content.trim() ? (
                <div className="flex min-w-0 flex-col gap-1.5 rounded-xl bg-canvas p-3">
                  <span className="text-[12px] font-medium text-text-2">
                    {t('ai.notesLabel')}
                  </span>
                  <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground">
                    {notes.content}
                  </div>
                </div>
              ) : null}

              {/* 主程序版本过低 / 语音模型未配置温和提示 */}
              {capabilities && !capabilities.voiceConfigured ? (
                <div className="flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-[12px] leading-relaxed text-warning-text">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">
                    {capabilities.hostUpgradeRequired
                      ? t('ai.hostUpgradeRequiredHint')
                      : t('ai.voiceNotConfiguredHint')}
                  </span>
                </div>
              ) : null}

              {/* B. 录音列表与播放器 */}
              {recordings.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <span className="text-[12px] font-medium text-text-3">
                    {t('ai.recordingsTitle')} ({recordings.length})
                  </span>
                  {recordings.map((rec, idx) => {
                    const recTitle =
                      rec.meta.title ||
                      rec.content ||
                      rec.meta.originalName ||
                      t('ai.recordingDefaultName', { n: idx + 1 })
                    const metaBits = [
                      rec.durationSec > 0
                        ? formatDurationMMSS(rec.durationSec)
                        : '',
                      formatFileSize(rec.fileSize),
                    ].filter(Boolean)
                    const isTranscribingBtnBusy = Boolean(
                      transcribingIds[rec.id],
                    )
                    const isDeletingBtnBusy = Boolean(deletingIds[rec.id])
                    const showDelete = canDeleteRecording(rec)

                    return (
                      <div
                        key={rec.id}
                        className="flex min-w-0 flex-col gap-2 rounded-xl bg-canvas p-3"
                      >
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                              {recTitle}
                            </span>
                            {metaBits.length > 0 ? (
                              <span className="shrink-0 text-[11px] tabular-nums text-text-3">
                                {metaBits.join(' · ')}
                              </span>
                            ) : null}
                            {renderRecordingStatusBadge(rec)}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {canOperate && rec.status === 'failed' ? (
                              <button
                                type="button"
                                disabled={isTranscribingBtnBusy}
                                onClick={() =>
                                  void handleTranscribeRecording(rec.id)
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-lg bg-fill px-2 text-[11px] font-medium text-foreground mr-hover-fill transition-colors disabled:opacity-50"
                              >
                                <RotateCcw
                                  className={`h-3 w-3 ${isTranscribingBtnBusy ? 'animate-spin' : ''}`}
                                />
                                {t('common.retry')}
                              </button>
                            ) : null}

                            {canOperate && rec.status === 'uploaded' ? (
                              <button
                                type="button"
                                disabled={isTranscribingBtnBusy}
                                onClick={() =>
                                  void handleTranscribeRecording(rec.id)
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary-soft px-2 text-[11px] font-medium text-primary-text mr-hover-primary-soft transition-colors disabled:opacity-50"
                              >
                                {isTranscribingBtnBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : null}
                                {t('ai.startTranscribe')}
                              </button>
                            ) : null}

                            {showDelete ? (
                              <button
                                type="button"
                                disabled={isDeletingBtnBusy}
                                aria-label={t('common.delete')}
                                title={t('common.delete')}
                                onClick={() => void handleDeleteRecording(rec.id)}
                                className="flex h-7 w-7 items-center justify-center rounded-lg text-text-3 mr-hover-fill transition-colors hover:text-danger-text disabled:opacity-40"
                              >
                                {isDeletingBtnBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {rec.status === 'failed' && rec.errorMsg ? (
                          <div className="break-words text-[12px] leading-snug text-danger-text">
                            {rec.errorMsg}
                          </div>
                        ) : null}

                        {rec.status !== 'recording' ? (
                          <div className="min-w-0 max-w-full">
                            <RecordingAudioPlayer
                              bookingId={booking.id}
                              artifactId={rec.id}
                            />
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : null}

              {/* 默认折叠的转写文稿展开区 */}
              {mergedTranscript.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-2 rounded-xl bg-canvas p-3">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setTranscriptExpanded((v) => !v)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] font-medium text-foreground"
                    >
                      {transcriptExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-text-3" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-3" />
                      )}
                      <span className="truncate">
                        {t('ai.transcriptToggle', {
                          count: mergedTranscript.length,
                        })}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyTranscript()}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-fill px-2 text-[11px] font-medium text-text-2 mr-hover-fill transition-colors hover:text-foreground"
                    >
                      {transcriptCopied ? (
                        <Check className="h-3 w-3 text-primary-text" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>
                        {transcriptCopied
                          ? t('common.copied')
                          : t('common.copy')}
                      </span>
                    </button>
                  </div>

                  {transcriptExpanded ? (
                    <div className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-block p-2.5 text-[12.5px] leading-relaxed text-text-2">
                      {mergedTranscript}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* C. AI 纪要操作行（仅参与者/组织者/管理员可见） */}
              {canOperate ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={!hasMaterialForAi && !summary}
                      onClick={() => void handleLaunchAi()}
                      className={`inline-flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-opacity disabled:opacity-45 ${
                        hasMaterialForAi || summary
                          ? 'bg-ai-soft text-ai-text hover:opacity-85'
                          : 'bg-fill text-text-3'
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {summary
                          ? t('ai.regenerateBtn')
                          : t('ai.generateBtn')}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={refreshing}
                      aria-label={t('ai.refreshArtifacts')}
                      title={t('ai.refreshArtifacts')}
                      onClick={() => void handleManualRefresh()}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-canvas text-text-2 mr-hover-fill transition-colors hover:text-foreground disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>

                  {!hasMaterialForAi && !summary ? (
                    <p className="m-0 text-[11px] leading-relaxed text-text-3">
                      {t('ai.generateNeedMaterialHint')}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {/* 结构化 AI 纪要展示卡片 */}
              {summary ? (
                <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-canvas p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                      <Sparkles className="h-3.5 w-3.5 text-ai-text" />
                      <span>{t('ai.summaryTitle')}</span>
                    </div>
                  </div>

                  {/* 核心结论 */}
                  {decisions.length > 0 ? (
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-[12px] font-medium text-text-3">
                        {t('ai.decisionsTitle')}
                      </span>
                      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                        {decisions.map((decision, idx) => (
                          <li
                            key={`${idx}-${decision.slice(0, 16)}`}
                            className="flex items-start gap-2 text-[13px] leading-relaxed text-foreground"
                          >
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
                            <span className="min-w-0 flex-1 break-words">
                              {decision}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {/* 待定问题 */}
                  {openQuestions.length > 0 ? (
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <span className="text-[12px] font-medium text-warning-text">
                        {t('ai.openQuestionsTitle')}
                      </span>
                      <ul className="m-0 flex list-none flex-col gap-1.5 rounded-lg bg-warning-soft p-2.5">
                        {openQuestions.map((question, idx) => (
                          <li
                            key={`${idx}-${question.slice(0, 16)}`}
                            className="flex items-start gap-2 text-[12.5px] leading-relaxed text-warning-text"
                          >
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                            <span className="min-w-0 flex-1 break-words">
                              {question}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {/* 纪要正文（轻量安全 Markdown 渲染） */}
                  {summaryBody ? (
                    <div className="flex min-w-0 flex-col gap-1">
                      {hasStructuredLists ? (
                        <span className="text-[12px] font-medium text-text-3">
                          {t('ai.summaryBodyTitle')}
                        </span>
                      ) : null}
                      <SimpleMarkdown text={summaryBody} />
                    </div>
                  ) : null}

                  {/* 行动项清单 */}
                  {actionItems.length > 0 ? (
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-text-3">
                        <ListTodo className="h-3.5 w-3.5" />
                        {t('ai.actionItemsTitle')} ({actionItems.length})
                      </span>
                      <div className="flex min-w-0 flex-col gap-1.5">
                        {actionItems.map((item) => {
                          const ownerLabel =
                            item.ownerName ||
                            (item.ownerId
                              ? booking.attendeeNames[String(item.ownerId)] ||
                                t('common.userFallback', { id: item.ownerId })
                              : '')
                          const isConverting = convertingItemId === item.id

                          return (
                            <div
                              key={item.id}
                              className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg bg-block p-2.5"
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  className={`break-words text-[13px] font-medium leading-snug ${
                                    item.taskCreated
                                      ? 'text-text-3 line-through'
                                      : 'text-foreground'
                                  }`}
                                >
                                  {item.title}
                                </div>
                                {ownerLabel || item.dueDate ? (
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-3">
                                    {ownerLabel ? (
                                      <span>{ownerLabel}</span>
                                    ) : null}
                                    {item.dueDate ? (
                                      <span className="tabular-nums">
                                        {item.dueDate}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>

                              <div className="shrink-0">
                                {item.taskCreated ? (
                                  <span className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary-soft px-2.5 text-[11px] font-medium text-primary-text">
                                    <Check className="h-3 w-3" />
                                    {t('ai.taskCreatedTag')}
                                  </span>
                                ) : canOperate ? (
                                  <button
                                    type="button"
                                    disabled={isConverting}
                                    onClick={() =>
                                      void handleConvertActionItem(item)
                                    }
                                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-fill px-2.5 text-[11px] font-medium text-foreground mr-hover-fill transition-colors disabled:opacity-50"
                                  >
                                    {isConverting ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : null}
                                    {t('ai.toTaskBtn')}
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}

                  {/* 底部操作条：发给参会人 */}
                  {canOperate ? (
                    <div className="flex items-center justify-end border-t border-separator pt-2.5">
                      <button
                        type="button"
                        disabled={sharingSummary}
                        onClick={() => void handleShareSummary()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary-soft px-3 text-[12px] font-medium text-primary-text mr-hover-primary-soft transition-colors disabled:opacity-50"
                      >
                        {sharingSummary ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {sharingSummary
                            ? t('ai.sharingSummary')
                            : t('ai.shareSummaryBtn')}
                        </span>
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 非参与者且无任何产物时的轻提示 */}
              {!canOperate && !hasAnyArtifact ? (
                <p className="m-0 py-1 text-[12px] text-text-3">
                  {t('ai.emptyReadonly')}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}
