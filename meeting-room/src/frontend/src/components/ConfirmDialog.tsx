import { useEffect, useState } from 'react'
import { useBackLayer } from '#/lib/back-intercept'
import { registerStandaloneConfirm } from '#/lib/dootask'
import type { ConfirmOptions } from '#/lib/dootask'
import { useT } from '#/lib/i18n'

interface PendingConfirm {
  opts: ConfirmOptions
  resolve: (value: boolean) => void
}

/**
 * 脱离 DooTask 宿主时的确认对话框承载层（宿主打通时走 SDK dialog.confirm）。
 * 弹窗居中在 [--overlay-top, 100dvh - --safe-bottom] 区域内，避让刘海与胶囊。
 */
export function StandaloneConfirmHost() {
  const t = useT()
  const [pending, setPending] = useState<PendingConfirm | null>(null)

  useEffect(() => {
    registerStandaloneConfirm((opts) => {
      return new Promise<boolean>((resolve) => {
        setPending({ opts, resolve })
      })
    })
    return () => {
      registerStandaloneConfirm(null)
    }
  }, [])

  const close = (result: boolean) => {
    if (!pending) return
    const { resolve } = pending
    setPending(null)
    resolve(result)
  }

  useBackLayer(Boolean(pending), () => close(false))

  if (!pending) return null

  const { opts } = pending
  const okBg =
    opts.okType === 'danger'
      ? 'bg-danger text-white'
      : opts.okType === 'warning'
        ? 'bg-warning text-white'
        : 'bg-brand text-white mr-hover-primary'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 mr-animate-fade"
      style={{
        paddingTop: 'calc(var(--overlay-top) + 16px)',
        paddingBottom: 'calc(var(--safe-bottom) + 16px)',
      }}
      role="alertdialog"
      aria-modal="true"
    >
      <div
        className="absolute inset-0 bg-mask"
        onClick={() => close(false)}
      />
      <div
        className="relative z-10 w-full max-w-[380px] rounded-2xl bg-overlay p-5"
        style={{
          boxShadow: 'var(--overlay-shadow)',
          maxHeight:
            'calc(100dvh - 2rem - var(--overlay-top) - var(--safe-bottom))',
        }}
      >
        <h3 className="text-[16px] font-semibold text-foreground">
          {opts.title}
        </h3>
        {opts.content ? (
          <p className="mt-2 whitespace-pre-line text-[13px] leading-relaxed text-text-2">
            {opts.content}
          </p>
        ) : null}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => close(false)}
            className="h-9 rounded-lg bg-fill px-4 text-[13px] font-medium text-foreground mr-hover-fill transition-colors"
          >
            {opts.cancelText ?? t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={() => close(true)}
            className={`h-9 rounded-lg px-4 text-[13px] font-medium transition-opacity hover:opacity-90 ${okBg}`}
          >
            {opts.okText ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

interface SeriesCancelModalProps {
  open: boolean
  title: string
  onClose: () => void
  onSelect: (scope: 'single' | 'series') => void
}

/** 周期重复预约取消弹窗：让用户明确选择「仅取消本场」或「取消系列未开始场次」 */
export function SeriesCancelModal({
  open,
  title,
  onClose,
  onSelect,
}: SeriesCancelModalProps) {
  const t = useT()
  useBackLayer(open, onClose)

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 mr-animate-fade"
      style={{
        paddingTop: 'calc(var(--overlay-top) + 16px)',
        paddingBottom: 'calc(var(--safe-bottom) + 16px)',
      }}
      role="dialog"
      aria-modal="true"
    >
      <div className="absolute inset-0 bg-mask" onClick={onClose} />
      <div
        className="relative z-10 w-full max-w-[400px] rounded-2xl bg-overlay p-5"
        style={{ boxShadow: 'var(--overlay-shadow)' }}
      >
        <h3 className="text-[16px] font-semibold text-foreground">
          {t('detail.cancelSeriesTitle')}
        </h3>
        <p className="mt-1.5 text-[13px] text-text-2">
          {t('detail.cancelSeriesDesc')}
        </p>
        <p className="mt-1 truncate text-[12px] text-text-3">{title}</p>

        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onSelect('single')}
            className="flex h-10 w-full items-center justify-center rounded-xl bg-danger-soft text-[14px] font-medium text-danger-text transition-opacity hover:opacity-85"
          >
            {t('detail.cancelSingle')}
          </button>
          <button
            type="button"
            onClick={() => onSelect('series')}
            className="flex h-10 w-full items-center justify-center rounded-xl bg-danger text-[14px] font-medium text-white transition-opacity hover:opacity-90"
          >
            {t('detail.cancelSeries')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mt-1 flex h-10 w-full items-center justify-center rounded-xl bg-fill text-[14px] font-medium text-foreground mr-hover-fill transition-colors"
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
