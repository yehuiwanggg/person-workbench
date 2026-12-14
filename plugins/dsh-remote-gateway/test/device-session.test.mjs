import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { GatewayAccess } from '../lib/access.js'
import { handleRequest, PREFIX } from '../lib/router.js'
import { hashToken } from '../lib/device-tokens.js'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const publicJwk = publicKey.export({ format: 'jwk' })
const KID = 'test-kid'

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/** 按控制面的签名方式手工签 JWT（EdDSA + kid），不引入 jose 依赖。 */
function signGrant(payload) {
  const header = b64({ alg: 'EdDSA', typ: 'JWT', kid: KID })
  const body = b64(payload)
  const signature = sign(null, Buffer.from(`${header}.${body}`), privateKey)
  return `${header}.${body}.${signature.toString('base64url')}`
}

let pairSeq = 0
function upToDatePayload(overrides = {}) {
  pairSeq += 1
  return {
    sub: 'dev_phone1',
    aud: 'wb_test',
    pairId: `pair_${pairSeq}`,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 120,
    ...overrides,
  }
}

function fakeUpstream() {
  return {
    health: async () => ({ ok: true }),
    listSessions: async () => ({ ok: true, items: [] }),
    async readBody(request) {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      if (chunks.length === 0) return null
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    },
  }
}

function remoteDirWith(policy) {
  const dir = mkdtempSync(join(tmpdir(), 'pw-gateway-'))
  writeFileSync(join(dir, 'gateway-access.json'), JSON.stringify(policy), { mode: 0o600 })
  return dir
}

async function withServers(options, callback) {
  const jwksServer = createServer((req, res) => {
    const body = JSON.stringify({ keys: [{ ...publicJwk, kid: KID, use: 'sig', alg: 'EdDSA' }] })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(body)
  })
  await new Promise((resolve) => jwksServer.listen(0, '127.0.0.1', resolve))
  const jwksPort = jwksServer.address().port
  const dir = remoteDirWith({
    lanEnabled: true,
    token: '',
    workbenchId: 'wb_test',
    controlPlaneUrl: `http://127.0.0.1:${jwksPort}`,
    devices: [],
  })
  const access = new GatewayAccess(dir)
  const server = createServer((req, res) => {
    void handleRequest(req, res, fakeUpstream(), access)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await callback({ port, dir, access })
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await new Promise((resolve) => jwksServer.close(resolve))
  }
}

test('配对凭证换成设备令牌，文件里只存哈希', async () => {
  await withServers({}, async ({ port, dir }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signGrant(upToDatePayload())}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '我的手机' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.workbenchId, 'wb_test')
    assert.ok(body.deviceToken.length >= 32)
    const headers = { authorization: `Bearer ${body.deviceToken}`, 'x-pw-proxy': 'relay' }
    for (const path of ['/health', '/workbench']) {
      const url = `http://127.0.0.1:${port}${PREFIX}${path}`
      const health = await fetch(url, { headers: { ...headers, 'x-pw-workbench-id': 'wb_test' } })
      assert.equal((await health.json()).workbench.id, 'wb_test')
      const wrong = await fetch(url, { headers: { ...headers, 'x-pw-workbench-id': 'wb_other' } })
      assert.equal(wrong.status, 409)
    }

    const policy = JSON.parse(readFileSync(join(dir, 'gateway-access.json'), 'utf8'))
    assert.equal(policy.devices.length, 1)
    assert.equal(policy.devices[0].id, 'dev_phone1')
    assert.equal(policy.devices[0].name, '我的手机')
    assert.equal(policy.devices[0].tokenHash, hashToken(body.deviceToken))
    assert.equal(JSON.stringify(policy).includes(body.deviceToken), false)
  })
})

test('同一张配对凭证不能重复兑换', async () => {
  await withServers({}, async ({ port }) => {
    const grant = signGrant(upToDatePayload({ pairId: 'pair_replay' }))
    const first = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${grant}` },
    })
    assert.equal(first.status, 200)
    const second = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${grant}` },
    })
    assert.equal(second.status, 409)
    assert.equal((await second.json()).error.code, 'pair_already_used')
  })
})

test('设备令牌可以访问远端路径，无令牌被拒绝', async () => {
  await withServers({}, async ({ port, access }) => {
    const exchanged = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signGrant(upToDatePayload())}` },
    })
    const { deviceToken } = await exchanged.json()

    const denied = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`, {
      headers: { 'x-pw-proxy': 'guard' },
    })
    assert.equal(denied.status, 401)

    const granted = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`, {
      headers: { 'x-pw-proxy': 'guard', authorization: `Bearer ${deviceToken}` },
    })
    assert.equal(granted.status, 200)
    const decision = access.check(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: { authorization: `Bearer ${deviceToken}` },
      },
      { remote: true },
    )
    assert.equal(decision.ok, true)
    assert.equal(decision.device?.id, 'dev_phone1')
  })
})

test('配对凭证过期或不属于本机工作台时被拒绝', async () => {
  await withServers({}, async ({ port, dir }) => {
    const expired = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${signGrant(upToDatePayload({ exp: Math.floor(Date.now() / 1000) - 5 }))}`,
      },
    })
    assert.equal(expired.status, 401)

    const wrongAudience = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signGrant(upToDatePayload({ aud: 'wb_other' }))}` },
    })
    assert.equal(wrongAudience.status, 403)

    const policy = JSON.parse(readFileSync(join(dir, 'gateway-access.json'), 'utf8'))
    assert.equal(policy.devices.length, 0)
  })
})

test('没绑定控制面时 device-session 返回 409', async () => {
  const dir = remoteDirWith({ lanEnabled: false, token: '', devices: [] })
  const access = new GatewayAccess(dir)
  const server = createServer((req, res) => {
    void handleRequest(req, res, fakeUpstream(), access)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/device-session`, { method: 'POST' })
    assert.equal(response.status, 409)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})