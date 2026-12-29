import { useEffect, useRef, useState } from 'react'
import { ListFilter, RotateCcw, Search, Trash2 } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { confirmAction, toastSuccess } from '#/lib/dootask'
import { cn } from '#/lib/utils'
import { pillClass } from '#/components/ui/controls'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'
import { useActivate } from '#/components/keep-alive'
import { useWorkbench } from '#/components/workbench-context'
import { useUsers } from '#/lib/use-users'
import { UserChip } from '#/components/ui/user-chip'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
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
  StatusBadge,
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
import type { DefSummary, InstSummary } from '#/lib/types'

export type Box = 'todo' | 'done' | 'mine' | 'cc' | 'admin'

const EMPTY_HINT_KEY: Record<Box, MsgKey> = {
  admin: 'adminInst.emptyHint',
  todo: 'inst.emptyHint.todo',
  done: 'inst.emptyHint.done',
  mine: 'inst.emptyHint.mine',
  cc: 'inst.emptyHint.cc',
}

const STATUS_ALL = '__all__'
const STATUS_OPTIONS: Array<{ value: string; labelKey: MsgKey }> = [
  { value: 'running', labelKey: 'inst.status.running' },
  { value: 'approved', labelKey: 'inst.status.approved' },
  { value: 'rejected', labelKey: 'inst.status.rejected' },
  { value: 'withdrawn', labelKey: 'inst.status.withdrawn' },
  { value: 'archived', labelKey: 'inst.status.archived' },
  { value: 'voided', labelKey: 'adminInst.voided' },
]

let defNameCache: Record<number, string> | null = null

interface ListResp {
  items: Array<InstSummary>
  total: number
}

const TABLE_CLASS = 'table-fixed min-w-[736px]'
const COL_CLASS = {
  template: 'w-40',
  status: 'w-24',
  initiator: 'w-40',
  submittedAt: 'w-40',
  actions: 'w-24 text-right',
}

const isDeletableStatus = (status: string) =>
  status === 'voided' || status === 'withdrawn' || status === 'rejected'

export function InstListView({ box, active }: { box: Box; active: boolean }) {
  const t = useT()
  const { openDetailDrawer, listRefreshTick, refreshCounts } = useWorkbench()
  const [items, setItems] = useState<Array<InstSummary>>([])
  const [total, setTotal] = useState(0)
  const [defNames, setDefNames] = useState<Record<number, string>>(
    defNameCache ?? {},
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [keyword, setKeyword] = useState('')
  const [debKeyword, setDebKeyword] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const loadedOnce = useRef(false)

  useEffect(() => {
    const timer = setTimeout(() => setDebKeyword(keyword), 300)
    return () => clearTimeout(timer)
  }, [keyword])
  useEffect(() => setPage(1), [debKeyword, status, pageSize])

  async function load() {
    setError(null)
    try {
      const qs = new URLSearchParams({
        box,
        page: String(page),
        pageSize: String(pageSize),
      })
      if (debKeyword) qs.set('keyword', debKeyword)
      if (status) qs.set('status', status)
      const res = await api<ListResp>(
        `${box === 'admin' ? '/admin/insts' : '/insts'}?${qs.toString()}`,
      )
      setItems(res.items)
      setTotal(res.total)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('inst.loadFailed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (defNameCache) return
    api<Array<DefSummary>>('/defs')
      .then((defs) => {
        const map: Record<number, string> = {}
        for (const d of defs) map[d.id] = d.name
        defNameCache = map
        setDefNames(map)
      })
      .catch(() => {
        /* 退化为模板#id */
      })
  }, [])

  useEffect(() => {
    if (!active) return
    loadedOnce.current = true
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, page, pageSize, debKeyword, status, listRefreshTick])

  useActivate(active, () => {
    if (loadedOnce.current) void load()
  })

  const userOf = useUsers(items.map((r) => r.initiator_id))
  const hasFilters = Boolean(keyword.trim() || status)

  const removeInst = async (r: InstSummary) => {
    if (
      !(await confirmAction(
        t('adminInst.deleteConfirm', { title: r.title }),
        t('adminInst.delete'),
      ))
    )
      return
    try {
      await api(`/admin/insts/${r.id}`, { method: 'DELETE' })
      void toastSuccess(t('common.delete'))
      refreshCounts()
      void load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('inst.loadFailed'))
    }
  }

  return (
    <div>
      {/* 搜索 + 状态筛选（同排等高 32px，移动端收进筛选按钮） */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-64 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-3" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('inst.searchPlaceholder')}
              className="pl-8"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                aria-label={t('inst.filterByStatus')}
                className={cn(
                  'relative shrink-0 sm:hidden',
                  status && 'text-primary-text',
                )}
              >
                <ListFilter className="size-4" />
                {status ? (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary" />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={status || STATUS_ALL}
                onValueChange={(v) => setStatus(v === STATUS_ALL ? '' : v)}
              >
                <DropdownMenuRadioItem value={STATUS_ALL}>
                  {t('inst.allStatus')}
                </DropdownMenuRadioItem>
                {STATUS_OPTIONS.map((o) => (
                  <DropdownMenuRadioItem key={o.value} value={o.value}>
                    {t(o.labelKey)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 max-sm:hidden">
          {[
            { value: '', labelKey: 'inst.allStatus' as MsgKey },
            ...STATUS_OPTIONS,
          ].map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => setStatus(o.value)}
              className={pillClass(status === o.value)}
            >
              {t(o.labelKey)}
            </button>
          ))}
        </div>

        {hasFilters ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setKeyword('')
              setStatus('')
            }}
            className="text-text-2 hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
            {t('common.all')}
          </Button>
        ) : null}
      </div>

      {error ? <ErrorBar message={error} /> : null}

      {loading ? (
        <>
          <div className="max-md:hidden">
            <TableSkeleton
              className={TABLE_CLASS}
              columns={[
                { label: t('inst.col.title'), bone: 'w-28' },
                {
                  label: t('inst.col.template'),
                  className: COL_CLASS.template,
                  bone: 'w-16',
                },
                {
                  label: t('inst.col.status'),
                  className: COL_CLASS.status,
                  bone: 'h-[22px] w-14 rounded-full',
                },
                {
                  label: t('inst.col.initiator'),
                  className: COL_CLASS.initiator,
                  bone: 'h-5 w-20 rounded-full',
                },
                {
                  label: t('inst.col.submittedAt'),
                  className: COL_CLASS.submittedAt,
                  bone: 'h-3 w-28',
                },
                ...(box === 'admin'
                  ? [{ className: COL_CLASS.actions, bone: 'ml-auto h-7 w-12' }]
                  : []),
              ]}
            />
          </div>
          <CardListSkeleton />
        </>
      ) : items.length === 0 ? (
        <EmptyState title={t('inst.empty')} hint={t(EMPTY_HINT_KEY[box])} />
      ) : (
        <>
          <div className="max-md:hidden">
            <Table className={TABLE_CLASS}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('inst.col.title')}</TableHead>
                  <TableHead className={COL_CLASS.template}>
                    {t('inst.col.template')}
                  </TableHead>
                  <TableHead className={COL_CLASS.status}>
                    {t('inst.col.status')}
                  </TableHead>
                  <TableHead className={COL_CLASS.initiator}>
                    {t('inst.col.initiator')}
                  </TableHead>
                  <TableHead className={COL_CLASS.submittedAt}>
                    {t('inst.col.submittedAt')}
                  </TableHead>
                  {box === 'admin' ? (
                    <TableHead className={COL_CLASS.actions} />
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer"
                    onClick={() => openDetailDrawer(r.id)}
                  >
                    <TableCell className="truncate font-medium text-foreground">
                      {r.title}
                    </TableCell>
                    <TableCell className="truncate text-text-2">
                      {defNames[r.def_id] ??
                        t('inst.templateFallback', { id: r.def_id })}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                    </TableCell>
                    <TableCell>
                      <UserChip user={userOf(r.initiator_id)} size="xs" />
                    </TableCell>
                    <TableCell className="text-xs text-text-3 tabular-nums">
                      {formatTime(r.created_at)}
                    </TableCell>
                    {box === 'admin' ? (
                      <TableCell
                        className="text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isDeletableStatus(r.status) ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger-text hover:bg-danger-soft hover:text-danger-text"
                            onClick={() => removeInst(r)}
                          >
                            <Trash2 className="size-3.5" />
                            {t('common.delete')}
                          </Button>
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <CardList>
            {items.map((r) => (
              <ListCard key={r.id} onOpen={() => openDetailDrawer(r.id)}>
                <CardTitleRow>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {r.title}
                  </span>
                  <StatusBadge status={r.status} />
                  {box === 'admin' && isDeletableStatus(r.status) ? (
                    <CardMenu>
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => removeInst(r)}
                      >
                        {t('common.delete')}
                      </DropdownMenuItem>
                    </CardMenu>
                  ) : null}
                </CardTitleRow>
                <CardMetaRow>
                  {box === 'mine' ? null : (
                    <UserChip
                      user={userOf(r.initiator_id)}
                      size="xs"
                      className="max-w-[44%] text-text-2"
                    />
                  )}
                  <span className="min-w-0 truncate">
                    {defNames[r.def_id] ??
                      t('inst.templateFallback', { id: r.def_id })}
                  </span>
                  <span className="ml-auto shrink-0 tabular-nums">
                    {formatTime(r.created_at)}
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
