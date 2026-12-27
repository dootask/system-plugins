import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react'
import { Drawer } from '#/components/Drawer'
import { UserAvatar } from '#/components/UserAvatar'
import {
  ApiError,
  createBookingApi,
  fetchBookings,
  updateBookingApi,
} from '#/lib/api'
import {
  buildMsFromDateAndMinutes,
  formatDateHeading,
  formatHHMM,
  getBrowserTzOffset,
  getMinutesOfDay,
  hhmmToMinutes,
  minutesToHHMM,
  suggestNextStartMinutes,
  toDateStr,
} from '#/lib/client-time'
import {
  pickUsers,
  toastError,
  toastSuccess,
  useUnsavedGuard,
} from '#/lib/dootask'
import { useLocale, useT } from '#/lib/i18n'
import type {
  AuthUser,
  BookingDTO,
  PublicSettings,
  RepeatMode,
  RoomDTO,
  UserLite,
} from '#/lib/types'

export interface BookingDrawerPrefill {
  mode: 'create' | 'edit'
  roomId?: number
  dateStr?: string
  startMinutes?: number
  durationMinutes?: number
  booking?: BookingDTO
}

interface BookingDrawerProps {
  open: boolean
  prefill: BookingDrawerPrefill | null
  rooms: Array<RoomDTO>
  currentUser: AuthUser | null
  settings: PublicSettings
  dayDateStr: string
  dayBookings: Array<BookingDTO>
  onClose: () => void
  onSaved: (booking: BookingDTO) => void
}

const START_TIME_OPTIONS: Array<number> = Array.from(
  { length: 28 },
  (_, i) => 7 * 60 + i * 30, // 07:00 .. 20:30
)

const DURATION_CHIPS = [
  { minutes: 30, key: 'bookDrawer.dur30' as const },
  { minutes: 60, key: 'bookDrawer.dur60' as const },
  { minutes: 90, key: 'bookDrawer.dur90' as const },
  { minutes: 120, key: 'bookDrawer.dur120' as const },
]

const REMIND_OPTIONS = [15, 30, 10, 5, 60, 0]

export function BookingDrawer({
  open,
  prefill,
  rooms,
  currentUser,
  settings,
  dayDateStr,
  dayBookings,
  onClose,
  onSaved,
}: BookingDrawerProps) {
  const t = useT()
  const locale = useLocale()
  const titleInputRef = useRef<HTMLInputElement | null>(null)

  const enabledRooms = useMemo(() => rooms.filter((r) => r.enabled), [rooms])

  const isEdit = prefill?.mode === 'edit' && Boolean(prefill.booking)
  const editingBooking = prefill?.booking

  const [title, setTitle] = useState('')
  const [roomId, setRoomId] = useState<number>(0)
  const [dateStr, setDateStr] = useState(dayDateStr)
  const [startMinutes, setStartMinutes] = useState(10 * 60)
  const [durationMinutes, setDurationMinutes] = useState(60)
  const [attendees, setAttendees] = useState<Array<UserLite>>([])
  const [moreOpen, setMoreOpen] = useState(false)
  const [agenda, setAgenda] = useState('')
  const [repeat, setRepeat] = useState<RepeatMode>('none')
  const [repeatCount, setRepeatCount] = useState(4)
  const [skipConflicts, setSkipConflicts] = useState(true)
  const [remindMinutes, setRemindMinutes] = useState(15)
  const [isPrivate, setIsPrivate] = useState(false)
  const [withVideo, setWithVideo] = useState(false)
  const [meetingUrl, setMeetingUrl] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [dirty, setDirty] = useState(false)

  // 脱离宿主时手动添加参会人输入框
  const [showManualAdd, setShowManualAdd] = useState(false)
  const [manualInput, setManualInput] = useState('')

  // 当表单选择的日期与首页当前日期不同时，额外拉取该日预约用于实时冲突检测
  const [otherDateBookings, setOtherDateBookings] = useState<Array<BookingDTO>>(
    [],
  )

  useEffect(() => {
    if (!open || !prefill) return
    setDirty(false)
    setShowManualAdd(false)
    setManualInput('')

    if (prefill.mode === 'edit' && prefill.booking) {
      const b = prefill.booking
      setTitle(b.title)
      setRoomId(b.roomId)
      setDateStr(toDateStr(new Date(b.startMs)))
      const sMin = getMinutesOfDay(b.startMs)
      const dur = Math.max(
        15,
        Math.round((b.endMs - b.startMs) / 60_000),
      )
      setStartMinutes(sMin)
      setDurationMinutes(dur)
      const list: Array<UserLite> = b.attendeeIds.map((uid) => ({
        userid: uid,
        nickname:
          b.attendeeNames[String(uid)] ||
          t('common.userFallback', { id: uid }),
      }))
      setAttendees(list)
      setAgenda(b.agenda)
      setRepeat('none')
      setRepeatCount(4)
      setSkipConflicts(true)
      setRemindMinutes(b.remindMinutes)
      setIsPrivate(b.isPrivate)
      setWithVideo(b.withVideo)
      setMeetingUrl(b.meetingUrl)
      setMoreOpen(
        Boolean(b.agenda || b.isPrivate || b.withVideo || b.remindMinutes !== 15),
      )
    } else {
      const defaultRoom: RoomDTO | undefined =
        enabledRooms.find((r) => r.id === prefill.roomId) ?? enabledRooms.at(0)
      const targetDate = prefill.dateStr ?? dayDateStr
      const targetStart =
        prefill.startMinutes ?? suggestNextStartMinutes(targetDate, defaultRoom)
      setTitle('')
      setRoomId(defaultRoom?.id ?? 0)
      setDateStr(targetDate)
      setStartMinutes(targetStart)
      setDurationMinutes(prefill.durationMinutes ?? 60)
      setAttendees(
        currentUser
          ? [
              {
                userid: currentUser.userid,
                nickname: currentUser.nickname,
                avatar: currentUser.avatar,
              },
            ]
          : [],
      )
      setAgenda('')
      setRepeat('none')
      setRepeatCount(4)
      setSkipConflicts(true)
      setRemindMinutes(15)
      setIsPrivate(false)
      setWithVideo(false)
      setMeetingUrl('')
      setMoreOpen(false)
    }

    const timer = window.setTimeout(() => {
      titleInputRef.current?.focus()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [open, prefill, enabledRooms, currentUser, dayDateStr, t])

  useEffect(() => {
    if (!open || dateStr === dayDateStr) {
      setOtherDateBookings([])
      return
    }
    let cancelled = false
    void fetchBookings({ date: dateStr, tzOffset: getBrowserTzOffset() })
      .then((res) => {
        if (!cancelled) setOtherDateBookings(res.items)
      })
      .catch(() => {
        if (!cancelled) setOtherDateBookings([])
      })
    return () => {
      cancelled = true
    }
  }, [open, dateStr, dayDateStr])

  useUnsavedGuard(open && dirty, t('common.unsavedWarning'))

  const selectedRoom: RoomDTO | undefined = useMemo(
    () => rooms.find((r) => r.id === roomId) ?? enabledRooms.at(0),
    [rooms, enabledRooms, roomId],
  )

  const endMinutes = startMinutes + durationMinutes
  const startMs = buildMsFromDateAndMinutes(dateStr, startMinutes)
  const endMs = buildMsFromDateAndMinutes(dateStr, endMinutes)

  const checkPool = dateStr === dayDateStr ? dayBookings : otherDateBookings

  // 实时本地校验（冲突、开放时段、已过去、时长上限）
  const validationError = useMemo(() => {
    const nowMs = Date.now()
    if (endMs <= nowMs) {
      return t('bookDrawer.timeInPast')
    }
    if (durationMinutes > settings.maxDurationMinutes) {
      return t('bookDrawer.durationExceeded', {
        max: settings.maxDurationMinutes,
      })
    }
    if (selectedRoom) {
      const openStartMin = hhmmToMinutes(selectedRoom.openStart)
      const openEndMin = hhmmToMinutes(selectedRoom.openEnd)
      if (startMinutes < openStartMin || endMinutes > openEndMin) {
        return t('bookDrawer.outsideOpenHours', {
          openStart: selectedRoom.openStart,
          openEnd: selectedRoom.openEnd,
        })
      }
    }
    const conflict = checkPool.find(
      (b) =>
        b.roomId === roomId &&
        b.status === 'confirmed' &&
        (!isEdit || b.id !== editingBooking?.id) &&
        b.startMs < endMs &&
        b.endMs > startMs,
    )
    if (conflict) {
      const range = `${formatHHMM(conflict.startMs)}–${formatHHMM(conflict.endMs)}`
      if (conflict.masked) {
        return t('bookDrawer.conflictPrivate', { range })
      }
      return t('bookDrawer.conflictWith', { title: conflict.title, range })
    }
    return null
  }, [
    endMs,
    startMs,
    durationMinutes,
    settings.maxDurationMinutes,
    selectedRoom,
    startMinutes,
    endMinutes,
    checkPool,
    roomId,
    isEdit,
    editingBooking?.id,
    t,
  ])

  const timeOptions = useMemo(() => {
    if (START_TIME_OPTIONS.includes(startMinutes)) return START_TIME_OPTIONS
    return [...START_TIME_OPTIONS, startMinutes].sort((a, b) => a - b)
  }, [startMinutes])

  const moreSummary = useMemo(() => {
    const parts: Array<string> = []
    if (!isEdit && repeat === 'workdays') {
      parts.push(t('bookDrawer.summaryWorkdays', { n: repeatCount }))
    } else if (!isEdit && repeat === 'weekly') {
      parts.push(t('bookDrawer.summaryWeekly', { n: repeatCount }))
    }
    if (isPrivate) parts.push(t('bookDrawer.summaryPrivate'))
    if (withVideo) parts.push(t('bookDrawer.summaryVideo'))
    if (agenda.trim()) parts.push(t('bookDrawer.summaryAgenda'))
    if (remindMinutes === 0) parts.push(t('bookDrawer.summaryNoRemind'))
    return parts.length > 0
      ? parts.join(' · ')
      : t('bookDrawer.moreDefaultSummary')
  }, [isEdit, repeat, repeatCount, isPrivate, withVideo, agenda, remindMinutes, t])

  const handleSelectMembers = async () => {
    const selectedIds = attendees.map((a) => a.userid)
    const res = await pickUsers({ selected: selectedIds })
    if (res.status === 'picked') {
      setAttendees(res.users)
      setDirty(true)
    } else if (res.status === 'standalone') {
      setShowManualAdd((prev) => !prev)
    }
  }

  const handleManualAddAttendee = () => {
    const raw = manualInput.trim()
    if (!raw) return
    const num = Number.parseInt(raw, 10)
    let uid: number
    let nickname: string
    if (/^\d+$/.test(raw) && num > 0) {
      uid = num
      nickname = t('common.userFallback', { id: uid })
    } else {
      // 演示模式支持直接输入姓名，生成一个稳定的正整数 ID
      const existingMax = attendees.reduce(
        (acc, u) => Math.max(acc, u.userid),
        100,
      )
      uid = existingMax + 1
      nickname = raw
    }
    if (!attendees.some((a) => a.userid === uid)) {
      setAttendees((prev) => [...prev, { userid: uid, nickname }])
      setDirty(true)
    }
    setManualInput('')
  }

  const handleRemoveAttendee = (userid: number) => {
    setAttendees((prev) => prev.filter((a) => a.userid !== userid))
    setDirty(true)
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      void toastError(t('bookDrawer.titleRequired'))
      titleInputRef.current?.focus()
      return
    }
    if (!roomId || validationError) return

    setSubmitting(true)
    try {
      const attendeeIds = attendees.map((a) => a.userid)
      const attendeeNames: Record<string, string> = {}
      for (const a of attendees) {
        attendeeNames[String(a.userid)] = a.nickname
      }

      if (isEdit && editingBooking) {
        const res = await updateBookingApi(editingBooking.id, {
          roomId,
          title: cleanTitle,
          startMs,
          endMs,
          attendeeIds,
          attendeeNames,
          agenda: agenda.trim(),
          isPrivate,
          remindMinutes,
          withVideo,
          meetingUrl: withVideo ? meetingUrl.trim() : '',
          tzOffset: getBrowserTzOffset(),
        })
        setDirty(false)
        void toastSuccess(t('bookDrawer.updatedSuccess'))
        onSaved(res.item)
      } else {
        const res = await createBookingApi({
          roomId,
          title: cleanTitle,
          startMs,
          endMs,
          attendeeIds,
          attendeeNames,
          agenda: agenda.trim(),
          isPrivate,
          remindMinutes,
          withVideo,
          meetingUrl: withVideo ? meetingUrl.trim() : '',
          repeat,
          repeatCount: repeat === 'none' ? 1 : repeatCount,
          skipConflicts,
          source: 'app',
          tzOffset: getBrowserTzOffset(),
        })
        setDirty(false)
        if (res.skippedDates.length > 0) {
          void toastSuccess(
            t('bookDrawer.createdWithSkips', {
              count: res.items.length,
              dates: res.skippedDates.join(', '),
            }),
          )
        } else if (res.items.length > 1) {
          void toastSuccess(
            t('bookDrawer.createdSeriesSuccess', { count: res.items.length }),
          )
        } else {
          void toastSuccess(t('bookDrawer.createdSuccess'))
        }
        onSaved(res.item)
      }
    } catch (err) {
      if (err instanceof ApiError) {
        void toastError(err.message)
      } else {
        void toastError(t('common.networkError'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Drawer
      open={open}
      title={isEdit ? t('bookDrawer.editTitle') : t('bookDrawer.createTitle')}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-10 flex-1 whitespace-nowrap rounded-[10px] bg-fill px-4 text-[14px] font-medium text-foreground mr-hover-fill transition-colors md:h-9 md:flex-none md:rounded-lg md:text-[13px]"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={submitting || Boolean(validationError) || !roomId}
            onClick={() => void handleSubmit()}
            className="h-10 flex-1 whitespace-nowrap rounded-[10px] bg-brand px-5 text-[14px] font-medium text-white mr-hover-primary transition-colors disabled:opacity-45 md:h-9 md:flex-none md:rounded-lg md:text-[13px]"
          >
            {submitting
              ? t('bookDrawer.submitting')
              : isEdit
                ? t('bookDrawer.submitEdit')
                : t('bookDrawer.submitCreate')}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3.5"
      >
        {/* 1. 会议主题（默认聚焦，支持回车直接预订） */}
        <div>
          <input
            ref={titleInputRef}
            type="text"
            maxLength={200}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
              setDirty(true)
            }}
            placeholder={t('bookDrawer.titlePlaceholder')}
            className="mr-field-input hero"
          />
        </div>

        {/* 2. 会议室与日期时间 */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[12px] text-text-2">
            <span>{t('bookDrawer.room')}</span>
            <span className="text-text-3">
              {formatDateHeading(dateStr, t, locale)}
            </span>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_144px]">
            <select
              value={roomId}
              onChange={(e) => {
                setRoomId(Number(e.target.value))
                setDirty(true)
              }}
              className="mr-field-input min-w-0"
            >
              {enabledRooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {`${r.name} (${t('common.people', { n: r.capacity })}${r.tags.length > 0 ? ` · ${r.tags.join('/')}` : ''})`}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={dateStr}
              onChange={(e) => {
                if (e.target.value) {
                  setDateStr(e.target.value)
                  setDirty(true)
                }
              }}
              aria-label={t('bookDrawer.date')}
              className="mr-field-input min-w-0 max-w-full"
            />
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[12px] text-text-2">
            <span>{t('bookDrawer.time')}</span>
            <span
              className={
                validationError
                  ? 'truncate font-medium text-danger-text'
                  : 'font-medium text-primary-text'
              }
            >
              {validationError ??
                `${minutesToHHMM(startMinutes)} – ${minutesToHHMM(endMinutes)}`}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <select
              value={startMinutes}
              onChange={(e) => {
                setStartMinutes(Number(e.target.value))
                setDirty(true)
              }}
              className="mr-field-input"
            >
              {timeOptions.map((min) => (
                <option key={min} value={min}>
                  {t('bookDrawer.startLabel', { time: minutesToHHMM(min) })}
                </option>
              ))}
            </select>
            <div className="mr-field-input !flex items-center text-text-2">
              {t('bookDrawer.endLabel', { time: minutesToHHMM(endMinutes) })}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {DURATION_CHIPS.filter(
              (c) => c.minutes <= settings.maxDurationMinutes,
            ).map((chip) => {
              const active = durationMinutes === chip.minutes
              return (
                <button
                  key={chip.minutes}
                  type="button"
                  onClick={() => {
                    setDurationMinutes(chip.minutes)
                    setDirty(true)
                  }}
                  className={`h-7 rounded-full px-3 text-[12px] transition-colors ${
                    active
                      ? 'bg-primary-soft font-medium text-primary-text'
                      : 'bg-fill text-text-2 mr-hover-fill'
                  }`}
                >
                  {t(chip.key)}
                </button>
              )
            })}
            {!DURATION_CHIPS.some(
              (c) =>
                c.minutes <= settings.maxDurationMinutes &&
                c.minutes === durationMinutes,
            ) ? (
              <span className="inline-flex h-7 items-center rounded-full bg-primary-soft px-3 text-[12px] font-medium text-primary-text">
                {durationMinutes % 60 === 0
                  ? t('bookDrawer.durCustomHours', {
                      n: durationMinutes / 60,
                    })
                  : durationMinutes > 60 && durationMinutes % 30 === 0
                    ? t('bookDrawer.durCustomHours', {
                        n: (durationMinutes / 60).toFixed(1),
                      })
                    : t('bookDrawer.durCustomMinutes', {
                        n: durationMinutes,
                      })}
              </span>
            ) : null}
          </div>
        </div>

        {/* 3. 参会人 */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[12px] text-text-2">
            <span>{t('bookDrawer.attendees', { count: attendees.length })}</span>
            <span className="text-text-3">{t('bookDrawer.attendeesHint')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {attendees.map((u) => (
              <span
                key={u.userid}
                className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-block pl-1 pr-2 text-[13px] text-foreground"
              >
                <UserAvatar
                  userid={u.userid}
                  nickname={u.nickname}
                  avatar={u.avatar}
                  size={22}
                />
                <span className="max-w-[110px] truncate">{u.nickname}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveAttendee(u.userid)}
                  aria-label={t('common.delete')}
                  className="flex h-4 w-4 items-center justify-center rounded-full text-text-3 hover:bg-fill hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => void handleSelectMembers()}
              className="inline-flex h-[30px] items-center gap-1 rounded-full bg-fill px-3 text-[12px] font-medium text-foreground mr-hover-fill transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('bookDrawer.selectMembers')}
            </button>
          </div>

          {showManualAdd ? (
            <div className="mt-2 flex items-center gap-2">
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleManualAddAttendee()
                  }
                }}
                placeholder={t('bookDrawer.manualAddPlaceholder')}
                className="mr-field-input compact-flex"
              />
              <button
                type="button"
                onClick={handleManualAddAttendee}
                className="h-8 shrink-0 rounded-lg bg-primary-soft px-3 text-[12px] font-medium text-primary-text"
              >
                {t('bookDrawer.manualAddBtn')}
              </button>
            </div>
          ) : null}
        </div>

        {/* 4. 渐进披露：更多选项折叠行 */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-3 rounded-xl bg-block px-3.5 py-3 text-left mr-hover-fill transition-colors"
          >
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-foreground">
                {t('bookDrawer.moreOptions')}
              </div>
              <div className="mt-0.5 truncate text-[12px] text-text-3">
                {moreSummary}
              </div>
            </div>
            {moreOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-text-3" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-text-3" />
            )}
          </button>

          {moreOpen ? (
            <div className="mt-2.5 flex flex-col gap-3.5 rounded-[14px] bg-block p-3.5">
              {/* 议程备注 */}
              <div>
                <label className="mb-1.5 block text-[12px] text-text-2">
                  {t('bookDrawer.agenda')}
                </label>
                <textarea
                  value={agenda}
                  maxLength={2000}
                  onChange={(e) => {
                    setAgenda(e.target.value)
                    setDirty(true)
                  }}
                  placeholder={t('bookDrawer.agendaPlaceholder')}
                  className="mr-field-textarea"
                />
              </div>

              {/* 重复预订 & 会前提醒 */}
              <div
                className={`grid gap-2.5 ${isEdit ? 'grid-cols-1' : 'grid-cols-2'}`}
              >
                {!isEdit ? (
                  <div>
                    <label className="mb-1.5 block text-[12px] text-text-2">
                      {t('bookDrawer.repeat')}
                    </label>
                    <select
                      value={repeat}
                      onChange={(e) => {
                        setRepeat(e.target.value as RepeatMode)
                        setDirty(true)
                      }}
                      className="mr-field-input"
                    >
                      <option value="none">{t('bookDrawer.repeatNone')}</option>
                      <option value="workdays">
                        {t('bookDrawer.repeatWorkdays')}
                      </option>
                      <option value="weekly">
                        {t('bookDrawer.repeatWeekly')}
                      </option>
                    </select>
                  </div>
                ) : null}

                <div>
                  <label className="mb-1.5 block text-[12px] text-text-2">
                    {t('bookDrawer.remind')}
                  </label>
                  <select
                    value={remindMinutes}
                    onChange={(e) => {
                      setRemindMinutes(Number(e.target.value))
                      setDirty(true)
                    }}
                    className="mr-field-input"
                  >
                    {REMIND_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        {m === 0
                          ? t('bookDrawer.remindNone')
                          : t('bookDrawer.remindMin', { n: m })}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!isEdit && repeat !== 'none' ? (
                <div className="flex flex-col gap-2.5 rounded-xl bg-canvas p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-foreground">
                      {t('bookDrawer.repeatCount')}
                    </span>
                    <select
                      value={repeatCount}
                      onChange={(e) => {
                        setRepeatCount(Number(e.target.value))
                        setDirty(true)
                      }}
                      className="mr-field-input compact"
                    >
                      {Array.from({ length: 11 }, (_, i) => i + 2).map((n) => (
                        <option key={n} value={n}>
                          {t('bookDrawer.repeatCountUnit', { n })}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[13px] font-medium text-foreground">
                        {t('bookDrawer.skipConflicts')}
                      </div>
                      <div className="text-[12px] text-text-3">
                        {t('bookDrawer.skipConflictsDesc')}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label={t('bookDrawer.skipConflicts')}
                      aria-checked={skipConflicts}
                      onClick={() => {
                        setSkipConflicts((v) => !v)
                        setDirty(true)
                      }}
                      className="mr-switch"
                    />
                  </div>
                </div>
              ) : null}

              {/* 私密会议 */}
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13px] font-medium text-foreground">
                    {t('bookDrawer.private')}
                  </div>
                  <div className="text-[12px] text-text-3">
                    {t('bookDrawer.privateDesc')}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={t('bookDrawer.private')}
                  aria-checked={isPrivate}
                  onClick={() => {
                    setIsPrivate((v) => !v)
                    setDirty(true)
                  }}
                  className="mr-switch"
                />
              </div>

              {/* 关联视频会议 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[13px] font-medium text-foreground">
                      {t('bookDrawer.withVideo')}
                    </div>
                    <div className="text-[12px] text-text-3">
                      {t('bookDrawer.withVideoDesc')}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('bookDrawer.withVideo')}
                    aria-checked={withVideo}
                    onClick={() => {
                      setWithVideo((v) => !v)
                      setDirty(true)
                    }}
                    className="mr-switch"
                  />
                </div>
                {withVideo ? (
                  <input
                    type="url"
                    maxLength={500}
                    value={meetingUrl}
                    onChange={(e) => {
                      setMeetingUrl(e.target.value)
                      setDirty(true)
                    }}
                    placeholder={t('bookDrawer.meetingUrlPlaceholder')}
                    className="mr-field-input"
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </form>
    </Drawer>
  )
}
