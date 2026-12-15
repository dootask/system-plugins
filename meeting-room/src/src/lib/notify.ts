import { notifyUser } from '#/lib/dootask-server'
import { formatLocalDate, formatLocalTime } from '#/lib/time'
import type { ActionItemDTO, AuthUser, BookingDTO, RoomDTO } from '#/lib/types'

/** 构造 DooTask 聊天卡片内的 open-micro-app 按钮，点击直达预约详情页（menu key = detail）。 */
export function buildDetailCard(bookingId: number, label = '查看预约详情'): string {
  const query = JSON.stringify({ id: bookingId })
  return `> <div class="open-micro-app" data-app-id="meeting-room" data-app-key="detail" data-app-query='${query}'>${label}</div>`
}

function formatSlot(startMs: number, endMs: number): string {
  return `${formatLocalDate(startMs)} ${formatLocalTime(startMs)}–${formatLocalTime(endMs)}`
}

function formatRoomLabel(room?: { name?: string; floor?: string } | null): string {
  if (!room?.name) return '会议室'
  return room.floor ? `${room.name}（${room.floor}）` : room.name
}

async function sendToUsers(
  userIds: Array<number>,
  text: string,
  operatorToken: string | null,
): Promise<number> {
  const unique = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (unique.length === 0) return 0
  let sent = 0
  await Promise.all(
    unique.map(async (uid) => {
      try {
        const ok = await notifyUser(uid, text, operatorToken)
        if (ok) sent += 1
      } catch (e) {
        console.error('[meeting-room] sendToUsers error:', (e as Error).message)
      }
    }),
  )
  return sent
}

/** 新建预约通知：通知参会人；若为 AI 代订，同时通知发起人。 */
export async function notifyBookingCreated(
  bookings: Array<BookingDTO>,
  room: Pick<RoomDTO, 'name' | 'floor'>,
  actor: AuthUser,
  operatorToken: string | null,
): Promise<number> {
  if (bookings.length === 0) return 0
  const first = bookings[0]

  const recipients = new Set<number>(first.attendeeIds)
  if (first.source === 'ai') {
    recipients.add(first.organizerId)
  } else {
    recipients.delete(actor.userid)
  }
  if (recipients.size === 0) return 0

  const repeatSuffix =
    bookings.length > 1 ? `\n- **重复场次**：共 ${bookings.length} 场` : ''
  const videoLine = first.withVideo
    ? `\n- **视频会议**：${first.meetingUrl || '已开启混合视频会议'}`
    : ''
  const text = [
    `### 📅 会议室预订通知`,
    `- **主题**：${first.title}`,
    `- **会议室**：${formatRoomLabel(room)}`,
    `- **时间**：${formatSlot(first.startMs, first.endMs)}`,
    `- **发起人**：${first.organizerName || actor.nickname}`,
  ].join('\n') +
    repeatSuffix +
    videoLine +
    `\n\n${buildDetailCard(first.id)}`

  return sendToUsers([...recipients], text, operatorToken)
}

/** 变更预约通知：通知所有相关参会人（含原参会人）及非操作人的发起人。 */
export async function notifyBookingUpdated(
  booking: BookingDTO,
  room: Pick<RoomDTO, 'name' | 'floor'>,
  actor: AuthUser,
  previousAttendeeIds: Array<number>,
  operatorToken: string | null,
): Promise<number> {
  const recipients = new Set<number>([
    ...booking.attendeeIds,
    ...previousAttendeeIds,
  ])
  if (booking.organizerId !== actor.userid) {
    recipients.add(booking.organizerId)
  }
  recipients.delete(actor.userid)
  if (recipients.size === 0) return 0

  const text =
    [
      `### ✏️ 会议室预约已变更`,
      `- **主题**：${booking.title}`,
      `- **会议室**：${formatRoomLabel(room)}`,
      `- **最新时间**：${formatSlot(booking.startMs, booking.endMs)}`,
      `- **变更人**：${actor.nickname}`,
    ].join('\n') + `\n\n${buildDetailCard(booking.id)}`

  return sendToUsers([...recipients], text, operatorToken)
}

/** 取消预约通知：通知参会人及非操作人的发起人。 */
export async function notifyBookingCancelled(
  booking: BookingDTO,
  cancelledCount: number,
  room: Pick<RoomDTO, 'name' | 'floor'> | null,
  actor: AuthUser,
  operatorToken: string | null,
): Promise<number> {
  const recipients = new Set<number>(booking.attendeeIds)
  if (booking.organizerId !== actor.userid) {
    recipients.add(booking.organizerId)
  }
  recipients.delete(actor.userid)
  if (recipients.size === 0) return 0

  const scopeLine =
    cancelledCount > 1 ? `\n- **取消范围**：本次及后续共 ${cancelledCount} 场` : ''
  const text =
    [
      `### ❌ 会议室预约已取消`,
      `- **主题**：${booking.title}`,
      `- **会议室**：${formatRoomLabel(room ?? { name: booking.roomName, floor: booking.roomFloor })}`,
      `- **原定时间**：${formatSlot(booking.startMs, booking.endMs)}`,
      `- **操作人**：${actor.nickname}`,
    ].join('\n') +
    scopeLine +
    `\n\n${buildDetailCard(booking.id, '查看记录')}`

  return sendToUsers([...recipients], text, operatorToken)
}

/** 会前提醒通知（定时任务触发）：通知发起人与所有参会人。 */
export async function notifyBookingReminder(params: {
  bookingId: number
  title: string
  roomName: string
  roomFloor?: string
  startMs: number
  endMs: number
  remindMinutes: number
  organizerId: number
  attendeeIds: Array<number>
  withVideo: boolean
  meetingUrl: string
}): Promise<number> {
  const recipients = new Set<number>([
    params.organizerId,
    ...params.attendeeIds,
  ])
  if (recipients.size === 0) return 0

  const videoLine = params.withVideo
    ? `\n- **视频会议**：${params.meetingUrl || '已开启混合视频会议'}`
    : ''
  const text =
    [
      `### ⏰ 会议即将开始（约 ${params.remindMinutes} 分钟后）`,
      `- **主题**：${params.title}`,
      `- **会议室**：${formatRoomLabel({ name: params.roomName, floor: params.roomFloor })}`,
      `- **时间**：${formatSlot(params.startMs, params.endMs)}`,
    ].join('\n') +
    videoLine +
    `\n\n${buildDetailCard(params.bookingId)}`

  return sendToUsers([...recipients], text, null)
}

/** 防占坑自动释放通知（定时任务触发）：通知发起人会议室已释放。 */
export async function notifyBookingAutoReleased(params: {
  bookingId: number
  title: string
  roomName: string
  roomFloor?: string
  startMs: number
  endMs: number
  autoReleaseMinutes: number
  organizerId: number
}): Promise<number> {
  if (!params.organizerId || params.organizerId <= 0) return 0

  const text =
    [
      `### 🔓 会议室已超时自动释放`,
      `- **主题**：${params.title}`,
      `- **会议室**：${formatRoomLabel({ name: params.roomName, floor: params.roomFloor })}`,
      `- **原定时间**：${formatSlot(params.startMs, params.endMs)}`,
      `- **原因**：开会超过 ${params.autoReleaseMinutes} 分钟未签到，系统已释放该会议室供他人预订`,
    ].join('\n') + `\n\n${buildDetailCard(params.bookingId, '查看详情')}`

  return sendToUsers([params.organizerId], text, null)
}

/** 语音转写完成通知：通知录音发起人查看转写文稿与生成 AI 纪要。 */
export async function notifyTranscriptionReady(params: {
  bookingId: number
  title: string
  roomName?: string
  roomFloor?: string
  startMs: number
  endMs: number
  recipientUserId: number
  recordingTitle?: string
  transcriptPreview?: string
  operatorToken?: string | null
}): Promise<number> {
  if (!params.recipientUserId || params.recipientUserId <= 0) return 0

  const preview = (params.transcriptPreview ?? '').trim().slice(0, 120)
  const lines = [
    `### 🎙️ 会议录音转写已完成`,
    `- **会议主题**：${params.title}`,
    `- **会议室**：${formatRoomLabel({ name: params.roomName, floor: params.roomFloor })}`,
    `- **时间**：${formatSlot(params.startMs, params.endMs)}`,
  ]
  if (params.recordingTitle) {
    lines.push(`- **录音名称**：${params.recordingTitle}`)
  }
  if (preview) {
    lines.push(
      `- **转写摘要**：${preview}${preview.length >= 120 ? '…' : ''}`,
    )
  }

  const text = `${lines.join('\n')}\n\n${buildDetailCard(params.bookingId, '查看转写与纪要')}`
  return sendToUsers([params.recipientUserId], text, params.operatorToken ?? null)
}

/** 分享结构化会议纪要卡片：发给参会人与指定收件人。 */
export async function notifyMeetingSummaryShared(params: {
  bookingId: number
  title: string
  roomName?: string
  roomFloor?: string
  startMs: number
  endMs: number
  summaryMarkdown: string
  decisions: Array<string>
  openQuestions: Array<string>
  actionItems: Array<ActionItemDTO>
  recipients: Array<number>
  operatorToken?: string | null
}): Promise<number> {
  const unique = [
    ...new Set(params.recipients.filter((id) => Number.isInteger(id) && id > 0)),
  ]
  if (unique.length === 0) return 0

  const sections: Array<string> = [
    `### 📝 会议纪要：${params.title}`,
    `- **会议室**：${formatRoomLabel({ name: params.roomName, floor: params.roomFloor })}`,
    `- **时间**：${formatSlot(params.startMs, params.endMs)}`,
  ]

  const bodyMd = params.summaryMarkdown.trim()
  if (bodyMd) {
    const trimmed =
      bodyMd.length > 3000 ? `${bodyMd.slice(0, 3000)}\n…` : bodyMd
    sections.push('', trimmed)
  }

  if (params.decisions.length > 0) {
    sections.push(
      '',
      '#### 关键结论',
      ...params.decisions.map((d) => `- ${d}`),
    )
  }

  if (params.actionItems.length > 0) {
    sections.push(
      '',
      '#### 待办行动项',
      ...params.actionItems.map((item) => {
        const metaParts: Array<string> = []
        if (item.ownerName) metaParts.push(`负责人：${item.ownerName}`)
        if (item.dueDate) metaParts.push(`截止：${item.dueDate}`)
        const suffix = metaParts.length > 0 ? `（${metaParts.join('，')}）` : ''
        return `- ${item.title}${suffix}`
      }),
    )
  }

  if (params.openQuestions.length > 0) {
    sections.push(
      '',
      '#### 待确认问题',
      ...params.openQuestions.map((q) => `- ${q}`),
    )
  }

  sections.push('', buildDetailCard(params.bookingId, '查看会议纪要'))
  const text = sections.join('\n')

  return sendToUsers(unique, text, params.operatorToken ?? null)
}
