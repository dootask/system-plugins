/**
 * 胶囊与安全区对齐（沉浸式必备）：
 * 握手后监听 DooTask 的 getCapsuleRect/onCapsuleChange 与 getSafeArea/onSafeAreaChange，
 * 写入根元素 CSS 变量，严禁使用 CSS env(safe-area-inset-*)：
 * - --capsule-top / --capsule-right / --capsule-width / --capsule-height / --capsule-inset
 * - --safe-top / --safe-bottom（同步写入 --safe-area-top / --safe-area-bottom）
 * - --overlay-top（弹层避让刘海与胶囊）
 * - 宽屏打开侧边抽屉时可将胶囊移至抽屉标题行（--drawer-capsule-top / --drawer-capsule-inset）
 */
import type * as DooTools from '@dootask/tools'

type Tools = typeof DooTools
type Rect = Awaited<ReturnType<Tools['getCapsuleRect']>>
type SafeArea = Awaited<ReturnType<Tools['getSafeArea']>>

const CAPSULE_GAP = 12
const DRAWER_TOP = 16
const DRAWER_RIGHT = 20

const CAPSULE_VARS = [
  '--capsule-top',
  '--capsule-right',
  '--capsule-width',
  '--capsule-height',
  '--capsule-inset',
  '--drawer-capsule-top',
  '--drawer-capsule-inset',
] as const

let tools: Tools | null = null
let wideQuery: MediaQueryList | null = null
let canMoveCapsule = false
let safeTop = 0
let safeBottom = 0
let capsuleBottom = 0
let capsuleWidth = 0
let openDrawers = 0
let movedPosition: { top: number; right: number } | null = null

function rootStyle(): CSSStyleDeclaration {
  return document.documentElement.style
}

function overlayTop(): number {
  return Math.max(safeTop, capsuleBottom)
}

function syncOverlayTop(): void {
  rootStyle().setProperty('--overlay-top', `${overlayTop()}px`)
}

/** 传给 Radix / Floating UI 弹出层的 collisionPadding */
export function overlayCollisionPadding(): {
  top: number
  bottom: number
  left: number
  right: number
} {
  return {
    top: overlayTop() + 8,
    bottom: safeBottom + 8,
    left: 8,
    right: 8,
  }
}

function syncDrawerCapsule(): void {
  if (!tools || !canMoveCapsule || !capsuleWidth) return
  const style = rootStyle()
  const drawerTop = safeTop + DRAWER_TOP
  style.setProperty('--drawer-capsule-top', `${drawerTop}px`)
  style.setProperty(
    '--drawer-capsule-inset',
    `${DRAWER_RIGHT + capsuleWidth + CAPSULE_GAP}px`,
  )
  const want =
    openDrawers > 0 && wideQuery?.matches
      ? { top: drawerTop, right: DRAWER_RIGHT }
      : null
  if (
    want?.top === movedPosition?.top &&
    want?.right === movedPosition?.right
  ) {
    return
  }
  movedPosition = want
  tools.setCapsulePosition(want).catch(() => {})
}

function applyCapsule(rect: Rect): void {
  if (
    movedPosition &&
    rect.top === movedPosition.top &&
    rect.right === movedPosition.right
  ) {
    return
  }
  movedPosition = null
  const width = Math.max(0, Number(rect.width) || 0)
  const height = Math.max(0, Number(rect.height) || 0)
  const top = Math.max(0, Number(rect.top) || 0)
  const right = Math.max(0, Number(rect.right) || 0)

  capsuleWidth = width
  capsuleBottom = width > 0 ? top + height : 0
  const style = rootStyle()

  if (width > 0) {
    style.setProperty('--capsule-top', `${top}px`)
    style.setProperty('--capsule-right', `${right}px`)
    style.setProperty('--capsule-width', `${width}px`)
    style.setProperty('--capsule-height', `${height}px`)
    style.setProperty('--capsule-inset', `${right + width + CAPSULE_GAP}px`)
    syncDrawerCapsule()
  } else {
    for (const key of CAPSULE_VARS) {
      style.removeProperty(key)
    }
  }
  syncOverlayTop()
}

function applySafeArea(area: SafeArea): void {
  safeTop = Math.max(0, Number(area.top) || 0)
  safeBottom = Math.max(0, Number(area.bottom) || 0)
  const style = rootStyle()
  style.setProperty('--safe-top', `${safeTop}px`)
  style.setProperty('--safe-bottom', `${safeBottom}px`)
  style.setProperty('--safe-area-top', `${safeTop}px`)
  style.setProperty('--safe-area-bottom', `${safeBottom}px`)
  syncOverlayTop()
  syncDrawerCapsule()
}

/** 握手完成后调用：订阅胶囊与安全区变化，返回取消函数 */
export async function connectHostLayout(sdk: Tools): Promise<() => void> {
  tools = sdk
  wideQuery = window.matchMedia('(min-width: 768px)')
  const offs = [
    sdk.onSafeAreaChange(applySafeArea),
    sdk.onCapsuleChange(applyCapsule),
  ]
  wideQuery.addEventListener('change', syncDrawerCapsule)

  const [area, rect, moveSupported] = await Promise.all([
    sdk.getSafeArea().catch(() => ({ top: 0, bottom: 0 })),
    sdk.getCapsuleRect().catch(() => ({ top: 0, right: 0, width: 0, height: 0 })),
    sdk.isSupported('setCapsulePosition').catch(() => false),
  ])
  canMoveCapsule = moveSupported
  applySafeArea(area)
  applyCapsule(rect)

  return () => {
    for (const off of offs) off()
    wideQuery?.removeEventListener('change', syncDrawerCapsule)
    if (movedPosition) {
      movedPosition = null
      sdk.setCapsulePosition(null).catch(() => {})
    }
    tools = null
  }
}

/** 宽屏抽屉打开时调用，关闭时执行返回的释放函数 */
export function holdDrawerCapsule(): () => void {
  openDrawers += 1
  syncDrawerCapsule()
  let released = false
  return () => {
    if (released) return
    released = true
    openDrawers = Math.max(0, openDrawers - 1)
    syncDrawerCapsule()
  }
}
