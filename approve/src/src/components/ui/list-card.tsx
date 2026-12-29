import { Ellipsis } from 'lucide-react'
import type { KeyboardEvent, ReactNode, SyntheticEvent } from 'react'
import { cn } from '#/lib/utils'
import { useT } from '#/lib/i18n/context'
import { Button } from '#/components/ui/button'
import { Bone, Loading } from '#/components/ui/misc'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'

/** 窄屏卡片列表容器（<768px） */
export function CardList({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-2.5 md:hidden">{children}</div>
}

/** 独立纯白卡片：点击型使用 approve-card-hover（悬停保白底 + 柔和浮影 + 品牌绿细环，禁变灰融进画布） */
export function ListCard({
  onOpen,
  className,
  children,
}: {
  onOpen?: () => void
  className?: string
  children: ReactNode
}) {
  if (!onOpen)
    return (
      <div className={cn('rounded-2xl bg-block px-4 py-3.5', className)}>
        {children}
      </div>
    )
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      className={cn(
        'approve-card-hover cursor-pointer rounded-2xl bg-block px-4 py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** 卡片第一行：主标题 + 右侧状态 / 菜单 */
export function CardTitleRow({ children }: { children: ReactNode }) {
  return <div className="flex min-h-6 items-center gap-2">{children}</div>
}

/** 卡片第二行：次要元信息（使用 gap-x-3 间距，禁写裸 · 分隔防折行孤点） */
export function CardMetaRow({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3',
        className,
      )}
    >
      {children}
    </div>
  )
}

const stop = (e: SyntheticEvent) => e.stopPropagation()

/** 卡片右侧「⋯」操作菜单 */
export function CardMenu({ children }: { children: ReactNode }) {
  const t = useT()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('ui.moreActions')}
          className="-my-1 -mr-1.5 shrink-0 text-text-2"
          onClick={stop}
          onKeyDown={stop}
        >
          <Ellipsis className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={stop} onKeyDown={stop}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 卡片列表骨架 */
export function CardListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <Loading className="flex flex-col gap-2.5 md:hidden">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="rounded-2xl bg-block px-4 py-3.5">
          <CardTitleRow>
            <Bone className="h-4 w-40" />
            <Bone className="ml-auto h-[22px] w-12 rounded-full" />
          </CardTitleRow>
          <CardMetaRow>
            <Bone className="h-3.5 w-48" />
          </CardMetaRow>
        </div>
      ))}
    </Loading>
  )
}
