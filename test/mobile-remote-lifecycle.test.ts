import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { ControlPlaneClient, ControlPlaneError } from '../src/main/mobile-remote/client'
import { MobileRemoteService } from '../src/main/mobile-remote/service'
import { MobileRemoteStore, type StoreSnapshot } from '../src/main/mobile-remote/store'
import { RemoteGatewayService } from '../src/main/remote-gateway/access'

test('并发刷新合并为一次，过期拒绝清理本地授权', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const snapshot: StoreSnapshot = {
    serverUrl: 'http://localhost', workbench: null,
    account: { id: 'u', username: 'test', displayName: 'Test', instanceRole: 'user', personalOrgId: null },
    tokens: { accessToken: 'old', refreshToken: 'r1', accessExpiresAt: 0 },
  }
  t.mock.method(MobileRemoteStore.prototype, 'snapshot', () => ({ ...snapshot }))
  t.mock.method(MobileRemoteStore.prototype, 'setTokens', (next: StoreSnapshot['tokens']) => { snapshot.tokens = next })
  t.mock.method(MobileRemoteStore.prototype, 'clearSession', () => { snapshot.tokens = null })
  const refresh = t.mock.method(ControlPlaneClient.prototype, 'refresh', async (token: string) => {
    if (token === 'r2') throw new ControlPlaneError(401, 'expired', 'expired')
    return { accessToken: 'new', refreshToken: 'r2', expiresIn: 600 }
  })
  t.mock.method(ControlPlaneClient.prototype, 'listDevices', async (token: string) => {
    assert.equal(token, 'new')
    return { devices: [] }
  })
  const clearBinding = t.mock.fn()
  const service = new MobileRemoteService(dir, 'test', {
    port: () => 0, publicUrl: () => '', clearBinding, bindWorkbench() {}, removeDevices() {},
  })
  t.after(() => service.dispose())
  await Promise.all([service.listDevices(), service.listDevices()])
  assert.equal(refresh.mock.callCount(), 1)
  snapshot.tokens!.accessExpiresAt = 0
  await assert.rejects(service.listDevices(), /登录已过期/)
  assert.equal(snapshot.tokens, null)
  assert.equal(clearBinding.mock.callCount(), 1)
})

test('跨工作台撤销仅清理指定设备，换工作台不继承任何旧令牌', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gateway = new RemoteGatewayService(dir, join(dir, 'remote'))
  const binding = { workbenchId: 'a', controlPlaneUrl: 'http://localhost' }
  gateway.bindWorkbench(binding)
  const file = join(dir, 'remote', 'gateway-access.json')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...read(), devices: [{ id: 'phone' }, { id: 'tablet' }] }))
  gateway.removeDevices(['phone'])
  gateway.bindWorkbench(binding)
  assert.deepEqual(read().devices, [{ id: 'tablet' }])
  assert.deepEqual(read().revokedDeviceIds, ['phone'])
  gateway.bindWorkbench({ ...binding, workbenchId: 'b' })
  assert.deepEqual(read().devices, [])
})
