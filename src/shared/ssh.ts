export type SshAuthType = 'password' | 'key'

export interface SshServerInput {
  id?: string
  name?: string
  host: string
  port?: number
  username: string
  authType: SshAuthType
  keyPath?: string
  password?: string
  passphrase?: string
}

export interface SshServer {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: SshAuthType
  keyPath: string
  hasPassword: boolean
  hasPassphrase: boolean
  fingerprint: string
  lastConnectedAt: number
}

export type SshConnectErrorCode =
  | 'HOST_KEY_UNKNOWN'
  | 'HOST_KEY_MISMATCH'
  | 'AUTH'
  | 'NETWORK'
  | 'NO_SESSION'
  | 'UNKNOWN'

export interface SshConnectSuccess {
  ok: true
  sessionId: string
  server: SshServer
  fingerprint: string
  home: string
  banner: string
}

export interface SshConnectFailure {
  ok: false
  code: SshConnectErrorCode
  message: string
  fingerprint?: string
}

export type SshConnectResult = SshConnectSuccess | SshConnectFailure

export interface SshTestResult {
  ok: boolean
  message: string
  code?: SshConnectErrorCode
  fingerprint?: string
  home?: string
  banner?: string
}

export interface SshEntry {
  name: string
  path: string
  dir: boolean
  size: number
  mtime: number
  mode: number
}

export interface SshUploadProgress {
  uploadId: string
  file: string
  index: number
  total: number
  transferred: number
  totalBytes: number
  done: boolean
  error?: string
  remotePath?: string
}

export interface SshUploadResult {
  uploadId: string
  uploaded: number
  failed: number
  errors: string[]
}

export interface SshApi {
  listServers: () => Promise<SshServer[]>
  saveServer: (input: SshServerInput) => Promise<SshServer>
  testServer: (input: SshServerInput) => Promise<SshTestResult>
  deleteServer: (id: string) => Promise<void>
  resetHostKey: (id: string) => Promise<SshServer>
  pickKey: () => Promise<string | null>
  connect: (serverId: string, confirmedFingerprint?: string) => Promise<SshConnectResult>
  disconnect: (sessionId: string) => Promise<void>
  startTerminal: (sessionId: string, cols: number, rows: number) => Promise<void>
  terminalInput: (sessionId: string, data: string) => void
  terminalResize: (sessionId: string, cols: number, rows: number) => void
  closeTerminal: (sessionId: string) => void
  onTerminalData: (callback: (payload: { sessionId: string; data: string }) => void) => () => void
  onTerminalClosed: (callback: (payload: { sessionId: string; reason?: string }) => void) => () => void
  onSessionClosed: (callback: (payload: { sessionId: string }) => void) => () => void
  listDir: (sessionId: string, path: string) => Promise<SshEntry[]>
  mkdir: (sessionId: string, path: string) => Promise<void>
  remove: (sessionId: string, path: string, dir: boolean) => Promise<void>
  rename: (sessionId: string, from: string, to: string) => Promise<void>
  pickFiles: () => Promise<string[]>
  upload: (
    sessionId: string,
    localPaths: string[],
    remoteDir: string,
    overwrite?: boolean,
  ) => Promise<SshUploadResult>
  onUploadProgress: (callback: (payload: SshUploadProgress) => void) => () => void
}
export function verifyHostFingerprint(seen: string, stored: string, confirmed?: string): SshConnectFailure | null {
  const expected = stored || confirmed
  if (expected && expected === seen) return null
  return {
    ok: false,
    code: expected ? 'HOST_KEY_MISMATCH' : 'HOST_KEY_UNKNOWN',
    message: expected ? '服务器指纹与已确认的指纹不一致' : '首次连接，需要确认服务器指纹',
    fingerprint: seen,
  }
}
