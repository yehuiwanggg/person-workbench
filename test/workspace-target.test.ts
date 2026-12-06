import assert from 'node:assert/strict'
import test from 'node:test'
import { restoreWorkspaceTarget } from '../src/renderer/src/features/dev-workbench/workspace-target'

test('workspace refresh preserves the active tab and recognizes equivalent paths', () => {
  const root = 'D:/projects/next'
  const active = 'D:/projects/current/app'
  assert.equal(restoreWorkspaceTarget(root, active, root, root, ['d:\\projects\\current\\app\\']), active)
  assert.equal(restoreWorkspaceTarget(root, 'd:\\projects\\next', root, null, []), 'd:\\projects\\next')
})

test('workspace restore uses the saved open tab before the first tab or scanned target', () => {
  const root = 'D:/projects/next'
  const preferred = root + '/web'
  const open = ['D:/projects/first', 'D:/projects/last']
  assert.equal(restoreWorkspaceTarget(root, null, preferred, open[1], open), open[1])
  assert.equal(restoreWorkspaceTarget(root, null, preferred, 'D:/projects/closed', open), open[0])
  assert.equal(restoreWorkspaceTarget(root, null, preferred, 'D:/projects/closed', []), preferred)
  assert.equal(restoreWorkspaceTarget(root, null, undefined, null, []), root)
})
