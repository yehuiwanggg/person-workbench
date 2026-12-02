import test from 'node:test'
import assert from 'node:assert/strict'
import {
  APP_CAPABILITIES,
  DEFAULT_WORKBENCH,
  WORKBENCHES,
  isWorkbenchArea,
  isWorkbenchId,
  parseWorkbenchArea,
  parseWorkbenchId,
  workbenchLabel,
  workbenchTitle,
} from '../src/shared/workbench'

test('工作台定义固定为开发、设计、记忆三项', () => {
  assert.deepEqual(WORKBENCHES.map(item => item.id), ['dev', 'design', 'memory'])
  assert.equal(DEFAULT_WORKBENCH, 'dev')
  assert.equal(WORKBENCHES.find(item => item.id === 'design')?.status, 'ready')
  assert.equal(WORKBENCHES.find(item => item.id === 'memory')?.status, 'ready')
})

test('工作台 id 只接受三个已知值，其余回退开发', () => {
  assert.equal(isWorkbenchId('dev'), true)
  assert.equal(isWorkbenchId('design'), true)
  assert.equal(isWorkbenchId('memory'), true)
  assert.equal(isWorkbenchId('shell'), false)
  assert.equal(isWorkbenchId(null), false)
  assert.equal(parseWorkbenchId('memory'), 'memory')
  assert.equal(parseWorkbenchId('unknown'), 'dev')
  assert.equal(parseWorkbenchId(undefined), 'dev')
})

test('活动区域额外允许壳层', () => {
  assert.equal(isWorkbenchArea('shell'), true)
  assert.equal(isWorkbenchArea('dev'), true)
  assert.equal(isWorkbenchArea('design'), true)
  assert.equal(isWorkbenchArea('other'), false)
  assert.equal(parseWorkbenchArea('shell'), 'shell')
  assert.equal(parseWorkbenchArea('oops'), 'shell')
})

test('能力清单 id 唯一、所属区域合法', () => {
  const ids = new Set<string>()
  for (const capability of APP_CAPABILITIES) {
    assert.equal(capability.id.trim(), capability.id)
    assert.equal(ids.has(capability.id), false, `重复能力：${capability.id}`)
    ids.add(capability.id)
    assert.equal(isWorkbenchArea(capability.workbench), true, `非法区域：${capability.id}`)
    assert.ok(capability.title.trim(), `缺少标题：${capability.id}`)
  }
  assert.ok(ids.has('dev.workspace'))
  assert.ok(ids.has('memory.overview'))
  assert.ok(ids.has('memory.project'))
  assert.equal(ids.has('memory.hindsight'), false)
  assert.ok(ids.has('shell.screenshot'))
})

test('设计画布与原型已落地，素材仍保持计划状态', () => {
  const design = APP_CAPABILITIES.filter(item => item.workbench === 'design')
  assert.ok(design.length > 0)
  assert.equal(design.find(item => item.id === 'design.canvas')?.status, 'ready')
  assert.equal(design.find(item => item.id === 'design.prototype')?.status, 'ready')
  assert.equal(design.find(item => item.id === 'design.assets')?.status, 'planned')
})

test('工作台标题与短标签可用于 tab 和活动徽标', () => {
  assert.equal(workbenchTitle('dev'), '开发工作台')
  assert.equal(workbenchTitle('shell'), '应用')
  assert.equal(workbenchLabel('memory'), '记忆')
  assert.equal(workbenchLabel('shell'), '应用')
})