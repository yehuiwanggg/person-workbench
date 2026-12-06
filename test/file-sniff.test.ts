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