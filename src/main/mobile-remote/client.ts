/** 控制面 HTTP 客户端：只负责协议，不保存状态。 */

export class ControlPlaneError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ControlPlaneError'
  }
}

export interface SessionResponse {
  user: {
    id: string
    username: string
    displayName: string
    instanceRole: string
    personalOrgId: string | null
  }
  accessToken: string
  refreshToken: string
  expiresIn: number
}

export interface WorkbenchResponse {
  id: string
  name: string
  version: string | null
  online: boolean
  lastSeenAt: string | null
  createdAt: string
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE'
  body?: unknown
  token?: string
  workbenchSecret?: string
}

const TIMEOUT_MS = 15_000

export class ControlPlaneClient {
  private readonly baseUrl: string

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    if (options.token) headers.authorization = `Bearer ${options.token}`
    if (options.workbenchSecret) headers['x-workbench-secret'] = options.workbenchSecret

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? '请求超时' : '无法连接控制面'
      throw new ControlPlaneError(0, 'network_error', `${reason}：${this.baseUrl}`)
    }

    if (response.status === 204) return undefined as T
    const text = await response.text()
    let payload: unknown = null
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = null
    }
    if (!response.ok) {
      const body = payload as { error?: { code?: string; message?: string } } | null
      throw new ControlPlaneError(
        response.status,
        body?.error?.code ?? 'http_error',
        body?.error?.message ?? `控制面返回 ${response.status}`,
      )
    }
    return payload as T
  }

  health(): Promise<{ ok: boolean }> {
    return this.request('/health')
  }

  register(input: { username: string; password: string; displayName?: string }): Promise<SessionResponse> {
    return this.request('/cp/v1/auth/register', { method: 'POST', body: input })
  }

  login(input: { username: string; password: string }): Promise<SessionResponse> {
    return this.request('/cp/v1/auth/login', { method: 'POST', body: input })
  }

  refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    return this.request('/cp/v1/auth/refresh', { method: 'POST', body: { refreshToken } })
  }

  logout(refreshToken: string): Promise<void> {
    return this.request('/cp/v1/auth/logout', { method: 'POST', body: { refreshToken } })
  }

  me(token: string): Promise<{ user: SessionResponse['user'] }> {
    return this.request('/cp/v1/me', { token })
  }

  createWorkbench(
    token: string,
    input: { installationId?: string; name: string; publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string }; secret: string; version?: string },
  ): Promise<{ workbench: WorkbenchResponse }> {
    return this.request('/cp/v1/workbenches', { method: 'POST', token, body: input })
  }

  listWorkbenches(token: string): Promise<{ workbenches: WorkbenchResponse[] }> {
    return this.request('/cp/v1/workbenches', { token })
  }

  heartbeat(
    workbenchId: string,
    secret: string,
    version: string,
    gatewayUrl?: string,
  ): Promise<{ ok: boolean; serverTime: string; revokedDeviceIds?: string[] }> {
    return this.request(`/cp/v1/workbenches/${workbenchId}/heartbeat`, {
      method: 'POST',
      workbenchSecret: secret,
      body: { version, gatewayUrl },
    })
  }

  /** 上报任务状态事件（工作台密钥认证）；服务端按 eventId 去重。 */
  publishTaskEvents(
    workbenchId: string,
    secret: string,
    events: unknown[],
  ): Promise<{ ok: boolean; accepted: number; duplicates: number; cursor: number }> {
    return this.request(`/cp/v1/workbenches/${encodeURIComponent(workbenchId)}/tasks/events`, {
      method: 'POST',
      workbenchSecret: secret,
      body: { events },
    })
  }

  /** 工作台领取一条离线任务（工作台密钥认证）。 */
  claimQueuedTask(
    workbenchId: string,
    secret: string,
  ): Promise<{ task: { id: string; sessionId: string; prompt: string; title: string; expiresAt: string } | null }> {
    return this.request(`/cp/v1/workbenches/${encodeURIComponent(workbenchId)}/queued-tasks/claim`, {
      method: 'POST',
      workbenchSecret: secret,
      body: {},
    })
  }

  /** 回传离线任务执行结果（重复回传幂等）。 */
  completeQueuedTask(
    workbenchId: string,
    secret: string,
    taskId: string,
    result: { ok: boolean; error?: string },
  ): Promise<{ ok: boolean }> {
    return this.request(`/cp/v1/workbenches/${encodeURIComponent(workbenchId)}/queued-tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'POST',
      workbenchSecret: secret,
      body: result,
    })
  }

  deleteWorkbench(token: string, workbenchId: string): Promise<void> {
    return this.request(`/cp/v1/workbenches/${workbenchId}`, { method: 'DELETE', token })
  }

  listDevices(token: string): Promise<{
    devices: Array<{
      id: string
      name: string
      revoked: boolean
      lastSeenAt: string | null
      createdAt: string
      workbenches: Array<{ id: string; name: string; scopes: string[] }>
    }>
  }> {
    return this.request('/cp/v1/devices', { token })
  }

  revokeDevice(token: string, deviceId: string): Promise<void> {
    return this.request(`/cp/v1/devices/${deviceId}`, { method: 'DELETE', token })
  }
}
