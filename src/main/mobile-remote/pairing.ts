import type { MobileRemotePairing } from '../../shared/mobile-remote'
import type { ControlPlaneClient } from './client'
import type { StoredWorkbench } from './store'

const PAIRING_POLL_MS = 2_000

export interface LastPairedDevice {
  deviceId: string
  deviceName: string | null
}

/**
 * 配对码状态机：生成后每 2 秒向控制面查询一次，确认或过期即停止。
 * 轮询失败不清掉当前码，避免一次网络抖动让用户重新生成。
 */
export class PairingController {
  private pairing: MobileRemotePairing | null = null
  private lastPaired: LastPairedDevice | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly client: () => ControlPlaneClient,
    private readonly getWorkbench: () => StoredWorkbench | null,
    private readonly onChange: () => void,
  ) {}

  get current(): MobileRemotePairing | null {
    return this.pairing
  }

  get paired(): LastPairedDevice | null {
    return this.lastPaired
  }

  async start(): Promise<void> {
    console.log('[pairing-debug] start()', Boolean(this.pairing), Boolean(this.getWorkbench()))
    if (this.pairing) return
    const workbench = this.getWorkbench()
    if (!workbench) throw new Error('请先注册这台电脑')
    const result = await this.client().createPairing(workbench.id, workbench.secret)
    console.log('[pairing-debug] created', result.code)
    this.pairing = {
      pairingId: result.pairingId,
      code: result.code,
      expiresAt: result.expiresAt,
      deviceName: null,
    }
    this.startPoll()
    this.onChange()
  }

  cancel(): void {
    this.stopPoll()
    this.pairing = null
    this.onChange()
  }

  reset(): void {
    this.stopPoll()
    this.pairing = null
    this.lastPaired = null
  }

  dispose(): void {
    this.stopPoll()
  }

  private startPoll(): void {
    this.stopPoll()
    this.timer = setInterval(() => void this.poll(), PAIRING_POLL_MS)
    this.timer.unref()
    void this.poll()
  }

  private stopPoll(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async poll(): Promise<void> {
    const workbench = this.getWorkbench()
    const pairing = this.pairing
    if (!workbench || !pairing) return
    try {
      const status = await this.client().pairingStatus(workbench.id, pairing.pairingId, workbench.secret)
      if (status.status === 'confirmed') {
        this.stopPoll()
        this.pairing = null
        this.lastPaired = { deviceId: status.deviceId ?? '', deviceName: status.deviceName }
        this.onChange()
        return
      }
      if (status.status === 'expired') {
        this.stopPoll()
        this.pairing = null
        this.onChange()
        return
      }
      if (pairing.deviceName !== status.deviceName) {
        this.pairing = { ...pairing, deviceName: status.deviceName }
        this.onChange()
      }
    } catch {
      // 下一轮继续。
    }
  }
}
