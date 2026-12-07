import assert from 'node:assert/strict'
import test from 'node:test'

import {
  extractIcoFrame,
  readIcoFrames,
  safeSvgDataUrl,
  sniffIconFormat,
} from '../src/main/dev-workbench/project-icon-format'

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngPayload(extra = 0): Buffer {
  return Buffer.concat([PNG_HEAD, Buffer.alloc(extra, 0x7f)])
}

function dibPayload(width = 32, height = 32): Buffer {
  const dib = Buffer.alloc(40)
  dib.writeUInt32LE(40, 0)
  dib.writeInt32LE(width, 4)
  // ICO 的高度包含 AND 掩码，是实际高度的两倍。
  dib.writeInt32LE(height * 2, 8)
  dib.writeUInt16LE(1, 12)
  dib.writeUInt16LE(32, 14)
  return dib
}

function buildIco(frames: Array<{ width: number; height: number; bitCount?: number; payload: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + frames.length * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)
  let offset = header.length
  frames.forEach((frame, index) => {
    const entry = 6 + index * 16
    header[entry] = frame.width === 256 ? 0 : frame.width
    header[entry + 1] = frame.height === 256 ? 0 : frame.height
    header.writeUInt16LE(frame.bitCount ?? 32, entry + 6)
    header.writeUInt32LE(frame.payload.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += frame.payload.length
  })
  return Buffer.concat([header, ...frames.map((frame) => frame.payload)])
}

test('按文件内容识别常见图标格式', () => {
  assert.equal(sniffIconFormat(pngPayload()), 'png')
  assert.equal(sniffIconFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), 'jpeg')
  assert.equal(sniffIconFormat(Buffer.from('GIF89a....', 'ascii')), 'gif')
  const webp = Buffer.alloc(12)
  webp.write('RIFF', 0, 'ascii')
  webp.writeUInt32LE(4, 4)
  webp.write('WEBP', 8, 'ascii')
  assert.equal(sniffIconFormat(webp), 'webp')
  assert.equal(sniffIconFormat(buildIco([{ width: 16, height: 16, payload: pngPayload() }])), 'ico')
  assert.equal(sniffIconFormat(Buffer.from([0x42, 0x4d, 0x00, 0x00])), 'bmp')
  assert.equal(sniffIconFormat(Buffer.alloc(0)), 'unknown')
})

test('SVG 允许 XML 声明和 BOM，但拒绝 DTD', () => {
  const svg = '\uFEFF<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'
  assert.equal(sniffIconFormat(Buffer.from(svg)), 'svg')
  assert.equal(safeSvgDataUrl(Buffer.from(svg))?.startsWith('data:image/svg+xml;base64,'), true)

  const dtd = '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg/>'
  assert.equal(safeSvgDataUrl(Buffer.from(dtd)), null)
})

test('SVG 清理脚本、事件属性、foreignObject 和外部引用', () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
    '<script>alert(1)</script>',
    '<foreignObject><body xmlns="http://www.w3.org/1999/xhtml">bad</body></foreignObject>',
    '<rect width="10" height="10" onload="alert(2)" fill="red"/>',
    '<image href="https://evil.example/a.png"/>',
    '<use xlink:href="#safe"/>',
    '</svg>',
  ].join('')
  const url = safeSvgDataUrl(Buffer.from(svg))
  assert.ok(url)
  const decoded = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString('utf8')
  assert.doesNotMatch(decoded, /<script|onload|foreignObject|evil\.example/i)
  assert.match(decoded, /href="#safe"/)
})

test('多尺寸 ICO 选择最接近 64px 的帧，并兼容 PNG/DIB 帧', () => {
  const ico = buildIco([
    { width: 16, height: 16, payload: pngPayload() },
    { width: 64, height: 64, payload: pngPayload(4) },
    { width: 256, height: 256, payload: pngPayload(8) },
  ])
  const frames = readIcoFrames(ico)
  assert.equal(frames.length, 3)
  assert.equal(frames[2].width, 256)

  const frame = extractIcoFrame(ico, 64)
  assert.ok(frame)
  assert.equal(frame.width, 64)
  assert.equal(frame.png, true)
  assert.equal(frame.buffer.subarray(0, 8).equals(PNG_HEAD), true)

  const dibIco = buildIco([{ width: 32, height: 32, payload: dibPayload(32, 32) }])
  const dibFrame = extractIcoFrame(dibIco, 64)
  assert.ok(dibFrame)
  assert.equal(dibFrame.png, false)
  // DIB 帧被重新包成只含这一帧的 ICO，避免 <img> 退回第一帧。
  const single = readIcoFrames(dibFrame.buffer)
  assert.equal(single.length, 1)
  assert.equal(single[0].width, 32)
  assert.equal(single[0].height, 32)
  assert.equal(single[0].offset, 22)
  assert.equal(dibFrame.buffer.readUInt32LE(14), 40)
})

test('损坏或越界的 ICO 目录不会抛错', () => {
  const ico = buildIco([{ width: 32, height: 32, payload: pngPayload() }])
  const broken = Buffer.from(ico)
  broken.writeUInt32LE(0xffffffff, 6 + 12)
  assert.deepEqual(readIcoFrames(broken), [])
  assert.equal(extractIcoFrame(broken), null)
})