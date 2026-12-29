import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { confirmAction, toastSuccess } from '#/lib/dootask'
import { cn } from '#/lib/utils'
import { useT } from '#/lib/i18n/context'
import { categoryDisplayName, groupOf } from '#/lib/categories'
import { useCategories } from '#/lib/use-categories'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Drawer } from '#/components/ui/drawer'
import { TemplateIconBadge } from '#/components/ui/template-icon'
import { Bone, ErrorBar, Loading } from '#/components/ui/misc'

interface PresetItem {
  key: string
  name: string
  category: string
  icon: string | null
  exists: boolean
}

/** 预设模板批量导入右侧抽屉 */
export function TemplateImportDialog({
  open,
  onOpenChange,
  onImported,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onImported: () => void
}) {
  const t = useT()
  const { categories } = useCategories()
  const [items, setItems] = useState<Array<PresetItem>>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setSelected(new Set())
    setError(null)
    setLoading(true)
    api<{ items: Array<PresetItem> }>('/admin/presets')
      .then((r) => setItems(r.items))
      .catch((e) =>
        setError(
          e instanceof ApiError ? e.message : t('designer.import.loadFailed'),
        ),
      )
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const toggleGroup = (keys: Array<string>, allSelected: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      for (const k of keys) {
        if (allSelected) next.delete(k)
        else next.add(k)
      }
      return next
    })

  const groups = useMemo(() => {
    const knownCodes = new Set(categories.map((c) => c.code))
    return categories
      .map((c) => ({
        code: c.code,
        label: categoryDisplayName(c, t),
        items: items.filter((it) => groupOf(it.category, knownCodes) === c.code),
      }))
      .filter((g) => g.items.length > 0)
  }, [items, categories, t])

  const doImport = async () => {
    const keys = [...selected]
    if (keys.length === 0) return
    const dupCount = items.filter((i) => selected.has(i.key) && i.exists).length
    if (dupCount > 0) {
      const go = await confirmAction(
        t('designer.import.dupConfirm', { count: dupCount }),
        t('designer.import.title'),
      )
      if (!go) return
    }
    setBusy(true)
    setError(null)
    try {
      await api('/admin/presets', { method: 'POST', json: { keys } })
      void toastSuccess(t('designer.import.submit'))
      onOpenChange(false)
      onImported()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('designer.import.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('designer.import.title')}
      description={t('designer.import.desc')}
      sizeClassName="md:max-w-[520px]"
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
          <Button onClick={doImport} disabled={busy || selected.size === 0}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {selected.size > 0
              ? t('designer.import.submitCount', { count: selected.size })
              : t('designer.import.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? <ErrorBar message={error} /> : null}

        {loading ? (
          <Loading className="space-y-2">
            <Bone className="mb-3 h-4 w-16" />
            {Array.from({ length: 6 }, (_, i) => (
              <Bone key={i} className="h-11 rounded-xl" />
            ))}
          </Loading>
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-sm text-text-3">
            {t('designer.import.empty')}
          </p>
        ) : (
          <div className="space-y-5">
            {groups.map((g) => {
              const allSelected = g.items.every((it) => selected.has(it.key))
              return (
                <div key={g.code} className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-text-3">
                      {g.label}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        toggleGroup(
                          g.items.map((it) => it.key),
                          allSelected,
                        )
                      }
                      className="text-xs font-medium text-link hover:underline"
                    >
                      {allSelected
                        ? t('designer.import.deselectAll')
                        : t('designer.import.selectAll')}
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {g.items.map((item) => {
                      const checked = selected.has(item.key)
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => toggle(item.key)}
                          className={cn(
                            'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors',
                            checked
                              ? 'bg-primary-soft'
                              : 'bg-fill hover:bg-fill-hover',
                          )}
                        >
                          <span
                            className={cn(
                              'flex size-4 shrink-0 items-center justify-center rounded border',
                              checked
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-fill-strong bg-block',
                            )}
                          >
                            {checked ? <Check className="size-3" /> : null}
                          </span>
                          <TemplateIconBadge
                            icon={item.icon}
                            category={item.category}
                            size="sm"
                          />
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                            {item.name}
                          </span>
                          {item.exists ? (
                            <Badge variant="secondary" className="shrink-0">
                              {t('designer.import.exists')}
                            </Badge>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Drawer>
  )
}
