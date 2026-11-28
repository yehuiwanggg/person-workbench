import { ipcMain, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile as readFileBytes, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { FilePreviewResult, FileWriteResult } from '../shared/file-preview'
import { imageMimeFor, MAX_TEXT_PREVIEW_BYTES, previewKindFor } from '../shared/file-preview'
import { isPathInside, validateEntryName } from './file-path'
import { decodeTextFile, encodeTextFile, textBufferVersion } from './text-file'

interface EntryInput {
  root?: unknown
  parent?: unknown
  path?: unknown
  name?: unknown
}

interface WriteInput extends EntryInput {
  text?: unknown
  expectedVersion?: unknown
  force?: unknown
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

/** 路径中任意一段是 .git 都拒绝，避免从子文件绕过目录检查。 */
function assertNotGitPath(root: string, target: string): void {
  const parts = relative(root, target).split(sep)
  if (parts.some((part) => part.toLowerCase() === '.git')) throw new Error('不能修改 .git 目录')
}

async function renameEntry(value: unknown): Promise<string> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const source = await existingInside(root, input.path)
  if (source === root) throw new Error('不能重命名工作区根目录')
  assertNotGitPath(root, source)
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
  assertNotGitPath(root, target)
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
  assertNotGitPath(root, target)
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
  const decoded = decodeTextFile(bytes)
  const clipped = bytes.byteLength > MAX_TEXT_PREVIEW_BYTES
  return {
    ...base,
    kind: 'text',
    text: clipped ? decoded.text.slice(0, MAX_TEXT_PREVIEW_BYTES) : decoded.text,
    version: textBufferVersion(bytes),
    lineEnding: decoded.lineEnding,
    bom: decoded.bom,
    editable: decoded.editable,
    ...(clipped ? { reason: '文件较大，仅显示前 512 KB' } : {}),
  }
}

/**
 * 保存文本文件。expectedVersion 是打开时看到的字节 hash：
 * 磁盘被其他程序改过就先冲突返回，不能在用户不知情时覆盖。
 * 写入走同目录临时文件 + rename，避免写到一半留下半截文件。
 */
async function writePreview(value: unknown): Promise<FileWriteResult> {
  const input = inputOf(value) as WriteInput
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  if (target === root) throw new Error('不能把工作区根目录当文件保存')
  assertNotGitPath(root, target)

  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能保存普通文件')
  if (typeof input.text !== 'string') throw new Error('文件内容无效')
  if (input.text.length > MAX_TEXT_PREVIEW_BYTES) throw new Error('文件超过编辑大小限制')

  const expectedVersion = typeof input.expectedVersion === 'string' ? input.expectedVersion.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(expectedVersion)) throw new Error('文件版本无效')

  const bytes = await readFileBytes(target)
  if (bytes.byteLength > MAX_TEXT_PREVIEW_BYTES) throw new Error('文件超过编辑大小限制')
  const decoded = decodeTextFile(bytes)
  if (!decoded.editable) throw new Error('文件不是有效 UTF-8，只能查看')

  const currentVersion = textBufferVersion(bytes)
  if (input.force !== true && currentVersion !== expectedVersion) {
    return { ok: false, conflict: true, currentVersion }
  }

  const encoded = encodeTextFile(input.text, { lineEnding: decoded.lineEnding, bom: decoded.bom })
  if (encoded.byteLength > MAX_TEXT_PREVIEW_BYTES) throw new Error('保存后文件超过编辑大小限制')

  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
  try {
    await writeFile(temp, encoded, { mode: info.mode & 0o777 })
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }

  return {
    ok: true,
    path: target,
    size: encoded.byteLength,
    version: textBufferVersion(encoded),
    lineEnding: decoded.lineEnding,
    bom: decoded.bom,
  }
}

export function registerFilesIpc(): void {
  ipcMain.handle('files:create', (_event, value: unknown) => createEntry(value, false))
  ipcMain.handle('files:mkdir', (_event, value: unknown) => createEntry(value, true))
  ipcMain.handle('files:rename', (_event, value: unknown) => renameEntry(value))
  ipcMain.handle('files:trash', (_event, value: unknown) => trashEntry(value))
  ipcMain.handle('files:reveal', (_event, value: unknown) => revealEntry(value))
  ipcMain.handle('files:read', (_event, value: unknown) => readPreview(value))
  ipcMain.handle('files:write', (_event, value: unknown) => writePreview(value))
}