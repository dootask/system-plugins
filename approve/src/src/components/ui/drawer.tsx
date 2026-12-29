import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, X } from 'lucide-react'
import { cn } from '#/lib/utils'
import { useAnimatedPresence } from '#/lib/use-animated-presence'
import { useBackLayer } from '#/lib/back-intercept'
import { holdDrawerCapsule } from '#/lib/host-layout'
import { useT } from '#/lib/i18n/context'

export interface DrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  /** 标题旁徽标（如状态胶囊），避免与右上角宿主胶囊冲突 */
  headerBadge?: React.ReactNode
  /** 右侧抽屉桌面宽度类名，默认 md:max-w-[560px] */
  sizeClassName?: string
  /** 嵌套抽屉可传更高层级，默认 z-50 */
  zIndexClassName?: string
  /** 阻止点击遮罩/Esc 关闭（如提交进行中） */
  preventClose?: boolean
  /** 抽屉底部吸底操作栏 */
  footer?: React.ReactNode
  children: React.ReactNode
}

/**
 * 规范右侧抽屉（UI_GUIDELINES §3.2–3.3 & §4.2–4.3）：
 * - 单一 --block 表面，内部直接平铺表单与分区，禁套内层卡片；
 * - 关闭按钮严格置于标题左侧（窄屏 ArrowLeft / 宽屏 X），右上角完整让给宿主胶囊；
 * - 打开时调用 holdDrawerCapsule() 动态测量抽屉头内容中线并移动宿主胶囊；
 * - 关闭退场期间保持 DOM 挂载与平滑滑出动效，不闪烁不塌陷。
 */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  headerBadge,
  sizeClassName = 'md:max-w-[560px]',
  zIndexClassName = 'z-50',
  preventClose = false,
  footer,
  children,
}: DrawerProps) {
  const t = useT()
  const { rendered, state: animState } = useAnimatedPresence(open, 200)

  const close = () => {
    if (preventClose) return
    onOpenChange(false)
  }

  useBackLayer(open, close)

  useEffect(() => {
    if (!open) return
    return holdDrawerCapsule()
  }, [open])

  // 独立模式下也支持按 Esc 关闭最顶层抽屉（若当前未展开 Radix 浮层或弹窗）
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || preventClose) return
      if (
        document.querySelector(
          '[data-radix-popper-content-wrapper], [role="dialog"][data-slot="dialog-content"][data-state="open"]',
        )
      ) {
        return
      }
      const panels = document.querySelectorAll(
        '[data-slot="drawer-panel"][data-state="open"]',
      )
      const lastPanel = panels[panels.length - 1]
      if (
        lastPanel &&
        lastPanel.getAttribute('data-drawer-z') !== zIndexClassName
      ) {
        return
      }
      e.preventDefault()
      onOpenChange(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange, preventClose, zIndexClassName])

  // 锁定底层页面滚动（支持嵌套抽屉引用计数）
  useEffect(() => {
    if (!open) return
    const count = Number(document.body.dataset.drawerLockCount ?? '0') + 1
    document.body.dataset.drawerLockCount = String(count)
    if (count === 1) {
      document.body.dataset.drawerPrevOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    return () => {
      const next = Math.max(
        0,
        Number(document.body.dataset.drawerLockCount ?? '1') - 1,
      )
      document.body.dataset.drawerLockCount = String(next)
      if (next === 0) {
        document.body.style.overflow =
          document.body.dataset.drawerPrevOverflow ?? ''
        delete document.body.dataset.drawerPrevOverflow
        delete document.body.dataset.drawerLockCount
      }
    }
  }, [open])

  if (!rendered || typeof document === 'undefined') return null

  return createPortal(
    <div className={cn('fixed inset-0 flex justify-end', zIndexClassName)}>
      <div
        data-state={animState}
        onClick={close}
        className="approve-backdrop fixed inset-0"
      />
      <aside
        role="dialog"
        aria-modal="true"
        data-slot="drawer-panel"
        data-drawer-z={zIndexClassName}
        data-state={animState}
        className={cn(
          'approve-drawer-panel relative z-10 flex h-full w-full flex-col overflow-hidden bg-block text-foreground',
          sizeClassName,
        )}
        style={{ boxShadow: 'var(--drawer-shadow)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏：关闭按钮严格居标题左侧，右上角完整留给宿主胶囊 */}
        <div
          data-slot="drawer-header"
          className="approve-drawer-header border-b border-separator"
        >
          <button
            type="button"
            onClick={close}
            disabled={preventClose}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-text-2 transition-colors hover:bg-fill hover:text-foreground disabled:opacity-40 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            aria-label={t('common.close')}
          >
            <ArrowLeft className="size-4 md:hidden" />
            <X className="hidden size-4 md:block" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold text-foreground">
                {title}
              </h2>
              {headerBadge ? (
                <span className="shrink-0">{headerBadge}</span>
              ) : null}
            </div>
            {description ? (
              <div className="mt-0.5 truncate text-xs text-text-3">
                {description}
              </div>
            ) : null}
          </div>
        </div>

        {/* 正文：独立滚动，桌面 20px / 移动 16px，单表面平铺不套卡 */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 md:px-5">
          {children}
        </div>

        {/* 吸底操作栏：底部避让安全区，右缘与胶囊 20px 对齐 */}
        {footer ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-separator bg-block px-4 pt-3 pb-[calc(20px+var(--safe-area-bottom,0px))] md:px-5">
            {footer}
          </div>
        ) : null}
      </aside>
    </div>,
    document.body,
  )
}
