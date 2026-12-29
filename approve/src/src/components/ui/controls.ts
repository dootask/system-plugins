/**
 * 控件外观基准（严格对齐 UI_GUIDELINES §1.4 / §5.1 / 主程序 tokens.css）：
 * - 输入框/选择框使用 1.5px 透明预留边框，Focus 切品牌绿不引发尺寸抖动；
 * - 分段切换使用显式同心圆角 rounded-[12px] p-0.5 + rounded-[10px] h-[28px]；
 * - 触屏按 pointer-coarse 切 40px 高度与 16px 字号防 iOS 放大。
 */

export const fieldBaseClass = [
  'rounded-lg border-[1.5px] border-transparent bg-fill text-sm text-foreground shadow-none outline-none',
  'transition-[border-color,background-color] duration-200 placeholder:text-text-4',
  'hover:border-input-border-hover focus-visible:border-input-border-focus focus-visible:bg-block',
  'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-fill-hover disabled:text-text-3',
  'aria-invalid:border-destructive',
  'pointer-coarse:rounded-[10px] pointer-coarse:text-base',
].join(' ')

/** 单行控件高度：桌面 32px，触屏 40px */
export const fieldHeightClass = 'h-8 pointer-coarse:h-10'

/** 单行控件高度 + 水平内边距 */
export const fieldSizeClass = `${fieldHeightClass} px-2.5 pointer-coarse:px-3`

/** 分段切换外轨：严格同心圆角 rounded-[12px] p-0.5，无占位外边框 */
export const segmentListClass =
  'inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[12px] bg-fill p-0.5'

/** 分段切换子项：rounded-[10px] h-[28px]，总高 32px 与桌面按钮/输入框等高 */
export function segmentClass(active: boolean): string {
  return [
    'inline-flex h-[28px] shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-3 text-[13px] whitespace-nowrap transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
    active
      ? 'bg-segment font-semibold text-foreground shadow-segment'
      : 'font-medium text-text-2 hover:text-foreground',
  ].join(' ')
}

/** 胶囊筛选按钮：桌面 32px（与工具栏搜索框等高），触屏 36px */
export function pillClass(active: boolean): string {
  return [
    'inline-flex h-8 shrink-0 items-center justify-center rounded-full px-3 text-[13px] whitespace-nowrap transition-colors disabled:opacity-60 pointer-coarse:h-9 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
    active
      ? 'bg-primary-soft font-medium text-primary-text'
      : 'bg-fill text-text-2 hover:bg-fill-hover hover:text-foreground',
  ].join(' ')
}
