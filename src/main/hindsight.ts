import { BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  DEFAULT_HINDSIGHT_API_URL,
  DEFAULT_HINDSIGHT_BANK,
  flattenHindsightPages,
  normalizeHindsightApiUrl,
  normalizeHindsightBankId,
  normalizeHindsightServerMode,
  normalizeHindsightToken,
  parseHindsightConfig,
  type HindsightOverview,
  type HindsightPageContent,
  type HindsightPageSummary,
  type HindsightServerMode,
  type HindsightSettingsInput,
  type HindsightSettingsView,
} from '../shared/hindsight'

const REQUEST_TIMEOUT_MS = 8000
const CACHE_TTL_MS = 5000
const MAX_ERROR_BODY = 200

interface ResolvedHindsightConfig {
  apiUrl: string
  bankId: string
  serverMode: HindsightServerMode
  apiToken: string | null
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeSearchQuery(value: string): string {
  return value.trim().slice(0, 200)
}

function resolveConfigPath(): string {
  return process.env.HINDSIGHT_CONFIG?.trim() || join(homedir(), '.hindsight', 'coding-agent.json')
}

export class HindsightService {
  readonly configPath: string
  private cached: { at: number; value: HindsightOverview } | null = null

  constructor(configPath = resolveConfigPath()) {
    this.configPath = configPath
  }

  getSettings(): HindsightSettingsView {
    try {
      const config = this.resolveConfig()
      return {
        apiUrl: config.apiUrl,
        bankId: config.bankId,
        serverMode: config.serverMode,
        tokenPresent: Boolean(config.apiToken),
      }
    } catch {
      return {
        apiUrl: DEFAULT_HINDSIGHT_API_URL,
        bankId: DEFAULT_HINDSIGHT_BANK,
        serverMode: 'cloud',
        tokenPresent: false,
      }
    }
  }

  async saveSettings(input: HindsightSettingsInput): Promise<HindsightSettingsView> {
    const apiUrl = normalizeHindsightApiUrl(input?.apiUrl)
    if (!apiUrl) throw new Error('Hindsight API 地址无效，只支持 http/https 地址')
    const bankId = normalizeHindsightBankId(input?.bankId)
    if (!bankId) throw new Error('Hindsight 记忆库名称无效')
    const serverMode = normalizeHindsightServerMode(input?.serverMode)
    if (!serverMode) throw new Error('Hindsight 服务模式无效')

    // 留空的 token 表示“保持原值”，避免用户只改地址就把凭据清空。
    const tokenInput = input?.token
    let token: string | null = null
    if (typeof tokenInput === 'string' && tokenInput.trim()) {
      token = normalizeHindsightToken(tokenInput)
      if (!token) throw new Error('Hindsight API Token 包含无效字符')
    }

    const existing = this.readConfigFile()
    if (existing !== null && !isRecord(existing)) {
      throw new Error('Hindsight 配置文件格式不正确，未覆盖')
    }
    const next: Record<string, unknown> = { ...(existing ?? {}), apiUrl, bankId, serverMode }
    if (token) next.apiToken = token

    mkdirSync(dirname(this.configPath), { recursive: true })
    writeFileSync(this.configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    this.cached = null
    const settings = this.getSettings()
    // 保存后异步刷新页面列表；不让设置弹窗等网络超时。
    void this.overview(true).then((overview) => this.broadcast(overview))
    return settings
  }

  async overview(force = false): Promise<HindsightOverview> {
    if (!force && this.cached && Date.now() - this.cached.at < CACHE_TTL_MS) {
      return this.cached.value
    }

    const checkedAt = new Date().toISOString()
    let config: ResolvedHindsightConfig
    try {
      config = this.resolveConfig()
    } catch (error) {
      return this.store({
        status: 'error',
        apiUrl: DEFAULT_HINDSIGHT_API_URL,
        bankId: DEFAULT_HINDSIGHT_BANK,
        serverMode: 'cloud',
        tokenPresent: false,
        pages: [],
        checkedAt,
        error: errorMessage(error),
      })
    }

    const base = {
      apiUrl: config.apiUrl,
      bankId: config.bankId,
      serverMode: config.serverMode,
      tokenPresent: Boolean(config.apiToken),
      checkedAt,
    }

    // Cloud 没 token 时不必打网络请求，直接给出可操作的未配置状态。
    if (!config.apiToken && config.serverMode === 'cloud') {
      return this.store({
        ...base,
        status: 'unconfigured',
        pages: [],
        error: '未配置 Hindsight API Token，可在设置中填写，或改用本机 daemon。',
      })
    }

    try {
      const tree = await this.request(config, '/pages/tree', true)
      const roots = tree === null ? null : isRecord(tree) ? tree.roots : null
      const pages = flattenHindsightPages(roots)
      return this.store({ ...base, status: 'ready', pages })
    } catch (error) {
      return this.store({ ...base, status: 'error', pages: [], error: errorMessage(error) })
    }
  }

  async readPage(id: string): Promise<HindsightPageContent> {
    const pageId = typeof id === 'string' ? id.trim().slice(0, 500) : ''
    if (!pageId) throw new Error('缺少 Hindsight 页面 id')
    const config = this.resolveConfig()
    const raw = await this.request(config, `/pages/${encodeURIComponent(pageId)}`, false)
    const page = isRecord(raw) && isRecord(raw.page) ? raw.page : raw
    if (!isRecord(page)) throw new Error('Hindsight 页面格式不正确')
    const body =
      typeof page.body === 'string'
        ? page.body
        : typeof page.markdown === 'string'
          ? page.markdown
          : ''
    return {
      id: typeof page.id === 'string' && page.id ? page.id : pageId,
      name: typeof page.name === 'string' && page.name ? page.name : pageId,
      body,
      ...(typeof page.description === 'string' && page.description.trim()
        ? { description: page.description.trim() }
        : {}),
      ...(typeof page.timestamp === 'string' && page.timestamp
        ? { lastUpdatedAt: page.timestamp }
        : {}),
      ...(Array.isArray(page.tags)
        ? { tags: page.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 30) }
        : {}),
    }
  }

  async search(query: string): Promise<HindsightPageSummary[]> {
    const q = normalizeSearchQuery(query)
    if (!q) return []
    const config = this.resolveConfig()
    const raw = await this.request(
      config,
      `/pages/search?q=${encodeURIComponent(q)}&limit=20`,
      false,
    )
    const results = isRecord(raw) && Array.isArray(raw.results) ? raw.results : []
    const pages: HindsightPageSummary[] = []
    for (const result of results) {
      if (!isRecord(result)) continue
      const id = typeof result.id === 'string' ? result.id : ''
      const name = typeof result.name === 'string' ? result.name.trim() : ''
      if (!id || !name) continue
      pages.push({
        id,
        name,
        ...(typeof result.snippet === 'string' && result.snippet.trim()
          ? { description: result.snippet.trim() }
          : {}),
      })
    }
    return pages
  }

  private resolveConfig(): ResolvedHindsightConfig {
    const parsed = parseHindsightConfig(this.readConfigFile())
    return {
      apiUrl: normalizeHindsightApiUrl(process.env.HINDSIGHT_API_URL) ?? parsed.apiUrl,
      bankId: normalizeHindsightBankId(process.env.HINDSIGHT_BANK_ID) ?? parsed.bankId,
      serverMode: normalizeHindsightServerMode(process.env.HINDSIGHT_SERVER_MODE) ?? parsed.serverMode,
      apiToken: normalizeHindsightToken(process.env.HINDSIGHT_API_TOKEN) ?? parsed.apiToken,
    }
  }

  private readConfigFile(): unknown {
    try {
      return JSON.parse(readFileSync(this.configPath, 'utf8'))
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return null
      throw new Error(`Hindsight 配置文件读取失败：${errorMessage(error)}`)
    }
  }

  private async request(
    config: ResolvedHindsightConfig,
    path: string,
    allowNotFound: boolean,
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (config.apiToken) headers.authorization = `Bearer ${config.apiToken}`
    const url = `${config.apiUrl}/v1/default/banks/${encodeURIComponent(config.bankId)}${path}`

    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(`Hindsight 无法连接：${errorMessage(error)}`)
    }

    if (allowNotFound && response.status === 404) return null
    if (response.status === 401) throw new Error('Hindsight 认证失败：请检查 API Token')
    if (!response.ok) {
      let detail = ''
      try {
        detail = (await response.text()).slice(0, MAX_ERROR_BODY).trim()
      } catch {
        // 读取错误正文失败不影响主错误信息。
      }
      throw new Error(`Hindsight 请求失败（${response.status}）${detail ? `：${detail}` : ''}`)
    }

    try {
      return await response.json()
    } catch {
      throw new Error('Hindsight 返回的不是有效 JSON')
    }
  }

  private store(value: HindsightOverview): HindsightOverview {
    this.cached = { at: Date.now(), value }
    return value
  }

  private broadcast(overview: HindsightOverview): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('hindsight:changed', overview)
    }
  }
}

export function registerHindsightIpc(service: HindsightService): void {
  ipcMain.handle('hindsight:overview', (_event, force: unknown) => service.overview(Boolean(force)))
  ipcMain.handle('hindsight:read-page', (_event, id: unknown) =>
    service.readPage(typeof id === 'string' ? id : ''),
  )
  ipcMain.handle('hindsight:search', (_event, query: unknown) =>
    service.search(typeof query === 'string' ? query : ''),
  )
  ipcMain.handle('hindsight:get-settings', () => service.getSettings())
  ipcMain.handle('hindsight:save-settings', (_event, input: unknown) => {
    if (!isRecord(input)) throw new Error('Hindsight 设置格式不正确')
    return service.saveSettings(input as unknown as HindsightSettingsInput)
  })
}