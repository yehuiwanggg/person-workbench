import assert from 'node:assert/strict'
import test from 'node:test'
import { recordScopeFor } from '../src/renderer/src/features/dev-workbench/record-scope'

test('项目记录只切到当前工作区内的项目，离开工作区回退到工作区', () => {
  assert.equal(recordScopeFor('D:\\work\\app', 'D:\\work'), 'D:\\work\\app')
  assert.equal(recordScopeFor('D:\\work\\app', 'D:\\WORK'), 'D:\\work\\app')
  assert.equal(recordScopeFor('D:\\other\\app', 'D:\\work'), 'D:\\work')
  assert.equal(recordScopeFor(null, 'D:\\work'), 'D:\\work')
  assert.equal(recordScopeFor('D:\\work', 'D:\\work'), 'D:\\work')
  assert.equal(recordScopeFor('D:\\work', null), null)
})