import { useNavigate } from '@tanstack/react-router'
import { Loader2, Square } from 'lucide-react'
import { useT } from '#/lib/i18n'
import {
  formatDurationMMSS,
  useRecordingManager,
} from '#/lib/recording-manager'

/**
 * 底部居中极简悬浮录音条：
 * - 只要全局存在活跃录音，且当前页面未打开该场预约详情，即自动显示；
 * - 距底部 calc(var(--safe-area-bottom, 0px) + 16px)，避开右上胶囊与右下 AI 悬浮球；
 * - 移动端限制最大宽度 calc(100vw - 24px)，保证双端零横向溢出。
 */
export function FloatingRecordingBar() {
  const t = useT()
  const navigate = useNavigate()
  const { session, activeDetailBookingId, openBooking, stop } =
    useRecordingManager()

  if (!session || activeDetailBookingId === session.bookingId) {
    return null
  }

  const isFinishing = session.status === 'finishing'
  const isStarting = session.status === 'starting'

  const handleReturn = async () => {
    const handled = await openBooking(session.bookingId)
    if (!handled) {
      void navigate({
        to: '/bookings',
        search: { id: session.bookingId },
      })
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-1/2 z-40 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2 overflow-hidden rounded-full border border-separator bg-overlay px-3 py-1.5 mr-animate-fade"
      style={{
        bottom: 'calc(var(--safe-area-bottom, 0px) + 16px)',
        boxShadow: 'var(--overlay-shadow)',
      }}
    >
      <span
        className={`h-2.5 w-2.5 shrink-0 rounded-full bg-danger ${
          session.status === 'recording' ? 'mr-rec-dot' : 'opacity-45'
        }`}
      />

      <span className="min-w-0 max-w-[104px] truncate text-[12.5px] font-medium text-foreground sm:max-w-[180px]">
        {session.bookingTitle}
      </span>

      <span className="shrink-0 font-mono text-[12px] font-semibold tabular-nums text-text-2">
        {formatDurationMMSS(session.elapsedSec)}
      </span>

      <button
        type="button"
        onClick={() => void handleReturn()}
        className="inline-flex h-7 shrink-0 items-center rounded-full bg-fill px-2.5 text-[12px] font-medium whitespace-nowrap text-foreground mr-hover-fill transition-colors"
      >
        {t('ai.floatingReturnMeeting')}
      </button>

      <button
        type="button"
        disabled={isStarting || isFinishing}
        onClick={() => void stop()}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-danger px-2.5 text-[12px] font-medium whitespace-nowrap text-white transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {isFinishing ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Square className="h-2.5 w-2.5 fill-current" />
        )}
        <span>{t('ai.floatingStop')}</span>
      </button>
    </div>
  )
}
