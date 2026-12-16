import { randomBytes } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename, extname, resolve } from 'node:path'

/**
 * 本地媒体服务：<video>/<img> 需要可 Range 请求的 HTTP 地址，不能用 file://。
 * 只监听 127.0.0.1，且只提供 VideoService 登记过的绝对路径；token 把 URL 和
 * 磁盘路径解耦，渲染层拿不到任意文件读取能力。
 */
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
}

function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
): void {
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const info = statSync(filePath)
  if (!info.isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const mime = MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  const headers: Record<string, string | number> = {
    'content-type': mime,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  }
  const range = req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (!match) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    let start = match[1] ? Number(match[1]) : 0
    let end = match[2] ? Number(match[2]) : info.size - 1
    if (!match[1] && match[2]) {
      const suffix = Number(match[2])
      start = Math.max(0, info.size - suffix)
      end = info.size - 1
    }
    if (start > end || start >= info.size) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    end = Math.min(end, info.size - 1)
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${info.size}`,
      'content-length': end - start + 1,
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(filePath, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStream(filePath).pipe(res)
}

export class VideoMediaServer {
  private server: Server | null = null
  private port = 0
  private readonly tokenByPath = new Map<string, string>()
  private readonly pathByToken = new Map<string, string>()

  async start(): Promise<string> {
    if (this.server) return this.baseUrl
    const server = createServer((req, res) => {
      try {
        const method = req.method ?? 'GET'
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
        const filePath = this.pathByToken.get(match[1])
        if (!filePath) {
          res.writeHead(404)
          res.end()
          return
        }
        serveFile(req, res, filePath)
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
      throw new Error('视频媒体服务启动失败')
    }
    this.port = address.port
    return this.baseUrl
  }

  get baseUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}` : ''
  }

  register(filePath: string): string | null {
    if (!this.port) return null
    const absolute = resolve(filePath)
    if (!existsSync(absolute)) return null
    let token = this.tokenByPath.get(absolute)
    if (!token) {
      token = randomBytes(12).toString('hex')
      this.tokenByPath.set(absolute, token)
      this.pathByToken.set(token, absolute)
    }
    return `${this.baseUrl}/media/${token}/${encodeURIComponent(basename(absolute))}`
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = 0
    this.tokenByPath.clear()
    this.pathByToken.clear()
    if (!server) return
    await new Promise<void>((done) => server.close(() => done()))
  }
}
