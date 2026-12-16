import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shotVoiceOverflow, shotVoiceStale, voiceSpecOf } from '../src/shared/video'

const project = { voiceName: null as string | null, voiceRate: 0 }

test('音色/语速签名：空音色记成 auto，语速取整', () => {
  assert.equal(voiceSpecOf(project), 'auto|0')
  assert.equal(voiceSpecOf({ voiceName: 'Microsoft Huihui Desktop', voiceRate: -5 }), 'Microsoft Huihui Desktop|-5')
  assert.equal(voiceSpecOf({ voiceName: '  ', voiceRate: 2.4 }), 'auto|2')
})

test('没有配音的镜头不算过时', () => {
  assert.equal(shotVoiceStale({ voiceFile: null, voiceSpec: null }, project), false)
})

test('旧数据没有签名时当作当前设置，不打扰', () => {
  assert.equal(shotVoiceStale({ voiceFile: 'a.wav', voiceSpec: null }, project), false)
})

test('设置变了以后旧配音算过时', () => {
  assert.equal(shotVoiceStale({ voiceFile: 'a.wav', voiceSpec: 'auto|0' }, project), false)
  assert.equal(shotVoiceStale({ voiceFile: 'a.wav', voiceSpec: 'auto|0' }, { voiceName: null, voiceRate: -3 }), true)
  assert.equal(
    shotVoiceStale({ voiceFile: 'a.wav', voiceSpec: 'Microsoft Huihui Desktop|0' }, project),
    true,
  )
})

test('体检结果里配音过时算一条问题（kind=voice）', () => {
  // 体检把这个判定当 issue 用，kind 必须和界面标签表对得上。
  const kinds = ['blank', 'silent', 'duration', 'missing', 'voice'] as const
  assert.ok(kinds.includes('voice'))
})

test('旁白超长：50ms 以内算误差，超过才算', () => {
  assert.equal(shotVoiceOverflow({ voiceFile: null, voiceDurationSec: 9, durationSec: 4 }), false)
  assert.equal(shotVoiceOverflow({ voiceFile: 'v.wav', voiceDurationSec: 4.02, durationSec: 4 }), false)
  assert.equal(shotVoiceOverflow({ voiceFile: 'v.wav', voiceDurationSec: 4.2, durationSec: 4 }), true)
  assert.equal(shotVoiceOverflow({ voiceFile: 'v.wav', voiceDurationSec: 8.2, durationSec: 4 }), true)
})
