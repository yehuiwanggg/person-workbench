import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isPathInside } from '../files/file-path'

/**
 * “用默认程序打开”只允许当前工作区里的文件。
 *
 * 渲染层传来的路径不能直接信：realpath 同时解析符号链接，防止工作区内的
 * 链接指向工作区外；根目录和目标都解析后再比较，否则 .. 和 junction
 * 都能绕过前缀检查。
 */
export async function resolveOpenTarget(value: unknown, rootValue: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  const root = typeof rootValue === 'string' ? rootValue.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('路径无效')
  if (!root || !isAbsolute(root)) throw new Error('工作区路径无效')
  const [realRoot, realTarget] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(path).catch(() => null),
  ])
  if (!realRoot || !realTarget) throw new Error('路径不存在')
  if (!isPathInside(realRoot, realTarget)) throw new Error('只能打开当前工作区内的文件')
  const info = await stat(realTarget).catch(() => null)
  if (!info?.isFile()) throw new Error('只能打开文件')
  return realTarget
}

/**
 * 在资源管理器里打开目录（例如设计工作台的「打开目录」）。
 * 校验规则和打开文件一致：realpath 之后再比较，避免链接/.. 把目标带到工作区外；
 * 这里只接受目录，传文件进来会直接报错而不是静默打开。
 */
export async function resolveFolderTarget(value: unknown, rootValue: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  const root = typeof rootValue === 'string' ? rootValue.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('路径无效')
  if (!root || !isAbsolute(root)) throw new Error('工作区路径无效')
  const [realRoot, realTarget] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(path).catch(() => null),
  ])
  if (!realRoot || !realTarget) throw new Error('路径不存在')
  if (!isPathInside(realRoot, realTarget)) throw new Error('只能打开当前工作区内的目录')
  const info = await stat(realTarget).catch(() => null)
  if (!info?.isDirectory()) throw new Error('只能打开目录')
  return realTarget
}