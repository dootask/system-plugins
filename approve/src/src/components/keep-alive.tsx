import { useEffect, useLayoutEffect, useRef } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { InstListView } from '#/components/views/inst-list'
import type { Box } from '#/components/views/inst-list'
import { cn } from '#/lib/utils'
import { segmentClass, segmentListClass } from '#/components/ui/controls'
import { NumericBadge } from '#/components/ui/misc'
import { useWorkbench } from '#/components/workbench-context'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'

// 四个列表视图常驻挂载，切换不闪全屏骨架、不丢筛选状态
const VIEWS: Array<{ path: string; box: Box }> = [
  { path: '/todo', box: 'todo' },
  { path: '/done', box: 'done' },
  { path: '/cc', box: 'cc' },
  { path: '/mine', box: 'mine' },
]

// 「我审批的」二级分段切换（桌面端 + 移动端统一呈现）
const INBOX_TABS: Array<{ path: string; labelKey: MsgKey }> = [
  { path: '/todo', labelKey: 'nav.todo' },
  { path: '/done', labelKey: 'nav.done' },
  { path: '/cc', labelKey: 'nav.cc' },
]

function normalize(pathname: string): string {
  const p = pathname.replace(/^\/apps\/approve/, '')
  return p === '' ? '/' : p
}

export function KeepAliveViews() {
  const t = useT()
  const { counts } = useWorkbench()
  const raw = useRouterState({ select: (s) => s.location.pathname })
  const pathname = normalize(raw)
  const scrollMap = useRef<Record<string, number>>({})
  const prev = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (prev.current && prev.current !== pathname) {
      scrollMap.current[prev.current] = window.scrollY
    }
    if (VIEWS.some((v) => v.path === pathname)) {
      const y = scrollMap.current[pathname] ?? 0
      requestAnimationFrame(() => window.scrollTo(0, y))
    }
    prev.current = pathname
  }, [pathname])

  const inInbox = INBOX_TABS.some((tab) => tab.path === pathname)
  const anyActive = VIEWS.some((v) => v.path === pathname)

  return (
    <div hidden={!anyActive}>
      {inInbox ? (
        <div className="mb-4 flex items-center">
          <nav
            aria-label={t('nav.tab.myApprovals')}
            className={cn(segmentListClass, 'max-md:w-full')}
          >
            {INBOX_TABS.map((tab) => {
              const active = pathname === tab.path
              const badge = tab.path === '/todo' ? counts.todo : 0
              return (
                <Link
                  key={tab.path}
                  to={tab.path}
                  className={cn(segmentClass(active), 'max-md:flex-1')}
                >
                  <span>{t(tab.labelKey)}</span>
                  {badge > 0 ? (
                    <NumericBadge count={badge} tone="danger" />
                  ) : null}
                </Link>
              )
            })}
          </nav>
        </div>
      ) : null}
      {VIEWS.map(({ path, box }) => {
        const active = pathname === path
        return (
          <div key={path} hidden={!active}>
            <InstListView box={box} active={active} />
          </div>
        )
      })}
    </div>
  )
}

/**
 * 当视图从「非激活」变为「激活」时执行 fn（用于切回页面时静默刷新）。
 */
export function useActivate(active: boolean, fn: () => void) {
  const wasActive = useRef(active)
  const fnRef = useRef(fn)
  fnRef.current = fn
  useEffect(() => {
    if (active && !wasActive.current) fnRef.current()
    wasActive.current = active
  }, [active])
}
