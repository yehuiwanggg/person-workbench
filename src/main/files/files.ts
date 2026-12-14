import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  open,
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
  PreviewEncoding,
  TextWindowResult,
} from '../../shared/file-preview'
import {
  MAX_HEX_WINDOW_BYTES,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  MAX_TEXT_WINDOW_LINES,
} from '../../shared/file-preview'
import { isPathInside, validateEntryName } from './file-path'
import { sniffFile } from './file-sniff'
import { buildLineIndex, readLineWindow, type LineIndex } from './text-index'
import { decodeTextFile, detectLineEnding, encodeTextFile, normalizeLineEndings, textBufferVersion } from './text-file'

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

const HEAD_BYTES = 16 * 1024
const TEXT_CACHE_LIMIT = 3
// 大文本索引需要整份读入内存；超过这个体积改为十六进制/外部打开，
// 避免一个超大日志把主进程内存顶满。
const MAX_TEXT_INDEX_BYTES = 64 * 1024 * 1024
// 小文本超过这个行数仍走窗口预览，不把整份文本交给高亮器。
const MAX_INLINE_TEXT_LINES = 4000

interface CachedText {
  bytes: Buffer
  index: LineIndex
}

// 大文件只缓存最近 3 个：索引和原始字节都留在主进程，渲染层只拿行窗口。
const textCache = new Map<string, CachedText>()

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

async function readSlice(target: string, offset: number, length: number, total: number): Promise<Buffer> {
  const start = Math.max(0, Math.min(offset, total))
  const size = Math.max(0, Math.min(length, total - start))
  if (size === 0) return Buffer.alloc(0)
  const handle = await open(target, 'r')
  try {
    const buffer = Buffer.alloc(size)
    let read = 0
    while (read < size) {
      const result = await handle.read(buffer, read, size - read, start + read)
      if (result.bytesRead === 0) break
      read += result.bytesRead
    }
    return buffer.subarray(0, read)
  } finally {
    await handle.close()
  }
}

async function hexWindow(target: string, total: number, offset: number, length: number): Promise<HexWindowResult> {
  const start = Math.max(0, Math.min(offset, total))
  const size = Math.max(0, Math.min(length, MAX_HEX_WINDOW_BYTES, total - start))
  const bytes = await readSlice(target, start, size, total)
  return { offset: start, total, dataBase64: bytes.toString('base64') }
}

function decodeSmallText(
  bytes: Buffer,
  encoding: PreviewEncoding,
): { text: string; lineEnding: 'lf' | 'crlf'; bom: boolean; editable: boolean } {
  if (encoding === 'utf8' || encoding === 'utf8-bom') {
    return decodeTextFile(bytes)
  }
  if (encoding === 'gbk') {
    const text = new TextDecoder('gbk').decode(bytes)
    return { text: normalizeLineEndings(text), lineEnding: detectLineEnding(bytes), bom: false, editable: false }
  }
  const text = new TextDecoder(encoding === 'utf16be' ? 'utf-16be' : 'utf-16le').decode(bytes)
  return { text: normalizeLineEndings(text), lineEnding: detectLineEnding(bytes), bom: true, editable: false }
}

async function loadTextEntry(target: string, size: number, mtimeMs: number): Promise<CachedText> {
  const key = `${target}\0${size}\0${mtimeMs}`
  const cached = textCache.get(key)
  if (cached) {
    // Map 的插入顺序就是 LRU 顺序；命中后挪到末尾。
    textCache.delete(key)
    textCache.set(key, cached)
    return cached
  }
  const bytes = await readFileBytes(target)
  const head = bytes.subarray(0, Math.min(bytes.length, HEAD_BYTES))
  const sniffed = sniffFile(head)
  if (sniffed.kind !== 'text') throw new Error('文件不是文本')
  const index = buildLineIndex(bytes, sniffed.encoding)
  const entry = { bytes, index }
  textCache.set(key, entry)
  while (textCache.size > TEXT_CACHE_LIMIT) {
    const oldest = textCache.keys().next().value
    if (oldest === undefined) break
    textCache.delete(oldest)
  }
  return entry
}

/**
 * 只读预览：路径必须落在工作区内，且不允许把 .git 里的凭据/配置带出来。
 * 能否预览由内容嗅探决定；文本/图片/二进制都会返回结果，具体展示交给面板。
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
  const head = await readSlice(target, 0, Math.min(HEAD_BYTES, size), size)
  const sniffed = sniffFile(head)
  const base = { path: target, name, size, encoding: sniffed.encoding }

  if (sniffed.kind === 'image') {
    if (size > MAX_IMAGE_PREVIEW_BYTES) {
      return {
        ...base,
        kind: 'binary',
        mime: sniffed.mime,
        version: `${size}:${Math.trunc(info.mtimeMs)}`,
        hexWindow: await hexWindow(target, size, 0, MAX_HEX_WINDOW_BYTES),
        reason: '图片超过 10MB，可用默认程序打开',
      }
    }
    const bytes = await readFileBytes(target)
    return {
      ...base,
      kind: 'image',
      mime: sniffed.mime,
      dataUrl: `data:${sniffed.mime ?? 'application/octet-stream'};base64,${bytes.toString('base64')}`,
    }
  }

  if (sniffed.kind === 'binary') {
    return {
      ...base,
      kind: 'binary',
      version: `${size}:${Math.trunc(info.mtimeMs)}`,
      hexWindow: await hexWindow(target, size, 0, MAX_HEX_WINDOW_BYTES),
    }
  }

  if (size > MAX_TEXT_INDEX_BYTES) {
    return {
      ...base,
      kind: 'binary',
      version: `${size}:${Math.trunc(info.mtimeMs)}`,
      hexWindow: await hexWindow(target, size, 0, MAX_HEX_WINDOW_BYTES),
      reason: '文本超过 64MB，可用默认程序打开',
    }
  }

  if (size > MAX_TEXT_PREVIEW_BYTES) {
    const entry = await loadTextEntry(target, size, info.mtimeMs)
    return {
      ...base,
      kind: 'text',
      version: `${size}:${Math.trunc(info.mtimeMs)}`,
      lineEnding: entry.index.lineEnding,
      bom: entry.index.bom,
      editable: false,
      large: { lineCount: entry.index.offsets.length, byteLength: size },
      reason: '文件较大，按窗口只读预览',
    }
  }

  const bytes = await readFileBytes(target)
  const decoded = decodeSmallText(bytes, sniffed.encoding)
  const lineCount = decoded.text.split('\n').length
  // 512KB 以内但行数很多的文件，也交给窗口预览，避免前端只截前 4000 行。
  if (lineCount > MAX_INLINE_TEXT_LINES) {
    return {
      ...base,
      kind: 'text',
      version: textBufferVersion(bytes),
      lineEnding: decoded.lineEnding,
      bom: decoded.bom,
      editable: false,
      large: { lineCount, byteLength: size },
      reason: '文件行数较多，按窗口只读预览',
    }
  }
  return {
    ...base,
    kind: 'text',
    text: decoded.text,
    version: textBufferVersion(bytes),
    lineEnding: decoded.lineEnding,
    bom: decoded.bom,
    editable: decoded.editable,
  }
}

async function readTextWindow(value: unknown): Promise<TextWindowResult> {
  const input = inputOf(value) as WindowInput
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  assertNotGitPath(root, target)
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  const startValue = typeof input.start === 'number' && Number.isFinite(input.start) ? input.start : 0
  const countValue = typeof input.count === 'number' && Number.isFinite(input.count) ? input.count : 200
  const entry = await loadTextEntry(target, info.size, info.mtimeMs)
  const total = entry.index.offsets.length
  const start = Math.max(0, Math.min(Math.floor(startValue), total))
  const count = Math.max(1, Math.min(MAX_TEXT_WINDOW_LINES, Math.floor(countValue)))
  return {
    lines: readLineWindow(entry.bytes, entry.index, start, count),
    start,
    total,
    encoding: entry.index.encoding,
    lineEnding: entry.index.lineEnding,
    bom: entry.index.bom,
  }
}

async function readHexWindow(value: unknown): Promise<HexWindowResult> {
  const input = inputOf(value) as WindowInput
  const root = await rootOf(input.root)
  const target = await existingInside(root, input.path)
  assertNotGitPath(root, target)
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('只能预览文件')
  const offsetValue = typeof input.offset === 'number' && Number.isFinite(input.offset) ? input.offset : 0
  const lengthValue = typeof input.length === 'number' && Number.isFinite(input.length) ? input.length : MAX_HEX_WINDOW_BYTES
  return hexWindow(
    target,
    info.size,
    Math.max(0, Math.floor(offsetValue)),
    Math.max(1, Math.floor(lengthValue)),
  )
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

export function registerFilesIpc(provider: AllowedRootsProvider = () => []): void {
  getAllowedRoots = provider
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
  handle('files:read', (value) => readPreview(value))
  handle('files:read-text', (value) => readTextWindow(value))
  handle('files:read-hex', (value) => readHexWindow(value))
  handle('files:write', (value) => writePreview(value))
}