import { ipcMain, shell } from 'electron'
import { lstat, mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isPathInside, validateEntryName } from './file-path'

interface EntryInput {
  root?: unknown
  parent?: unknown
  path?: unknown
  name?: unknown
}

async function rootOf(value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('工作区路径无效')
  const real = await realpath(path).catch(() => '')
  if (!real) throw new Error('工作区不存在')
  const info = await lstat(real)
  if (!info.isDirectory()) throw new Error('工作区不是文件夹')
  return real
}

async function existingInside(root: string, value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('路径无效')
  const real = await realpath(path).catch(() => '')
  if (!real) throw new Error('文件或文件夹不存在')
  if (!isPathInside(root, real)) throw new Error('目标不在当前工作区内')
  return real
}

async function parentInside(root: string, value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('父目录无效')
  const real = await realpath(path).catch(() => '')
  if (!real) throw new Error('父目录不存在')
  if (!isPathInside(root, real)) throw new Error('父目录不在当前工作区内')
  const info = await lstat(real)
  if (!info.isDirectory()) throw new Error('父路径不是文件夹')
  return real
}

async function assertAbsent(path: string): Promise<void> {
  const info = await lstat(path).catch(() => null)
  if (info) throw new Error('同名文件或文件夹已存在')
}

function inputOf(value: unknown): EntryInput {
  return (value ?? {}) as EntryInput
}

async function createEntry(value: unknown, directory: boolean): Promise<string> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const parent = await parentInside(root, input.parent)
  const name = validateEntryName(input.name)
  const target = join(parent, name)
  if (!isPathInside(root, target)) throw new Error('目标不在当前工作区内')
  await assertAbsent(target)
  if (directory) await mkdir(target)
  else await writeFile(target, '', { flag: 'wx' })
  return target
}

async function assertNotGit(path: string): Promise<void> {
  if (basename(path).toLowerCase() === '.git') throw new Error('不能修改 .git 目录')
}

async function renameEntry(value: unknown): Promise<string> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const source = await existingInside(root, input.path)
  if (source === root) throw new Error('不能重命名工作区根目录')
  await assertNotGit(source)
  const name = validateEntryName(input.name)
  const target = join(dirname(source), name)
  if (!isPathInside(root, target)) throw new Error('目标不在当前工作区内')
  if (target === source) return source
  await assertAbsent(target)
  await rename(source, target)
  return target
}

async function trashEntry(value: unknown): Promise<void> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  if (target === root) throw new Error('不能删除工作区根目录')
  await assertNotGit(target)
  // 删除进回收站而不是 rm：文件树是通用入口，误点不能不可恢复。
  await shell.trashItem(target)
}

async function revealEntry(value: unknown): Promise<void> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  shell.showItemInFolder(target)
}

export function registerFilesIpc(): void {
  ipcMain.handle('files:create', (_event, value: unknown) => createEntry(value, false))
  ipcMain.handle('files:mkdir', (_event, value: unknown) => createEntry(value, true))
  ipcMain.handle('files:rename', (_event, value: unknown) => renameEntry(value))
  ipcMain.handle('files:trash', (_event, value: unknown) => trashEntry(value))
  ipcMain.handle('files:reveal', (_event, value: unknown) => revealEntry(value))
}