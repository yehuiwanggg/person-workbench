/**
 * 文件预览的内容组装：嗅探类型、决定内联/流式/十六进制降级、解析 CSV/TSV。
 *
 * 这里不碰 Electron 和 IPC，只接收已经通过边界校验的绝对路径，方便单测。
 */
import { readFile as readFileBytes } from 'node:fs/promises'
import {
  MAX_HEX_WINDOW_BYTES,
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_LARGE_TEXT_LINES,
  MAX_OFFICE_PREVIEW_BYTES,
  MAX_STREAM_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  extensionOf,
  imageMimeFor,
  type FilePreviewResult,
  type HexWindowResult,
} from '../../shared/file-preview'
import { sniffFile } from './file-sniff'
import {
  textBufferVersion,
} from './text-file'
import {
  HEAD_BYTES,
  MAX_INLINE_TEXT_LINES,
  MAX_TEXT_INDEX_BYTES,
  decodeSmallText,
  loadTextEntry,
  readSlice,
} from './text-preview'
import { inspectZipFile } from './zip-guard'

export type MediaRegistrar = (filePath: string, mime: string) => string | null

export interface PreviewBuildInput {
  target: string
  name: string
  size: number
  mtimeMs: number
  registerMedia: MediaRegistrar
}

async function hexWindow(target: string, total: number, offset: number, length: number): Promise<HexWindowResult> {
  const start = Math.max(0, Math.min(offset, total))
  const size = Math.max(0, Math.min(length, MAX_HEX_WINDOW_BYTES, total - start))
  const bytes = await readSlice(target, start, size, total)
  return { offset: start, total, dataBase64: bytes.toString('base64') }
}

function looksLikeSvg(head: Buffer): boolean {
  // 头部可能截断在多字节字符中间；SVG 标签本身是 ASCII，直接按 latin1 读即可。
  return /<svg[\s>]/i.test(head.toString('latin1'))
}

function isCsvName(name: string): boolean {
  const ext = extensionOf(name)
  return ext === '.csv' || ext === '.tsv'
}

function isZipHead(head: Buffer): boolean {
  return head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
}

const OFFICE_MIME: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
const LEGACY_OFFICE = new Set(['.doc', '.xls', '.ppt', '.pptx'])

function binaryFallback(input: PreviewBuildInput, version: string, reason: string, mime?: string): Promise<FilePreviewResult> {
  return hexWindow(input.target, input.size, 0, MAX_HEX_WINDOW_BYTES).then((hex) => ({
    path: input.target,
    name: input.name,
    size: input.size,
    kind: 'binary',
    encoding: 'binary',
    ...(mime ? { mime } : {}),
    version,
    hexWindow: hex,
    reason,
  }))
}

/** 流式预览的统一入口：超过上限或媒体服务不可用时降级成十六进制，不让预览失败。 */
async function streamingPreview(
  input: PreviewBuildInput,
  kind: 'image' | 'pdf' | 'video' | 'audio',
  mime: string,
  version: string,
  tooLargeReason: string,
): Promise<FilePreviewResult> {
  if (input.size > MAX_STREAM_PREVIEW_BYTES) {
    return binaryFallback(input, version, tooLargeReason)
  }
  const url = input.registerMedia(input.target, mime)
  if (!url) {
    return binaryFallback(input, version, '本地媒体服务不可用，可用默认程序打开', mime)
  }
  return {
    path: input.target,
    name: input.name,
    size: input.size,
    kind,
    encoding: 'binary',
    mime,
    url,
    version,
  }
}

/**
 * 只读预览：调用方负责确认路径在工作区内、不是 .git 路径。能否预览由内容嗅探决定；
 * 文本/图片/PDF/音视频/CSV/二进制都会返回结果，具体展示交给面板。
 */
export async function buildFilePreview(input: PreviewBuildInput): Promise<FilePreviewResult> {
  const { target, name, size, mtimeMs } = input
  const version = `${size}:${Math.trunc(mtimeMs)}`
  const head = await readSlice(target, 0, Math.min(HEAD_BYTES, size), size)
  const sniffed = sniffFile(head)
  const base = { path: target, name, size, encoding: sniffed.encoding }

  // SVG 内容 sniff 会落到 text：带 <svg 的 .svg 归到图片视图，<img> 里不会执行脚本。
  const svgMime = sniffed.kind === 'text'
    && imageMimeFor(name) === 'image/svg+xml'
    && looksLikeSvg(head)
    ? 'image/svg+xml'
    : null
  const imageMime = sniffed.kind === 'image' ? sniffed.mime ?? 'application/octet-stream' : svgMime

  if (imageMime) {
    if (size <= MAX_IMAGE_PREVIEW_BYTES) {
      const bytes = await readFileBytes(target)
      return {
        ...base,
        kind: 'image',
        mime: imageMime,
        dataUrl: `data:${imageMime};base64,${bytes.toString('base64')}`,
        version,
      }
    }
    // 大图不内联 base64，走本地媒体端点流式加载。
    return streamingPreview(input, 'image', imageMime, version, '图片超过 1GB，可用默认程序打开')
  }

  if (sniffed.kind === 'pdf' || sniffed.kind === 'video' || sniffed.kind === 'audio') {
    const mime = sniffed.mime ?? 'application/octet-stream'
    const tooLarge = sniffed.kind === 'pdf'
      ? 'PDF 超过 1GB，可用默认程序打开'
      : '媒体文件超过 1GB，可用默认程序打开'
    return streamingPreview(input, sniffed.kind, mime, version, tooLarge)
  }

  const ext = extensionOf(name)

  const officeMime = isZipHead(head) ? OFFICE_MIME[ext] : undefined
  if (officeMime) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return binaryFallback(input, version, 'Office 文件超过 50MB，可用默认程序打开')
    }
    const zipGuard = await inspectZipFile(target, size)
    if (!zipGuard.ok) return binaryFallback(input, version, zipGuard.reason)
    const url = input.registerMedia(target, officeMime)
    if (!url) return binaryFallback(input, version, '本地媒体服务不可用，可用默认程序打开', officeMime)
    return {
      ...base,
      kind: ext === '.docx' ? 'docx' : 'xlsx',
      mime: officeMime,
      url,
      version,
      editable: false,
    }
  }

  if (sniffed.kind === 'binary') {
    if (LEGACY_OFFICE.has(ext)) {
      return binaryFallback(input, version, '暂不支持预览这种 Office 格式（支持 .docx / .xlsx），可用默认程序打开')
    }
    return {
      ...base,
      kind: 'binary',
      version,
      hexWindow: await hexWindow(target, size, 0, MAX_HEX_WINDOW_BYTES),
    }
  }

  if (size > MAX_TEXT_INDEX_BYTES) {
    return binaryFallback(input, version, '文本超过 64MB，可用默认程序打开')
  }

  if (size > MAX_TEXT_PREVIEW_BYTES) {
    const entry = await loadTextEntry(target, size, mtimeMs)
    if (entry.index.offsets.length > MAX_LARGE_TEXT_LINES) {
      return binaryFallback(input, version, '文本行数超过 100 万行，可用默认程序打开')
    }
    return {
      ...base,
      kind: 'text',
      version,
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
  const textVersion = textBufferVersion(bytes)
  // 512KB 以内但行数很多的文件，也交给窗口预览，避免前端只截前 4000 行。
  if (lineCount > MAX_INLINE_TEXT_LINES) {
    return {
      ...base,
      kind: 'text',
      version: textVersion,
      lineEnding: decoded.lineEnding,
      bom: decoded.bom,
      editable: false,
      large: { lineCount, byteLength: size },
      reason: '文件行数较多，按窗口只读预览',
    }
  }
  if (isCsvName(name)) {
    return {
      ...base,
      kind: 'csv',
      mime: extensionOf(name) === '.tsv' ? 'text/tab-separated-values' : 'text/csv',
      text: decoded.text,
      version: textVersion,
      lineEnding: decoded.lineEnding,
      bom: decoded.bom,
      editable: false,
    }
  }
  if (ext === '.html' || ext === '.htm') {
    const htmlUrl = input.registerMedia(target, 'text/html') ?? undefined
    return {
      ...base,
      kind: 'text',
      mime: 'text/html',
      text: decoded.text,
      version: textVersion,
      lineEnding: decoded.lineEnding,
      bom: decoded.bom,
      editable: decoded.editable,
      ...(htmlUrl ? { htmlUrl } : {}),
    }
  }
  if (ext === '.json' || ext === '.jsonc' || ext === '.yaml' || ext === '.yml') {
    return {
      ...base,
      kind: 'text',
      text: decoded.text,
      version: textVersion,
      lineEnding: decoded.lineEnding,
      bom: decoded.bom,
      editable: decoded.editable,
      structured: ext === '.yaml' || ext === '.yml' ? 'yaml' : 'json',
    }
  }
  return {
    ...base,
    kind: 'text',
    text: decoded.text,
    version: textVersion,
    lineEnding: decoded.lineEnding,
    bom: decoded.bom,
    editable: decoded.editable,
  }
}

export async function readHexWindowAt(
  target: string,
  size: number,
  offsetValue: unknown,
  lengthValue: unknown,
): Promise<HexWindowResult> {
  const offset = typeof offsetValue === 'number' && Number.isFinite(offsetValue) ? offsetValue : 0
  const length = typeof lengthValue === 'number' && Number.isFinite(lengthValue) ? lengthValue : MAX_HEX_WINDOW_BYTES
  return hexWindow(target, size, Math.max(0, Math.floor(offset)), Math.max(1, Math.floor(length)))
}
