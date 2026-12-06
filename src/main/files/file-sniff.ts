/**
 * 按内容而不是扩展名判断文件该用哪种预览。
 *
 * 只看文件头部：图片 magic、BOM、NUL、UTF-8/GBK 解码是否成立。扩展名只用于
 * 图片 MIME 兜底，不参与“能不能打开”的判断。
 */
import type { PreviewEncoding } from '../../shared/file-preview'

export interface SniffedFile {
  kind: 'text' | 'image' | 'binary'
  encoding: PreviewEncoding
  mime?: string
  editable: boolean
}

const IMAGE_SIGNATURES: Array<{ mime: string; test: (head: Uint8Array) => boolean }> = [
  { mime: 'image/png', test: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mime: 'image/jpeg', test: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { mime: 'image/gif', test: (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]) },
  { mime: 'image/webp', test: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' },
  { mime: 'image/bmp', test: (b) => startsWith(b, [0x42, 0x4d]) },
  { mime: 'image/x-icon', test: (b) => startsWith(b, [0x00, 0x00, 0x01, 0x00]) },
  {
    mime: 'image/avif',
    test: (b) => ascii(b, 4, 4) === 'ftyp' && (ascii(b, 8, 4) === 'avif' || ascii(b, 8, 4) === 'avis'),
  },
]

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false
  return signature.every((value, index) => bytes[index] === value)
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  if (bytes.length < offset + length) return ''
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function imageMimeOf(head: Uint8Array): string | null {
  return IMAGE_SIGNATURES.find((entry) => entry.test(head))?.mime ?? null
}

/**
 * 头部可能刚好截断在一个多字节字符中间；允许回退 1–3 个字节再试，
 * 避免把合法的 UTF-8 文件误判成二进制。
 */
function decodesCleanly(head: Uint8Array, encoding: 'utf-8' | 'gbk'): boolean {
  for (let trim = 0; trim <= 3; trim += 1) {
    const slice = trim === 0 ? head : head.subarray(0, Math.max(0, head.length - trim))
    if (slice.length === 0) return true
    try {
      new TextDecoder(encoding, { fatal: true }).decode(slice)
      return true
    } catch {
      // 换一个截断位置继续试。
    }
  }
  return false
}

function hasTooManyControls(text: string): boolean {
  if (text.length === 0) return false
  let controls = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue
    if (code < 0x20 || code === 0x7f) controls += 1
  }
  return controls / text.length > 0.02
}

export function sniffFile(head: Uint8Array): SniffedFile {
  if (head.length === 0) {
    return { kind: 'text', encoding: 'utf8', editable: true }
  }

  const image = imageMimeOf(head)
  if (image) return { kind: 'image', encoding: 'binary', mime: image, editable: false }

  if (startsWith(head, [0xef, 0xbb, 0xbf])) {
    return { kind: 'text', encoding: 'utf8-bom', editable: true }
  }
  if (startsWith(head, [0xff, 0xfe])) {
    return { kind: 'text', encoding: 'utf16le', editable: false }
  }
  if (startsWith(head, [0xfe, 0xff])) {
    return { kind: 'text', encoding: 'utf16be', editable: false }
  }

  // UTF-16 一定带 BOM；没有 BOM 却出现 NUL，基本就是二进制。
  if (head.includes(0)) return { kind: 'binary', encoding: 'binary', editable: false }

  if (decodesCleanly(head, 'utf-8')) {
    return { kind: 'text', encoding: 'utf8', editable: true }
  }

  // 中文 Windows 的 txt/log 经常是 GBK；解码成功且控制字符不多才认。
  if (decodesCleanly(head, 'gbk')) {
    const text = new TextDecoder('gbk').decode(head)
    if (!hasTooManyControls(text)) {
      return { kind: 'text', encoding: 'gbk', editable: false }
    }
  }

  return { kind: 'binary', encoding: 'binary', editable: false }
}