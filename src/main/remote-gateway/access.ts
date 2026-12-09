import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, dirname } from 'node:path'
import type { RemoteGatewayState } from '../../shared/remote-gateway'

const DEFAULT_PORT = 8791

interface StoredGatewayAccess {
  lanEnabled?: boolean
  token?: string
}

/**
 * 本机网关的局域网开关。
 *
 * 网关插件每个请求都会重新读 gateway-access.json，所以切换不需要重启 DSH；
 * 但文件必须和网关同目录（PERSON_WORKBENCH_REMOTE_DIR 指向 userData/remote）。
 * 令牌只写本机 0600 文件，设置页展示它是为了让用户手输到 App。
 */
export class RemoteGatewayService {
  private readonly file: string
  private readonly port: number

  constructor(userData: string) {
    const remoteDir =
      process.env.PERSON_WORKBENCH_REMOTE_DIR || join(userData, 'remote')
    this.file = join(remoteDir, 'gateway-access.json')
    const fromEnv = Number(process.env.PERSON_WORKBENCH_GATEWAY_PORT)
    this.port =
      Number.isSafeInteger(fromEnv) && fromEnv > 0 && fromEnv < 65_536 ? fromEnv : DEFAULT_PORT
  }

  private read(): StoredGatewayAccess {
    if (!existsSync(this.file)) return {}
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as StoredGatewayAccess
      return {
        lanEnabled: raw.lanEnabled === true,
        token: typeof raw.token === 'string' ? raw.token : '',
      }
    } catch {
      // 配置文件损坏时按关闭处理，宁可连不上也不放开局域网。
      return {}
    }
  }

  private write(next: { lanEnabled: boolean; token: string }): void {
    const dir = dirname(this.file)
    mkdirSync(dir, { recursive: true })
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, this.file)
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // 临时文件清理失败不应掩盖真正的写入错误。
      }
      throw error
    }
  }

  getState(): RemoteGatewayState {
    const stored = this.read()
    return {
      lanEnabled: stored.lanEnabled === true,
      token: stored.token ?? '',
      port: this.port,
      urls: this.urls(),
    }
  }

  setLanEnabled(enabled: boolean): RemoteGatewayState {
    const stored = this.read()
    const token = stored.token || (enabled ? this.createToken() : '')
    this.write({ lanEnabled: enabled, token })
    return this.getState()
  }

  rotateToken(): RemoteGatewayState {
    const stored = this.read()
    this.write({ lanEnabled: stored.lanEnabled === true, token: this.createToken() })
    return this.getState()
  }

  private createToken(): string {
    return randomBytes(24).toString('base64url')
  }

  private urls(): string[] {
    const result: string[] = []
    const interfaces = networkInterfaces()
    for (const addresses of Object.values(interfaces)) {
      for (const address of addresses ?? []) {
        // networkInterfaces 的 family 在当前 Node 类型里是字符串。
        const isIpv4 = address.family === 'IPv4'
        if (!isIpv4 || address.internal) continue
        result.push(`http://${address.address}:${this.port}/remote-gateway`)
      }
    }
    return [...new Set(result)]
  }
}
