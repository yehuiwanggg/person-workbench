/**
 * 图标文件的格式识别与安全解码。
 *
 * 项目里的 favicon 经常“名不副实”：`.ico` 里装的是 JPEG/PNG，SVG 被存成
 * `.png`，同一个 ICO 又包含 16/32/256 多个尺寸。这里只按文件内容判断格式，
 * 不信任扩展名；ICO 会挑一帧最接近 64px 的图交给渲染层。
 */

export type IconFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'ico' | 'bmp' | 'svg' | 'unknown'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const MAX_SVG_BYTES = 512 * 1024
const MAX_ICO_FRAMES = 256

function startsWith(buffer: Buffer, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte)
}

/** 只读前几 KB 判断格式；SVG 允许 XML 声明、注释和 BOM。 */
export function sniffIconFormat(buffer: Buffer): IconFormat {
  if (!buffer.length) return 'unknown'
  if (startsWith(buffer, PNG_SIGNATURE)) return 'png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg'
  if (buffer.length >= 6) {
    const head = buffer.toString('ascii', 0, 6)
    if (head === 'GIF87a' || head === 'GIF89a') return 'gif'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  // ICONDIR: reserved=0, type=1, count>0；不是所有宽度为 256 的帧都能用
  // 6 字节 header 判断，后面还会校验目录项和偏移。
  if (
    buffer.length >= 6 &&
    buffer.readUInt16LE(0) === 0 &&
    buffer.readUInt16LE(2) === 1 &&
    buffer.readUInt16LE(4) > 0
  ) {
    return 'ico'
  }
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return 'bmp'

  const text = buffer.subarray(0, 8192).toString('utf8').replace(/^\uFEFF/, '')
  if (!text.includes('\u0000') && /<svg[\s>]/i.test(text.slice(0, 4096))) return 'svg'
  return 'unknown'
}

/**
 * SVG 在 `<img>` 里不会执行脚本，但仍去掉脚本、事件属性、外部引用和
 * foreignObject，避免把一份带副作用的文件直接塞进渲染进程。
 * 返回可直接给 `<img src>` 的 data URL；不安全或不是 SVG 时返回 null。
 */
export function safeSvgDataUrl(buffer: Buffer): string | null {
  if (!buffer.length || buffer.length > MAX_SVG_BYTES) return null
  const source = buffer.toString('utf8').replace(/^\uFEFF/, '')
  if (!/<svg[\s>]/i.test(source)) return null
  // DTD/实体、javascript: 和 CSS @import 直接整体拒绝；剩下的做定向清理。
  if (/<!DOCTYPE|<!ENTITY|javascript:|@import/i.test(source)) return null

  const clean = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s(?:href|xlink:href)\s*=\s*(["'])(.*?)\1/gi,
      (match: string, _quote: string, value: string) =>
        /^(?:#|data:image\/(?:png|jpe?g|gif|webp);)/i.test(value.trim()) ? match : '',
    )
    .replace(/url\s*\(\s*(['"]?)(?:https?:)?\/\/[^)]*\)/gi, 'none')

  if (!/<svg[\s>]/i.test(clean)) return null
  return `data:image/svg+xml;base64,${Buffer.from(clean, 'utf8').toString('base64')}`
}

export interface IcoFrame {
  width: number
  height: number
  bitCount: number
  bytes: number
  offset: number
  png: boolean
}

function icoDimension(value: number): number {
  return value === 0 ? 256 : value
}

/** 校验 ICO 目录；损坏项跳过，避免拿越界偏移去读 buffer。 */
export function readIcoFrames(buffer: Buffer): IcoFrame[] {
  if (buffer.length < 6) return []
  if (buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) return []
  const count = buffer.readUInt16LE(4)
  if (count < 1 || count > MAX_ICO_FRAMES) return []
  if (buffer.length < 6 + count * 16) return []

  const frames: IcoFrame[] = []
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16
    const bytes = buffer.readUInt32LE(entry + 8)
    const offset = buffer.readUInt32LE(entry + 12)
    if (!bytes || offset < 6 + count * 16 || offset + bytes > buffer.length) continue
    frames.push({
      width: icoDimension(buffer[entry]),
      height: icoDimension(buffer[entry + 1]),
      bitCount: buffer.readUInt16LE(entry + 6),
      bytes,
      offset,
      png: startsWith(buffer.subarray(offset, offset + PNG_SIGNATURE.length), PNG_SIGNATURE),
    })
  }
  return frames
}

function frameScore(frame: IcoFrame, target: number): number {
  const side = Math.max(frame.width, frame.height)
  // 优先挑不小于目标尺寸的最小帧；没有大图时再退而求其次缩小放大图。
  const distance = side >= target ? side - target : target - side + 1000
  return distance + (frame.png ? 0 : 2) + (frame.bitCount >= 32 ? 0 : 1)
}

function singleFrameIco(frame: IcoFrame, payload: Buffer): Buffer {
  // Electron 的 nativeImage 不保证能解 BMP/ICO；把选中的 DIB 帧重新包成
  // 只含这一帧的 ICO，Chromium 的 <img> 就会直接按这帧解码，不会退回第一帧。
  const header = Buffer.alloc(22)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = frame.width >= 256 ? 0 : frame.width
  header[7] = frame.height >= 256 ? 0 : frame.height
  header[8] = 0
  header[9] = 0
  header.writeUInt16LE(1, 10)
  header.writeUInt16LE(frame.bitCount, 12)
  header.writeUInt32LE(payload.length, 14)
  header.writeUInt32LE(22, 18)
  return Buffer.concat([header, payload])
}

/**
 * 从多尺寸 ICO 里挑最合适的一帧。PNG 帧直接返回 PNG；传统 DIB 帧重新包成
 * 单帧 ICO，由渲染层按 image/x-icon 解码。
 */
export function extractIcoFrame(
  buffer: Buffer,
  target = 64,
): { buffer: Buffer; png: boolean; width: number; height: number } | null {
  const frames = readIcoFrames(buffer)
  if (!frames.length) return null
  const frame = [...frames].sort((left, right) => frameScore(left, target) - frameScore(right, target))[0]
  const payload = buffer.subarray(frame.offset, frame.offset + frame.bytes)
  if (frame.png) return { buffer: Buffer.from(payload), png: true, width: frame.width, height: frame.height }
  if (payload.length < 40) return null
  const headerSize = payload.readUInt32LE(0)
  if (headerSize < 40 || headerSize > payload.length) return null
  return { buffer: singleFrameIco(frame, payload), png: false, width: frame.width, height: frame.height }
}