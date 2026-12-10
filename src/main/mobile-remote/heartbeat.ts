import type { ControlPlaneClient } from './client'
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

  constructor(
    private readonly client: () => ControlPlaneClient,
    private readonly getWorkbench: () => StoredWorkbench | null,
    private readonly version: string,
    private readonly getGatewayUrl: () => string,
    private readonly onChange: () => void,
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
    const workbench = this.getWorkbench()
    if (!workbench || this.disposed) return
    try {
      const result = await this.client().heartbeat(
        workbench.id,
        workbench.secret,
        this.version,
        this.getGatewayUrl() || undefined,
      )
      this.online = result.ok
      this.lastSeenAt = result.serverTime
    } catch {
      this.online = false
    }
    this.onChange()
  }
}
