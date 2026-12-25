import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type {
  ProjectMemory,
  ProjectMemoryAcceptOptions,
  ProjectMemoryCandidate,
  ProjectMemoryCandidateUpdateInput,
  ProjectMemoryEvidence,
  ProjectMemoryEvidenceType,
  ProjectMemoryInput,
  ProjectMemoryItem,
  ProjectMemoryKind,
  ProjectMemoryProvenance,
  ProjectMemoryRevision,
  ProjectMemoryStatus,
  ProjectMemoryUpdateInput,
} from '../../shared/workbench'

import { MEMORY_VERSION, autoFlagsFor, validateVersion, writeMemoryFile } from './memory/file'
import { learningFor, rateMemory, restoreMemory } from './memory/lifecycle'
import { maintainItems, maintenanceState, type MaintenanceResult, type MaintenanceState } from './memory/retention'

export const MAX_PROJECT_ITEMS = 500
export const MAX_PROJECT_TEXT = 8000
export const MAX_PROJECT_TOPIC = 40
export const MAX_PROJECT_CANDIDATES = 50
export const MAX_CANDIDATE_TEXT = 2000
export const MAX_CANDIDATE_REASON = 300
export const MAX_MEMORY_EVIDENCE = 4
export const MAX_MEMORY_QUOTE = 1200
export const MAX_MEMORY_REVISIONS = 20
export const PROGRESS_TTL_DAYS = 30

/** 一次性把旧项目记忆搬到全局记忆时的统计；备份目录用于必要时手工恢复。 */
export interface ProjectMemoryMigrationResult {
  files: number
  migratedItems: number
  migratedCandidates: number
  dedupedItems: number
  dedupedCandidates: number
  leftoverItems: number
  leftoverCandidates: number
  failedFiles: number
  backupDir: string | null
}

type StoreMemoryInput = Omit<ProjectMemoryInput, 'root'> & { root?: string | null }
type StoreMemoryUpdateInput = Omit<ProjectMemoryUpdateInput, 'root'> & { root?: string | null }
type StoreCandidateUpdateInput = Omit<ProjectMemoryCandidateUpdateInput, 'root'> & { root?: string | null }

interface RawProjectFile {
  version?: unknown
  root?: unknown
  updatedAt?: unknown
  items?: unknown
  candidates?: unknown
  autoExtract?: unknown
  autoWrite?: unknown
}

interface RawProjectItem {
  id: string
  kind: ProjectMemoryKind
  text: string
  topic?: unknown
  provenance?: unknown
  status?: unknown
  evidence?: unknown
  validUntil?: unknown
  supersedes?: unknown
  confirmedByUser?: unknown
  revisions?: unknown
  createdAt?: unknown
  updatedAt?: unknown
}

interface RawProjectCandidate {
  id: string
  kind: ProjectMemoryKind
  text: string
  topic?: unknown
  reason?: unknown
  provenance?: unknown
  evidence?: unknown
  validUntil?: unknown
  confirmedByUser?: unknown
  sourceSessionId?: unknown
  createdAt?: unknown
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
  return value === 'rule'
    || value === 'decision'
    || value === 'gotcha'
    || value === 'progress'
    || value === 'note'
}

export function isProjectProvenance(value: unknown): value is ProjectMemoryProvenance {
  return value === 'explicit'
    || value === 'observed'
    || value === 'inferred'
    || value === 'legacy'
}

export function isProjectStatus(value: unknown): value is ProjectMemoryStatus {
  return value === 'active'
    || value === 'archived'
    || value === 'superseded'
    || value === 'expired'
    || value === 'deleted'
}

export function isProjectEvidenceType(value: unknown): value is ProjectMemoryEvidenceType {
  return value === 'session'
    || value === 'file'
    || value === 'commit'
    || value === 'test'
    || value === 'manual'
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

/** 只接受 ISO 时间；空字符串/undefined 表示不设置。 */
export function normalizeProjectValidUntil(value: unknown): string | null {
  const raw = textOrNull(value)
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function isExpiredAt(validUntil: string | null, now = Date.now()): boolean {
  return !!validUntil && Date.parse(validUntil) <= now
}

function normalizeItemText(value: unknown): string {
  return textOrEmpty(value).trim()
}

/** 只用于去重判断，不改写用户实际保存的原文。 */
function comparableText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function memoryKey(kind: ProjectMemoryKind, text: string): string {
  return `${kind}\u0000${comparableText(text)}`
}

function defaultProgressValidUntil(kind: ProjectMemoryKind): string | null {
  if (kind !== 'progress') return null
  return new Date(Date.now() + PROGRESS_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
}

function makeEvidence(type: ProjectMemoryEvidenceType, excerpt?: string): ProjectMemoryEvidence {
  return {
    type,
    sessionId: null,
    quote: null,
    path: null,
    line: null,
    commit: null,
    command: null,
    excerpt: excerpt ?? null,
  }
}

function normalizeEvidenceItem(value: unknown): ProjectMemoryEvidence | null {
  if (!isRecord(value) || !isProjectEvidenceType(value.type)) return null
  const quote = textOrNull(value.quote)
  const excerpt = textOrNull(value.excerpt)
  const path = textOrNull(value.path)
  const command = textOrNull(value.command)
  const commit = textOrNull(value.commit)
  const sessionId = textOrNull(value.sessionId)
  const line = typeof value.line === 'number' && Number.isFinite(value.line) && value.line > 0
    ? Math.floor(value.line)
    : null
  if (!quote && !excerpt && !path && !command && !commit) return null
  return {
    type: value.type,
    sessionId: sessionId ? sessionId.slice(0, 200) : null,
    quote: quote ? quote.slice(0, MAX_MEMORY_QUOTE) : null,
    path: path ? path.slice(0, 500) : null,
    line,
    commit: commit ? commit.slice(0, 64) : null,
    command: command ? command.slice(0, 500) : null,
    excerpt: excerpt ? excerpt.slice(0, MAX_MEMORY_QUOTE) : null,
  }
}

export function normalizeMemoryEvidence(value: unknown): ProjectMemoryEvidence[] {
  if (!Array.isArray(value)) return []
  const result: ProjectMemoryEvidence[] = []
  for (const entry of value) {
    const evidence = normalizeEvidenceItem(entry)
    if (evidence) result.push(evidence)
    if (result.length >= MAX_MEMORY_EVIDENCE) break
  }
  return result
}

function normalizeRevision(value: unknown): ProjectMemoryRevision | null {
  if (!isRecord(value)) return null
  if (!isProjectKind(value.kind)) return null
  const text = normalizeItemText(value.text)
  if (!text) return null
  return {
    kind: value.kind,
    text: text.slice(0, MAX_PROJECT_TEXT),
    topic: normalizeProjectTopic(value.topic),
    status: isProjectStatus(value.status) ? value.status : 'active',
    updatedAt: textOrNull(value.updatedAt) ?? '',
  }
}

function normalizeRevisions(value: unknown): ProjectMemoryRevision[] {
  if (!Array.isArray(value)) return []
  const result: ProjectMemoryRevision[] = []
  for (const entry of value) {
    const revision = normalizeRevision(entry)
    if (revision) result.push(revision)
    if (result.length >= MAX_MEMORY_REVISIONS) break
  }
  return result
}

function revisionOf(item: ProjectMemoryItem, updatedAt: string): ProjectMemoryRevision {
  return {
    kind: item.kind,
    text: item.text,
    topic: item.topic,
    status: item.status,
    updatedAt,
  }
}

function normalizeItem(value: unknown, now = Date.now()): ProjectMemoryItem | null {
  if (!isRecord(value)) return null
  const raw = value as unknown as RawProjectItem
  if (typeof raw.id !== 'string' || typeof raw.text !== 'string') return null
  if (!isProjectKind(raw.kind) || !raw.text.trim()) return null

  const provenance: ProjectMemoryProvenance = isProjectProvenance(raw.provenance)
    ? raw.provenance
    : 'legacy'
  const storedStatus: ProjectMemoryStatus = isProjectStatus(raw.status) ? raw.status : 'active'
  const validUntil = normalizeProjectValidUntil(raw.validUntil)
  // 读取时把过期的 active 记忆标成 expired；不修改磁盘，下一次写入才落状态。
  const status = storedStatus === 'active' && isExpiredAt(validUntil, now) ? 'expired' : storedStatus
  const evidence = normalizeMemoryEvidence(raw.evidence)
  const item: ProjectMemoryItem = {
    id: raw.id,
    kind: raw.kind,
    text: raw.text.slice(0, MAX_PROJECT_TEXT),
    topic: normalizeProjectTopic(raw.topic),
    provenance,
    status,
    evidence: evidence.length ? evidence : [makeEvidence('manual', '从旧版本迁移的记忆')],
    validUntil,
    supersedes: textOrNull(raw.supersedes),
    confirmedByUser: raw.confirmedByUser === false ? false : true,
    revisions: normalizeRevisions(raw.revisions),
    createdAt: textOrNull(raw.createdAt) ?? '',
    updatedAt: textOrNull(raw.updatedAt) ?? '',
  }
  item.learning = learningFor({ ...item, learning: value.learning as ProjectMemoryItem['learning'] }, now)
  return item
}

function normalizeCandidate(value: unknown): ProjectMemoryCandidate | null {
  if (!isRecord(value)) return null
  const raw = value as unknown as RawProjectCandidate
  if (typeof raw.id !== 'string' || typeof raw.text !== 'string') return null
  if (!isProjectKind(raw.kind) || !raw.text.trim()) return null
  return {
    id: raw.id,
    kind: raw.kind,
    text: raw.text.slice(0, MAX_CANDIDATE_TEXT),
    topic: normalizeProjectTopic(raw.topic),
    reason: textOrEmpty(raw.reason).trim().slice(0, MAX_CANDIDATE_REASON),
    provenance: isProjectProvenance(raw.provenance) ? raw.provenance : 'inferred',
    evidence: normalizeMemoryEvidence(raw.evidence),
    validUntil: normalizeProjectValidUntil(raw.validUntil),
    confirmedByUser: raw.confirmedByUser === true,
    sourceSessionId: textOrNull(raw.sourceSessionId),
    createdAt: textOrNull(raw.createdAt) ?? '',
  }
}

export class ProjectMemoryStore {
  private readonly dir: string
  private readonly global: boolean

  constructor(dir: string, options: { global?: boolean } = {}) {
    this.dir = dir
    this.global = options.global === true
  }

  private get label(): string {
    return this.global ? '全局记忆' : '项目记忆'
  }

  private scopeFor(value: unknown): { root: string | null; name: string } | null {
    if (this.global) return { root: null, name: '全局记忆' }
    const root = normalizeProjectRoot(value)
    if (!root) return null
    return { root, name: basename(root) || root }
  }

  read(value: unknown, now = Date.now()): ProjectMemory {
    const scope = this.scopeFor(value)
    if (!scope) {
      return {
        root: null,
        name: null,
        available: false,
        updatedAt: null,
        items: [],
        candidates: [],
        autoExtract: false,
        autoWrite: false,
      }
    }
    const { root, name } = scope
    const file = this.fileFor(root)
    if (!existsSync(file)) {
      return {
        root,
        name,
        available: true,
        updatedAt: null,
        items: [],
        candidates: [],
        autoExtract: true,
        autoWrite: true,
      }
    }

    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!isRecord(parsed)) throw new Error('记忆文件格式不正确')
      const raw = parsed as RawProjectFile
      validateVersion(raw.version)
      const items = Array.isArray(raw.items)
        ? raw.items
          .map(value => normalizeItem(value, now))
          .filter((item): item is ProjectMemoryItem => item !== null)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        : []
      const candidates = Array.isArray(raw.candidates)
        ? raw.candidates
          .map(normalizeCandidate)
          .filter((item): item is ProjectMemoryCandidate => item !== null)
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        : []
      // 自动维护不能静默覆盖部分损坏的数据。
      if ((raw.items !== undefined && (!Array.isArray(raw.items) || raw.items.length !== items.length))
        || (raw.candidates !== undefined && (!Array.isArray(raw.candidates) || raw.candidates.length !== candidates.length))) {
        throw new Error('记忆条目格式不正确，已停止写入')
      }
      const autoFlags = autoFlagsFor(raw)
      return {
        root,
        name,
        available: true,
        updatedAt: textOrNull(raw.updatedAt),
        items,
        candidates,
        autoExtract: autoFlags.autoExtract,
        autoWrite: autoFlags.autoWrite,
      }
    } catch (error) {
      return {
        root,
        name,
        available: false,
        updatedAt: null,
        items: [],
        candidates: [],
        autoExtract: false,
        autoWrite: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  mutateItems(value: unknown, transform: (items: ProjectMemoryItem[]) => ProjectMemoryItem[]): ProjectMemory {
    const root = this.requireRoot(value)
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const items = transform(project.items)
    this.write(root, items, project.candidates, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  private changeItem(value: unknown, id: unknown, change: (item: ProjectMemoryItem) => ProjectMemoryItem): ProjectMemory {
    const key = textOrNull(id)
    return this.mutateItems(value, items => {
      const index = items.findIndex(item => item.id === key)
      if (index < 0) throw new Error('记忆不存在')
      items[index] = change(items[index])
      return items
    })
  }

  rate(root: unknown, id: unknown, rating: unknown): ProjectMemory {
    return this.changeItem(root, id, item => rateMemory(item, rating, Date.now()))
  }

  restore(root: unknown, id: unknown): ProjectMemory {
    return this.changeItem(root, id, item => restoreMemory(item, Date.now()))
  }

  maintain(value: unknown, now = Date.now()): MaintenanceResult {
    const root = this.requireRoot(value)
    const file = this.fileFor(root)
    const project = this.read(root, now)
    if (project.error) throw new Error(project.error)
    if (!existsSync(file)) return { changed: false, archived: 0, simulated: 0, removed: 0 }
    const previous = JSON.parse(readFileSync(file, 'utf8'))
    const prior = maintenanceState(previous.maintenance, now)
    const { state, items, result } = maintainItems(project.items, prior, this.global, now)
    // 同日没有状态变化时不反复写盘。旧版本首次维护要持久化观察起点。
    const due = new Date(prior.lastAt).toDateString() !== new Date(now).toDateString()
    if (result.changed || due || previous.version !== MEMORY_VERSION || !previous.maintenance) {
      this.writeFile(file, root, items, project.candidates, project.autoExtract, project.autoWrite, state, now)
      result.changed = true
    }
    return result
  }

  /**
   * 一次性把已有的项目记忆全部并入全局记忆。
   * 软删除的历史保留在各项目文件里，不复活用户删掉的条目；跨项目重复内容只搬一份。
   */
  migrateToGlobal(globalStore: ProjectMemoryStore): ProjectMemoryMigrationResult {
    if (this.global) throw new Error('只有项目记忆可以迁移到全局记忆')
    if (!globalStore.global) throw new Error('迁移目标必须是全局记忆')
    const result: ProjectMemoryMigrationResult = {
      files: 0,
      migratedItems: 0,
      migratedCandidates: 0,
      dedupedItems: 0,
      dedupedCandidates: 0,
      leftoverItems: 0,
      leftoverCandidates: 0,
      failedFiles: 0,
      backupDir: null,
    }
    const marker = join(this.dir, '.migrated-to-global')
    if (existsSync(marker)) return result
    if (!existsSync(this.dir)) return result
    const files = readdirSync(this.dir)
      .filter(name => /^[0-9a-f]{64}\.json$/i.test(name))
      .sort()
    if (!files.length) return result

    const globalMemory = globalStore.read(null)
    if (globalMemory.error) throw new Error(`全局记忆读取失败：${globalMemory.error}`)

    const items = globalMemory.items.slice()
    const candidates = globalMemory.candidates.slice()
    const initialItemCount = items.length
    const itemByKey = new Map<string, ProjectMemoryItem>()
    const itemKeys = new Set<string>()
    for (const item of items) {
      const key = memoryKey(item.kind, item.text)
      itemByKey.set(key, item)
      itemKeys.add(key)
    }
    const candidateKeys = new Set(candidates.map(item => memoryKey(item.kind, item.text)))
    const usedIds = new Set([
      ...items.map(item => item.id),
      ...candidates.map(item => item.id),
    ])
    const idRemap = new Map<string, string>()
    let visibleItemCount = items.filter(item => item.status !== 'deleted').length
    let changedGlobal = false
    const pendingWrites: Array<{
      file: string
      name: string
      root: string | null
      items: ProjectMemoryItem[]
      candidates: ProjectMemoryCandidate[]
      autoExtract: boolean
      autoWrite: boolean
    }> = []

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backupFile = (source: string, name: string): void => {
      if (!result.backupDir) {
        result.backupDir = join(this.dir, '.migration-backup', timestamp)
        mkdirSync(result.backupDir, { recursive: true })
      }
      copyFileSync(source, join(result.backupDir, name))
    }

    for (const name of files) {
      result.files += 1
      const file = join(this.dir, name)
      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        result.failedFiles += 1
        continue
      }
      if (!isRecord(parsed)) {
        result.failedFiles += 1
        continue
      }
      const raw = parsed as RawProjectFile

      const sourceItems: ProjectMemoryItem[] = []
      if (raw.items !== undefined) {
        if (!Array.isArray(raw.items)) {
          result.failedFiles += 1
          continue
        }
        let bad = false
        for (const entry of raw.items) {
          const item = normalizeItem(entry)
          if (!item) {
            bad = true
            break
          }
          sourceItems.push(item)
        }
        if (bad) {
          result.failedFiles += 1
          continue
        }
      }

      const sourceCandidates: ProjectMemoryCandidate[] = []
      if (raw.candidates !== undefined) {
        if (!Array.isArray(raw.candidates)) {
          result.failedFiles += 1
          continue
        }
        let bad = false
        for (const entry of raw.candidates) {
          const candidate = normalizeCandidate(entry)
          if (!candidate) {
            bad = true
            break
          }
          sourceCandidates.push(candidate)
        }
        if (bad) {
          result.failedFiles += 1
          continue
        }
      }

      const movedItemIds = new Set<string>()
      const movedCandidateIds = new Set<string>()
      for (const item of sourceItems) {
        if (item.status === 'deleted') continue
        const key = memoryKey(item.kind, item.text)
        let existing = itemByKey.get(key)
        // 全局里同文的已删除记录只是墓碑，不能让用户的现有记忆被它吞掉。
        if (existing?.status === 'deleted') {
          itemByKey.delete(key)
          existing = undefined
        }
        if (existing) {
          idRemap.set(item.id, existing.id)
          movedItemIds.add(item.id)
          result.dedupedItems += 1
          continue
        }
        if (visibleItemCount >= MAX_PROJECT_ITEMS) {
          result.leftoverItems += 1
          continue
        }
        const next = usedIds.has(item.id)
          ? { ...item, id: randomUUID() }
          : item
        usedIds.add(next.id)
        idRemap.set(item.id, next.id)
        items.push(next)
        itemByKey.set(key, next)
        itemKeys.add(key)
        visibleItemCount += 1
        movedItemIds.add(item.id)
        result.migratedItems += 1
        changedGlobal = true
      }

      for (const candidate of sourceCandidates) {
        const key = memoryKey(candidate.kind, candidate.text)
        if (itemKeys.has(key) || candidateKeys.has(key)) {
          movedCandidateIds.add(candidate.id)
          result.dedupedCandidates += 1
          continue
        }
        if (candidates.length >= MAX_PROJECT_CANDIDATES) {
          result.leftoverCandidates += 1
          continue
        }
        const next = usedIds.has(candidate.id)
          ? { ...candidate, id: randomUUID() }
          : candidate
        usedIds.add(next.id)
        candidates.push(next)
        candidateKeys.add(key)
        movedCandidateIds.add(candidate.id)
        result.migratedCandidates += 1
        changedGlobal = true
      }

      if (movedItemIds.size || movedCandidateIds.size) {
        const autoFlags = autoFlagsFor(raw)
        pendingWrites.push({
          file,
          name,
          root: typeof raw.root === 'string' ? raw.root : null,
          items: sourceItems.filter(item => !movedItemIds.has(item.id)),
          candidates: sourceCandidates.filter(item => !movedCandidateIds.has(item.id)),
          autoExtract: autoFlags.autoExtract,
          autoWrite: autoFlags.autoWrite,
        })
      }
    }

    for (const item of items.slice(initialItemCount)) {
      if (!item.supersedes) continue
      const mapped = idRemap.get(item.supersedes)
      if (mapped) item.supersedes = mapped === item.id ? null : mapped
    }

    // 先备份并写全局，再清源文件：中途失败时源数据仍在，下次启动会去重重试。
    for (const pending of pendingWrites) backupFile(pending.file, pending.name)
    if (changedGlobal) {
      globalStore.write(null, items, candidates, globalMemory.autoExtract, globalMemory.autoWrite)
    }
    for (const pending of pendingWrites) {
      this.writeFile(
        pending.file,
        pending.root,
        pending.items,
        pending.candidates,
        pending.autoExtract,
        pending.autoWrite,
      )
    }
    if (result.failedFiles === 0) {
      try {
        writeFileSync(marker, JSON.stringify({
          version: 1,
          doneAt: new Date().toISOString(),
          ...result,
        }, null, 2), { encoding: 'utf8', mode: 0o600 })
        chmodSync(marker, 0o600)
      } catch {
        // 标记写入失败时下次启动会重试；去重逻辑保证重复执行不会产生副本。
      }
    }
    return result
  }

  setAutoExtract(projectRoot: unknown, enabled: unknown): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const autoExtract = enabled === true
    // 关闭自动提炼时一并关闭自动写入，避免下次重新打开提炼后悄悄恢复无审核写入。
    this.write(root, project.items, project.candidates, autoExtract, autoExtract ? project.autoWrite : false)
    return this.read(root)
  }

  setAutoWrite(projectRoot: unknown, enabled: unknown): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    if (!project.autoExtract && enabled === true) throw new Error('请先开启自动提炼')
    this.write(root, project.items, project.candidates, project.autoExtract, enabled === true)
    return this.read(root)
  }

  add(input: StoreMemoryInput): ProjectMemory {
    const root = this.requireRoot(input?.root)
    const kind = this.requireKind(input?.kind)
    const text = this.requireText(input?.text)
    const topic = normalizeProjectTopic(input?.topic)
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const visible = project.items.filter(item => item.status !== 'deleted')
    if (visible.some(item => item.kind === kind && comparableText(item.text) === comparableText(text))) {
      throw new Error('已存在相同内容的记忆')
    }
    if (visible.filter(item => item.status === 'active').length >= MAX_PROJECT_ITEMS) {
      throw new Error(`${this.label}最多 ${MAX_PROJECT_ITEMS} 条`)
    }

    const now = new Date().toISOString()
    const provenance = isProjectProvenance(input?.provenance) ? input.provenance : 'explicit'
    const evidence = normalizeMemoryEvidence(input?.evidence)
    const item: ProjectMemoryItem = {
      id: randomUUID(),
      kind,
      text,
      topic,
      provenance,
      status: 'active',
      evidence: evidence.length ? evidence : [makeEvidence('manual', '手工添加')],
      validUntil: input?.validUntil === undefined
        ? defaultProgressValidUntil(kind)
        : normalizeProjectValidUntil(input.validUntil),
      supersedes: null,
      confirmedByUser: true,
      revisions: [],
      createdAt: now,
      updatedAt: now,
    }
    this.write(root, [item, ...project.items], project.candidates, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  update(input: StoreMemoryUpdateInput): ProjectMemory {
    const root = this.requireRoot(input?.root)
    const id = textOrEmpty(input?.id).trim()
    if (!id) throw new Error('缺少记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const index = project.items.findIndex(item => item.id === id)
    if (index < 0) throw new Error('记忆不存在')
    const current = project.items[index]
    if (current.status === 'deleted') throw new Error('记忆已删除')
    if (current.status === 'superseded') throw new Error('记忆已被新条目替代')

    const kind = input.kind === undefined ? current.kind : this.requireKind(input.kind)
    const text = input.text === undefined ? current.text : this.requireText(input.text)
    const topic = input.topic === undefined ? current.topic : normalizeProjectTopic(input.topic)
    if (
      project.items.some(item =>
        item.id !== id
        && item.status !== 'deleted'
        && item.kind === kind
        && comparableText(item.text) === comparableText(text),
      )
    ) {
      throw new Error('已存在相同内容的记忆')
    }

    const now = new Date().toISOString()
    const validUntil = input.validUntil === undefined
      ? (current.status === 'expired' ? defaultProgressValidUntil(kind) : current.validUntil)
      : normalizeProjectValidUntil(input.validUntil)
    const next = project.items.slice()
    next[index] = {
      ...current,
      kind,
      text,
      topic,
      validUntil,
      status: current.status === 'expired' ? 'active' : current.status,
      // 用户编辑“模型推断”的条目，本身就是一次确认；但仍保留 provenance 供追溯。
      confirmedByUser: current.provenance === 'inferred' ? true : current.confirmedByUser,
      revisions: [revisionOf(current, current.updatedAt || now), ...current.revisions].slice(0, MAX_MEMORY_REVISIONS),
      updatedAt: now,
    }
    this.write(root, next, project.candidates, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  delete(projectRoot: unknown, id: unknown): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const itemId = textOrEmpty(id).trim()
    if (!itemId) throw new Error('缺少记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const index = project.items.findIndex(item => item.id === itemId)
    if (index < 0) throw new Error('记忆不存在')
    const current = project.items[index]
    if (current.status === 'deleted') throw new Error('记忆已删除')
    const next = project.items.slice()
    next[index] = {
      ...current,
      status: 'deleted',
      updatedAt: new Date().toISOString(),
    }
    this.write(root, next, project.candidates, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  addCandidates(
    projectRoot: unknown,
    rawCandidates: unknown,
    sourceSessionId: unknown = null,
  ): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    if (!Array.isArray(rawCandidates)) throw new Error('候选记忆格式不正确')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)

    const existingKeys = new Set(
      project.items
        .filter(item => item.status !== 'deleted')
        .map(item => `${item.kind}\u0000${comparableText(item.text)}`),
    )
    const pendingKeys = new Set(project.candidates.map(item => `${item.kind}\u0000${comparableText(item.text)}`))
    const source = textOrNull(sourceSessionId)
    const now = new Date().toISOString()
    const added: ProjectMemoryCandidate[] = []
    for (const raw of rawCandidates.slice(0, MAX_PROJECT_CANDIDATES)) {
      if (!isRecord(raw)) continue
      const kind = raw.kind
      const text = normalizeItemText(raw.text)
      if (!isProjectKind(kind) || !text) continue
      const evidence = normalizeMemoryEvidence(raw.evidence)
      // 没有证据的模型候选不进入审核列表：无法核对来源的记忆不值得占用户注意力。
      if (!evidence.length) continue
      const key = `${kind}\u0000${comparableText(text)}`
      if (existingKeys.has(key) || pendingKeys.has(key)) continue
      existingKeys.add(key)
      pendingKeys.add(key)
      added.push({
        id: randomUUID(),
        kind,
        text: text.slice(0, MAX_CANDIDATE_TEXT),
        topic: normalizeProjectTopic(raw.topic),
        reason: textOrEmpty(raw.reason).trim().slice(0, MAX_CANDIDATE_REASON),
        provenance: isProjectProvenance(raw.provenance) ? raw.provenance : 'inferred',
        evidence,
        validUntil: raw.validUntil === undefined
          ? defaultProgressValidUntil(kind)
          : normalizeProjectValidUntil(raw.validUntil),
        confirmedByUser: false,
        sourceSessionId: source,
        createdAt: now,
      })
    }
    if (!added.length) return project
    // 队列满时保留已有候选、明确报错，不能像以前那样 slice 掉最旧的候选：
    // 用户还没审核的内容被静默替换，等于模型替他做了取舍。
    if (project.candidates.length + added.length > MAX_PROJECT_CANDIDATES) {
      throw new Error(`待确认候选已满（最多 ${MAX_PROJECT_CANDIDATES} 条），请先处理现有候选`)
    }
    this.write(root, project.items, [...project.candidates, ...added], project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  /**
   * 自动写入：模型候选直接成为正式记忆，但仍保留会话证据、来源和未确认标记。
   * 自动流程没有用户在场，不能替用户做“替代旧结论”的决定，因此同主题冲突和
   * 重复内容一律跳过；这些候选不会污染现有记忆，留给以后人工处理。
   */
  addAutoItems(
    projectRoot: unknown,
    rawCandidates: unknown,
    sourceSessionId: unknown = null,
  ): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    if (!Array.isArray(rawCandidates)) throw new Error('候选记忆格式不正确')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)

    const visible = project.items.filter(item => item.status !== 'deleted')
    const existingKeys = new Set(
      visible.map(item => `${item.kind}\u0000${comparableText(item.text)}`),
    )
    const pendingKeys = new Set(project.candidates.map(item => `${item.kind}\u0000${comparableText(item.text)}`))
    const fallbackSessionId = textOrNull(sourceSessionId)
    const now = new Date().toISOString()
    const next = project.items.slice()
    let added = 0
    for (const raw of rawCandidates.slice(0, MAX_PROJECT_CANDIDATES)) {
      if (!isRecord(raw)) continue
      const kind = raw.kind
      const text = normalizeItemText(raw.text)
      if (!isProjectKind(kind) || !text) continue
      const evidence = normalizeMemoryEvidence(raw.evidence)
      // 自动写入也不能收无证据条目；来源是以后核对“为什么记这条”的唯一线索。
      if (!evidence.length) continue
      const capturedEvidence = fallbackSessionId
        ? evidence.map(item => (item.sessionId ? item : { ...item, sessionId: fallbackSessionId }))
        : evidence
      const key = `${kind}\u0000${comparableText(text)}`
      if (existingKeys.has(key) || pendingKeys.has(key)) continue
      const topic = normalizeProjectTopic(raw.topic)
      if (topic && visible.some(item =>
        item.status === 'active'
        && item.topic
        && item.topic.toLowerCase() === topic.toLowerCase(),
      )) continue
      const createdAt = now
      const item: ProjectMemoryItem = {
        id: randomUUID(),
        kind,
        text: text.slice(0, MAX_CANDIDATE_TEXT),
        topic,
        provenance: 'inferred',
        status: 'active',
        evidence: capturedEvidence,
        validUntil: raw.validUntil === undefined
          ? defaultProgressValidUntil(kind)
          : normalizeProjectValidUntil(raw.validUntil),
        supersedes: null,
        confirmedByUser: false,
        revisions: [],
        createdAt,
        updatedAt: createdAt,
      }
      next.unshift(item)
      visible.push(item)
      existingKeys.add(key)
      added += 1
    }
    if (!added) return project
    this.write(root, next, project.candidates, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  updateCandidate(input: StoreCandidateUpdateInput): ProjectMemory {
    const root = this.requireRoot(input?.root)
    const candidateId = textOrEmpty(input?.id).trim()
    if (!candidateId) throw new Error('缺少候选记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const candidate = project.candidates.find(item => item.id === candidateId)
    if (!candidate) throw new Error('候选记忆不存在')

    const kind = input.kind === undefined ? candidate.kind : this.requireKind(input.kind)
    const text = input.text === undefined ? candidate.text : this.requireText(input.text)
    if (text.length > MAX_CANDIDATE_TEXT) throw new Error(`候选记忆最多 ${MAX_CANDIDATE_TEXT} 字`)
    const topic = input.topic === undefined ? candidate.topic : normalizeProjectTopic(input.topic)
    if (kind === candidate.kind && text === candidate.text && topic === candidate.topic) return project

    // 编辑后的候选也要走正式记忆/其他候选的去重，否则用户改几个字就能绕过审核闸门。
    if (project.items.some(item =>
      item.status !== 'deleted'
      && item.kind === kind
      && comparableText(item.text) === comparableText(text),
    )) {
      throw new Error('已存在相同内容的记忆')
    }
    if (project.candidates.some(item =>
      item.id !== candidateId
      && item.kind === kind
      && comparableText(item.text) === comparableText(text),
    )) {
      throw new Error('已有相同内容的待确认候选')
    }

    const next = project.candidates.map(item => (
      item.id === candidateId ? { ...item, kind, text, topic } : item
    ))
    this.write(root, project.items, next, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  acceptCandidate(
    projectRoot: unknown,
    id: unknown,
    options: ProjectMemoryAcceptOptions = {},
  ): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const candidateId = textOrEmpty(id).trim()
    if (!candidateId) throw new Error('缺少候选记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const candidate = project.candidates.find(item => item.id === candidateId)
    if (!candidate) throw new Error('候选记忆不存在')
    if (project.items.some(item =>
      item.status !== 'deleted'
      && item.kind === candidate.kind
      && comparableText(item.text) === comparableText(candidate.text),
    )) {
      throw new Error('已存在相同内容的记忆')
    }
    const conflicts = candidate.topic
      ? project.items.filter(item =>
        item.status === 'active'
        && item.topic
        && item.topic.toLowerCase() === candidate.topic!.toLowerCase(),
      )
      : []
    if (conflicts.length && !options.supersede) {
      throw new Error(`主题「${candidate.topic}」已有记忆，请确认是否替代旧条`)
    }

    const now = new Date().toISOString()
    const supersededIds = new Set(conflicts.map(item => item.id))
    const items = project.items.map(item => (
      supersededIds.has(item.id)
        ? { ...item, status: 'superseded' as const, updatedAt: now }
        : item
    ))
    const item: ProjectMemoryItem = {
      id: randomUUID(),
      kind: candidate.kind,
      text: candidate.text,
      topic: candidate.topic,
      provenance: candidate.provenance,
      status: 'active',
      evidence: candidate.evidence,
      validUntil: candidate.validUntil,
      supersedes: conflicts[0]?.id ?? null,
      confirmedByUser: true,
      revisions: [],
      createdAt: now,
      updatedAt: now,
    }
    this.write(
      root,
      [item, ...items],
      project.candidates.filter(row => row.id !== candidateId),
      project.autoExtract,
      project.autoWrite,
    )
    return this.read(root)
  }

  dismissCandidate(projectRoot: unknown, id: unknown): ProjectMemory {
    const root = this.requireRoot(projectRoot)
    const candidateId = textOrEmpty(id).trim()
    if (!candidateId) throw new Error('缺少候选记忆 id')
    const project = this.read(root)
    if (project.error) throw new Error(project.error)
    const next = project.candidates.filter(item => item.id !== candidateId)
    if (next.length === project.candidates.length) throw new Error('候选记忆不存在')
    this.write(root, project.items, next, project.autoExtract, project.autoWrite)
    return this.read(root)
  }

  private requireRoot(value: unknown): string | null {
    if (this.global) return null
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

  private fileFor(root: string | null): string {
    if (this.global) return join(this.dir, 'global.json')
    if (!root) throw new Error('项目路径无效')
    return join(this.dir, `${projectMemoryKey(root)}.json`)
  }

  private write(
    root: string | null,
    items: ProjectMemoryItem[],
    candidates: ProjectMemoryCandidate[] = [],
    autoExtract = true,
    autoWrite = true,
  ): void {
    this.writeFile(this.fileFor(root), root, items, candidates, autoExtract, autoWrite)
  }

  private writeFile(
    file: string,
    root: string | null,
    items: ProjectMemoryItem[],
    candidates: ProjectMemoryCandidate[] = [],
    autoExtract = true,
    autoWrite = true,
    maintenance?: MaintenanceState,
    now = Date.now(),
  ): void {
    if (items.filter(item => item.status === 'active').length > MAX_PROJECT_ITEMS) {
      throw new Error(`${this.label}最多 ${MAX_PROJECT_ITEMS} 条活跃记忆`)
    }
    if (candidates.length > MAX_PROJECT_CANDIDATES) throw new Error('待确认候选已满')
    const ids = new Set<string>()
    for (const item of items) {
      if (!item.id || ids.has(item.id) || !isProjectStatus(item.status) || !isProjectKind(item.kind)) {
        throw new Error('记忆条目格式不正确或 ID 重复')
      }
      this.requireText(item.text)
      ids.add(item.id)
    }
    const projectId = root && !this.global ? projectMemoryKey(root) : null
    writeMemoryFile(file, { root, items, candidates, autoExtract, autoWrite, maintenance }, projectId, now)
  }
}
