import { pathKey } from './project-path'

export function reuseWorkspaceSessionRequest(
  pending: Map<string, Promise<string | null>>,
  port: number,
  root: string,
  request: () => Promise<string | null>,
): Promise<string | null> {
  const key = `${port}:${pathKey(root)}`
  const existing = pending.get(key)
  if (existing) return existing

  const current = request().finally(() => pending.delete(key))
  pending.set(key, current)
  return current
}
