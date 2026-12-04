import test from 'node:test'
import assert from 'node:assert/strict'
import { canClaimPort, shouldAdoptExternalPort } from '../lib/port-claim.js'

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

const adoptBase = {
  initialPortOpen: true,
  portReleased: false,
  reachable: true,
  childAlive: true,
  waitedMs: 12_000,
}

test('外部进程一直占着端口：过了宽限期后按已在运行处理', () => {
  assert.equal(shouldAdoptExternalPort(adoptBase), true)
})

test('宽限期内不急着认成外部进程', () => {
  assert.equal(shouldAdoptExternalPort({ ...adoptBase, waitedMs: 3_000 }), false)
})

test('端口已释放或没在监听时不按外部进程处理', () => {
  assert.equal(shouldAdoptExternalPort({ ...adoptBase, portReleased: true }), false)
  assert.equal(shouldAdoptExternalPort({ ...adoptBase, reachable: false }), false)
})

test('本次子进程已退出或端口本来空闲时不按外部进程处理', () => {
  assert.equal(shouldAdoptExternalPort({ ...adoptBase, childAlive: false }), false)
  assert.equal(shouldAdoptExternalPort({ ...adoptBase, initialPortOpen: false }), false)
})
