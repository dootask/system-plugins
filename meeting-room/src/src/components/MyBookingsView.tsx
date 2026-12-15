import { useState } from 'react'
import { Check, Lock, Video } from 'lucide-react'
import { getBookingPermissions } from '#/components/BookingDetailContent'
import { ApiError, checkinBookingApi, endBookingEarlyApi } from '#/lib/api'
import { formatDayBadge, formatHHMM } from '#/lib/client-time'
import { confirmDialog, toastError, toastSuccess } from '#/lib/dootask'
import { isZhLocale, useLocale, useT } from '#/lib/i18n'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RoomDTO,
} from '#/lib/types'

interface MyBookingsViewProps {
  bookings: Array<BookingDTO>
  rooms: Array<RoomDTO>
  currentUser: AuthUser | null
  settings: PublicSettings
  nowMs: number
  loading: boolean
  onSelect: (booking: BookingDTO) => void
  onChanged: () => void
}

export function MyBookingsView({
  bookings,
  rooms,
  currentUser,
  settings,
  nowMs,
  loading,
  onSelect,
  onChanged,
}: MyBookingsViewProps) {
  const t = useT()
  const locale = useLocale()
  const [busyId, setBusyId] = useState<number | null>(null)

  const upcoming = bookings
    .filter((b) => b.status === 'confirmed' && b.endMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs)
  const past = bookings
    .filter((b) => !(b.status === 'confirmed' && b.endMs > nowMs))
    .sort((a, b) => b.startMs - a.startMs)

  const handleQuickCheckin = async (
    e: React.MouseEvent,
    booking: BookingDTO,
  ) => {
    e.stopPropagation()
    setBusyId(booking.id)
    try {
      await checkinBookingApi(booking.id)
      void toastSuccess(t('detail.checkinSuccess'))
      onChanged()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleQuickEndEarly = async (
    e: React.MouseEvent,
    booking: BookingDTO,
  ) => {
    e.stopPropagation()
    const room = rooms.find((r) => r.id === booking.roomId)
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
    setBusyId(booking.id)
    try {
      await endBookingEarlyApi(booking.id)
      void toastSuccess(t('detail.endEarlySuccess'))
      onChanged()
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyId(null)
    }
  }

  if (loading && bookings.length === 0) {
    return (
      <div className="mr-scroll-safe-bottom flex-1 overflow-y-auto px-4 md:px-6">
        <div className="flex flex-col gap-2.5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-block animate-bone" />
          ))}
        </div>
      </div>
    )
  }

  if (upcoming.length === 0 && past.length === 0) {
    return (
      <div className="mr-scroll-safe-bottom flex-1 overflow-y-auto px-4 md:px-6">
        <div className="rounded-2xl bg-block px-5 py-12 text-center text-[14px] text-text-3">
          {t('mine.empty')}
        </div>
      </div>
    )
  }

  const renderCard = (booking: BookingDTO) => {
    const room = rooms.find((r) => r.id === booking.roomId)
    const perms = getBookingPermissions(booking, currentUser, nowMs)
    const showCheckin =
      perms.canCheckin &&
      (settings.autoReleaseEnabled ||
        perms.isLive ||
        nowMs >= booking.startMs - 15 * 60_000)
    const attendeeNames = booking.attendeeIds
      .map((id) => booking.attendeeNames[String(id)])
      .filter(Boolean)

    const badge = (() => {
      if (booking.status === 'ended_early') {
        return {
          cls: 'bg-fill text-text-3',
          label: t('booking.status.ended_early'),
        }
      }
      if (perms.isLive) {
        return {
          cls: 'bg-primary-soft text-primary-text',
          label: t('booking.status.live'),
        }
      }
      return {
        cls: 'bg-fill text-text-2',
        label: formatDayBadge(booking.startMs, t, locale, nowMs),
      }
    })()

    return (
      <div
        key={booking.id}
        role="button"
        tabIndex={0}
        onClick={() => onSelect(booking)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelect(booking)
          }
        }}
        className="mb-2.5 cursor-pointer rounded-2xl bg-block p-4 mr-hover-block transition-colors"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold text-foreground">
            {booking.isPrivate ? (
              <Lock className="h-3.5 w-3.5 shrink-0 text-text-3" />
            ) : null}
            <span className="truncate">
              {booking.masked ? t('booking.privateTitle') : booking.title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {booking.checkedInAt ? (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary-text">
                <Check className="h-3 w-3" />
                {t('booking.checkedInTag')}
              </span>
            ) : null}
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
            >
              {badge.label}
            </span>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-text-2">
          <span className="tabular-nums">
            {formatHHMM(booking.startMs)} – {formatHHMM(booking.endMs)}
          </span>
          <span>
            {room
              ? `${room.name} (${t('common.people', { n: room.capacity })})`
              : (booking.roomName ?? `#${booking.roomId}`)}
          </span>
          {booking.withVideo ? (
            <span className="inline-flex items-center gap-1 text-info-text">
              <Video className="h-3.5 w-3.5" />
              {t('booking.videoTag')}
            </span>
          ) : null}
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 border-t border-separator pt-2.5">
          <span className="min-w-0 truncate text-[12px] text-text-3">
            {booking.attendeeIds.length > 0
              ? `${t('mine.attendeesSummary', { count: booking.attendeeIds.length })}${
                  attendeeNames.length > 0
                    ? ` · ${attendeeNames.slice(0, 3).join(isZhLocale(locale) ? '、' : ', ')}`
                    : ''
                }`
              : t('mine.organizerOnly', { name: booking.organizerName })}
          </span>

          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            {showCheckin ? (
              <button
                type="button"
                disabled={busyId === booking.id}
                onClick={(e) => void handleQuickCheckin(e, booking)}
                className="h-7 rounded-lg bg-primary-soft px-2.5 text-[12px] font-medium text-primary-text mr-hover-primary-soft disabled:opacity-50"
              >
                {t('mine.checkinBtn')}
              </button>
            ) : null}
            {perms.canEndEarly ? (
              <button
                type="button"
                disabled={busyId === booking.id}
                onClick={(e) => void handleQuickEndEarly(e, booking)}
                className="h-7 rounded-lg bg-brand px-2.5 text-[12px] font-medium text-white mr-hover-primary disabled:opacity-50"
              >
                {t('mine.endEarlyBtn')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onSelect(booking)}
              className="h-7 rounded-lg bg-fill px-2.5 text-[12px] font-medium text-foreground mr-hover-fill"
            >
              {t('mine.detailBtn')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="mr-scroll-safe-bottom flex-1 overflow-y-auto px-4 md:px-6">
      {upcoming.length > 0 ? (
        <div>
          <div className="mt-0.5 mb-2 ml-0.5 text-[12px] font-medium text-text-3">
            {t('mine.upcomingSection')}
          </div>
          {upcoming.map(renderCard)}
        </div>
      ) : null}

      {past.length > 0 ? (
        <div className={upcoming.length > 0 ? 'mt-4' : ''}>
          <div className="mb-2 ml-0.5 text-[12px] font-medium text-text-3">
            {t('mine.pastSection')}
          </div>
          {past.map(renderCard)}
        </div>
      ) : null}
    </div>
  )
}
