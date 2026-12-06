import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import {
  APP_CAPABILITIES,
  isWorkbenchArea,
  type ActivityEntry,
  type ActivityInput,
  type MemoryOverview,
  type ProjectMemoryAcceptOptions,
  type ProjectMemoryCandidateUpdateInput,
  type ProjectMemoryInput,
  type ProjectMemoryItem,
  type ProjectMemoryUpdateInput,
} from '../../shared/workbench'
import { logMainError } from '../log'
import { normalizeProjectRoot, ProjectMemoryStore } from './project-memory'

const ACTIVITY_VERSION = 1
const MAX_ACTIVITY = 200
const ACTIVITY_TTL_MS = 45 * 24 * 60 * 60 * 1000
const MAX_TITLE = 80
const MAX_DETAIL = 300
const MAX_CAPABILITY_ID = 80

interface RawActivityFile {
  version?: unknown
  entries?: unknown
}

function textOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 活动日志只保存最近 45 天、最多 200 条。
 * 记忆页解决的是“最近在做什么”，不是审计流水；无上限会让文件无限增长，
 * 也会让每轮读完的上下文变重。
 */
export class WorkbenchMemoryService {
  private readonly userData: string
  private readonly activityFile: string
  private readonly projectMemory: ProjectMemoryStore
  private readonly enginePort: () => number | null
  private activities: ActivityEntry[]
  /**
   * 记忆快照同步到 DSH 插件的防抖计时器。
   * agent/pre-step 运行在宿主进程，拿不到这里的 store；每次记忆变更或页面读
   * overview 时推一份只读快照，插件按会话 cwd 匹配项目后再注入。
   */
  private readonly contextSyncTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 当前开发工作台的项目根；自动提炼只在这个项目内触发，防止串项目。 */
  private activeProjectRoot: string | null = null
  /**
   * 自动提炼冷却与并发闸门：同一项目 2 分钟内最多一次；上一轮还在模型调用时
   * 直接跳过，避免连续 turn end 叠出多个提炼请求。
   */
  private readonly autoExtractLastAt = new Map<string, number>()
  private readonly autoExtractInFlight = new Set<string>()

  constructor(
    userData: string,
    options: { projectMemoryDir?: string; enginePort?: () => number | null } = {},
  ) {
    this.userData = userData
    this.activityFile = join(userData, 'activity.json')
    this.projectMemory = new ProjectMemoryStore(
      options.projectMemoryDir ?? join(userData, 'memory', 'projects'),
    )
    this.enginePort = options.enginePort ?? (() => null)
    this.activities = this.prune(this.readActivities())
  }

  getOverview(projectRoot: unknown = null): MemoryOverview {
    // 每次读取都重新看活动文件，避免别的进程/测试写入后界面一直是旧数据。
    this.activities = this.prune(this.readActivities())
    const project = this.projectMemory.read(projectRoot)
    // 当前项目根用于 turn end 自动提炼；没有项目时清空，避免拿上一个项目触发。
    this.activeProjectRoot = project.root
    // 页面打开或记忆变化后同步一份快照；没有项目根时不推，避免空项目污染别的会话。
    if (project.root) this.queueContextSync(project.root)
    return {
      generatedAt: new Date().toISOString(),
      capabilities: APP_CAPABILITIES.map(capability => ({ ...capability })),
      activity: this.activities.map(entry => ({ ...entry })),
      project,
    }
  }

  /** 渲染层切换项目时主动调用；不依赖用户打开记忆页。 */
  syncProjectContext(projectRoot: unknown): void {
    const root = normalizeProjectRoot(projectRoot)
    this.activeProjectRoot = root
    if (root) this.queueContextSync(root)
  }

  /** 记忆页的项目级开关；只影响自动候选，不改变已有记忆。 */
  setAutoExtract(projectRoot: unknown, enabled: unknown): MemoryOverview {
    const project = this.projectMemory.setAutoExtract(projectRoot, enabled === true)
    this.activeProjectRoot = project.root
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  /** 自动写入开关；只在项目已开启自动提炼时可打开。 */
  setAutoWrite(projectRoot: unknown, enabled: unknown): MemoryOverview {
    const project = this.projectMemory.setAutoWrite(projectRoot, enabled === true)
    this.activeProjectRoot = project.root
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  /**
   * 一轮对话结束后由主进程调用。自动提炼是尽力而为：没开开关、没有活动项目、
   * 冷却中或已有请求在跑都直接返回；失败只记日志，不能影响用户正常对话。
   */
  async maybeAutoExtract(sessionId: unknown): Promise<void> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    const root = this.activeProjectRoot
    if (!id || !root || this.autoExtractInFlight.has(root)) return
    const project = this.projectMemory.read(root)
    if (!project.available || !project.autoExtract) return
    const now = Date.now()
    const last = this.autoExtractLastAt.get(root) ?? 0
    if (now - last < 120_000) return
    this.autoExtractInFlight.add(root)
    this.autoExtractLastAt.set(root, now)
    try {
      await this.extractProjectItems(root, id, { autoWrite: project.autoWrite })
    } catch (error) {
      // 自动提炼失败不弹错：下一轮 turn end 冷却后会再试。
      if (process.env.PERSON_WORKBENCH_DEBUG) {
        console.log(`[memory-auto] failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      this.autoExtractInFlight.delete(root)
    }
  }

  record(input: ActivityInput): ActivityEntry | null {
    if (!isWorkbenchArea(input?.workbenchId)) throw new Error('未知工作台')
    const title = textOrEmpty(input.title).trim().slice(0, MAX_TITLE)
    if (!title) return null
    const detail = textOrEmpty(input.detail).trim().slice(0, MAX_DETAIL) || undefined
    const capabilityId = this.normalizeCapabilityId(input.capabilityId)

    // 切换 tab 时 React 可能因 StrictMode/重复事件再记一次；同一条内容
    // 10 秒内只保留第一次，避免“最近活动”被同一次点击刷屏。
    const previous = this.activities[0]
    if (
      previous
      && previous.workbenchId === input.workbenchId
      && previous.title === title
      && previous.detail === detail
      && previous.capabilityId === capabilityId
      && Date.now() - Date.parse(previous.at) < 10_000
    ) {
      return previous
    }

    const entry: ActivityEntry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      workbenchId: input.workbenchId,
      title,
      ...(detail ? { detail } : {}),
      ...(capabilityId ? { capabilityId } : {}),
    }
    this.activities = [entry, ...this.activities].slice(0, MAX_ACTIVITY)
    this.writeActivities()
    this.broadcast()
    return entry
  }

  addProjectItem(input: ProjectMemoryInput): MemoryOverview {
    const project = this.projectMemory.add(input)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  updateProjectItem(input: ProjectMemoryUpdateInput): MemoryOverview {
    const project = this.projectMemory.update(input)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  deleteProjectItem(projectRoot: unknown, id: unknown): MemoryOverview {
    const project = this.projectMemory.delete(projectRoot, id)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  async extractProjectItems(
    projectRoot: unknown,
    sessionId: unknown = null,
    options: { autoWrite?: boolean } = {},
  ): Promise<MemoryOverview> {
    const root = normalizeProjectRoot(projectRoot)
    if (!root) throw new Error('项目路径无效')
    const project = this.projectMemory.read(root)
    if (project.error) throw new Error(project.error)
    const port = this.enginePort()
    if (!port) throw new Error('DSH 还没有启动，暂时无法提炼记忆')

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 95_000)
    let payload: unknown
    try {
      const response = await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/extract`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          root,
          sessionId: typeof sessionId === 'string' ? sessionId : undefined,
          // 只给模型看摘要级别的已有记忆，避免 30 条 * 8k 字把请求撑到几十万 token；
          // 带上 kind/topic 让模型知道哪些主题已有结论，减少重复和同主题冲突。
          existing: project.items
            .filter(item => item.status !== 'deleted')
            .slice(0, 30)
            .map(item => ({
              kind: item.kind,
              topic: item.topic,
              text: item.text.slice(0, 500),
            })),
        }),
        signal: controller.signal,
      })
      const text = await response.text()
      try {
        payload = JSON.parse(text)
      } catch {
        throw new Error('提炼接口返回了无法解析的内容')
      }
      if (!response.ok) {
        const message = isRecord(payload) ? textOrEmpty(payload.error) : ''
        throw new Error(message || `提炼失败（HTTP ${response.status}）`)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('提炼超时，请稍后重试')
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
    const candidates = isRecord(payload) && Array.isArray(payload.candidates)
      ? payload.candidates
      : []
    const sourceSessionId = isRecord(payload) ? payload.sessionId : null
    // 自动提炼返回时用户可能已经关了开关；以落盘状态为准，不能因为请求发起时
    // 是开启状态就绕过审核。
    const current = this.projectMemory.read(root)
    const autoWrite = options.autoWrite === true && current.autoExtract && current.autoWrite
    const next = autoWrite
      ? this.projectMemory.addAutoItems(root, candidates, sourceSessionId)
      : this.projectMemory.addCandidates(root, candidates, sourceSessionId)
    this.broadcast(next.root)
    return this.getOverview(next.root)
  }

  /** 记忆页的语义搜索：插件按查询扩展后返回 id，主进程再补全完整条目/证据。 */
  async searchProject(projectRoot: unknown, query: unknown): Promise<ProjectMemoryItem[]> {
    const root = normalizeProjectRoot(projectRoot)
    const text = typeof query === 'string' ? query.trim() : ''
    if (!root) throw new Error('项目路径无效')
    if (!text) return []
    const project = this.projectMemory.read(root)
    if (project.error) throw new Error(project.error)
    const port = this.enginePort()
    if (!port) throw new Error('DSH 还没有启动，暂时无法语义检索')

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    let payload: unknown
    try {
      const response = await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root, query: text }),
        signal: controller.signal,
      })
      const body = await response.text()
      try {
        payload = JSON.parse(body)
      } catch {
        throw new Error('搜索接口返回了无法解析的内容')
      }
      if (!response.ok) {
        const message = isRecord(payload) ? textOrEmpty(payload.error) : ''
        throw new Error(message || `语义搜索失败（HTTP ${response.status}）`)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('语义搜索超时，请稍后重试')
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
    const ids = isRecord(payload) && Array.isArray(payload.ids)
      ? payload.ids.filter((id): id is string => typeof id === 'string')
      : []
    const byId = new Map(project.items.map(item => [item.id, item]))
    return ids.map(id => byId.get(id)).filter((item): item is ProjectMemoryItem => Boolean(item))
  }

  updateProjectCandidate(input: ProjectMemoryCandidateUpdateInput): MemoryOverview {
    const project = this.projectMemory.updateCandidate(input)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  acceptProjectCandidate(
    projectRoot: unknown,
    id: unknown,
    options: ProjectMemoryAcceptOptions = {},
  ): MemoryOverview {
    const project = this.projectMemory.acceptCandidate(projectRoot, id, options)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  dismissProjectCandidate(projectRoot: unknown, id: unknown): MemoryOverview {
    const project = this.projectMemory.dismissCandidate(projectRoot, id)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  /** 设计/记忆工作台没有用户目录，给它们一个壳内固定目录，DSH 会话才有 workspace。 */
  ensureWorkspace(id: 'design' | 'memory'): string {
    if (id !== 'design' && id !== 'memory') throw new Error('该工作台不需要壳内目录')
    const path = join(this.userData, 'workbenches', id)
    mkdirSync(path, { recursive: true })
    return path
  }

  /**
   * 防抖同步：一次“添加 + 接受候选”可能连续触发多次 overview，
   * 每个 root 只保留最后一次快照，避免把插件 HTTP 接口打满。
   */
  private queueContextSync(root: string): void {
    const existing = this.contextSyncTimers.get(root)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.contextSyncTimers.delete(root)
      void this.pushContext(root).catch(() => undefined)
    }, 80)
    timer.unref?.()
    this.contextSyncTimers.set(root, timer)
  }

  private async pushContext(root: string): Promise<void> {
    const port = this.enginePort()
    if (!port) return
    const project = this.projectMemory.read(root)
    if (!project.available) return

    // 快照只给注入用：最多 30 条、每条截 2000 字，控制在插件的 256 KB
    // 请求体上限内；插件最终只会选 5 条，长度不影响召回质量。
    const now = Date.now()
    const items = project.items
      .filter(item => item.status === 'active')
      .filter(item => !item.validUntil || Date.parse(item.validUntil) > now)
      .slice(0, 30)
      .map(item => ({
        id: item.id,
        kind: item.kind,
        text: item.text.slice(0, 2000),
        topic: item.topic,
        updatedAt: item.updatedAt,
        validUntil: item.validUntil,
      }))

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    try {
      await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/context`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root, items }),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeout)
    }
  }

  private normalizeCapabilityId(value: string | undefined): string | undefined {
    if (!value) return undefined
    const trimmed = value.trim().slice(0, MAX_CAPABILITY_ID)
    return APP_CAPABILITIES.some(capability => capability.id === trimmed) ? trimmed : undefined
  }

  private readActivities(): ActivityEntry[] {
    try {
      if (!existsSync(this.activityFile)) return []
      const parsed: unknown = JSON.parse(readFileSync(this.activityFile, 'utf8'))
      if (!isRecord(parsed)) return []
      const raw = parsed as RawActivityFile
      if (!Array.isArray(raw.entries)) return []
      return raw.entries.filter((entry): entry is ActivityEntry => {
        if (!isRecord(entry)) return false
        if (typeof entry.id !== 'string' || typeof entry.at !== 'string') return false
        if (!isWorkbenchArea(entry.workbenchId)) return false
        if (typeof entry.title !== 'string' || !entry.title.trim()) return false
        return !Number.isNaN(Date.parse(entry.at))
      })
    } catch (error) {
      // 活动文件损坏时从空列表开始；不能因为记忆页读不到就影响工作台启动。
      logMainError('workbench.activity.read', error)
      return []
    }
  }

  private prune(entries: ActivityEntry[]): ActivityEntry[] {
    const now = Date.now()
    return entries
      .filter(entry => now - Date.parse(entry.at) <= ACTIVITY_TTL_MS)
      .slice(0, MAX_ACTIVITY)
  }

  private writeActivities(): void {
    try {
      mkdirSync(this.userData, { recursive: true })
      writeFileSync(
        this.activityFile,
        JSON.stringify({ version: ACTIVITY_VERSION, updatedAt: new Date().toISOString(), entries: this.activities }, null, 2),
        'utf8',
      )
    } catch (error) {
      // 活动是辅助信息，落盘失败只影响下次启动的历史，不回滚本次操作。
      logMainError('workbench.activity.write', error)
    }
  }

  private broadcast(projectRoot: string | null = null): void {
    const overview = this.getOverview(projectRoot)
    try {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('memory:changed', overview)
      }
    } catch {
      // 纯 Node 单测没有 Electron 窗口；广播失败不能影响记忆写入本身。
    }
  }
}

export function registerWorkbenchIpc(service: WorkbenchMemoryService): void {
  ipcMain.handle('memory:overview', (_event, root: unknown) => service.getOverview(root))
  ipcMain.handle('memory:project:sync', (_event, root: unknown) => service.syncProjectContext(root))
  ipcMain.handle('memory:project:auto', (_event, root: unknown, enabled: unknown) => (
    service.setAutoExtract(root, enabled)
  ))
  ipcMain.handle('memory:project:auto-write', (_event, root: unknown, enabled: unknown) => (
    service.setAutoWrite(root, enabled)
  ))
  ipcMain.handle('memory:project:add', (_event, input: ProjectMemoryInput) => service.addProjectItem(input))
  ipcMain.handle('memory:project:update', (_event, input: ProjectMemoryUpdateInput) => service.updateProjectItem(input))
  ipcMain.handle('memory:project:delete', (_event, root: unknown, id: unknown) => service.deleteProjectItem(root, id))
  ipcMain.handle('memory:project:extract', (_event, root: unknown, sessionId: unknown) => service.extractProjectItems(root, sessionId))
  ipcMain.handle('memory:project:search', (_event, root: unknown, query: unknown) => service.searchProject(root, query))
  ipcMain.handle(
    'memory:project:candidate:update',
    (_event, input: ProjectMemoryCandidateUpdateInput) => service.updateProjectCandidate(input),
  )
  ipcMain.handle(
    'memory:project:accept',
    (_event, root: unknown, id: unknown, options: ProjectMemoryAcceptOptions) => (
      service.acceptProjectCandidate(root, id, options ?? {})
    ),
  )
  ipcMain.handle('memory:project:dismiss', (_event, root: unknown, id: unknown) => service.dismissProjectCandidate(root, id))
  ipcMain.handle('memory:record', (_event, input: ActivityInput) => {
    service.record(input)
  })
  ipcMain.handle('workbench:ensure-workspace', (_event, id: 'design' | 'memory') => service.ensureWorkspace(id))
}