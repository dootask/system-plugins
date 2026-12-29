import { useEffect, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { api, ApiError, downloadFile } from '#/lib/api'
import { Bone, ErrorBar, Loading } from '#/components/ui/misc'
import { AdminTabs } from '#/components/admin-tabs'
import { Button } from '#/components/ui/button'
import { Drawer } from '#/components/ui/drawer'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { DatePicker } from '#/components/ui/date-picker'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { confirmAction, warnMessage } from '#/lib/dootask'
import { pillClass } from '#/components/ui/controls'
import { useT } from '#/lib/i18n/context'

interface Stats {
  scope: 'all' | 'mine'
  total: number
  byStatus: Record<string, number>
  todo: number
}

const STATUS_LABEL_KEY = {
  draft: 'stats.status.draft',
  running: 'stats.status.running',
  approved: 'stats.status.approved',
  rejected: 'stats.status.rejected',
  withdrawn: 'stats.status.withdrawn',
  archived: 'stats.status.archived',
} as const

const STATUS_ORDER = [
  'running',
  'approved',
  'rejected',
  'withdrawn',
  'archived',
  'draft',
]

export function StatsView() {
  const t = useT()
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)

  useEffect(() => {
    api<Stats>('/stats')
      .then(setStats)
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : t('stats.loadFailed')),
      )
      .finally(() => setLoading(false))
  }, [t])

  const entries = stats
    ? STATUS_ORDER.filter((s) => (stats.byStatus[s] ?? 0) > 0).map((s) => ({
        key: s,
        label:
          s in STATUS_LABEL_KEY
            ? t(STATUS_LABEL_KEY[s as keyof typeof STATUS_LABEL_KEY])
            : s,
        count: stats.byStatus[s] ?? 0,
      }))
    : []

  return (
    <div>
      <AdminTabs />

      {loading ? (
        <Loading>
          <div className="mb-4 flex min-h-8 items-center">
            <Bone className="h-4 w-32" />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="rounded-2xl bg-block p-5">
                <Bone className="mb-3 h-4 w-20" />
                <Bone className="h-9 w-16" />
              </div>
            ))}
          </div>
        </Loading>
      ) : null}

      {stats ? (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-text-3">
            {stats.scope === 'all'
              ? t('stats.scope.all')
              : t('stats.scope.mine')}
            {t('stats.scope.suffix')}
          </p>
          {stats.scope === 'all' ? (
            <Button onClick={() => setExportOpen(true)}>
              <Download className="size-4" />
              {t('stats.export')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {error ? <ErrorBar message={error} /> : null}

      {stats ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <StatCard
            label={t('adminInst.effectiveTotal')}
            count={stats.total}
            highlight
          />
          <StatCard label={t('stats.card.todo')} count={stats.todo} />
          {entries.map((e) => (
            <StatCard key={e.key} label={e.label} count={e.count} />
          ))}
        </div>
      ) : null}

      {stats?.scope === 'all' ? (
        <ExportDrawer open={exportOpen} onOpenChange={setExportOpen} />
      ) : null}
    </div>
  )
}

function StatCard({
  label,
  count,
  highlight,
}: {
  label: string
  count: number
  highlight?: boolean
}) {
  return (
    <div className="rounded-2xl bg-block p-5">
      <p className="text-xs font-medium text-text-3">{label}</p>
      <p
        className={
          highlight
            ? 'mt-2 text-3xl font-semibold text-primary-text tabular-nums'
            : 'mt-2 text-3xl font-semibold text-foreground tabular-nums'
        }
      >
        {count}
      </p>
    </div>
  )
}

const EXPORT_STATUSES = [
  ['voided', 'adminInst.voided'],
  ['running', 'stats.status.running'],
  ['approved', 'stats.status.approved'],
  ['rejected', 'stats.status.rejected'],
  ['withdrawn', 'stats.status.withdrawn'],
  ['archived', 'stats.status.archived'],
] as const

const ALL_TEMPLATES = '__all__'

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`
}

/** 导出筛选右侧抽屉（UI_GUIDELINES §4.1：多字段表单使用右侧抽屉） */
function ExportDrawer({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const t = useT()
  const [defs, setDefs] = useState<Array<{ id: number; name: string }>>([])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [statuses, setStatuses] = useState<Set<string>>(new Set())
  const [defId, setDefId] = useState(ALL_TEMPLATES)
  const [keyword, setKeyword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const now = new Date()
    setTo(ymd(now))
    setFrom(ymd(new Date(now.getTime() - 29 * 86400000)))
    setError(null)
    api<{ items: Array<{ id: number; name: string }> }>(
      '/defs?all=1&pageSize=100',
    )
      .then((r) => setDefs(r.items))
      .catch(() => setDefs([]))
  }, [open])

  const toggleStatus = (s: string) =>
    setStatuses((prev) => {
      const n = new Set(prev)
      if (n.has(s)) n.delete(s)
      else n.add(s)
      return n
    })

  const buildQuery = () => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (statuses.size) p.set('statuses', [...statuses].join(','))
    if (defId !== ALL_TEMPLATES) p.set('defId', defId)
    if (keyword.trim()) p.set('keyword', keyword.trim())
    return p
  }

  async function doExport() {
    setBusy(true)
    setError(null)
    try {
      const p = buildQuery()
      const pre = await api<{ total: number; limit: number }>(
        `/admin/export?${p.toString()}&count=1`,
      )
      if (pre.total === 0) {
        await warnMessage(t('stats.export.empty'))
        return
      }
      if (pre.total > pre.limit) {
        const go = await confirmAction(
          t('stats.export.limitWarn', {
            total: pre.total,
            limit: pre.limit,
          }),
          t('stats.export.title'),
        )
        if (!go) return
      }
      const now = new Date()
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate(),
      ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(
        now.getMinutes(),
      ).padStart(2, '0')}`
      const fname = `${t('stats.export.fileName')}_${stamp}.xlsx`
      await downloadFile(
        `/admin/export?${p.toString()}&fname=${encodeURIComponent(fname)}`,
      )
      onOpenChange(false)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('stats.export.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('stats.export.title')}
      description={t('stats.export.desc')}
      sizeClassName="md:max-w-[480px]"
      preventClose={busy}
      footer={
        <>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t('common.cancel')}
          </Button>
          <Button onClick={doExport} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {t('stats.export.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0 space-y-1.5">
            <Label className="text-xs text-text-2">
              {t('stats.export.from')}
            </Label>
            <DatePicker
              value={from}
              onChange={setFrom}
              placeholder={t('stats.export.datePlaceholder')}
            />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label className="text-xs text-text-2">
              {t('stats.export.to')}
            </Label>
            <DatePicker
              value={to}
              onChange={setTo}
              placeholder={t('stats.export.datePlaceholder')}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs text-text-2">
            {t('stats.export.statusLabel')}
            <span className="ml-2 font-normal text-text-3">
              {t('adminInst.exportDefault')}
            </span>
          </Label>
          <div className="flex flex-wrap gap-1.5">
            {EXPORT_STATUSES.map(([v, l]) => (
              <button
                key={v}
                type="button"
                onClick={() => toggleStatus(v)}
                className={pillClass(statuses.has(v))}
              >
                {t(l)}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs text-text-2">
            {t('stats.export.templateLabel')}
          </Label>
          <Select value={defId} onValueChange={setDefId}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_TEMPLATES}>
                {t('stats.export.allTemplates')}
              </SelectItem>
              {defs.map((d) => (
                <SelectItem key={d.id} value={String(d.id)}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {defId !== ALL_TEMPLATES ? (
            <p className="text-xs text-text-3">
              {t('stats.export.templateHint')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs text-text-2">
            {t('stats.export.keywordLabel')}
          </Label>
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('stats.export.keywordPlaceholder')}
          />
        </div>

        {error ? <ErrorBar message={error} /> : null}
      </div>
    </Drawer>
  )
}
