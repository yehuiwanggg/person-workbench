/** 设计工作台与壳层共用的纯类型/纯函数。 */

export type DesignKind = 'web' | 'app' | 'tablet' | 'poster' | 'slides' | 'email'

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
  updatedAt: number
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
  action: 'open' | 'change' | 'offer'
  root: string
  origin?: string
  kind?: string
  reason?: string
  files?: string[]
  at?: number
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
  rel: string
  width: number
  height: number
  bytes: number
}

export interface DesignApi {
  /** 设计信号来自插件 SSE：工具打开、关键词兜底或设计文件变化。 */
  onSignal: (callback: (signal: DesignSignal) => void) => () => void
  /** 把一屏设计稿渲染成 PNG 存进 design/exports/；主进程用隐藏窗口截图。 */
  exportImage: (request: DesignExportRequest) => Promise<DesignExportResult>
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

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}