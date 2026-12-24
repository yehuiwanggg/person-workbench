/**
 * 按内容而不是扩展名判断文件该用哪种预览。
 *
 * 只看文件头部：图片 magic、PDF、音视频容器 magic、BOM、NUL、UTF-8/GBK 解码
 * 是否成立。扩展名只用于语法高亮、SVG/CSV 识别和 MIME 兜底，不参与
 * “能不能打开”的判断。
 */
import type { PreviewEncoding } from '../../shared/file-preview'

export interface SniffedFile {
  kind: 'text' | 'image' | 'binary' | 'pdf' | 'video' | 'audio'
  encoding: PreviewEncoding
  mime?: string
  editable: boolean
}

function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

// BMP 的 "BM" 只有两个字节，普通文本/源码也可能以 BM 开头；必须同时校验
// 保留字段为零、DIB 头合法、像素数据偏移合理，避免把文本误判成图片。
function isBmp(head: Uint8Array): boolean {
  if (head.length < 18 || head[0] !== 0x42 || head[1] !== 0x4d) return false
  if (head[6] !== 0 || head[7] !== 0 || head[8] !== 0 || head[9] !== 0) return false
  const dataOffset = u32le(head, 10)
  const dibSize = u32le(head, 14)
  if (![12, 40, 52, 56, 108, 124].includes(dibSize)) return false
  return dataOffset >= 14 + dibSize
}

// ICO 头：保留 0、类型 1、图像数量 > 0；只有这四个字节太容易和二进制数据撞车。
function isIco(head: Uint8Array): boolean {
  return head.length >= 6 && startsWith(head, [0x00, 0x00, 0x01, 0x00]) && u16le(head, 4) > 0
}

const IMAGE_SIGNATURES: Array<{ mime: string; test: (head: Uint8Array) => boolean }> = [
  { mime: 'image/png', test: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mime: 'image/jpeg', test: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { mime: 'image/gif', test: (b) => ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a' },
  { mime: 'image/webp', test: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' },
  { mime: 'image/bmp', test: isBmp },
  { mime: 'image/x-icon', test: isIco },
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

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'])
const AUDIO_MP4_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ', 'F4A ', 'F4B '])

/**
 * 音视频只按容器 magic 识别；HEIC/HEIF 也是 ftyp 容器，不能误当成视频。
 * 编解码是否受 Chromium 支持不在这里判断，渲染层播放失败时给错误提示和外部打开。
 */
function mediaTypeOf(head: Uint8Array): { kind: 'video' | 'audio'; mime: string } | null {
  if (ascii(head, 4, 4) === 'ftyp') {
    const brand = ascii(head, 8, 4)
    if (HEIF_BRANDS.has(brand)) return null
    if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime' }
    if (AUDIO_MP4_BRANDS.has(brand)) return { kind: 'audio', mime: 'audio/mp4' }
    if (brand === 'M4V ' || brand === 'M4VH' || brand === 'M4VP') return { kind: 'video', mime: 'video/mp4' }
    return { kind: 'video', mime: 'video/mp4' }
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', mime: 'video/webm' }
  if (ascii(head, 0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg' }
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return { kind: 'audio', mime: 'audio/wav' }
  if (ascii(head, 0, 4) === 'fLaC') return { kind: 'audio', mime: 'audio/flac' }
  if (ascii(head, 0, 3) === 'ID3') return { kind: 'audio', mime: 'audio/mpeg' }
  // MPEG 音频帧同步头（11 个 1），且 layer 位不能是保留值 00。
  if (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0) {
    return { kind: 'audio', mime: 'audio/mpeg' }
  }
  return null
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

  if (ascii(head, 0, 5) === '%PDF-') {
    return { kind: 'pdf', encoding: 'binary', mime: 'application/pdf', editable: false }
  }

  if (startsWith(head, [0xef, 0xbb, 0xbf])) {
    return { kind: 'text', encoding: 'utf8-bom', editable: true }
  }
  if (startsWith(head, [0xff, 0xfe])) {
    return { kind: 'text', encoding: 'utf16le', editable: false }
  }
  if (startsWith(head, [0xfe, 0xff])) {
    return { kind: 'text', encoding: 'utf16be', editable: false }
  }

  const media = mediaTypeOf(head)
  if (media) return { kind: media.kind, encoding: 'binary', mime: media.mime, editable: false }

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
