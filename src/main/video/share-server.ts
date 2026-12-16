import { createReadStream, existsSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { basename, resolve } from 'node:path'

/**
 * 成片分享服务：让手机在同一个局域网里直接看成片。
 *
 * 和媒体服务（127.0.0.1）不同，这个服务要监听 0.0.0.0 才能被手机访问，所以：
 * - 只提供显式登记过的文件，不做目录浏览；
 * - 路径里带随机 token，链接泄漏也只是某一条成片；
 * - 默认关闭，用户点「分享」才启动，可随时停止。
 */

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.srt': 'text/plain; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
}

/** 取一个局域网 IPv4；没有就退回 127.0.0.1（只能本机看）。 */
export function lanAddress(): string {
  const groups = networkInterfaces()
  const candidates: string[] = []
  for (const list of Object.values(groups)) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue
      candidates.push(item.address)
    }
  }
  // 常见家用/办公网段优先，避免选到虚拟网卡。
  const preferred = candidates.find((ip) => /^192\.168\./.test(ip))
    ?? candidates.find((ip) => /^10\./.test(ip))
    ?? candidates.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip))
  return preferred ?? candidates[0] ?? '127.0.0.1'
}

function serveFile(req: IncomingMessage, res: ServerResponse, filePath: string, download: boolean): void {
  if (!existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const info = statSync(filePath)
  if (!info.isFile()) {
    res.writeHead(404)
    res.end()
    return
  }
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
  const headers: Record<string, string | number> = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  }
  if (download) headers['content-disposition'] = `attachment; filename="${encodeURIComponent(basename(filePath))}"`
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
    if (req.method === 'HEAD') { res.end(); return }
    createReadStream(filePath, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') { res.end(); return }
  createReadStream(filePath).pipe(res)
}

export interface ShareEntry {
  name: string
  path: string
}

export class VideoShareServer {
  private server: Server | null = null
  private port = 0
  private token = ''
  private files = new Map<string, string>()
  private ip = ''

  /** 启动（或更新）分享：只对外提供这批文件。 */
  async start(entries: ShareEntry[]): Promise<{ ip: string; port: number; token: string }> {
    this.files = new Map(entries.map((entry) => [entry.name, resolve(entry.path)]))
    if (this.server && this.port) {
      return { ip: this.ip, port: this.port, token: this.token }
    }
    this.token = randomBytes(9).toString('hex')
    const server = createServer((req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        // /s/<token>/<文件名>；可加 ?download=1 让手机直接存文件。
        const match = /^\/s\/([a-f0-9]+)\/(.+)$/.exec(url.pathname)
        if (!match || match[1] !== this.token) {
          res.writeHead(404)
          res.end()
          return
        }
        const name = decodeURIComponent(match[2])
        const filePath = this.files.get(name)
        if (!filePath) {
          res.writeHead(404)
          res.end()
          return
        }
        serveFile(req, res, filePath, url.searchParams.get('download') === '1')
      } catch {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((resolveStart, rejectStart) => {
      server.once('error', rejectStart)
      server.listen(0, '0.0.0.0', () => resolveStart())
    })
    const address = server.address()
    if (!address || typeof address === 'string') {
      server.close()
      throw new Error('成片分享服务启动失败')
    }
    this.server = server
    this.port = address.port
    this.ip = lanAddress()
    return { ip: this.ip, port: this.port, token: this.token }
  }

  /** 某条成片（及其字幕/封面）的分享地址。 */
  urlOf(name: string, extra = ''): string {
    if (!this.port) return ''
    return `http://${this.ip}:${this.port}/s/${this.token}/${encodeURIComponent(name)}${extra}`
  }

  get active(): boolean {
    return Boolean(this.server && this.port)
  }

  get names(): string[] {
    return [...this.files.keys()]
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.port = 0
    this.files.clear()
    if (!server) return
    await new Promise<void>((done) => server.close(() => done()))
  }
}
