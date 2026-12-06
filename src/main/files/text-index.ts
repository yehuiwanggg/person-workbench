/**
 * 大文本只按行窗口读取：建立一次行偏移索引，之后每次只解码目标行。
 * 这样 50MB 文件不会整份进入渲染进程，滚动时也只读需要的字节。
 */
import type { PreviewEncoding, TextLineEnding } from '../../shared/file-preview'
import { TextDecoder } from 'node:util'

export interface LineIndex {
  offsets: number[]
  lineEnding: TextLineEnding
  bom: boolean
  encoding: PreviewEncoding
  byteLength: number
}

function isUtf16(encoding: PreviewEncoding): boolean {
  return encoding === 'utf16le' || encoding === 'utf16be'
}

function decoderFor(encoding: PreviewEncoding): TextDecoder {
  if (encoding === 'gbk') return new TextDecoder('gbk')
  if (encoding === 'utf16le') return new TextDecoder('utf-16le')
  if (encoding === 'utf16be') return new TextDecoder('utf-16be')
  return new TextDecoder('utf-8')
}

function indexUtf16(bytes: Buffer, bomLength: number, little: boolean): { offsets: number[]; crlf: number; lf: number } {
  const offsets: number[] = [bomLength]
  let crlf = 0
  let lf = 0
  let previousWasCr = false
  for (let i = bomLength; i + 1 < bytes.length; i += 2) {
    const code = little ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]
    if (code === 0x0a) {
      if (previousWasCr) crlf += 1
      else lf += 1
      offsets.push(i + 2)
      previousWasCr = false
    } else {
      previousWasCr = code === 0x0d
    }
  }
  return { offsets, crlf, lf }
}

function indexBytes(bytes: Buffer, bomLength: number): { offsets: number[]; crlf: number; lf: number } {
  const offsets: number[] = [bomLength]
  let crlf = 0
  let lf = 0
  for (let i = bomLength; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      crlf += 1
      offsets.push(i + 2)
      i += 1
    } else if (bytes[i] === 0x0a) {
      lf += 1
      offsets.push(i + 1)
    }
  }
  return { offsets, crlf, lf }
}

export function buildLineIndex(bytes: Buffer, encoding: PreviewEncoding): LineIndex {
  const bomLength = encoding === 'utf8-bom' ? 3 : isUtf16(encoding) ? 2 : 0
  const utf16 = isUtf16(encoding)
  const { offsets, crlf, lf } = utf16
    ? indexUtf16(bytes, bomLength, encoding === 'utf16le')
    : indexBytes(bytes, bomLength)

  // 文件以换行结尾时不额外造一个空行，和编辑器显示保持一致。
  while (offsets.length > 1 && offsets[offsets.length - 1] >= bytes.length) offsets.pop()

  return {
    offsets,
    lineEnding: crlf > lf ? 'crlf' : 'lf',
    bom: bomLength > 0,
    encoding,
    byteLength: bytes.length,
  }
}

export function readLineWindow(bytes: Buffer, index: LineIndex, start: number, count: number): string[] {
  const total = index.offsets.length
  const from = Math.max(0, Math.min(start, total))
  const to = Math.max(from, Math.min(total, from + count))
  const decoder = decoderFor(index.encoding)
  const lines: string[] = []

  for (let line = from; line < to; line += 1) {
    const begin = index.offsets[line]
    const end = line + 1 < total ? index.offsets[line + 1] : index.byteLength
    let text = decoder.decode(bytes.subarray(begin, end))
    // 行窗口按换行切，末尾的 \r\n / \r 不属于内容。
    text = text.replace(/\r?\n$/, '')
    lines.push(text)
  }
  return lines
}