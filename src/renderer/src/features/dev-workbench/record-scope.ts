import { pathKey } from './project-path'

function isUnder(path: string, base: string): boolean {
  const child = pathKey(path)
  const parent = pathKey(base)
  return child === parent || child.startsWith(`${parent}\\`)
}

/**
 * 开发记录的根目录：项目卡片显式选择项目时只看该项目；
 * 项目已不属于当前工作区时回退到工作区，避免读到别的树的记录。
 */
export function recordScopeFor(recordProject: string | null, root: string | null): string | null {
  return recordProject && root && isUnder(recordProject, root) ? recordProject : root
}