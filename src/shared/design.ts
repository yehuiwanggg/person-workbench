/** 设计工作台与壳层共用的纯类型/纯函数。 */

export type DesignKind = 'web' | 'app' | 'tablet' | 'poster' | 'slides' | 'email'

/** 设计基底主题：只影响没写自定义样式的元素，作者 CSS 仍然优先。 */
export type DesignTheme = 'minimal' | 'tech' | 'warm'

export const DESIGN_THEME_LABELS: Record<DesignTheme, string> = {
  minimal: '现代简约',
  tech: '科技',
  warm: '温暖',
}

export const DESIGN_KIND_LABELS: Record<DesignKind, string> = {
  web: '网页',
  app: '手机',
  tablet: '平板',
  poster: '海报',
  slides: '幻灯片',
  email: '邮件',
}

export const DESIGN_KIND_SIZES: Record<DesignKind, { width: number; height: number }> = {
  web: { width: 1280, height: 800 },
  app: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  poster: { width: 1080, height: 1350 },
  slides: { width: 1280, height: 720 },
  email: { width: 600, height: 960 },
}

export interface DesignFile {
  path: string
  rel: string
  name: string
  kind: DesignKind
  width: number
  height: number
  title: string
  mtime: number
  size: number
}

export interface DesignVersion {
  id: string
  at: number
  label: string
  count: number
}

export interface DesignVariable {
  name: string
  value: string
  file: string
}

export type DesignAssetType = 'image' | 'font'

export interface DesignAsset {
  rel: string
  name: string
  ext: string
  type: DesignAssetType
  size: number
  mtime: number
}

export interface DesignState {
  ok: true
  root: string
  origin: string
  port: number
  files: DesignFile[]
  variables: DesignVariable[]
  assets: DesignAsset[]
  versions: DesignVersion[]
  /** 屏与屏之间的跳转（来自 HTML 里的 a[href]/data-href/onclick），画布画连线用。 */
  links: DesignLink[]
  /** 当前设计基底主题；旧响应没有这个字段时按 minimal 处理。 */
  theme?: DesignTheme
  updatedAt: number
}

export interface DesignLink {
  from: string
  to: string
}

export interface DesignSelection {
  selector: string
  tag: string
  classes: string[]
  text: string
  rect: { x: number; y: number; width: number; height: number }
  styles: Record<string, string>
  html: string
  path: string
  title: string
  file?: string
}

export interface DesignSignal {
  type: 'design'
  action: 'open' | 'change' | 'offer' | 'share'
  root: string
  origin?: string
  kind?: string
  reason?: string
  files?: string[]
  at?: number
}

/** 手机预览的局域网入口；qr 是插件算好的 SVG 路径（viewBox 见 size）。 */
export interface DesignShareState {
  on: boolean
  ip: string
  port: number
  file: string
  url: string
  startedAt?: number
  qr?: { size: number; path: string } | null
}

export interface DesignSourceFile {
  ok: boolean
  root: string
  rel: string
  size: number
  text: string
  /** 内容版本；保存时回传，Host 用它拒绝覆盖外部修改。 */
  version: string
}

export interface DesignAssetUploadResult {
  ok: boolean
  root: string
  asset: DesignAsset
}

export interface DesignExportRequest {
  /** 设计服务器上的页面地址；只接受本机回环地址。 */
  url: string
  /** 设计根目录，PNG 写到 <root>/exports/。 */
  root: string
  /** 设计稿相对路径，用来生成导出文件名。 */
  rel: string
  width: number
  height: number
  /** 内容比画布高时导出整页长图；默认 true。 */
  fullPage?: boolean
}

export interface DesignExportResult {
  ok: true
  path: string
  /** 文件名和所在目录分开返回，提示里能直接说清楚导到哪儿了。 */
  name: string
  dir: string
  width: number
  height: number
  bytes: number
}

export interface DesignApi {
  /** 设计信号来自插件 SSE：工具打开、关键词兜底或设计文件变化。 */
  onSignal: (callback: (signal: DesignSignal) => void) => () => void
  /**
   * 把一屏设计稿渲染成 PNG 存进用户选的导出目录；主进程用隐藏窗口截图。
   * 第一次导出会弹出目录选择，取消时返回 null。
   */
  exportImage: (request: DesignExportRequest) => Promise<DesignExportResult | null>
}

function trimRoot(root: string): string {
  return root.trim().replace(/[\\/]+$/, '')
}

/** 设计稿放在项目根的 design/，跟随仓库而不是壳的 userData。 */
export function designDirOf(projectRoot: string): string {
  const base = trimRoot(projectRoot)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base}${separator}design`
}

/** 从 design 目录反推项目根；只去掉最后一段 design。 */
export function projectRootOfDesign(designRoot: string): string {
  const base = trimRoot(designRoot)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  const cut = base.lastIndexOf(separator)
  return cut > 0 ? base.slice(0, cut) : base
}

export function sameDesignRoot(left: string | null, right: string | null): boolean {
  if (!left || !right) return left === right
  return trimRoot(left).replace(/\//g, '\\').toLowerCase() === trimRoot(right).replace(/\//g, '\\').toLowerCase()
}

/**
 * 导出文件名：只保留一段可读的稿名，再拼时间戳。
 * 设计稿名来自磁盘（可能含模型生成的怪字符），这里必须清成单段合法文件名，
 * 否则 join 之后的路径可能跑出 exports/。
 */
export function designExportFileName(rel: string, at: number = Date.now()): string {
  const base = rel.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const stem = base.replace(/\.[^.]+$/, '')
  const cleaned = stem
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.\s]+|[-.\s]+$/g, '')
    .slice(0, 60)
  const date = new Date(Number.isFinite(at) ? at : Date.now())
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `${cleaned || 'design'}-${stamp}.png`
}

/** 导出截图只允许本机设计服务器，避免壳被当成任意网页的截图工具。 */
export function isLoopbackDesignUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:') return false
    const host = url.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * 上传接口只收 base64 文本。这里不依赖 btoa/Buffer：渲染层和 Node 测试共用同一份实现，
 * 也避免大图调用 btoa 时超出参数栈。
 */
export function bytesToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  let out = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0
    out += BASE64_CHARS[first >> 2]
    out += BASE64_CHARS[((first & 3) << 4) | (second >> 4)]
    out += index + 1 < bytes.length ? BASE64_CHARS[((second & 15) << 2) | (third >> 6)] : '='
    out += index + 2 < bytes.length ? BASE64_CHARS[third & 63] : '='
  }
  return out
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export interface DesignRect {
  x: number
  y: number
  width: number
  height: number
}

export interface DesignArrow {
  /** SVG path 的 d，用来画屏与屏之间的三次曲线。 */
  d: string
  start: { x: number; y: number }
  end: { x: number; y: number }
  /** 1 表示顺着坐标轴正向（右/下），-1 表示反向（左/上）。 */
  direction: 1 | -1
}

/**
 * 屏间连线的几何：从源屏朝向目标的一侧出来，落到目标屏朝向源的一侧。
 *
 * 为什么不直接在两张卡片中心之间画直线：屏很高、横排时直线会穿过卡片内容；
 * 水平/垂直进出的三次曲线看起来更像原型工具里的连线，也不需要做避让计算。
 * 出线方向按两屏之间空隙最大的一侧决定：竖排的屏如果还走左右，就会横穿整块画布。
 * offset 用于同一目标有多条入线时错开，避免完全重叠。
 * origin 是页面里真实按钮的位置（屏内坐标转成画布坐标）：有它就从按钮出发，
 * 这样连线指向的是「哪个按钮跳到哪一屏」，而不是笼统的卡片边缘。
 */
export function designArrow(
  from: DesignRect,
  to: DesignRect,
  offset = 0,
  origin?: { x: number; y: number },
): DesignArrow {
  const clamp = (value: number, min: number, max: number): number =>
    Math.round(Math.min(max, Math.max(min, value)) * 10) / 10

  if (origin) {
    // 按钮出发：按按钮到目标四条边里最宽的那条空隙选落点，曲线只在一条轴上拉控制点。
    const gapRight = to.x - origin.x
    const gapLeft = origin.x - (to.x + to.width)
    const gapDown = to.y - origin.y
    const gapUp = origin.y - (to.y + to.height)
    const widest = Math.max(gapRight, gapLeft, gapDown, gapUp)
    if (widest === gapRight || widest === gapLeft) {
      const forward = widest === gapRight
      const ex = forward ? to.x : to.x + to.width
      const ey = clamp(origin.y, to.y + 8, to.y + to.height - 8)
      const dx = Math.max(40, Math.round(Math.abs(ex - origin.x) * 0.45))
      return {
        d: `M${origin.x} ${origin.y}C${origin.x + (forward ? dx : -dx)} ${origin.y} ${ex - (forward ? dx : -dx)} ${ey} ${ex} ${ey}`,
        start: { x: origin.x, y: origin.y },
        end: { x: ex, y: ey },
        direction: forward ? 1 : -1,
      }
    }
    const down = widest === gapDown
    const ex = clamp(origin.x, to.x + 8, to.x + to.width - 8)
    const ey = down ? to.y : to.y + to.height
    const dy = Math.max(40, Math.round(Math.abs(ey - origin.y) * 0.45))
    return {
      d: `M${origin.x} ${origin.y}C${origin.x} ${origin.y + (down ? dy : -dy)} ${ex} ${ey - (down ? dy : -dy)} ${ex} ${ey}`,
      start: { x: origin.x, y: origin.y },
      end: { x: ex, y: ey },
      direction: down ? 1 : -1,
    }
  }

  const gapRight = to.x - (from.x + from.width)
  const gapLeft = from.x - (to.x + to.width)
  const gapDown = to.y - (from.y + from.height)
  const gapUp = from.y - (to.y + to.height)
  const horizontal = Math.max(gapRight, gapLeft)
  const vertical = Math.max(gapDown, gapUp)

  if (vertical > horizontal) {
    const down = gapDown >= gapUp
    // 竖排：从下/上边缘出线，沿 y 轴拉控制点，入线位置用 offset 横向错开。
    const sx = clamp(from.x + from.width / 2 + offset, from.x + 8, from.x + from.width - 8)
    const sy = down ? from.y + from.height : from.y
    const ex = clamp(to.x + to.width / 2 + offset, to.x + 8, to.x + to.width - 8)
    const ey = down ? to.y : to.y + to.height
    const dy = Math.max(48, Math.round(Math.abs(ey - sy) * 0.45))
    const c1 = down ? sy + dy : sy - dy
    const c2 = down ? ey - dy : ey + dy
    return {
      d: `M${sx} ${sy}C${sx} ${c1} ${ex} ${c2} ${ex} ${ey}`,
      start: { x: sx, y: sy },
      end: { x: ex, y: ey },
      direction: down ? 1 : -1,
    }
  }

  const forward = gapRight >= gapLeft
  const sx = forward ? from.x + from.width : from.x
  const sy = clamp(from.y + from.height / 2 + offset, from.y + 8, from.y + from.height - 8)
  const ex = forward ? to.x : to.x + to.width
  const ey = clamp(to.y + to.height / 2 + offset, to.y + 8, to.y + to.height - 8)
  const dx = Math.max(48, Math.round(Math.abs(ex - sx) * 0.45))
  const c1 = forward ? sx + dx : sx - dx
  const c2 = forward ? ex - dx : ex + dx
  return {
    d: `M${sx} ${sy}C${c1} ${sy} ${c2} ${ey} ${ex} ${ey}`,
    start: { x: sx, y: sy },
    end: { x: ex, y: ey },
    direction: forward ? 1 : -1,
  }
}

/**
 * 屏间连线的几何（直线版）：从源屏朝向目标的一侧出去，直着落到目标屏朝向源的一侧。
 *
 * 曲线在大画布上会互相压、看着乱，直线在网格布局里更像接线图：
 * 每条线只走一个方向，横排走左右、竖排走上下，线不会拐到别的屏内容上。
 * offset 用于同一目标多条入线错开，origin 是页面里真实按钮的位置（量到就从按钮出发）。
 */
export function designStraightArrow(
  from: DesignRect,
  to: DesignRect,
  offset = 0,
  origin?: { x: number; y: number },
): DesignArrow {
  const clamp = (value: number, min: number, max: number): number =>
    Math.round(Math.min(max, Math.max(min, value)) * 10) / 10
  const round = (value: number): number => Math.round(value * 10) / 10

  if (origin) {
    // 从按钮出发：按按钮到目标四条边的空隙选一个方向，走一条直线。
    const gapRight = to.x - origin.x
    const gapLeft = origin.x - (to.x + to.width)
    const gapDown = to.y - origin.y
    const gapUp = origin.y - (to.y + to.height)
    const widest = Math.max(gapRight, gapLeft, gapDown, gapUp)
    if (widest === gapRight || widest === gapLeft) {
      const forward = widest === gapRight
      const end = {
        x: round(forward ? to.x : to.x + to.width),
        y: clamp(origin.y + offset, to.y + 10, to.y + to.height - 10),
      }
      return {
        d: `M${round(origin.x)} ${round(origin.y)}L${end.x} ${end.y}`,
        start: { x: round(origin.x), y: round(origin.y) },
        end,
        direction: forward ? 1 : -1,
      }
    }
    const down = widest === gapDown
    const end = {
      x: clamp(origin.x + offset, to.x + 10, to.x + to.width - 10),
      y: round(down ? to.y : to.y + to.height),
    }
    return {
      d: `M${round(origin.x)} ${round(origin.y)}L${end.x} ${end.y}`,
      start: { x: round(origin.x), y: round(origin.y) },
      end,
      direction: down ? 1 : -1,
    }
  }

  const gapRight = to.x - (from.x + from.width)
  const gapLeft = from.x - (to.x + to.width)
  const gapDown = to.y - (from.y + from.height)
  const gapUp = from.y - (to.y + to.height)

  if (Math.max(gapDown, gapUp) > Math.max(gapRight, gapLeft)) {
    const down = gapDown >= gapUp
    const sx = clamp(from.x + from.width / 2 + offset, from.x + 10, from.x + from.width - 10)
    const ex = clamp(to.x + to.width / 2 + offset, to.x + 10, to.x + to.width - 10)
    const start = { x: sx, y: round(down ? from.y + from.height : from.y) }
    const end = { x: ex, y: round(down ? to.y : to.y + to.height) }
    return { d: `M${sx} ${start.y}L${ex} ${end.y}`, start, end, direction: down ? 1 : -1 }
  }

  const forward = gapRight >= gapLeft
  const sy = clamp(from.y + from.height / 2 + offset, from.y + 10, from.y + from.height - 10)
  const ey = clamp(to.y + to.height / 2 + offset, to.y + 10, to.y + to.height - 10)
  const start = { x: round(forward ? from.x + from.width : from.x), y: sy }
  const end = { x: round(forward ? to.x : to.x + to.width), y: ey }
  return { d: `M${start.x} ${sy}L${end.x} ${ey}`, start, end, direction: forward ? 1 : -1 }
}
/** 在一组候选值里找离 target 最近的一个；没有候选返回 null。 */
export function snapToNearest(values: number[], target: number): number | null {
  let best: number | null = null
  for (const value of values) {
    if (best === null || Math.abs(value - target) < Math.abs(best - target)) best = value
  }
  return best
}

/**
 * 走廊走线：从起点先走到 lane（列/行间隙的中心），沿走廊竖向或横向走一段，
 * 再拐到终点。连线只在页面之间的空隙里走，不横穿页面内容，看着像接线图。
 * axis = 'x' 表示先横着走到 lane 这条竖走廊，再竖着走到目标高度；'y' 相反。
 */
export function designElbowPath(
  start: { x: number; y: number },
  end: { x: number; y: number },
  axis: 'x' | 'y',
  lane: number,
): string {
  const r = (value: number): number => Math.round(value * 10) / 10
  if (axis === 'x') {
    // 起点已经在走廊上就省掉第一段，避免出现零长度线段。
    if (Math.abs(start.x - lane) < 0.5) return `M${r(start.x)} ${r(start.y)}V${r(end.y)}H${r(end.x)}`
    if (Math.abs(start.y - end.y) < 0.5) return `M${r(start.x)} ${r(start.y)}H${r(end.x)}`
    return `M${r(start.x)} ${r(start.y)}H${r(lane)}V${r(end.y)}H${r(end.x)}`
  }
  if (Math.abs(start.y - lane) < 0.5) return `M${r(start.x)} ${r(start.y)}H${r(end.x)}V${r(end.y)}`
  if (Math.abs(start.x - end.x) < 0.5) return `M${r(start.x)} ${r(start.y)}V${r(end.y)}`
  return `M${r(start.x)} ${r(start.y)}V${r(lane)}H${r(end.x)}V${r(end.y)}`
}
/**
 * 把一串折点画成带圆角的折线（拐角用二次贝塞尔过渡）。比直角折线柔和，也不会像
 * 纯贝塞尔那样两屏一远就甩出卡片以外。圆角半径按相邻两段长度各自截断，短段不会被吃穿。
 */
/**
 * 相邻两屏之间没有走廊可绕，直接用直线会像拿尺子画的；给一条轻微外鼓的三次贝塞尔。
 * bow 为正负时分别向两侧鼓，互链的两条线因此不会完全重叠。垂直方向的连线则改在 x 上偏移。
 */
export function designBowPath(start: [number, number], end: [number, number], bow: number): string {
  const r = (value: number): number => Math.round(value * 10) / 10
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return `M${r(start[0])} ${r(start[1])}`
  // 鼓的方向垂直于连线：横向连线上下偏移，纵向连线左右偏移。
  const axisY = Math.abs(dx) >= Math.abs(dy)
  const offX = axisY ? 0 : bow
  const offY = axisY ? bow : 0
  const c1x = start[0] + dx / 3 + offX
  const c1y = start[1] + dy / 3 + offY
  const c2x = start[0] + (dx * 2) / 3 + offX
  const c2y = start[1] + (dy * 2) / 3 + offY
  return `M${r(start[0])} ${r(start[1])}C${r(c1x)} ${r(c1y)} ${r(c2x)} ${r(c2y)} ${r(end[0])} ${r(end[1])}`
}

export function designRoundedPath(points: Array<[number, number]>, radius: number): string {
  const r = (value: number): number => Math.round(value * 10) / 10
  // 相邻重复点会算出零向量、圆角方向变成 NaN，先去重。
  const pts: Array<[number, number]> = []
  for (const point of points) {
    const last = pts[pts.length - 1]
    if (last && Math.abs(last[0] - point[0]) < 0.5 && Math.abs(last[1] - point[1]) < 0.5) continue
    pts.push(point)
  }
  if (!pts.length) return ''
  if (pts.length === 1) return `M${r(pts[0][0])} ${r(pts[0][1])}`
  let d = `M${r(pts[0][0])} ${r(pts[0][1])}`
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1]
    const cur = pts[i]
    const next = pts[i + 1]
    const inLen = Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
    const outLen = Math.hypot(next[0] - cur[0], next[1] - cur[1])
    if (inLen < 1 || outLen < 1) {
      d += `L${r(cur[0])} ${r(cur[1])}`
      continue
    }
    const cut = Math.min(radius, inLen / 2, outLen / 2)
    const inX = cur[0] + ((prev[0] - cur[0]) / inLen) * cut
    const inY = cur[1] + ((prev[1] - cur[1]) / inLen) * cut
    const outX = cur[0] + ((next[0] - cur[0]) / outLen) * cut
    const outY = cur[1] + ((next[1] - cur[1]) / outLen) * cut
    d += `L${r(inX)} ${r(inY)}Q${r(cur[0])} ${r(cur[1])} ${r(outX)} ${r(outY)}`
  }
  const last = pts[pts.length - 1]
  d += `L${r(last[0])} ${r(last[1])}`
  return d
}

/** 演示时点按钮跳转的路径 → 设计目录里的相对路径；不在设计目录内返回空。 */
export function resolveDesignNav(pathname: string, files: DesignFile[]): string {
  let rel = String(pathname || '').trim()
  if (!rel || rel.startsWith('//')) return ''
  rel = rel.split('#')[0].split('?')[0]
  rel = rel.replace(/^\/+/, '')
  try {
    rel = decodeURIComponent(rel)
  } catch {
    // 非法编码就按原样比较。
  }
  if (!rel) return ''
  return files.some(file => file.rel === rel) ? rel : ''
}

/**
 * 画布摄像机：x/y 是画布内容相对视口的平移量（px），z 是缩放倍数。
 * 用 translate + scale 实现，而不是改每张卡的尺寸：缩放时卡片内部 iframe 的排版不变，
 * 连线坐标只要除以 z 就还是同一套世界坐标，不必为每种比例重排。
 */
export interface DesignCamera {
  x: number
  y: number
  z: number
}

export const DESIGN_ZOOM_MIN = 0.2
export const DESIGN_ZOOM_MAX = 3

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(DESIGN_ZOOM_MAX, Math.max(DESIGN_ZOOM_MIN, Math.round(value * 100) / 100))
}

/** 以视口内 (px, py) 为锚点缩放：锚点下的内容在缩放前后保持不动，符合滚轮缩放的手感。 */
export function zoomCamera(cam: DesignCamera, factor: number, px: number, py: number): DesignCamera {
  const z = clampZoom(cam.z * factor)
  if (z === cam.z) return cam
  const k = z / cam.z
  return {
    z,
    x: Math.round((px - (px - cam.x) * k) * 10) / 10,
    y: Math.round((py - (py - cam.y) * k) * 10) / 10,
  }
}

/** 把一块内容（世界坐标）居中放进视口；gap 是四周留白，正好铺满时也不会贴边。 */
export function fitCamera(
  box: DesignRect,
  view: { width: number; height: number },
  gap = 24,
): DesignCamera {
  const width = Math.max(1, box.width)
  const height = Math.max(1, box.height)
  const availW = Math.max(40, view.width - gap * 2)
  const availH = Math.max(40, view.height - gap * 2)
  const z = clampZoom(Math.min(availW / width, availH / height))
  return {
    z,
    x: Math.round((view.width - width * z) / 2 - box.x * z),
    y: Math.round((view.height - height * z) / 2 - box.y * z),
  }
}