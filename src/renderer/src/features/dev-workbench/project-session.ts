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
