// 会话中心列表缓存：把冷会话（已落盘、当前不活跃）的标题与摘要按会话 id 缓存到
// dev-workbench/session-cache.json。DSH 冷会话日志不可变，只有重新激活的活跃会话才
// 需要重新读取；这样再次打开会话中心不需要把全部历史日志解压一遍。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHome } from './workbench/common.js'

const CACHE_VERSION = 1
const DEFAULT_MAX_ENTRIES = 2000

function normalizeEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entry = {}
  if (typeof value.title === 'string') entry.title = value.title
  if (Number.isFinite(value.updatedAt)) entry.updatedAt = value.updatedAt
  if (typeof value.summary === 'string') entry.summary = value.summary
  return Object.keys(entry).length > 0 ? entry : null
}

export class SessionListCache {
  /**
   * @param {{ file?: string | null, maxEntries?: number }} [options]
   *   file 省略时使用 DSH_HOME/dev-workbench/session-cache.json；传 null 表示只做内存缓存（测试用）。
   */
  constructor(options = {}) {
    this.file = options.file === undefined
      ? join(dshHome(), 'dev-workbench', 'session-cache.json')
      : options.file
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    this.entries = new Map()
    this.loaded = false
    this.loading = null
    this.writeChain = Promise.resolve()
    this.dirty = false
  }

  async ensureLoaded() {
    if (this.loaded) return
    if (!this.loading) {
      this.loading = this.loadFromDisk().finally(() => {
        this.loading = null
      })
    }
    await this.loading
  }

  async loadFromDisk() {
    if (this.file) {
      try {
        const raw = await readFile(this.file, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed && parsed.version === CACHE_VERSION && parsed.entries && typeof parsed.entries === 'object') {
          for (const [id, value] of Object.entries(parsed.entries)) {
            if (typeof id !== 'string' || !id) continue
            const entry = normalizeEntry(value)
            if (entry) this.entries.set(id, entry)
          }
        }
      } catch {
        // 文件不存在、损坏或格式过期都从空缓存开始，不影响会话列表本身。
        this.entries.clear()
      }
    }
    this.loaded = true
  }

  /** 有标题缓存时返回 { title, updatedAt }；没有则返回 null（标题还没读过）。 */
  titleOf(id) {
    const entry = this.entries.get(id)
    if (!entry || typeof entry.title !== 'string') return null
    return { title: entry.title, updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0 }
  }

  /** 有摘要缓存时返回 { summary, updatedAt }；没有则返回 null。 */
  summaryOf(id) {
    const entry = this.entries.get(id)
    if (!entry || typeof entry.summary !== 'string') return null
    return { summary: entry.summary, updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0 }
  }

  async setTitles(items) {
    await this.ensureLoaded()
    let changed = false
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string') continue
      const entry = this.entries.get(item.id) ?? {}
      entry.title = item.title
      if (Number.isFinite(item.updatedAt) && item.updatedAt > 0) {
        entry.updatedAt = Math.max(Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0, item.updatedAt)
      }
      this.touch(item.id, entry)
      changed = true
    }
    if (changed) await this.save()
  }

  async setSummaries(items) {
    await this.ensureLoaded()
    let changed = false
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item.id !== 'string' || !item.id || typeof item.summary !== 'string') continue
      const entry = this.entries.get(item.id) ?? {}
      entry.summary = item.summary
      if (Number.isFinite(item.updatedAt) && item.updatedAt > 0) {
        entry.updatedAt = Math.max(Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0, item.updatedAt)
      }
      this.touch(item.id, entry)
      changed = true
    }
    if (changed) await this.save()
  }

  touch(id, entry) {
    // 重新插入让 Map 的插入顺序保持“最近使用在后”，超限时优先淘汰最久未更新的。
    this.entries.delete(id)
    this.entries.set(id, entry)
    this.trim()
  }

  /** 会话产生新事件后旧标题/摘要可能过期，删掉缓存并在后台落盘。 */
  invalidate(id) {
    if (typeof id !== 'string' || !id) return
    if (!this.entries.delete(id)) return
    this.dirty = true
    void this.save()
  }

  trim() {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  async save() {
    if (!this.file) return
    this.dirty = true
    // 串行写盘，避免两个请求的 rename 互相覆盖；每次写当前完整快照。
    this.writeChain = this.writeChain.then(async () => {
      if (!this.dirty) return
      this.dirty = false
      const payload = JSON.stringify({
        version: CACHE_VERSION,
        entries: Object.fromEntries(this.entries),
      })
      const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`
      try {
        await mkdir(dirname(this.file), { recursive: true })
        await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
        await rename(temp, this.file)
      } catch {
        // 缓存写失败不影响本次响应；下次更新会再尝试。
        this.dirty = true
      }
    })
    await this.writeChain
  }

  async flush() {
    await this.writeChain
  }
}
