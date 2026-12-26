// 短时预览代理：手机在同一局域网内通过一次性 token + HttpOnly Cookie 访问本机运行中的服务。
// 预览只允许打开开发工作台状态里「正在运行」的服务端口，token 默认 10 分钟过期（最长 30 分钟）。
import { createServer, request as httpRequest } from 'node:http'
import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { connect as netConnect } from 'node:net'

const DEFAULT_TTL_MS = 10 * 60_000
const MAX_TTL_MS = 30 * 60_000
const MIN_TTL_MS = 60_000
const COOKIE_NAME = 'wb_preview'

function previewError(statusCode, code, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  return error
}

/** 本机局域网 IPv4（排除回环），用于拼出手机能访问的预览地址。 */
export function lanAddresses() {
  const result = []
  try {
    for (const items of Object.values(networkInterfaces())) {
      for (const item of items ?? []) {
        if (item.family !== 'IPv4' || item.internal) continue
        if (item.address.startsWith('169.254.')) continue
        result.push(item.address)
      }
    }
  } catch {
    // 取不到网卡时退回回环地址，只在本机可用。
  }
  return Array.from(new Set(result))
}

/** 目标端口是否真的在监听（只连 127.0.0.1，不向外部探测）。 */
export function isPortListening(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false
    const socket = netConnect({ host: '127.0.0.1', port })
    const finish = (value) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function cookieToken(req) {
  const raw = typeof req?.headers?.cookie === 'string' ? req.headers.cookie : ''
  const match = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([a-f0-9]+)`).exec(raw)
  return match ? match[1] : ''
}

function plain(res, status, message) {
  if (res.headersSent || res.writableEnded) return
  const body = Buffer.from(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:24px;color:#334155"><p>${message}</p></body>`, 'utf8')
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  })
  res.end(body)
}

export class PreviewProxy {
  constructor(options = {}) {
    this.port = Number.isSafeInteger(options.port) && options.port > 0 ? options.port : 8793
    this.host = typeof options.host === 'string' && options.host !== '' ? options.host : '0.0.0.0'
    this.ttlMs = Number.isSafeInteger(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS
    this.canServe = typeof options.canServe === 'function' ? options.canServe : () => true
    this.tokens = new Map()
    this.server = null
    this.listening = false
    this.error = null
  }

  start() {
    if (this.server !== null) return
    this.server = createServer((req, res) => {
      void this.#handle(req, res)
    })
    this.server.on('error', (error) => {
      this.listening = false
      this.error = error instanceof Error ? error.message : String(error)
      console.warn(`[remote-gateway] 预览代理监听 ${this.host}:${this.port} 失败：${this.error}`)
    })
    this.server.listen(this.port, this.host, () => {
      this.listening = true
      this.error = null
    })
  }

  dispose() {
    this.tokens.clear()
    if (this.server !== null) {
      this.server.close()
      this.server = null
    }
    this.listening = false
  }

  /** 生成短时预览 token；调用方必须先校验目标端口属于正在运行的服务。 */
  async open({ port, ttlSec }) {
    if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
      throw previewError(400, 'bad_port', '端口不合法')
    }
    if (!(await isPortListening(port))) {
      throw previewError(409, 'preview_unavailable', '目标服务没有在监听')
    }
    const requested = Number.isFinite(Number(ttlSec)) && Number(ttlSec) > 0 ? Number(ttlSec) * 1000 : this.ttlMs
    const ttl = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, requested))
    const token = randomBytes(24).toString('hex')
    const expiresAt = Date.now() + ttl
    this.tokens.set(token, { port, expiresAt })
    const hosts = lanAddresses()
    const urls = (hosts.length > 0 ? hosts : ['127.0.0.1'])
      .map((address) => `http://${address}:${this.port}/_open/${token}`)
    return { token, expiresAt, ttlSec: Math.round(ttl / 1000), urls }
  }

  #valid(token) {
    if (token === '') return null
    const entry = this.tokens.get(token)
    if (!entry) return null
    if (Date.now() > entry.expiresAt) {
      this.tokens.delete(token)
      return null
    }
    return entry
  }

  async #handle(req, res) {
    if (!this.canServe()) {
      plain(res, 403, '局域网访问已关闭，预览不可用')
      return
    }
    let url
    try {
      url = new URL(req.url || '/', 'http://preview.local')
    } catch {
      plain(res, 400, '预览请求地址不合法')
      return
    }
    const opened = /^\/_open\/([a-f0-9]+)$/.exec(url.pathname)
    if (opened) {
      const entry = this.#valid(opened[1])
      if (!entry) {
        plain(res, 403, '预览已过期或不存在，请回到 App 重新打开')
        return
      }
      const maxAge = Math.max(1, Math.floor((entry.expiresAt - Date.now()) / 1000))
      res.writeHead(302, {
        location: '/',
        'set-cookie': `${COOKIE_NAME}=${opened[1]}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`,
        'cache-control': 'no-store',
      })
      res.end()
      return
    }
    const entry = this.#valid(cookieToken(req))
    if (!entry) {
      plain(res, 403, '预览已过期或未授权，请回到 App 重新打开')
      return
    }
    const headers = { ...req.headers, host: `127.0.0.1:${entry.port}` }
    delete headers.cookie
    delete headers.authorization
    delete headers.connection
    const proxyReq = httpRequest({
      hostname: '127.0.0.1',
      port: entry.port,
      path: `${url.pathname}${url.search}`,
      method: req.method,
      headers,
    }, (proxyRes) => {
      const responseHeaders = { ...proxyRes.headers }
      // 目标服务把重定向写成 127.0.0.1/localhost 时改成站内相对路径，手机才能继续留在代理里。
      if (typeof responseHeaders.location === 'string') {
        try {
          const target = new URL(responseHeaders.location, `http://127.0.0.1:${entry.port}`)
          if (target.hostname === '127.0.0.1' || target.hostname === 'localhost') {
            responseHeaders.location = `${target.pathname}${target.search}${target.hash}`
          }
        } catch {
          // 保持原样
        }
      }
      // 预览是用户自己的应用，去掉阻止 iframe 的响应头，H5 调试也能嵌入。
      delete responseHeaders['x-frame-options']
      delete responseHeaders['content-security-policy']
      res.writeHead(proxyRes.statusCode || 502, responseHeaders)
      proxyRes.pipe(res)
    })
    proxyReq.on('error', () => {
      if (!res.headersSent) plain(res, 502, '无法连接本机预览服务')
      else res.end()
    })
    req.pipe(proxyReq)
  }
}
