import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportIsStale, type VideoShot } from '../src/shared/video'

const shot = (updatedAt: number, status: VideoShot['status'] = 'done') =>
  ({ updatedAt, status }) as Pick<VideoShot, 'updatedAt' | 'status'>

test('没导出过时永远不算过期', () => {
  assert.equal(exportIsStale(null, [shot(9_999)]), false)
  assert.equal(exportIsStale(0, [shot(9_999)]), false)
})

test('导出后改过的镜头会让成片过期', () => {
  assert.equal(exportIsStale(1000, [shot(500), shot(1500)]), true)
})

test('导出后只有失败/待生成镜头变动，不算过期', () => {
  assert.equal(exportIsStale(1000, [shot(500), shot(1500, 'error'), shot(1500, 'idle')]), false)
})

test('导出后没改动就不算过期', () => {
  assert.equal(exportIsStale(1000, [shot(500), shot(1000)]), false)
})
