import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BridgeControlReader } from '../lib/control-reader.js'
import { BridgeUpstream } from '../lib/upstream.js'

async function withBridgeServer(handler, callback) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await callback(port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('control.json 的 token 会作为 Bearer 发给桥', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-control-'))
  try {
    await withBridgeServer((req, res) => {
      assert.equal(req.headers.authorization, 'Bearer secret-token')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, plugin: 'dsh-remote-bridge' }))
    }, async (port) => {
      writeFileSync(join(dir, 'control.json'), JSON.stringify({ port, token: 'secret-token', pid: process.pid }))
      const upstream = new BridgeUpstream(new BridgeControlReader(dir, { ttlMs: 0 }))
      const health = await upstream.health()
      assert.equal(health.ok, true)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('control.json 缺失时返回可重试的 503', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-missing-'))
  try {
    const upstream = new BridgeUpstream(new BridgeControlReader(dir, { ttlMs: 0 }))
    await assert.rejects(() => upstream.health(), (error) => {
      assert.equal(error.status, 503)
      assert.equal(error.code, 'bridge_unavailable')
      return true
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('followSession 在客户端断开时中止上游连接', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-follow-'))
  let upstreamClosed
  const closed = new Promise((resolve) => {
    upstreamClosed = resolve
  })
  try {
    await withBridgeServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('event: snapshot\ndata: {"cursor":1}\n\n')
      req.on('close', upstreamClosed)
    }, async (port) => {
      writeFileSync(join(dir, 'control.json'), JSON.stringify({ port, token: 'secret-token', pid: process.pid }))
      const upstream = new BridgeUpstream(new BridgeControlReader(dir, { ttlMs: 0 }))
      const controller = new AbortController()
      const iterator = upstream.followSession('session-x', { signal: controller.signal })
      const first = await iterator.next()
      assert.equal(first.value.event, 'snapshot')
      controller.abort()
      await Promise.race([
        closed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('上游连接未关闭')), 1000)),
      ])
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
