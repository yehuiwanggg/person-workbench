// 局域网访问策略：默认只允许回环；只有桌面端显式打开局域网开关并写入令牌后，
// 才允许其他设备访问。令牌只存在用户目录 0600 文件里，不写进日志。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { timingSafeEqual } from 'node:crypto'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLoopbackAddress(address) {
  return typeof address === 'string' && LOOPBACK.has(address)
}

function tokenMatches(expected, actual) {
  if (typeof expected !== 'string' || expected === '') return false
  if (typeof actual !== 'string' || actual === '') return false
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  // 长度不同时 timingSafeEqual 会抛错；先比长度，长度本身不是秘密。
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function bearerToken(header) {
  if (typeof header !== 'string') return ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : ''
}

export class GatewayAccess {
  constructor(remoteDir, options = {}) {
    this.file = join(remoteDir, 'gateway-access.json')
    this.readFile = options.readFile ?? ((path) => readFileSync(path, 'utf8'))
  }

  readPolicy() {
    try {
      const raw = JSON.parse(this.readFile(this.file))
      return {
        lanEnabled: raw?.lanEnabled === true,
        token: typeof raw?.token === 'string' ? raw.token : '',
      }
    } catch {
      // 文件不存在或损坏时按“未开启局域网”处理，不能因为读不到配置就放开访问。
      return { lanEnabled: false, token: '' }
    }
  }

  isLanEnabled() {
    return this.readPolicy().lanEnabled
  }

  check(req) {
    if (isLoopbackAddress(req?.socket?.remoteAddress)) {
      return { ok: true, lan: false, status: 200, code: null, message: '' }
    }
    const policy = this.readPolicy()
    if (!policy.lanEnabled) {
      return {
        ok: false,
        lan: true,
        status: 403,
        code: 'loopback_only',
        message: '网关只接受本机连接；请先在桌面端开启局域网访问',
      }
    }
    const provided = bearerToken(req?.headers?.authorization)
    if (!tokenMatches(policy.token, provided)) {
      return {
        ok: false,
        lan: true,
        status: 401,
        code: 'unauthorized',
        message: '局域网访问令牌无效',
      }
    }
    return { ok: true, lan: true, status: 200, code: null, message: '' }
  }
}
