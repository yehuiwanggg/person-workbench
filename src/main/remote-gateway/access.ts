import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, dirname } from 'node:path'
import type { RemoteGatewayState } from '../../shared/remote-gateway'
import { DEFAULT_PUBLIC_GATEWAY_URL } from '../../shared/mobile-remote'

const DEFAULT_PORT = 8791

interface StoredDevice {
  id: string
  name: string
  tokenHash: string
  pairedAt: string
}

interface StoredGatewayAccess {
  lanEnabled?: boolean
  token?: string
  /** 绑定到控制面的工作台 id；网关用它校验配对凭证的 aud。 */
  workbenchId?: string
  /** 控制面地址，用于拉 JWKS 验签配对凭证。 */
  controlPlaneUrl?: string
  /** 手机远程使用的公网网关地址（隧道入口），心跳上报给控制面。 */
  publicGatewayUrl?: string
  /** 已配对设备，只存令牌哈希。 */
  devices?: StoredDevice[]
  revokedDeviceIds?: string[]
}

/**
 * 本机网关的访问设置与工作台绑定。
 *
 * 网关插件每个请求都会重新读 gateway-access.json，所以改配置不需要重启 DSH；
 * 但文件必须和网关同目录（PERSON_WORKBENCH_REMOTE_DIR 指向 userData/remote）。
 * 写入必须保留未知字段（devices/workbenchId 等由插件也会写），因此统一先读后合并。
 */
export class RemoteGatewayService {
  private readonly file: string
  private readonly listenPort: number

  constructor(userData: string, remoteDir = process.env.PERSON_WORKBENCH_REMOTE_DIR || join(userData, 'remote')) {
    this.file = join(remoteDir, 'gateway-access.json')
    const fromEnv = Number(process.env.PERSON_WORKBENCH_GATEWAY_PORT)
    this.listenPort =
      Number.isSafeInteger(fromEnv) && fromEnv > 0 && fromEnv < 65_536 ? fromEnv : DEFAULT_PORT
  }

  private readRaw(): StoredGatewayAccess {
    if (!existsSync(this.file)) return {}
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as StoredGatewayAccess
      return raw !== null && typeof raw === 'object' ? raw : {}
    } catch {
      // 配置文件损坏时按关闭处理，宁可连不上也不放开局域网。
      return {}
    }
  }

  private read(): StoredGatewayAccess {
    const raw = this.readRaw()
    return {
      ...raw,
      lanEnabled: raw.lanEnabled === true,
      token: typeof raw.token === 'string' ? raw.token : '',
      workbenchId: typeof raw.workbenchId === 'string' ? raw.workbenchId : '',
      controlPlaneUrl: typeof raw.controlPlaneUrl === 'string' ? raw.controlPlaneUrl : '',
      // 发行包写死了部署方的公网入口；用户没手动改过时直接用它，省掉一步配置。
      publicGatewayUrl:
        typeof raw.publicGatewayUrl === 'string' && raw.publicGatewayUrl.trim() !== ''
          ? raw.publicGatewayUrl
          : DEFAULT_PUBLIC_GATEWAY_URL,
      devices: Array.isArray(raw.devices) ? raw.devices : [],
    }
  }

  /** 读改写整个文件；next 里没提到的字段保持原样，避免冲掉网关插件写入的绑定与设备。 */
  private patch(next: Partial<StoredGatewayAccess>): void {
    const merged = { ...this.readRaw(), ...next }
    const dir = dirname(this.file)
    mkdirSync(dir, { recursive: true })
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temp, `${JSON.stringify(merged, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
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
      port: this.listenPort,
      urls: this.urls(),
      workbenchId: stored.workbenchId ?? '',
      controlPlaneUrl: stored.controlPlaneUrl ?? '',
      publicUrl: stored.publicGatewayUrl ?? '',
      pairedDevices: stored.devices?.length ?? 0,
    }
  }

  setLanEnabled(enabled: boolean): RemoteGatewayState {
    const stored = this.read()
    const token = stored.token || (enabled ? this.createToken() : '')
    this.patch({ lanEnabled: enabled, token })
    return this.getState()
  }

  rotateToken(): RemoteGatewayState {
    const stored = this.read()
    this.patch({ lanEnabled: stored.lanEnabled === true, token: this.createToken() })
    return this.getState()
  }

  /** 注册工作台成功后调用：网关据此验配对凭证的 aud，并拉控制面 JWKS。 */
  bindWorkbench(input: { workbenchId: string; controlPlaneUrl: string }): void {
    const previous = this.read()
    const changed = previous.workbenchId !== input.workbenchId ||
      previous.controlPlaneUrl !== input.controlPlaneUrl.replace(/\/+$/, '')
    this.patch({
      ...(changed ? { devices: [], revokedDeviceIds: [] } : {}),
      workbenchId: input.workbenchId,
      controlPlaneUrl: input.controlPlaneUrl.replace(/\/+$/, ''),
    })
  }

  /** 解绑工作台：清掉绑定关系与设备令牌，手机必须重新配对。 */
  clearBinding(): void {
    this.patch({ workbenchId: '', controlPlaneUrl: '', devices: [], revokedDeviceIds: [] })
  }

  /** 合并控制面撤销记录，避免尚未过期的配对凭证重新签发令牌。 */
  removeDevices(deviceIds: string[]): void {
    if (!deviceIds.length) return
    const stored = this.read()
    const revoked = new Set(stored.revokedDeviceIds ?? [])
    const before = revoked.size
    for (const id of deviceIds) revoked.add(id)
    const previous = stored.devices ?? []
    const devices = previous.filter(item => !revoked.has(item.id))
    if (devices.length !== previous.length || before !== revoked.size) {
      this.patch({ devices, revokedDeviceIds: [...revoked] })
    }
  }

  /** 手机远程的公网网关地址；留空表示只能在局域网内用。 */
  setPublicUrl(url: string): RemoteGatewayState {
    const trimmed = url.trim().replace(/\/+$/, '')
    if (trimmed && !/^https?:\/\/[^\s]+$/i.test(trimmed)) {
      throw new Error('请填写 http(s):// 开头的公网地址')
    }
    this.patch({ publicGatewayUrl: trimmed })
    return this.getState()
  }

  /** 心跳上报用；没有设置公网地址时优先按控制面主机推导，最后才回退局域网地址。 */
  publicUrl(): string {
    const stored = this.read()
    if (stored.publicGatewayUrl) return stored.publicGatewayUrl
    const control = (stored.controlPlaneUrl ?? '').match(/^(https?):\/\/([^/:]+)/)
    if (control) {
      const host = control[2]
      if (host !== 'localhost' && host !== '127.0.0.1' && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) {
        return `${control[1]}://${host}:8792/remote-gateway`
      }
    }
    return this.getState().urls[0] ?? ''
  }

  /** 手机中继代理转发请求用：网关监听的 loopback 端口。 */
  port(): number {
    return this.listenPort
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
        result.push(`http://${address.address}:${this.listenPort}/remote-gateway`)
      }
    }
    return [...new Set(result)]
  }
}

