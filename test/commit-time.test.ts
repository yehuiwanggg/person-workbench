import assert from 'node:assert/strict'
import test from 'node:test'
import { commitTimeText } from '../src/shared/commit-time'

const now = new Date('2026-12-18T10:00:00+08:00')

test('今天的提交只显示时分', () => {
  assert.deepEqual(commitTimeText('2026-12-18T08:56:44+08:00', now), {
    text: '08:56',
    full: '2026-12-18 08:56',
  })
})

test('今年的提交显示月-日与时:分', () => {
  assert.deepEqual(commitTimeText('2026-01-05T09:07:00+08:00', now), {
    text: '01-05 09:07',
    full: '2026-01-05 09:07',
  })
})

test('跨年的提交显示完整日期', () => {
  assert.equal(commitTimeText('2025-12-31T23:00:00+08:00', now).text, '2025-12-31')
})

test('解析不了的时间原样展示（兼容旧版插件的相对时间）', () => {
  assert.deepEqual(commitTimeText('39 minutes ago', now), {
    text: '39 minutes ago',
    full: '39 minutes ago',
  })
})
