import { useState } from 'react'
import type { ComponentType } from 'react'
import {
  ArrowLeftRight,
  Award,
  Banknote,
  Briefcase,
  Building2,
  CalendarDays,
  Car,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  CreditCard,
  FileSignature,
  FileText,
  FolderOpen,
  Gift,
  Heart,
  Laptop,
  LogOut,
  Megaphone,
  Moon,
  Package,
  Plane,
  Receipt,
  Rocket,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Stamp,
  TrendingUp,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react'
import type { LucideProps } from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#/components/ui/popover'
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'
import { useT } from '#/lib/i18n/context'

type IconComp = ComponentType<LucideProps>

interface IconPreset {
  key: string
  icon: IconComp
  bg: string
  emojis?: ReadonlyArray<string>
}

/**
 * 审批模板纯平实色线性图标库（UI_GUIDELINES §1.5，禁 Emoji）：
 * - 兼容后端存量 Emoji 字段，自动映射为同语义纯平色块 + 白色 Lucide 线性图标；
 * - 模板编辑保存 `lucide:<key>`，后端按普通 string 存储，零 API 改动。
 */
export const TEMPLATE_ICONS: ReadonlyArray<IconPreset> = [
  { key: 'calendar', icon: CalendarDays, bg: '#3B82F6', emojis: ['📅', '🌴', '🏖️', '🗓️', '📆', '🌴'] },
  { key: 'plane', icon: Plane, bg: '#0EA5E9', emojis: ['✈️', '✈', '🏨', '🚆', '🚄'] },
  { key: 'logout', icon: LogOut, bg: '#14B8A6', emojis: ['🚪', '🚶'] },
  { key: 'moon', icon: Moon, bg: '#6366F1', emojis: ['🌙', '🕒', '⏰', '⏱️', '⌛', '🌃'] },
  { key: 'package', icon: Package, bg: '#F59E0B', emojis: ['📦', '🎁'] },
  { key: 'wrench', icon: Wrench, bg: '#64748B', emojis: ['🔧', '🛠️', '🛠', '🔨'] },
  { key: 'stamp', icon: Stamp, bg: '#EF4444', emojis: ['🖊️', '🖊', '📌', '🔏', '✍️', '✍'] },
  { key: 'car', icon: Car, bg: '#06B6D4', emojis: ['🚗'] },
  { key: 'scroll', icon: ScrollText, bg: '#8B5CF6', emojis: ['📃', '📝'] },
  { key: 'clipboard', icon: ClipboardList, bg: '#84C56A', emojis: ['📋', '🗂️'] },
  { key: 'wallet', icon: Wallet, bg: '#10B981', emojis: ['💰', '🧮'] },
  { key: 'receipt', icon: Receipt, bg: '#F97316', emojis: ['🧾', '🍽️'] },
  { key: 'banknote', icon: Banknote, bg: '#059669', emojis: ['💴', '💳'] },
  { key: 'contract', icon: FileSignature, bg: '#2563EB', emojis: ['📄', '📎'] },
  { key: 'cart', icon: ShoppingCart, bg: '#EA580C', emojis: ['🛒', '🎫'] },
  { key: 'gift', icon: Gift, bg: '#EC4899', emojis: ['🎉', '❤️'] },
  { key: 'user-plus', icon: UserPlus, bg: '#8B5CF6', emojis: ['🧑‍💼', '👤'] },
  { key: 'trending', icon: TrendingUp, bg: '#10B981', emojis: ['📈', '📊'] },
  { key: 'transfer', icon: ArrowLeftRight, bg: '#0284C7', emojis: ['🔀'] },
  { key: 'user-minus', icon: UserMinus, bg: '#F43F5E', emojis: ['👋'] },
  { key: 'award', icon: Award, bg: '#D97706', emojis: ['⭐', '🎯', '🎓'] },
  { key: 'briefcase', icon: Briefcase, bg: '#4F46E5', emojis: ['💼'] },
  { key: 'check', icon: ClipboardCheck, bg: '#22C55E', emojis: ['✅'] },
  { key: 'clock', icon: Clock, bg: '#0EA5E9' },
  { key: 'card', icon: CreditCard, bg: '#16A34A' },
  { key: 'laptop', icon: Laptop, bg: '#3B82F6', emojis: ['💻', '🖥️', '📱'] },
  { key: 'shield', icon: ShieldCheck, bg: '#0D9488', emojis: ['🔐', '🛡️'] },
  { key: 'users', icon: Users, bg: '#7C3AED', emojis: ['👥'] },
  { key: 'building', icon: Building2, bg: '#475569', emojis: ['🏢', '🏬'] },
  { key: 'folder', icon: FolderOpen, bg: '#EAB308', emojis: ['📁'] },
  { key: 'megaphone', icon: Megaphone, bg: '#F97316', emojis: ['🔔', '📣'] },
  { key: 'rocket', icon: Rocket, bg: '#6366F1', emojis: ['🚀', '🧪', '🔬'] },
  { key: 'settings', icon: Settings, bg: '#64748B', emojis: ['⚙️'] },
  { key: 'user-check', icon: UserCheck, bg: '#14B8A6' },
  { key: 'done', icon: CheckCircle2, bg: '#84C56A' },
  { key: 'heart', icon: Heart, bg: '#EC4899' },
]

const CATEGORY_FALLBACK: Record<string, IconPreset> = {
  attendance: TEMPLATE_ICONS[0], // calendar
  admin: TEMPLATE_ICONS[9], // clipboard
  finance: TEMPLATE_ICONS[10], // wallet
  hr: TEMPLATE_ICONS[16], // user-plus
  other: { key: 'file', icon: FileText, bg: '#64748B' },
}

const BY_KEY = new Map<string, IconPreset>(
  TEMPLATE_ICONS.map((p) => [p.key, p]),
)
const BY_EMOJI = new Map<string, IconPreset>()
for (const p of TEMPLATE_ICONS) {
  for (const e of p.emojis ?? []) {
    BY_EMOJI.set(e, p)
  }
}

const NAME_FALLBACKS: ReadonlyArray<[RegExp, string]> = [
  [/请假|休假|年假|病假|事假|leave/i, 'calendar'],
  [/出差|差旅|trip|travel/i, 'plane'],
  [/加班|overtime/i, 'moon'],
  [/外出|outing/i, 'logout'],
  [/会议室|预定|booking|meeting/i, 'calendar'],
  [/领用|物品|资产|supply|asset/i, 'package'],
  [/维修|报修|repair/i, 'wrench'],
  [/用章|印章|盖章|seal|stamp/i, 'stamp'],
  [/用车|车辆|car|vehicle/i, 'car'],
  [/公文|发文|doc/i, 'scroll'],
  [/报销|expense/i, 'wallet'],
  [/费用|经费|cost|fee/i, 'receipt'],
  [/付款|支付|pay/i, 'banknote'],
  [/合同|contract/i, 'contract'],
  [/采购|purchase/i, 'cart'],
  [/活动|团建|event/i, 'gift'],
  [/入职|onboard/i, 'user-plus'],
  [/转正|晋升|regular/i, 'trending'],
  [/调动|调岗|transfer/i, 'transfer'],
  [/离职|resign/i, 'user-minus'],
  [/绩效|考核|kpi|perf/i, 'award'],
  [/招聘|录用|recruit|offer/i, 'briefcase'],
]

export function resolveTemplateIcon(
  icon?: string | null,
  category?: string,
  name?: string,
): IconPreset {
  const raw = (icon ?? '').trim()
  if (raw) {
    if (raw.startsWith('lucide:')) {
      const hit = BY_KEY.get(raw.slice(7))
      if (hit) return hit
    }
    const directKey = BY_KEY.get(raw)
    if (directKey) return directKey
    const emojiHit = BY_EMOJI.get(raw)
    if (emojiHit) return emojiHit
  }
  if (name) {
    for (const [re, key] of NAME_FALLBACKS) {
      if (re.test(name)) {
        const hit = BY_KEY.get(key)
        if (hit) return hit
      }
    }
  }
  return (
    (category ? CATEGORY_FALLBACK[category] : undefined) ??
    CATEGORY_FALLBACK.other
  )
}

export function TemplateIconBadge({
  icon,
  category,
  name,
  size = 'md',
  className,
}: {
  icon?: string | null
  category?: string
  name?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const preset = resolveTemplateIcon(icon, category, name)
  const Icon = preset.icon
  const boxClass =
    size === 'sm'
      ? 'size-7 rounded-lg [&_svg]:size-3.5'
      : size === 'lg'
        ? 'size-10 rounded-xl [&_svg]:size-5'
        : 'size-9 rounded-xl [&_svg]:size-[18px]'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center text-white select-none',
        boxClass,
        className,
      )}
      style={{ backgroundColor: preset.bg }}
      aria-hidden
    >
      <Icon strokeWidth={2} />
    </span>
  )
}

/** 模板线性图标选择器（替代旧 EmojiPicker，零 Emoji） */
export function TemplateIconPicker({
  value,
  category,
  onChange,
  className,
}: {
  value?: string
  category?: string
  onChange: (v: string) => void
  className?: string
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const activePreset = resolveTemplateIcon(value, category)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={t('ui.emoji.default')}
          className={cn(
            'h-8 w-10 shrink-0 px-0 pointer-coarse:h-10 pointer-coarse:w-12',
            className,
          )}
        >
          <TemplateIconBadge
            icon={value}
            category={category}
            size="sm"
            className="size-6 rounded-md [&_svg]:size-3.5"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[292px] p-2.5">
        <div className="grid grid-cols-6 gap-1.5">
          {TEMPLATE_ICONS.map((preset) => {
            const Icon = preset.icon
            const selected = activePreset.key === preset.key && Boolean(value)
            return (
              <button
                key={preset.key}
                type="button"
                onClick={() => {
                  onChange(`lucide:${preset.key}`)
                  setOpen(false)
                }}
                className={cn(
                  'flex size-10 items-center justify-center rounded-xl transition-colors hover:bg-fill outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  selected &&
                    'bg-primary-soft ring-2 ring-primary ring-offset-1 ring-offset-overlay',
                )}
              >
                <span
                  className="inline-flex size-7 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: preset.bg }}
                >
                  <Icon className="size-3.5" strokeWidth={2} />
                </span>
              </button>
            )
          })}
        </div>
        <button
          type="button"
          onClick={() => {
            onChange('')
            setOpen(false)
          }}
          className="mt-2.5 w-full rounded-lg px-2 py-1.5 text-xs text-text-2 transition-colors hover:bg-fill hover:text-foreground"
        >
          {t('ui.emoji.default')}
        </button>
      </PopoverContent>
    </Popover>
  )
}
