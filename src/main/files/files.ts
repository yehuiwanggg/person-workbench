import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile as readFileBytes,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  FilePreviewResult,
  FileWriteResult,
  HexWindowResult,
  TextWindowResult,
} from '../../shared/file-preview'
import { MAX_TEXT_PREVIEW_BYTES } from '../../shared/file-preview'
import { LocalMediaServer } from '../media/local-media-server'
import {
  buildFilePreview,
  readHexWindowAt,
  type MediaRegistrar,
} from './file-preview'
import { readTextWindowAt } from './text-preview'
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

interface WindowInput extends EntryInput {
  start?: unknown
  count?: unknown
  offset?: unknown
  length?: unknown
}

type AllowedRootsProvider = () => Promise<readonly string[]> | readonly string[]
let getAllowedRoots: AllowedRootsProvider = () => []

function comparablePath(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 文件 IPC 的可信入口。主窗口一旦被导航到外部页面，preload 仍然在同一个
 * webContents 上可用；只校验 root 不够，还要确认调用来自应用自己的页面。
 */
function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const frameUrl = event.senderFrame?.url ?? ''
  if (!frameUrl) throw new Error('非法调用来源')
  const devUrl = process.env.ELECTRON_RENDERER_URL
  try {
    if (devUrl) {
      if (new URL(frameUrl).origin !== new URL(devUrl).origin) throw new Error('非法调用来源')
      return
    }
    if (!frameUrl.startsWith('file://')) throw new Error('非法调用来源')
  } catch {
    throw new Error('非法调用来源')
  }
}

async function rootOf(value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('工作区路径无效')
  const real = await realpath(path).catch(() => '')
  if (!real) throw new Error('工作区不存在')
  const info = await lstat(real)
  if (!info.isDirectory()) throw new Error('工作区不是文件夹')

  // root 必须等于开发工作台已登记的项目根；子目录仍由 existingInside 再校验。
  const roots = await Promise.resolve(getAllowedRoots()).catch(() => [])
  let allowed = false
  for (const item of roots) {
    const realRoot = await realpath(item).catch(() => '')
    if (realRoot && comparablePath(realRoot) === comparablePath(real)) {
      allowed = true
      break
    }
  }
  if (!allowed) throw new Error('工作区未登记')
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
 * 预览内容的嗅探/组装在 file-preview.ts；这里只做入口校验和媒体登记。
 */
async function readPreview(value: unknown, registerMedia: MediaRegistrar): Promise<FilePreviewResult> {
  const input = inputOf(value)
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  assertNotGitPath(root, target)
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  return buildFilePreview({
    target,
    name: basename(target),
    size: info.size,
    mtimeMs: info.mtimeMs,
    registerMedia,
  })
}

async function readTextWindow(value: unknown): Promise<TextWindowResult> {
  const input = inputOf(value) as WindowInput
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  assertNotGitPath(root, target)
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  return readTextWindowAt(target, info.size, info.mtimeMs, input.start, input.count)
}

async function readHexWindow(value: unknown): Promise<HexWindowResult> {
  const input = inputOf(value) as WindowInput
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  assertNotGitPath(root, target)
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  return readHexWindowAt(target, info.size, input.offset, input.length)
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

const FILE_IPC_CHANNELS = [
  'files:create',
  'files:mkdir',
  'files:rename',
  'files:trash',
  'files:reveal',
  'files:read',
  'files:read-text',
  'files:read-hex',
  'files:write',
] as const

/**
 * 注册文件 IPC，并启动仅供文件预览使用的本地媒体服务（视频/音频/PDF/大图流式加载）。
 * 返回清理函数：退出时移除 handler 并关掉媒体端口。
 */
export async function registerFilesIpc(
  provider: AllowedRootsProvider = () => [],
): Promise<() => Promise<void>> {
  getAllowedRoots = provider
  const media = new LocalMediaServer()
  // 媒体服务起不来不阻塞文件读写；流式预览会退回十六进制 + 外部打开。
  await media.start().catch(() => undefined)
  const registerMedia: MediaRegistrar = (filePath, mime) => media.register(filePath, mime)
  const handle = <T>(
    channel: string,
    run: (value: unknown) => Promise<T>,
  ): void => {
    ipcMain.handle(channel, (event, value: unknown) => {
      assertTrustedSender(event)
      return run(value)
    })
  }
  handle('files:create', (value) => createEntry(value, false))
  handle('files:mkdir', (value) => createEntry(value, true))
  handle('files:rename', (value) => renameEntry(value))
  handle('files:trash', (value) => trashEntry(value))
  handle('files:reveal', (value) => revealEntry(value))
  handle('files:read', (value) => readPreview(value, registerMedia))
  handle('files:read-text', (value) => readTextWindow(value))
  handle('files:read-hex', (value) => readHexWindow(value))
  handle('files:write', (value) => writePreview(value))
  return async () => {
    for (const channel of FILE_IPC_CHANNELS) ipcMain.removeHandler(channel)
    await media.close().catch(() => undefined)
  }
}
