import assert from 'node:assert/strict'
import test from 'node:test'
import { GatewayAccess } from '../lib/access.js'
import { hashToken } from '../lib/device-tokens.js'

function accessWith(policy) {
  return new GatewayAccess('C:\\remote', {
    readFile: () => JSON.stringify(policy),
  })
}

function request(address, authorization) {
  return {
    socket: { remoteAddress: address },
    headers: authorization ? { authorization } : {},
  }
}

test('本机回环不需要令牌', () => {
  const access = accessWith({ lanEnabled: false, token: '' })
  assert.equal(access.check(request('127.0.0.1')).ok, true)
  assert.equal(access.check(request('::1')).ok, true)
})

test('带浏览器头的回环请求不再免令牌', () => {
  const access = accessWith({ lanEnabled: false, token: 'secret-token' })
  const withOrigin = {
    socket: { remoteAddress: '127.0.0.1' },
    headers: { origin: 'http://127.0.0.1:5173' },
  }
  assert.equal(access.check(withOrigin).status, 401)
  const withFetchMetadata = {
    socket: { remoteAddress: '127.0.0.1' },
    headers: { 'sec-fetch-mode': 'same-origin' },
  }
  assert.equal(access.check(withFetchMetadata).status, 401)
  const authorized = {
    socket: { remoteAddress: '127.0.0.1' },
    headers: { origin: 'http://127.0.0.1:5173', authorization: 'Bearer secret-token' },
  }
  assert.equal(access.check(authorized).ok, true)
})

test('未开启局域网时远端请求被拒绝', () => {
  const access = accessWith({ lanEnabled: false, token: 'secret' })
  const decision = access.check(request('192.168.1.20'))
  assert.equal(decision.ok, false)
  assert.equal(decision.status, 403)
  assert.equal(decision.code, 'loopback_only')
})

test('未开启局域网时携带已配对设备令牌的远端请求也被拒绝', () => {
  const access = accessWith({
    lanEnabled: false,
    token: 'secret',
    devices: [{ id: 'dev-1', tokenHash: hashToken('device-token') }],
  })
  const decision = access.check(request('192.168.1.20', 'Bearer device-token'))
  assert.equal(decision.ok, false)
  assert.equal(decision.status, 403)
  assert.equal(decision.code, 'loopback_only')
})

test('开启局域网后必须带正确 Bearer 令牌', () => {
  const access = accessWith({ lanEnabled: true, token: 'secret-token' })
  assert.equal(access.check(request('192.168.1.20')).status, 401)
  assert.equal(access.check(request('192.168.1.20', 'Bearer wrong')).status, 401)
  assert.equal(access.check(request('192.168.1.20', 'Bearer secret-token')).ok, true)
})

test('配置文件不存在或损坏时按关闭处理', () => {
  const access = new GatewayAccess('C:\\remote', {
    readFile: () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(access.isLanEnabled(), false)
  assert.equal(access.check(request('192.168.1.20')).status, 403)
})
