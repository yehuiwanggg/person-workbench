// 网关只从宿主写的 control.json 拿桥的端口和一次性 token，不把 token 暴露给
// HTTP 客户端。文件可能因为桥重启短暂消失，所以读取失败必须回 503，让客户端
// 重试，而不是缓存一个过期端口。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GatewayError } from './errors.js'

export class BridgeControlReader {
  constructor(remoteDir, options = {}) {
    this.filePath = typeof remoteDir === 'string' && remoteDir !== '' ? join(remoteDir, 'control.json') : ''
    this.ttlMs = Number.isSafeInteger(options.ttlMs) && options.ttlMs >= 0 ? options.ttlMs : 500
    this.cached = null
    this.cachedAt = 0
  }

  read(options = {}) {
    if (this.filePath === '') {
      throw new GatewayError(503, 'bridge_unavailable', '未配置 PERSON_WORKBENCH_REMOTE_DIR')
    }
    const now = Date.now()
    if (!options.force && this.cached !== null && now - this.cachedAt < this.ttlMs) return this.cached
    this.cachedAt = now
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
      const port = parsed?.port
      const token = parsed?.token
      if (!Number.isSafeInteger(port) || port <= 0 || typeof token !== 'string' || token === '') {
        throw new Error('control.json 缺少有效的 port/token')
      }
      this.cached = { port, token }
      return this.cached
    } catch (error) {
      this.cached = null
      throw new GatewayError(503, 'bridge_unavailable', `本地桥未就绪：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  isAvailable() {
    try {
      this.read()
      return true
    } catch {
      return false
    }
  }
}
