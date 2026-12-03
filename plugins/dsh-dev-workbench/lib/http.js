// HTTP 基础层：JSON 响应、请求体大小限制、回环与 Host 白名单。
// 路由仍留在 index.js，后续可以在这个模块上继续拆分组。

export const MAX_BODY_BYTES = 256 * 1024

export function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    // 工作台状态随点随变，缓存只会让界面显示过期数据。
    'cache-control': 'no-store',
  })
  res.end(body)
  // 路由处理器用返回值表示“已处理”，router 看到 true 就不再匹配后面的路由。
  // 如果这里返回 undefined，响应结束后还会继续走下一组 handler，最后再写一次 404。
  return true
}

export function sendError(res, status, message) {
  return sendJson(res, status, { ok: false, error: message })
}

export function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLoopback(req) {
  const socket = req.socket || req.connection
  const address = socket && socket.remoteAddress ? String(socket.remoteAddress) : ''
  return LOOPBACK.has(address)
}

// Host 白名单挡的是 DNS rebinding：攻击页把自己的域名解析到 127.0.0.1 后，socket
// 仍然是本机回环地址，只靠 isLoopback 区分不出请求原本要访问谁；此时 Host 头仍是
// 攻击者域名，所以只放行本机回环名。端口也要求与本次连接一致，避免把本机服务
// 当成别的端口来用。显式远程模式（ALLOW_REMOTE=1）下跳过，保持原有远程调试能力。
const ALLOWED_HOSTNAMES = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
  '::ffff:127.0.0.1',
  '[::ffff:127.0.0.1]',
])

export function isAllowedHost(req) {
  const raw = String(req.headers.host || '').trim()
  if (!raw) return false
  let hostname = ''
  let port = ''
  try {
    const parsed = new URL(`http://${raw}`)
    hostname = parsed.hostname.toLowerCase()
    port = parsed.port
  } catch {
    return false
  }
  if (!ALLOWED_HOSTNAMES.has(hostname)) return false
  const localPort =
    req.socket && typeof req.socket.localPort === 'number' ? req.socket.localPort : null
  if (port && localPort !== null && Number(port) !== localPort) return false
  return true
}

export async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const contentType = String(req.headers['content-type'] || '')
  // 只接受 JSON：这是本工作台唯一写入路径，拒绝其它 content-type 可以顺带挡掉
  // 跨站表单式请求（它们带不了这个头）。
  if (!contentType.includes('application/json')) throw new Error('只接受 application/json')
  const raw = await readBody(req, maxBytes)
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}