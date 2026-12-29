import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { cn } from '#/lib/utils'
import { useDooTask } from '#/lib/dootask'
import { connectBackLayers } from '#/lib/back-intercept'
import { connectHostLayout } from '#/lib/host-layout'
import { api } from '#/lib/api'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'
import { NumericBadge } from '#/components/ui/misc'
import { WorkbenchContext } from '#/components/workbench-context'
import type { WorkbenchCounts } from '#/components/workbench-context'
import { StartFormDrawer } from '#/components/views/start-form'
import { InstDetailDrawer } from '#/components/detail/inst-detail'

interface TopTab {
  key: 'start' | 'approvals' | 'mine' | 'manage'
  to: string
  labelKey: MsgKey
  adminOnly?: boolean
  match: ReadonlyArray<string>
}

const TOP_TABS: ReadonlyArray<TopTab> = [
  {
    key: 'start',
    to: '/',
    labelKey: 'nav.start',
    match: ['/'],
  },
  {
    key: 'approvals',
    to: '/todo',
    labelKey: 'nav.tab.myApprovals',
    match: ['/todo', '/done', '/cc'],
  },
  {
    key: 'mine',
    to: '/mine',
    labelKey: 'nav.mine',
    match: ['/mine'],
  },
  {
    key: 'manage',
    to: '/admin/insts',
    labelKey: 'nav.tab.manage',
    adminOnly: true,
    match: ['/admin/insts', '/stats', '/admin', '/admin/backup'],
  },
]

const ROOT_PATHS = [
  '/',
  '/todo',
  '/done',
  '/cc',
  '/mine',
  '/stats',
  '/admin',
  '/admin/insts',
  '/admin/backup',
]

function normalize(pathname: string): string {
  const p = pathname.replace(/^\/apps\/approve/, '')
  return p === '' ? '/' : p
}

function effectivePath(pathname: string, from?: string): string {
  if (pathname.startsWith('/start/')) return '/'
  if (pathname.startsWith('/admin/defs/')) return '/admin'
  if (pathname.startsWith('/insts/')) {
    return from && ROOT_PATHS.includes(from) ? from : pathname
  }
  return pathname
}

const ADMIN_CACHE_KEY = 'approve:isAdmin'

/** 是否管理员：首帧读缓存防顶部管理 Tab 闪跳，接口返回后精准校准 */
function useIsAdmin(ready: boolean): boolean {
  const [isAdmin, setIsAdmin] = useState(false)
  useLayoutEffect(() => {
    try {
      setIsAdmin(localStorage.getItem(ADMIN_CACHE_KEY) === '1')
    } catch {
      /* 忽略 */
    }
  }, [])
  useEffect(() => {
    if (!ready) return
    const save = (value: boolean) => {
      setIsAdmin(value)
      try {
        localStorage.setItem(ADMIN_CACHE_KEY, value ? '1' : '0')
      } catch {
        /* 忽略 */
      }
    }
    api<{ isAdmin?: boolean }>('/me')
      .then((me) => save(!!me.isAdmin))
      .catch(() => setIsAdmin(false))
  }, [ready])
  return isAdmin
}

/** 审批中心纯平实色应用图标（与 logo.svg 保持一致：#F57775 底 + 白色图形） */
function ApproveLogoMark() {
  return (
    <span
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-white select-none"
      style={{ backgroundColor: '#F57775' }}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
        <path d="M19.8 14.96h-2.4c-1.22 0-2.21-.99-2.21-2.21 0-.56.21-1.1.58-1.52 2.5-2.63 2.43-6.78-.16-9.33-2.59-2.54-6.74-2.54-9.33.01-2.58 2.55-2.64 6.7-.13 9.33.36.42.56.95.55 1.5.01 1.16-.88 2.12-2.03 2.22H2.45C1.13 14.96.05 16.03.05 17.35v2.16c0 .51.41.92.92.92h20.3c.51 0 .92-.41.92-.92v-2.16c0-1.32-1.08-2.39-2.39-2.39Z" />
        <path d="M21.28 24H.97c-.51 0-.92-.41-.92-.92s.41-.92.92-.92h20.3c.51 0 .92.41.92.92s-.41.92-.91.92Z" />
      </svg>
    </span>
  )
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const t = useT()
  const { status } = useDooTask()
  const isAdmin = useIsAdmin(status === 'ready')
  const raw = useRouterState({ select: (s) => s.location.pathname })
  const pathname = normalize(raw)
  const search = useRouterState({ select: (s) => s.location.search })
  const from = typeof search.from === 'string' ? search.from : undefined
  const eff = effectivePath(pathname, from)
  const isStandaloneDetails = pathname === '/details'

  // 宿主胶囊、安全区动态注入
  useEffect(() => {
    if (status !== 'ready') return
    let cancelled = false
    let dispose: (() => void) | undefined
    import('@dootask/tools')
      .then(async (tools) => {
        const off = await connectHostLayout(tools)
        if (cancelled) off()
        else dispose = off
      })
      .catch(() => {
        /* 非宿主环境忽略 */
      })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [status])

  // 宿主原生返回栈
  useEffect(() => {
    if (status !== 'ready') return
    let cancelled = false
    let dispose: (() => void) | undefined
    import('@dootask/tools')
      .then((tools) => {
        const off = connectBackLayers(tools)
        if (cancelled) off()
        else dispose = off
      })
      .catch(() => {
        /* 忽略 */
      })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [status])

  // 计数角标 & 列表静默刷新信号
  const [counts, setCounts] = useState<WorkbenchCounts>({
    todo: 0,
    done: 0,
    cc: 0,
    mine: 0,
  })
  const [countsTick, setCountsTick] = useState(0)
  const [listRefreshTick, setListRefreshTick] = useState(0)

  const refreshCounts = useCallback(() => {
    setCountsTick((n) => n + 1)
  }, [])
  const bumpListRefresh = useCallback(() => {
    setListRefreshTick((n) => n + 1)
  }, [])

  useEffect(() => {
    if (status !== 'ready') return
    let cancelled = false
    api<WorkbenchCounts>('/counts')
      .then((c) => {
        if (!cancelled) {
          setCounts({
            todo: c.todo ?? 0,
            done: c.done ?? 0,
            cc: c.cc ?? 0,
            mine: c.mine ?? 0,
          })
        }
      })
      .catch(() => {
        /* 忽略 */
      })
    return () => {
      cancelled = true
    }
  }, [status, pathname, countsTick])

  // 全局右侧抽屉状态：发起申请 + 审批详情
  const [startDrawerDefId, setStartDrawerDefId] = useState<number | null>(null)
  const [startDrawerOpen, setStartDrawerOpen] = useState(false)
  const [detailDrawerInstId, setDetailDrawerInstId] = useState<number | null>(
    null,
  )
  const [detailDrawerOpen, setDetailDrawerOpen] = useState(false)

  const openStartDrawer = useCallback((defId: number) => {
    setStartDrawerDefId(defId)
    setStartDrawerOpen(true)
  }, [])

  const openDetailDrawer = useCallback((instId: number) => {
    setDetailDrawerInstId(instId)
    setDetailDrawerOpen(true)
  }, [])

  const visibleTabs = useMemo(
    () => TOP_TABS.filter((tab) => !tab.adminOnly || isAdmin),
    [isAdmin],
  )

  const workbenchValue = useMemo(
    () => ({
      isAdmin,
      counts,
      refreshCounts,
      listRefreshTick,
      bumpListRefresh,
      openStartDrawer,
      openDetailDrawer,
    }),
    [
      isAdmin,
      counts,
      refreshCounts,
      listRefreshTick,
      bumpListRefresh,
      openStartDrawer,
      openDetailDrawer,
    ],
  )

  return (
    <WorkbenchContext.Provider value={workbenchValue}>
      <div className="flex min-h-screen w-full flex-col overflow-x-hidden bg-transparent text-foreground">
        {/* 通透无底边顶栏：直接落在画布上，与宿主右上角胶囊同中线并避让安全区 */}
        <header className="approve-header flex shrink-0 items-center gap-3">
          <div className="flex min-h-[var(--capsule-height,30px)] min-w-0 flex-1 items-center gap-3 md:min-h-8">
            <Link
              to="/"
              className="flex min-w-0 shrink-0 items-center gap-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <ApproveLogoMark />
              <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
                {isStandaloneDetails
                  ? t('page.title.detail')
                  : t('app.title')}
              </h1>
            </Link>

            {/* 桌面端一级分段胶囊轨：严格同心圆角 rounded-[12px] p-0.5 + 内项 rounded-[10px] h-[28px] */}
            {!isStandaloneDetails ? (
              <nav
                aria-label={t('app.title')}
                className="hidden items-center gap-0.5 rounded-[12px] bg-fill p-0.5 md:inline-flex"
              >
                {visibleTabs.map((tab) => {
                  const active = tab.match.includes(eff)
                  const badge = tab.key === 'approvals' ? counts.todo : 0
                  return (
                    <Link
                      key={tab.key}
                      to={tab.to}
                      className={cn(
                        'inline-flex h-[28px] shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-3 text-[13px] whitespace-nowrap transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                        active
                          ? 'bg-segment font-semibold text-foreground shadow-segment'
                          : 'font-medium text-text-2 hover:text-foreground',
                      )}
                    >
                      <span>{t(tab.labelKey)}</span>
                      {badge > 0 ? (
                        <NumericBadge count={badge} tone="danger" />
                      ) : null}
                    </Link>
                  )
                })}
              </nav>
            ) : null}
          </div>
        </header>

        {/* 移动端 (<768px) 一级页签条：紧接顶栏无多余上边距，底部留 12px */}
        {!isStandaloneDetails ? (
          <div className="shrink-0 bg-transparent px-4 pt-0 pb-3 md:hidden">
            <nav
              aria-label={t('app.title')}
              className="flex w-full items-center gap-0.5 rounded-[12px] bg-fill p-0.5"
            >
              {visibleTabs.map((tab) => {
                const active = tab.match.includes(eff)
                const badge = tab.key === 'approvals' ? counts.todo : 0
                return (
                  <Link
                    key={tab.key}
                    to={tab.to}
                    className={cn(
                      'inline-flex h-[28px] min-w-0 flex-auto items-center justify-center gap-1 rounded-[10px] px-2 text-[13px] whitespace-nowrap transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                      active
                        ? 'bg-segment font-semibold text-foreground shadow-segment'
                        : 'font-medium text-text-2',
                    )}
                  >
                    <span className="truncate">{t(tab.labelKey)}</span>
                    {badge > 0 ? (
                      <NumericBadge count={badge} tone="danger" />
                    ) : null}
                  </Link>
                )
              })}
            </nav>
          </div>
        ) : null}

        {/* 全宽流式主内容区：桌面 px-6 pt-4（首内容距顶栏严格 16px），移动端 px-4 pt-0 */}
        <main className="w-full min-w-0 flex-1 px-4 pt-0 pb-[calc(20px+var(--safe-area-bottom,0px))] md:px-6 md:pt-4 md:pb-[calc(24px+var(--safe-area-bottom,0px))]">
          {children}
        </main>
      </div>

      {/* 全局发起申请右侧抽屉 */}
      <StartFormDrawer
        defId={startDrawerDefId}
        open={startDrawerOpen}
        onOpenChange={setStartDrawerOpen}
        onSubmitted={(newInstId) => {
          setStartDrawerOpen(false)
          refreshCounts()
          bumpListRefresh()
          openDetailDrawer(newInstId)
        }}
      />

      {/* 全局审批详情右侧抽屉 */}
      <InstDetailDrawer
        instId={detailDrawerInstId}
        open={detailDrawerOpen}
        onOpenChange={setDetailDrawerOpen}
        onChanged={() => {
          refreshCounts()
          bumpListRefresh()
        }}
        onDeleted={() => {
          setDetailDrawerOpen(false)
          refreshCounts()
          bumpListRefresh()
        }}
      />
    </WorkbenchContext.Provider>
  )
}
