// 前端 API 客户端：统一前缀 /apps/meeting-room/api
// 每次常规请求携带 Authorization: Bearer <getAppToken()> 与 x-lang；
// 门口平板屏接口（displayApi）免登录，仅带 x-lang。
import { getAppLocale, translate } from '#/lib/i18n'
import type {
  ArtifactDTO,
  AuthUser,
  BookingArtifactsResponse,
  BookingContextResponse,
  BookingDTO,
  ConflictInfo,
  CreateBookingInput,
  CreateRoomInput,
  DisplayBookingDTO,
  GlobalSettings,
  PublicRoomDTO,
  PublicSettings,
  RoomDTO,
  SaveSummaryInput,
  ShareSummaryInput,
  ShareSummaryResponse,
  TranscribeInput,
  TranscribeResponse,
  UpdateBookingInput,
  UpdateRoomInput,
} from '#/lib/types'

export const BASE_PATH = '/apps/meeting-room'
export const API_BASE = `${BASE_PATH}/api`

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly conflict?: ConflictInfo
  readonly details?: unknown

  constructor(
    message: string,
    status: number,
    options?: { code?: string; conflict?: ConflictInfo; details?: unknown },
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = options?.code
    this.conflict = options?.conflict
    this.details = options?.details
  }
}

/** 动态获取 DooTask 应用令牌（SDK 自动缓存与续期）；脱离宿主或 SSR 返回 null */
async function getAppTokenSafe(): Promise<string | null> {
  if (typeof window === 'undefined') return null
  try {
    const tools = await import('@dootask/tools')
    if (!(await tools.isHosted())) return null
    const token = await tools.getAppToken()
    return token || null
  } catch {
    return null
  }
}

type ApiInit = RequestInit & { json?: unknown }

async function requestJson<T>(
  path: string,
  init: ApiInit | undefined,
  withAuth: boolean,
): Promise<T> {
  const headers: Record<string, string> = {
    'x-lang': getAppLocale(),
  }

  if (withAuth) {
    const token = await getAppTokenSafe()
    if (token) {
      headers.authorization = `Bearer ${token}`
    }
  }

  let body = init?.body
  if (init?.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(init.json)
  }

  if (init?.headers) {
    const extra = new Headers(init.headers)
    extra.forEach((value, key) => {
      headers[key] = value
    })
  }

  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      body,
    })
  } catch {
    throw new ApiError(translate(getAppLocale(), 'common.networkError'), 0, {
      code: 'NETWORK_ERROR',
    })
  }

  let payload: Record<string, unknown> | null = null
  try {
    payload = (await res.json()) as Record<string, unknown>
  } catch {
    payload = null
  }

  if (!res.ok) {
    const msg =
      typeof payload?.error === 'string' && payload.error
        ? payload.error
        : res.status === 401
          ? translate(getAppLocale(), 'common.unauthorized')
          : translate(getAppLocale(), 'common.requestFailed', {
              status: res.status,
            })
    throw new ApiError(msg, res.status, {
      code: typeof payload?.code === 'string' ? payload.code : undefined,
      conflict: payload?.conflict as ConflictInfo | undefined,
      details: payload?.details,
    })
  }

  return payload as T
}

/** 常规需要登录态的业务请求（自动附加 Authorization: Bearer + x-lang） */
export function api<T = unknown>(path: string, init?: ApiInit): Promise<T> {
  return requestJson<T>(path, init, true)
}

/** 门口平板屏免登录请求（不依赖 DooTask 令牌，仅带 x-lang） */
export function displayApi<T = unknown>(
  path: string,
  init?: ApiInit,
): Promise<T> {
  return requestJson<T>(path, init, false)
}

// ---- Typed API helpers ----

export interface MeResponse {
  user: AuthUser
  settings: PublicSettings
  version: string
}

export function fetchMe(): Promise<MeResponse> {
  return api<MeResponse>('/me')
}

export function fetchSettings(): Promise<{ settings: GlobalSettings }> {
  return api<{ settings: GlobalSettings }>('/settings')
}

export function patchSettings(
  patch: Partial<GlobalSettings>,
): Promise<{ settings: GlobalSettings }> {
  return api<{ settings: GlobalSettings }>('/settings', {
    method: 'PATCH',
    json: patch,
  })
}

export function fetchRooms(options?: {
  includeDisabled?: boolean
}): Promise<{ items: Array<RoomDTO> }> {
  const sp = new URLSearchParams()
  if (options?.includeDisabled) sp.set('includeDisabled', '1')
  const qs = sp.toString()
  return api<{ items: Array<RoomDTO> }>(`/rooms${qs ? `?${qs}` : ''}`)
}

export function createRoomApi(
  input: CreateRoomInput,
): Promise<{ item: RoomDTO }> {
  return api<{ item: RoomDTO }>('/rooms', { method: 'POST', json: input })
}

export function updateRoomApi(
  id: number,
  patch: UpdateRoomInput,
): Promise<{ item: RoomDTO }> {
  return api<{ item: RoomDTO }>(`/rooms/${id}`, {
    method: 'PATCH',
    json: patch,
  })
}

export function deleteRoomApi(id: number): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/rooms/${id}`, { method: 'DELETE' })
}

export function fetchBookings(params: {
  date?: string
  tzOffset?: number
  fromMs?: number
  toMs?: number
  roomId?: number
  mine?: boolean
  includeCancelled?: boolean
}): Promise<{ items: Array<BookingDTO> }> {
  const sp = new URLSearchParams()
  if (params.date) sp.set('date', params.date)
  if (params.tzOffset !== undefined) sp.set('tzOffset', String(params.tzOffset))
  if (params.fromMs !== undefined) sp.set('fromMs', String(params.fromMs))
  if (params.toMs !== undefined) sp.set('toMs', String(params.toMs))
  if (params.roomId !== undefined) sp.set('roomId', String(params.roomId))
  if (params.mine) sp.set('mine', '1')
  if (params.includeCancelled) sp.set('includeCancelled', '1')
  const qs = sp.toString()
  return api<{ items: Array<BookingDTO> }>(`/bookings${qs ? `?${qs}` : ''}`)
}

export function fetchBookingDetail(
  id: number,
): Promise<{ item: BookingDTO; artifacts: Array<ArtifactDTO> }> {
  return api<{ item: BookingDTO; artifacts: Array<ArtifactDTO> }>(
    `/bookings/${id}`,
  )
}

export function createBookingApi(input: CreateBookingInput): Promise<{
  item: BookingDTO
  items: Array<BookingDTO>
  skippedDates: Array<string>
}> {
  return api<{
    item: BookingDTO
    items: Array<BookingDTO>
    skippedDates: Array<string>
  }>('/bookings', { method: 'POST', json: input })
}

export function updateBookingApi(
  id: number,
  patch: UpdateBookingInput,
): Promise<{ item: BookingDTO }> {
  return api<{ item: BookingDTO }>(`/bookings/${id}`, {
    method: 'PATCH',
    json: patch,
  })
}

export function cancelBookingApi(
  id: number,
  scope: 'single' | 'series' = 'single',
): Promise<{ item: BookingDTO; cancelledIds: Array<number> }> {
  return api<{ item: BookingDTO; cancelledIds: Array<number> }>(
    `/bookings/${id}/cancel`,
    { method: 'POST', json: { scope } },
  )
}

export function endBookingEarlyApi(id: number): Promise<{ item: BookingDTO }> {
  return api<{ item: BookingDTO }>(`/bookings/${id}/end-early`, {
    method: 'POST',
  })
}

export function checkinBookingApi(id: number): Promise<{ item: BookingDTO }> {
  return api<{ item: BookingDTO }>(`/bookings/${id}/checkin`, {
    method: 'POST',
  })
}

// ---- Display Tablet API ----

export interface DisplayStateResponse {
  room: PublicRoomDTO
  nowMs: number
  currentBooking: DisplayBookingDTO | null
  nextBooking: DisplayBookingDTO | null
  todayBookings: Array<DisplayBookingDTO>
  settings: {
    autoReleaseEnabled: boolean
    autoReleaseMinutes: number
  }
}

export function fetchDisplayState(
  token: string,
  tzOffset?: number,
): Promise<DisplayStateResponse> {
  const sp = new URLSearchParams()
  if (tzOffset !== undefined) sp.set('tzOffset', String(tzOffset))
  const qs = sp.toString()
  return displayApi<DisplayStateResponse>(
    `/display/${encodeURIComponent(token)}${qs ? `?${qs}` : ''}`,
  )
}

export function displayQuickBook(
  token: string,
  input: { durationMinutes: 15 | 30 | 45 | 60; title?: string },
): Promise<{ item: DisplayBookingDTO }> {
  return displayApi<{ item: DisplayBookingDTO }>(
    `/display/${encodeURIComponent(token)}/quick-book`,
    { method: 'POST', json: input },
  )
}

export function displayCheckin(
  token: string,
): Promise<{ item: DisplayBookingDTO }> {
  return displayApi<{ item: DisplayBookingDTO }>(
    `/display/${encodeURIComponent(token)}/checkin`,
    { method: 'POST' },
  )
}

export function displayEndEarly(
  token: string,
): Promise<{ item: DisplayBookingDTO }> {
  return displayApi<{ item: DisplayBookingDTO }>(
    `/display/${encodeURIComponent(token)}/end-early`,
    { method: 'POST' },
  )
}

// ---- Meeting Recording, Transcription & Summary API (v0.2.0) ----

export function fetchBookingArtifacts(
  bookingId: number,
): Promise<BookingArtifactsResponse> {
  return api<BookingArtifactsResponse>(`/bookings/${bookingId}/artifacts`)
}

export function startRecordingApi(
  bookingId: number,
  input?: { title?: string; mimeType?: string },
): Promise<{ artifact: ArtifactDTO }> {
  return api<{ artifact: ArtifactDTO }>(
    `/bookings/${bookingId}/recordings/start`,
    { method: 'POST', json: input ?? {} },
  )
}

export function uploadRecordingChunkApi(
  bookingId: number,
  artifactId: number,
  formData: FormData,
): Promise<{ artifact: ArtifactDTO; seq: number; chunksCount: number }> {
  return api<{ artifact: ArtifactDTO; seq: number; chunksCount: number }>(
    `/bookings/${bookingId}/recordings/${artifactId}/chunks`,
    { method: 'POST', body: formData },
  )
}

export function finishRecordingApi(
  bookingId: number,
  artifactId: number,
  input?: { durationSec?: number; autoTranscribe?: boolean },
): Promise<{ artifact: ArtifactDTO }> {
  return api<{ artifact: ArtifactDTO }>(
    `/bookings/${bookingId}/recordings/${artifactId}/finish`,
    { method: 'POST', json: input ?? {} },
  )
}

export function uploadRecordingFileApi(
  bookingId: number,
  formData: FormData,
): Promise<{ artifact: ArtifactDTO }> {
  return api<{ artifact: ArtifactDTO }>(
    `/bookings/${bookingId}/recordings/upload`,
    { method: 'POST', body: formData },
  )
}

export async function getRecordingAudioUrl(
  bookingId: number,
  artifactId: number,
): Promise<string> {
  const base = `${API_BASE}/bookings/${bookingId}/recordings/${artifactId}/audio`
  const token = await getAppTokenSafe()
  return token ? `${base}?token=${encodeURIComponent(token)}` : base
}

export function transcribeBookingApi(
  bookingId: number,
  input?: TranscribeInput,
): Promise<TranscribeResponse> {
  return api<TranscribeResponse>(`/bookings/${bookingId}/transcribe`, {
    method: 'POST',
    json: input ?? {},
  })
}

export function saveBookingNotesApi(
  bookingId: number,
  content: string,
): Promise<{ notes: ArtifactDTO }> {
  return api<{ notes: ArtifactDTO }>(`/bookings/${bookingId}/notes`, {
    method: 'PUT',
    json: { content },
  })
}

export function fetchBookingContextApi(
  bookingId: number,
): Promise<BookingContextResponse> {
  return api<BookingContextResponse>(`/bookings/${bookingId}/context`)
}

export function saveBookingSummaryApi(
  bookingId: number,
  input: SaveSummaryInput,
): Promise<{ summary: ArtifactDTO }> {
  return api<{ summary: ArtifactDTO }>(`/bookings/${bookingId}/summary`, {
    method: 'POST',
    json: input,
  })
}

export function patchSummaryActionItemApi(
  bookingId: number,
  itemId: string,
  input: { taskCreated: boolean; taskId?: number },
): Promise<{ summary: ArtifactDTO }> {
  return api<{ summary: ArtifactDTO }>(
    `/bookings/${bookingId}/summary/action-items/${encodeURIComponent(itemId)}`,
    { method: 'PATCH', json: input },
  )
}

export function shareBookingSummaryApi(
  bookingId: number,
  input?: ShareSummaryInput,
): Promise<ShareSummaryResponse> {
  return api<ShareSummaryResponse>(`/bookings/${bookingId}/summary/share`, {
    method: 'POST',
    json: input ?? {},
  })
}

export function deleteBookingArtifactApi(
  bookingId: number,
  artifactId: number,
): Promise<{ deleted: boolean }> {
  return api<{ deleted: boolean }>(
    `/bookings/${bookingId}/artifacts/${artifactId}`,
    { method: 'DELETE' },
  )
}
