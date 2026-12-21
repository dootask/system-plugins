import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { api, ApiError } from '#/lib/api'
import { FormRenderer } from '#/components/form/FormRenderer'
import {
  dropBlankRows,
  fitFormValue,
  initialFormValue,
  validateForm,
} from '#/lib/form'
import { useDraft } from '#/lib/draft'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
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
  icon: string | null
  form_schema: FormSchema
}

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
  const [detail, setDetail] = useState<DefDetail | null>(null)
  const [title, setTitle] = useState('')
  const [value, setValue] = useState<Record<string, unknown>>({})
  const [errors, setErrors] = useState<FormErrors>({})
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    api<DefDetail>(`/defs/${defId}`)
      .then((d) => {
        setDetail(d)
        setTitle(d.name)
        setValue(initialFormValue(d.form_schema))
      })
      .catch((e) =>
        setError(e instanceof ApiError ? e.message : t('startForm.loadFailed')),
      )
      .finally(() => setLoading(false))
  }, [defId])

  const pristine = useMemo(
    () => ({
      title: detail?.name ?? '',
      value: detail ? initialFormValue(detail.form_schema) : {},
    }),
    [detail],
  )
  const draftValue = useMemo(() => ({ title, value }), [title, value])
  const draft = useDraft(
    detail ? `start:${detail.id}` : null,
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

  async function submit() {
    if (!detail) return
    const { valid, errors: errs } = validateForm(detail.form_schema, value, t)
    if (!valid) {
      setErrors(errs)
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
      navigate({
        to: '/insts/$id',
        params: { id: String(res.id) },
        search: { from: '/mine' },
      })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('startForm.submitFailed'))
      setSubmitting(false)
    }
  }

  const actions = (
    <>
      <Button
        variant="outline"
        onClick={() => navigate({ to: back })}
        disabled={submitting}
      >
        {t('common.cancel')}
      </Button>
      <Button onClick={submit} disabled={submitting || !detail}>
        {submitting ? t('startForm.submitting') : t('common.submit')}
      </Button>
    </>
  )

  return (
    <div className="space-y-6">
      {/* 宽屏取消、提交放在标题行（和胶囊同一行），手机留在表单底部 */}
      <SubPageBreadcrumb
        parent={back}
        current={
          loading ? (
            <Bone className="inline-block h-4 w-20 align-middle" />
          ) : detail ? (
            <span className="inline-flex items-center gap-1.5">
              {detail.icon ? <span>{detail.icon}</span> : null}
              {detail.name}
            </span>
          ) : (
            t('nav.start')
          )
        }
        actions={detail || loading ? actions : undefined}
      />
      {error ? <ErrorBar message={error} /> : null}

      {loading ? (
        <Loading>
          <FormSkeleton />
        </Loading>
      ) : detail ? (
        <div className="space-y-5">
          {draft.restored ? (
            <DraftNotice
              onClear={() => {
                setTitle(pristine.title)
                setValue(pristine.value)
              }}
            />
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="start-approval-title">
              {t('startForm.titleLabel')}
            </Label>
            <Input
              id="start-approval-title"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('startForm.titlePlaceholder')}
              disabled={submitting}
            />
          </div>
          <FormRenderer
            schema={detail.form_schema}
            value={value}
            onChange={setValue}
            errors={errors}
          />
          <div className="flex justify-end gap-2 md:hidden">{actions}</div>
        </div>
      ) : null}
    </div>
  )
}
