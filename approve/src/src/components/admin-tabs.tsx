import { Link, useRouterState } from '@tanstack/react-router'
import { cn } from '#/lib/utils'
import { segmentClass, segmentListClass } from '#/components/ui/controls'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'

// 「管理」二级分段切换（桌面端 + 移动端统一呈现）
const ADMIN_TABS: Array<{ path: string; labelKey: MsgKey }> = [
  { path: '/admin/insts', labelKey: 'adminInst.title' },
  { path: '/stats', labelKey: 'nav.stats' },
  { path: '/admin', labelKey: 'nav.templates' },
  { path: '/admin/backup', labelKey: 'nav.backup' },
]

function normalize(pathname: string): string {
  const p = pathname.replace(/^\/apps\/approve/, '')
  return p === '' ? '/' : p
}

export function AdminTabs() {
  const t = useT()
  const raw = useRouterState({ select: (s) => s.location.pathname })
  const pathname = normalize(raw)
  return (
    <div className="mb-4 flex items-center">
      <nav
        aria-label={t('nav.tab.manage')}
        className={cn(segmentListClass, 'max-md:w-full')}
      >
        {ADMIN_TABS.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            className={cn(
              segmentClass(pathname === tab.path),
              'max-md:flex-1 max-md:px-2',
            )}
          >
            {t(tab.labelKey)}
          </Link>
        ))}
      </nav>
    </div>
  )
}
