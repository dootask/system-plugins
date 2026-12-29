import * as React from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { cn } from '#/lib/utils'
import { useFrozenSnapshot } from '#/lib/use-animated-presence'
import { Button } from '#/components/ui/button'
import { Drawer } from '#/components/ui/drawer'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import { pickUsers } from '#/lib/form/picker'
import { useUsers } from '#/lib/use-users'
import { UserAvatar } from '#/components/ui/user-chip'
import { PickButton, PickedChip } from '#/components/ui/picked-chip'
import {
  addBranch,
  approveModeLabel,
  conditionFields,
  insertAfter,
  insertInBranch,
  makeApprover,
  makeCondition,
  makeNotifier,
  makeRoute,
  opLabel,
  removeBranch,
  removeNode,
  setTypeLabel,
  updateBranch,
  updateNode,
} from '#/lib/designer/utils'
import type { ConditionField } from '#/lib/designer/utils'
import { useT } from '#/lib/i18n/context'
import type { TFunc } from '#/lib/i18n/translate'
import type { ApproveMode, SetType } from '#/lib/engine/types'
import type { Condition, ConditionBranch, FlowNode } from '#/lib/engine/flow'
import type { FormSchema } from '#/lib/form/types'

const COND_EMPTY_SENTINEL = '__cond_empty__'

export function FlowDesigner({
  value,
  schema,
  onChange,
}: {
  value: FlowNode
  schema: FormSchema
  onChange: (next: FlowNode) => void
}) {
  const t = useT()
  const [editNodeId, setEditNodeId] = React.useState<string | null>(null)
  const [editBranchId, setEditBranchId] = React.useState<string | null>(null)
  const condFields = React.useMemo(() => conditionFields(schema), [schema])

  const addAfter = (
    parentId: string,
    kind: 'approver' | 'notifier' | 'route',
  ) => {
    const node =
      kind === 'approver'
        ? makeApprover(t)
        : kind === 'notifier'
          ? makeNotifier(t)
          : makeRoute(t)
    onChange(insertAfter(value, parentId, node))
  }
  const addInBranch = (
    branchId: string,
    kind: 'approver' | 'notifier' | 'route',
  ) => {
    const node =
      kind === 'approver'
        ? makeApprover(t)
        : kind === 'notifier'
          ? makeNotifier(t)
          : makeRoute(t)
    onChange(insertInBranch(value, branchId, node))
  }

  return (
    <>
      <div className="overflow-x-auto py-4 select-none">
        <div className="mx-auto flex w-max flex-col items-center px-6">
          <NodeChain
            t={t}
            node={value}
            onAddAfter={addAfter}
            onAddInBranch={addInBranch}
            onEditNode={(id) => {
              setEditBranchId(null)
              setEditNodeId(id)
            }}
            onEditBranch={(id) => {
              setEditNodeId(null)
              setEditBranchId(id)
            }}
            onDeleteNode={(id) => {
              if (editNodeId === id) setEditNodeId(null)
              onChange(removeNode(value, id))
            }}
            onAddBranch={(routeId) => onChange(addBranch(value, routeId, t))}
            onDeleteBranch={(routeId, branchId) => {
              if (editBranchId === branchId) setEditBranchId(null)
              onChange(removeBranch(value, routeId, branchId))
            }}
            condFields={condFields}
          />
        </div>
      </div>

      <NodeConfigDrawer
        t={t}
        root={value}
        nodeId={editNodeId}
        open={editNodeId !== null}
        onOpenChange={(open) => {
          if (!open) setEditNodeId(null)
        }}
        onChange={(id, patch) => onChange(updateNode(value, id, patch))}
      />

      <BranchConfigDrawer
        t={t}
        root={value}
        branchId={editBranchId}
        open={editBranchId !== null}
        condFields={condFields}
        onOpenChange={(open) => {
          if (!open) setEditBranchId(null)
        }}
        onChange={(id, patch) => onChange(updateBranch(value, id, patch))}
      />
    </>
  )
}

interface ChainProps {
  t: TFunc
  node: FlowNode
  onAddAfter: (
    parentId: string,
    kind: 'approver' | 'notifier' | 'route',
  ) => void
  onAddInBranch: (
    branchId: string,
    kind: 'approver' | 'notifier' | 'route',
  ) => void
  onEditNode: (id: string) => void
  onEditBranch: (id: string) => void
  onDeleteNode: (id: string) => void
  onAddBranch: (routeId: string) => void
  onDeleteBranch: (routeId: string, branchId: string) => void
  condFields: Array<ConditionField>
}

function NodeChain(props: ChainProps) {
  const { node } = props
  return (
    <div className="flex flex-col items-center">
      {node.type === 'route' ? (
        <RouteNode {...props} />
      ) : (
        <NodeCard {...props} />
      )}
      <AddButton
        t={props.t}
        parentId={node.nodeId}
        onAdd={(k) => props.onAddAfter(node.nodeId, k)}
      />
      {node.childNode ? <NodeChain {...props} node={node.childNode} /> : null}
    </div>
  )
}

function NodeCard(props: ChainProps) {
  const { t, node, onEditNode, onDeleteNode } = props
  const color =
    node.type === 'start'
      ? 'bg-fill text-foreground'
      : node.type === 'approver'
        ? 'bg-warning-soft text-warning-text'
        : 'bg-info-soft text-info-text'
  const title =
    node.type === 'start'
      ? t('designer.node.initiator')
      : node.type === 'approver'
        ? t('designer.node.approver')
        : t('designer.node.cc')
  const editable = node.type !== 'start'
  return (
    <div
      className={cn(
        'w-60 overflow-hidden rounded-2xl bg-block',
        editable && 'approve-card-hover',
      )}
    >
      <div
        className={cn(
          'flex items-center px-3.5 py-2 text-xs font-semibold',
          color,
        )}
      >
        <span className="flex-1 truncate">{node.name || title}</span>
        {editable ? (
          <button
            type="button"
            onClick={() => onDeleteNode(node.nodeId)}
            className="rounded-sm opacity-75 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => editable && onEditNode(node.nodeId)}
        disabled={!editable}
        className="block w-full px-3.5 py-3 text-left text-sm text-text-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:cursor-default"
      >
        {node.type === 'start'
          ? t('designer.flow.anyoneCanStart')
          : describeActor(node, t)}
      </button>
    </div>
  )
}

function describeActor(node: FlowNode, t: TFunc): string {
  const st: SetType = node.settype ?? 'specific'
  if (st === 'specific' || st === 'selfSelect') {
    const n = node.userIds?.length ?? 0
    return n > 0
      ? t('designer.flow.membersCount', { label: setTypeLabel(st, t), n })
      : t('designer.flow.selectMembers')
  }
  if (st === 'role') {
    const n = node.roleIds?.length ?? 0
    return n > 0
      ? t('designer.flow.rolesCount', { n })
      : t('designer.flow.selectRole')
  }
  if (st === 'leader')
    return t('designer.flow.leaderLevel', { n: node.directorLevel ?? 1 })
  return t('designer.flow.initiatorSelf')
}

function RouteNode(props: ChainProps) {
  const {
    t,
    node,
    onEditBranch,
    onAddBranch,
    onDeleteBranch,
    onAddInBranch,
    condFields,
  } = props
  const branches = node.conditionNodes ?? []
  const multi = branches.length > 1
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        onClick={() => onAddBranch(node.nodeId)}
        className="inline-flex h-7 items-center gap-1 rounded-full bg-block px-3 text-xs font-medium text-foreground transition-colors hover:bg-block-hover"
      >
        <Plus className="size-3.5 text-primary-text" />
        {t('designer.flow.addCondition')}
      </button>
      <div className="h-4 w-px bg-fill-strong" />
      <div className="relative flex items-stretch gap-4">
        {multi ? (
          <>
            <div className="absolute top-0 right-28 left-28 h-px bg-fill-strong" />
            <div className="absolute right-28 bottom-0 left-28 h-px bg-fill-strong" />
          </>
        ) : null}
        {branches.map((b, i) => (
          <div
            key={b.nodeId}
            className="relative flex flex-col items-center pt-4"
          >
            <div className="absolute top-0 left-1/2 h-4 w-px -translate-x-1/2 bg-fill-strong" />
            <div className="approve-card-hover w-56 overflow-hidden rounded-2xl bg-block">
              <div className="flex items-center bg-primary-soft px-3.5 py-2 text-xs font-semibold text-primary-text">
                <span className="flex-1 truncate">
                  {b.name || t('designer.branch.n', { n: i + 1 })}
                </span>
                <button
                  type="button"
                  onClick={() => onDeleteBranch(node.nodeId, b.nodeId)}
                  className="rounded-sm opacity-75 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => onEditBranch(b.nodeId)}
                className="block w-full px-3.5 py-3 text-left text-sm text-text-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
              >
                {describeBranch(b, condFields, t)}
              </button>
            </div>
            <AddButton
              t={t}
              parentId={b.nodeId}
              onAdd={(k) => onAddInBranch(b.nodeId, k)}
            />
            {b.childNode ? <NodeChain {...props} node={b.childNode} /> : null}
            <div className="w-px flex-1 bg-fill-strong" />
          </div>
        ))}
      </div>
    </div>
  )
}

function describeBranch(
  b: ConditionBranch,
  fields: Array<ConditionField>,
  t: TFunc,
): string {
  const conds = b.conditions ?? []
  if (conds.length === 0) return t('designer.flow.defaultBranch')
  return conds
    .map((c) => {
      const f = fields.find((x) => x.field === c.field)
      return `${f?.label ?? c.field} ${opLabel(c.op, t)} ${String(c.value)}`
    })
    .join(t('designer.flow.condJoin'))
}

function AddButton({
  t,
  onAdd,
}: {
  t: TFunc
  parentId: string
  onAdd: (kind: 'approver' | 'notifier' | 'route') => void
}) {
  return (
    <div className="flex flex-col items-center">
      <div className="h-5 w-px bg-fill-strong" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t('designer.flow.addNode')}
            className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-brand-hover"
          >
            <Plus className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="min-w-32">
          {(
            [
              ['approver', t('designer.node.approver')],
              ['notifier', t('designer.node.cc')],
              ['route', t('designer.node.route')],
            ] as const
          ).map(([k, label]) => (
            <DropdownMenuItem key={k} onSelect={() => onAdd(k)}>
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="h-5 w-px bg-fill-strong" />
    </div>
  )
}

function findNode(root: FlowNode, id: string): FlowNode | null {
  if (root.nodeId === id) return root
  for (const b of root.conditionNodes ?? [])
    if (b.childNode) {
      const f = findNode(b.childNode, id)
      if (f) return f
    }
  return root.childNode ? findNode(root.childNode, id) : null
}

function findBranch(root: FlowNode, id: string): ConditionBranch | null {
  for (const b of root.conditionNodes ?? []) {
    if (b.nodeId === id) return b
    if (b.childNode) {
      const f = findBranch(b.childNode, id)
      if (f) return f
    }
  }
  return root.childNode ? findBranch(root.childNode, id) : null
}

function NodeConfigDrawer({
  t,
  root,
  nodeId,
  open,
  onOpenChange,
  onChange,
}: {
  t: TFunc
  root: FlowNode
  nodeId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (id: string, patch: Partial<FlowNode>) => void
}) {
  const displayId = useFrozenSnapshot(nodeId, open)
  const currentNode = displayId ? findNode(root, displayId) : null
  const node = useFrozenSnapshot(currentNode, open)
  const userOf = useUsers(node?.userIds ?? [])

  const isApprover = node?.type === 'approver'
  const st: SetType = node?.settype ?? 'specific'

  const pickUserIds = async () => {
    if (!node) return
    const r = await pickUsers({ value: node.userIds ?? [], multiple: true })
    if (r.status === 'picked') onChange(node.nodeId, { userIds: r.ids })
  }

  return (
    <Drawer
      open={open && Boolean(currentNode)}
      onOpenChange={onOpenChange}
      sizeClassName="md:max-w-[460px]"
      title={
        isApprover
          ? t('designer.flow.approverSettings')
          : t('designer.flow.ccSettings')
      }
      footer={
        <Button type="button" onClick={() => onOpenChange(false)}>
          {t('common.confirm')}
        </Button>
      }
    >
      {node ? (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-[13px] font-medium text-text-2">
              {t('designer.flow.nodeName')}
            </Label>
            <Input
              value={node.name ?? ''}
              onChange={(e) => onChange(node.nodeId, { name: e.target.value })}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-[13px] font-medium text-text-2">
              {isApprover
                ? t('designer.flow.approverSource')
                : t('designer.flow.ccSource')}
            </Label>
            <Select
              value={st}
              onValueChange={(v) =>
                onChange(node.nodeId, { settype: v as SetType })
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {isApprover ? (
                  <>
                    <SelectItem value="specific">
                      {t('designer.settype.specific')}
                    </SelectItem>
                    <SelectItem value="leader">
                      {t('designer.flow.deptManager')}
                    </SelectItem>
                    <SelectItem value="initiator">
                      {t('designer.flow.initiatorSelf')}
                    </SelectItem>
                  </>
                ) : (
                  <SelectItem value="specific">
                    {t('designer.settype.specific')}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            {isApprover && st === 'leader' ? (
              <p className="text-xs text-text-3">
                {t('designer.flow.leaderHint')}
              </p>
            ) : null}
          </div>

          {st === 'specific' ? (
            <div className="space-y-2">
              <Label className="text-[13px] font-medium text-text-2">
                {t('designer.flow.selectMembersLabel')}
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                {(node.userIds ?? []).map((id) => (
                  <PickedChip
                    key={id}
                    icon={<UserAvatar user={userOf(id)} size="xs" />}
                    label={userOf(id).nickname}
                    onRemove={() =>
                      onChange(node.nodeId, {
                        userIds: (node.userIds ?? []).filter((x) => x !== id),
                      })
                    }
                  />
                ))}
                <PickButton
                  label={t('designer.flow.select')}
                  onClick={pickUserIds}
                />
              </div>
            </div>
          ) : null}

          {isApprover && st === 'leader' ? (
            <div className="space-y-1.5">
              <Label className="text-[13px] font-medium text-text-2">
                {t('designer.flow.leaderLevelLabel')}
              </Label>
              <Select
                value={String(node.directorLevel ?? 1)}
                onValueChange={(v) =>
                  onChange(node.nodeId, { directorLevel: Number(v) })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n === 1
                        ? t('designer.flow.directManager')
                        : t('designer.flow.managerLevelN', { n })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {isApprover && (st === 'specific' || st === 'leader') ? (
            <div className="space-y-1.5">
              <Label className="text-[13px] font-medium text-text-2">
                {t('designer.flow.multiApproveMode')}
              </Label>
              <Select
                value={node.approveMode ?? 'or'}
                onValueChange={(v) =>
                  onChange(node.nodeId, { approveMode: v as ApproveMode })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['or', 'cosign', 'sequence'] as const).map((m) => (
                    <SelectItem key={m} value={m}>
                      {approveModeLabel(m, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label className="text-[13px] font-medium text-text-2">
              {t('designer.flow.dueHours')}
            </Label>
            <Input
              type="number"
              value={node.dueHours ?? ''}
              onChange={(e) =>
                onChange(node.nodeId, {
                  dueHours:
                    e.target.value === '' ? undefined : Number(e.target.value),
                })
              }
            />
          </div>
          <p className="text-xs text-text-3">{t('designer.flow.roleHint')}</p>
        </div>
      ) : null}
    </Drawer>
  )
}

function BranchConfigDrawer({
  t,
  root,
  branchId,
  open,
  condFields,
  onOpenChange,
  onChange,
}: {
  t: TFunc
  root: FlowNode
  branchId: string | null
  open: boolean
  condFields: Array<ConditionField>
  onOpenChange: (open: boolean) => void
  onChange: (id: string, patch: Partial<ConditionBranch>) => void
}) {
  const displayId = useFrozenSnapshot(branchId, open)
  const currentBranch = displayId ? findBranch(root, displayId) : null
  const branch = useFrozenSnapshot(currentBranch, open)
  const conds = branch?.conditions ?? []

  const setCond = (i: number, patch: Partial<Condition>) => {
    if (!branch) return
    onChange(branch.nodeId, {
      conditions: conds.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    })
  }
  const addCond = () => {
    if (!branch || condFields.length === 0) return
    onChange(branch.nodeId, {
      conditions: [...conds, makeCondition(condFields[0].field)],
    })
  }
  const delCond = (i: number) => {
    if (!branch) return
    onChange(branch.nodeId, {
      conditions: conds.filter((_, j) => j !== i),
    })
  }

  return (
    <Drawer
      open={open && Boolean(currentBranch)}
      onOpenChange={onOpenChange}
      sizeClassName="md:max-w-[500px]"
      title={t('designer.flow.conditionSettings')}
      footer={
        <Button type="button" onClick={() => onOpenChange(false)}>
          {t('common.confirm')}
        </Button>
      }
    >
      {branch ? (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-[13px] font-medium text-text-2">
              {t('designer.flow.branchName')}
            </Label>
            <Input
              value={branch.name ?? ''}
              onChange={(e) =>
                onChange(branch.nodeId, { name: e.target.value })
              }
            />
          </div>

          {condFields.length === 0 ? (
            <p className="rounded-xl bg-fill px-3.5 py-2.5 text-sm text-text-2">
              {t('designer.flow.noConditionField')}
            </p>
          ) : (
            <div className="space-y-2.5">
              <Label className="text-[13px] font-medium text-text-2">
                {t('designer.flow.conditionsAnd')}
              </Label>
              {conds.length === 0 ? (
                <p className="text-xs text-text-3">
                  {t('designer.flow.noConditionDefault')}
                </p>
              ) : null}
              {conds.map((c, i) => {
                const field = condFields.find((f) => f.field === c.field)
                const opts = field?.options ?? []
                const hasEmptyOpt = opts.some((o) => String(o.value) === '')
                const rawVal =
                  c.value === undefined || c.value === null
                    ? ''
                    : String(c.value)
                const safeVal =
                  rawVal === ''
                    ? hasEmptyOpt
                      ? COND_EMPTY_SENTINEL
                      : ''
                    : rawVal
                return (
                  <div key={i} className="flex items-center gap-1.5">
                    <Select
                      value={c.field}
                      onValueChange={(v) => setCond(i, { field: v })}
                    >
                      <SelectTrigger className="min-w-0 flex-1">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {condFields.map((f) => (
                          <SelectItem key={f.field} value={f.field}>
                            {f.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={c.op}
                      onValueChange={(v) =>
                        setCond(i, { op: v as Condition['op'] })
                      }
                    >
                      <SelectTrigger className="w-24 shrink-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(field?.numeric
                          ? (['gt', 'gte', 'lt', 'lte', 'eq', 'ne'] as const)
                          : (['eq', 'ne'] as const)
                        ).map((op) => (
                          <SelectItem key={op} value={op}>
                            {opLabel(op, t)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {opts.length > 0 ? (
                      <Select
                        value={safeVal}
                        onValueChange={(v) => {
                          if (v === COND_EMPTY_SENTINEL) {
                            setCond(i, { value: '' })
                            return
                          }
                          const opt = opts.find((o) => String(o.value) === v)
                          setCond(i, { value: opt ? opt.value : v })
                        }}
                      >
                        <SelectTrigger className="min-w-0 flex-1">
                          <SelectValue
                            placeholder={t('designer.flow.pleaseSelect')}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {opts.map((o) => {
                            const s = String(o.value)
                            const itemVal =
                              s === '' ? COND_EMPTY_SENTINEL : s
                            return (
                              <SelectItem key={itemVal} value={itemVal}>
                                {o.label}
                              </SelectItem>
                            )
                          })}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        className="min-w-0 flex-1"
                        type={field?.numeric ? 'number' : 'text'}
                        value={rawVal}
                        onChange={(e) =>
                          setCond(i, {
                            value: field?.numeric
                              ? e.target.value === ''
                                ? ''
                                : Number(e.target.value)
                              : e.target.value,
                          })
                        }
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => delCond(i)}
                      className="shrink-0 rounded p-1 text-text-3 hover:bg-danger-soft hover:text-danger-text"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                )
              })}
              <Button variant="outline" size="sm" onClick={addCond}>
                <Plus className="size-3.5" />
                {t('designer.flow.addCondition2')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </Drawer>
  )
}
