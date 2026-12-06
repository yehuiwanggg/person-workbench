import assert from 'node:assert/strict'
import test from 'node:test'
import type { Stats } from 'ssh2'
import { uploadRemoteFile } from '../src/main/ssh/sftp-upload'
import { verifyHostFingerprint } from '../src/shared/ssh'

test('pins the fingerprint shown at confirmation and preserves an existing pin', () => {
  assert.equal(verifyHostFingerprint('A', '')?.code, 'HOST_KEY_UNKNOWN')
  assert.equal(verifyHostFingerprint('A', '', 'A'), null)
  assert.equal(verifyHostFingerprint('B', '', 'A')?.code, 'HOST_KEY_MISMATCH')
  assert.equal(verifyHostFingerprint('B', 'A', 'B')?.code, 'HOST_KEY_MISMATCH')
})

function fakeSftp(options: { interrupted?: boolean; noAtomicRename?: boolean; existing?: boolean } = {}) {
  const target = '/deploy/app.jar'
  const files = new Map(options.existing === false ? [] : [[target, 'old']])
  const client: Parameters<typeof uploadRemoteFile>[0] = {
    lstat(path, callback) {
      const attrs = { isFile: () => true, mode: 0o100755 } as Stats
      const error = files.has(path) ? undefined : Object.assign(new Error('missing'), { code: 2 })
      callback(error, attrs)
    },
    fastPut(_local, remote, _options, callback) {
      assert.notEqual(remote, target)
      assert.match(remote, /^\/deploy\/\.workbench-upload-.*\.tmp$/)
      files.set(remote, options.interrupted ? 'partial' : 'new')
      callback(options.interrupted ? new Error('interrupted') : undefined)
    },
    chmod(path, mode, callback) {
      assert.ok(files.has(path))
      assert.equal(mode, 0o755)
      callback()
    },
    rename(from, to, callback) {
      assert.equal(files.has(to), false)
      files.set(to, files.get(from)!)
      files.delete(from)
      callback()
    },
    ext_openssh_rename(from, to, callback) {
      assert.equal(files.get(to), 'old')
      if (options.noAtomicRename) throw new Error('Server does not support this extended request')
      files.set(to, files.get(from)!)
      files.delete(from)
      callback()
    },
    unlink(path, callback) {
      assert.notEqual(path, target)
      files.delete(path)
      callback()
    },
  }
  return { client, files, target }
}

test('interrupted overwrite preserves the original and removes the partial upload', async () => {
  const { client, files, target } = fakeSftp({ interrupted: true })
  await assert.rejects(uploadRemoteFile(client, 'app.jar', target, true, () => {}), /interrupted/)
  assert.deepEqual([...files], [[target, 'old']])
})

test('a server without atomic overwrite preserves the original', async () => {
  const { client, files, target } = fakeSftp({ noAtomicRename: true })
  await assert.rejects(uploadRemoteFile(client, 'app.jar', target, true, () => {}), /不支持原子覆盖/)
  assert.deepEqual([...files], [[target, 'old']])
})

test('a complete overwrite replaces the original, and normal upload refuses existing names', async () => {
  const { client, files, target } = fakeSftp()
  await assert.rejects(uploadRemoteFile(client, 'app.jar', target, false, () => {}), /已存在/)
  assert.deepEqual([...files], [[target, 'old']])
  await uploadRemoteFile(client, 'app.jar', target, true, () => {})
  assert.deepEqual([...files], [[target, 'new']])
})

test('a new file can be uploaded without the atomic overwrite extension', async () => {
  const { client, files, target } = fakeSftp({ noAtomicRename: true, existing: false })
  await uploadRemoteFile(client, 'app.jar', target, false, () => {})
  assert.deepEqual([...files], [[target, 'new']])
})
