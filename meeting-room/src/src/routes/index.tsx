import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Settings,
  SlidersHorizontal,
} from 'lucide-react'
import { AdminManageDrawer } from '#/components/AdminManageDrawer'
import { BookingDetailDrawer } from '#/components/BookingDetailDrawer'
import { BookingDrawer } from '#/components/BookingDrawer'
import type { BookingDrawerPrefill } from '#/components/BookingDrawer'
import { MobileRoomCards } from '#/components/MobileRoomCards'
import { MyBookingsView } from '#/components/MyBookingsView'
import { TimelineView } from '#/components/TimelineView'
import {
  ApiError,
  fetchBookingDetail,
  fetchBookings,
  fetchMe,
  fetchRooms,
} from '#/lib/api'
import {
  formatDateHeading,
  getBrowserTzOffset,
  getRoomDayStatus,
  shiftDateStr,
  todayDateStr,
} from '#/lib/client-time'
import { primeUserAvatarCache, useDooTask } from '#/lib/dootask'
import { useLocale, useT } from '#/lib/i18n'
import { useRecordingManager } from '#/lib/recording-manager'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RoomDTO,
} from '#/lib/types'

export const Route = createFileRoute('/')({
  component: MeetingRoomHomePage,
})

const DEFAULT_SETTINGS: PublicSettings = {
  autoReleaseEnabled: false,
  autoReleaseMinutes: 15,
  maxDurationMinutes: 240,
  maxAdvanceDays: 30,
}

const CAPACITY_FILTERS = [0, 4, 6, 10] as const

function MeetingRoomHomePage() {
  const t = useT()
  const locale = useLocale()
  const { status: hostStatus } = useDooTask()

  const [tab, setTab] = useState<'rooms' | 'mine'>('rooms')
  const [dateStr, setDateStr] = useState<string>(() => todayDateStr())
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  const [onlyFree, setOnlyFree] = useState(false)
  const [showFilters, setShowFilters] = useState(false)
  const [minCap, setMinCap] = useState(0)
  const [reqTag, setReqTag] = useState('')

  const [user, setUser] = useState<AuthUser | null>(null)
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_SETTINGS)
  const [rooms, setRooms] = useState<Array<RoomDTO>>([])
  const [dayBookings, setDayBookings] = useState<Array<BookingDTO>>([])
  const [myBookings, setMyBookings] = useState<Array<BookingDTO>>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const [bookPrefill, setBookPrefill] = useState<BookingDrawerPrefill | null>(
    null,
  )
  const [detailBooking, setDetailBooking] = useState<BookingDTO | null>(null)
  const [manageOpen, setManageOpen] = useState(false)

  const { setActiveDetailBookingId, registerOpenBookingHandler } =
    useRecordingManager()
  const dayBookingsRef = useRef<Array<BookingDTO>>(dayBookings)
  dayBookingsRef.current = dayBookings
  const myBookingsRef = useRef<Array<BookingDTO>>(myBookings)
  myBookingsRef.current = myBookings

  // 同步当前打开详情抽屉的预约 ID，用于控制底部悬浮录音条显示时机
  useEffect(() => {
    setActiveDetailBookingId(detailBooking?.id ?? null)
    return () => setActiveDetailBookingId(null)
  }, [detailBooking?.id, setActiveDetailBookingId])

  // 登记「返回会议」回调：直接打开该预约的详情抽屉（支持切换日期后兜底拉取详情）
  useEffect(() => {
    return registerOpenBookingHandler(async (targetBookingId) => {
      setBookPrefill(null)
      setManageOpen(false)
      const localMatch =
        dayBookingsRef.current.find((b) => b.id === targetBookingId) ??
        myBookingsRef.current.find((b) => b.id === targetBookingId)
      if (localMatch) {
        setDetailBooking(localMatch)
        return
      }
      try {
        const res = await fetchBookingDetail(targetBookingId)
        setDetailBooking(res.item)
      } catch {
        /* keep current view if fetch fails */
      }
    })
  }, [registerOpenBookingHandler])

  // 每 60 秒刷新当前时间，保持时间线和“使用中/空闲至”标签准确
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(id)
  }, [])

  const loadMetaAndRooms = useCallback(async () => {
    const [meRes, roomsRes] = await Promise.all([fetchMe(), fetchRooms()])
    primeUserAvatarCache(meRes.user.userid, meRes.user.avatar)
    setUser(meRes.user)
    setSettings(meRes.settings)
    setRooms(roomsRes.items)
  }, [])

  const loadDayBookings = useCallback(async (targetDate: string) => {
    const res = await fetchBookings({
      date: targetDate,
      tzOffset: getBrowserTzOffset(),
    })
    setDayBookings(res.items)
  }, [])

  const loadMyBookings = useCallback(async () => {
    const now = Date.now()
    const fromMs = now - 3 * 86_400_000
    const res = await fetchBookings({ mine: true, fromMs })
    setMyBookings(res.items)
  }, [])

  const loadAll = useCallback(
    async (targetDate: string) => {
      setLoading(true)
      setErrorMsg(null)
      try {
        await Promise.all([
          loadMetaAndRooms(),
          loadDayBookings(targetDate),
          loadMyBookings(),
        ])
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError ? err.message : t('common.networkError'),
        )
      } finally {
        setLoading(false)
      }
    },
    [loadMetaAndRooms, loadDayBookings, loadMyBookings, t],
  )

  // 等宿主握手完成后发起首批数据请求（独立模式立即就绪）
  useEffect(() => {
    if (hostStatus === 'loading') return
    void loadAll(dateStr)
  }, [hostStatus, dateStr, loadAll])

  const refreshData = useCallback(async () => {
    setNowMs(Date.now())
    try {
      await Promise.all([
        loadMetaAndRooms(),
        loadDayBookings(dateStr),
        loadMyBookings(),
      ])
    } catch {
      /* 静默保留现有状态 */
    }
  }, [loadMetaAndRooms, loadDayBookings, loadMyBookings, dateStr])

  // 汇总现有会议室的所有设备标签作为筛选可选项
  const availableTags = useMemo(() => {
    const set = new Set<string>()
    for (const r of rooms) {
      for (const tag of r.tags) {
        if (tag.trim()) set.add(tag.trim())
      }
    }
    return [...set]
  }, [rooms])

  const filteredRooms = useMemo(() => {
    return rooms.filter((r) => {
      if (!r.enabled) return false
      if (onlyFree) {
        const st = getRoomDayStatus(r, dayBookings, dateStr, nowMs, t)
        if (st.busy) return false
      }
      if (minCap > 0 && r.capacity < minCap) return false
      if (reqTag && !r.tags.includes(reqTag)) return false
      return true
    })
  }, [rooms, onlyFree, dayBookings, dateStr, nowMs, minCap, reqTag, t])

  const activeFilterCount = (minCap > 0 ? 1 : 0) + (reqTag ? 1 : 0)
  const hasAnyFilter = onlyFree || activeFilterCount > 0
  const isToday = dateStr === todayDateStr(nowMs)

  const upcomingMyCount = useMemo(() => {
    return myBookings.filter((b) => b.status === 'confirmed' && b.endMs > nowMs)
      .length
  }, [myBookings, nowMs])

  const resetFilters = () => {
    setOnlyFree(false)
    setMinCap(0)
    setReqTag('')
  }

  const openQuickBook = (
    roomId?: number,
    startMinutes?: number,
    durationMinutes = 60,
  ) => {
    setBookPrefill({
      mode: 'create',
      roomId,
      dateStr,
      startMinutes,
      durationMinutes,
    })
  }

  const openEditBook = (booking: BookingDTO) => {
    setDetailBooking(null)
    setBookPrefill({
      mode: 'edit',
      booking,
    })
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-transparent text-foreground">
      {/* 顶栏：与 DooTask 胶囊严格同中线，右侧避让胶囊 */}
      <header className="mr-app-header">
        <h1 className="m-0 shrink-0 text-[18px] font-semibold tracking-tight text-foreground">
          {t('app.title')}
        </h1>

        {/* 桌面端分段切换 */}
        <div className="ml-2 hidden rounded-[10px] bg-fill p-[3px] md:inline-flex">
          <button
            type="button"
            onClick={() => setTab('rooms')}
            className={`inline-flex h-[26px] items-center gap-1.5 rounded-[7px] px-3 text-[13px] transition-colors ${
              tab === 'rooms'
                ? 'bg-segment font-medium text-foreground shadow-segment'
                : 'text-text-2 hover:text-foreground'
            }`}
          >
            {t('nav.allRooms')}
          </button>
          <button
            type="button"
            onClick={() => setTab('mine')}
            className={`inline-flex h-[26px] items-center gap-1.5 rounded-[7px] px-3 text-[13px] transition-colors ${
              tab === 'mine'
                ? 'bg-segment font-medium text-foreground shadow-segment'
                : 'text-text-2 hover:text-foreground'
            }`}
          >
            {t('nav.myBookings')}
            {upcomingMyCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary-soft px-1.5 text-[11px] font-semibold text-primary-text">
                {upcomingMyCount}
              </span>
            ) : null}
          </button>
        </div>

        <div className="flex-1" />

        {user?.isAdmin ? (
          <button
            type="button"
            onClick={() => setManageOpen(true)}
            title={t('nav.manage')}
            aria-label={t('nav.manage')}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fill text-foreground mr-hover-fill transition-colors"
          >
            <Settings className="h-4 w-4" />
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => openQuickBook()}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-brand px-3 text-[13px] font-medium text-white mr-hover-primary transition-colors"
        >
          <Plus className="h-4 w-4" />
          <span className="md:hidden">{t('nav.bookShort')}</span>
          <span className="hidden md:inline">{t('nav.bookRoom')}</span>
        </button>
      </header>

      {/* 手机端分段切换（整行铺在顶栏下方） */}
      <div className="shrink-0 px-4 pb-2 md:hidden">
        <div className="flex w-full rounded-[10px] bg-fill p-[3px]">
          <button
            type="button"
            onClick={() => setTab('rooms')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-[7px] py-1.5 text-[14px] transition-colors ${
              tab === 'rooms'
                ? 'bg-segment font-medium text-foreground shadow-segment'
                : 'text-text-2'
            }`}
          >
            {t('nav.allRooms')}
          </button>
          <button
            type="button"
            onClick={() => setTab('mine')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-[7px] py-1.5 text-[14px] transition-colors ${
              tab === 'mine'
                ? 'bg-segment font-medium text-foreground shadow-segment'
                : 'text-text-2'
            }`}
          >
            {t('nav.myBookings')}
            {upcomingMyCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary-soft px-1.5 text-[11px] font-semibold text-primary-text">
                {upcomingMyCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {/* 工具条（仅全部房间 Tab 显示） */}
      {tab === 'rooms' ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2.5 md:gap-2 md:px-6 md:pb-3">
            <div className="inline-flex h-9 items-center rounded-[10px] bg-fill px-0.5 md:h-8 md:rounded-lg">
              <button
                type="button"
                aria-label={t('date.prevDay')}
                onClick={() => setDateStr((d) => shiftDateStr(d, -1))}
                className="flex h-7 w-6 items-center justify-center rounded-md text-text-2 mr-hover-fill hover:text-foreground md:w-7"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-1 text-[12px] font-medium whitespace-nowrap text-foreground md:px-2 md:text-[13px]">
                {formatDateHeading(dateStr, t, locale, nowMs)}
              </span>
              <button
                type="button"
                aria-label={t('date.nextDay')}
                onClick={() => setDateStr((d) => shiftDateStr(d, 1))}
                className="flex h-7 w-6 items-center justify-center rounded-md text-text-2 mr-hover-fill hover:text-foreground md:w-7"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {!isToday ? (
              <button
                type="button"
                onClick={() => setDateStr(todayDateStr())}
                className="h-9 rounded-full bg-fill px-2.5 text-[12px] text-text-2 mr-hover-fill hover:text-foreground md:h-8 md:px-3 md:text-[13px]"
              >
                {t('date.backToday')}
              </button>
            ) : null}

            <div className="flex-1" />

            <button
              type="button"
              onClick={() => setOnlyFree((v) => !v)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-[12px] whitespace-nowrap transition-colors md:h-8 md:px-3 md:text-[13px] ${
                onlyFree
                  ? 'bg-primary-soft font-medium text-primary-text'
                  : 'bg-fill text-text-2 mr-hover-fill hover:text-foreground'
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-brand" />
              <span className="md:hidden">{t('filter.onlyFreeShort')}</span>
              <span className="hidden md:inline">{t('filter.onlyFree')}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className={`inline-flex h-9 items-center gap-1 rounded-full px-2.5 text-[12px] whitespace-nowrap transition-colors md:h-8 md:gap-1.5 md:px-3 md:text-[13px] ${
                showFilters || activeFilterCount > 0
                  ? 'bg-primary-soft font-medium text-primary-text'
                  : 'bg-fill text-text-2 mr-hover-fill hover:text-foreground'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t('filter.title')}
              {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </button>
          </div>

          {/* 展开的轻筛选条 */}
          {showFilters ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-2.5 md:px-6 md:pb-3">
              <span className="text-[12px] text-text-3">
                {t('filter.capacity')}
              </span>
              {CAPACITY_FILTERS.map((cap) => (
                <button
                  key={cap}
                  type="button"
                  onClick={() => setMinCap(cap)}
                  className={`h-7 rounded-lg px-2.5 text-[12px] transition-colors ${
                    minCap === cap
                      ? 'bg-primary-soft font-medium text-primary-text'
                      : 'bg-block text-text-2 mr-hover-fill'
                  }`}
                >
                  {cap === 0
                    ? t('filter.anyCapacity')
                    : t('common.peoplePlus', { n: cap })}
                </button>
              ))}

              {availableTags.length > 0 ? (
                <>
                  <span className="ml-1 text-[12px] text-text-3">
                    {t('filter.equipment')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReqTag('')}
                    className={`h-7 rounded-lg px-2.5 text-[12px] transition-colors ${
                      reqTag === ''
                        ? 'bg-primary-soft font-medium text-primary-text'
                        : 'bg-block text-text-2 mr-hover-fill'
                    }`}
                  >
                    {t('common.all')}
                  </button>
                  {availableTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setReqTag(reqTag === tag ? '' : tag)}
                      className={`h-7 rounded-lg px-2.5 text-[12px] transition-colors ${
                        reqTag === tag
                          ? 'bg-primary-soft font-medium text-primary-text'
                          : 'bg-block text-text-2 mr-hover-fill'
                      }`}
                    >
                      {tag}
                    </button>
                  ))}
                </>
              ) : null}

              {hasAnyFilter ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="ml-auto h-7 rounded-lg px-2.5 text-[12px] text-text-3 hover:bg-fill hover:text-foreground"
                >
                  {t('filter.resetFilters')}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {/* 错误提示降级态 */}
      {errorMsg ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="max-w-sm rounded-2xl bg-block p-6">
            <p className="text-[14px] text-text-2">{errorMsg}</p>
            <button
              type="button"
              onClick={() => void loadAll(dateStr)}
              className="mt-4 h-9 rounded-lg bg-brand px-5 text-[13px] font-medium text-white mr-hover-primary"
            >
              {t('common.retry')}
            </button>
          </div>
        </div>
      ) : tab === 'mine' ? (
        <MyBookingsView
          bookings={myBookings}
          rooms={rooms}
          currentUser={user}
          settings={settings}
          nowMs={nowMs}
          loading={loading}
          onSelect={(b) => setDetailBooking(b)}
          onChanged={() => void refreshData()}
        />
      ) : (
        <>
          {/* 桌面端：横向时间轴 */}
          <div className="hidden min-h-0 flex-1 flex-col md:flex">
            <TimelineView
              rooms={filteredRooms}
              bookings={dayBookings}
              dateStr={dateStr}
              nowMs={nowMs}
              currentUser={user}
              maxDurationMinutes={settings.maxDurationMinutes}
              loading={loading}
              hasFilters={hasAnyFilter}
              onSlotClick={(roomId, startMin, durMin) =>
                openQuickBook(roomId, startMin, durMin)
              }
              onBookingClick={(b) => setDetailBooking(b)}
              onResetFilters={resetFilters}
            />
          </div>

          {/* 移动端：房间卡片 + 迷你时间条 */}
          <div className="flex min-h-0 flex-1 flex-col md:hidden">
            <MobileRoomCards
              rooms={filteredRooms}
              bookings={dayBookings}
              dateStr={dateStr}
              nowMs={nowMs}
              currentUser={user}
              loading={loading}
              hasFilters={hasAnyFilter}
              onQuickBook={(roomId, startMin) =>
                openQuickBook(roomId, startMin)
              }
              onBookingClick={(b) => setDetailBooking(b)}
              onResetFilters={resetFilters}
            />
          </div>
        </>
      )}

      {/* 快捷预订 / 编辑抽屉 */}
      <BookingDrawer
        open={bookPrefill !== null}
        prefill={bookPrefill}
        rooms={rooms}
        currentUser={user}
        settings={settings}
        dayDateStr={dateStr}
        dayBookings={dayBookings}
        onClose={() => setBookPrefill(null)}
        onSaved={() => {
          setBookPrefill(null)
          void refreshData()
        }}
      />

      {/* 预约详情抽屉 */}
      <BookingDetailDrawer
        open={detailBooking !== null}
        booking={detailBooking}
        rooms={rooms}
        currentUser={user}
        settings={settings}
        nowMs={nowMs}
        onClose={() => setDetailBooking(null)}
        onEdit={openEditBook}
        onChanged={(updated) => {
          if (updated && updated.status === 'confirmed') {
            setDetailBooking(updated)
          } else {
            setDetailBooking(null)
          }
          void refreshData()
        }}
      />

      {/* 管理员管理抽屉 */}
      {user?.isAdmin ? (
        <AdminManageDrawer
          open={manageOpen}
          onClose={() => setManageOpen(false)}
          onMutated={() => void refreshData()}
        />
      ) : null}
    </div>
  )
}
