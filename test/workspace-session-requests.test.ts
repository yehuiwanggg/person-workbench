import assert from 'node:assert/strict'
import test from 'node:test'
import { reuseWorkspaceSessionRequest } from '../src/renderer/src/features/dev-workbench/workspace-session-requests'

test('rapidly switching back to a workspace reuses its pending request', async () => {
  const pending = new Map<string, Promise<string | null>>()
  const first = reuseWorkspaceSessionRequest(pending, 3180, 'D:/Projects/A', async () => 'session-a')
  const other = reuseWorkspaceSessionRequest(pending, 3180, 'D:/Projects/B', async () => 'session-b')
  const back = reuseWorkspaceSessionRequest(pending, 3180, 'd:\\projects\\a\\', async () => {
    assert.fail('must reuse the pending request')
  })
  const restarted = reuseWorkspaceSessionRequest(pending, 3181, 'D:/Projects/A', async () => 'session-new-engine')
  assert.equal(back, first)
  assert.deepEqual(await Promise.all([first, other, back, restarted]), [
    'session-a', 'session-b', 'session-a', 'session-new-engine',
  ])
  assert.equal(pending.size, 0)
})

test('a failed session request can be retried', async () => {
  const pending = new Map<string, Promise<string | null>>()
  await assert.rejects(reuseWorkspaceSessionRequest(pending, 3180, 'D:/Projects/A', async () => {
    throw new Error('engine unavailable')
  }), /engine unavailable/)
  assert.equal(pending.size, 0)
  assert.equal(
    await reuseWorkspaceSessionRequest(pending, 3180, 'D:/Projects/A', async () => 'session-a'),
    'session-a',
  )
})
