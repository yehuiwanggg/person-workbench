import { samePath } from './project-path'

export function restoreWorkspaceTarget(
  root: string,
  current: string | null,
  preferred: string | undefined,
  stored: string | null,
  openPaths: readonly string[],
): string {
  const isOpen = (path: string | null): boolean => openPaths.some((item) => samePath(item, path))
  if (current && (isOpen(current) || samePath(current, preferred) || samePath(current, root))) return current
  if (stored && isOpen(stored)) return stored
  return openPaths[0] ?? preferred ?? root
}
