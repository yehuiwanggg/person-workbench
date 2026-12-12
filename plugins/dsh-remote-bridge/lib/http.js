// 最小 HTTP 辅助。只服务本插件的调试端点，不引入框架。
// 关键约束：只信任本机连接 + 本机 Host；POST 只收 JSON；请求体有硬上限。

const MAX_BODY_BYTES = 256 * 1024
// 文件上传是 base64 JSON，20 MB 原文件约 27 MB；这里给 32 MB 上限。
const MAX_UPLOAD_BODY_BYTES = 32 * 1024 * 1024
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function sendJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) return false
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  })
  res.end(body)
  return true
}

export function sendError(res, status, code, message) {
  return sendJson(res, status, { ok: false, error: { code, message } })
}

export function isLoopback(req) {
  const address = req?.socket?.remoteAddress
  return typeof address === 'string' && LOOPBACK.has(address)
}

/**
 * 本机调试端点不做跨域；Host 必须显式是本机，防 DNS rebinding 把网页请求
 * 引到 localhost 的插件端口上。
 */
export function isLocalHost(req) {
  const raw = req?.headers?.host
  if (typeof raw !== 'string' || raw === '') return false
  const host = raw.startsWith('[')
    ? raw.slice(0, raw.indexOf(']') + 1)
    : raw.split(':')[0]
  return LOCAL_HOSTS.has(host.toLowerCase())
}

export function isJsonRequest(req) {
  const type = req?.headers?.['content-type']
  return typeof type === 'string' && type.toLowerCase().includes('application/json')
}

export async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new Error(`请求体超过 ${limit} 字节`)
      error.code = 'payload_too_large'
      throw error
    }
    chunks.push(chunk)
  }
  if (size === 0) return null
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('请求体不是合法 JSON')
    error.code = 'invalid_json'
    throw error
  }
}

export { MAX_BODY_BYTES, MAX_UPLOAD_BODY_BYTES }