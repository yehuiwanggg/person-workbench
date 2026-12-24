import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename, resolve } from 'node:path'

/**
 * 本地媒体服务：<video>/<img>/pdf.js 需要可 Range 请求的 HTTP 地址，不能用 file://。
 * 只监听 127.0.0.1，且只提供调用方显式登记过的绝对路径；token 把 URL 和磁盘路径
 * 解耦，渲染层拿到 URL 也不能读取任意文件。
 *
 * 渲染层可能是 file:// 来源，pdf.js 跨源取文件需要 CORS，所以响应带
 * Access-Control-Allow-Origin: *。调用方必须在登记前自己做路径边界校验。
 */
export interface MediaEntry {
  path: string
  mime: string
}

function parseRange(
  range: string,
  size: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!match) return null
  let start = match[1] ? Number(match[1]) : 0
  let end = match[2] ? Number(match[2]) : size - 1
  if (!match[1] && match[2]) {
    const suffix = Number(match[2])
    start = Math.max(0, size - suffix)
    end = size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  if (start > end || start >= size) return null
  end = Math.min(end, size - 1)
  return { start, end }
}

function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  entry: MediaEntry,
): void {
  if (!existsSync(entry.path)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const info = statSync(entry.path)
  if (!info.isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const headers: Record<string, string | number> = {
    'content-type': entry.mime,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'content-range, content-length, accept-ranges',
    'x-content-type-options': 'nosniff',
  }
  const range = req.headers.range
  if (range) {
    const parsed = parseRange(range, info.size)
    if (!parsed) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    const { start, end } = parsed
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${info.size}`,
      'content-length': end - start + 1,
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const stream = createReadStream(entry.path, { start, end })
    res.on('close', () => stream.destroy())
    stream.on('error', () => res.destroy())
    stream.pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(entry.path)
  res.on('close', () => stream.destroy())
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}

export class LocalMediaServer {
  private static readonly MAX_ENTRIES = 512
  private server: Server | null = null
  private port = 0
  private readonly tokenByKey = new Map<string, string>()
  private readonly entryByToken = new Map<string, MediaEntry>()
  private readonly defaultMime: (filePath: string) => string

  constructor(defaultMime: (filePath: string) => string = () => 'application/octet-stream') {
    this.defaultMime = defaultMime
  }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl
    const server = createServer((req, res) => {
      try {
        const method = req.method ?? 'GET'
        if (method === 'OPTIONS') {
          res.writeHead(204, {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': 'Range',
            'access-control-max-age': '600',
          })
          res.end()
          return
        }
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const match = /^\/media\/([a-f0-9]+)\/[^/]*$/.exec(url.pathname)
        if (!match) {
          res.writeHead(404)
          res.end()
          return
        }
        const entry = this.entryByToken.get(match[1])
        if (!entry) {
          res.writeHead(404)
          res.end()
          return
        }
        serveFile(req, res, entry)
      } catch {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolveStart, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolveStart())
    })
    this.server = server
    const address = server.address()
    if (!address || typeof address === 'string') {
      server.close()
      this.server = null
      throw new Error('本地媒体服务启动失败')
    }
    this.port = address.port
    return this.baseUrl
  }

  get baseUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}` : ''
  }

  register(filePath: string, mime?: string): string | null {
    if (!this.port) return null
    const absolute = resolve(filePath)
    if (!existsSync(absolute)) return null
    const type = mime || this.defaultMime(absolute)
    const key = `${absolute}\0${type}`
    let token = this.tokenByKey.get(key)
    if (!token) {
      // 令牌表做简单 FIFO 淘汰：预览过的文件很多时不让内存和可访问面无限增长。
      while (this.entryByToken.size >= LocalMediaServer.MAX_ENTRIES) {
        const oldest = this.entryByToken.keys().next().value
        if (oldest === undefined) break
        const evicted = this.entryByToken.get(oldest)
        this.entryByToken.delete(oldest)
        if (evicted) this.tokenByKey.delete(`${evicted.path}\0${evicted.mime}`)
      }
      token = randomBytes(16).toString('hex')
      this.tokenByKey.set(key, token)
      this.entryByToken.set(token, { path: absolute, mime: type })
    }
    return `${this.baseUrl}/media/${token}/${encodeURIComponent(basename(absolute))}`
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = 0
    this.tokenByKey.clear()
    this.entryByToken.clear()
    if (!server) return
    await new Promise<void>((done) => server.close(() => done()))
  }
}
