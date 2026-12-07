import test from 'node:test'
import assert from 'node:assert/strict'
import { pickScreenSource } from '../src/main/screenshot/source-pick'

const sources = [
  { id: 'screen-a', displayId: '100', width: 1920, height: 1080 },
  { id: 'screen-b', displayId: '200', width: 1920, height: 1080 },
]

test('优先按 display_id 选源', () => {
  const picked = pickScreenSource(sources, '200', 1920, 1080, new Set())
  assert.ok(picked)
  assert.equal(picked.id, 'screen-b')
})

test('display_id 缺失时按宽高比回退，并跳过已经用过的源', () => {
  const unnamed = [
    { id: 'screen-1', displayId: '', width: 1920, height: 1080 },
    { id: 'screen-2', displayId: '', width: 1920, height: 1080 },
  ]
  const first = pickScreenSource(unnamed, '100', 1920, 1080, new Set())
  assert.ok(first)
  assert.equal(first.id, 'screen-1')
  const second = pickScreenSource(unnamed, '200', 1920, 1080, new Set(['screen-1']))
  assert.ok(second)
  assert.equal(second.id, 'screen-2')
})

test('只有重复源时不会把同一张图分给第二块屏', () => {
  const one = [{ id: 'only', displayId: '', width: 1920, height: 1080 }]
  assert.equal(pickScreenSource(one, '100', 1920, 1080, new Set()), one[0])
  assert.equal(pickScreenSource(one, '200', 1920, 1080, new Set(['only'])), null)
})