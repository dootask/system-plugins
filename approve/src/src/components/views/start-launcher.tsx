import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ListFilter, Search } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { categoryDisplayName, groupOf } from '#/lib/categories'
import { useCategories } from '#/lib/use-categories'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import { Bone, EmptyState, ErrorBar, Loading } from '#/components/ui/misc'
import { TemplateIconBadge } from '#/components/ui/template-icon'
import { cn } from '#/lib/utils'
import { segmentClass, segmentListClass } from '#/components/ui/controls'
import { useWorkbench } from '#/components/workbench-context'
import { useT } from '#/lib/i18n/context'
import type { DefSummary } from '#/lib/types'

const ALL = '__all__'

export function StartLauncher() {
  const t = useT()
  const { isAdmin, openStartDrawer } = useWorkbench()
  const { categories } = useCategories()
  const [defs, setDefs] = useState<Array<DefSummary>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<string>(ALL)
  const [keyword, setKeyword] = useState('')

  useEffect(() => {
    api<Array<DefSummary>>('/defs')
      .then(setDefs)
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : t('start.loadFailed')),
      )
      .finally(() => setLoading(false))
  }, [t])

  const groupsWithDefs = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    const matched = kw
      ? defs.filter((d) => d.name.toLowerCase().includes(kw))
      : defs
    const knownCodes = new Set(categories.map((c) => c.code))
    return categories
      .map((c) => ({
        code: c.code,
        label: categoryDisplayName(c, t),
        items: matched.filter((d) => groupOf(d.category, knownCodes) === c.code),
      }))
      .filter((g) => g.items.length > 0)
  }, [defs, keyword, categories, t])

  useEffect(() => {
    if (tab !== ALL && !groupsWithDefs.some((g) => g.code === tab)) {
      setTab(ALL)
    }
  }, [tab, groupsWithDefs])

  const visibleGroups =
    tab === ALL ? groupsWithDefs : groupsWithDefs.filter((g) => g.code === tab)

  return (
    <div>
      {/* 顶部工具栏：分类分段切换（桌面）+ 等高搜索框 + 移动端分类筛选 */}
      <div className="mb-5 flex items-center gap-3 max-sm:flex-col max-sm:items-stretch">
        {loading ? (
          <Bone className="h-8 w-72 rounded-[12px] max-sm:hidden" />
        ) : (
          <div className={cn(segmentListClass, 'max-sm:hidden')}>
            <TabPill active={tab === ALL} onClick={() => setTab(ALL)}>
              {t('common.all')}
            </TabPill>
            {groupsWithDefs.map((g) => (
              <TabPill
                key={g.code}
                active={tab === g.code}
                onClick={() => setTab(g.code)}
              >
                {g.label}
              </TabPill>
            ))}
          </div>
        )}
        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-64">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-3" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('start.searchPlaceholder')}
              className="pl-8"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                aria-label={t('start.filterByCategory')}
                className={cn(
                  'relative shrink-0 sm:hidden',
                  tab !== ALL && 'text-primary-text',
                )}
              >
                <ListFilter className="size-4" />
                {tab !== ALL ? (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary" />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={tab} onValueChange={setTab}>
                <DropdownMenuRadioItem value={ALL}>
                  {t('common.all')}
                </DropdownMenuRadioItem>
                {groupsWithDefs.map((g) => (
                  <DropdownMenuRadioItem key={g.code} value={g.code}>
                    {g.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {error ? <ErrorBar message={error} /> : null}

      {loading ? (
        <Loading className="space-y-6">
          {[6, 4].map((count) => (
            <section key={count}>
              <Bone className="mb-3 h-4 w-14" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                {Array.from({ length: count }, (_, i) => (
                  <Bone key={i} className="h-[60px] rounded-2xl" />
                ))}
              </div>
            </section>
          ))}
        </Loading>
      ) : visibleGroups.length === 0 ? (
        <EmptyState
          title={t('start.empty')}
          hint={isAdmin ? t('start.emptyHintAdmin') : t('start.emptyHintUser')}
        />
      ) : (
        <div className="space-y-6">
          {visibleGroups.map((g) => (
            <section key={g.code}>
              <h2 className="mb-3 text-xs font-semibold tracking-wide text-text-3">
                {g.label}
              </h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                {g.items.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => openStartDrawer(d.id)}
                    className="approve-card-hover flex cursor-pointer items-center gap-3 rounded-2xl bg-block px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <TemplateIconBadge
                      icon={d.icon}
                      category={d.category}
                      name={d.name}
                      size="md"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {d.name}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {isAdmin ? (
        <p className="mt-8 text-center text-xs text-text-3">
          {t('start.createHintPrefix')}
          <Link
            to="/admin/defs/$id"
            params={{ id: 'new' }}
            className="ml-1 font-medium text-link hover:underline"
          >
            {t('start.createTemplate')}
          </Link>
        </p>
      ) : null}
    </div>
  )
}

function TabPill({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button type="button" onClick={onClick} className={segmentClass(active)}>
      {children}
    </button>
  )
}
