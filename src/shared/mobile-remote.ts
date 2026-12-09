/** 手机远程控制面：桌面侧账号、工作台与设备配对的前端契约。 */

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

export interface MobileRemotePairing {
  pairingId: string
  code: string
  expiresAt: string
  /** 已确认的设备名；pending 时为空。 */
  deviceName: string | null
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
  pairing: MobileRemotePairing | null
  lastPaired: { deviceId: string; deviceName: string | null } | null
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
  startPairing: () => Promise<MobileRemoteState>
  cancelPairing: () => Promise<MobileRemoteState>
  listDevices: () => Promise<MobileRemoteDevice[]>
  revokeDevice: (deviceId: string) => Promise<MobileRemoteDevice[]>
  onChanged: (callback: (state: MobileRemoteState) => void) => () => void
}

export const DEFAULT_CONTROL_PLANE_URL = 'http://127.0.0.1:8790'
