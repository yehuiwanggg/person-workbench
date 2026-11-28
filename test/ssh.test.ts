import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyHostFingerprint } from '../src/shared/ssh'

test('pins the fingerprint shown at confirmation and preserves an existing pin', () => {
  assert.equal(verifyHostFingerprint('A', '')?.code, 'HOST_KEY_UNKNOWN')
  assert.equal(verifyHostFingerprint('A', '', 'A'), null)
  assert.equal(verifyHostFingerprint('B', '', 'A')?.code, 'HOST_KEY_MISMATCH')
  assert.equal(verifyHostFingerprint('B', 'A', 'B')?.code, 'HOST_KEY_MISMATCH')
})
