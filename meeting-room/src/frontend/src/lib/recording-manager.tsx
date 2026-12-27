import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import {
  ApiError,
  deleteBookingArtifactApi,
  finishRecordingApi,
  startRecordingApi,
  uploadRecordingChunkApi,
} from '#/lib/api'
import {
  toastError,
  toastSuccess,
  toastWarning,
  useUnsavedGuard,
} from '#/lib/dootask'
import { useT } from '#/lib/i18n'

const RECORDING_TIMESLICE_MS = 30_000

export type RecordingSessionStatus =
  | 'starting'
  | 'recording'
  | 'paused'
  | 'finishing'

export interface ActiveRecordingSession {
  bookingId: number
  bookingTitle: string
  artifactId: number | null
  status: RecordingSessionStatus
  elapsedSec: number
  savedChunks: number
}

export type OpenBookingHandler = (bookingId: number) => void | Promise<void>

export interface RecordingManagerContextValue {
  session: ActiveRecordingSession | null
  isRecording: boolean
  finishedVersionByBooking: Record<number, number>
  activeDetailBookingId: number | null
  setActiveDetailBookingId: (bookingId: number | null) => void
  registerOpenBookingHandler: (handler: OpenBookingHandler | null) => () => void
  openBooking: (bookingId: number) => Promise<boolean>
  start: (bookingId: number, bookingTitle: string) => Promise<boolean>
  pause: () => void
  resume: () => void
  stop: () => Promise<void>
}

export function formatDurationMMSS(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec))
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

function pickPreferredRecorderMimeType(): string {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return ''
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate
    }
  }
  return ''
}

const NOOP_CONTEXT: RecordingManagerContextValue = {
  session: null,
  isRecording: false,
  finishedVersionByBooking: {},
  activeDetailBookingId: null,
  setActiveDetailBookingId: () => {},
  registerOpenBookingHandler: () => () => {},
  openBooking: async () => false,
  start: async () => false,
  pause: () => {},
  resume: () => {},
  stop: async () => {},
}

const RecordingManagerContext =
  createContext<RecordingManagerContextValue>(NOOP_CONTEXT)

export function RecordingManagerProvider({
  children,
}: {
  children: ReactNode
}) {
  const t = useT()
  const tRef = useRef(t)
  tRef.current = t

  const [session, setSession] = useState<ActiveRecordingSession | null>(null)
  const sessionRef = useRef<ActiveRecordingSession | null>(null)
  const [finishedVersionByBooking, setFinishedVersionByBooking] = useState<
    Record<number, number>
  >({})
  const [activeDetailBookingId, setActiveDetailBookingId] = useState<
    number | null
  >(null)

  const openBookingHandlerRef = useRef<OpenBookingHandler | null>(null)
  const mountedRef = useRef(true)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const timerIntervalRef = useRef<number | null>(null)
  const seqRef = useRef(0)
  const uploadedChunksRef = useRef(0)
  const elapsedSecRef = useRef(0)
  const chunkQueueRef = useRef<Promise<void>>(Promise.resolve())

  const updateSession = useCallback(
    (
      updater:
        | ActiveRecordingSession
        | null
        | ((prev: ActiveRecordingSession | null) => ActiveRecordingSession | null),
    ) => {
      const next =
        typeof updater === 'function' ? updater(sessionRef.current) : updater
      sessionRef.current = next
      if (mountedRef.current) {
        setSession(next)
      }
    },
    [],
  )

  // 全局防误关窗口保护（抽屉关闭不中断录音，仅关闭整个应用窗口时提醒）
  useUnsavedGuard(session !== null, t('ai.recordingLeaveWarning'))

  const releaseMediaResources = useCallback(() => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
    const rec = mediaRecorderRef.current
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop()
      } catch {
        /* ignore */
      }
    }
    mediaRecorderRef.current = null
    const stream = mediaStreamRef.current
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop()
      }
      mediaStreamRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      releaseMediaResources()
    }
  }, [releaseMediaResources])

  const registerOpenBookingHandler = useCallback(
    (handler: OpenBookingHandler | null) => {
      openBookingHandlerRef.current = handler
      return () => {
        if (openBookingHandlerRef.current === handler) {
          openBookingHandlerRef.current = null
        }
      }
    },
    [],
  )

  const openBooking = useCallback(async (bookingId: number) => {
    const handler = openBookingHandlerRef.current
    if (!handler) return false
    await handler(bookingId)
    return true
  }, [])

  const start = useCallback(
    async (bookingId: number, bookingTitle: string): Promise<boolean> => {
      const current = sessionRef.current
      if (current) {
        if (current.bookingId === bookingId) return true
        void toastWarning(
          tRef.current('ai.recordingAnotherInProgress', {
            title: current.bookingTitle,
          }),
        )
        return false
      }

      if (
        typeof window === 'undefined' ||
        !window.isSecureContext ||
        !('mediaDevices' in navigator) ||
        typeof navigator.mediaDevices.getUserMedia !== 'function' ||
        typeof MediaRecorder === 'undefined'
      ) {
        void toastError(tRef.current('ai.micUnsupported'))
        return false
      }

      updateSession({
        bookingId,
        bookingTitle,
        artifactId: null,
        status: 'starting',
        elapsedSec: 0,
        savedChunks: 0,
      })

      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        updateSession(null)
        void toastError(tRef.current('ai.micPermissionDenied'))
        return false
      }

      const mimeType = pickPreferredRecorderMimeType()
      const chunkExt = mimeType.includes('mp4') ? 'm4a' : 'webm'

      let artifactId: number
      try {
        const res = await startRecordingApi(bookingId, {
          mimeType: mimeType || undefined,
        })
        artifactId = res.artifact.id
      } catch (err) {
        for (const track of stream.getTracks()) track.stop()
        updateSession(null)
        void toastError(
          err instanceof ApiError
            ? err.message
            : tRef.current('common.networkError'),
        )
        return false
      }

      let recorder: MediaRecorder
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream)
      } catch {
        for (const track of stream.getTracks()) track.stop()
        void deleteBookingArtifactApi(bookingId, artifactId).catch(() => {})
        updateSession(null)
        void toastError(tRef.current('ai.micUnsupported'))
        return false
      }

      mediaStreamRef.current = stream
      mediaRecorderRef.current = recorder
      seqRef.current = 0
      uploadedChunksRef.current = 0
      elapsedSecRef.current = 0
      chunkQueueRef.current = Promise.resolve()

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size <= 0) return
        const seq = ++seqRef.current
        const blob = event.data
        const dur = elapsedSecRef.current
        chunkQueueRef.current = chunkQueueRef.current.then(async () => {
          const buildForm = () => {
            const fd = new FormData()
            fd.append(
              'chunk',
              blob,
              `chunk_${String(seq).padStart(4, '0')}.${chunkExt}`,
            )
            fd.append('seq', String(seq))
            fd.append('durationSec', String(dur))
            return fd
          }
          try {
            await uploadRecordingChunkApi(bookingId, artifactId, buildForm())
            uploadedChunksRef.current += 1
            updateSession((prev) =>
              prev && prev.artifactId === artifactId
                ? { ...prev, savedChunks: uploadedChunksRef.current }
                : prev,
            )
          } catch {
            try {
              await uploadRecordingChunkApi(bookingId, artifactId, buildForm())
              uploadedChunksRef.current += 1
              updateSession((prev) =>
                prev && prev.artifactId === artifactId
                  ? { ...prev, savedChunks: uploadedChunksRef.current }
                  : prev,
              )
            } catch {
              if (mountedRef.current) {
                void toastWarning(tRef.current('ai.recordingChunkFailed'))
              }
            }
          }
        })
      }

      recorder.start(RECORDING_TIMESLICE_MS)
      updateSession({
        bookingId,
        bookingTitle,
        artifactId,
        status: 'recording',
        elapsedSec: 0,
        savedChunks: 0,
      })

      timerIntervalRef.current = window.setInterval(() => {
        const active = sessionRef.current
        if (active && active.status === 'recording') {
          elapsedSecRef.current += 1
          const nextSec = elapsedSecRef.current
          updateSession((prev) =>
            prev ? { ...prev, elapsedSec: nextSec } : prev,
          )
        }
      }, 1000)

      return true
    },
    [updateSession],
  )

  const pause = useCallback(() => {
    const rec = mediaRecorderRef.current
    const active = sessionRef.current
    if (!rec || !active || active.status !== 'recording') return
    if (rec.state === 'recording') {
      try {
        rec.pause()
        updateSession((prev) => (prev ? { ...prev, status: 'paused' } : prev))
      } catch {
        /* some browsers do not support pause */
      }
    }
  }, [updateSession])

  const resume = useCallback(() => {
    const rec = mediaRecorderRef.current
    const active = sessionRef.current
    if (!rec || !active || active.status !== 'paused') return
    if (rec.state === 'paused') {
      try {
        rec.resume()
        updateSession((prev) =>
          prev ? { ...prev, status: 'recording' } : prev,
        )
      } catch {
        /* ignore */
      }
    }
  }, [updateSession])

  const stop = useCallback(async () => {
    const active = sessionRef.current
    const rec = mediaRecorderRef.current
    if (!active || !active.artifactId || active.status === 'finishing') return

    const { bookingId, artifactId } = active
    updateSession((prev) => (prev ? { ...prev, status: 'finishing' } : prev))

    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }

    if (rec && rec.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        rec.addEventListener('stop', () => resolve(), { once: true })
        try {
          rec.stop()
        } catch {
          resolve()
        }
      })
    }

    mediaRecorderRef.current = null
    const stream = mediaStreamRef.current
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
      mediaStreamRef.current = null
    }

    // 等待全部进行中的分片（含 stop 触发的尾片）按序上传完成
    await chunkQueueRef.current

    const finalDuration = Math.max(1, elapsedSecRef.current)

    try {
      if (uploadedChunksRef.current === 0) {
        await deleteBookingArtifactApi(bookingId, artifactId).catch(() => {})
        void toastWarning(tRef.current('ai.recordingEmptyDiscarded'))
      } else {
        await finishRecordingApi(bookingId, artifactId, {
          durationSec: finalDuration,
          autoTranscribe: true,
        })
        void toastSuccess(tRef.current('ai.recordingSaved'))
      }
    } catch (err) {
      void toastError(
        err instanceof ApiError
          ? err.message
          : tRef.current('common.networkError'),
      )
    } finally {
      updateSession(null)
      if (mountedRef.current) {
        setFinishedVersionByBooking((prev) => ({
          ...prev,
          [bookingId]: (prev[bookingId] ?? 0) + 1,
        }))
      }
    }
  }, [updateSession])

  const value = useMemo<RecordingManagerContextValue>(
    () => ({
      session,
      isRecording: session !== null,
      finishedVersionByBooking,
      activeDetailBookingId,
      setActiveDetailBookingId,
      registerOpenBookingHandler,
      openBooking,
      start,
      pause,
      resume,
      stop,
    }),
    [
      session,
      finishedVersionByBooking,
      activeDetailBookingId,
      registerOpenBookingHandler,
      openBooking,
      start,
      pause,
      resume,
      stop,
    ],
  )

  return (
    <RecordingManagerContext.Provider value={value}>
      {children}
    </RecordingManagerContext.Provider>
  )
}

export function useRecordingManager(): RecordingManagerContextValue {
  return useContext(RecordingManagerContext)
}
