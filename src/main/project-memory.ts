import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type {
  ProjectMemory,
  ProjectMemoryInput,
  ProjectMemoryItem,
  ProjectMemoryKind,
  ProjectMemoryUpdateInput,
} from '../shared/workbench'

const PROJECT_MEMORY_VERSION = 1
export const MAX_PROJECT_ITEMS = 500
export const MAX_PROJECT_TEXT = 8000
export const MAX_PROJECT_TOPIC = 40

interface RawProjectFile {
  version?: unknown
  root?: unknown
  updatedAt?: unknown
  items?: unknown
}

interface RawProjectItem {
  id: string
  kind: ProjectMemoryKind
  text: string
  topic?: unknown
  createdAt?: unknown
  updatedAt?: unknown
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

export function isProjectKind(value: unknown): value is ProjectMemoryKind {
  return value === 'rule' || value === 'decision' || value === 'progress' || value === 'note'
}

export function normalizeProjectRoot(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !isAbsolute(trimmed)) return null
  return resolve(trimmed)
}

export function projectMemoryKey(root: string): string {
  // 文件键单独做大小写归一；返回给页面的 root 仍保留用户原始大小写。
  const key = process.platform === 'win32' ? root.toLowerCase() : root
  return createHash('sha256').update(key).digest('hex')
}

export function normalizeProjectTopic(value: unknown): string | null {
  const topic = textOrNull(value)
  return topic ? topic.slice(0, MAX_PROJECT_TOPIC) : null
}

function normalizeItemText(value: unknown): string {
  return textOrEmpty(value).trim()
}

/** 只用于去重判断，不改写用户实际保存的原文。 */
function comparableText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

export class ProjectMemoryStore {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  read(value: unknown): ProjectMemory {
    const root = normalizeProjectRoot(value)
    if (!root) {
      return {
        root: null,
        name: null,
        available: false,
        updatedAt: null,
        items: [],
      }
    }
    const name = basename(root) || root
    const file = this.fileFor(root)
    if (!existsSync(file)) {
      return { root, name, available: true, updatedAt: null, items: [] }
    }

    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!isRecord(parsed)) throw new Error('记忆文件格式不正确')
      const raw = parsed as RawProjectFile
      const items = Array.isArray(raw.items)
        ? raw.items
          .filter((item): item is RawProjectItem => {
            if (!isRecord(item)) return false
            if (typeof item.id !== 'string' || typeof item.text !== 'string') return false
            if (!isProjectKind(item.kind) || !item.text.trim()) return false
            return true
          })
          .slice(0, MAX_PROJECT_ITEMS)
          .map((item): ProjectMemoryItem => ({
            id: item.id,
            kind: item.kind,
            text: item.text.slice(0, MAX_PROJECT_TEXT),
            topic: normalizeProjectTopic(item.topic),
            createdAt: textOrNull(item.createdAt) ?? '',
            updatedAt: textOrNull(item.updatedAt) ?? '',
          }))
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        : []
      return {
        root,
        name,
        available: true,
        updatedAt: textOrNull(raw.updatedAt),
        items,
      }
    } catch (error) {
      return {
        root,
        name,
        available: false,
        updatedAt: null,
        items: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  add(input: ProjectMemoryInput): ProjectMemory {
    const root = this.requireRoot(input?.root)
    const kind = this.requireKind(input?.kind)
    const text = this.requireText(input?.text)
    const topic = normalizeProjectTopic(input?.topic)
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    if (project.items.some(item => item.kind === kind && comparableText(item.text) === comparableText(text))) {
      throw new Error('已存在相同内容的记忆')
    }
    if (project.items.length >= MAX_PROJECT_ITEMS) {
      throw new Error(`项目记忆最多 ${MAX_PROJECT_ITEMS} 条`)
    }

    const now = new Date().toISOString()
    const item: ProjectMemoryItem = {
      id: randomUUID(),
      kind,
      text,
      topic,
      createdAt: now,
      updatedAt: now,
    }
    this.write(root, [item, ...project.items])
    return this.read(root)
  }

  update(input: ProjectMemoryUpdateInput): ProjectMemory {
    const root = this.requireRoot(input?.root)
    const id = textOrEmpty(input?.id).trim()
    if (!id) throw new Error('缺少记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const index = project.items.findIndex(item => item.id === id)
    if (index < 0) throw new Error('记忆不存在')

    const current = project.items[index]
    const kind = input.kind === undefined ? current.kind : this.requireKind(input.kind)
    const text = input.text === undefined ? current.text : this.requireText(input.text)
    const topic = input.topic === undefined ? current.topic : normalizeProjectTopic(input.topic)
    if (
      project.items.some(item =>
        item.id !== id
        && item.kind === kind
        && comparableText(item.text) === comparableText(text),
      )
    ) {
      throw new Error('已存在相同内容的记忆')
    }

    const next = project.items.slice()
    next[index] = {
      ...current,
      kind,
      text,
      topic,
      updatedAt: new Date().toISOString(),
    }
    this.write(root, next)
    return this.read(root)
  }

  delete(projectRoot: unknown, id: unknown): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const itemId = textOrEmpty(id).trim()
    if (!itemId) throw new Error('缺少记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const next = project.items.filter(item => item.id !== itemId)
    if (next.length === project.items.length) throw new Error('记忆不存在')
    this.write(root, next)
    return this.read(root)
  }

  private requireRoot(value: unknown): string {
    const root = normalizeProjectRoot(value)
    if (!root) throw new Error('项目路径无效')
    return root
  }

  private requireKind(value: unknown): ProjectMemoryKind {
    if (!isProjectKind(value)) throw new Error('未知记忆类型')
    return value
  }

  private requireText(value: unknown): string {
    const text = normalizeItemText(value)
    if (!text) throw new Error('记忆内容不能为空')
    if (text.length > MAX_PROJECT_TEXT) throw new Error(`记忆内容最多 ${MAX_PROJECT_TEXT} 字`)
    return text
  }

  private fileFor(root: string): string {
    return join(this.dir, `${projectMemoryKey(root)}.json`)
  }

  private write(root: string, items: ProjectMemoryItem[]): void {
    mkdirSync(this.dir, { recursive: true })
    const file = this.fileFor(root)
    const temp = `${file}.${randomUUID()}.tmp`
    const payload = JSON.stringify({
      version: PROJECT_MEMORY_VERSION,
      root,
      updatedAt: new Date().toISOString(),
      items: items.slice(0, MAX_PROJECT_ITEMS),
    }, null, 2)
    try {
      // 记忆文件是用户资产：先写同目录临时文件再替换，避免断电/崩溃留下半个 JSON。
      writeFileSync(temp, payload, { encoding: 'utf8', mode: 0o600 })
      chmodSync(temp, 0o600)
      renameSync(temp, file)
      chmodSync(file, 0o600)
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // 临时文件清理失败不掩盖真正的写入错误。
      }
      throw error
    }
  }
}