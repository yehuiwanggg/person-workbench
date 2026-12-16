import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseFfmpegProgress } from '../src/main/video/render/ffmpeg'

test('从 -progress 输出里取最新进度', () => {
  const chunk = [
    'frame=12',
    'out_time_ms=500000',
    'speed=1.2x',
    'frame=48',
    'out_time_ms=2000000',
    'progress=continue',
  ].join('\n')
  // out_time_ms 是微秒：2_000_000µs / 10s = 0.2
  assert.equal(parseFfmpegProgress(chunk, 10), 0.2)
})

test('进度封顶 1，超出时长的部分按完成处理', () => {
  assert.equal(parseFfmpegProgress('out_time_ms=99000000', 10), 1)
})

test('没有时间戳或时长无效时返回 null', () => {
  assert.equal(parseFfmpegProgress('progress=continue', 10), null)
  assert.equal(parseFfmpegProgress('out_time_ms=1000000', 0), null)
  assert.equal(parseFfmpegProgress('out_time_ms=1000000', Number.NaN), null)
})

test('多段输出只认最后一条时间戳', () => {
  const chunk = 'out_time_ms=1000000\nout_time_ms=3000000\nout_time_ms=4000000'
  assert.equal(parseFfmpegProgress(chunk, 10), 0.4)
})
