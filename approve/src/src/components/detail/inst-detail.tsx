import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  AlertCircle,
  Check,
  ImagePlus,
  Loader2,
  Trash2,
  X,
} from 'lucide-react'
import { cn } from '#/lib/utils'
import { api, ApiError, uploadFile } from '#/lib/api'
import {
  confirmAction,
  openUserCard,
  previewImage,
  toastSuccess,
  useBeforeCloseGuard,
  warnMessage,
} from '#/lib/dootask'
import { useFrozenSnapshot } from '#/lib/use-animated-presence'
import { useT } from '#/lib/i18n/context'
import type { MsgKey } from '#/lib/i18n/messages'
import { FormRenderer } from '#/components/form/FormRenderer'
import { VoidApproval } from './void-approval'
import { pickUsers } from '#/lib/form/picker'
import { useUsers } from '#/lib/use-users'
import { useDraft } from '#/lib/draft'
import { dropBlankRows, fitFormValue, validateForm } from '#/lib/form'
import { UserAvatar, UserChip } from '#/components/ui/user-chip'
import { Button } from '#/components/ui/button'
import { Drawer } from '#/components/ui/drawer'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Textarea } from '#/components/ui/textarea'
import { Badge } from '#/components/ui/badge'
import { Alert, AlertDescription } from '#/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import {
  Bone,
  DraftNotice,
  ErrorBar,
  FormSkeleton,
  Loading,
  StatusBadge,
  SubPageBreadcrumb,
  formatTime,
} from '#/components/ui/misc'
import type { FileValue, FormErrors } from '#/lib/form/types'
import type {
  CommentImage,
  InstDetail as InstDetailData,
  ProcEventRow,
  UserLite,
} from '#/lib/types'

// 引擎运行态：0待审(退回待修改)/1审批中/2通过/3拒绝/4撤回/5作废。
const STATE_RUNNING = 1
const STATE_RETURNED = 0
const STATE_WITHDRAWN = 4

const EMPTY_COMMENT: { comment: string; images: Array<FileValue> } = {
  comment: '',
  images: [],
}

const EVENT_LABEL: Partial<Record<string, MsgKey>> = {
  submit: 'detail.event.submit',
  approve: 'detail.event.approve',
  reject: 'detail.event.reject',
  return: 'detail.event.return',
  withdraw: 'detail.event.withdraw',
  transfer: 'detail.event.transfer',
  addsign: 'detail.event.addsign',
  comment: 'detail.event.comment',
  archive: 'detail.event.archive',
  void: 'adminInst.voidEvent',
}

const ACTION_META: Partial<Record<string, { labelKey: MsgKey; cls: string }>> =
  {
    voided: {
      labelKey: 'adminInst.voided',
      cls: 'bg-fill text-text-2',
    },
    pending: {
      labelKey: 'detail.action.pending',
      cls: 'bg-info-soft text-info-text',
    },
    approved: {
      labelKey: 'detail.action.approved',
      cls: 'bg-primary-soft text-primary-text',
    },
    rejected: {
      labelKey: 'detail.action.rejected',
      cls: 'bg-danger-soft text-danger-text',
    },
    returned: {
      labelKey: 'detail.action.returned',
      cls: 'bg-warning-soft text-warning-text',
    },
    transferred: {
      labelKey: 'detail.action.transferred',
      cls: 'bg-fill text-text-2',
    },
    withdrawn: {
      labelKey: 'detail.action.withdrawn',
      cls: 'bg-fill text-text-2',
    },
    skipped: {
      labelKey: 'detail.action.skipped',
      cls: 'bg-fill text-text-2',
    },
  }

function ActionBadge({ action }: { action: string }) {
  const t = useT()
  const meta = ACTION_META[action]
  const label = meta ? t(meta.labelKey) : action
  const cls = meta?.cls ?? 'bg-fill text-text-2'
  return <Badge className={cn('border-transparent', cls)}>{label}</Badge>
}

const MODE_LABEL: Partial<Record<string, MsgKey>> = {
  or: 'detail.mode.or',
  cosign: 'detail.mode.cosign',
  sequence: 'detail.mode.sequence',
}

const END_NOTE: Partial<Record<number, MsgKey>> = {
  0: 'detail.end.returned',
  1: 'detail.end.running',
  2: 'detail.end.approved',
  3: 'detail.end.rejected',
  4: 'detail.end.withdrawn',
  5: 'adminInst.voided',
}

function useInstDetailState({
  instId,
  active,
  onChanged,
  onDeleted,
}: {
  instId: number | null
  active: boolean
  onChanged?: () => void
  onDeleted?: () => void
}) {
  const t = useT()
  const [data, setData] = useState<InstDetailData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [comment, setComment] = useState('')
  const [images, setImages] = useState<Array<FileValue>>([])
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const [editTitle, setEditTitle] = useState('')
  const [editValue, setEditValue] = useState<Record<string, unknown>>({})
  const [editErrors, setEditErrors] = useState<FormErrors>({})

  useDraft(
    active && instId ? `comment:${instId}` : null,
    { comment, images },
    EMPTY_COMMENT,
    (saved) => {
      setComment(saved.comment)
      setImages(saved.images)
    },
  )

  const resubmitting =
    !!data?.is_initiator &&
    (data.inst.state === STATE_RETURNED || data.inst.state === STATE_WITHDRAWN)

  const editPristine = useMemo(
    () => ({
      title: data?.inst.title ?? '',
      value: data?.form_data ?? {},
    }),
    [data],
  )
  const editDraftValue = useMemo(
    () => ({ title: editTitle, value: editValue }),
    [editTitle, editValue],
  )
  const editDraft = useDraft(
    active && instId && resubmitting ? `resubmit:${instId}` : null,
    editDraftValue,
    editPristine,
    (saved) => {
      if (!data) return
      const s = saved as
        | { title?: unknown; value?: Record<string, unknown> }
        | Record<string, unknown>
      if (
        typeof s === 'object' &&
        'value' in s &&
        s.value &&
        typeof s.value === 'object'
      ) {
        if (typeof s.title === 'string') setEditTitle(s.title)
        setEditValue(fitFormValue(data.form_schema, s.value))
      } else {
        setEditValue(fitFormValue(data.form_schema, saved))
      }
    },
  )

  const dirty = useMemo(() => {
    if (!active || !data || busy) return false
    const commentDirty = comment.trim().length > 0 || images.length > 0
    const resubmitDirty =
      resubmitting &&
      (editTitle !== editPristine.title ||
        JSON.stringify(editValue) !== JSON.stringify(editPristine.value))
    return commentDirty || resubmitDirty
  }, [
    active,
    data,
    busy,
    comment,
    images,
    resubmitting,
    editTitle,
    editValue,
    editPristine,
  ])

  useBeforeCloseGuard(dirty)

  const load = useCallback(
    async (silent = false) => {
      if (!instId) return
      if (!silent) {
        setLoading(true)
        setError(null)
        setActionError(null)
      }
      try {
        const d = await api<InstDetailData>(`/insts/${instId}`)
        setData(d)
        setEditTitle(d.inst.title)
        setEditValue(d.form_data)
        setEditErrors({})
      } catch (e) {
        setError(e instanceof ApiError ? e.message : t('detail.loadFailed'))
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [instId, t],
  )

  useEffect(() => {
    if (!active || !instId) return
    setComment('')
    setImages([])
    setActionError(null)
    setData((prev) => (prev?.inst.id === instId ? prev : null))
    void load(false)
  }, [active, instId, load])

  const userIds = data
    ? [
        data.inst.initiator_id,
        ...data.actors.map((a) => a.userid),
        ...data.events.map((e) => e.actor_id),
        ...data.flow.flatMap((n) => n.approverIds),
      ]
    : []
  const userOf = useUsers(userIds)

  const activeTaskId = data?.active_task?.id ?? null
  const canWithdraw =
    !!data?.is_initiator &&
    data.inst.state === STATE_RUNNING &&
    !!data.active_task &&
    data.active_task.pending_count === data.active_task.total_approvers

  async function runAct(
    action: string,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    if (!activeTaskId) return
    setBusy(true)
    setActionError(null)
    try {
      await api(`/tasks/${activeTaskId}/act`, {
        method: 'POST',
        json: {
          action,
          comment: comment.trim() || undefined,
          images: images.length ? images : undefined,
          ...extra,
        },
      })
      setComment('')
      setImages([])
      await load(true)
      onChanged?.()
      const labelKey = EVENT_LABEL[action]
      if (labelKey) void toastSuccess(t(labelKey))
    } catch (e) {
      setActionError(
        e instanceof ApiError ? e.message : t('detail.error.action'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function withdraw(): Promise<void> {
    if (!activeTaskId) return
    if (
      !(await confirmAction(
        t('detail.confirm.withdraw'),
        t('detail.confirm.withdrawTitle'),
      ))
    )
      return
    setBusy(true)
    setActionError(null)
    try {
      await api(`/tasks/${activeTaskId}/act`, {
        method: 'POST',
        json: {
          action: 'withdraw',
          comment: comment.trim() || undefined,
          images: images.length ? images : undefined,
        },
      })
      setComment('')
      setImages([])
      await load(true)
      onChanged?.()
      void toastSuccess(t('detail.event.withdraw'))
    } catch (e) {
      setActionError(
        e instanceof ApiError ? e.message : t('detail.error.withdraw'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function transfer(): Promise<void> {
    const r = await pickUsers({ multiple: false })
    if (r.status !== 'picked') return
    await runAct('transfer', { transferTo: r.ids[0] })
  }

  async function addsign(): Promise<void> {
    const r = await pickUsers({ multiple: true })
    if (r.status !== 'picked') return
    await runAct('addsign', { addsignTo: r.ids })
  }

  async function resubmit(): Promise<void> {
    if (!data || !instId) return
    const { valid, errors: errs } = validateForm(
      data.form_schema,
      editValue,
      t,
    )
    if (!valid) {
      setEditErrors(errs)
      return
    }
    setEditErrors({})
    setBusy(true)
    setActionError(null)
    try {
      await api(`/insts/${instId}/resubmit`, {
        method: 'POST',
        json: {
          title: editTitle.trim() || data.inst.title,
          formData: dropBlankRows(data.form_schema, editValue),
        },
      })
      editDraft.discard()
      await load(true)
      onChanged?.()
      void toastSuccess(t('detail.act.resubmit'))
    } catch (e) {
      setActionError(
        e instanceof ApiError ? e.message : t('detail.error.resubmit'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function postComment(): Promise<void> {
    if (!instId) return
    const text = comment.trim()
    if (!text && images.length === 0) {
      await warnMessage(t('detail.error.commentEmpty'))
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      await api(`/insts/${instId}/comment`, {
        method: 'POST',
        json: {
          comment: text || undefined,
          images: images.length ? images : undefined,
        },
      })
      setComment('')
      setImages([])
      await load(true)
      onChanged?.()
      void toastSuccess(t('detail.event.comment'))
    } catch (e) {
      setActionError(
        e instanceof ApiError ? e.message : t('detail.error.comment'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function deleteApproval() {
    if (!data || !instId) return
    if (
      !(await confirmAction(
        t('adminInst.deleteConfirm', { title: data.inst.title }),
        t('adminInst.delete'),
      ))
    )
      return
    setBusy(true)
    setActionError(null)
    try {
      await api(`/admin/insts/${instId}`, { method: 'DELETE' })
      void toastSuccess(t('common.delete'))
      onDeleted?.()
    } catch (e) {
      setActionError(
        e instanceof ApiError ? e.message : t('detail.error.action'),
      )
      setBusy(false)
    }
  }

  return {
    data,
    loading,
    error,
    comment,
    setComment,
    images,
    setImages,
    busy,
    actionError,
    editTitle,
    setEditTitle,
    editValue,
    setEditValue,
    editErrors,
    setEditErrors,
    editDraft,
    userOf,
    canWithdraw,
    canResubmit: resubmitting,
    load,
    runAct,
    withdraw,
    transfer,
    addsign,
    resubmit,
    postComment,
    deleteApproval,
  }
}

/** 动作按钮组（抽屉吸底栏与独立详情页共用） */
function ActionButtons({
  state,
  instId,
  onVoided,
}: {
  state: ReturnType<typeof useInstDetailState>
  instId: number
  onVoided: () => Promise<void>
}) {
  const t = useT()
  const { data, busy } = state
  if (!data) return null
  const { inst, can_act } = data

  return (
    <>
      {data.can_void ? (
        <VoidApproval
          instId={instId}
          title={inst.title}
          status={inst.status}
          onVoided={onVoided}
        />
      ) : null}
      {data.can_delete ? (
        <Button
          variant="destructive"
          onClick={state.deleteApproval}
          disabled={busy}
        >
          <Trash2 className="size-4" />
          {t('adminInst.delete')}
        </Button>
      ) : null}
      {can_act ? (
        <>
          <Button
            variant="outline"
            onClick={state.transfer}
            disabled={busy}
          >
            {t('detail.act.transfer')}
          </Button>
          <Button variant="outline" onClick={state.addsign} disabled={busy}>
            {t('detail.act.addsign')}
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              if (
                await confirmAction(
                  t('detail.confirm.return'),
                  t('detail.confirm.returnTitle'),
                )
              ) {
                await state.runAct('return', { returnTo: 'initiator' })
              }
            }}
            disabled={busy}
          >
            {t('detail.act.return')}
          </Button>
          <Button
            variant="destructive"
            onClick={async () => {
              if (
                await confirmAction(
                  t('detail.confirm.reject'),
                  t('detail.confirm.rejectTitle'),
                )
              ) {
                await state.runAct('reject')
              }
            }}
            disabled={busy}
          >
            {t('detail.act.reject')}
          </Button>
          <Button
            onClick={() => state.runAct('approve')}
            disabled={busy}
          >
            {t('detail.act.approve')}
          </Button>
        </>
      ) : null}
      {state.canWithdraw ? (
        <Button variant="outline" onClick={state.withdraw} disabled={busy}>
          {t('detail.act.withdraw')}
        </Button>
      ) : null}
      {state.canResubmit ? (
        <Button onClick={state.resubmit} disabled={busy}>
          {t('detail.act.resubmit')}
        </Button>
      ) : null}
      <Button
        variant="secondary"
        onClick={state.postComment}
        disabled={busy}
      >
        {t('detail.act.commentOnly')}
      </Button>
    </>
  )
}

/**
 * 审批详情右侧抽屉（UI_GUIDELINES §4.1–4.3）：
 * - 单一 --block 表面，分区用轻分隔线平铺，严禁抽屉内套卡片；
 * - 吸底操作栏固定展示审批主操作，退场冻结内容防闪烁。
 */
export function InstDetailDrawer({
  instId,
  open,
  onOpenChange,
  onChanged,
  onDeleted,
}: {
  instId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged?: () => void
  onDeleted?: () => void
}) {
  const t = useT()
  const displayInstId = useFrozenSnapshot(instId, open)
  const state = useInstDetailState({
    instId: displayInstId,
    active: open,
    onChanged,
    onDeleted,
  })
  const { data } = state

  const handleVoided = async () => {
    await state.load(true)
    onChanged?.()
  }

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      sizeClassName="md:max-w-[680px]"
      preventClose={state.busy}
      title={
        data
          ? data.inst.title
          : displayInstId
            ? t('detail.title', { id: displayInstId })
            : t('page.title.detail')
      }
      headerBadge={data ? <StatusBadge status={data.inst.status} /> : undefined}
      description={
        data ? (
          <span className="inline-flex items-center gap-2">
            <UserChip
              user={state.userOf(data.inst.initiator_id)}
              size="xs"
              card
            />
            <span>{formatTime(data.inst.created_at)}</span>
          </span>
        ) : undefined
      }
      footer={
        data && displayInstId ? (
          <ActionButtons
            state={state}
            instId={displayInstId}
            onVoided={handleVoided}
          />
        ) : undefined
      }
    >
      {state.loading && !data ? (
        <Loading className="space-y-6">
          <FormSkeleton fields={4} />
          <div className="space-y-3 border-t border-separator pt-5">
            <Bone className="h-4 w-20" />
            <Bone className="h-16 w-full rounded-xl" />
          </div>
        </Loading>
      ) : state.error || !data ? (
        <ErrorBar message={state.error ?? t('detail.notFound')} />
      ) : (
        <div className="divide-y divide-separator">
          {/* 表单区（单表面直接平铺，禁套卡） */}
          <DrawerSection title={t('detail.section.form')} first>
            {state.canResubmit ? (
              <div className="space-y-4">
                <Alert className="rounded-xl bg-warning-soft text-warning-text [&>svg]:text-warning-text">
                  <AlertCircle />
                  <AlertDescription className="text-warning-text">
                    {data.inst.state === STATE_WITHDRAWN
                      ? t('detail.withdrawnHint')
                      : t('detail.returnedHint')}
                  </AlertDescription>
                </Alert>
                {state.editDraft.restored ? (
                  <DraftNotice
                    onClear={() => {
                      state.setEditTitle(data.inst.title)
                      state.setEditValue(data.form_data)
                      state.setEditErrors({})
                    }}
                  />
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="drawer-resubmit-title">
                    {t('startForm.titleLabel')}
                  </Label>
                  <Input
                    id="drawer-resubmit-title"
                    value={state.editTitle}
                    maxLength={200}
                    onChange={(e) => state.setEditTitle(e.target.value)}
                    placeholder={t('startForm.titlePlaceholder')}
                    disabled={state.busy}
                  />
                </div>
                <FormRenderer
                  schema={data.form_schema}
                  value={state.editValue}
                  onChange={state.setEditValue}
                  errors={state.editErrors}
                />
              </div>
            ) : (
              <FormRenderer
                schema={data.form_schema}
                value={data.form_data}
                readOnly
              />
            )}
          </DrawerSection>

          {/* 流程进度 */}
          {data.flow.length > 0 ? (
            <DrawerSection title={t('detail.section.progress')}>
              <FlowProgress data={data} userOf={state.userOf} />
            </DrawerSection>
          ) : null}

          {/* 审批意见 / 评论输入（操作按钮吸底在 Footer） */}
          <DrawerSection title={t('detail.section.action')}>
            {state.actionError ? <ErrorBar message={state.actionError} /> : null}
            <Textarea
              value={state.comment}
              onChange={(e) => state.setComment(e.target.value)}
              placeholder={t('detail.commentPlaceholder')}
              rows={2}
            />
            <CommentImageInput
              images={state.images}
              onChange={state.setImages}
              disabled={state.busy}
            />
            {!data.can_act &&
            !state.canWithdraw &&
            !state.canResubmit &&
            !data.can_void &&
            !data.can_delete ? (
              <p className="mt-2 text-xs text-text-3">{t('detail.noAction')}</p>
            ) : null}
          </DrawerSection>

          {/* 时间线 */}
          <DrawerSection title={t('detail.section.timeline')}>
            <Timeline events={data.events} userOf={state.userOf} />
          </DrawerSection>
        </div>
      )}
    </Drawer>
  )
}

function DrawerSection({
  title,
  first,
  children,
}: {
  title: string
  first?: boolean
  children: ReactNode
}) {
  return (
    <section className={cn(first ? 'pb-5' : 'py-5')}>
      <h3 className="mb-3 text-xs font-semibold tracking-wide text-text-3">
        {title}
      </h3>
      {children}
    </section>
  )
}

/**
 * 独立路由详情页（兼容消息卡片直达 /details?id= 与 /insts/$id）。
 */
export function InstDetailView({
  instId,
  backTo,
  standalone = false,
}: {
  instId: number
  backTo?: string
  standalone?: boolean
}) {
  const t = useT()
  const navigate = useNavigate()
  const state = useInstDetailState({
    instId,
    active: true,
    onDeleted: () => {
      void navigate({ to: (backTo || '/admin/insts') as '/admin/insts' })
    },
  })
  const { data } = state

  if (state.loading && !data) {
    return (
      <Loading className="space-y-4">
        {!standalone ? (
          <SubPageBreadcrumb
            parent={backTo}
            current={t('detail.title', { id: instId })}
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Bone className="h-7 w-48" />
          <Bone className="h-[22px] w-14 rounded-full" />
        </div>
        <Section title={t('detail.section.form')}>
          <FormSkeleton fields={3} />
        </Section>
      </Loading>
    )
  }

  if (state.error || !data) {
    return (
      <div className="space-y-4">
        {!standalone ? (
          <SubPageBreadcrumb
            parent={backTo}
            current={t('detail.title', { id: instId })}
          />
        ) : null}
        <ErrorBar message={state.error ?? t('detail.notFound')} />
      </div>
    )
  }

  const { inst } = data

  return (
    <div className="space-y-4">
      {!standalone ? (
        <SubPageBreadcrumb
          parent={backTo}
          current={t('detail.title', { id: instId })}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-block px-5 py-4">
        <h2 className="text-base font-semibold text-foreground">{inst.title}</h2>
        <StatusBadge status={inst.status} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
          <UserChip user={state.userOf(inst.initiator_id)} size="xs" card />
          <span>{formatTime(inst.created_at)}</span>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <Section title={t('detail.section.form')}>
            {state.canResubmit ? (
              <div className="space-y-4">
                <Alert className="rounded-xl bg-warning-soft text-warning-text [&>svg]:text-warning-text">
                  <AlertCircle />
                  <AlertDescription className="text-warning-text">
                    {inst.state === STATE_WITHDRAWN
                      ? t('detail.withdrawnHint')
                      : t('detail.returnedHint')}
                  </AlertDescription>
                </Alert>
                {state.editDraft.restored ? (
                  <DraftNotice
                    onClear={() => {
                      state.setEditTitle(data.inst.title)
                      state.setEditValue(data.form_data)
                      state.setEditErrors({})
                    }}
                  />
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="resubmit-approval-title">
                    {t('startForm.titleLabel')}
                  </Label>
                  <Input
                    id="resubmit-approval-title"
                    value={state.editTitle}
                    maxLength={200}
                    onChange={(e) => state.setEditTitle(e.target.value)}
                    placeholder={t('startForm.titlePlaceholder')}
                    disabled={state.busy}
                  />
                </div>
                <FormRenderer
                  schema={data.form_schema}
                  value={state.editValue}
                  onChange={state.setEditValue}
                  errors={state.editErrors}
                />
              </div>
            ) : (
              <FormRenderer
                schema={data.form_schema}
                value={data.form_data}
                readOnly
              />
            )}
          </Section>

          <Section title={t('detail.section.action')}>
            {state.actionError ? <ErrorBar message={state.actionError} /> : null}
            <Textarea
              value={state.comment}
              onChange={(e) => state.setComment(e.target.value)}
              placeholder={t('detail.commentPlaceholder')}
              rows={2}
            />
            <CommentImageInput
              images={state.images}
              onChange={state.setImages}
              disabled={state.busy}
            />
            <div className="mt-3 flex flex-wrap gap-2">
              <ActionButtons
                state={state}
                instId={instId}
                onVoided={() => state.load(true)}
              />
            </div>
            {!data.can_act &&
            !state.canWithdraw &&
            !state.canResubmit &&
            !data.can_void &&
            !data.can_delete ? (
              <p className="mt-2 text-xs text-text-3">{t('detail.noAction')}</p>
            ) : null}
          </Section>
        </div>

        <div className="space-y-4 lg:col-span-5">
          {data.flow.length > 0 ? (
            <Section title={t('detail.section.progress')}>
              <FlowProgress data={data} userOf={state.userOf} />
            </Section>
          ) : null}
          <Section title={t('detail.section.timeline')}>
            <Timeline events={data.events} userOf={state.userOf} />
          </Section>
        </div>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="text-xs font-semibold tracking-wide text-text-3">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

type StepStatus = 'done' | 'active' | 'rejected' | 'future'

function StepDot({ status }: { status: StepStatus }) {
  const base =
    'flex size-5 shrink-0 items-center justify-center rounded-full border-2'
  if (status === 'done')
    return (
      <span className={cn(base, 'border-primary bg-primary text-white')}>
        <Check className="size-3" />
      </span>
    )
  if (status === 'rejected')
    return (
      <span className={cn(base, 'border-danger bg-danger text-white')}>
        <X className="size-3" />
      </span>
    )
  if (status === 'active')
    return (
      <span className="relative flex size-5 shrink-0 items-center justify-center">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-info opacity-60" />
        <span className={cn(base, 'border-info bg-info')} />
      </span>
    )
  return <span className={cn(base, 'border-fill-strong bg-block')} />
}

interface StepPerson {
  uid: number
  action: string
  role?: string
  comment?: string | null
  plain?: boolean
}
interface FlowStep {
  key: string
  title: string
  mode?: string
  status: StepStatus
  note?: string
  people: Array<StepPerson>
}

function FlowProgress({
  data,
  userOf,
}: {
  data: InstDetailData
  userOf: (id: number) => UserLite
}) {
  const t = useT()
  const { flow, cur_node_seq_idx, actors, tasks, inst } = data
  const instClosed =
    inst.state === 2 || inst.state === 3 || inst.state === 4 || inst.state === 5
  const latestTaskAt = (i: number) => {
    let latest: (typeof tasks)[number] | undefined
    for (const tk of tasks) {
      if (tk.node_seq_idx === i && (!latest || tk.id > latest.id)) latest = tk
    }
    return latest
  }
  const isBeforeReach = (i: number) =>
    (inst.state === STATE_RUNNING || inst.state === STATE_RETURNED) &&
    i > cur_node_seq_idx
  const actorsAt = (i: number) => {
    if (isBeforeReach(i)) return []
    const lt = latestTaskAt(i)
    return actors.filter(
      (a) =>
        a.node_seq_idx === i &&
        (a.role === 'approver' || a.role === 'addsign') &&
        (lt ? a.task_id === lt.id : true),
    )
  }
  const nodeStatus = (i: number): StepStatus => {
    if (isBeforeReach(i)) return 'future'
    if (actorsAt(i).some((a) => a.action === 'rejected')) return 'rejected'
    if (latestTaskAt(i)?.is_finished) return 'done'
    if (i < cur_node_seq_idx) return 'done'
    if (i === cur_node_seq_idx && inst.state === STATE_RUNNING) return 'active'
    return 'future'
  }
  const nodeClosed = (i: number) =>
    !isBeforeReach(i) && (latestTaskAt(i)?.is_finished === 1 || instClosed)

  const steps: Array<FlowStep> = []
  flow.forEach((node, i) => {
    if (node.type === 'start') {
      steps.push({
        key: `s${i}`,
        title: t('detail.node.start'),
        status: 'done',
        people: [{ uid: inst.initiator_id, action: '', plain: true }],
      })
      return
    }
    if (node.type === 'notifier') {
      const reached = actorsAt(i)
      const ids = reached.length
        ? reached.map((a) => a.userid)
        : node.approverIds
      steps.push({
        key: `n${i}`,
        title: t('detail.node.notifier'),
        status: i <= cur_node_seq_idx ? 'done' : 'future',
        people: ids.map((uid) => ({ uid, action: '', plain: true })),
      })
      return
    }
    const reached = actorsAt(i)
    const closed = nodeClosed(i)
    const people: Array<StepPerson> = reached.length
      ? reached.map((a) => ({
          uid: a.userid,
          action: a.action === 'pending' && closed ? 'skipped' : a.action,
          role: a.role,
          comment: a.comment,
        }))
      : node.approverIds.map((uid) => ({
          uid,
          action: inst.state === 5 ? 'skipped' : 'pending',
        }))
    steps.push({
      key: `a${i}`,
      title: node.name || t('detail.node.approve'),
      mode: people.length > 1 ? node.approveMode : undefined,
      status: nodeStatus(i),
      note: node.isSystem ? t('detail.node.autoApprove') : undefined,
      people,
    })
  })
  steps.push({
    key: 'end',
    title: t('detail.node.end'),
    status:
      inst.state === 2
        ? 'done'
        : inst.state === 3 || inst.state === 4 || inst.state === 5
          ? 'rejected'
          : 'future',
    note: ((k) => (k ? t(k) : undefined))(END_NOTE[inst.state]),
    people: [],
  })

  return (
    <ol>
      {steps.map((step, idx) => (
        <li key={step.key} className="relative flex gap-3 pb-5 last:pb-0">
          {idx < steps.length - 1 ? (
            <span className="absolute top-5 left-2.5 h-[calc(100%-0.5rem)] w-px -translate-x-1/2 bg-fill-strong" />
          ) : null}
          <StepDot status={step.status} />
          <div className="-mt-0.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{step.title}</span>
              {step.mode ? (
                <Badge variant="outline" className="text-xs">
                  {((k) => (k ? t(k) : step.mode))(MODE_LABEL[step.mode])}
                </Badge>
              ) : null}
              {step.note ? (
                <span className="text-xs text-text-3">{step.note}</span>
              ) : null}
            </div>
            {step.people.length > 0 ? (
              <ul className="mt-1.5 space-y-1.5">
                {step.people.map((p, j) => (
                  <li
                    key={`${p.uid}-${j}`}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
                  >
                    <UserChip user={userOf(p.uid)} size="xs" card />
                    {p.role === 'addsign' ? (
                      <Badge variant="outline" className="text-xs">
                        {t('detail.act.addsign')}
                      </Badge>
                    ) : null}
                    {p.plain ? null : <ActionBadge action={p.action} />}
                    {p.comment ? (
                      <span className="text-xs text-text-3">{p.comment}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  )
}

function Timeline({
  events,
  userOf,
}: {
  events: Array<ProcEventRow>
  userOf: (id: number) => UserLite
}) {
  const t = useT()
  if (events.length === 0)
    return <p className="text-sm text-text-3">{t('detail.timeline.empty')}</p>
  return (
    <ol className="space-y-4">
      {[...events].reverse().map((e) => (
        <li key={e.id} className="flex gap-3">
          <UserAvatar
            user={userOf(e.actor_id)}
            size="sm"
            className="mt-0.5"
            card
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm">
              <button
                type="button"
                className="cursor-pointer rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={() => void openUserCard(e.actor_id)}
              >
                {userOf(e.actor_id).nickname}
              </button>{' '}
              <span className="text-text-2">
                {((k) => (k ? t(k) : e.action))(EVENT_LABEL[e.action])}
              </span>
            </p>
            {e.remark ? (
              <p className="mt-0.5 text-sm text-text-2">{e.remark}</p>
            ) : null}
            {e.attachments && e.attachments.length > 0 ? (
              <CommentThumbs images={e.attachments} />
            ) : null}
            <p className="mt-0.5 text-xs text-text-3">
              {formatTime(e.created_at)}
            </p>
          </div>
        </li>
      ))}
    </ol>
  )
}

function CommentThumbs({ images }: { images: Array<CommentImage> }) {
  const list = images.filter((im) => im.url).map((im) => im.url)
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {images.map((img, i) =>
        img.url ? (
          <button
            key={i}
            type="button"
            onClick={() =>
              previewImage(list, Math.max(0, list.indexOf(img.url)))
            }
            className="img-checkerboard block size-20 overflow-hidden rounded-lg"
          >
            <img
              src={img.url}
              alt={img.name}
              loading="lazy"
              className="size-full cursor-zoom-in object-cover"
            />
          </button>
        ) : (
          <span
            key={i}
            className="rounded-md bg-fill px-2 py-1 text-xs text-text-2"
          >
            {img.name}
          </span>
        ),
      )}
    </div>
  )
}

function CommentImageInput({
  images,
  onChange,
  disabled,
}: {
  images: Array<FileValue>
  onChange: (v: Array<FileValue>) => void
  disabled?: boolean
}) {
  const t = useT()
  const [uploading, setUploading] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const valueRef = useRef(images)
  valueRef.current = images

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (files.length === 0) return
    setError(null)
    setUploading((n) => n + files.length)
    for (const f of files) {
      try {
        const up = await uploadFile(f)
        onChange([
          ...valueRef.current,
          { name: up.name, url: up.url, size: up.size, mime: up.mime },
        ])
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : t('detail.error.uploadFailed', { name: f.name }),
        )
      } finally {
        setUploading((n) => Math.max(0, n - 1))
      }
    }
  }

  const remove = (i: number) => {
    onChange(images.filter((_, j) => j !== i))
  }

  return (
    <div className="mt-2.5 space-y-2">
      {images.length > 0 || uploading > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((img, i) => (
            <div
              key={`${img.url}-${i}`}
              className="group img-checkerboard relative size-16 overflow-hidden rounded-lg"
            >
              <img
                src={img.url}
                alt={img.name}
                className="size-full cursor-zoom-in object-cover"
                onClick={() =>
                  previewImage(
                    images.map((im) => im.url),
                    i,
                  )
                }
              />
              <button
                type="button"
                onClick={() => remove(i)}
                className="absolute top-0 right-0 rounded-bl bg-black/65 p-0.5 text-white opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100"
                aria-label={t('detail.image.remove')}
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
          {uploading > 0 ? (
            <div className="flex size-16 items-center justify-center rounded-lg bg-fill">
              <Loader2 className="size-4 animate-spin text-text-3" />
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="break-all text-xs text-destructive">{error}</p>
      ) : null}
      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-2 transition-colors hover:text-foreground">
        <ImagePlus className="size-4" />
        <span>{t('detail.image.add')}</span>
        <input
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={onPick}
          disabled={disabled}
        />
      </label>
    </div>
  )
}
