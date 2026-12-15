import { useCallback, useEffect, useMemo, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  Check,
  Clock,
  Globe,
  Lock,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  Users,
} from 'lucide-react'
import {
  ApiError,
  displayCheckin,
  displayEndEarly,
  displayQuickBook,
  fetchDisplayState,
} from '#/lib/api'
import type { DisplayStateResponse } from '#/lib/api'
import {
  formatDateHeading,
  formatHHMM,
  formatHHMMSS,
  getBrowserTzOffset,
  todayDateStr,
} from '#/lib/client-time'
import {
  applyDocumentTheme,
  confirmDialog,
  toastError,
  toastSuccess,
} from '#/lib/dootask'
import { isZhLocale, useLocale, useSetLocale, useT } from '#/lib/i18n'

export const Route = createFileRoute('/display/$token')({
  component: DoorTabletDisplayPage,
})

type DisplayThemePref = 'auto' | 'light' | 'dark'
const QUICK_DURATIONS = [15, 30, 45] as const

function DoorTabletDisplayPage() {
  const { token } = Route.useParams()
  const t = useT()
  const locale = useLocale()
  const setLocale = useSetLocale()

  const [state, setState] = useState<DisplayStateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [themePref, setThemePref] = useState<DisplayThemePref>('auto')

  // 初始化主题偏好（支持自动随系统切换或手动切换浅/深色）
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('meeting-room:display-theme')
      if (saved === 'light' || saved === 'dark' || saved === 'auto') {
        setThemePref(saved)
      }
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    const sync = () => {
      if (themePref === 'auto') {
        const prefersDark = window.matchMedia(
          '(prefers-color-scheme: dark)',
        ).matches
        applyDocumentTheme(prefersDark ? 'dark' : 'light')
      } else {
        applyDocumentTheme(themePref)
      }
    }
    sync()
    try {
      window.localStorage.setItem('meeting-room:display-theme', themePref)
    } catch {
      /* ignore */
    }
    if (themePref !== 'auto') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [themePref])

  // 每秒驱动大号实时时钟
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const loadState = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const res = await fetchDisplayState(token, getBrowserTzOffset())
        setState(res)
        setErrorCode(null)
        setErrorMsg(null)
      } catch (err) {
        if (err instanceof ApiError) {
          setErrorCode(err.code ?? String(err.status))
          setErrorMsg(err.message)
        } else {
          setErrorCode('NETWORK_ERROR')
          setErrorMsg(t('common.networkError'))
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [token, t],
  )

  // 首次加载 + 每 30 秒静默刷新
  useEffect(() => {
    void loadState(false)
    const timer = window.setInterval(() => {
      void loadState(true)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [loadState])

  // 更新标签页标题
  useEffect(() => {
    if (state?.room.name) {
      document.title = `${state.room.name} · ${t('display.title')}`
    } else {
      document.title = t('display.title')
    }
  }, [state?.room.name, t])

  const room = state?.room ?? null
  const current = useMemo(() => {
    if (!state) return null
    const live = state.todayBookings.find(
      (b) => b.status === 'confirmed' && b.startMs <= nowMs && b.endMs > nowMs,
    )
    return live ?? null
  }, [state, nowMs])

  const next = useMemo(() => {
    if (!state) return null
    return (
      state.todayBookings.find(
        (b) => b.status === 'confirmed' && b.startMs > nowMs,
      ) ?? null
    )
  }, [state, nowMs])

  const isDisabled = room ? !room.enabled : false
  const isBusy = Boolean(current)

  // 判断当前或 15 分钟内即将开始的预约是否可签到
  const checkinCandidate = useMemo(() => {
    if (current && !current.checkedInAt) return current
    if (
      !current &&
      next &&
      !next.checkedInAt &&
      next.startMs - nowMs <= 15 * 60_000
    ) {
      return next
    }
    return null
  }, [current, next, nowMs])

  const handleQuickBook = async (durationMinutes: 15 | 30 | 45) => {
    setBusyAction(`book-${durationMinutes}`)
    try {
      await displayQuickBook(token, {
        durationMinutes,
        title: t('display.quickUseDefaultTitle'),
      })
      void toastSuccess(t('display.quickUseSuccess', { min: durationMinutes }))
      await loadState(true)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyAction(null)
    }
  }

  const handleCheckin = async () => {
    setBusyAction('checkin')
    try {
      await displayCheckin(token)
      void toastSuccess(t('detail.checkinSuccess'))
      await loadState(true)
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
      title: t('display.endEarlyBtn'),
      content: t('display.endEarlyConfirm'),
      okText: t('display.endEarlyBtn'),
      cancelText: t('common.cancel'),
      okType: 'primary',
    })
    if (!ok) return
    setBusyAction('endEarly')
    try {
      await displayEndEarly(token)
      void toastSuccess(t('detail.endEarlySuccess'))
      await loadState(true)
    } catch (err) {
      void toastError(
        err instanceof ApiError ? err.message : t('common.networkError'),
      )
    } finally {
      setBusyAction(null)
    }
  }

  const cycleTheme = () => {
    setThemePref((prev) =>
      prev === 'auto' ? 'light' : prev === 'light' ? 'dark' : 'auto',
    )
  }

  const toggleLanguage = () => {
    setLocale(isZhLocale(locale) ? 'en' : 'zh')
  }

  if (loading && !state) {
    return (
      <div className="flex h-dvh w-screen items-center justify-center bg-canvas text-text-3">
        <div className="flex items-center gap-2 text-[16px]">
          <RefreshCw className="h-5 w-5 animate-spin" />
          <span>{t('common.loading')}</span>
        </div>
      </div>
    )
  }

  if (!room) {
    return (
      <div className="flex h-dvh w-screen items-center justify-center bg-canvas p-6 text-foreground">
        <div className="max-w-md rounded-3xl bg-block p-8 text-center">
          <div className="text-[20px] font-semibold">
            {errorCode === 'DISPLAY_TOKEN_NOT_FOUND'
              ? t('display.invalidToken')
              : (errorMsg ?? t('display.invalidToken'))}
          </div>
          <p className="mt-2 text-[14px] text-text-2">
            {t('display.invalidTokenDesc')}
          </p>
          <button
            type="button"
            onClick={() => void loadState(false)}
            className="mt-5 h-10 rounded-xl bg-brand px-6 text-[14px] font-medium text-white mr-hover-primary"
          >
            {t('common.retry')}
          </button>
        </div>
      </div>
    )
  }

  // 主状态语义色块（空闲：主题绿；使用中：暖琥珀；停用：中性灰）
  const heroBgStyle: React.CSSProperties = isDisabled
    ? { background: 'var(--block-2)', color: 'var(--text)' }
    : isBusy
      ? {
          background:
            'linear-gradient(145deg, #c97b0c 0%, #a85c04 100%)',
          color: '#ffffff',
        }
      : {
          background:
            'linear-gradient(145deg, #4b8f36 0%, #2f6f20 100%)',
          color: '#ffffff',
        }

  const remainingMin = current
    ? Math.max(1, Math.ceil((current.endMs - nowMs) / 60_000))
    : 0
  const maxFreeMinutes = next
    ? Math.floor((next.startMs - nowMs) / 60_000)
    : 999

  return (
    <div className="flex min-h-dvh w-full flex-col bg-canvas text-foreground lg:h-dvh lg:flex-row lg:overflow-hidden">
      {/* 左侧主语义大色块 */}
      <section
        style={heroBgStyle}
        className="flex flex-1 flex-col justify-between p-6 sm:p-8 lg:p-11"
      >
        {/* 顶行：房间基础信息 + 实时大时钟 */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="m-0 text-[30px] font-bold tracking-tight sm:text-[38px]">
                {room.name}
              </h1>
              {room.floor ? (
                <span className="rounded-full bg-white/18 px-3 py-1 text-[13px] font-medium backdrop-blur-xs">
                  {room.floor}
                </span>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[15px] opacity-90">
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4" />
                {t('common.people', { n: room.capacity })}
              </span>
              {room.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-white/14 px-2.5 py-0.5 text-[13px]"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div className="text-right">
            <div className="font-mono text-[38px] leading-none font-bold tracking-tight tabular-nums sm:text-[48px]">
              {formatHHMMSS(nowMs)}
            </div>
            <div className="mt-1.5 text-[14px] opacity-85">
              {formatDateHeading(todayDateStr(nowMs), t, locale, nowMs)}
            </div>
          </div>
        </div>

        {/* 中部核心状态区 */}
        <div className="my-8 lg:my-0">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/18 px-4 py-1.5 text-[15px] font-semibold">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                isDisabled
                  ? 'bg-text-4'
                  : isBusy
                    ? 'bg-amber-200'
                    : 'bg-lime-200'
              }`}
            />
            {isDisabled
              ? t('display.status.disabled')
              : isBusy
                ? t('display.status.busy')
                : t('display.status.free')}
          </div>

          {isDisabled ? (
            <p className="mt-4 text-[22px] font-medium opacity-80">
              {room.description || t('room.status.disabled')}
            </p>
          ) : current ? (
            <div className="mt-4">
              <div className="flex items-center gap-2.5 text-[28px] leading-tight font-bold sm:text-[38px]">
                {current.isPrivate ? (
                  <Lock className="h-7 w-7 shrink-0 opacity-90" />
                ) : null}
                <span className="line-clamp-2">
                  {current.masked
                    ? t('booking.privateTitle')
                    : current.title}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[18px] opacity-90">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Clock className="h-5 w-5" />
                  {formatHHMM(current.startMs)} – {formatHHMM(current.endMs)}
                </span>
                <span>{t('display.remainingMin', { min: remainingMin })}</span>
                {current.organizerName ? (
                  <span>{current.organizerName}</span>
                ) : null}
                {current.checkedInAt ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-3 py-0.5 text-[13px] font-medium">
                    <Check className="h-3.5 w-3.5" />
                    {t('display.checkedInBadge')}
                  </span>
                ) : null}
              </div>

              {state?.settings.autoReleaseEnabled && !current.checkedInAt ? (
                <div className="mt-4 inline-block rounded-xl bg-black/20 px-4 py-2 text-[14px]">
                  {t('display.checkinRequiredHint', {
                    min: state.settings.autoReleaseMinutes,
                  })}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mt-4">
              <div className="text-[28px] font-bold sm:text-[36px]">
                {next
                  ? t('display.freeUntil', { time: formatHHMM(next.startMs) })
                  : t('display.freeAllDay')}
              </div>
              {room.description ? (
                <p className="mt-2 max-w-xl text-[15px] opacity-85">
                  {room.description}
                </p>
              ) : null}
            </div>
          )}
        </div>

        {/* 底部一键快捷操作区 */}
        <div>
          {!isDisabled && !current ? (
            <div>
              <div className="mb-3 text-[13px] font-medium tracking-wide uppercase opacity-80">
                {t('display.quickUseTitle')}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {QUICK_DURATIONS.map((min) => {
                  const tooLong = maxFreeMinutes < min
                  return (
                    <button
                      key={min}
                      type="button"
                      disabled={busyAction !== null || tooLong}
                      onClick={() => void handleQuickBook(min)}
                      className="h-14 min-w-[128px] rounded-2xl bg-white px-6 text-[17px] font-semibold text-[#1f2329] shadow-sm transition-transform active:scale-[0.98] disabled:opacity-40"
                    >
                      {t('display.quickUseBtn', { min })}
                    </button>
                  )
                })}
                {checkinCandidate ? (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleCheckin()}
                    className="inline-flex h-14 items-center gap-2 rounded-2xl bg-white/22 px-6 text-[16px] font-semibold text-white backdrop-blur-xs transition-opacity hover:bg-white/30 disabled:opacity-45"
                  >
                    <Check className="h-5 w-5" />
                    {t('display.checkinBtn')}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {!isDisabled && current ? (
            <div className="flex flex-wrap items-center gap-3">
              {!current.checkedInAt ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleCheckin()}
                  className="inline-flex h-14 items-center gap-2 rounded-2xl bg-white px-7 text-[17px] font-semibold text-[#1f2329] shadow-sm transition-transform active:scale-[0.98] disabled:opacity-45"
                >
                  <Check className="h-5 w-5" />
                  {t('display.checkinBtn')}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleEndEarly()}
                className="h-14 rounded-2xl bg-white/22 px-7 text-[17px] font-semibold text-white backdrop-blur-xs transition-colors hover:bg-white/30 disabled:opacity-45"
              >
                {t('display.endEarlyBtn')}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {/* 右侧日程与控制面板 */}
      <aside className="flex w-full shrink-0 flex-col justify-between bg-canvas p-6 lg:w-[380px] lg:border-l lg:border-separator lg:p-7">
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 下一场预告 */}
          <div className="rounded-2xl bg-block p-4">
            <div className="text-[12px] font-medium text-text-3">
              {t('display.nextUp')}
            </div>
            {next ? (
              <div className="mt-2">
                <div className="flex items-center gap-1.5 text-[16px] font-semibold text-foreground">
                  {next.isPrivate ? (
                    <Lock className="h-4 w-4 shrink-0 text-text-3" />
                  ) : null}
                  <span className="truncate">
                    {next.masked ? t('booking.privateTitle') : next.title}
                  </span>
                </div>
                <div className="mt-1 text-[13px] text-text-2 tabular-nums">
                  {formatHHMM(next.startMs)} – {formatHHMM(next.endMs)}
                  {next.organizerName ? ` · ${next.organizerName}` : ''}
                </div>
              </div>
            ) : (
              <div className="mt-2 text-[14px] text-text-2">
                {t('display.noNext')}
              </div>
            )}
          </div>

          {/* 今日日程 */}
          <div className="mt-5 flex min-h-0 flex-1 flex-col">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[12px] font-medium text-text-3">
                {t('display.todaySchedule')}
              </span>
              <span className="text-[11px] text-text-3">
                {t('display.autoRefreshNote')}
              </span>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-1">
              {(state?.todayBookings ?? []).length === 0 ? (
                <div className="rounded-2xl bg-block px-4 py-8 text-center text-[13px] text-text-3">
                  {t('display.noScheduleToday')}
                </div>
              ) : (
                state?.todayBookings.map((b) => {
                  const isLiveItem =
                    b.status === 'confirmed' &&
                    b.startMs <= nowMs &&
                    b.endMs > nowMs
                  const isPastItem =
                    b.status === 'ended_early' || b.endMs <= nowMs
                  return (
                    <div
                      key={b.id}
                      className={`rounded-xl px-3.5 py-3 ${
                        isLiveItem
                          ? 'bg-warning-soft text-warning-text'
                          : isPastItem
                            ? 'bg-block opacity-55'
                            : 'bg-block'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold tabular-nums">
                          {formatHHMM(b.startMs)} – {formatHHMM(b.endMs)}
                        </span>
                        {isLiveItem ? (
                          <span className="rounded-full bg-warning px-2 py-0.5 text-[10px] font-semibold text-white">
                            {t('booking.status.live')}
                          </span>
                        ) : b.status === 'ended_early' ? (
                          <span className="text-[11px] text-text-3">
                            {t('booking.status.ended_early')}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex items-center gap-1 truncate text-[14px] font-medium text-foreground">
                        {b.isPrivate ? (
                          <Lock className="h-3.5 w-3.5 shrink-0 text-text-3" />
                        ) : null}
                        <span className="truncate">
                          {b.masked ? t('booking.privateTitle') : b.title}
                        </span>
                      </div>
                      {b.organizerName ? (
                        <div className="mt-0.5 truncate text-[12px] text-text-3">
                          {b.organizerName}
                        </div>
                      ) : null}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>

        {/* 底部主题/语言/手动刷新控制栏 */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-separator pt-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={cycleTheme}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-fill px-2.5 text-[12px] text-text-2 mr-hover-fill hover:text-foreground"
            >
              {themePref === 'auto' ? (
                <Monitor className="h-3.5 w-3.5" />
              ) : themePref === 'dark' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
              {themePref === 'auto'
                ? t('display.themeAuto')
                : themePref === 'dark'
                  ? t('display.themeDark')
                  : t('display.themeLight')}
            </button>

            <button
              type="button"
              onClick={toggleLanguage}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-fill px-2.5 text-[12px] text-text-2 mr-hover-fill hover:text-foreground"
            >
              <Globe className="h-3.5 w-3.5" />
              {isZhLocale(locale) ? 'EN' : '中文'}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadState(true)}
            aria-label={t('common.refresh')}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-fill px-2.5 text-[12px] text-text-2 mr-hover-fill hover:text-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('common.refresh')}
          </button>
        </div>
      </aside>
    </div>
  )
}
