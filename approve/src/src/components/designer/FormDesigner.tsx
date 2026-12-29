import * as React from 'react'
import { ChevronDown, ChevronRight, ChevronUp, Plus, Trash2 } from 'lucide-react'
import { cn } from '#/lib/utils'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { FormRenderer } from '#/components/form/FormRenderer'
import { initialFormValue } from '#/lib/form'
import {
  FIELD_TYPES,
  TABLE_COLUMN_TYPES,
  collectFieldKeys,
  makeField,
} from '#/lib/designer/utils'
import { useT } from '#/lib/i18n/context'
import type { TFunc } from '#/lib/i18n/translate'
import type {
  FieldDef,
  FieldOption,
  FieldType,
  FormSchema,
} from '#/lib/form/types'

export function FormDesigner({
  value,
  onChange,
}: {
  value: FormSchema
  onChange: (next: FormSchema) => void
}) {
  const t = useT()
  const [previewValue, setPreviewValue] = React.useState<
    Record<string, unknown>
  >({})
  const [previewOpen, setPreviewOpen] = React.useState(false)

  React.useEffect(() => {
    setPreviewValue(initialFormValue(value))
  }, [value])

  const addField = (type: FieldType) => {
    onChange([...value, makeField(type, collectFieldKeys(value), t)])
  }
  const patchField = (i: number, patch: Partial<FieldDef>) => {
    onChange(value.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  }
  const delField = (i: number) => onChange(value.filter((_, j) => j !== i))
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= value.length) return
    const next = [...value]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-block p-3.5">
          <span className="mr-1 text-xs font-medium text-text-3">
            {t('designer.form.addField')}
          </span>
          {FIELD_TYPES.map((m) => (
            <button
              key={m.type}
              type="button"
              onClick={() => addField(m.type)}
              className="h-7 rounded-lg bg-fill-button px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-fill-button-hover pointer-coarse:h-8"
            >
              {t(m.labelKey)}
            </button>
          ))}
        </div>

        {value.length === 0 ? (
          <p className="rounded-2xl bg-block py-10 text-center text-sm text-text-3">
            {t('designer.form.clickToAdd')}
          </p>
        ) : (
          <div className="space-y-2">
            {value.map((field, i) => (
              <FieldEditor
                key={field.key}
                t={t}
                field={field}
                isFirst={i === 0}
                isLast={i === value.length - 1}
                onChange={(p) => patchField(i, p)}
                onDelete={() => delField(i)}
                onMoveUp={() => move(i, -1)}
                onMoveDown={() => move(i, 1)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <button
          type="button"
          aria-expanded={previewOpen}
          onClick={() => setPreviewOpen((v) => !v)}
          className="flex items-center gap-1 rounded-md text-xs font-semibold tracking-wide text-text-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-lg:h-8 lg:pointer-events-none"
        >
          {t('designer.form.livePreview')}
          <ChevronDown
            className={cn(
              'size-4 transition-transform lg:hidden',
              previewOpen && 'rotate-180',
            )}
          />
        </button>
        <div
          className={cn(
            'rounded-2xl bg-block p-5',
            !previewOpen && 'max-lg:hidden',
          )}
        >
          {value.length === 0 ? (
            <p className="text-sm text-text-3">{t('designer.form.noFields')}</p>
          ) : (
            <FormRenderer
              schema={value}
              value={previewValue}
              onChange={setPreviewValue}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function FieldEditor({
  t,
  field,
  isFirst,
  isLast,
  onChange,
  onDelete,
  onMoveUp,
  onMoveDown,
}: {
  t: TFunc
  field: FieldDef
  isFirst: boolean
  isLast: boolean
  onChange: (patch: Partial<FieldDef>) => void
  onDelete: () => void
  onMoveUp: () => void
  onMoveDown: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const typeMeta = FIELD_TYPES.find((m) => m.type === field.type)

  return (
    <div className="overflow-hidden rounded-xl bg-block">
      <div
        className={cn(
          'flex h-11 items-center gap-2 px-3.5 transition-colors',
          open
            ? 'bg-black/[0.025] dark:bg-white/[0.03] hover:bg-block-hover'
            : 'hover:bg-block-hover',
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
        >
          <ChevronRight
            className={cn(
              'size-4 shrink-0 text-text-3 transition-transform duration-200',
              open && 'rotate-90',
            )}
          />
          <span className="shrink-0 rounded-md bg-fill px-1.5 py-0.5 text-xs text-text-2">
            {typeMeta ? t(typeMeta.labelKey) : null}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {field.label || field.key}
            {field.required ? (
              <span className="ml-0.5 text-danger-text">*</span>
            ) : null}
          </span>
        </button>
        <button
          type="button"
          disabled={isFirst}
          onClick={onMoveUp}
          className="rounded p-1 text-text-3 transition-colors hover:bg-fill hover:text-foreground disabled:opacity-30"
        >
          <ChevronUp className="size-4" />
        </button>
        <button
          type="button"
          disabled={isLast}
          onClick={onMoveDown}
          className="rounded p-1 text-text-3 transition-colors hover:bg-fill hover:text-foreground disabled:opacity-30"
        >
          <ChevronDown className="size-4" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="rounded p-1 text-text-3 transition-colors hover:bg-danger-soft hover:text-danger-text"
        >
          <Trash2 className="size-4" />
        </button>
      </div>

      <div
        className="grid transition-[grid-template-rows] duration-200"
        style={{ gridTemplateRows: open ? '1fr' : '0fr' }}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3 px-4 py-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs text-text-2">
                  {t('designer.form.label')}
                </Label>
                <Input
                  value={field.label}
                  onChange={(e) => onChange({ label: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-text-2">
                  {t('designer.form.fieldKey')}
                </Label>
                <Input
                  value={field.key}
                  onChange={(e) => onChange({ key: e.target.value })}
                />
              </div>
            </div>

            {field.type !== 'desc' ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={!!field.required}
                  onChange={(e) => onChange({ required: e.target.checked })}
                  className="size-4 rounded accent-[var(--brand)]"
                />
                {t('designer.form.required')}
              </label>
            ) : null}

            {field.type === 'desc' ? (
              <div className="space-y-1">
                <Label className="text-xs text-text-2">
                  {t('designer.form.descText')}
                </Label>
                <Input
                  value={field.props?.text ?? ''}
                  onChange={(e) =>
                    onChange({
                      props: { ...field.props, text: e.target.value },
                    })
                  }
                />
              </div>
            ) : null}

            {typeMeta?.hasOptions ? (
              <OptionsEditor
                t={t}
                options={field.options ?? []}
                onChange={(options) => onChange({ options })}
              />
            ) : null}

            {field.type === 'table' ? (
              <ColumnsEditor
                t={t}
                columns={field.columns ?? []}
                onChange={(columns) => onChange({ columns })}
              />
            ) : null}

            <RulesEditor t={t} field={field} onChange={onChange} />

            <div className="space-y-1">
              <Label className="text-xs text-text-2">
                {t('designer.form.helpText')}
              </Label>
              <Input
                value={field.hint ?? ''}
                onChange={(e) =>
                  onChange({ hint: e.target.value || undefined })
                }
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function OptionsEditor({
  t,
  options,
  onChange,
}: {
  t: TFunc
  options: Array<FieldOption>
  onChange: (opts: Array<FieldOption>) => void
}) {
  const patch = (i: number, p: Partial<FieldOption>) =>
    onChange(options.map((o, j) => (j === i ? { ...o, ...p } : o)))
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-text-2">{t('designer.form.options')}</Label>
      {options.map((o, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            placeholder={t('designer.form.optionLabelPlaceholder')}
            value={o.label}
            onChange={(e) => patch(i, { label: e.target.value })}
          />
          <Input
            placeholder={t('designer.form.optionValuePlaceholder')}
            value={String(o.value)}
            onChange={(e) => patch(i, { value: e.target.value })}
          />
          <button
            type="button"
            onClick={() => onChange(options.filter((_, j) => j !== i))}
            className="shrink-0 rounded p-1 text-text-3 hover:bg-danger-soft hover:text-danger-text"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          onChange([
            ...options,
            {
              label: t('designer.default.option', { n: options.length + 1 }),
              value: `opt${options.length + 1}`,
            },
          ])
        }
      >
        <Plus className="size-3.5" /> {t('designer.form.addOption')}
      </Button>
    </div>
  )
}

function ColumnsEditor({
  t,
  columns,
  onChange,
}: {
  t: TFunc
  columns: Array<FieldDef>
  onChange: (cols: Array<FieldDef>) => void
}) {
  const patch = (i: number, p: Partial<FieldDef>) =>
    onChange(columns.map((c, j) => (j === i ? { ...c, ...p } : c)))
  const addCol = () => {
    const keys = new Set(columns.map((c) => c.key))
    let n = columns.length + 1
    let key = `col_${n}`
    while (keys.has(key)) key = `col_${++n}`
    onChange([
      ...columns,
      {
        key,
        type: 'text',
        label: t('designer.default.column', { n: columns.length + 1 }),
      },
    ])
  }
  return (
    <div className="space-y-2 rounded-xl bg-block-2 p-3">
      <Label className="text-xs text-text-2">
        {t('designer.form.subtableColumns')}
      </Label>
      {columns.map((c, i) => (
        <div
          key={i}
          className="space-y-2 border-b border-separator pb-2.5 last:border-b-0 last:pb-0"
        >
          <div className="flex items-center gap-2">
            <Input
              className="min-w-0 flex-1"
              placeholder={t('designer.form.columnNamePlaceholder')}
              value={c.label}
              onChange={(e) => patch(i, { label: e.target.value })}
            />
            <button
              type="button"
              onClick={() => onChange(columns.filter((_, j) => j !== i))}
              className="shrink-0 rounded p-1 text-text-3 hover:bg-danger-soft hover:text-danger-text"
            >
              <Trash2 className="size-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="w-28"
              placeholder="key"
              value={c.key}
              onChange={(e) => patch(i, { key: e.target.value })}
            />
            <Select
              value={c.type}
              onValueChange={(v) => patch(i, { type: v as FieldType })}
            >
              <SelectTrigger className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TABLE_COLUMN_TYPES.map((m) => (
                  <SelectItem key={m.type} value={m.type}>
                    {t(m.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground">
              <input
                type="checkbox"
                checked={!!c.required}
                onChange={(e) => patch(i, { required: e.target.checked })}
                className="size-3.5 rounded accent-[var(--brand)]"
              />
              {t('designer.form.required')}
            </label>
          </div>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={addCol}>
        <Plus className="size-3.5" /> {t('designer.form.addColumn')}
      </Button>
    </div>
  )
}

function RulesEditor({
  t,
  field,
  onChange,
}: {
  t: TFunc
  field: FieldDef
  onChange: (patch: Partial<FieldDef>) => void
}) {
  const r = field.rules ?? {}
  const setRule = (key: string, v: number | undefined) =>
    onChange({ rules: { ...r, [key]: v } })
  const numInput = (
    key: 'min' | 'max' | 'minLength' | 'maxLength' | 'minItems' | 'maxItems',
    label: string,
  ) => (
    <div className="space-y-1">
      <Label className="text-xs text-text-2">{label}</Label>
      <Input
        type="number"
        value={r[key] ?? ''}
        onChange={(e) =>
          setRule(
            key,
            e.target.value === '' ? undefined : Number(e.target.value),
          )
        }
      />
    </div>
  )
  const isNum = field.type === 'number' || field.type === 'money'
  const isText = field.type === 'text' || field.type === 'textarea'
  const isMulti =
    field.type === 'multiselect' ||
    field.type === 'user' ||
    field.type === 'dept' ||
    field.type === 'file'
  if (!isNum && !isText && !isMulti) return null
  return (
    <div className="grid grid-cols-2 gap-3">
      {isNum ? (
        <>
          {numInput('min', t('designer.form.ruleMin'))}
          {numInput('max', t('designer.form.ruleMax'))}
        </>
      ) : null}
      {isText ? (
        <>
          {numInput('minLength', t('designer.form.ruleMinLength'))}
          {numInput('maxLength', t('designer.form.ruleMaxLength'))}
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-text-2">
              {t('designer.form.rulePattern')}
            </Label>
            <Input
              value={r.pattern ?? ''}
              onChange={(e) =>
                onChange({
                  rules: { ...r, pattern: e.target.value || undefined },
                })
              }
            />
          </div>
        </>
      ) : null}
      {isMulti ? (
        <>
          {numInput('minItems', t('designer.form.ruleMinItems'))}
          {numInput('maxItems', t('designer.form.ruleMaxItems'))}
        </>
      ) : null}
    </div>
  )
}
