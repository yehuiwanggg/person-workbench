import assert from 'node:assert/strict'
import { test } from 'node:test'
import { consumeSseChunk, sseFrameData } from '../src/shared/sse'

test('一帧被拆成两个网络分片时只在第二个分片产出', () => {
  const first = consumeSseChunk('', 'data: {"type":"server"}\n')
  assert.deepEqual(first.frames, [])
  assert.equal(first.buffer, 'data: {"type":"server"}\n')

  const second = consumeSseChunk(first.buffer, '\n')
  assert.deepEqual(second.frames, ['data: {"type":"server"}'])
  assert.equal(second.buffer, '')
})

test('一个分片里有多帧时全部按顺序产出', () => {
  const result = consumeSseChunk('', 'data: a\n\ndata: b\n\n')
  assert.deepEqual(result.frames, ['data: a', 'data: b'])
  assert.equal(result.buffer, '')
})

test('CRLF 分帧与心跳注释不会当成事件', () => {
  const result = consumeSseChunk('', ': keepalive\r\n\r\ndata: {"type":"state"}\r\n\r\n')
  assert.deepEqual(result.frames, [': keepalive', 'data: {"type":"state"}'])
  assert.equal(sseFrameData(': keepalive'), null)
})

test('多行 data 用换行拼接，并去掉一个前导空格', () => {
  assert.equal(sseFrameData('data: first\ndata:  second'), 'first\n second')
})