import { useEffect, useRef, useState } from 'react'
import { Lock } from 'lucide-react'
import {
  TIMELINE_END_HOUR,
  TIMELINE_HOURS,
  TIMELINE_START_HOUR,
  buildMsFromDateAndMinutes,
  formatHHMM,
  getMinutesOfDay,
  getRoomDayStatus,
  minutesToHHMM,
  pctOnTimeline,
  todayDateStr,
} from '#/lib/client-time'
import { useT } from '#/lib/i18n'
import type { AuthUser, BookingDTO, RoomDTO } from '#/lib/types'

/** 拖拽框选的精细刻度：30 分钟（08:00–20:00 共 24 个半小时刻度） */
const DRAG_STEP_MINUTES = 30
const TOTAL_HALF_SLOTS = TIMELINE_HOURS.length * 2
const HALF_SLOTS: Array<number> = Array.from(
  { length: TOTAL_HALF_SLOTS },
  (_, idx) => TIMELINE_START_HOUR * 60 + idx * DRAG_STEP_MINUTES,
)
/** 判定进入拖拽模式的水平位移阈值（px），小于该阈值视为单击整小时格 */
const DRAG_THRESHOLD_PX = 6

interface TimelineViewProps {
  rooms: Array<RoomDTO>
  bookings: Array<BookingDTO>
  dateStr: string
  nowMs: number
  currentUser: AuthUser | null
  maxDurationMinutes?: number
  loading: boolean
  hasFilters: boolean
  onSlotClick: (
    roomId: number,
    startMinutes: number,
    durationMinutes?: number,
  ) => void
  onBookingClick: (booking: BookingDTO) => void
  onResetFilters: () => void
}

interface PendingDrag {
  roomId: number
  clickHour: number
  startClientX: number
  anchorSlot: number
  currentSlot: number
  active: boolean
}

function isMyBooking(booking: BookingDTO, user: AuthUser | null): boolean {
  if (!user) return false
  return (
    booking.organizerId === user.userid ||
    booking.attendeeIds.includes(user.userid)
  )
}

function resolveHalfSlotFromClientX(
  el: HTMLDivElement,
  clientX: number,
): number | null {
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return null
  const ratio = (clientX - rect.left) / rect.width
  const idx = Math.floor(ratio * TOTAL_HALF_SLOTS)
  return Math.max(0, Math.min(TOTAL_HALF_SLOTS - 1, idx))
}

/** 计算从 anchorSlot 拖到 targetSlot（均为 0..23 半小时刻度）时，避开该房间当天已有预约后的安全目标刻度。 */
function clampDragSlot(
  anchorSlot: number,
  targetSlot: number,
  roomBookings: Array<BookingDTO>,
  dateStr: string,
): number {
  const maxSlot = TOTAL_HALF_SLOTS - 1
  const clampedTarget = Math.max(0, Math.min(maxSlot, targetSlot))
  if (clampedTarget === anchorSlot || roomBookings.length === 0) {
    return clampedTarget
  }

  const slotOverlaps = (slotIdx: number): boolean => {
    const startMin = HALF_SLOTS[slotIdx]
    const slotStartMs = buildMsFromDateAndMinutes(dateStr, startMin)
    const slotEndMs = buildMsFromDateAndMinutes(
      dateStr,
      startMin + DRAG_STEP_MINUTES,
    )
    return roomBookings.some(
      (b) => b.startMs < slotEndMs && b.endMs > slotStartMs,
    )
  }

  if (clampedTarget > anchorSlot) {
    let lastSafe = anchorSlot
    for (let s = anchorSlot + 1; s <= clampedTarget; s++) {
      if (slotOverlaps(s)) break
      lastSafe = s
    }
    return lastSafe
  }

  let lastSafe = anchorSlot
  for (let s = anchorSlot - 1; s >= clampedTarget; s--) {
    if (slotOverlaps(s)) break
    lastSafe = s
  }
  return lastSafe
}

export function TimelineView({
  rooms,
  bookings,
  dateStr,
  nowMs,
  currentUser,
  maxDurationMinutes,
  loading,
  hasFilters,
  onSlotClick,
  onBookingClick,
  onResetFilters,
}: TimelineViewProps) {
  const t = useT()
  const isToday = dateStr === todayDateStr(nowMs)
  const nowMinutes = getMinutesOfDay(nowMs)
  const showNowLine =
    isToday &&
    nowMinutes >= TIMELINE_START_HOUR * 60 &&
    nowMinutes <= TIMELINE_END_HOUR * 60
  const nowLeftPct = showNowLine ? pctOnTimeline(nowMs, dateStr) : 0

  // 仅用于触发全局指针监听与活跃拖拽渲染
  const [pointerTracking, setPointerTracking] = useState(false)
  const [activeDrag, setActiveDrag] = useState<{
    roomId: number
    anchorSlot: number
    currentSlot: number
  } | null>(null)

  const dragRef = useRef<PendingDrag | null>(null)
  const trackElRef = useRef<HTMLDivElement | null>(null)
  const suppressClickRef = useRef(false)
  const onSlotClickRef = useRef(onSlotClick)
  onSlotClickRef.current = onSlotClick
  const bookingsRef = useRef(bookings)
  bookingsRef.current = bookings
  const dateStrRef = useRef(dateStr)
  dateStrRef.current = dateStr

  // 日期切换时自动终止未完成的拖拽
  useEffect(() => {
    dragRef.current = null
    trackElRef.current = null
    setPointerTracking(false)
    setActiveDrag(null)
  }, [dateStr])

  useEffect(() => {
    if (!pointerTracking) return

    const handlePointerMove = (e: PointerEvent) => {
      const cur = dragRef.current
      const el = trackElRef.current
      if (!cur || !el) return

      const rawSlot = resolveHalfSlotFromClientX(el, e.clientX)
      if (rawSlot === null) return

      const movedEnough =
        cur.active ||
        Math.abs(e.clientX - cur.startClientX) >= DRAG_THRESHOLD_PX ||
        rawSlot !== cur.anchorSlot
      if (!movedEnough) return

      const roomBookings = bookingsRef.current.filter(
        (b) => b.roomId === cur.roomId && b.status === 'confirmed',
      )
      const nextSlot = clampDragSlot(
        cur.anchorSlot,
        rawSlot,
        roomBookings,
        dateStrRef.current,
      )
      if (!cur.active || nextSlot !== cur.currentSlot) {
        const updated: PendingDrag = {
          ...cur,
          active: true,
          currentSlot: nextSlot,
        }
        dragRef.current = updated
        setActiveDrag({
          roomId: updated.roomId,
          anchorSlot: updated.anchorSlot,
          currentSlot: updated.currentSlot,
        })
      }
    }

    const finishDrag = (commit: boolean) => {
      const cur = dragRef.current
      dragRef.current = null
      trackElRef.current = null
      setPointerTracking(false)
      setActiveDrag(null)
      if (!commit || !cur) return

      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)

      if (!cur.active) {
        // 单击整小时方格：保持默认预选该整小时 1 小时
        onSlotClickRef.current(cur.roomId, cur.clickHour * 60, 60)
        return
      }

      // 拖动模式：按 30 分钟半小时刻度精确提交
      const startSlot = Math.min(cur.anchorSlot, cur.currentSlot)
      const endSlot = Math.max(cur.anchorSlot, cur.currentSlot)
      const startMinutes = HALF_SLOTS[startSlot]
      const durationMinutes = (endSlot - startSlot + 1) * DRAG_STEP_MINUTES
      onSlotClickRef.current(cur.roomId, startMinutes, durationMinutes)
    }

    const handlePointerUp = () => finishDrag(true)
    const handlePointerCancel = () => finishDrag(false)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        finishDrag(false)
      }
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [pointerTracking])

  const startSlotDrag = (
    e: React.PointerEvent<HTMLButtonElement>,
    roomId: number,
    hour: number,
  ) => {
    // 仅响应桌面鼠标左键；触摸屏由移动端视图与普通点击处理
    if (e.button !== 0 || e.pointerType === 'touch') return
    const trackEl = e.currentTarget.parentElement as HTMLDivElement | null
    if (!trackEl) return
    const anchorSlot =
      resolveHalfSlotFromClientX(trackEl, e.clientX) ??
      (hour - TIMELINE_START_HOUR) * 2
    e.preventDefault()
    dragRef.current = {
      roomId,
      clickHour: hour,
      startClientX: e.clientX,
      anchorSlot,
      currentSlot: anchorSlot,
      active: false,
    }
    trackElRef.current = trackEl
    setPointerTracking(true)
  }

  const formatDurationLabel = (minutes: number): string => {
    if (minutes < 60) {
      return t('timeline.dragMinutes', { n: minutes })
    }
    if (minutes === 60) {
      return t('timeline.dragOneHour')
    }
    const hrs = minutes / 60
    const display = Number.isInteger(hrs) ? String(hrs) : hrs.toFixed(1)
    return t('timeline.dragHours', { n: display })
  }

  if (loading && rooms.length === 0) {
    return (
      <div className="flex-1 overflow-auto px-6 pb-6">
        <div className="overflow-hidden rounded-2xl bg-block">
          <div className="h-[38px] border-b border-separator" />
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="flex h-[78px] items-center gap-4 border-b border-separator px-4 last:border-b-0"
            >
              <div className="h-10 w-[180px] rounded-lg bg-fill animate-bone" />
              <div className="h-10 flex-1 rounded-lg bg-fill animate-bone" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div
      className={`flex-1 overflow-auto px-6 pb-6 ${activeDrag ? 'mr-tl-dragging select-none' : ''}`}
    >
      <div className="min-w-[740px] overflow-hidden rounded-2xl bg-block">
        {/* 粘性时间刻度头 */}
        <div className="sticky top-0 z-10 flex h-[38px] items-center border-b border-separator bg-block">
          <div className="w-[216px] shrink-0 px-4 text-[12px] text-text-3">
            {t('timeline.roomsHeader', { count: rooms.length })}
          </div>
          <div className="grid flex-1 grid-cols-12">
            {TIMELINE_HOURS.map((h) => (
              <div
                key={h}
                className="select-none pl-1.5 text-[11px] text-text-3"
              >
                {String(h).padStart(2, '0')}:00
              </div>
            ))}
          </div>
        </div>

        {/* 房间行 */}
        {rooms.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <p className="text-[14px] text-text-3">
              {hasFilters ? t('room.emptyFiltered') : t('room.emptyAll')}
            </p>
            {hasFilters ? (
              <button
                type="button"
                onClick={onResetFilters}
                className="mt-3 h-8 rounded-full bg-fill px-4 text-[12px] font-medium text-foreground mr-hover-fill"
              >
                {t('filter.resetFilters')}
              </button>
            ) : null}
          </div>
        ) : (
          rooms.map((room, roomIdx) => {
            const st = getRoomDayStatus(room, bookings, dateStr, nowMs, t)
            const roomBookings = bookings.filter(
              (b) => b.roomId === room.id && b.status === 'confirmed',
            )
            const metaParts = [
              t('common.people', { n: room.capacity }),
              room.floor,
              room.tags.join(' / '),
            ].filter(Boolean)

            const roomDrag =
              activeDrag && activeDrag.roomId === room.id ? activeDrag : null
            const dragRange = roomDrag
              ? (() => {
                  const startSlot = Math.min(
                    roomDrag.anchorSlot,
                    roomDrag.currentSlot,
                  )
                  const endSlot = Math.max(
                    roomDrag.anchorSlot,
                    roomDrag.currentSlot,
                  )
                  const slotCount = endSlot - startSlot + 1
                  const startMinutes = HALF_SLOTS[startSlot]
                  const durationMinutes = slotCount * DRAG_STEP_MINUTES
                  const endMinutes = startMinutes + durationMinutes
                  const leftPct = (startSlot / TOTAL_HALF_SLOTS) * 100
                  const widthPct = (slotCount / TOTAL_HALF_SLOTS) * 100
                  const exceeded = Boolean(
                    maxDurationMinutes && durationMinutes > maxDurationMinutes,
                  )
                  return {
                    slotCount,
                    startMinutes,
                    endMinutes,
                    durationMinutes,
                    leftPct,
                    widthPct,
                    exceeded,
                  }
                })()
              : null

            return (
              <div
                key={room.id}
                className="flex min-h-[78px] items-stretch border-b border-separator last:border-b-0"
              >
                {/* 左侧会议室信息 */}
                <div className="flex w-[216px] shrink-0 flex-col justify-center gap-0.5 px-4 py-3">
                  <div className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
                    <span
                      className={`h-[7px] w-[7px] shrink-0 rounded-full ${
                        st.busy ? 'bg-warning' : 'bg-brand'
                      }`}
                    />
                    <span className="truncate">{room.name}</span>
                  </div>
                  <div className="truncate text-[12px] text-text-3">
                    {metaParts.join(' · ')}
                  </div>
                  <div
                    className={`text-[11px] ${
                      st.busy ? 'text-warning-text' : 'text-primary-text'
                    }`}
                  >
                    {st.label}
                  </div>
                </div>

                {/* 右侧横向时间轨道（整小时悬停/单击 + 半小时刻度精细拖拽） */}
                <div className="relative grid flex-1 grid-cols-12">
                  {TIMELINE_HOURS.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onPointerDown={(e) => startSlotDrag(e, room.id, h)}
                      onClick={() => {
                        if (suppressClickRef.current) return
                        onSlotClick(room.id, h * 60, 60)
                      }}
                      title={t('timeline.slotTitle', {
                        room: room.name,
                        time: `${String(h).padStart(2, '0')}:00`,
                      })}
                      className="mr-tl-slot relative cursor-pointer border-l border-dashed border-separator bg-transparent p-0 text-left transition-colors"
                    >
                      <span className="mr-tl-slot-hint absolute inset-x-1 inset-y-2 flex items-center justify-center rounded-lg border border-dashed border-brand bg-canvas text-[11px] font-medium text-primary-text">
                        {t('timeline.slotHover')}
                      </span>
                    </button>
                  ))}

                  {/* 鼠标拖拽实时高亮选区（30 分钟半小时刻度步进） */}
                  {dragRange ? (
                    <div
                      data-testid="timeline-drag-selection"
                      style={{
                        left: `calc(${dragRange.leftPct}% + 1px)`,
                        width: `calc(${dragRange.widthPct}% - 2px)`,
                        boxShadow: `inset 3px 0 0 ${dragRange.exceeded ? 'var(--warning)' : 'var(--brand)'}`,
                      }}
                      className={`pointer-events-none absolute top-[9px] bottom-[9px] z-[4] flex flex-col justify-center overflow-hidden rounded-[10px] border py-1.5 ${
                        dragRange.slotCount <= 2 ? 'px-1.5' : 'px-2.5'
                      } ${
                        dragRange.exceeded
                          ? 'border-warning bg-warning-soft text-warning-text'
                          : 'border-brand bg-primary-soft text-primary-text'
                      }`}
                    >
                      {dragRange.slotCount === 1 ? (
                        <div className="truncate text-center text-[11px] font-semibold">
                          30m
                        </div>
                      ) : (
                        <>
                          <div className="truncate text-[12px] font-semibold">
                            {minutesToHHMM(dragRange.startMinutes)}–
                            {minutesToHHMM(dragRange.endMinutes)}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] opacity-85">
                            {formatDurationLabel(dragRange.durationMinutes)}
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}

                  {/* 当前时间绿线（仅首行顶部显示圆点，整条竖线贯通） */}
                  {showNowLine ? (
                    <div
                      className="pointer-events-none absolute top-0 bottom-0 z-[3] w-[1.5px] bg-brand"
                      style={{ left: `${nowLeftPct}%` }}
                    >
                      {roomIdx === 0 ? (
                        <span className="absolute -top-[3px] -left-[3px] h-[7px] w-[7px] rounded-full bg-brand" />
                      ) : null}
                    </div>
                  ) : null}

                  {/* 预约色块 */}
                  {roomBookings.map((booking) => {
                    const left = pctOnTimeline(booking.startMs, dateStr)
                    const right = pctOnTimeline(booking.endMs, dateStr)
                    const width = right - left
                    if (width <= 0.4) return null

                    const mine = isMyBooking(booking, currentUser)
                    const blockTone = mine
                      ? 'bg-primary-soft text-primary-text mr-hover-primary-soft'
                      : booking.masked
                        ? 'bg-fill-subtle text-text-3'
                        : 'bg-fill text-foreground mr-hover-fill'
                    const barColor = mine ? 'var(--brand)' : 'var(--text-4)'
                    const displayTitle = booking.masked
                      ? t('booking.privateOccupied')
                      : booking.title
                    const timeStr = `${formatHHMM(booking.startMs)}–${formatHHMM(booking.endMs)}`
                    const isNarrow = width <= 12
                    const tooltipText = `${displayTitle}\n${timeStr}${
                      !booking.masked && booking.organizerName
                        ? ` · ${booking.organizerName}`
                        : ''
                    }`

                    return (
                      <button
                        key={booking.id}
                        type="button"
                        title={tooltipText}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          onBookingClick(booking)
                        }}
                        style={{
                          left: `calc(${left}% + ${isNarrow ? 1 : 2}px)`,
                          width: `calc(${width}% - ${isNarrow ? 2 : 4}px)`,
                          boxShadow: `inset 3px 0 0 ${barColor}`,
                        }}
                        className={`mr-bk-block absolute top-[9px] bottom-[9px] z-[2] flex flex-col justify-center overflow-hidden rounded-[10px] py-1.5 text-left transition-transform ${
                          isNarrow ? 'px-1.5' : 'px-2.5'
                        } ${blockTone}`}
                      >
                        <div className="flex items-center gap-1 truncate text-[12px] font-semibold">
                          {booking.isPrivate ? (
                            <Lock className="h-3 w-3 shrink-0" />
                          ) : null}
                          <span className="truncate">{displayTitle}</span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] opacity-80">
                          {timeStr}
                          {!booking.masked && booking.organizerName
                            ? ` · ${booking.organizerName}`
                            : ''}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
