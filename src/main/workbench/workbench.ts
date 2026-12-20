import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import {
  APP_CAPABILITIES,
  isWorkbenchArea,
  type ActivityEntry,
  type ActivityInput,
  type GlobalMemoryCandidateUpdateInput,
  type GlobalMemoryInput,
  type GlobalMemoryUpdateInput,
  type MemoryOverview,
  type ProjectMemoryAcceptOptions,
  type ProjectMemoryCandidateUpdateInput,
  type ProjectMemoryInput,
  type ProjectMemoryItem,
  type ProjectMemoryUpdateInput,
} from '../../shared/workbench'
import { logMainError } from '../log'
import { normalizeProjectRoot, ProjectMemoryStore } from './project-memory'
import { snapshotMemoryItems } from './memory-snapshot'
import { MemoryAutomation } from './memory/automation'
import {
  createDesignProjectDir,
  resolveDesignRootFromPicked,
  writeDesignLink as writeDesignLinkFile,
  writeDevDesignLink,
} from './design-link'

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
  private readonly globalMemory: ProjectMemoryStore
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
  private readonly designProjectsDir: string
  private readonly videoWorkspaceDir: string
  private readonly automation: MemoryAutomation

  constructor(
    userData: string,
    options: {
      projectMemoryDir?: string
      globalMemoryDir?: string
      enginePort?: () => number | null
    } = {},
  ) {
    this.userData = userData
    this.designProjectsDir = join(userData, 'workbenches', 'design')
    this.videoWorkspaceDir = join(userData, 'videos')
    this.activityFile = join(userData, 'activity.json')
    this.projectMemory = new ProjectMemoryStore(
      options.projectMemoryDir ?? join(userData, 'memory', 'projects'),
    )
    this.globalMemory = new ProjectMemoryStore(
      options.globalMemoryDir ?? join(userData, 'memory'),
      { global: true },
    )
    this.enginePort = options.enginePort ?? (() => null)
    this.activities = this.prune(this.readActivities())
    this.automation = new MemoryAutomation(options.globalMemoryDir ?? join(userData, 'memory'),
      this.globalMemory, this.projectMemory, this.enginePort, root => {
        if (root && root !== this.activeProjectRoot) this.queueContextSync(root)
        this.broadcast(this.activeProjectRoot)
      })
  }

  getOverview(projectRoot: unknown = null): MemoryOverview {
    // 每次读取都重新看活动文件，避免别的进程/测试写入后界面一直是旧数据。
    this.activities = this.prune(this.readActivities())
    const project = this.projectMemory.read(projectRoot)
    const global = this.globalMemory.read(null)
    // 项目快照按 cwd 匹配注入；全局快照不依赖项目，始终同步。
    if (project.root) this.queueContextSync(project.root)
    this.queueContextSync(null)
    return {
      generatedAt: new Date().toISOString(),
      capabilities: APP_CAPABILITIES.map(capability => ({ ...capability })),
      activity: this.activities.map(entry => ({ ...entry })),
      project,
      global,
    }
  }

  /** 渲染层切换项目时主动调用；不依赖用户打开记忆页。 */
  syncProjectContext(projectRoot: unknown): void {
    const root = normalizeProjectRoot(projectRoot)
    this.activeProjectRoot = root
    this.automation.activate(root)
    if (root) this.queueContextSync(root)
    this.queueContextSync(null)
  }

  /** 登记设计、视频等独立工作台的项目根，供记忆自动提炼和注入按 cwd 识别。 */
  registerProjectRoots(roots: unknown): void {
    if (!Array.isArray(roots)) return
    const normalized = roots
      .map(root => normalizeProjectRoot(root))
      .filter((root): root is string => Boolean(root))
    this.automation.registerRoots(normalized)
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

  setGlobalAutoExtract(enabled: unknown): MemoryOverview {
    this.globalMemory.setAutoExtract(null, enabled === true)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  setGlobalAutoWrite(enabled: unknown): MemoryOverview {
    this.globalMemory.setAutoWrite(null, enabled === true)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  async maybeAutoExtract(sessionId: unknown, cwd?: string): Promise<void> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!id) return
    const root = this.automation.scheduler.resolve(cwd, this.activeProjectRoot)
    if (root === undefined || (!this.globalMemory.read(null).autoExtract && (!root || !this.projectMemory.read(root).autoExtract))) return
    await this.automation.scheduler.enqueue(root, id)
  }

  recordInjection(event: unknown): void {
    this.automation.recordInjection(event)
  }

  private feedback(root: unknown, id: unknown, rating?: unknown): MemoryOverview {
    const store = root === null ? this.globalMemory : this.projectMemory
    const result = rating === undefined ? store.restore(root, id) : store.rate(root, id, rating)
    this.automation.feedback.sync(result.root, result.items)
    if (result.root) this.queueContextSync(result.root)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(result.root ?? this.activeProjectRoot)
  }

  rate(root: unknown, id: unknown, rating: unknown): MemoryOverview {
    if (rating === undefined) throw new Error('缺少评分')
    return this.feedback(root, id, rating)
  }

  restore(root: unknown, id: unknown): MemoryOverview {
    return this.feedback(root, id)
  }

  dispose(): void {
    this.automation.dispose()
    for (const timer of this.contextSyncTimers.values()) clearTimeout(timer)
    this.contextSyncTimers.clear()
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
    this.automation.feedback.sync(project.root, project.items)
    this.broadcast(project.root)
    return this.getOverview(project.root)
  }

  async extractProjectItems(
    projectRoot: unknown,
    sessionId: unknown = null,
    options: { autoWrite?: boolean; auto?: boolean } = {},
  ): Promise<MemoryOverview> {
    const root = normalizeProjectRoot(projectRoot)
    if (!root) throw new Error('项目路径无效')
    return this.extractItems(this.projectMemory, root, sessionId, options)
  }

  async extractGlobalItems(
    sessionId: unknown = null,
    options: { autoWrite?: boolean; auto?: boolean } = {},
  ): Promise<MemoryOverview> {
    return this.extractItems(this.globalMemory, null, sessionId, options)
  }

  private async extractItems(
    store: ProjectMemoryStore,
    root: string | null,
    sessionId: unknown,
    options: { autoWrite?: boolean; auto?: boolean },
  ): Promise<MemoryOverview> {
    const scopeRoot = root ?? this.activeProjectRoot
    const memory = store.read(root)
    if (memory.error) throw new Error(memory.error)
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
          ...(root ? { root } : { scope: 'global' }),
          sessionId: typeof sessionId === 'string' ? sessionId : undefined,
          // 只给模型看摘要级别的已有记忆，避免 30 条 * 8k 字把请求撑到几十万 token；
          // 带上 kind/topic 让模型知道哪些主题已有结论，减少重复和同主题冲突。
          existing: memory.items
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
    const current = store.read(root)
    // 自动提炼请求发出后用户可能关掉开关。关掉表示“别再自动整理我的对话”，
    // 在途结果也应丢弃，不能换个入口悄悄塞进待审队列；手动提炼不受影响。
    if (options.auto === true && !current.autoExtract) return this.getOverview(scopeRoot)
    const autoWrite = options.autoWrite === true && current.autoExtract && current.autoWrite
    if (autoWrite) store.addAutoItems(root, candidates, sourceSessionId)
    else store.addCandidates(root, candidates, sourceSessionId)
    this.broadcast(scopeRoot)
    return this.getOverview(scopeRoot)
  }

  /** 记忆页的语义搜索：插件按查询扩展后返回 id，主进程再补全完整条目/证据。 */
  async searchProject(projectRoot: unknown, query: unknown): Promise<ProjectMemoryItem[]> {
    const root = normalizeProjectRoot(projectRoot)
    if (!root) throw new Error('项目路径无效')
    return this.searchItems(this.projectMemory, root, query, 'project')
  }

  async searchGlobal(query: unknown): Promise<ProjectMemoryItem[]> {
    return this.searchItems(this.globalMemory, null, query, 'global')
  }

  private async searchItems(
    store: ProjectMemoryStore,
    root: string | null,
    query: unknown,
    scope: 'project' | 'global',
  ): Promise<ProjectMemoryItem[]> {
    const text = typeof query === 'string' ? query.trim() : ''
    if (!text) return []
    const memory = store.read(root)
    if (memory.error) throw new Error(memory.error)
    const port = this.enginePort()
    if (!port) throw new Error('DSH 还没有启动，暂时无法语义检索')

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    let payload: unknown
    try {
      const response = await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(root ? { root, query: text } : { scope, query: text }),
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
    const byId = new Map(memory.items.map(item => [item.id, item]))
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

  addGlobalItem(input: GlobalMemoryInput): MemoryOverview {
    this.globalMemory.add({ ...input, root: null })
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  updateGlobalItem(input: GlobalMemoryUpdateInput): MemoryOverview {
    this.globalMemory.update({ ...input, root: null })
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  deleteGlobalItem(id: unknown): MemoryOverview {
    const global = this.globalMemory.delete(null, id)
    this.automation.feedback.sync(null, global.items)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  updateGlobalCandidate(input: GlobalMemoryCandidateUpdateInput): MemoryOverview {
    this.globalMemory.updateCandidate({ ...input, root: null })
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  acceptGlobalCandidate(
    id: unknown,
    options: ProjectMemoryAcceptOptions = {},
  ): MemoryOverview {
    this.globalMemory.acceptCandidate(null, id, options)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  dismissGlobalCandidate(id: unknown): MemoryOverview {
    this.globalMemory.dismissCandidate(null, id)
    this.broadcast(this.activeProjectRoot)
    return this.getOverview(this.activeProjectRoot)
  }

  /** 设计/记忆/视频工作台在壳内拥有自己的目录，DSH 会话才有 workspace。 */
  ensureWorkspace(id: 'design' | 'memory' | 'video'): string {
    if (id !== 'design' && id !== 'memory' && id !== 'video') throw new Error('该工作台不需要壳内目录')
    const path = id === 'video' ? this.videoWorkspaceDir : join(this.userData, 'workbenches', id)
    mkdirSync(path, { recursive: true })
    return path
  }

  /** 新建设计工作台自己的独立项目目录（不依赖任何开发项目）。 */
  createDesignProject(name: unknown): string {
    return createDesignProjectDir(this.designProjectsDir, typeof name === 'string' ? name : '')
  }

  /** 用户选择的目录若是开发项目根（下面有 design/），设计根取其 design 子目录。 */
  resolveDesignRoot(picked: unknown): string {
    if (typeof picked !== 'string' || !picked.trim()) throw new Error('缺少设计目录')
    return resolveDesignRootFromPicked(picked.trim())
  }

  /** 建立或解除设计与开发的可选关联，写入双方 AGENTS.md 的托管区块。 */
  writeDesignLink(input: { designRoot?: unknown; devRoot?: unknown; devName?: unknown }): void {
    const designRoot = typeof input.designRoot === 'string' ? input.designRoot.trim() : ''
    if (!designRoot) throw new Error('缺少设计目录')
    const devRoot = typeof input.devRoot === 'string' && input.devRoot.trim() ? input.devRoot.trim() : null
    const devName = typeof input.devName === 'string' && input.devName.trim() ? input.devName.trim() : null
    mkdirSync(designRoot, { recursive: true })
    writeDesignLinkFile(designRoot, devRoot ? { devRoot, devName } : null)
    if (devRoot) writeDevDesignLink(devRoot, designRoot, true, devName)
  }

  /**
   * 防抖同步：一次“添加 + 接受候选”可能连续触发多次 overview，
   * 每个 root 只保留最后一次快照，避免把插件 HTTP 接口打满。
   */
  private queueContextSync(root: string | null): void {
    const key = root ?? 'global'
    const existing = this.contextSyncTimers.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.contextSyncTimers.delete(key)
      void this.pushContext(root).catch(() => undefined)
    }, 80)
    timer.unref?.()
    this.contextSyncTimers.set(key, timer)
  }

  private async pushContext(root: string | null): Promise<void> {
    const port = this.enginePort()
    if (!port) return
    const store = root ? this.projectMemory : this.globalMemory
    const memory = store.read(root)
    if (!memory.available) return

    // 快照只给注入用；排序/截断规则见 snapshotMemoryItems。
    const items = snapshotMemoryItems(memory.items, Date.now(), undefined, root)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    try {
      await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/context`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(root ? { root, items } : { scope: 'global', items }),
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
  ipcMain.handle('memory:rate', (_event, root, id, rating) => service.rate(root, id, rating))
  ipcMain.handle('memory:restore', (_event, root, id) => service.restore(root, id))
  ipcMain.handle('memory:project:sync', (_event, root: unknown) => service.syncProjectContext(root))
  ipcMain.handle('memory:project:register-roots', (_event, roots: unknown) => {
    service.registerProjectRoots(roots)
  })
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
  ipcMain.handle('memory:global:auto', (_event, enabled: unknown) => service.setGlobalAutoExtract(enabled))
  ipcMain.handle('memory:global:auto-write', (_event, enabled: unknown) => service.setGlobalAutoWrite(enabled))
  ipcMain.handle('memory:global:add', (_event, input: GlobalMemoryInput) => service.addGlobalItem(input))
  ipcMain.handle('memory:global:update', (_event, input: GlobalMemoryUpdateInput) => service.updateGlobalItem(input))
  ipcMain.handle('memory:global:delete', (_event, id: unknown) => service.deleteGlobalItem(id))
  ipcMain.handle('memory:global:extract', (_event, sessionId: unknown) => service.extractGlobalItems(sessionId))
  ipcMain.handle('memory:global:search', (_event, query: unknown) => service.searchGlobal(query))
  ipcMain.handle(
    'memory:global:candidate:update',
    (_event, input: GlobalMemoryCandidateUpdateInput) => service.updateGlobalCandidate(input),
  )
  ipcMain.handle(
    'memory:global:candidate:accept',
    (_event, id: unknown, options: ProjectMemoryAcceptOptions) => (
      service.acceptGlobalCandidate(id, options ?? {})
    ),
  )
  ipcMain.handle('memory:global:candidate:dismiss', (_event, id: unknown) => service.dismissGlobalCandidate(id))
  ipcMain.handle('memory:record', (_event, input: ActivityInput) => {
    service.record(input)
  })
  ipcMain.handle('workbench:ensure-workspace', (_event, id: 'design' | 'memory' | 'video') => service.ensureWorkspace(id))
  ipcMain.handle('workbench:create-design-project', (_event, name: unknown) => service.createDesignProject(name))
  ipcMain.handle('workbench:resolve-design-root', (_event, picked: unknown) => service.resolveDesignRoot(picked))
  ipcMain.handle('workbench:write-design-link', (_event, input: { designRoot?: unknown; devRoot?: unknown; devName?: unknown }) => {
    service.writeDesignLink(input ?? {})
  })
}
