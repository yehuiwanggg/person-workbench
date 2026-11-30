// 截图选区与像素换算的纯函数。界面只处理 DIP（CSS 像素），导出时才按
// 每块屏幕的缩放比映射到截图的物理像素；把这些算术独立出来便于测试。

export interface Point {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface ShotWindow {
  title: string
  rect: Rect
}

export interface ShotOverlayPayload {
  frameId: number
  displayId: string
  label: string
  image: string
  cssWidth: number
  cssHeight: number
  scaleFactor: number
  windows: ShotWindow[]
}

export interface ShotActionReply {
  ok: boolean
  error?: string
  canceled?: boolean
  path?: string
}

export interface ScreenshotApi {
  /** 启动画面退出后预热隐藏的截图窗口。 */
  prewarm: () => Promise<void>
  start: () => Promise<ShotActionReply>
  getOverlay: () => Promise<ShotOverlayPayload | null>
  show: (frameId: number) => Promise<void>
  copy: (dataUrl: string) => Promise<ShotActionReply>
  save: (dataUrl: string) => Promise<ShotActionReply>
  close: () => Promise<void>
  /** 双击复制关闭截图后，由主进程在屏幕中间弹独立提示窗。 */
  notifyCopied: () => Promise<void>
  /** 把本次桌面截图交给已预热的覆盖层。 */
  onUpdated: (callback: (payload: ShotOverlayPayload) => void) => () => void
  onWindows: (callback: (frameId: number, windows: ShotWindow[]) => void) => () => void
  /** 每次截图结束清空画面、选区与标注，窗口留给下一次。 */
  onReset: (callback: () => void) => () => void
}

export function rectFromPoints(start: Point, end: Point, bounds: Rect): Rect {
  const left = Math.min(start.x, end.x)
  const top = Math.min(start.y, end.y)
  const right = Math.max(start.x, end.x)
  const bottom = Math.max(start.y, end.y)
  return clampRect(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    },
    bounds,
  )
}

export function clampRect(rect: Rect, bounds: Rect): Rect {
  const left = Math.max(bounds.x, Math.min(rect.x, bounds.x + bounds.width))
  const top = Math.max(bounds.y, Math.min(rect.y, bounds.y + bounds.height))
  const right = Math.max(left, Math.min(rect.x + rect.width, bounds.x + bounds.width))
  const bottom = Math.max(top, Math.min(rect.y + rect.height, bounds.y + bounds.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function moveRect(rect: Rect, dx: number, dy: number, bounds: Rect): Rect {
  const x = Math.max(bounds.x, Math.min(rect.x + dx, bounds.x + bounds.width - rect.width))
  const y = Math.max(bounds.y, Math.min(rect.y + dy, bounds.y + bounds.height - rect.height))
  return { x, y, width: rect.width, height: rect.height }
}

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/** 拖动 8 个手柄之一；最小尺寸按 DIP 计，避免选区缩成一条线。 */
export function resizeRect(
  rect: Rect,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  bounds: Rect,
  minSize = 8,
): Rect {
  let left = rect.x
  let top = rect.y
  let right = rect.x + rect.width
  let bottom = rect.y + rect.height

  if (direction.includes('w')) left = Math.min(right - minSize, Math.max(bounds.x, left + dx))
  if (direction.includes('e')) right = Math.max(left + minSize, Math.min(bounds.x + bounds.width, right + dx))
  if (direction.includes('n')) top = Math.min(bottom - minSize, Math.max(bounds.y, top + dy))
  if (direction.includes('s')) bottom = Math.max(top + minSize, Math.min(bounds.y + bounds.height, bottom + dy))

  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  )
}

export interface PixelCrop {
  sx: number
  sy: number
  sw: number
  sh: number
}

/**
 * DIP 选区 → 截图物理像素。四舍五入后再夹到图片范围内，
 * 保证导出的 canvas 至少 1×1，不会因边缘取整报错。
 */
export function cropPixels(
  selection: Rect,
  imageWidth: number,
  imageHeight: number,
  cssWidth: number,
  cssHeight: number,
): PixelCrop {
  const scaleX = imageWidth / Math.max(1, cssWidth)
  const scaleY = imageHeight / Math.max(1, cssHeight)
  const sx = Math.max(0, Math.min(imageWidth - 1, Math.floor(selection.x * scaleX)))
  const sy = Math.max(0, Math.min(imageHeight - 1, Math.floor(selection.y * scaleY)))
  const ex = Math.max(sx + 1, Math.min(imageWidth, Math.ceil((selection.x + selection.width) * scaleX)))
  const ey = Math.max(sy + 1, Math.min(imageHeight, Math.ceil((selection.y + selection.height) * scaleY)))
  return { sx, sy, sw: ex - sx, sh: ey - sy }
}

/**
 * 工具条跟随选区：优先放在选区下方，下方空间不够时翻到上方；
 * 水平居中于选区，并夹在屏幕内，避免贴边时被裁掉。
 */
export function placeToolbar(
  selection: Rect,
  toolbar: { width: number; height: number },
  bounds: Rect,
  margin = 8,
  gap = 10,
): Point {
  const maxLeft = Math.max(bounds.x + margin, bounds.x + bounds.width - toolbar.width - margin)
  const centered = selection.x + selection.width / 2 - toolbar.width / 2
  const left = Math.min(maxLeft, Math.max(bounds.x + margin, centered))

  const below = selection.y + selection.height + gap
  const above = selection.y - toolbar.height - gap
  const maxTop = Math.max(bounds.y + margin, bounds.y + bounds.height - toolbar.height - margin)
  const preferred = below + toolbar.height <= bounds.y + bounds.height - margin ? below : above
  const top = Math.min(maxTop, Math.max(bounds.y + margin, preferred))
  return { x: left, y: top }
}

export function screenshotFileName(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `截图-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`
}
