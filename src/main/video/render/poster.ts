import { deflateSync } from 'node:zlib'

/**
 * 内置 Mock 生成的占位画面。
 *
 * 不引第三方图像库：视频工作台在没接本地/云端模型时也要能走通完整流程，
 * 用 Node 自带的 zlib 写一张渐变 + 几何色块的 PNG 做首帧/预览即可。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length)
  return out
}

function paletteFor(seed: number): Array<[number, number, number]> {
  const palettes: Array<Array<[number, number, number]>> = [
    [[250, 238, 214], [226, 160, 94], [70, 110, 90], [255, 255, 248]],
    [[230, 240, 244], [124, 160, 172], [47, 93, 80], [240, 220, 180]],
    [[246, 232, 216], [190, 130, 90], [44, 52, 48], [236, 210, 170]],
    [[236, 242, 236], [96, 140, 110], [60, 82, 70], [250, 244, 230]],
    [[248, 230, 220], [204, 120, 86], [75, 52, 48], [255, 246, 232]],
  ]
  return palettes[Math.abs(seed) % palettes.length]
}

/**
 * 用纯像素块画一张 16:9/9:16 的占位首帧：上半部分渐变天空，下半部分地面，
 * 中间一个较大的色块模拟主体，再撒几颗光点。每个镜头用 seed 区分色调和位置。
 */
export function renderPosterPng(width: number, height: number, seed: number): Buffer {
  const safeW = Math.max(160, Math.min(3840, Math.round(width)))
  const safeH = Math.max(160, Math.min(3840, Math.round(height)))
  const palette = paletteFor(seed)
  const [top, mid, dark, light] = palette
  const raw = Buffer.alloc(safeH * (safeW * 3 + 1))
  const horizon = Math.round(safeH * (0.58 + ((seed % 7) - 3) * 0.015))
  const cx = Math.round(safeW * (0.5 + (((seed >> 3) % 9) - 4) * 0.03))
  const radius = Math.round(Math.min(safeW, safeH) * (0.18 + (seed % 5) * 0.012))
  const sunX = Math.round(safeW * (0.22 + (seed % 11) * 0.045))
  for (let y = 0; y < safeH; y += 1) {
    const row = y * (safeW * 3 + 1)
    raw[row] = 0
    const t = y < horizon ? y / horizon : (y - horizon) / Math.max(1, safeH - horizon)
    for (let x = 0; x < safeW; x += 1) {
      const i = row + 1 + x * 3
      let r = 0
      let g = 0
      let b = 0
      if (y < horizon) {
        r = top[0] + ((mid[0] - top[0]) * (y / horizon)) * 0.45
        g = top[1] + ((mid[1] - top[1]) * (y / horizon)) * 0.45
        b = top[2] + ((mid[2] - top[2]) * (y / horizon)) * 0.45
        const dx = x - sunX
        const dy = y - horizon * 0.38
        const glow = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / (safeW * 0.22))
        if (glow > 0) {
          r += (light[0] - r) * glow * 0.55
          g += (light[1] - g) * glow * 0.55
          b += (light[2] - b) * glow * 0.55
        }
      } else {
        r = dark[0] + (mid[0] - dark[0]) * (1 - t) * 0.45
        g = dark[1] + (mid[1] - dark[1]) * (1 - t) * 0.45
        b = dark[2] + (mid[2] - dark[2]) * (1 - t) * 0.45
      }
      const dx = x - cx
      const dy = y - Math.round(safeH * 0.54)
      const dist = Math.sqrt(dx * dx + dy * dy)
      if (dist < radius) {
        const edge = Math.min(1, (radius - dist) / 24)
        r = dark[0] * 0.5 + light[0] * 0.5 * edge
        g = dark[1] * 0.5 + light[1] * 0.5 * edge
        b = dark[2] * 0.5 + light[2] * 0.5 * edge
      } else if (dist < radius + 8) {
        r = r * 0.55
        g = g * 0.55
        b = b * 0.55
      }
      // 稀疏噪点，避免整张图过于塑料。
      const grain = ((x * 13 + y * 7 + seed) % 97) / 97 - 0.5
      raw[i] = Math.max(0, Math.min(255, Math.round(r + grain * 8)))
      raw[i + 1] = Math.max(0, Math.min(255, Math.round(g + grain * 8)))
      raw[i + 2] = Math.max(0, Math.min(255, Math.round(b + grain * 8)))
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(safeW, 0)
  ihdr.writeUInt32BE(safeH, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
