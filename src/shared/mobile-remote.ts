/** 手机远程控制面：桌面侧账号、工作台与设备管理的前端契约。 */

export interface MobileRemoteJwk {
  kty: string
  crv: string
  x: string
  y: string
  d?: string
}

export interface MobileRemoteUser {
  id: string
  username: string
  displayName: string
  instanceRole: string
  personalOrgId: string | null
}

export interface MobileRemoteWorkbench {
  id: string
  name: string
  online: boolean
  lastSeenAt: string | null
  createdAt: string | null
}

export interface MobileRemoteDevice {
  id: string
  name: string
  revoked: boolean
  lastSeenAt: string | null
  createdAt: string
  workbenches: Array<{ id: string; name: string; scopes: string[] }>
}

export interface MobileRemoteState {
  serverUrl: string
  signedIn: boolean
  user: MobileRemoteUser | null
  workbench: MobileRemoteWorkbench | null
}

export interface MobileRemoteCredentials {
  username: string
  password: string
  displayName?: string
}

export interface MobileRemoteApi {
  getState: () => Promise<MobileRemoteState>
  setServerUrl: (url: string) => Promise<MobileRemoteState>
  register: (input: MobileRemoteCredentials) => Promise<MobileRemoteState>
  login: (input: { username: string; password: string }) => Promise<MobileRemoteState>
  logout: () => Promise<MobileRemoteState>
  registerWorkbench: (name: string) => Promise<MobileRemoteState>
  removeWorkbench: () => Promise<MobileRemoteState>
  listDevices: () => Promise<MobileRemoteDevice[]>
  revokeDevice: (deviceId: string) => Promise<MobileRemoteDevice[]>
  onChanged: (callback: (state: MobileRemoteState) => void) => () => void
}

function envUrl(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/**
 * 默认地址优先取打包时的 VITE_CONTROL_PLANE_URL；未配置时回退本机控制面。
 * 用户可以在「设置 → 手机」里修改并保存到本机，源码和发行包都不写死公网地址。
 */
export const DEFAULT_CONTROL_PLANE_URL = envUrl(
  import.meta.env?.VITE_CONTROL_PLANE_URL,
  'http://127.0.0.1:8790',
)
