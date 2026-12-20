import type { ProjectMemoryItem } from '../../../shared/workbench'
import { normalizeProjectRoot, type ProjectMemoryStore } from '../project-memory'
import { consolidate, type Extraction, type MemoryTarget } from './consolidation'
import { MemoryFeedback, scopeId } from './feedback'
import { MemoryScheduler } from './scheduler'
import { recordExposure, recordUse } from './usage'

function summaries(targets: MemoryTarget[], feedback: MemoryFeedback, review: boolean) {
  const entries = targets.flatMap(t => t.snapshot.items
    .filter(item => item.status === 'active' || item.learning?.rating === 1 && item.status === 'archived')
    .map(item => ({ item, scope: t.scope })))
  const recent = (item: ProjectMemoryItem): string => item.learning?.ratedAt || item.updatedAt
  const priority = [...entries].filter(e => e.item.learning?.lastInjectedAt)
    .sort((a, b) => b.item.learning!.lastInjectedAt!.localeCompare(a.item.learning!.lastInjectedAt!)).slice(0, 10)
  const rated = entries.filter(e => e.item.learning?.rating).sort((a, b) => recent(b.item).localeCompare(recent(a.item))).slice(0, 8)
  const recentFirst = entries.sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt))
  // 每周分批复查旧记忆，同时保留近期使用和已评分条目。
  const offset = entries.length ? Math.floor(Date.now() / 604_800_000) * 37 % entries.length : 0
  const rotated = review ? [...recentFirst.slice(offset), ...recentFirst.slice(0, offset)] : recentFirst
  const unique = new Set([...priority, ...rated, ...recentFirst.slice(0, 5), ...rotated])
  return [...unique].slice(0, 60).map(({ item, scope }) => ({
    id: item.id, kind: item.kind, topic: item.topic, text: item.text.slice(0, 500), scope,
    rating: item.learning?.rating ?? null,
    sharedPreference: scope === 'project' && item.kind === 'rule' && feedback.supportedAcrossProjects(item.text),
  }))
}

export class MemoryAutomation {
  readonly scheduler: MemoryScheduler
  readonly feedback: MemoryFeedback
  private readonly checked = new Map<string, number>()
  private readonly controller = new AbortController()
  private readonly timer: NodeJS.Timeout
  private active: string | null = null
  private queue = Promise.resolve()

  constructor(
    dir: string,
    private readonly global: ProjectMemoryStore,
    private readonly project: ProjectMemoryStore,
    private readonly port: () => number | null,
    private readonly changed: (root: string | null) => void,
  ) {
    this.feedback = new MemoryFeedback(dir)
    this.scheduler = new MemoryScheduler((root, id) => {
      // 不同会话共享全局库，串行整理才能让下一批看到上批的新结论。
      const job = this.queue.then(() => this.controller.signal.aborted ? false : this.extract(root, id))
      this.queue = job.then(() => undefined, () => undefined)
      return job
    })
    this.timer = setInterval(() => this.maintain(this.active), 60 * 60_000)
    this.timer.unref()
  }

  activate(root: string | null): void {
    this.active = root
    this.scheduler.register(root)
    this.maintain(root)
  }

  /**
   * 登记独立工作台（设计、视频等）的项目根：自动提炼按会话 cwd 找到自己的项目，
   * 同时把该项目记忆快照推给插件用于注入。
   */
  registerRoots(roots: Iterable<string>): void {
    for (const raw of roots) {
      const root = normalizeProjectRoot(raw)
      if (!root) continue
      this.scheduler.register(root)
      this.maintain(root)
      this.changed(root)
    }
  }

  private maintain(root: string | null): void {
    for (const key of root ? [null, root] : [null]) {
      const now = Date.now()
      if (now - (this.checked.get(scopeId(key)) ?? 0) < 86_400_000) continue
      const store = key ? this.project : this.global
      try {
        const memory = store.read(key)
        if (!memory.available) continue
        this.feedback.sync(key, memory.items)
        this.checked.set(scopeId(key), now)
        if (store.maintain(key, now).changed) this.changed(key)
      } catch {
        // 文件占用或损坏时保留原始数据，下次空闲再尝试。
        this.checked.delete(scopeId(key))
      }
    }
  }

  recordInjection(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return
    const { root, globalIds, projectIds, at } = payload as Record<string, unknown>
    if (typeof at !== 'number' || !Number.isFinite(at) || Math.abs(Date.now() - at) > 300_000) return
    recordExposure(this.global, null, globalIds, at)
    const project = normalizeProjectRoot(root)
    if (project && this.scheduler.resolve(project, this.active) === project) {
      recordExposure(this.project, project, projectIds, at)
    }
  }

  private async extract(root: string | null, sessionId: string): Promise<boolean> {
    const targets: MemoryTarget[] = []
    if (root) targets.push({ root, scope: 'project', store: this.project, snapshot: this.project.read(root) })
    targets.push({ root: null, scope: 'global', store: this.global, snapshot: this.global.read(null) })
    const enabled = targets.filter(t => t.snapshot.available && t.snapshot.autoExtract)
    if (!enabled.length) return false
    const port = this.port()
    if (!port) throw new Error('引擎尚未就绪')
    const scope = enabled.length === 2 ? 'both' : enabled[0].scope
    const key = `${scopeId(root)}/${sessionId.replace(/^session-/, '')}`
    const due = this.feedback.due(scopeId(root))
    const existing = summaries(enabled, this.feedback, due)
    const review = existing.length >= 2 && due
    const cursor = this.feedback.cursor(key)
    const response = await fetch(`http://127.0.0.1:${port}/dsh-dev-workbench/memory/extract`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        auto: true, scope, root: root ?? undefined, sessionId, existing, review, cursor,
        preferences: this.feedback.preferences(enabled.map(t => t.root)),
      }),
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(95_000)]),
    })
    if (!response.ok) throw new Error(`记忆整理失败 HTTP ${response.status}`)
    const result = await response.json() as Extraction
    if (this.controller.signal.aborted || typeof result.sessionId !== 'string' ||
      result.sessionId.replace(/^session-/, '') !== sessionId.replace(/^session-/, '') || !Array.isArray(result.candidates)) return false
    const repeated = !!cursor && cursor === result.cursor
    if (repeated && !review) return false
    if (repeated) {
      // 周期复查可以合并存量记录，但不能重放同一批对话或重复计分。
      result.candidates = result.candidates.filter(row => !!row && typeof row === 'object' && 'sourceId' in row)
      result.usedIds = []
      result.correctedIds = []
    }
    const allowed = enabled.filter(t => t.store.read(t.root).autoExtract)
    if (allowed.length !== enabled.length) return false
    for (const target of allowed) recordUse(target, result)
    consolidate(allowed, result, this.feedback, root, review)
    this.feedback.advance(key, result.cursor, review ? scopeId(root) : undefined)
    if (result.candidates.length || result.usedIds?.length || result.correctedIds?.length) {
      for (const target of allowed) this.feedback.sync(target.root, target.store.read(target.root).items)
      this.changed(root)
    }
    return result.hasMore === true && !!result.cursor
  }

  dispose(): void {
    clearInterval(this.timer)
    this.scheduler.dispose()
    this.controller.abort()
  }
}
