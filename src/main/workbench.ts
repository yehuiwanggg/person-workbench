import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import {
  APP_CAPABILITIES,
  isWorkbenchArea,
  type ActivityEntry,
  type ActivityInput,
  type LongTermMemory,
  type MemoryOverview,
  type MemoryProgress,
  type MemoryRule,
} from '../shared/workbench'

const ACTIVITY_VERSION = 1
const MAX_ACTIVITY = 200
const ACTIVITY_TTL_MS = 45 * 24 * 60 * 60 * 1000
const MAX_TITLE = 80
const MAX_DETAIL = 300
const MAX_CAPABILITY_ID = 80
const MAX_RULE_TEXT = 20_000
const MAX_LONG_TERM_ITEMS = 300

interface RawActivityFile {
  version?: unknown
  entries?: unknown
}

interface RawMemoryRule {
  id: string
  text: string
  topic?: unknown
  createdAt?: unknown
  updatedAt?: unknown
}

interface RawMemoryProgress {
  id: string
  text: string
  at?: unknown
  updatedAt?: unknown
}

interface RawMemoryFile {
  updatedAt?: unknown
  rules?: unknown
  progress?: unknown
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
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
  private readonly memoryFile: string
  private activities: ActivityEntry[]

  constructor(userData: string, options: { memoryFile?: string } = {}) {
    this.userData = userData
    this.activityFile = join(userData, 'activity.json')
    this.memoryFile = options.memoryFile ?? join(homedir(), '.dsh', 'memory-keeper', 'memory.json')
    this.activities = this.prune(this.readActivities())
  }

  getOverview(): MemoryOverview {
    // 每次读取都重新看活动文件，避免别的进程/测试写入后界面一直是旧数据。
    this.activities = this.prune(this.readActivities())
    return {
      generatedAt: new Date().toISOString(),
      capabilities: APP_CAPABILITIES.map(capability => ({ ...capability })),
      activity: this.activities.map(entry => ({ ...entry })),
      longTerm: this.readLongTerm(),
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

  /** 设计/记忆工作台没有用户目录，给它们一个壳内固定目录，DSH 会话才有 workspace。 */
  ensureWorkspace(id: 'design' | 'memory'): string {
    if (id !== 'design' && id !== 'memory') throw new Error('该工作台不需要壳内目录')
    const path = join(this.userData, 'workbenches', id)
    mkdirSync(path, { recursive: true })
    return path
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
    } catch {
      // 活动文件损坏时从空列表开始；不能因为记忆页读不到就影响工作台启动。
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
    } catch {
      // 活动是辅助信息，落盘失败只影响下次启动的历史，不回滚本次操作。
    }
  }

  private readLongTerm(): LongTermMemory {
    const empty = (error?: string): LongTermMemory => ({
      source: 'memory-keeper',
      available: false,
      updatedAt: null,
      rules: [],
      progress: [],
      ...(error ? { error } : {}),
    })

    try {
      if (!existsSync(this.memoryFile)) return empty('未找到 memory-keeper 记忆文件')
      const parsed: unknown = JSON.parse(readFileSync(this.memoryFile, 'utf8'))
      if (!isRecord(parsed)) return empty('记忆文件格式不正确')
      const raw = parsed as RawMemoryFile
      const rules = Array.isArray(raw.rules)
        ? raw.rules
          .filter((item): item is RawMemoryRule => isRecord(item) && typeof item.id === 'string' && typeof item.text === 'string')
          .slice(0, MAX_LONG_TERM_ITEMS)
          .map((item): MemoryRule => ({
            id: item.id,
            text: item.text.slice(0, MAX_RULE_TEXT),
            topic: textOrNull(item.topic),
            createdAt: textOrNull(item.createdAt),
            updatedAt: textOrNull(item.updatedAt),
          }))
        : []
      const progress = Array.isArray(raw.progress)
        ? raw.progress
          .filter((item): item is RawMemoryProgress => isRecord(item) && typeof item.id === 'string' && typeof item.text === 'string')
          .slice(0, MAX_LONG_TERM_ITEMS)
          .map((item): MemoryProgress => ({
            id: item.id,
            text: item.text.slice(0, MAX_RULE_TEXT),
            at: textOrNull(item.at) ?? '',
            updatedAt: textOrNull(item.updatedAt),
          }))
        : []
      // 文件本身是旧→新；记忆页先看最近更新，读出来再倒序，不修改源文件。
      rules.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''))
      progress.sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))
      return {
        source: 'memory-keeper',
        available: true,
        updatedAt: textOrNull(raw.updatedAt),
        rules,
        progress,
      }
    } catch (error) {
      return empty(error instanceof Error ? error.message : String(error))
    }
  }

  private broadcast(): void {
    const overview = this.getOverview()
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('memory:changed', overview)
    }
  }
}

export function registerWorkbenchIpc(service: WorkbenchMemoryService): void {
  ipcMain.handle('memory:overview', () => service.getOverview())
  ipcMain.handle('memory:record', (_event, input: ActivityInput) => {
    service.record(input)
  })
  ipcMain.handle('workbench:ensure-workspace', (_event, id: 'design' | 'memory') => service.ensureWorkspace(id))
}