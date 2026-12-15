import { useCallback, useEffect, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import {
  BookingDetailActions,
  BookingDetailBody,
} from '#/components/BookingDetailContent'
import { BookingDrawer } from '#/components/BookingDrawer'
import {
  ApiError,
  fetchBookingDetail,
  fetchBookings,
  fetchMe,
  fetchRooms,
} from '#/lib/api'
import { useBackLayer } from '#/lib/back-intercept'
import { getBrowserTzOffset, toDateStr } from '#/lib/client-time'
import { useDooTask } from '#/lib/dootask'
import { useT } from '#/lib/i18n'
import { useRecordingManager } from '#/lib/recording-manager'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RoomDTO,
} from '#/lib/types'

interface BookingsSearch {
  id?: number
}

export const Route = createFileRoute('/bookings')({
  validateSearch: (search: Record<string, unknown>): BookingsSearch => {
    const raw = search.id
    if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
      return { id: raw }
    }
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
      const n = Number.parseInt(raw.trim(), 10)
      if (n > 0) return { id: n }
    }
    return {}
  },
  component: StandaloneBookingDetailPage,
})

const DEFAULT_SETTINGS: PublicSettings = {
  autoReleaseEnabled: false,
  autoReleaseMinutes: 15,
  maxDurationMinutes: 240,
  maxAdvanceDays: 30,
}

function StandaloneBookingDetailPage() {
  const { id } = Route.useSearch()
  const navigate = useNavigate()
  const t = useT()
  const { status: hostStatus } = useDooTask()

  const [user, setUser] = useState<AuthUser | null>(null)
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_SETTINGS)
  const [rooms, setRooms] = useState<Array<RoomDTO>>([])
  const [booking, setBooking] = useState<BookingDTO | null>(null)
  const [dayBookings, setDayBookings] = useState<Array<BookingDTO>>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const { setActiveDetailBookingId, registerOpenBookingHandler } =
    useRecordingManager()

  useEffect(() => {
    setActiveDetailBookingId(booking?.id ?? null)
    return () => setActiveDetailBookingId(null)
  }, [booking?.id, setActiveDetailBookingId])

  useEffect(() => {
    return registerOpenBookingHandler((targetBookingId) => {
      void navigate({
        to: '/bookings',
        search: { id: targetBookingId },
      })
    })
  }, [navigate, registerOpenBookingHandler])

  const goHome = useCallback(() => {
    void navigate({ to: '/' })
  }, [navigate])

  // 子页面返回栈：移动端侧滑/返回键回首页，桌面 Esc 不误退子页
  useBackLayer(true, goHome, { escape: false })

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const loadDetail = useCallback(async () => {
    if (!id) {
      setErrorMsg(t('detail.missingId'))
      setLoading(false)
      return
    }
    setLoading(true)
    setErrorMsg(null)
    try {
      const [meRes, roomsRes, detailRes] = await Promise.all([
        fetchMe(),
        fetchRooms(),
        fetchBookingDetail(id),
      ])
      setUser(meRes.user)
      setSettings(meRes.settings)
      setRooms(roomsRes.items)
      setBooking(detailRes.item)
      const dayStr = toDateStr(new Date(detailRes.item.startMs))
      const dayRes = await fetchBookings({
        date: dayStr,
        tzOffset: getBrowserTzOffset(),
      })
      setDayBookings(dayRes.items)
    } catch (err) {
      setBooking(null)
      if (err instanceof ApiError && err.status === 404) {
        setErrorMsg(t('detail.notFound'))
      } else if (err instanceof ApiError) {
        setErrorMsg(err.message)
      } else {
        setErrorMsg(t('common.networkError'))
      }
    } finally {
      setLoading(false)
    }
  }, [id, t])

  useEffect(() => {
    if (hostStatus === 'loading') return
    void loadDetail()
  }, [hostStatus, loadDetail])

  const room = booking ? rooms.find((r) => r.id === booking.roomId) : undefined
  const bookingDateStr = booking
    ? toDateStr(new Date(booking.startMs))
    : toDateStr(new Date())

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-transparent text-foreground">
      <header className="mr-app-header">
        <button
          type="button"
          onClick={goHome}
          aria-label={t('nav.backHome')}
          className="inline-flex h-8 items-center gap-1 rounded-lg bg-fill px-2.5 text-[13px] font-medium text-foreground mr-hover-fill transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
          <span className="hidden sm:inline">{t('nav.backHome')}</span>
        </button>
        <h1 className="m-0 min-w-0 truncate text-[17px] font-semibold text-foreground">
          {t('detail.title')}
        </h1>
      </header>

      <main className="mr-scroll-safe-bottom flex-1 overflow-x-hidden overflow-y-auto px-4 pt-2 md:px-6">
        <div className="mx-auto w-full min-w-0 max-w-[600px]">
          {loading ? (
            <div className="flex flex-col gap-3">
              <div className="h-7 w-40 rounded-lg bg-block animate-bone" />
              <div className="h-52 rounded-2xl bg-block animate-bone" />
            </div>
          ) : errorMsg || !booking ? (
            <div className="rounded-2xl bg-block p-8 text-center">
              <p className="text-[14px] text-text-2">
                {errorMsg ?? t('detail.notFound')}
              </p>
              <button
                type="button"
                onClick={goHome}
                className="mt-4 h-9 rounded-lg bg-brand px-5 text-[13px] font-medium text-white mr-hover-primary"
              >
                {t('nav.backHome')}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <BookingDetailBody
                booking={booking}
                room={room}
                currentUser={user}
                settings={settings}
                nowMs={nowMs}
              />

              <div className="rounded-2xl bg-block p-3.5">
                <BookingDetailActions
                  booking={booking}
                  room={room}
                  currentUser={user}
                  settings={settings}
                  nowMs={nowMs}
                  onEdit={() => setEditing(true)}
                  onChanged={(updated) => {
                    if (updated) {
                      setBooking(updated)
                    } else {
                      void loadDetail()
                    }
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </main>

      {booking ? (
        <BookingDrawer
          open={editing}
          prefill={{ mode: 'edit', booking }}
          rooms={rooms}
          currentUser={user}
          settings={settings}
          dayDateStr={bookingDateStr}
          dayBookings={dayBookings}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setEditing(false)
            setBooking(updated)
            void loadDetail()
          }}
        />
      ) : null}
    </div>
  )
}
