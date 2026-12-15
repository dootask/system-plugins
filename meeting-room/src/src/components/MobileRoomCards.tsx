import { Lock } from 'lucide-react'
import {
  TIMELINE_END_HOUR,
  TIMELINE_START_HOUR,
  formatHHMM,
  getMinutesOfDay,
  getRoomDayStatus,
  pctOnTimeline,
  suggestNextStartMinutes,
  todayDateStr,
} from '#/lib/client-time'
import { useT } from '#/lib/i18n'
import type { AuthUser, BookingDTO, RoomDTO } from '#/lib/types'

interface MobileRoomCardsProps {
  rooms: Array<RoomDTO>
  bookings: Array<BookingDTO>
  dateStr: string
  nowMs: number
  currentUser: AuthUser | null
  loading: boolean
  hasFilters: boolean
  onQuickBook: (roomId: number, startMinutes: number) => void
  onBookingClick: (booking: BookingDTO) => void
  onResetFilters: () => void
}

function isMyBooking(booking: BookingDTO, user: AuthUser | null): boolean {
  if (!user) return false
  return (
    booking.organizerId === user.userid ||
    booking.attendeeIds.includes(user.userid)
  )
}

export function MobileRoomCards({
  rooms,
  bookings,
  dateStr,
  nowMs,
  currentUser,
  loading,
  hasFilters,
  onQuickBook,
  onBookingClick,
  onResetFilters,
}: MobileRoomCardsProps) {
  const t = useT()
  const isToday = dateStr === todayDateStr(nowMs)
  const nowMinutes = getMinutesOfDay(nowMs)
  const showNowLine =
    isToday &&
    nowMinutes >= TIMELINE_START_HOUR * 60 &&
    nowMinutes <= TIMELINE_END_HOUR * 60
  const nowLeftPct = showNowLine ? pctOnTimeline(nowMs, dateStr) : 0

  if (loading && rooms.length === 0) {
    return (
      <div className="mr-scroll-safe-bottom flex-1 overflow-y-auto px-4 pt-1">
        <div className="flex flex-col gap-2.5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-36 rounded-2xl bg-block animate-bone" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="mr-scroll-safe-bottom flex-1 overflow-y-auto px-4 pt-1">
      {rooms.length === 0 ? (
        <div className="rounded-2xl bg-block px-5 py-10 text-center">
          <p className="text-[14px] text-text-3">
            {hasFilters ? t('room.emptyFiltered') : t('room.emptyAll')}
          </p>
          {hasFilters ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="mt-3 h-9 rounded-full bg-fill px-4 text-[13px] font-medium text-foreground"
            >
              {t('filter.resetFilters')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {rooms.map((room) => {
            const st = getRoomDayStatus(room, bookings, dateStr, nowMs, t)
            const roomBookings = bookings
              .filter((b) => b.roomId === room.id && b.status === 'confirmed')
              .sort((a, b) => a.startMs - b.startMs)
            const nextStartMin = suggestNextStartMinutes(dateStr, room, nowMs)
            const metaParts = [
              t('common.people', { n: room.capacity }),
              room.floor,
              room.tags.join(' · '),
            ].filter(Boolean)

            return (
              <div key={room.id} className="rounded-2xl bg-block p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-[16px] font-semibold text-foreground">
                    {room.name}
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      st.busy
                        ? 'bg-warning-soft text-warning-text'
                        : 'bg-primary-soft text-primary-text'
                    }`}
                  >
                    {st.label}
                  </span>
                </div>

                <div className="mt-1 truncate text-[12px] text-text-3">
                  {metaParts.join(' · ')}
                </div>

                {/* 迷你今日时间条（08:00–20:00） */}
                <div className="mt-3">
                  <div className="relative h-2.5 overflow-hidden rounded-full bg-fill">
                    {roomBookings.map((b) => {
                      const left = pctOnTimeline(b.startMs, dateStr)
                      const width = Math.max(
                        1.5,
                        pctOnTimeline(b.endMs, dateStr) - left,
                      )
                      const mine = isMyBooking(b, currentUser)
                      return (
                        <div
                          key={b.id}
                          style={{ left: `${left}%`, width: `${width}%` }}
                          className={`absolute top-0 bottom-0 rounded-[3px] ${
                            mine ? 'bg-brand' : 'bg-text-4 opacity-75'
                          }`}
                        />
                      )
                    })}
                    {showNowLine ? (
                      <div
                        className="absolute -top-0.5 -bottom-0.5 z-[2] w-[2px] bg-danger"
                        style={{ left: `${nowLeftPct}%` }}
                      />
                    ) : null}
                  </div>
                  <div className="mt-1 flex justify-between text-[10px] text-text-3">
                    <span>08:00</span>
                    <span>12:00</span>
                    <span>16:00</span>
                    <span>20:00</span>
                  </div>
                </div>

                {/* 当日预约轻胶囊（点击直达详情） */}
                {roomBookings.length > 0 ? (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {roomBookings.slice(0, 4).map((b) => {
                      const mine = isMyBooking(b, currentUser)
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onBookingClick(b)}
                          className={`inline-flex max-w-full items-center gap-1 rounded-lg px-2 py-1 text-[11px] ${
                            mine
                              ? 'bg-primary-soft font-medium text-primary-text'
                              : 'bg-canvas text-text-2'
                          }`}
                        >
                          {b.isPrivate ? (
                            <Lock className="h-2.5 w-2.5 shrink-0" />
                          ) : null}
                          <span className="shrink-0 tabular-nums">
                            {formatHHMM(b.startMs)}–{formatHHMM(b.endMs)}
                          </span>
                          <span className="truncate">
                            {b.masked ? t('booking.privateTag') : b.title}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}

                <div className="mt-3 flex items-center justify-between border-t border-separator pt-2.5">
                  <span className="text-[12px] text-text-2">
                    {roomBookings.length > 0
                      ? isToday
                        ? t('room.status.todayCount', {
                            count: roomBookings.length,
                          })
                        : t('room.status.dayCount', {
                            count: roomBookings.length,
                          })
                      : isToday
                        ? t('room.status.todayFree')
                        : t('room.status.freeAllDay')}
                  </span>
                  <button
                    type="button"
                    onClick={() => onQuickBook(room.id, nextStartMin)}
                    className="h-8 rounded-lg bg-brand px-3.5 text-[13px] font-medium text-white active:opacity-85"
                  >
                    {t('nav.bookShort')}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
