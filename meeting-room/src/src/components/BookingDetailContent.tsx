import { useState } from 'react'
import {
  Check,
  ExternalLink,
  Lock,
  Pencil,
  Repeat,
  Video,
} from 'lucide-react'
import { SeriesCancelModal } from '#/components/ConfirmDialog'
import { MeetingAiPanel } from '#/components/MeetingAiPanel'
import { UserAvatar } from '#/components/UserAvatar'
import {
  ApiError,
  cancelBookingApi,
  checkinBookingApi,
  endBookingEarlyApi,
} from '#/lib/api'
import {
  formatBookingTimeLine,
  formatHHMM,
} from '#/lib/client-time'
import {
  confirmDialog,
  openUserCard,
  previewImages,
  startVideoMeeting,
  toastError,
  toastSuccess,
} from '#/lib/dootask'
import { useLocale, useT } from '#/lib/i18n'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RoomDTO,
} from '#/lib/types'

export interface BookingDetailActionsProps {
  booking: BookingDTO
  room?: RoomDTO
  currentUser: AuthUser | null
  settings: PublicSettings
  nowMs?: number
  onChanged: (updated?: BookingDTO) => void
  onEdit?: (booking: BookingDTO) => void
  onClose?: () => void
}

export function getBookingPermissions(
  booking: BookingDTO,
  currentUser: AuthUser | null,
  nowMs: number,
) {
  const isOwnerOrAdmin = Boolean(
    currentUser &&
      (currentUser.isAdmin || booking.organizerId === currentUser.userid),
  )
  const isParticipant = Boolean(
    currentUser &&
      (isOwnerOrAdmin || booking.attendeeIds.includes(currentUser.userid)),
  )
  const isConfirmed = booking.status === 'confirmed'
  const isLive = isConfirmed && booking.startMs <= nowMs && booking.endMs > nowMs
  const isUpcoming = isConfirmed && booking.startMs > nowMs
  const isFinished = isConfirmed && booking.endMs <= nowMs
  const canCheckin =
    isConfirmed &&
    !booking.checkedInAt &&
    isParticipant &&
    nowMs >= booking.startMs - 15 * 60_000 &&
    nowMs < booking.endMs
  const canEndEarly = isLive && isOwnerOrAdmin
  const canEdit = isConfirmed && booking.endMs > nowMs && isOwnerOrAdmin
  const canCancel = isConfirmed && isOwnerOrAdmin

  return {
    isOwnerOrAdmin,
    isParticipant,
    isConfirmed,
    isLive,
    isUpcoming,
    isFinished,
    canCheckin,
    canEndEarly,
    canEdit,
    canCancel,
  }
}

export function BookingDetailBody({
  booking,
  room,
  currentUser,
  settings,
  nowMs = Date.now(),
}: {
  booking: BookingDTO
  room?: RoomDTO
  currentUser: AuthUser | null
  settings: PublicSettings
  nowMs?: number
}) {
  const t = useT()
  const locale = useLocale()

  const perms = getBookingPermissions(booking, currentUser, nowMs)
  const displayTitle = booking.masked
    ? t('booking.privateTitle')
    : booking.title

  const statusTag = (() => {
    if (booking.status === 'cancelled') {
      return { cls: 'bg-danger-soft text-danger-text', label: t('booking.status.cancelled') }
    }
    if (booking.status === 'ended_early') {
      return { cls: 'bg-fill text-text-2', label: t('booking.status.ended_early') }
    }
    if (booking.status === 'auto_released') {
      return { cls: 'bg-warning-soft text-warning-text', label: t('booking.status.auto_released') }
    }
    if (perms.isLive) {
      return { cls: 'bg-primary-soft text-primary-text', label: t('booking.status.live') }
    }
    if (perms.isFinished) {
      return { cls: 'bg-fill text-text-3', label: t('booking.status.finished') }
    }
    return { cls: 'bg-fill text-text-2', label: t('booking.status.upcoming') }
  })()

  const roomLabel = room
    ? `${room.name}${room.floor || room.capacity ? ` (${[room.floor, t('common.people', { n: room.capacity }), ...room.tags].filter(Boolean).join(' · ')})` : ''}`
    : booking.roomName
      ? `${booking.roomName}${booking.roomFloor ? ` (${booking.roomFloor})` : ''}`
      : `#${booking.roomId}`

  const handleVideoClick = async () => {
    if (booking.meetingUrl) {
      window.open(booking.meetingUrl, '_blank', 'noopener,noreferrer')
      return
    }
    await startVideoMeeting({
      name: displayTitle,
      userids: booking.attendeeIds,
    })
  }

  return (
    <div className="flex flex-col">
      {/* 状态标签行 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${statusTag.cls}`}
        >
          {statusTag.label}
        </span>
        {booking.checkedInAt ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-0.5 text-[11px] font-medium text-primary-text">
            <Check className="h-3 w-3" />
            {t('booking.checkedInTag')}
          </span>
        ) : null}
        {booking.isPrivate ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-fill px-2.5 py-0.5 text-[11px] font-medium text-text-2">
            <Lock className="h-3 w-3" />
            {t('booking.privateTag')}
          </span>
        ) : null}
        {booking.seriesId ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-fill px-2.5 py-0.5 text-[11px] font-medium text-text-2">
            <Repeat className="h-3 w-3" />
            {t('booking.seriesTag')}
          </span>
        ) : null}
        {booking.withVideo ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-info-soft px-2.5 py-0.5 text-[11px] font-medium text-info-text">
            <Video className="h-3 w-3" />
            {t('booking.videoTag')}
          </span>
        ) : null}
      </div>

      {/* 标题 */}
      <h3 className="mt-2.5 mb-3.5 text-[20px] font-semibold leading-snug text-foreground">
        {displayTitle}
      </h3>

      {/* 防占坑签到提醒条 */}
      {settings.autoReleaseEnabled && perms.canCheckin ? (
        <div className="mb-3 rounded-xl bg-warning-soft px-3.5 py-2.5 text-[12px] text-warning-text">
          {t('detail.checkinAutoReleaseHint', {
            min: settings.autoReleaseMinutes,
          })}
        </div>
      ) : null}

      {/* 核心元数据色块卡 */}
      <div className="flex flex-col gap-2.5 rounded-2xl bg-block p-4">
        <div className="flex items-start gap-3 text-[13px]">
          <span className="w-[58px] shrink-0 text-text-3">
            {t('detail.time')}
          </span>
          <span className="min-w-0 flex-1 text-foreground">
            {formatBookingTimeLine(
              booking.startMs,
              booking.endMs,
              t,
              locale,
              nowMs,
            )}
          </span>
        </div>

        <div className="flex items-start gap-3 text-[13px]">
          <span className="w-[58px] shrink-0 text-text-3">
            {t('detail.room')}
          </span>
          <div className="min-w-0 flex-1 text-foreground">
            <div>{roomLabel}</div>
            {room?.imageUrl ? (
              <button
                type="button"
                onClick={() => void previewImages([room.imageUrl], 0)}
                className="mt-2 block overflow-hidden rounded-lg"
              >
                <img
                  src={room.imageUrl}
                  alt={room.name}
                  className="h-24 w-44 rounded-lg object-cover"
                />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex items-start gap-3 text-[13px]">
          <span className="w-[58px] shrink-0 text-text-3">
            {t('detail.organizer')}
          </span>
          <div className="min-w-0 flex-1">
            {booking.organizerId > 0 ? (
              <button
                type="button"
                onClick={() => void openUserCard(booking.organizerId)}
                className="inline-flex items-center gap-1.5 rounded-full bg-canvas py-0.5 pl-1 pr-2.5 text-[13px] text-foreground mr-hover-fill transition-colors"
              >
                <UserAvatar
                  userid={booking.organizerId}
                  nickname={booking.organizerName}
                  avatar={
                    currentUser?.userid === booking.organizerId
                      ? currentUser.avatar
                      : undefined
                  }
                  size={20}
                />
                <span>{booking.organizerName}</span>
              </button>
            ) : (
              <span className="text-foreground">{booking.organizerName}</span>
            )}
          </div>
        </div>

        {!booking.masked && booking.attendeeIds.length > 0 ? (
          <div className="flex items-start gap-3 text-[13px]">
            <span className="w-[58px] shrink-0 pt-0.5 text-text-3">
              {t('detail.attendees')}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {booking.attendeeIds.map((uid) => {
                const name =
                  booking.attendeeNames[String(uid)] ||
                  t('common.userFallback', { id: uid })
                return (
                  <button
                    key={uid}
                    type="button"
                    onClick={() => void openUserCard(uid)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full bg-canvas pl-1 pr-2.5 text-[12px] text-foreground mr-hover-fill transition-colors"
                  >
                    <UserAvatar
                      userid={uid}
                      nickname={name}
                      avatar={
                        currentUser?.userid === uid
                          ? currentUser.avatar
                          : undefined
                      }
                      size={20}
                    />
                    <span>{name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        {!booking.masked && booking.agenda ? (
          <div className="flex items-start gap-3 text-[13px]">
            <span className="w-[58px] shrink-0 text-text-3">
              {t('detail.agenda')}
            </span>
            <div className="min-w-0 flex-1 whitespace-pre-line text-text-2">
              {booking.agenda}
            </div>
          </div>
        ) : null}

        {!booking.masked && booking.withVideo ? (
          <div className="flex items-center gap-3 text-[13px]">
            <span className="w-[58px] shrink-0 text-text-3">
              {t('detail.video')}
            </span>
            <button
              type="button"
              onClick={() => void handleVideoClick()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-info-soft px-3 text-[12px] font-medium text-info-text transition-opacity hover:opacity-85"
            >
              <Video className="h-3.5 w-3.5" />
              {booking.meetingUrl
                ? t('detail.joinVideo')
                : t('detail.startVideo')}
              {booking.meetingUrl ? (
                <ExternalLink className="h-3 w-3" />
              ) : null}
            </button>
          </div>
        ) : null}

        {booking.checkedInAt ? (
          <div className="flex items-center gap-3 text-[12px] text-primary-text">
            <span className="w-[58px] shrink-0" />
            <span>
              {t('detail.checkinTime', {
                time: formatHHMM(booking.checkedInAt),
              })}
            </span>
          </div>
        ) : null}

        {booking.source === 'display' || booking.source === 'ai' ? (
          <div className="pt-1 text-[11px] text-text-3">
            {booking.source === 'display'
              ? t('detail.sourceDisplay')
              : t('detail.sourceAi')}
          </div>
        ) : null}
      </div>

      {/* 会议记录与 AI 纪要区块（0.2.0） */}
      {!booking.masked && currentUser ? (
        <MeetingAiPanel
          booking={booking}
          room={room}
          currentUser={currentUser}
          nowMs={nowMs}
          canOperate={perms.isParticipant}
        />
      ) : null}
    </div>
  )
}

export function BookingDetailActions({
  booking,
  room,
  currentUser,
  settings,
  nowMs = Date.now(),
  onChanged,
  onEdit,
  onClose,
}: BookingDetailActionsProps) {
  const t = useT()
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [seriesModalOpen, setSeriesModalOpen] = useState(false)

  const perms = getBookingPermissions(booking, currentUser, nowMs)
  const showCheckin =
    perms.canCheckin && (settings.autoReleaseEnabled || perms.isLive || nowMs >= booking.startMs - 15 * 60_000)

  const handleCheckin = async () => {
    setBusyAction('checkin')
    try {
      const res = await checkinBookingApi(booking.id)
      void toastSuccess(t('detail.checkinSuccess'))
      onChanged(res.item)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyAction(null)
    }
  }

  const handleEndEarly = async () => {
    const ok = await confirmDialog({
      title: t('detail.endEarlyConfirmTitle'),
      content: t('detail.endEarlyConfirmDesc', {
        room: room?.name ?? booking.roomName ?? `#${booking.roomId}`,
      }),
      okText: t('mine.endEarlyBtn'),
      cancelText: t('common.cancel'),
      okType: 'primary',
    })
    if (!ok) return
    setBusyAction('endEarly')
    try {
      const res = await endBookingEarlyApi(booking.id)
      void toastSuccess(t('detail.endEarlySuccess'))
      onChanged(res.item)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyAction(null)
    }
  }

  const executeCancel = async (scope: 'single' | 'series') => {
    setSeriesModalOpen(false)
    setBusyAction('cancel')
    try {
      const res = await cancelBookingApi(booking.id, scope)
      if (scope === 'series' && res.cancelledIds.length > 1) {
        void toastSuccess(
          t('detail.cancelSeriesSuccess', { count: res.cancelledIds.length }),
        )
      } else {
        void toastSuccess(t('detail.cancelSuccess'))
      }
      onChanged(res.item)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyAction(null)
    }
  }

  const handleCancelClick = async () => {
    if (booking.seriesId) {
      setSeriesModalOpen(true)
      return
    }
    const ok = await confirmDialog({
      title: t('detail.cancelConfirmTitle'),
      content: t('detail.cancelConfirmDesc', {
        title: booking.masked ? t('booking.privateTitle') : booking.title,
      }),
      okText: t('detail.cancel'),
      cancelText: t('common.cancel'),
      okType: 'danger',
    })
    if (!ok) return
    await executeCancel('single')
  }

  return (
    <>
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        {perms.canCancel ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleCancelClick()}
            className="inline-flex h-10 min-w-fit flex-1 items-center justify-center whitespace-nowrap rounded-[10px] bg-danger-soft px-3.5 text-[13px] font-medium text-danger-text transition-opacity hover:opacity-85 disabled:opacity-50 md:h-9 md:flex-none md:rounded-lg"
          >
            {t('detail.cancel')}
          </button>
        ) : null}

        {perms.canEdit && onEdit ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => onEdit(booking)}
            className="inline-flex h-10 min-w-fit flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] bg-fill px-3.5 text-[13px] font-medium text-foreground mr-hover-fill transition-colors disabled:opacity-50 md:h-9 md:flex-none md:rounded-lg"
          >
            <Pencil className="h-3.5 w-3.5 shrink-0" />
            {t('common.edit')}
          </button>
        ) : null}

        {showCheckin ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleCheckin()}
            className="inline-flex h-10 min-w-fit flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] bg-primary-soft px-3.5 text-[13px] font-medium text-primary-text mr-hover-primary-soft transition-colors disabled:opacity-50 md:h-9 md:flex-none md:rounded-lg"
          >
            <Check className="h-3.5 w-3.5 shrink-0" />
            {t('detail.checkin')}
          </button>
        ) : null}

        {perms.canEndEarly ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleEndEarly()}
            className="inline-flex h-10 min-w-fit flex-1 items-center justify-center whitespace-nowrap rounded-[10px] bg-brand px-4 text-[13px] font-medium text-white mr-hover-primary transition-colors disabled:opacity-50 md:h-9 md:flex-none md:rounded-lg"
          >
            {t('detail.endEarly')}
          </button>
        ) : onClose && !perms.canCancel && !showCheckin ? (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 min-w-fit flex-1 items-center justify-center whitespace-nowrap rounded-[10px] bg-fill px-4 text-[13px] font-medium text-foreground mr-hover-fill transition-colors md:h-9 md:flex-none md:rounded-lg"
          >
            {t('nav.close')}
          </button>
        ) : null}
      </div>

      <SeriesCancelModal
        open={seriesModalOpen}
        title={booking.masked ? t('booking.privateTitle') : booking.title}
        onClose={() => setSeriesModalOpen(false)}
        onSelect={(scope) => void executeCancel(scope)}
      />
    </>
  )
}
