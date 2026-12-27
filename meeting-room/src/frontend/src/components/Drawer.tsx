import { useEffect, useState } from 'react'
import { ChevronLeft, X } from 'lucide-react'
import { useBackLayer } from '#/lib/back-intercept'
import { holdDrawerCapsule } from '#/lib/host-layout'
import { useT } from '#/lib/i18n'

const DRAWER_TRANSITION_MS = 230

interface DrawerProps {
  open: boolean
  title: string
  onClose: () => void
  headerExtra?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  /** 默认 500px，宽屏侧边抽屉宽度 */
  widthClassName?: string
}

/**
 * 统一响应抽屉：
 * - 桌面端（>= 768px）：右侧平滑滑入/滑出 500px，带半透明淡入淡出遮罩，左侧显示 `×`，自动移位/避让 DooTask 胶囊；
 * - 移动端（< 768px）：全屏覆盖平滑推入/推出，左侧显示返回箭头 `←`，底部留出 `--safe-bottom`；
 * - 注册到集中式返回栈（useBackLayer），且切走/blur 不自动关闭（保活兼容）。
 */
export function Drawer({
  open,
  title,
  onClose,
  headerExtra,
  footer,
  children,
  widthClassName = 'md:w-[500px]',
}: DrawerProps) {
  const t = useT()
  const [mounted, setMounted] = useState(open)
  const [entered, setEntered] = useState(false)

  useBackLayer(open, onClose, { escape: true })

  useEffect(() => {
    if (!open) return
    return holdDrawerCapsule()
  }, [open])

  useEffect(() => {
    if (open) {
      setMounted(true)
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setEntered(true)
        })
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        window.cancelAnimationFrame(raf2)
      }
    }

    setEntered(false)
    if (!mounted) return
    const timer = window.setTimeout(() => {
      setMounted(false)
    }, DRAWER_TRANSITION_MS)
    return () => window.clearTimeout(timer)
  }, [open, mounted])

  if (!mounted) return null

  const state = entered ? 'open' : 'closed'

  return (
    <div
      className={`fixed inset-0 z-40 flex justify-end ${
        entered ? '' : 'pointer-events-none'
      }`}
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        data-state={state}
        className="mr-drawer-backdrop absolute inset-0 hidden bg-mask md:block"
        onClick={onClose}
      />
      <div
        data-state={state}
        className={`mr-drawer-panel relative z-10 flex h-full w-full flex-col bg-canvas ${widthClassName}`}
        style={{ boxShadow: 'var(--drawer-shadow)' }}
      >
        <header className="mr-drawer-header">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('nav.close')}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-2 mr-hover-fill transition-colors hover:text-foreground"
          >
            <ChevronLeft className="h-5 w-5 md:hidden" />
            <X className="hidden h-[18px] w-[18px] md:block" />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-[17px] font-semibold text-foreground">
            {title}
          </h2>
          {headerExtra ? (
            <div className="flex shrink-0 items-center gap-2">
              {headerExtra}
            </div>
          ) : null}
        </header>

        <div className="flex-1 overflow-x-hidden overflow-y-auto px-4 pt-1 pb-5 md:px-6">
          {children}
        </div>

        {footer ? (
          <footer
            className="flex shrink-0 items-center justify-end gap-2 border-t border-separator px-4 pt-3 md:px-6"
            style={{ paddingBottom: 'calc(16px + var(--safe-bottom))' }}
          >
            {footer}
          </footer>
        ) : null}
      </div>
    </div>
  )
}
