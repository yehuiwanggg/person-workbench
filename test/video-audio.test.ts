import assert from 'node:assert/strict'
import { test } from 'node:test'
import { musicTrackSeconds, overflowShots, planVoiceSegments, wavInfo } from '../src/shared/audio'

/** 造一段最小可用的 PCM WAV 头 + 指定长度的 data。 */
function makeWav(dataBytes: number, sampleRate = 22050, channels = 1, bits = 16): Uint8Array {
  const byteRate = sampleRate * channels * (bits / 8)
  const buffer = new Uint8Array(44 + dataBytes)
  const view = new DataView(buffer.buffer)
  const write = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) buffer[offset + i] = text.charCodeAt(i)
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, channels * (bits / 8), true)
  view.setUint16(34, bits, true)
  write(36, 'data')
  view.setUint32(40, dataBytes, true)
  return buffer
}

test('从 WAV 头算出时长和格式', () => {
  const info = wavInfo(makeWav(44_100))  // 22050Hz 单声道 16bit：每秒 44100 字节
  assert.ok(info)
  assert.equal(info.durationSec, 1)
  assert.equal(info.sampleRate, 22050)
  assert.equal(info.channels, 1)
  assert.equal(info.bitsPerSample, 16)
})

test('不是 RIFF/WAVE 的字节返回 null', () => {
  assert.equal(wavInfo(new TextEncoder().encode('not a wav file at all, definitely not')), null)
  assert.equal(wavInfo(new Uint8Array(10)), null)
})

test('配音时间轴只取已完成镜头，并按顺序补齐时长', () => {
  const plan = planVoiceSegments([
    { index: 2, durationSec: 4, voiceFile: 'b.wav', voiceDurationSec: 3.5, status: 'done' },
    { index: 1, durationSec: 3, voiceFile: null, voiceDurationSec: 0, status: 'done' },
    { index: 3, durationSec: 5, voiceFile: 'c.wav', voiceDurationSec: 5, status: 'idle' },
  ])
  assert.deepEqual(plan, [
    { index: 1, durationSec: 3, voiceFile: null, voiceDurationSec: 0 },
    { index: 2, durationSec: 4, voiceFile: 'b.wav', voiceDurationSec: 3.5 },
  ])
})

test('配音超过镜头时长的镜头能被挑出来', () => {
  const plan = planVoiceSegments([
    { index: 1, durationSec: 2, voiceFile: 'a.wav', voiceDurationSec: 3.2, status: 'done' },
    { index: 2, durationSec: 4, voiceFile: 'b.wav', voiceDurationSec: 2, status: 'done' },
    { index: 3, durationSec: 2, voiceFile: null, voiceDurationSec: 0, status: 'done' },
  ])
  assert.deepEqual(overflowShots(plan).map((item) => item.index), [1])
})

test('配乐时长按已完成镜头的总时长算，没有镜头时退回目标时长', () => {
  const done = [
    { durationSec: 4, status: 'done' as const },
    { durationSec: 3.5, status: 'done' as const },
    { durationSec: 9, status: 'idle' as const },
  ]
  assert.equal(musicTrackSeconds(done, 20), 7.5)
  assert.equal(musicTrackSeconds([], 45), 45)
  // 兜底值也要落在合理区间：太短的音乐没有意义，太长会拖慢导出。
  assert.equal(musicTrackSeconds([], 0), 3)
  assert.equal(musicTrackSeconds([], 9999), 600)
})
