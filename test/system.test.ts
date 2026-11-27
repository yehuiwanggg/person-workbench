import test from 'node:test'
import assert from 'node:assert/strict'
import { cpuUsagePercent, usagePercent } from '../src/shared/system'

test('cpuUsagePercent uses the delta between samples', () => {
  // 上一次 idle 80 / total 100，这次 idle 90 / total 120：delta total 20，idle 10，占用 50%。
  assert.equal(cpuUsagePercent({ idle: 80, total: 100 }, { idle: 90, total: 120 }), 50)
})

test('cpuUsagePercent returns 0 when no time has passed', () => {
  assert.equal(cpuUsagePercent({ idle: 10, total: 20 }, { idle: 10, total: 20 }), 0)
})

test('cpuUsagePercent clamps malformed deltas', () => {
  assert.equal(cpuUsagePercent({ idle: 100, total: 100 }, { idle: 80, total: 120 }), 100)
})

test('usagePercent clamps to 0..100 and handles zero total', () => {
  assert.equal(usagePercent(0, 0), 0)
  assert.equal(usagePercent(-1, 100), 0)
  assert.equal(usagePercent(50, 100), 50)
  assert.equal(usagePercent(120, 100), 100)
})