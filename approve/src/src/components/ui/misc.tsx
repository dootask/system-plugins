import { AlertCircle, ArrowLeft, History } from 'lucide-react'
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useBackLayer } from '#/lib/back-intercept'
import { cn } from '#/lib/utils'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'
import { Alert, AlertDescription } from '#/components/ui/alert'
import { Badge } from '#/components/ui/badge'
import { Skeleton } from '#/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'

const CRUMB_LABEL: Partial<Record<string, MsgKey>> = {
  '/': 'ui.crumb.start',
  '/todo': 'ui.crumb.todo',
  '/done': 'ui.crumb.done',
  '/cc': 'ui.crumb.cc',
  '/mine': 'ui.crumb.mine',
  '/stats': 'ui.crumb.stats',
  '/admin': 'ui.crumb.admin',
  '/admin/backup': 'ui.crumb.backup',
  '/admin/insts': 'adminInst.title',
}

/**
 * 圆形/胶囊数字角标（UI_GUIDELINES §1.3 光学垂直居中）：
 * 外层固定高度 inline-flex + 内层 <span> 承载 text-box-trim。
 */
export function NumericBadge({
  count,
  tone = 'danger',
  className,
}: {
  count: number
  tone?: 'danger' | 'neutral' | 'primary'
  className?: string
}) {
  if (count <= 0) return null
  const label = count > 99 ? '99+' : String(count)
  const toneClass =
    tone === 'danger'
      ? 'bg-danger-soft text-danger-text'
      : tone === 'primary'
        ? 'bg-primary-soft text-primary-text'
        : 'bg-fill-button text-text-2'
  return (
    <span
      className={cn(
        'inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1 text-[11px] font-semibold leading-none tabular-nums',
        toneClass,
        className,
      )}
    >
      <span>{label}</span>
    </span>
  )
}

/**
 * 独立子页紧凑单行顶栏（UI_GUIDELINES §2.2）：
 * `← 返回` + 标题 + 右侧操作区，不堆多层悬浮面包屑；自动注册返回栈（escape: false）。
 */
export function SubPageBreadcrumb({
  parent,
  current,
  actions,
}: {
  parent?: string
  current: ReactNode
  actions?: ReactNode
}) {
  const t = useT()
  const navigate = useNavigate()
  const to = parent && CRUMB_LABEL[parent] ? parent : '/'
  useBackLayer(true, () => void navigate({ to }), { escape: false })
  return (
    <div className="flex min-h-8 items-center gap-2.5">
      <button
        type="button"
        onClick={() => void navigate({ to })}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-block px-2.5 text-[13px] font-medium text-text-2 transition-colors hover:bg-block-hover hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4 shrink-0" />
        <span>{t('common.back')}</span>
      </button>
      <div className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground">
        {current}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
    </div>
  )
}

/** 一块骨架色块 */
export function Bone({ className }: { className?: string }) {
  return <Skeleton className={className} />
}

/** 加载中的容器 */
export function Loading({
  className,
  children,
}: {
  className?: string
  children?: ReactNode
}) {
  const t = useT()
  return (
    <div
      className={className}
      aria-busy="true"
      aria-label={t('common.loading')}
    >
      {children ?? (
        <div className="space-y-2">
          <Bone className="h-10 w-full rounded-xl" />
          <Bone className="h-10 w-full rounded-xl" />
          <Bone className="h-10 w-full rounded-xl" />
        </div>
      )}
    </div>
  )
}

export interface SkeletonColumn {
  label?: ReactNode
  className?: string
  bone?: string
}

/** 表格骨架 */
export function TableSkeleton({
  columns,
  rows = 8,
  className,
}: {
  columns: Array<SkeletonColumn>
  rows?: number
  className?: string
}) {
  return (
    <Loading>
      <Table className={className}>
        <TableHeader>
          <TableRow>
            {columns.map((c, i) => (
              <TableHead key={i} className={c.className}>
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }, (_, r) => (
            <TableRow key={r} className="hover:bg-transparent">
              {columns.map((c, i) => (
                <TableCell key={i} className={c.className}>
                  <Bone className={cn('h-4 w-20', c.bone)} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Loading>
  )
}

/** 表单骨架 */
export function FormSkeleton({
  fields = 4,
  className,
}: {
  fields?: number
  className?: string
}) {
  return (
    <div className={cn('space-y-4', className)}>
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <Bone className="h-3.5 w-16" />
          <Bone className="h-8 w-full rounded-lg pointer-coarse:h-10" />
        </div>
      ))}
    </div>
  )
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rounded-2xl bg-block py-14 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint ? <p className="mt-1.5 text-xs text-text-3">{hint}</p> : null}
    </div>
  )
}

/** 填回草稿后的提示 */
export function DraftNotice({ onClear }: { onClear: () => void }) {
  const t = useT()
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-xl bg-fill px-3 py-2 text-xs text-text-2"
    >
      <History className="size-3.5 shrink-0 text-text-3" />
      <span>{t('ui.draft.restored')}</span>
      <button
        type="button"
        onClick={onClear}
        className="ml-auto rounded font-medium text-primary-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {t('ui.draft.clear')}
      </button>
    </div>
  )
}

export function ErrorBar({ message }: { message: string }) {
  return (
    <Alert variant="destructive" className="mb-4 rounded-xl">
      <AlertCircle />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

const STATUS_META: Partial<Record<string, { labelKey: MsgKey; cls: string }>> =
  {
    voided: { labelKey: 'adminInst.voided', cls: 'bg-fill text-text-2' },
    draft: { labelKey: 'ui.status.draft', cls: 'bg-fill text-text-2' },
    running: {
      labelKey: 'ui.status.running',
      cls: 'bg-info-soft text-info-text',
    },
    approved: {
      labelKey: 'ui.status.approved',
      cls: 'bg-primary-soft text-primary-text',
    },
    rejected: {
      labelKey: 'ui.status.rejected',
      cls: 'bg-danger-soft text-danger-text',
    },
    withdrawn: { labelKey: 'ui.status.withdrawn', cls: 'bg-fill text-text-2' },
    archived: {
      labelKey: 'ui.status.archived',
      cls: 'bg-warning-soft text-warning-text',
    },
  }

export function StatusBadge({ status }: { status: string }) {
  const t = useT()
  const meta = STATUS_META[status]
  return (
    <Badge
      className={cn(
        'rounded-full border-transparent whitespace-nowrap',
        meta?.cls ?? 'bg-fill text-text-2',
      )}
    >
      {meta ? t(meta.labelKey) : status}
    </Badge>
  )
}

/** 把 ISO/SQLite 时间字符串格式化为本地可读时间。 */
export function formatTime(s: string | null | undefined): string {
  if (!s) return '—'
  const iso = s.includes('T') ? s : s.replace(' ', 'T') + 'Z'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return s
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
