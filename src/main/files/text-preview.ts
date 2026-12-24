/**
 * 大文本/小文本预览的底层读取：分片读取、编码解码、行索引缓存与行窗口。
 * 不依赖 Electron，供 file-preview 与 files IPC 共用。
 */
import { open, readFile as readFileBytes } from 'node:fs/promises'
import {
  MAX_TEXT_WINDOW_LINES,
  type PreviewEncoding,
  type TextWindowResult,
} from '../../shared/file-preview'
import { sniffFile } from './file-sniff'
import { buildLineIndex, readLineWindow, type LineIndex } from './text-index'
import {
  decodeTextFile,
  detectLineEnding,
  normalizeLineEndings,
} from './text-file'

export const HEAD_BYTES = 16 * 1024
const TEXT_CACHE_LIMIT = 3
// 大文本索引需要整份读入内存；超过这个体积改为十六进制/外部打开，
// 避免一个超大日志把主进程内存顶满。
export const MAX_TEXT_INDEX_BYTES = 64 * 1024 * 1024
// 小文本超过这个行数仍走窗口预览，不把整份文本交给高亮器。
export const MAX_INLINE_TEXT_LINES = 4000

interface CachedText {
  bytes: Buffer
  index: LineIndex
}

// 大文件只缓存最近 3 个：索引和原始字节都留在主进程，渲染层只拿行窗口。
const textCache = new Map<string, CachedText>()

export async function readSlice(target: string, offset: number, length: number, total: number): Promise<Buffer> {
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

export function decodeSmallText(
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

export async function loadTextEntry(target: string, size: number, mtimeMs: number): Promise<CachedText> {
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

export async function readTextWindowAt(
  target: string,
  size: number,
  mtimeMs: number,
  startValue: unknown,
  countValue: unknown,
): Promise<TextWindowResult> {
  const startValueC = typeof startValue === 'number' && Number.isFinite(startValue) ? startValue : 0
  const countValueC = typeof countValue === 'number' && Number.isFinite(countValue) ? countValue : 200
  const entry = await loadTextEntry(target, size, mtimeMs)
  const total = entry.index.offsets.length
  const start = Math.max(0, Math.min(Math.floor(startValueC), total))
  const count = Math.max(1, Math.min(MAX_TEXT_WINDOW_LINES, Math.floor(countValueC)))
  return {
    lines: readLineWindow(entry.bytes, entry.index, start, count),
    start,
    total,
    encoding: entry.index.encoding,
    lineEnding: entry.index.lineEnding,
    bom: entry.index.bom,
  }
}
