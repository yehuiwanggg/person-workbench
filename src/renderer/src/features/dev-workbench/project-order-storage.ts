import { pathKey } from './project-path'
import { sanitizeProjectOrder } from './project-order'

const PROJECT_ORDER_STORAGE_PREFIX = 'person-workbench.dev-project-order:'

/** 每个工作区独立一份顺序；root 为空时不保存。 */
export function projectOrderStorageKey(root: string | null): string | null {
  if (!root || !root.trim()) return null
  return `${PROJECT_ORDER_STORAGE_PREFIX}${pathKey(root)}`
}

export function readProjectOrder(root: string | null): string[] {
  const key = projectOrderStorageKey(root)
  if (!key) return []
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    return sanitizeProjectOrder(JSON.parse(raw) as unknown)
  } catch {
    return []
  }
}

export function saveProjectOrder(root: string | null, paths: readonly string[]): void {
  const key = projectOrderStorageKey(root)
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify(sanitizeProjectOrder(paths)))
  } catch {
    // localStorage 不可用（配额/隐私模式）时只保留本次会话内的顺序，不影响拖动。
  }
}
