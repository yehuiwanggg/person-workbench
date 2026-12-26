// 访问策略：本机回环直连照旧；一旦开过局域网/隧道，远端请求必须带「设备令牌」或旧的静态令牌。
// 设备令牌是配对时由网关签发的随机串，文件里只存 sha256，泄漏文件拿不到可用令牌。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { hashToken } from './device-tokens.js'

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

function hashMatches(expectedHash, actual) {
  if (typeof expectedHash !== 'string' || expectedHash === '') return false
  if (typeof actual !== 'string' || actual === '') return false
  return timingSafeEqual(Buffer.from(hashToken(actual), 'hex'), Buffer.from(expectedHash, 'hex'))
}

function bearerToken(header) {
  if (typeof header !== 'string') return ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : ''
}

function normalizeDevices(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      typeof item.tokenHash === 'string' &&
      /^[0-9a-f]{64}$/i.test(item.tokenHash),
  )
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
        // 绑定到哪台控制面、哪台工作台：由桌面端注册成功后写入，配对凭证的 aud 必须与它一致。
        workbenchId: typeof raw?.workbenchId === 'string' ? raw.workbenchId : '',
        controlPlaneUrl: typeof raw?.controlPlaneUrl === 'string' ? raw.controlPlaneUrl : '',
        revokedDeviceIds: Array.isArray(raw?.revokedDeviceIds) ? raw.revokedDeviceIds : [],
        devices: normalizeDevices(raw?.devices),
      }
    } catch {
      // 文件不存在或损坏时按「未开启局域网」处理，不能因为读不到配置就放开访问。
      return { lanEnabled: false, token: '', workbenchId: '', controlPlaneUrl: '', devices: [] }
    }
  }

  isLanEnabled() {
    return this.readPolicy().lanEnabled
  }

  /**
   * @param {object} req Node 请求对象
   * @param {{ remote?: boolean }} options remote=true 表示请求来自隧道/守护进程，
   *   即使 socket 是回环也必须出示令牌（隧道会把来源伪装成 127.0.0.1）。
   */
  check(req, options = {}) {
    const loopback = isLoopbackAddress(req?.socket?.remoteAddress)
    const policy = this.readPolicy()
    const provided = bearerToken(req?.headers?.authorization)
    // 浏览器请求都带 Origin 或 Sec-Fetch-*。本机网页（含预览 webview）与原生 App
    // 共用回环地址，不能靠来源地址免令牌，否则任意本机页面都能驱动 Agent。
    const browserRequest =
      (typeof req?.headers?.origin === 'string' && req.headers.origin !== '') ||
      typeof req?.headers?.['sec-fetch-mode'] === 'string'

    // 局域网开关关闭时，非回环来源一律拒绝：即使携带之前配对的有效设备令牌也不行。
    if (!loopback && !policy.lanEnabled) {
      return {
        ok: false,
        lan: true,
        status: 403,
        code: 'loopback_only',
        message: '网关只接受本机连接；请先在桌面端开启局域网访问',
      }
    }

    if (!options.remote && loopback && !policy.lanEnabled && !browserRequest) {
      return { ok: true, lan: false, status: 200, code: null, message: '', device: null }
    }
    const device = policy.devices.find((item) => hashMatches(item.tokenHash, provided))
    if (device && !policy.revokedDeviceIds?.includes(device.id)) {
      return { ok: true, lan: !loopback, status: 200, code: null, message: '', device }
    }
    if (tokenMatches(policy.token, provided)) {
      return { ok: true, lan: !loopback, status: 200, code: null, message: '', device: null }
    }
    return {
      ok: false,
      lan: true,
      status: 401,
      code: 'unauthorized',
      message: '设备未配对或令牌已失效',
    }
  }
}
