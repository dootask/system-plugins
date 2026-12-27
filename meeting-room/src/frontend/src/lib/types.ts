export interface AuthUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  isAdmin: boolean
}

export interface UserLite {
  userid: number
  nickname: string
  email?: string
  avatar?: string
}

export interface PublicSettings {
  autoReleaseEnabled: boolean
  autoReleaseMinutes: number
  maxDurationMinutes: number
  maxAdvanceDays: number
}

export type GlobalSettings = PublicSettings

export interface RoomDTO {
  id: number
  name: string
  floor: string
  capacity: number
  tags: Array<string>
  description: string
  imageUrl: string
  openStart: string
  openEnd: string
  enabled: boolean
  sortOrder: number
  displayToken?: string
  createdBy: number
  createdAt: number
  updatedAt: number
}

export type PublicRoomDTO = Omit<RoomDTO, 'displayToken'>

export type BookingStatus =
  | 'confirmed'
  | 'cancelled'
  | 'ended_early'
  | 'auto_released'

export type BookingSource = 'app' | 'display' | 'ai'

export type RepeatMode = 'none' | 'workdays' | 'weekly'

export interface BookingDTO {
  id: number
  roomId: number
  roomName?: string
  roomFloor?: string
  seriesId: string | null
  title: string
  startMs: number
  endMs: number
  organizerId: number
  organizerName: string
  attendeeIds: Array<number>
  attendeeNames: Record<string, string>
  agenda: string
  isPrivate: boolean
  masked: boolean
  remindMinutes: number
  remindedAt: number | null
  withVideo: boolean
  meetingUrl: string
  status: BookingStatus
  checkedInAt: number | null
  checkedInBy: number | null
  source: BookingSource
  createdAt: number
  updatedAt: number
}

export interface DisplayBookingDTO {
  id: number
  roomId: number
  title: string
  startMs: number
  endMs: number
  organizerId: number
  organizerName: string
  isPrivate: boolean
  masked: boolean
  status: BookingStatus
  checkedInAt: number | null
  source: BookingSource
}

export type ArtifactKind = 'recording' | 'transcript' | 'notes' | 'summary'

export type ArtifactStatus =
  | 'recording'
  | 'uploaded'
  | 'transcribing'
  | 'ready'
  | 'failed'

export interface ActionItemInput {
  id?: string
  title: string
  ownerName?: string
  ownerId?: number
  dueDate?: string
  taskCreated?: boolean
  taskId?: number
}

export interface ActionItemDTO {
  id: string
  title: string
  ownerName?: string
  ownerId?: number
  dueDate?: string
  taskCreated: boolean
  taskId?: number
}

export interface ArtifactMeta {
  title?: string
  filename?: string
  originalName?: string
  ext?: string
  merged?: boolean
  chunks?: Array<string>
  recordingId?: number
  language?: string
  completedSegments?: Record<string, string>
  totalSegments?: number
  segmentDurationSec?: number
  decisions?: Array<string>
  openQuestions?: Array<string>
  [key: string]: unknown
}

export interface ArtifactDTO {
  id: number
  bookingId: number
  kind: ArtifactKind
  content: string
  audioUrl: string
  actionItems: Array<ActionItemDTO>
  status: ArtifactStatus
  errorMsg: string
  durationSec: number
  mimeType: string
  fileSize: number
  meta: ArtifactMeta
  decisions?: Array<string>
  openQuestions?: Array<string>
  createdBy: number
  createdAt: number
  updatedAt: number
}

export interface AiCapabilitiesDTO {
  aiInstalled: boolean
  voiceConfigured: boolean
  maxAudioBytes: number
  /** 主程序尚未提供插件语音转写接口（404），需升级主程序 */
  hostUpgradeRequired?: boolean
}

export type TranscriptionStatus =
  | 'none'
  | 'recording'
  | 'pending'
  | 'transcribing'
  | 'ready'
  | 'partial_failed'
  | 'failed'

export interface BookingArtifactsResponse {
  capabilities: AiCapabilitiesDTO
  recordings: Array<ArtifactDTO>
  transcripts: Array<ArtifactDTO>
  notes: ArtifactDTO | null
  summary: ArtifactDTO | null
  transcriptionStatus: TranscriptionStatus
}

export interface BookingContextResponse {
  booking: BookingDTO
  room: PublicRoomDTO | null
  recordings: Array<ArtifactDTO>
  transcripts: Array<ArtifactDTO>
  transcriptText: string
  notes: ArtifactDTO | null
  summary: ArtifactDTO | null
  transcriptionStatus: TranscriptionStatus
}

export interface SaveSummaryInput {
  summaryMarkdown: string
  decisions?: Array<string>
  openQuestions?: Array<string>
  actionItems?: Array<ActionItemInput>
}

export interface TranscribeInput {
  artifactId?: number
  language?: string
  waitSeconds?: number
}

export interface TranscribeResponse {
  queuedIds: Array<number>
  status: TranscriptionStatus
  recordings: Array<ArtifactDTO>
  transcriptText: string
}

export interface ShareSummaryInput {
  includeAttendees?: boolean
  extraUserIds?: Array<number>
}

export interface ShareSummaryResponse {
  sentCount: number
  recipients: Array<number>
}

export interface ConflictInfo {
  id: number
  title: string
  startMs: number
  endMs: number
  organizerName: string
  isPrivate: boolean
}

export interface CreateRoomInput {
  name: string
  floor?: string
  capacity?: number
  tags?: Array<string>
  description?: string
  imageUrl?: string
  openStart?: string
  openEnd?: string
  enabled?: boolean
  sortOrder?: number
}

export interface UpdateRoomInput {
  name?: string
  floor?: string
  capacity?: number
  tags?: Array<string>
  description?: string
  imageUrl?: string
  openStart?: string
  openEnd?: string
  enabled?: boolean
  sortOrder?: number
  regenerateDisplayToken?: boolean
}

export interface CreateBookingInput {
  roomId: number
  title: string
  startMs: number
  endMs: number
  attendeeIds?: Array<number>
  attendeeNames?: Record<string, string>
  agenda?: string
  isPrivate?: boolean
  remindMinutes?: number
  withVideo?: boolean
  meetingUrl?: string
  repeat?: RepeatMode
  repeatCount?: number
  skipConflicts?: boolean
  source?: BookingSource
  tzOffset?: number
}

export interface UpdateBookingInput {
  roomId?: number
  title?: string
  startMs?: number
  endMs?: number
  attendeeIds?: Array<number>
  attendeeNames?: Record<string, string>
  agenda?: string
  isPrivate?: boolean
  remindMinutes?: number
  withVideo?: boolean
  meetingUrl?: string
  tzOffset?: number
}
