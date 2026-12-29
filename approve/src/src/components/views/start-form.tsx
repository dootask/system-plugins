import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { FormRenderer } from '#/components/form/FormRenderer'
import {
  dropBlankRows,
  fitFormValue,
  initialFormValue,
  validateForm,
} from '#/lib/form'
import { useDraft } from '#/lib/draft'
import { toastSuccess, useBeforeCloseGuard } from '#/lib/dootask'
import { useFrozenSnapshot } from '#/lib/use-animated-presence'
import { Button } from '#/components/ui/button'
import { Drawer } from '#/components/ui/drawer'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { TemplateIconBadge } from '#/components/ui/template-icon'
import {
  Bone,
  DraftNotice,
  ErrorBar,
  FormSkeleton,
  Loading,
  SubPageBreadcrumb,
} from '#/components/ui/misc'
import { useT } from '#/lib/i18n/context'
import type { FormErrors, FormSchema } from '#/lib/form/types'

interface DefDetail {
  id: number
  name: string
  category?: string
  icon: string | null
  form_schema: FormSchema
}

function focusFirstError(container: HTMLElement | null) {
  if (!container) return
  const firstErr = container.querySelector<HTMLElement>('[data-field-error]')
  if (!firstErr) return
  firstErr.scrollIntoView({ behavior: 'smooth', block: 'center' })
  // UI_GUIDELINES §5.4：仅桌面端自动聚焦，触屏端禁自动聚焦弹软键盘
  const isCoarse =
    typeof window !== 'undefined' &&
    window.matchMedia('(pointer: coarse)').matches
  if (!isCoarse) {
    const input = firstErr.querySelector<HTMLElement>(
      'input, textarea, button[role="combobox"]',
    )
    input?.focus({ preventScroll: true })
  }
}

function useStartFormState(
  defId: number | null,
  active: boolean,
  onSuccess: (instId: number) => void,
) {
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const [detail, setDetail] = useState<DefDetail | null>(null)
  const [title, setTitle] = useState('')
  const [value, setValue] = useState<Record<string, unknown>>({})
  const [errors, setErrors] = useState<FormErrors>({})
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!active || !defId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setErrors({})
    setSubmitting(false)
    api<DefDetail>(`/defs/${defId}`)
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        setTitle(d.name)
        setValue(initialFormValue(d.form_schema))
      })
      .catch((e) => {
        if (cancelled) return
        setError(e instanceof ApiError ? e.message : t('startForm.loadFailed'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [active, defId, t])

  const pristine = useMemo(
    () => ({
      title: detail?.name ?? '',
      value: detail ? initialFormValue(detail.form_schema) : {},
    }),
    [detail],
  )
  const draftValue = useMemo(() => ({ title, value }), [title, value])
  const draft = useDraft(
    active && detail ? `start:${detail.id}` : null,
    draftValue,
    pristine,
    (saved) => {
      if (!detail) return
      const s = saved as
        | { title?: unknown; value?: Record<string, unknown> }
        | Record<string, unknown>
      if (
        typeof s === 'object' &&
        'value' in s &&
        s.value &&
        typeof s.value === 'object'
      ) {
        if (typeof s.title === 'string') setTitle(s.title)
        setValue(fitFormValue(detail.form_schema, s.value))
      } else {
        setValue(fitFormValue(detail.form_schema, saved))
      }
    },
  )

  const dirty = useMemo(() => {
    if (!active || !detail || submitting) return false
    return (
      title !== pristine.title ||
      JSON.stringify(value) !== JSON.stringify(pristine.value)
    )
  }, [active, detail, submitting, title, value, pristine])

  useBeforeCloseGuard(dirty)

  async function submit() {
    if (!detail || submitting) return
    const { valid, errors: errs } = validateForm(detail.form_schema, value, t)
    if (!valid) {
      setErrors(errs)
      requestAnimationFrame(() => focusFirstError(containerRef.current))
      return
    }
    setErrors({})
    setSubmitting(true)
    setError(null)
    try {
      const res = await api<{ id: number }>('/insts', {
        method: 'POST',
        json: {
          defId: detail.id,
          title: title.trim() || detail.name,
          formData: dropBlankRows(detail.form_schema, value),
        },
      })
      draft.discard()
      void toastSuccess(t('common.submit'))
      onSuccess(res.id)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('startForm.submitFailed'))
      setSubmitting(false)
    }
  }

  return {
    containerRef,
    detail,
    title,
    setTitle,
    value,
    setValue,
    errors,
    loading,
    submitting,
    error,
    pristine,
    draft,
    submit,
  }
}

/** 右侧发起申请抽屉（工作台主路径：单表面平铺不套卡 + 吸底提交栏 + 退场冻结） */
export function StartFormDrawer({
  defId,
  open,
  onOpenChange,
  onSubmitted,
}: {
  defId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmitted: (instId: number) => void
}) {
  const t = useT()
  const displayDefId = useFrozenSnapshot(defId, open)
  const form = useStartFormState(displayDefId, open, onSubmitted)

  const headerTitle =
    form.loading && !form.detail ? (
      <Bone className="inline-block h-4 w-24 align-middle" />
    ) : form.detail ? (
      <span className="inline-flex min-w-0 items-center gap-2">
        <TemplateIconBadge
          icon={form.detail.icon}
          category={form.detail.category}
          name={form.detail.name}
          size="sm"
          className="size-6 rounded-md [&_svg]:size-3.5"
        />
        <span className="truncate">{form.detail.name}</span>
      </span>
    ) : (
      t('nav.start')
    )

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={headerTitle}
      sizeClassName="md:max-w-[580px]"
      preventClose={form.submitting}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={form.submitting}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            onClick={form.submit}
            disabled={form.submitting || form.loading || !form.detail}
          >
            {form.submitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : null}
            {form.submitting ? t('startForm.submitting') : t('common.submit')}
          </Button>
        </>
      }
    >
      <div ref={form.containerRef} className="space-y-4">
        {form.error ? <ErrorBar message={form.error} /> : null}
        {form.loading ? (
          <Loading>
            <FormSkeleton fields={5} />
          </Loading>
        ) : form.detail ? (
          <>
            {form.draft.restored ? (
              <DraftNotice
                onClear={() => {
                  form.setTitle(form.pristine.title)
                  form.setValue(form.pristine.value)
                }}
              />
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="drawer-start-approval-title">
                {t('startForm.titleLabel')}
              </Label>
              <Input
                id="drawer-start-approval-title"
                value={form.title}
                maxLength={200}
                onChange={(e) => form.setTitle(e.target.value)}
                placeholder={t('startForm.titlePlaceholder')}
                disabled={form.submitting}
              />
            </div>
            <FormRenderer
              schema={form.detail.form_schema}
              value={form.value}
              onChange={form.setValue}
              errors={form.errors}
            />
          </>
        ) : null}
      </div>
    </Drawer>
  )
}

/** 独立深链发起页（兼容 /start/$defId 外部直达） */
export function StartForm({
  defId,
  backTo,
}: {
  defId: number
  backTo?: string
}) {
  const t = useT()
  const navigate = useNavigate()
  const back = backTo || '/'

  const form = useStartFormState(defId, true, (instId) => {
    void navigate({
      to: '/insts/$id',
      params: { id: String(instId) },
      search: { from: '/mine' },
    })
  })

  const actions = (
    <>
      <Button
        variant="outline"
        onClick={() => void navigate({ to: back })}
        disabled={form.submitting}
      >
        {t('common.cancel')}
      </Button>
      <Button
        onClick={form.submit}
        disabled={form.submitting || !form.detail}
      >
        {form.submitting ? <Loader2 className="size-4 animate-spin" /> : null}
        {form.submitting ? t('startForm.submitting') : t('common.submit')}
      </Button>
    </>
  )

  return (
    <div ref={form.containerRef} className="space-y-4">
      <SubPageBreadcrumb
        parent={back}
        current={
          form.loading ? (
            <Bone className="inline-block h-4 w-24 align-middle" />
          ) : form.detail ? (
            <span className="inline-flex items-center gap-2">
              <TemplateIconBadge
                icon={form.detail.icon}
                category={form.detail.category}
                name={form.detail.name}
                size="sm"
                className="size-6 rounded-md [&_svg]:size-3.5"
              />
              <span className="truncate">{form.detail.name}</span>
            </span>
          ) : (
            t('nav.start')
          )
        }
        actions={
          form.detail || form.loading ? (
            <div className="hidden items-center gap-2 md:flex">{actions}</div>
          ) : undefined
        }
      />

      {form.error ? <ErrorBar message={form.error} /> : null}

      <div className="max-w-3xl rounded-2xl bg-block p-5">
        {form.loading ? (
          <Loading>
            <FormSkeleton />
          </Loading>
        ) : form.detail ? (
          <div className="space-y-4">
            {form.draft.restored ? (
              <DraftNotice
                onClear={() => {
                  form.setTitle(form.pristine.title)
                  form.setValue(form.pristine.value)
                }}
              />
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="start-approval-title">
                {t('startForm.titleLabel')}
              </Label>
              <Input
                id="start-approval-title"
                value={form.title}
                maxLength={200}
                onChange={(e) => form.setTitle(e.target.value)}
                placeholder={t('startForm.titlePlaceholder')}
                disabled={form.submitting}
              />
            </div>
            <FormRenderer
              schema={form.detail.form_schema}
              value={form.value}
              onChange={form.setValue}
              errors={form.errors}
            />
            <div className="flex justify-end gap-2 pt-2 md:hidden">
              {actions}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
