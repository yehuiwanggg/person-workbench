import { H5_DEVICES } from '../../../shared/h5-devices'
import type { FilePreviewResult } from '../../../shared/file-preview'
import type { DevProject, DevRunnable, DevScanResponse } from '../../../shared/dev-workbench'

export const ROOT_KEY = 'person-workbench.dev-root'
export const ACTIVE_KEY = 'person-workbench.dev-active'
export const HISTORY_KEY = 'person-workbench.dev-history'
export const TABS_KEY = 'person-workbench.dev-tabs'
export const PREVIEW_MODE_KEY = 'person-workbench.dev-preview-modes'
export const DEVICE_KEY = 'person-workbench.dev-h5-devices'
export const HOT_KEY = 'person-workbench.dev-hot-reload'
export const MAX_OPEN_TABS = 8
// v2 起映射对应“workspace 会话”；旧版 cwd-only 会话打不开，直接忽略旧键。
export const SESSION_KEY = 'person-workbench.dev-sessions.v2'

export type PreviewMode = 'web' | 'h5'

export function api() {
  return window.personWorkbench.devWorkbench
}

export function escapeCodeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  )
}

export function pathKey(value: string): string {
  // 统一分隔符再比较：localStorage / 复制粘贴可能带双反斜杠或正斜杠，
  // 直接按字符串比会生成两个同名 tab。
  return value
    .trim()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()
}

export function samePath(left?: string | null, right?: string | null): boolean {
  if (!left || !right) return false
  return pathKey(left) === pathKey(right)
}

export function sessionKey(path: string): string {
  return pathKey(path)
}

export function readSessionMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const map: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value) map[key] = value
    }
    return map
  } catch {
    return {}
  }
}

export function readOpenTabs(): string[] {
  try {
    const raw = localStorage.getItem(TABS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    const list: string[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && item && !list.some((path) => samePath(path, item))) {
        list.push(item)
      }
    }
    return list.slice(-MAX_OPEN_TABS)
  } catch {
    return []
  }
}

export function readPreviewModes(): Record<string, PreviewMode> {
  try {
    const raw = localStorage.getItem(PREVIEW_MODE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const modes: Record<string, PreviewMode> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (value === 'h5' || value === 'web') modes[key] = value
    }
    return modes
  } catch {
    return {}
  }
}

export function readDeviceModes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DEVICE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const devices: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && H5_DEVICES.some((device) => device.id === value)) {
        devices[key] = value
      }
    }
    return devices
  } catch {
    return {}
  }
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

export function fileSizeLabel(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function parentPath(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index > 0 ? path.slice(0, index) : path
}

export function isPathUnder(path: string, base: string): boolean {
  const child = pathKey(path)
  const parent = pathKey(base)
  return child === parent || child.startsWith(`${parent}\\`)
}

export interface FileTarget {
  path: string
  name: string
  dir: boolean
}

export interface FileMenuState {
  x: number
  y: number
  target: FileTarget | null
}

export type FilePromptMode = 'file' | 'folder' | 'rename'

export interface FilePromptState {
  mode: FilePromptMode
  parent: string
  path?: string
  value: string
}

// 每个打开的文件一份独立状态：切 tab 不丢草稿，关闭前只确认脏的那一份。
export type FileView = 'text' | 'hex' | 'image'

export interface FileTab {
  path: string
  preview: FilePreviewResult | null
  loading: boolean
  error: string | null
  editing: boolean
  draft: string
  saving: boolean
  saveError: string | null
  seq: number
  view: FileView
}

export interface TabMenuState {
  x: number
  y: number
  path: string
}

export interface ProjectConfigState {
  path: string
  name: string
  devCommand: string
  buildCommand: string
  port: string
  miniprogram: boolean
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function relativeLabel(path: string, root: string | null): string {
  if (!root || samePath(path, root)) return baseName(path)
  const normalized = root.replace(/[\\/]+$/, '')
  if (path.toLowerCase().startsWith(`${normalized.toLowerCase()}\\`)) {
    return path.slice(normalized.length + 1)
  }
  return baseName(path)
}

export function collectRunnable(
  root: string,
  project: DevProject | undefined,
  scan: DevScanResponse | null,
): DevRunnable[] {
  const list: DevRunnable[] = []
  const add = (item: DevRunnable): void => {
    if (item.path && !list.some((entry) => samePath(entry.path, item.path))) list.push(item)
  }
  if (project?.detected?.devCommand) {
    add({
      path: project.path,
      name: project.name,
      kind: project.detected.kind ?? undefined,
      devCommand: project.detected.devCommand,
      buildCommand: project.detected.buildCommand,
      testCommand: project.detected.testCommand,
      port: project.detected.port,
      framework: project.detected.framework,
    })
  }
  for (const item of scan?.runnable ?? []) {
    if (item.devCommand) add(item)
  }
  // 有些目录探测不到根命令，但子目录可运行；此时保留根作为兜底，让按钮给出明确错误。
  if (!list.length) add({ path: root, name: baseName(root) })
  return list
}

export { isMavenTarget } from '../../../shared/dev-workbench'

export function serverLabel(status?: string): string {
  switch (status) {
    case 'starting':
      return '启动中'
    case 'installing':
      return '安装依赖'
    case 'running':
      return '运行中'
    case 'exited':
      return '已退出'
    case 'error':
      return '失败'
    default:
      return '未运行'
  }
}

export function tabClosable(status?: string): boolean {
  return status !== 'running' && status !== 'starting' && status !== 'installing'
}

export function elapsed(ms?: number): string {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${Math.round(ms / 1000)}s`
}
