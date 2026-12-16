import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { jimengProvider } from '../src/main/video/providers/ark'
import { klingProvider } from '../src/main/video/providers/kling'
import { wanxiangProvider } from '../src/main/video/providers/wanxiang'
import type { ProviderRuntimeConfig, VideoGenerationInput } from '../src/main/video/providers/types'

/**
 * 云 Provider 的本地契约测试。
 *
 * 没有真实 key，但适配器所有的网络行为都能用一个假服务器验证：提交 → 轮询 →
 * 拿到地址 → 下载落盘。厂商那边的字段名/路径写错，这类测试能直接抓出来。
 */

// 参数名以下划线开头：适配器里有几处不需要读请求体，eslint 只认这种写法。
type Handler = (_req: { method: string; url: string; body: string }) => { status?: number; body?: string; headers?: Record<string, string> }

async function startServer(handler: Handler): Promise<{ baseUrl: string; close: () => Promise<void>; requests: string[] }> {
  const requests: string[] = []
  let server: Server
  await new Promise<void>((resolve) => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk.toString('utf8') })
      req.on('end', () => {
        requests.push(`${req.method ?? 'GET'} ${req.url ?? '/'}`)
        const result = handler({ method: req.method ?? 'GET', url: req.url ?? '/', body })
        res.writeHead(result.status ?? 200, { 'content-type': 'application/json', ...(result.headers ?? {}) })
        res.end(result.body ?? '{}')
      })
    })
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server!.address()
  if (!address || typeof address === 'string') throw new Error('server failed')
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    requests,
    // fetch 默认走 keep-alive：只 close() 会一直等连接释放，测试进程挂住不退出。
    close: () => new Promise<void>((done) => {
      server.closeAllConnections?.()
      server.close(() => done())
    }),
  }
}

/** 假视频字节：只要能原样保存下来即可。 */
const FAKE_MP4 = Buffer.from('fake-mp4-bytes-for-provider-contract-test')

function configOf(id: ProviderRuntimeConfig['id'], baseUrl: string, secrets: Record<string, string>): ProviderRuntimeConfig {
  return {
    id,
    baseUrl,
    model: '',
    workflowJson: '',
    secrets,
    pricing: { amount: 10, unit: '次', note: '测试价' },
    pollIntervalMs: 10,
  }
}

function generationInput(): VideoGenerationInput {
  return {
    shotId: 'shot-1',
    title: '镜 1',
    prompt: '山间晨雾',
    negativePrompt: '',
    durationSec: 5,
    aspect: '16:9',
    resolution: '1280x720',
    width: 1280,
    height: 720,
    seed: 1,
    model: '',
  }
}

async function withTempDir<T>(run: (_dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'provider-contract-'))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

test('可灵：提交 → 轮询 → 下载，落到临时目录', async () => {
  let polls = 0
  const server = await startServer(({ method, url }) => {
    // 列表查询（test 用）和提交任务（generate 用）路径相同，只能靠方法区分。
    if (method === 'POST' && url === '/v1/videos/text2video') {
      return { body: JSON.stringify({ code: 0, data: { task_id: 'k-1' } }) }
    }
    if (method === 'GET' && url.startsWith('/v1/videos/text2video?')) return { body: JSON.stringify({ code: 0 }) }
    if (url.includes('/v1/videos/text2video/k-1')) {
      polls += 1
      if (polls === 1) return { body: JSON.stringify({ code: 0, data: { task_status: 'processing' } }) }
      return { body: JSON.stringify({ code: 0, data: { task_status: 'succeed', task_result: { videos: [{ url: `${server.baseUrl.replace('/__never__', '')}/download/k.mp4` }] } } }) }
    }
    if (url.startsWith('/download/')) return { body: FAKE_MP4.toString('latin1'), headers: { 'content-type': 'video/mp4' } }
    return { status: 404, body: '{}' }
  })
  try {
    const config = configOf('kling', server.baseUrl, { accessKey: 'ak', secretKey: 'sk' })
    const tested = await klingProvider.test(config)
    assert.equal(tested.ok, true, tested.message)
    const result = await withTempDir((dir) => klingProvider.generate!(generationInput(), config, {
      signal: new AbortController().signal,
      tempDir: dir,
      onProgress: () => undefined,
    }).then(async (generated) => ({ ...generated, bytes: await readFile(generated.filePath) })))
    assert.equal(result.kind, 'video')
    assert.equal(result.remoteTaskId, 'k-1')
    assert.deepEqual(result.bytes, FAKE_MP4)
    assert.ok(polls >= 2, `应该轮询了至少两次，实际 ${String(polls)}`)
  } finally {
    await server.close()
  }
})

test('可灵：鉴权失败时 test 给出可读错误，generate 抛任务错误', async () => {
  const server = await startServer(({ method }) => {
    if (method === 'POST') return { body: JSON.stringify({ code: 1001, message: 'app key invalid' }) }
    return { body: JSON.stringify({ code: 1001, message: 'app key invalid' }) }
  })
  try {
    const config = configOf('kling', server.baseUrl, { accessKey: 'bad', secretKey: 'bad' })
    const tested = await klingProvider.test(config)
    assert.equal(tested.ok, false)
    assert.match(tested.message, /app key invalid/)
    await withTempDir(async (dir) => {
      await assert.rejects(
        () => klingProvider.generate!(generationInput(), config, { signal: new AbortController().signal, tempDir: dir, onProgress: () => undefined }),
        /app key invalid/,
      )
    })
  } finally {
    await server.close()
  }
})

test('即梦（方舟）：提交 → 轮询 succeeded → 下载', async () => {
  const server = await startServer(({ url }) => {
    if (url.includes('page_num')) return { body: JSON.stringify({ items: [] }) }
    if (url === '/contents/generations/tasks') return { body: JSON.stringify({ id: 'ark-1', status: 'queued' }) }
    if (url.includes('/contents/generations/tasks/ark-1')) {
      return { body: JSON.stringify({ id: 'ark-1', status: 'succeeded', content: { video_url: `${server.baseUrl}/download/ark.mp4` } }) }
    }
    if (url.startsWith('/download/')) return { body: FAKE_MP4.toString('latin1'), headers: { 'content-type': 'video/mp4' } }
    return { status: 404, body: '{}' }
  })
  try {
    const config = configOf('jimeng', server.baseUrl, { apiKey: 'ak' })
    const tested = await jimengProvider.test(config)
    assert.equal(tested.ok, true, tested.message)
    const result = await withTempDir((dir) => jimengProvider.generate!(generationInput(), config, {
      signal: new AbortController().signal,
      tempDir: dir,
      onProgress: () => undefined,
    }).then(async (generated) => ({ ...generated, bytes: await readFile(generated.filePath) })))
    assert.equal(result.remoteTaskId, 'ark-1')
    assert.deepEqual(result.bytes, FAKE_MP4)
  } finally {
    await server.close()
  }
})

test('即梦（方舟）：任务失败时抛出任务里的原因', async () => {
  const server = await startServer(({ url }) => {
    if (url === '/contents/generations/tasks') return { body: JSON.stringify({ id: 'ark-2' }) }
    if (url.includes('/tasks/ark-2')) return { body: JSON.stringify({ id: 'ark-2', status: 'failed', error: { message: '内容审核未通过' } }) }
    return { body: '{}' }
  })
  try {
    const config = configOf('jimeng', server.baseUrl, { apiKey: 'ak' })
    await withTempDir(async (dir) => {
      await assert.rejects(
        () => jimengProvider.generate!(generationInput(), config, { signal: new AbortController().signal, tempDir: dir, onProgress: () => undefined }),
        /内容审核未通过/,
      )
    })
  } finally {
    await server.close()
  }
})

test('通义万相：任务成功后返回 video_url 并下载', async () => {
  const server = await startServer(({ url }) => {
    if (url.includes('/api/v1/tasks/00000000')) return { body: JSON.stringify({ code: 'InvalidTaskId' }) }
    if (url === '/api/v1/services/aigc/video-generation/video-synthesis') return { body: JSON.stringify({ output: { task_id: 'wx-1', task_status: 'PENDING' } }) }
    if (url.includes('/api/v1/tasks/wx-1')) {
      return { body: JSON.stringify({ output: { task_id: 'wx-1', task_status: 'SUCCEEDED', video_url: `${server.baseUrl}/download/wx.mp4` } }) }
    }
    if (url.startsWith('/download/')) return { body: FAKE_MP4.toString('latin1'), headers: { 'content-type': 'video/mp4' } }
    return { status: 404, body: '{}' }
  })
  try {
    const config = configOf('wanxiang', server.baseUrl, { apiKey: 'sk-sp-test' })
    const result = await withTempDir((dir) => wanxiangProvider.generate!(generationInput(), config, {
      signal: new AbortController().signal,
      tempDir: dir,
      onProgress: () => undefined,
    }).then(async (generated) => ({ ...generated, bytes: await readFile(generated.filePath) })))
    assert.equal(result.remoteTaskId, 'wx-1')
    assert.deepEqual(result.bytes, FAKE_MP4)
  } finally {
    await server.close()
  }
})
