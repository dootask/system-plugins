import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { FolderKanban, ListFilter, Plus, Search } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { resolveCategoryLabel } from '#/lib/categories'
import { useCategories } from '#/lib/use-categories'
import { confirmAction, toastSuccess, useDooTask } from '#/lib/dootask'
import { cn } from '#/lib/utils'
import { pillClass } from '#/components/ui/controls'
import { useT } from '#/lib/i18n/context'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { Input } from '#/components/ui/input'
import { TemplateIconBadge } from '#/components/ui/template-icon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'
import { ListPager } from '#/components/ui/list-pager'
import {
  EmptyState,
  ErrorBar,
  TableSkeleton,
  formatTime,
} from '#/components/ui/misc'
import {
  CardList,
  CardListSkeleton,
  CardMenu,
  CardMetaRow,
  CardTitleRow,
  ListCard,
} from '#/components/ui/list-card'
import { AdminTabs } from '#/components/admin-tabs'
import { CategoryManagerDialog } from '#/components/views/category-manager-dialog'

interface DefRow {
  id: number
  name: string
  category: string
  icon: string | null
  version: number
  status: string
  sort_order: number
  updated_at: string
}

const STATUS_ALL = '__all__'

const TABLE_CLASS = 'table-fixed min-w-[820px]'
const COL_CLASS = {
  category: 'w-28',
  sort: 'w-24',
  status: 'w-20',
  version: 'w-16',
  updatedAt: 'w-40',
  actions: 'w-48 text-right',
}

export function TemplateList() {
  const t = useT()
  const navigate = useNavigate()
  const { status: dtStatus } = useDooTask()
  const { categories } = useCategories()
  const [rows, setRows] = useState<Array<DefRow>>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [catOpen, setCatOpen] = useState(false)
  const [sortDrafts, setSortDrafts] = useState<Record<number, string>>({})

  const [keyword, setKeyword] = useState('')
  const [debKeyword, setDebKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)

  useEffect(() => {
    const timer = setTimeout(() => setDebKeyword(keyword), 300)
    return () => clearTimeout(timer)
  }, [keyword])
  useEffect(() => setPage(1), [debKeyword, statusFilter, pageSize])

  const load = () => {
    const qs = new URLSearchParams({
      all: '1',
      page: String(page),
      pageSize: String(pageSize),
    })
    if (debKeyword) qs.set('keyword', debKeyword)
    if (statusFilter) qs.set('status', statusFilter)
    api<{ items: Array<DefRow>; total: number }>(`/defs?${qs.toString()}`)
      .then((res) => {
        setRows(res.items)
        setTotal(res.total)
        setSortDrafts({})
      })
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : t('tpl.loadFailed')),
      )
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (dtStatus === 'ready') load()
    else if (dtStatus !== 'loading') setLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dtStatus, page, pageSize, debKeyword, statusFilter])

  const edit = (id: number) =>
    navigate({ to: '/admin/defs/$id', params: { id: String(id) } })

  const saveSort = async (d: DefRow) => {
    if (!(d.id in sortDrafts)) return
    const raw = sortDrafts[d.id]
    const next = Number.parseInt(raw, 10)
    setSortDrafts((prev) => {
      const copy = { ...prev }
      delete copy[d.id]
      return copy
    })
    if (!Number.isFinite(next) || next === d.sort_order) return
    try {
      await api(`/defs/${d.id}`, { method: 'PUT', json: { sort_order: next } })
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('tpl.sortFailed'))
    }
  }

  const toggle = async (d: DefRow) => {
    const next = d.status === 'enabled' ? 'disabled' : 'enabled'
    try {
      await api(`/defs/${d.id}`, { method: 'PUT', json: { status: next } })
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('tpl.toggleFailed'))
    }
  }

  const del = async (d: DefRow) => {
    if (
      !(await confirmAction(
        t('tpl.deleteConfirm', { name: d.name }),
        t('tpl.deleteTitle'),
      ))
    )
      return
    try {
      await api(`/defs/${d.id}`, { method: 'DELETE' })
      void toastSuccess(t('common.delete'))
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('tpl.deleteFailed'))
    }
  }

  return (
    <div>
      <AdminTabs />

      {/* 搜索 + 状态筛选 + 管理分类 & 新建 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-64 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-3" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('tpl.searchPlaceholder')}
              className="pl-8"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                aria-label={t('tpl.filterByStatus')}
                className={cn(
                  'relative shrink-0 sm:hidden',
                  statusFilter && 'text-primary-text',
                )}
              >
                <ListFilter className="size-4" />
                {statusFilter ? (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary" />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={statusFilter || STATUS_ALL}
                onValueChange={(v) =>
                  setStatusFilter(v === STATUS_ALL ? '' : v)
                }
              >
                <DropdownMenuRadioItem value={STATUS_ALL}>
                  {t('common.all')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="enabled">
                  {t('tpl.statusEnabled')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="disabled">
                  {t('tpl.statusDisabled')}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="icon"
            aria-label={t('tpl.manageCategories')}
            className="shrink-0 sm:hidden"
            onClick={() => setCatOpen(true)}
          >
            <FolderKanban className="size-4" />
          </Button>
          <Button
            size="icon"
            aria-label={t('tpl.create')}
            className="shrink-0 sm:hidden"
            onClick={() =>
              navigate({ to: '/admin/defs/$id', params: { id: 'new' } })
            }
          >
            <Plus className="size-4" />
          </Button>
        </div>

        <div className="flex gap-1.5 max-sm:hidden">
          {(
            [
              ['', 'common.all'],
              ['enabled', 'tpl.statusEnabled'],
              ['disabled', 'tpl.statusDisabled'],
            ] as const
          ).map(([value, labelKey]) => (
            <button
              key={value}
              type="button"
              onClick={() => setStatusFilter(value)}
              className={pillClass(statusFilter === value)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-2 max-sm:hidden">
          <Button variant="outline" onClick={() => setCatOpen(true)}>
            <FolderKanban className="size-4" />
            {t('tpl.manageCategories')}
          </Button>
          <Button
            onClick={() =>
              navigate({ to: '/admin/defs/$id', params: { id: 'new' } })
            }
          >
            <Plus className="size-4" />
            {t('tpl.create')}
          </Button>
        </div>
      </div>

      <CategoryManagerDialog
        open={catOpen}
        onOpenChange={setCatOpen}
        onSaved={load}
      />

      {error ? <ErrorBar message={error} /> : null}

      {loading ? (
        <>
          <div className="max-md:hidden">
            <TableSkeleton
              className={TABLE_CLASS}
              columns={[
                { label: t('tpl.col.template'), bone: 'w-32' },
                {
                  label: t('tpl.col.category'),
                  className: COL_CLASS.category,
                  bone: 'h-3 w-16',
                },
                {
                  label: t('tpl.col.sort'),
                  className: COL_CLASS.sort,
                  bone: 'h-6 w-12',
                },
                {
                  label: t('tpl.col.status'),
                  className: COL_CLASS.status,
                  bone: 'h-[22px] w-12 rounded-full',
                },
                {
                  label: t('tpl.col.version'),
                  className: COL_CLASS.version,
                  bone: 'h-3 w-6',
                },
                {
                  label: t('tpl.col.updatedAt'),
                  className: COL_CLASS.updatedAt,
                  bone: 'h-3 w-28',
                },
                { className: COL_CLASS.actions, bone: 'ml-auto h-7 w-36' },
              ]}
            />
          </div>
          <CardListSkeleton />
        </>
      ) : rows.length === 0 ? (
        <EmptyState title={t('tpl.empty')} hint={t('tpl.emptyHint')} />
      ) : (
        <>
          <div className="max-md:hidden">
            <Table className={TABLE_CLASS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('tpl.col.template')}</TableHead>
                  <TableHead className={COL_CLASS.category}>
                    {t('tpl.col.category')}
                  </TableHead>
                  <TableHead className={COL_CLASS.sort}>
                    {t('tpl.col.sort')}
                  </TableHead>
                  <TableHead className={COL_CLASS.status}>
                    {t('tpl.col.status')}
                  </TableHead>
                  <TableHead className={COL_CLASS.version}>
                    {t('tpl.col.version')}
                  </TableHead>
                  <TableHead className={COL_CLASS.updatedAt}>
                    {t('tpl.col.updatedAt')}
                  </TableHead>
                  <TableHead className={COL_CLASS.actions} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell>
                      <span className="flex items-center gap-2.5 font-medium text-foreground">
                        <TemplateIconBadge
                          icon={d.icon}
                          category={d.category}
                          name={d.name}
                          size="sm"
                        />
                        <span className="truncate">{d.name}</span>
                      </span>
                    </TableCell>
                    <TableCell className="truncate text-xs text-text-2">
                      {resolveCategoryLabel(d.category, categories, t)}
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        step={1}
                        aria-label={`${d.name} ${t('tpl.col.sort')}`}
                        value={sortDrafts[d.id] ?? String(d.sort_order)}
                        onChange={(e) =>
                          setSortDrafts((prev) => ({
                            ...prev,
                            [d.id]: e.target.value,
                          }))
                        }
                        onBlur={() => saveSort(d)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            ;(e.target as HTMLInputElement).blur()
                          }
                        }}
                        className="h-7 w-16 px-2 text-center text-xs tabular-nums"
                      />
                    </TableCell>
                    <TableCell>
                      <TplStatus status={d.status} />
                    </TableCell>
                    <TableCell className="text-xs text-text-3 tabular-nums">
                      v{d.version}
                    </TableCell>
                    <TableCell className="text-xs text-text-3 tabular-nums">
                      {formatTime(d.updated_at)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => edit(d.id)}
                        >
                          {t('common.edit')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => toggle(d)}
                        >
                          {d.status === 'enabled'
                            ? t('tpl.action.disable')
                            : t('tpl.action.enable')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger-text hover:bg-danger-soft hover:text-danger-text"
                          onClick={() => del(d)}
                        >
                          {t('common.delete')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <CardList>
            {rows.map((d) => (
              <ListCard key={d.id} onOpen={() => edit(d.id)}>
                <CardTitleRow>
                  <TemplateIconBadge
                    icon={d.icon}
                    category={d.category}
                    name={d.name}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {d.name}
                  </span>
                  <TplStatus status={d.status} />
                  <CardMenu>
                    <DropdownMenuItem onSelect={() => toggle(d)}>
                      {d.status === 'enabled'
                        ? t('tpl.action.disable')
                        : t('tpl.action.enable')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => del(d)}
                    >
                      {t('common.delete')}
                    </DropdownMenuItem>
                  </CardMenu>
                </CardTitleRow>
                <CardMetaRow className="pl-9">
                  <span>{resolveCategoryLabel(d.category, categories, t)}</span>
                  <span className="tabular-nums">
                    {t('tpl.col.sort')} {d.sort_order}
                  </span>
                  <span className="tabular-nums">v{d.version}</span>
                  <span className="tabular-nums">
                    {t('tpl.updatedAtShort', {
                      time: formatTime(d.updated_at),
                    })}
                  </span>
                </CardMetaRow>
              </ListCard>
            ))}
          </CardList>
          <ListPager
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </>
      )}
    </div>
  )
}

function TplStatus({ status }: { status: string }) {
  const t = useT()
  return (
    <Badge variant={status === 'enabled' ? 'default' : 'secondary'}>
      {status === 'enabled' ? t('tpl.statusEnabled') : t('tpl.statusDisabled')}
    </Badge>
  )
}
