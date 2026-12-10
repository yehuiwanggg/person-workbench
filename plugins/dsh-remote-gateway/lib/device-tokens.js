// 配对凭证（pairingGrant）校验与设备令牌签发。
// 控制面用 Ed25519 签配对凭证，网关只需要控制面的公钥（JWKS）就能验签：
// 不依赖数据库、不需要控制面在线；公钥按 kid 缓存，签名密钥轮换时自动失效。
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

const JWKS_TTL_MS = 10 * 60 * 1000
const MAX_DEVICES = 20

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

function decodeBase64Url(part) {
  return Buffer.from(String(part).replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function parseJwt(jwt) {
  const parts = String(jwt).split('.')
  if (parts.length !== 3) throw new Error('配对凭证格式不正确')
  const [header, payload, signature] = parts
  return {
    header: JSON.parse(decodeBase64Url(header).toString('utf8')),
    payload: JSON.parse(decodeBase64Url(payload).toString('utf8')),
    signingInput: `${header}.${payload}`,
    signature: decodeBase64Url(signature),
  }
}

/**
 * 校验签名与有效期。JWT 里的 exp 是秒级时间戳，这里只做本地判断；
 * 控制面在线与否不影响配对完成后的日常使用。
 */
export function verifyPairingGrant(jwt, jwk) {
  const { header, payload, signingInput, signature } = parseJwt(jwt)
  if (header.alg !== 'EdDSA') throw new Error('配对凭证算法不受支持')
  const key = createPublicKey({ key: jwk, format: 'jwk' })
  const ok = verifySignature(null, Buffer.from(signingInput), key, signature)
  if (!ok) throw new Error('配对凭证签名无效')
  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.exp === 'number' && payload.exp <= now) throw new Error('配对凭证已过期')
  if (typeof payload.aud !== 'string' || payload.aud === '') throw new Error('配对凭证缺少目标工作台')
  return payload
}

export class ControlPlaneKeys {
  constructor(options = {}) {
    this.fetchJson = options.fetchJson ?? ((url) => fetch(url).then((res) => res.json()))
    this.cache = new Map()
  }

  async keyFor(jwksUrl, kid) {
    const cached = this.cache.get(jwksUrl)
    if (cached && Date.now() - cached.at < JWKS_TTL_MS) {
      const hit = cached.keys.find((item) => !kid || item.kid === kid)
      if (hit) return hit
    }
    const body = await this.fetchJson(jwksUrl)
    const keys = Array.isArray(body?.keys) ? body.keys : []
    if (keys.length === 0) throw new Error('控制面没有提供验签公钥')
    this.cache.set(jwksUrl, { at: Date.now(), keys })
    const hit = keys.find((item) => !kid || item.kid === kid)
    if (!hit) throw new Error('控制面公钥与配对凭证不匹配')
    return hit
  }

  /** 验签失败时清缓存重取一次：控制面刚轮换密钥时，旧公钥还能骗过一次判断。 */
  async verify(jwksUrl, jwt) {
    const { header } = parseJwt(jwt)
    let jwk = await this.keyFor(jwksUrl, header.kid)
    try {
      return verifyPairingGrant(jwt, jwk)
    } catch (error) {
      this.cache.delete(jwksUrl)
      jwk = await this.keyFor(jwksUrl, header.kid)
      return verifyPairingGrant(jwt, jwk)
    }
  }
}

/**
 * 把设备令牌写进 gateway-access.json 的 devices 数组（只存哈希）。
 * 该文件同时被桌面端读写，这里用「读-改-写 + 临时文件 rename」避免写坏；
 * 单次配对是低频操作，不需要文件锁。
 */
export function saveDeviceToken(options) {
  const { file, deviceId, name, token, readFile = (path) => readFileSync(path, 'utf8') } = options
  let policy = {}
  try {
    policy = JSON.parse(readFile(file))
  } catch {
    policy = {}
  }
  const devices = Array.isArray(policy.devices) ? policy.devices.filter((item) => item?.id !== deviceId) : []
  devices.push({
    id: deviceId,
    name: typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 40) : '手机',
    tokenHash: hashToken(token),
    createdAt: new Date().toISOString(),
  })
  const next = { ...policy, devices: devices.slice(-MAX_DEVICES) }
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, file)
  return next.devices
}

export function issueDeviceToken() {
  return randomBytes(32).toString('base64url')
}