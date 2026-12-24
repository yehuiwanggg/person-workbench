import test from 'node:test'
import assert from 'node:assert/strict'
import { sniffFile } from '../src/main/files/file-sniff'

test('图片按 magic 识别，不依赖扩展名', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  assert.deepEqual(sniffFile(png), { kind: 'image', encoding: 'binary', mime: 'image/png', editable: false })
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
  assert.equal(sniffFile(jpeg).mime, 'image/jpeg')
})

test('普通 UTF-8 文本可编辑', () => {
  const result = sniffFile(Buffer.from('第一行\n第二行\n', 'utf8'))
  assert.equal(result.kind, 'text')
  assert.equal(result.encoding, 'utf8')
  assert.equal(result.editable, true)
})

test('UTF-8 BOM 仍按文本；UTF-16 BOM 只读', () => {
  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n')])
  assert.equal(sniffFile(utf8Bom).encoding, 'utf8-bom')
  const utf16 = Buffer.from([0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00])
  assert.equal(sniffFile(utf16).encoding, 'utf16le')
  assert.equal(sniffFile(utf16).editable, false)
})

test('含 NUL 的字节按二进制，改名也骗不过', () => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00])
  assert.equal(sniffFile(zip).kind, 'binary')
  const renamed = Buffer.concat([Buffer.from('plain text'), Buffer.from([0x00, 0x01])])
  assert.equal(sniffFile(renamed).kind, 'binary')
})

test('GBK 中文文本识别为只读文本', () => {
  // “中文”的 GBK 编码：D6 D0 CE C4。
  const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a])
  const result = sniffFile(bytes)
  assert.equal(result.kind, 'text')
  assert.equal(result.encoding, 'gbk')
  assert.equal(result.editable, false)
})

test('截断在多字节字符中间的 UTF-8 仍按文本', () => {
  const full = Buffer.from('第一行', 'utf8')
  const truncated = full.subarray(0, full.length - 1)
  assert.equal(sniffFile(truncated).kind, 'text')
})

test('空文件按空文本处理', () => {
  const result = sniffFile(Buffer.alloc(0))
  assert.equal(result.kind, 'text')
  assert.equal(result.encoding, 'utf8')
})

test('PDF 按 %PDF- 魔数识别', () => {
  const result = sniffFile(Buffer.from('%PDF-1.7\n1 0 obj\n'))
  assert.equal(result.kind, 'pdf')
  assert.equal(result.mime, 'application/pdf')
  assert.equal(result.editable, false)
})

test('MP4/WebM/Ogg/WAV/FLAC/MP3 按容器或帧头识别', () => {
  const mp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.alloc(8),
  ])
  assert.equal(sniffFile(mp4).kind, 'video')
  assert.equal(sniffFile(mp4).mime, 'video/mp4')

  const m4a = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypM4A '),
    Buffer.alloc(8),
  ])
  assert.equal(sniffFile(m4a).kind, 'audio')
  assert.equal(sniffFile(m4a).mime, 'audio/mp4')

  // HEIC 同样是 ftyp 容器，不能误判成视频。
  const heic = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypheic'),
    Buffer.alloc(8),
  ])
  assert.notEqual(sniffFile(heic).kind, 'video')
  assert.equal(sniffFile(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86])).mime, 'video/webm')
  assert.equal(sniffFile(Buffer.from('OggS\x00\x02')).kind, 'audio')
  assert.equal(sniffFile(Buffer.from('RIFF\x24\x08\x00\x00WAVEfmt ')).mime, 'audio/wav')
  assert.equal(sniffFile(Buffer.from('fLaC\x00\x00\x00\x22')).mime, 'audio/flac')
  assert.equal(sniffFile(Buffer.from('ID3\x04\x00\x00')).mime, 'audio/mpeg')
  // 没有任何容器头的 MPEG 帧同步：FF FB。
  assert.equal(sniffFile(Buffer.from([0xff, 0xfb, 0x90, 0x64])).mime, 'audio/mpeg')
})

test('弱图片签名必须通过结构校验，普通文本不会被误判成图片', () => {
  assert.equal(sniffFile(Buffer.from('BMW notes')).kind, 'text')
  assert.equal(sniffFile(Buffer.from('GIF8 notes')).kind, 'text')
  assert.equal(sniffFile(Buffer.from('GIF87')).kind, 'text')
  // 合法 GIF：GIF89a 六字节签名。
  assert.equal(sniffFile(Buffer.from('GIF89a\x01\x00\x01\x00')).mime, 'image/gif')
  // 合法 BMP：保留字段为 0、DIB 头合法、像素偏移合理。
  const bmp = Buffer.alloc(54)
  bmp.write('BM', 0, 'ascii')
  bmp.writeUInt32LE(54, 2)
  bmp.writeUInt32LE(54, 10)
  bmp.writeUInt32LE(40, 14)
  assert.equal(sniffFile(bmp).mime, 'image/bmp')
  // ICO 需要非零图像数量。
  assert.equal(sniffFile(Buffer.from([0, 0, 1, 0, 0, 0])).kind, 'binary')
  assert.equal(sniffFile(Buffer.from([0, 0, 1, 0, 1, 0, 16, 16])).mime, 'image/x-icon')
})
