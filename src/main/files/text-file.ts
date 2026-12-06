import { createHash } from 'node:crypto'
import type { TextLineEnding } from '../../shared/file-preview'

const UTF8_BOM = [0xef, 0xbb, 0xbf]

export interface DecodedTextFile {
  text: string
  lineEnding: TextLineEnding
  bom: boolean
  /** 无效 UTF-8 只能查看，不能把替换字符写回原文件。 */
  editable: boolean
}

/** 统一成 LF 供编辑器和预览使用；保存时再按原文件风格编码。 */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function hasBom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === UTF8_BOM[0] && bytes[1] === UTF8_BOM[1] && bytes[2] === UTF8_BOM[2]
}

export function detectLineEnding(bytes: Uint8Array): TextLineEnding {
  let crlf = 0
  let lf = 0
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      crlf += 1
      i += 1
    } else if (bytes[i] === 0x0a) {
      lf += 1
    }
  }
  // 混合换行时按占多数的风格写回；没有换行时保持 LF，避免空文件平白多出 CR。
  return crlf > lf ? 'crlf' : 'lf'
}

export function decodeTextFile(bytes: Uint8Array): DecodedTextFile {
  const bom = hasBom(bytes)
  const body = bom ? bytes.subarray(3) : bytes
  let text = ''
  let editable = true
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    text = new TextDecoder('utf-8', { fatal: false }).decode(body)
    editable = false
  }
  return {
    text: normalizeLineEndings(text),
    lineEnding: detectLineEnding(bytes),
    bom,
    editable,
  }
}

export function encodeTextFile(
  text: string,
  options: { lineEnding?: TextLineEnding; bom?: boolean } = {},
): Buffer {
  const normalized = normalizeLineEndings(text)
  const content = options.lineEnding === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized
  const body = Buffer.from(content, 'utf8')
  return options.bom ? Buffer.concat([Buffer.from(UTF8_BOM), body]) : body
}

export function textBufferVersion(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}