import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shotNeedsRegen } from '../src/shared/video'

function shot(overrides: Partial<Parameters<typeof shotNeedsRegen>[0]> = {}): Parameters<typeof shotNeedsRegen>[0] {
  return { assetKind: 'video', assetFile: 'a.mp4', assetDurationSec: 4, durationSec: 4, ...overrides }
}

test('长度一致时不需要重生成', () => {
  assert.equal(shotNeedsRegen(shot()), false)
})

test('差 0.25s 以内算编码误差，不重生成', () => {
  assert.equal(shotNeedsRegen(shot({ assetDurationSec: 4.2 })), false)
  assert.equal(shotNeedsRegen(shot({ assetDurationSec: 3.8 })), false)
})

test('画面比设定短或长都要重生成', () => {
  assert.equal(shotNeedsRegen(shot({ assetDurationSec: 3.8, durationSec: 7.6 })), true)
  assert.equal(shotNeedsRegen(shot({ assetDurationSec: 10, durationSec: 4 })), true)
})

test('探测不到时长、没有素材、图片素材都不误报', () => {
  assert.equal(shotNeedsRegen(shot({ assetDurationSec: null })), false)
  assert.equal(shotNeedsRegen(shot({ assetFile: null })), false)
  assert.equal(shotNeedsRegen(shot({ assetKind: 'image' })), false)
})
