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

export interface DesignApi {
  /** 设计信号来自插件 SSE：工具打开、关键词兜底或设计文件变化。 */
  onSignal: (callback: (signal: DesignSignal) => void) => () => void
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

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}