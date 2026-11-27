import { isAbsolute, relative, resolve, sep } from 'node:path'

const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const INVALID_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/

/**
 * 新建/重命名只接受单个文件名，不接受路径。
 *
 * Windows 的保留名、尾随点/空格和 .git 目录都不能直接落盘：
 * 这些名字在资源管理器里会变成另一个路径，或者直接破坏仓库。
 */
export function validateEntryName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error('名称不能为空')
  if (name === '.' || name === '..') throw new Error('名称不能是 . 或 ..')
  if (INVALID_NAME_CHARS.test(name)) throw new Error('名称不能包含 \\ / : * ? " < > |')
  if (name.length > 120) throw new Error('名称不能超过 120 个字符')
  if (/[. ]$/.test(name)) throw new Error('名称不能以点或空格结尾')
  if (RESERVED_NAME.test(name)) throw new Error('这是 Windows 保留名称')
  if (/^\.git$/i.test(name)) throw new Error('不能直接操作 .git 目录')
  return name
}

/** 目标必须落在根目录内；根自身也算在范围内。 */
export function isPathInside(root: string, target: string): boolean {
  const left = resolve(root)
  const right = resolve(target)
  const relation = relative(left, right)
  if (!relation) return true
  if (isAbsolute(relation)) return false
  return relation !== '..' && !relation.startsWith(`..${sep}`)
}

/** 文件树只做单层名；父目录从路径尾部截。 */
export function parentDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index > 0 ? path.slice(0, index) : path
}