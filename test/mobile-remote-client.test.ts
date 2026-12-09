import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ControlPlaneClient, ControlPlaneError } from '../src/main/mobile-remote/client'
import { normalizeServerUrl } from '../src/main/mobile-remote/url'

async function withServer(
  handler: (_req: { url?: string; method?: string; headers: Record<string, string>; body: string }) => {
    status: number
    body?: string
    headers?: Record<string, string>
  },
  run: (_baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const result = handler({
        url: req.url,
        method: req.method,
        headers: req.headers as Record<string, string>,
        body,
      })
      res.writeHead(result.status, { 'content-type': 'application/json', ...result.headers })
      res.end(result.body ?? '')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('normalizeServerUrl 去掉末尾斜杠、查询和片段', () => {
  assert.equal(normalizeServerUrl(' https://cp.example.com/ '), 'https://cp.example.com')
  assert.equal(normalizeServerUrl('https://cp.example.com/base/?x=1#top'), 'https://cp.example.com/base')
})

test('normalizeServerUrl 拒绝空值和非法协议', () => {
  assert.throws(() => normalizeServerUrl('  '), /请填写控制面地址/)
  assert.throws(() => normalizeServerUrl('not a url'), /格式不正确/)
  assert.throws(() => normalizeServerUrl('ftp://cp.example.com'), /只支持 http \/ https/)
})

test('ControlPlaneClient 透传 Authorization 并把错误体映射成 ControlPlaneError', async () => {
  let seenAuth = ''
  await withServer(
    (req) => {
      seenAuth = req.headers.authorization ?? ''
      if (req.url === '/cp/v1/me') {
        return {
          status: 401,
          body: JSON.stringify({ error: { code: 'token_expired', message: '登录已过期' } }),
        }
      }
      return { status: 200, body: JSON.stringify({ user: { id: 'usr_1' } }) }
    },
    async (baseUrl) => {
      const client = new ControlPlaneClient(`${baseUrl}/`)
      await assert.rejects(
        () => client.me('access-token'),
        (error: unknown) => {
          assert.ok(error instanceof ControlPlaneError)
          assert.equal(error.status, 401)
          assert.equal(error.code, 'token_expired')
          assert.equal(error.message, '登录已过期')
          return true
        },
      )
      assert.equal(seenAuth, 'Bearer access-token')
    },
  )
})

test('ControlPlaneClient 心跳发送工作台密钥和版本号', async () => {
  let secret = ''
  let version = ''
  await withServer(
    (req) => {
      secret = req.headers['x-workbench-secret'] ?? ''
      version = String(JSON.parse(req.body).version ?? '')
      return { status: 200, body: JSON.stringify({ ok: true, serverTime: '2026-12-09T08:00:00.000Z' }) }
    },
    async (baseUrl) => {
      const client = new ControlPlaneClient(baseUrl)
      const result = await client.heartbeat('wb_1', 'workbench-secret', '0.1.0')
      assert.equal(result.ok, true)
      assert.equal(result.serverTime, '2026-12-09T08:00:00.000Z')
      assert.equal(secret, 'workbench-secret')
      assert.equal(version, '0.1.0')
    },
  )
})

test('ControlPlaneClient 对 204 返回 undefined', async () => {
  await withServer(
    () => ({ status: 204 }),
    async (baseUrl) => {
      const client = new ControlPlaneClient(baseUrl)
      assert.equal(await client.revokeDevice('access-token', 'dev_1'), undefined)
    },
  )
})
