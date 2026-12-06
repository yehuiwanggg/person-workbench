import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLineIndex, readLineWindow } from '../src/main/files/text-index'

test('LF 文本按行切分，末尾换行不额外造空行', () => {
  const bytes = Buffer.from('a\nb\nc\n')
  const index = buildLineIndex(bytes, 'utf8')
  assert.equal(index.offsets.length, 3)
  assert.deepEqual(readLineWindow(bytes, index, 0, 10), ['a', 'b', 'c'])
})

test('CRLF 识别并去掉行尾回车', () => {
  const bytes = Buffer.from('a\r\nb\r\n')
  const index = buildLineIndex(bytes, 'utf8')
  assert.equal(index.lineEnding, 'crlf')
  assert.deepEqual(readLineWindow(bytes, index, 0, 10), ['a', 'b'])
})

test('中文多字节字符按完整行解码', () => {
  const bytes = Buffer.from('第一行\n第二行\n', 'utf8')
  const index = buildLineIndex(bytes, 'utf8')
  assert.deepEqual(readLineWindow(bytes, index, 0, 10), ['第一行', '第二行'])
})

test('窗口起点与数量被夹取，越界不报错', () => {
  const bytes = Buffer.from('1\n2\n3\n4\n')
  const index = buildLineIndex(bytes, 'utf8')
  assert.deepEqual(readLineWindow(bytes, index, 2, 2), ['3', '4'])
  assert.deepEqual(readLineWindow(bytes, index, 99, 2), [])
  assert.deepEqual(readLineWindow(bytes, index, 0, 1), ['1'])
})

test('GBK 文本按行解码', () => {
  // “中文”的 GBK 编码：D6 D0 CE C4。
  const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a, 0x61])
  const index = buildLineIndex(bytes, 'gbk')
  assert.deepEqual(readLineWindow(bytes, index, 0, 10), ['中文', 'a'])
})

test('UTF-16LE 行索引与解码', () => {
  const bytes = Buffer.from('\uFEFFa\nb\n', 'utf16le')
  const index = buildLineIndex(bytes, 'utf16le')
  assert.deepEqual(readLineWindow(bytes, index, 0, 10), ['a', 'b'])
})

test('较大文件只建立索引，窗口读取保持正确', () => {
  const lines = Array.from({ length: 20_000 }, (_, index) => `line-${index}`)
  const bytes = Buffer.from(`${lines.join('\n')}\n`)
  const index = buildLineIndex(bytes, 'utf8')
  assert.equal(index.offsets.length, 20_000)
  assert.deepEqual(readLineWindow(bytes, index, 19_998, 2), ['line-19998', 'line-19999'])
})