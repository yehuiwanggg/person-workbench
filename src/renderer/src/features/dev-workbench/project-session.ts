import { pathKey } from './project-path'

// v2 的映射指向已登记的 workspace 会话。
const STORAGE_KEY = 'person-workbench.dev-sessions.v2'
const fallback = new Map<string, string>()

function readBindings(): Record<string, unknown> {
  const raw = localStorage.getItem(STORAGE_KEY)
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

export function devSessionForRoot(root: string): string | null {
  const key = pathKey(root)
  try {
    const value = readBindings()[key]
    return fallback.get(key) ?? (typeof value === 'string' && value ? value : null)
  } catch {
    return fallback.get(key) ?? null
  }
}

export function setDevSessionForRoot(root: string, sessionId: string): void {
  const key = pathKey(root)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readBindings(), [key]: sessionId }))
    fallback.delete(key)
  } catch {
    fallback.set(key, sessionId)
  }
}

/**
 * 解除某个目录与会话的绑定。
 * 典型场景：删除视频项目后，映射里不该再留着指向已消失目录的记录。
 */
export function clearDevSessionForRoot(root: string): void {
  const key = pathKey(root)
  try {
    const bindings = readBindings()
    if (!(key in bindings)) return
    delete bindings[key]
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings))
  } catch {
    // 读不到或写不进 localStorage 时至少清掉内存兜底。
  }
  fallback.delete(key)
}

/**
 * 清理某个目录下已经不存在的项目映射。
 *
 * 只处理 prefix 下面的键：删过视频项目（或手工删了目录）后，映射里会留下指向
 * 不存在目录的记录；同名目录再建出来时会误用旧会话。
 */
export function pruneDevSessionsUnder(prefix: string, validRoots: Iterable<string>): number {
  const normalized = pathKey(prefix)
  const valid = new Set([...validRoots].map((root) => pathKey(root)))
  let removed = 0
  try {
    const bindings = readBindings()
    let changed = false
    for (const key of Object.keys(bindings)) {
      const lower = key.toLowerCase()
      // 目录边界：prefix 是 projects 时不能把 projects-old 也当成它的子目录。
      if (lower !== normalized && !lower.startsWith(`${normalized}\\`)) continue
      if (lower === normalized) continue
      if (valid.has(lower)) continue
      delete bindings[key]
      removed += 1
      changed = true
    }
    if (changed) localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings))
  } catch {
    // localStorage 不可用时跳过，只是少了清理。
  }
  for (const key of [...fallback.keys()]) {
    const lower = key.toLowerCase()
    if ((lower !== normalized && !lower.startsWith(`${normalized}\\`)) || lower === normalized || valid.has(lower)) continue
    fallback.delete(key)
    removed += 1
  }
  return removed
}

/** 列出当前全部开发目录与会话映射，用于会话中心归属和旧数据兼容。 */
export function listDevSessionBindings(): Array<[root: string, sessionId: string]> {
  const result: Array<[string, string]> = []
  const seen = new Set<string>()
  try {
    for (const [key, value] of Object.entries(readBindings())) {
      if (typeof value !== 'string' || !value) continue
      seen.add(key)
      result.push([key, fallback.get(key) ?? value])
    }
  } catch {
    // 读不到 localStorage 时退回内存兜底。
  }
  for (const [key, value] of fallback) {
    if (!seen.has(key)) result.push([key, value])
  }
  return result
}
