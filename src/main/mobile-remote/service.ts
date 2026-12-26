import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import type {
  MobileRemoteDevice,
  MobileRemoteJwk,
  MobileRemoteState,
  MobileRemoteUser,
  MobileRemoteWorkbench,
} from '../../shared/mobile-remote'
import { ControlPlaneClient, ControlPlaneError, type SessionResponse } from './client'
import { WorkbenchHeartbeat } from './heartbeat'
import { WorkbenchRelayAgent } from './relay'
import { MobileRemoteStore, type StoredTokens } from './store'
import { normalizeServerUrl } from './url'
import { TaskEventPublisher } from './task-publisher'
import { QueuedTaskRunner } from './queued-task-runner'

const TOKEN_REFRESH_MARGIN_MS = 30_000

type ChangeListener = (state: MobileRemoteState) => void

/**
 * 网关绑定端口：注册工作台后把 id 与控制面地址写进网关，解绑/登出时清掉。
 * 单独抽成接口，避免 mobile-remote 与 remote-gateway 互相 import 具体实现。
 */
export interface GatewayBindingPort {
  bindWorkbench(input: { workbenchId: string; controlPlaneUrl: string }): void
  clearBinding(): void
  /** 控制面吊销设备后，同步清掉网关本地这台设备的令牌。 */
  removeDevices(deviceIds: string[]): void
  publicUrl(): string
  /** 网关在本机监听的端口，中继代理把手机的请求转发到这里。 */
  port(): number
}

function toUser(session: SessionResponse): MobileRemoteUser {
  return { ...session.user }
}

function toTokens(session: SessionResponse): StoredTokens {
  return {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    accessExpiresAt: Date.now() + session.expiresIn * 1000,
  }
}

/**
 * 桌面侧手机远程服务：控制面账号与工作台注册。
 * 心跳、中继各自独立，这里只维护账号会话和对外状态。
 */
export class MobileRemoteService {
  private refreshing: { token: string; task: Promise<StoredTokens> } | null = null
  private readonly store: MobileRemoteStore
  private readonly heartbeat: WorkbenchHeartbeat
  /** 登录并绑定后，主动长轮询控制面，把手机请求转给本机网关。 */
  private readonly relay: WorkbenchRelayAgent
  private readonly taskPublisher: TaskEventPublisher
  private readonly queuedTaskRunner: QueuedTaskRunner
  private readonly listeners = new Set<ChangeListener>()

  constructor(
    userDataDir: string,
    private readonly version: string,
    private readonly gateway: GatewayBindingPort,
  ) {
    this.store = new MobileRemoteStore(userDataDir)
    this.heartbeat = new WorkbenchHeartbeat(
      () => this.client(),
      () => this.store.snapshot().workbench,
      version,
      () => {
        const { serverUrl, workbench } = this.store.snapshot()
        return workbench ? `${serverUrl.replace(/\/+$/, '')}/cp/v1/gateway/${encodeURIComponent(workbench.id)}/remote-gateway` : ''
      },
      () => this.broadcast(),
      (ids) => this.gateway.removeDevices(ids),
      () => {
        this.gateway.clearBinding()
        this.store.clearWorkbench()
        this.heartbeat.reset()
      },
    )
    this.relay = new WorkbenchRelayAgent(
      this.store,
      () => this.gateway.port(),
      (message) => console.info(`[mobile-remote] ${message}`),
    )
    this.taskPublisher = new TaskEventPublisher({
      userDataDir,
      credentials: () => {
        const workbench = this.store.snapshot().workbench
        return workbench ? { workbenchId: workbench.id, secret: workbench.secret } : null
      },
      publish: (workbenchId, secret, events) => this.client().publishTaskEvents(workbenchId, secret, events),
      onLog: (message) => console.info(`[task-events] ${message}`),
    })
    this.taskPublisher.start()
    this.queuedTaskRunner = new QueuedTaskRunner({
      userDataDir,
      credentials: () => {
        const workbench = this.store.snapshot().workbench
        return workbench ? { workbenchId: workbench.id, secret: workbench.secret } : null
      },
      claim: (workbenchId, secret) => this.client().claimQueuedTask(workbenchId, secret),
      complete: (workbenchId, secret, taskId, result) => this.client().completeQueuedTask(workbenchId, secret, taskId, result),
      onLog: (message) => console.info(`[queued-tasks] ${message}`),
    })
    this.queuedTaskRunner.start()
    void this.ensureHeartbeat()
    this.relay.sync()
  }

  getState(): MobileRemoteState {
    const snapshot = this.store.snapshot()
    const { online, lastSeenAt } = this.heartbeat.status
    const workbench: MobileRemoteWorkbench | null = snapshot.workbench
      ? {
          id: snapshot.workbench.id,
          name: snapshot.workbench.name,
          online,
          lastSeenAt,
          createdAt: null,
        }
      : null
    return {
      serverUrl: snapshot.serverUrl,
      signedIn: Boolean(snapshot.account && snapshot.tokens),
      user: snapshot.account,
      workbench,
    }
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setServerUrl(raw: string): MobileRemoteState {
    const serverUrl = normalizeServerUrl(raw)
    const snapshot = this.store.snapshot()
    if (snapshot.account) throw new Error('修改服务器前请先退出登录')
    if (serverUrl !== snapshot.serverUrl) {
      this.store.setServerUrl(serverUrl)
      this.resetRuntime()
    }
    this.broadcast()
    return this.getState()
  }

  async register(input: { username: string; password: string; displayName?: string }): Promise<MobileRemoteState> {
    const client = this.client()
    const session = await client.register({
      username: input.username.trim(),
      password: input.password,
      displayName: input.displayName?.trim() || undefined,
    })
    return this.applySession(session)
  }

  async login(input: { username: string; password: string }): Promise<MobileRemoteState> {
    const session = await this.client().login({
      username: input.username.trim(),
      password: input.password,
    })
    return this.applySession(session)
  }

  async logout(): Promise<MobileRemoteState> {
    const snapshot = this.store.snapshot()
    const client = this.client()
    this.clearLogin()
    // 先断开本机访问，再用退出前的凭据清理服务端，不让网络延迟影响授权边界。
    if (snapshot.tokens) {
      const { accessToken, refreshToken } = snapshot.tokens
      const requests: Promise<void>[] = [client.logout(refreshToken)]
      if (snapshot.workbench) requests.push(client.deleteWorkbench(accessToken, snapshot.workbench.id))
      await Promise.allSettled(requests)
    }
    return this.getState()
  }

  private clearLogin(): void {
    this.gateway.clearBinding()
    this.store.clearSession()
    this.resetRuntime()
    this.broadcast()
  }

  registerWorkbench(name: string): Promise<MobileRemoteState> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('请填写工作台名称')
    return this.ensureWorkbench(trimmed).then(() => {
      this.broadcast()
      return this.getState()
    })
  }

  async removeWorkbench(): Promise<MobileRemoteState> {
    const snapshot = this.store.snapshot()
    if (snapshot.workbench && snapshot.tokens) {
      try {
        await this.authed((token) => this.client().deleteWorkbench(token, snapshot.workbench!.id))
      } catch (error) {
        if (!(error instanceof ControlPlaneError) || error.status !== 404) throw error
      }
    }
    this.store.clearWorkbench()
    this.gateway.clearBinding()
    this.heartbeat.reset()
    this.broadcast()
    return this.getState()
  }

  async listDevices(): Promise<MobileRemoteDevice[]> {
    const result = await this.authed((token) => this.client().listDevices(token))
    // 已吊销的设备只保留在控制面历史里，桌面设备列表只展示当前有效设备。
    return result.devices.filter((device) => !device.revoked)
  }

  async revokeDevice(deviceId: string): Promise<MobileRemoteDevice[]> {
    await this.authed((token) => this.client().revokeDevice(token, deviceId))
    // 控制面只改数据库；网关本地还存着这台设备的令牌哈希，不同步清掉旧 token 仍可用。
    this.gateway.removeDevices([deviceId])
    return this.listDevices()
  }

  dispose(): void {
    this.taskPublisher.dispose()
    this.queuedTaskRunner.dispose()
    this.heartbeat.dispose()
    this.relay.stop()
    this.listeners.clear()
  }

  private client(): ControlPlaneClient {
    return new ControlPlaneClient(this.store.snapshot().serverUrl)
  }

  private async applySession(session: SessionResponse): Promise<MobileRemoteState> {
    const previous = this.store.snapshot()
    // 换账号时旧工作台属于上一个账号，服务端不会认这个凭据，必须先清掉再重新注册。
    if (previous.account?.id !== session.user.id) {
      this.store.clearWorkbench()
      this.gateway.clearBinding()
    }
    this.store.setSession(toUser(session), toTokens(session))
    this.resetRuntime()
    try {
      await this.ensureWorkbench(hostname())
    } catch (error) {
      // 账号已经登录成功，工作台注册失败不应让用户以为登录失败；
      // 状态里 workbench 为空，界面可以重试注册。
      this.broadcast()
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`已登录，但工作台注册失败：${reason}`)
    }
    this.broadcast()
    return this.getState()
  }

  private async ensureWorkbench(name: string): Promise<void> {
    const snapshot = this.store.snapshot()
    if (snapshot.workbench) {
      this.syncGatewayBinding()
      this.heartbeat.start()
      return
    }
    if (!snapshot.tokens) throw new Error('请先登录')
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const publicJwk = publicKey.export({ format: 'jwk' }) as MobileRemoteJwk
    const privateJwk = privateKey.export({ format: 'jwk' }) as MobileRemoteJwk
    const secret = randomBytes(32).toString('base64url')
    const result = await this.authed((token) =>
      this.client().createWorkbench(token, {
        name,
        installationId: this.store.installationId,
        version: this.version,
        secret,
        publicKey: { kty: 'EC', crv: 'P-256', x: publicJwk.x!, y: publicJwk.y! },
      }),
    )
    if (snapshot.account !== this.store.snapshot().account || snapshot.serverUrl !== this.store.snapshot().serverUrl) {
      throw new Error('登录状态已变更')
    }
    this.store.setWorkbench({
      id: result.workbench.id,
      name: result.workbench.name,
      publicJwk,
      privateJwk,
      secret,
    })
    this.syncGatewayBinding()
    this.heartbeat.start()
  }

  /** 带自动刷新的账号请求：过期前主动刷新，401 时再刷新重试一次。 */
  private async authed<T>(run: (token: string) => Promise<T>): Promise<T> {
    const owner = this.store.snapshot().account
    let tokens = this.store.snapshot().tokens
    if (!tokens) throw new Error('请先登录')
    if (tokens.accessExpiresAt - TOKEN_REFRESH_MARGIN_MS <= Date.now()) {
      tokens = await this.refreshTokens(tokens.refreshToken)
    }
    try {
      return await run(tokens.accessToken)
    } catch (error) {
      if (!(error instanceof ControlPlaneError) || error.status !== 401) throw error
      if (owner !== this.store.snapshot().account) throw error
      const next = await this.refreshTokens(tokens.refreshToken)
      return run(next.accessToken)
    }
  }

  private refreshTokens(refreshToken: string): Promise<StoredTokens> {
    const current = this.store.snapshot().tokens
    if (!current) return Promise.reject(new Error('请先登录'))
    // 迟到的 401 复用已经轮换好的令牌。
    if (current.refreshToken !== refreshToken) return Promise.resolve(current)
    if (this.refreshing?.token === refreshToken) return this.refreshing.task
    const task = this.rotateTokens(refreshToken).finally(() => {
      if (this.refreshing?.task === task) this.refreshing = null
    })
    this.refreshing = { token: refreshToken, task }
    return task
  }

  private async rotateTokens(refreshToken: string): Promise<StoredTokens> {
    try {
      const result = await this.client().refresh(refreshToken)
      const next: StoredTokens = {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        accessExpiresAt: Date.now() + result.expiresIn * 1000,
      }
      if (this.store.snapshot().tokens?.refreshToken !== refreshToken) throw new Error('登录状态已变更')
      this.store.setTokens(next)
      return next
    } catch (error) {
      // 只有服务端明确拒绝刷新令牌时才清登录态；网络抖动应保留会话，恢复后还能继续用。
      if (error instanceof ControlPlaneError && (error.status === 401 || error.status === 403)) {
        if (this.store.snapshot().tokens?.refreshToken !== refreshToken) throw error
        this.clearLogin()
        throw new Error(`登录已过期：${error.message}`)
      }
      throw error instanceof ControlPlaneError
        ? new Error(`刷新登录状态失败：${error.message}`)
        : new Error('刷新登录状态失败，请检查网络')
    }
  }

  private ensureHeartbeat(): void {
    const snapshot = this.store.snapshot()
    if (snapshot.workbench && snapshot.tokens) {
      this.syncGatewayBinding()
      this.heartbeat.start()
    }
  }

  /**
   * 把控制面里的工作台 id 同步给本机网关。
   * 网关要靠 workbenchId 校验配对凭证的 aud、靠 controlPlaneUrl 拉 JWKS；
   * 老版本升级上来的用户本地已有工作台但没有绑定，这里补写一次即可。
   */
  private syncGatewayBinding(): void {
    const snapshot = this.store.snapshot()
    if (!snapshot.workbench) return
    this.gateway.bindWorkbench({
      workbenchId: snapshot.workbench.id,
      controlPlaneUrl: snapshot.serverUrl,
    })
  }

  private resetRuntime(): void {
    this.heartbeat.reset()
  }

  private broadcast(): void {
    // 登录、注册工作台、换账号、退出都会触发状态变化；中继按新状态自己启停。
    this.relay.sync()
    const state = this.getState()
    for (const listener of this.listeners) listener(state)
  }
}
