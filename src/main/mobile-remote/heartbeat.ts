import { ControlPlaneError, type ControlPlaneClient } from './client'
import type { StoredWorkbench } from './store'

const HEARTBEAT_INTERVAL_MS = 45_000

export interface HeartbeatStatus {
  online: boolean
  lastSeenAt: string | null
}

/**
 * 工作台在线心跳：只负责定时上报和在线状态。
 * 网络失败时把状态置为离线，不清除本地工作台凭据，网络恢复后下一轮自动回到在线。
 */
export class WorkbenchHeartbeat {
  private timer: NodeJS.Timeout | null = null
  private online = false
  private lastSeenAt: string | null = null
  private disposed = false
  private generation = 0

  constructor(
    private readonly client: () => ControlPlaneClient,
    private readonly getWorkbench: () => StoredWorkbench | null,
    private readonly version: string,
    private readonly getGatewayUrl: () => string,
    private readonly onChange: () => void,
    private readonly onRevoked: (ids: string[]) => void,
    private readonly onInvalid: () => void,
  ) {}

  get status(): HeartbeatStatus {
    return { online: this.online, lastSeenAt: this.lastSeenAt }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.pulse(), HEARTBEAT_INTERVAL_MS)
    this.timer.unref()
    void this.pulse()
  }

  stop(): void {
    this.generation++
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  reset(): void {
    this.stop()
    this.online = false
    this.lastSeenAt = null
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private async pulse(): Promise<void> {
    const generation = this.generation
    const workbench = this.getWorkbench()
    if (!workbench || this.disposed) return
    try {
      const result = await this.client().heartbeat(
        workbench.id,
        workbench.secret,
        this.version,
        this.getGatewayUrl() || undefined,
      )
      if (generation !== this.generation) return
      if (Array.isArray(result.revokedDeviceIds)) this.onRevoked(result.revokedDeviceIds)
      this.online = result.ok
      this.lastSeenAt = result.serverTime
    } catch (error) {
      if (generation !== this.generation) return
      if (error instanceof ControlPlaneError && error.status === 401) this.onInvalid()
      this.online = false
    }
    this.onChange()
  }
}
