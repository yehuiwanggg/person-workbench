import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { QueuedTaskRunner, type ClaimedQueuedTask } from '../src/main/mobile-remote/queued-task-runner'

async function withBridge(
  handler: (body: { sessionId: string; prompt: string; requestId: string; idempotency: string }) => { status: number; body?: unknown },
  run: (port: number, seen: Array<{ sessionId: string; prompt: string; requestId: string; idempotency: string; auth: string }>) => Promise<void>,
) {
  const seen: Array<{ sessionId: string; prompt: string; requestId: string; idempotency: string; auth: string }> = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const match = /^\/remote-bridge\/sessions\/([^/]+)\/prompt$/.exec(url.pathname)
      const body = raw ? JSON.parse(raw) as { content?: Array<{ text?: string }>; requestId?: string } : {}
      const seenItem = {
        sessionId: match ? decodeURIComponent(match[1]!) : '',
        prompt: body.content?.[0]?.text ?? '',
        requestId: body.requestId ?? '',
        idempotency: String(req.headers['idempotency-key'] ?? ''),
        auth: String(req.headers.authorization ?? ''),
      }
      seen.push(seenItem)
      const result = handler(seenItem)
      res.writeHead(result.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result.body ?? { ok: true }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await run(port, seen)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function makeDir(port: number) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-qtask-'))
  mkdirSync(join(dir, 'remote'), { recursive: true })
  writeFileSync(join(dir, 'remote', 'control.json'), JSON.stringify({ port, token: 'bridge-token' }))
  return dir
}

test('QueuedTaskRunner 领取任务后按 requestId 发到会话并回传成功', async () => {
  const task: ClaimedQueuedTask = { id: 'qtask-1', sessionId: 's1', prompt: '写日报', title: '', expiresAt: '' }
  await withBridge(
    () => ({ status: 202, body: { ok: true, accepted: true } }),
    async (port, seen) => {
      const dir = makeDir(port)
      const completed: Array<{ taskId: string; ok: boolean }> = []
      let calls = 0
      const runner = new QueuedTaskRunner({
        userDataDir: dir,
        credentials: () => ({ workbenchId: 'wb1', secret: 'secret' }),
        claim: async () => {
          calls += 1
          return { task: calls === 1 ? task : null }
        },
        complete: async (_wb, _secret, taskId, result) => {
          completed.push({ taskId, ok: result.ok })
        },
        intervalMs: 60_000,
      })
      try {
        await runner.poll()
        assert.equal(seen.length, 1)
        assert.deepEqual(seen[0], {
          sessionId: 's1',
          prompt: '写日报',
          requestId: 'qtask-1',
          idempotency: 'qtask-1',
          auth: 'Bearer bridge-token',
        })
        assert.deepEqual(completed, [{ taskId: 'qtask-1', ok: true }])
      } finally {
        runner.dispose()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})

test('桥拒绝时回传失败原因，不抛错中断后续轮询', async () => {
  const task: ClaimedQueuedTask = { id: 'qtask-2', sessionId: 'missing', prompt: '继续', title: '', expiresAt: '' }
  await withBridge(
    () => ({ status: 404, body: { error: { code: 'not_found', message: '会话不存在或不可用' } } }),
    async (port) => {
      const dir = makeDir(port)
      const completed: Array<{ taskId: string; ok: boolean; error?: string }> = []
      let calls = 0
      const runner = new QueuedTaskRunner({
        userDataDir: dir,
        credentials: () => ({ workbenchId: 'wb1', secret: 'secret' }),
        claim: async () => {
          calls += 1
          return { task: calls === 1 ? task : null }
        },
        complete: async (_wb, _secret, taskId, result) => {
          completed.push({ taskId, ok: result.ok, error: result.error })
        },
        intervalMs: 60_000,
      })
      try {
        await runner.poll()
        assert.deepEqual(completed, [{ taskId: 'qtask-2', ok: false, error: '会话不存在或不可用' }])
      } finally {
        runner.dispose()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})

test('执行成功但回传失败时不把任务上报为 failed', async () => {
  const task: ClaimedQueuedTask = { id: 'qtask-3', sessionId: 's1', prompt: '继续', title: '', expiresAt: '' }
  await withBridge(
    () => ({ status: 202, body: { ok: true, accepted: true } }),
    async (port) => {
      const dir = makeDir(port)
      const completed: Array<{ taskId: string; ok: boolean; error?: string }> = []
      let calls = 0
      const runner = new QueuedTaskRunner({
        userDataDir: dir,
        credentials: () => ({ workbenchId: 'wb1', secret: 'secret' }),
        claim: async () => {
          calls += 1
          return { task: calls === 1 ? task : null }
        },
        complete: async (_wb, _secret, taskId, result) => {
          completed.push({ taskId, ok: result.ok, error: result.error })
          if (result.ok) throw new Error('控制面断网')
        },
        intervalMs: 60_000,
      })
      try {
        await runner.poll()
        assert.deepEqual(completed, [{ taskId: 'qtask-3', ok: true, error: undefined }])
      } finally {
        runner.dispose()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
