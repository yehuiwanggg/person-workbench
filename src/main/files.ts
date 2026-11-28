import { ipcMain, shell } from 'electron'
import { lstat, mkdir, readFile as readFileBytes, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { FilePreviewResult } from '../shared/file-preview'
import { imageMimeFor, MAX_TEXT_PREVIEW_BYTES, previewKindFor } from '../shared/file-preview'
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

/**
 * 只读预览：路径必须落在工作区内，且不允许把 .git 里的凭据/配置带出来。
 * 文本按 UTF-8 解码；二进制与超限文件只返回类型，由界面引导用默认程序打开。
 */
async function readPreview(value: unknown): Promise<FilePreviewResult> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  const relativePath = relative(root, target)
  if (relativePath.split(sep).some((part) => part.toLowerCase() === '.git')) {
    throw new Error('不能预览 .git 目录里的文件')
  }
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  const name = basename(target)
  const size = info.size
  const kind = previewKindFor(name, size)
  const base = { path: target, name, size }

  if (kind === 'too-large') {
    return { ...base, kind, reason: '文件超过预览大小限制' }
  }
  if (kind === 'unsupported') {
    return { ...base, kind, reason: '暂不支持这种文件类型' }
  }
  if (kind === 'image') {
    const bytes = await readFileBytes(target)
    const mime = imageMimeFor(name) ?? 'application/octet-stream'
    return {
      ...base,
      kind,
      mime,
      dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
    }
  }

  const bytes = await readFileBytes(target)
  // 扩展名像文本但内容含 NUL，通常是伪装成文本的二进制，不能直接塞进 <pre>。
  if (bytes.includes(0)) {
    return { ...base, kind: 'binary', reason: '文件包含二进制内容' }
  }
  const text = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const clipped = bytes.byteLength > MAX_TEXT_PREVIEW_BYTES
  return {
    ...base,
    kind: 'text',
    text: clipped ? text.slice(0, MAX_TEXT_PREVIEW_BYTES) : text,
    ...(clipped ? { reason: '文件较大，仅显示前 512 KB' } : {}),
  }
}

export function registerFilesIpc(): void {
  ipcMain.handle('files:create', (_event, value: unknown) => createEntry(value, false))
  ipcMain.handle('files:mkdir', (_event, value: unknown) => createEntry(value, true))
  ipcMain.handle('files:rename', (_event, value: unknown) => renameEntry(value))
  ipcMain.handle('files:trash', (_event, value: unknown) => trashEntry(value))
  ipcMain.handle('files:reveal', (_event, value: unknown) => revealEntry(value))
  ipcMain.handle('files:read', (_event, value: unknown) => readPreview(value))
}