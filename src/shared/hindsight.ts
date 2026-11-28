/**
 * Hindsight 接入的纯类型与解析函数。
 *
 * 应用只做两件事：读 Hindsight 的页面给记忆工作台看，以及把连接配置写进
 * Hindsight 自己的配置文件。真正的会话记忆读写由 DSH 里的
 * @vectorize-io/hindsight-coding-agents 插件负责，应用不复制它的抽取逻辑。
 */

export type HindsightStatus = 'ready' | 'unconfigured' | 'error'
export type HindsightServerMode = 'cloud' | 'self-hosted' | 'daemon'

export const DEFAULT_HINDSIGHT_API_URL = 'https://api.hindsight.vectorize.io'
/** 本机 daemon 的默认地址；Hindsight 插件配置里的 apiPort 会覆盖它。 */
export const DEFAULT_HINDSIGHT_DAEMON_API_URL = 'http://127.0.0.1:9077'
export const DEFAULT_HINDSIGHT_DAEMON_PORT = 9077
/** 开发、设计、记忆三个工作台共用同一个记忆库，避免按目录碎成三个 bank。 */
export const DEFAULT_HINDSIGHT_BANK = 'coding-agent::person-workbench'

export interface HindsightPageSummary {
  id: string
  name: string
  description?: string
  folder?: string
  sourceQuery?: string
}

export interface HindsightOverview {
  status: HindsightStatus
  apiUrl: string
  bankId: string
  serverMode: HindsightServerMode
  tokenPresent: boolean
  pages: HindsightPageSummary[]
  checkedAt: string
  error?: string
}

export interface HindsightPageContent {
  id: string
  name: string
  body: string
  description?: string
  lastUpdatedAt?: string
  tags?: string[]
}

export interface HindsightSettingsView {
  apiUrl: string
  bankId: string
  serverMode: HindsightServerMode
  tokenPresent: boolean
}

export interface HindsightSettingsInput {
  apiUrl: string
  bankId: string
  serverMode: HindsightServerMode
  /** 省略表示保持原 token；空字符串同样保持，避免用户误保存把凭据清掉。 */
  token?: string
}

export interface ParsedHindsightConfig {
  apiUrl: string
  bankId: string
  serverMode: HindsightServerMode
  apiToken: string | null
}

export interface HindsightApi {
  overview: (force?: boolean) => Promise<HindsightOverview>
  readPage: (id: string) => Promise<HindsightPageContent>
  search: (query: string) => Promise<HindsightPageSummary[]>
  getSettings: () => Promise<HindsightSettingsView>
  saveSettings: (input: HindsightSettingsInput) => Promise<HindsightSettingsView>
  onChanged: (callback: (overview: HindsightOverview) => void) => () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeHindsightApiUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed.length > 500) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return trimmed
  } catch {
    return null
  }
}

export function normalizeHindsightBankId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 200) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

export function normalizeHindsightServerMode(value: unknown): HindsightServerMode | null {
  return value === 'cloud' || value === 'self-hosted' || value === 'daemon' ? value : null
}

export function normalizeHindsightToken(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 4000) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

/**
 * 配置来自 ~/.hindsight/coding-agent.json，与桌面端 Hindsight 插件共用。
 * 解析失败不抛错：坏配置退回默认值，让记忆页显示“未配置”而不是整个页面崩掉。
 */
export function parseHindsightConfig(raw: unknown): ParsedHindsightConfig {
  const source = isRecord(raw) ? raw : {}
  const serverMode = normalizeHindsightServerMode(source.serverMode) ?? 'cloud'
  // daemon 模式和官方插件一致：地址由 apiPort 决定，不读 apiUrl，
  // 否则把 Cloud 地址留在配置里会让 daemon 模式误连远端。
  const portCandidate =
    typeof source.apiPort === 'number' ? source.apiPort : Number(source.apiPort)
  const apiPort =
    Number.isInteger(portCandidate) && portCandidate >= 1 && portCandidate <= 65535
      ? portCandidate
      : DEFAULT_HINDSIGHT_DAEMON_PORT
  return {
    apiUrl:
      serverMode === 'daemon'
        ? `http://127.0.0.1:${apiPort}`
        : (normalizeHindsightApiUrl(source.apiUrl) ?? DEFAULT_HINDSIGHT_API_URL),
    bankId: normalizeHindsightBankId(source.bankId) ?? DEFAULT_HINDSIGHT_BANK,
    serverMode,
    apiToken: normalizeHindsightToken(source.apiToken),
  }
}

export function flattenHindsightPages(value: unknown): HindsightPageSummary[] {
  const pages: HindsightPageSummary[] = []
  const walk = (nodes: unknown, folder: string | undefined): void => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!isRecord(node)) continue
      const name = typeof node.name === 'string' ? node.name.trim() : ''
      const id = typeof node.id === 'string' ? node.id : ''
      const kind = typeof node.kind === 'string' ? node.kind : ''
      const nextFolder = kind === 'folder' && name ? name : folder
      if (kind !== 'folder' && id && name) {
        pages.push({
          id,
          name,
          ...(typeof node.description === 'string' && node.description.trim()
            ? { description: node.description.trim() }
            : {}),
          ...(nextFolder ? { folder: nextFolder } : {}),
          ...(typeof node.source_query === 'string' && node.source_query.trim()
            ? { sourceQuery: node.source_query.trim() }
            : {}),
        })
      }
      if (Array.isArray(node.children)) walk(node.children, nextFolder)
    }
  }
  walk(value, undefined)
  return pages
}

export function hindsightStatusLabel(status: HindsightStatus): string {
  if (status === 'ready') return '已连接'
  if (status === 'unconfigured') return '未配置'
  return '连接失败'
}