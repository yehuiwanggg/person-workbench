import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { serveDesignFile } from './static-server.js'

const IDLE_MS = 30 * 60 * 1000
const TOKEN_QUERY = 'k'

/**
 * 本机在局域网里的 IPv4：优先私有网段，虚拟网卡（docker/veth/vmnet 等）靠后。
 * 没有可用地址（只连了回环）时返回空串，上层据此提示“没有局域网地址”。
 */
export function lanAddress(ifaces = networkInterfaces()) {
  const candidates = []
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const item of list || []) {
      const v4 = item.family === 'IPv4' || item.family === 4
      if (!v4 || item.internal || /^169\.254\./.test(item.address)) continue
      const priv = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)
      const virtual = /^(utun|bridge|vmnet|vbox|docker|veth|tailscale|zt|llw|awdl)/i.test(name)
      candidates.push({ ip: item.address, score: (priv ? 0 : 10) + (virtual ? 6 : 0) })
    }
  }
  candidates.sort((left, right) => left.score - right.score)
  return candidates.length ? candidates[0].ip : ''
}

function sameToken(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8')
  const b = Buffer.from(String(right ?? ''), 'utf8')
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

function cookieOf(header, name) {
  const raw = String(header || '')
  for (const part of raw.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim()
  }
  return ''
}

function deny(res, status = 403) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(status === 403 ? 'forbidden' : 'not found')
}

/**
 * 手机预览：在局域网开一个独立入口。
 *
 * - 只监听本机局域网地址（不是 0.0.0.0），Host 必须正好是这个地址和端口，挡 DNS 重绑定；
 * - 链接带一次性口令 ?k=，第一次访问换成 HttpOnly Cookie 后跳回不带口令的地址，
 *   口令不留在手机历史里；没有口令/Cookie 一律 403；
 * - 30 分钟没有任何请求自动关（手机锁屏、用户忘了关都不至于一直暴露）；
 * - 只读：GET/HEAD，路径仍走 serveDesignFile 的 realpath 边界校验。
 */
export class DesignShare {
  constructor({ root, file = '', onClose, log } = {}) {
    this.root = resolve(root)
    this.file = file
    this.onClose = onClose
    this.log = log ?? (() => {})
    this.server = null
    this.ip = ''
    this.port = 0
    this.token = ''
    this.cookie = ''
    this.startedAt = 0
    this.lastSeen = 0
    this.timer = null
    this.closed = true
  }

  async open() {
    const ip = lanAddress()
    if (!ip) throw new Error('没有局域网地址，手机和电脑需要连同一个网络')
    this.ip = ip
    this.token = randomBytes(16).toString('base64url')
    this.server = createServer((req, res) => {
      try {
        this.handle(req, res)
      } catch (error) {
        this.log(`share: ${error instanceof Error ? error.message : String(error)}`)
        try {
          if (!res.headersSent) deny(res, 500)
          else res.destroy()
        } catch {
          // 连接已经断了。
        }
      }
    })
    this.server.on('clientError', (_error, socket) => socket.destroy())
    await new Promise((resolvePromise, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, ip, () => resolvePromise())
    })
    this.port = this.server.address().port
    // Cookie 不分端口，带上端口免得同时开两个设计目录时互相顶掉。
    this.cookie = `pw_design_${this.port}`
    this.startedAt = Date.now()
    this.lastSeen = this.startedAt
    this.closed = false
    this.timer = setInterval(() => this.sweep(), 60 * 1000)
    this.timer.unref?.()
    return this.status()
  }

  url() {
    const rel = String(this.file || 'index.html').replace(/^\/+/, '')
    return `http://${this.ip}:${this.port}/${rel}?${TOKEN_QUERY}=${this.token}`
  }

  status() {
    return {
      on: !this.closed,
      ip: this.ip,
      port: this.port,
      file: this.file,
      url: this.closed ? '' : this.url(),
      startedAt: this.startedAt,
    }
  }

  updateFile(file) {
    if (typeof file === 'string' && file) this.file = file
  }

  sweep() {
    if (this.closed) return
    if (Date.now() - this.lastSeen <= IDLE_MS) return
    this.close('idle')
  }

  close(reason = 'manual') {
    if (this.closed) return
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const server = this.server
    this.server = null
    if (server) {
      try {
        server.close()
      } catch {
        // 已经关了。
      }
    }
    try {
      this.onClose?.(reason)
    } catch {
      // 关闭通知失败不影响清理。
    }
  }

  handle(req, res) {
    if (this.closed || !this.server) return deny(res)
    // Host 只认自己的局域网地址：攻击页把域名解析到这台机器也带不上这个 Host。
    const expected = `${this.ip}:${this.port}`.toLowerCase()
    if (String(req.headers.host || '').toLowerCase() !== expected) return deny(res)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD')
      return deny(res, 405)
    }
    let url
    try {
      url = new URL(req.url ?? '/', `http://${expected}`)
    } catch {
      return deny(res, 400)
    }
    const key = url.searchParams.get(TOKEN_QUERY)
    if (key !== null) {
      if (!sameToken(key, this.token)) return deny(res)
      url.searchParams.delete(TOKEN_QUERY)
      const location = `${url.pathname || '/'}${url.search}`
      res.writeHead(302, {
        'set-cookie': `${this.cookie}=${this.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
        location,
        'cache-control': 'no-store',
      })
      res.end()
      return
    }
    if (!sameToken(cookieOf(req.headers.cookie, this.cookie), this.token)) return deny(res)
    this.lastSeen = Date.now()
    serveDesignFile(this.root, req, res, { viewport: true })
  }
}
