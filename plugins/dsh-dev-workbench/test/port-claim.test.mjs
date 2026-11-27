import test from 'node:test'
import assert from 'node:assert/strict'
import { canClaimPort } from '../lib/port-claim.js'

const base = {
  initialPortOpen: false,
  portReleased: false,
  portHint: 5173,
  port: 5173,
  childAlive: true,
  status: 'starting',
}

test('未预先占用时允许认领', () => {
  assert.equal(canClaimPort(base), true)
})

test('启动前已占用且尚未释放的同一端口不能认领', () => {
  assert.equal(canClaimPort({ ...base, initialPortOpen: true }), false)
})

test('预先占用的端口释放后可以认领', () => {
  assert.equal(canClaimPort({ ...base, initialPortOpen: true, portReleased: true }), true)
})

test('进程退出后不能认领', () => {
  assert.equal(canClaimPort({ ...base, childAlive: false }), false)
  assert.equal(canClaimPort({ ...base, status: 'exited' }), false)
})

test('vite 自动换到新端口时不受旧端口基线影响', () => {
  assert.equal(canClaimPort({ ...base, initialPortOpen: true, port: 5174 }), true)
})