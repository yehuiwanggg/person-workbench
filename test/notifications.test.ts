import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NOTIFICATION_PRESETS,
  normalizeNotificationSettings,
} from '../src/shared/settings'
import { consumeSseChunk, sseFrameData } from '../src/shared/sse'
import { TurnEndGate } from '../src/main/notifications/task-notifications'

test('提示音配置缺省值完整', () => {
  assert.equal(DEFAULT_NOTIFICATION_SETTINGS.enabled, true)
  assert.equal(DEFAULT_NOTIFICATION_SETTINGS.preset, 'system')
  assert.equal(DEFAULT_NOTIFICATION_SETTINGS.volume, 0.8)
  assert.equal(new Set(NOTIFICATION_PRESETS.map((item) => item.id)).size, NOTIFICATION_PRESETS.length)
})

test('提示音配置夹紧音量和未知预设', () => {
  assert.deepEqual(normalizeNotificationSettings({ enabled: false, preset: 'soft', volume: 1.4 }), {
    enabled: false,
    preset: 'soft',
    volume: 1,
  })
  assert.deepEqual(normalizeNotificationSettings({ preset: 'unknown', volume: Number.NaN }), {
    enabled: true,
    preset: 'system',
    volume: 0.8,
  })
  assert.deepEqual(normalizeNotificationSettings(null), DEFAULT_NOTIFICATION_SETTINGS)
})

test('SSE 分帧能把被拆开的 data 拼回来', () => {
  const first = consumeSseChunk('', 'data: {"type":"session","running":')
  assert.equal(first.frames.length, 0)
  assert.equal(first.buffer, 'data: {"type":"session","running":')
  const second = consumeSseChunk(first.buffer, 'false}\n\ndata: {"type":"hello"}\n\n')
  assert.equal(second.frames.length, 2)
  assert.equal(sseFrameData(second.frames[0] ?? ''), '{"type":"session","running":false}')
  assert.equal(second.buffer, '')
})

test('SSE 忽略注释帧并处理多行 data', () => {
  assert.equal(sseFrameData(': keepalive'), null)
  assert.equal(sseFrameData('data: one\ndata: two'), 'one\ntwo')
})

test('同一轮结束只触发一次提示音', () => {
  const gate = new TurnEndGate()
  assert.equal(gate.accept('s1', true), false)
  assert.equal(gate.accept('s1', false), true)
  assert.equal(gate.accept('s1', false), false)
  assert.equal(gate.accept('s2', false), true)
  assert.equal(gate.accept('s1', true), false)
  assert.equal(gate.accept('s1', false), true)
})