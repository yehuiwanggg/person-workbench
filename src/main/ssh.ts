import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'
import { Client } from 'ssh2'
import type { ClientChannel, ConnectConfig, SFTPWrapper } from 'ssh2'
import type {
  SshConnectFailure,
  SshConnectResult,
  SshConnectSuccess,
  SshEntry,
  SshServer,
  SshServerInput,
  SshTestResult,
  SshUploadProgress,
  SshUploadResult,
} from '../shared/ssh'

interface StoredSecret {
  password?: string
  passphrase?: string
}

interface StoredServer extends SshServer {
  secret?: StoredSecret
}

interface StoreFile {
  version: 1
  servers: StoredServer[]
}

interface Session {
  id: string
  serverId: string
  conn: Client
  home: string
  banner: string
  fingerprint: string
  sftp?: SFTPWrapper
  terminal?: ClientChannel
  closed: boolean
}

type EventSender = (channel: string, payload: unknown) => void

const DEFAULT_PORT = 22
const CONNECT_TIMEOUT = 15000
const MAX_PASSWORD = 4096
const MAX_PASSPHRASE = 1024
const MAX_NAME = 80

function normalizedHost(host: string): string {
  const value = host.trim()
  if (!value || value.length > 255 || /[\s\u0000-\u001f]/.test(value)) {
    throw new Error('服务器地址不合法')
  }
  return value
}

function normalizedPort(port: number | undefined): number {
  const value = Number(port) || DEFAULT_PORT
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('端口不合法')
  return value
}

function normalizedUser(username: string): string {
  const value = username.trim()
  if (!value || value.length > 128 || /[\s\u0000-\u001f]/.test(value)) {
    throw new Error('用户名不合法')
  }
  return value
}

function normalizedName(name: string | undefined, username: string, host: string): string {
  const value = (name ?? '').trim()
  return (value || `${username}@${host}`).slice(0, MAX_NAME)
}

function fingerprintOf(hex: string): string {
  // ssh2 的 hostHash 给的是十六进制；转成 OpenSSH 常见的 SHA256:base64。
  return `SHA256:${Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '')}`
}

function remoteJoin(dir: string, name: string): string {
  const cleanDir = dir.trim() || '.'
  return posix.join(cleanDir, basename(name))
}

function remotePath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '.'
  return trimmed.replace(/\/{2,}/g, '/')
}

export class SshService {
  private readonly file: string
  private readonly send: EventSender
  private loaded: StoredServer[] | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private readonly sessions = new Map<string, Session>()
  private readonly byServer = new Map<string, string>()

  constructor(userDataDir: string, send: EventSender) {
    this.file = join(userDataDir, 'ssh-servers.json')
    this.send = send
  }

  async listServers(): Promise<SshServer[]> {
    const servers = await this.load()
    return servers.map(publicServer)
  }

  async saveServer(input: SshServerInput): Promise<SshServer> {
    const servers = await this.load()
    const host = normalizedHost(input.host)
    const username = normalizedUser(input.username)
    const port = normalizedPort(input.port)
    const authType = input.authType === 'key' ? 'key' : 'password'
    const keyPath = (input.keyPath ?? '').trim()
    if (authType === 'key') {
      if (!keyPath || !isAbsolute(keyPath)) throw new Error('私钥路径必须是绝对路径')
      const info = await stat(keyPath).catch(() => null)
      if (!info || !info.isFile()) throw new Error('找不到私钥文件')
    }
    if ((input.password?.length ?? 0) > MAX_PASSWORD) throw new Error('密码过长')
    if ((input.passphrase?.length ?? 0) > MAX_PASSPHRASE) throw new Error('私钥口令过长')

    const existing = input.id ? servers.find((item) => item.id === input.id) : undefined
    const id = existing?.id ?? `ssh-${randomUUID()}`
    const secret: StoredSecret = { ...(existing?.secret ?? {}) }
    if (input.password) secret.password = this.encrypt(input.password)
    if (input.passphrase) secret.passphrase = this.encrypt(input.passphrase)
    if (authType === 'key') {
      // 改成密钥认证后不再保留密码，减少凭据暴露面。
      delete secret.password
    } else {
      // 密码认证不需要私钥口令。
      delete secret.passphrase
    }

    const record: StoredServer = {
      id,
      name: normalizedName(input.name, username, host),
      host,
      port,
      username,
      authType,
      keyPath: authType === 'key' ? keyPath : '',
      hasPassword: Boolean(secret.password),
      hasPassphrase: Boolean(secret.passphrase),
      // 地址/端口变了就是另一台主机，旧指纹不能沿用，否则新主机永远连不上也无法重新信任。
      fingerprint: existing && existing.host === host && existing.port === port ? existing.fingerprint : '',
      lastConnectedAt: existing?.lastConnectedAt ?? 0,
      secret: Object.keys(secret).length ? secret : undefined,
    }

    if (existing) {
      const index = servers.indexOf(existing)
      servers[index] = record
    } else {
      servers.push(record)
    }
    await this.persist(servers)
    return publicServer(record)
  }

  async testServer(input: SshServerInput): Promise<SshTestResult> {
    const servers = await this.load()
    const existing = input.id ? servers.find((item) => item.id === input.id) : undefined
    const host = normalizedHost(input.host)
    const username = normalizedUser(input.username)
    const port = normalizedPort(input.port)
    const authType = input.authType === 'key' ? 'key' : 'password'
    const keyPath = (input.keyPath ?? '').trim()
    if (authType === 'key') {
      if (!keyPath || !isAbsolute(keyPath)) return { ok: false, code: 'AUTH', message: '私钥路径必须是绝对路径' }
      const info = await stat(keyPath).catch(() => null)
      if (!info || !info.isFile()) return { ok: false, code: 'AUTH', message: '找不到私钥文件' }
    }
    const saved = existing ? this.secretOf(existing) : {}
    const password = input.password || saved.password || ''
    const passphrase = input.passphrase || saved.passphrase || ''
    if (authType === 'password' && !password) return { ok: false, code: 'AUTH', message: '还没有填写密码' }

    // 测试连接不落盘、不复用已有会话；用一次性的 serverId，避免覆盖已保存服务器的连接映射。
    // 只有主机和端口都没变时才沿用已保存指纹；换地址必须重新确认，不能借旧信任。
    const fingerprint =
      existing && existing.host === host && existing.port === port ? existing.fingerprint : ''
    const record: StoredServer = {
      id: `ssh-test-${randomUUID()}`,
      name: normalizedName(input.name, username, host),
      host,
      port,
      username,
      authType,
      keyPath: authType === 'key' ? keyPath : '',
      hasPassword: Boolean(password),
      hasPassphrase: Boolean(passphrase),
      fingerprint,
      lastConnectedAt: 0,
    }
    const result = await this.open(record, { password, passphrase }, false)
    if (!result.ok) {
      return {
        ok: false,
        code: result.code,
        message: result.message,
        fingerprint: result.fingerprint,
      }
    }
    // 测试成功即关闭这次临时连接，不把测试会话留在会话列表里。
    await this.disconnect(result.sessionId)
    return {
      ok: true,
      message: result.banner ? `连接成功 · ${result.banner}` : '连接成功',
      fingerprint: result.fingerprint,
      home: result.home,
      banner: result.banner,
    }
  }

  async deleteServer(id: string): Promise<void> {
    const servers = await this.load()
    const next = servers.filter((item) => item.id !== id)
    if (next.length === servers.length) return
    await this.persist(next)
    const sessionId = this.byServer.get(id)
    if (sessionId) await this.disconnect(sessionId)
  }

  async resetHostKey(id: string): Promise<SshServer> {
    const servers = await this.load()
    const index = servers.findIndex((item) => item.id === id)
    if (index < 0) throw new Error('服务器不存在')
    const sessionId = this.byServer.get(id)
    if (sessionId) await this.disconnect(sessionId)
    // 服务器重装/轮换 host key 后必须能重新走一次首次信任；只清指纹，不动凭据。
    const updated: StoredServer = { ...servers[index], fingerprint: '' }
    servers[index] = updated
    await this.persist(servers)
    return publicServer(updated)
  }

  

  async connect(serverId: string, trustHostKey = false): Promise<SshConnectResult> {
    const existingId = this.byServer.get(serverId)
    if (existingId) {
      const existing = this.sessions.get(existingId)
      if (existing && !existing.closed) {
        return this.success(existing)
      }
      this.byServer.delete(serverId)
    }
    const servers = await this.load()
    const record = servers.find((item) => item.id === serverId)
    if (!record) return { ok: false, code: 'NO_SESSION', message: '服务器不存在' }
    const secret = this.secretOf(record)
    if (record.authType === 'password' && !secret.password) {
      return { ok: false, code: 'AUTH', message: '还没有保存密码' }
    }
    if (record.authType === 'key') {
      const info = await stat(record.keyPath).catch(() => null)
      if (!info || !info.isFile()) return { ok: false, code: 'AUTH', message: '找不到私钥文件' }
    }
    const result = await this.open(record, secret, trustHostKey)
    if (!result.ok || !trustHostKey) return result

    // 用户刚刚确认了主机指纹；连接成功后才落盘，避免把失败连接写成信任。
    const index = servers.indexOf(record)
    if (index >= 0) {
      servers[index] = { ...record, fingerprint: result.fingerprint, lastConnectedAt: Date.now() }
      await this.persist(servers)
    }
    return { ...result, server: publicServer(servers[index] ?? record) }
  }

  private async open(record: SshServer, secret: StoredSecret, trustHostKey: boolean): Promise<SshConnectResult> {
    const conn = new Client()
    let seenFingerprint = ''
    let hostKeyFailure: SshConnectFailure | null = null

    const config: ConnectConfig = {
      host: record.host,
      port: record.port,
      username: record.username,
      readyTimeout: CONNECT_TIMEOUT,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      hostHash: 'sha256',
      hostVerifier: (hex: string) => {
        seenFingerprint = fingerprintOf(hex)
        if (!record.fingerprint) {
          if (trustHostKey) return true
          hostKeyFailure = {
            ok: false,
            code: 'HOST_KEY_UNKNOWN',
            message: '首次连接，需要确认服务器指纹',
            fingerprint: seenFingerprint,
          }
          return false
        }
        if (record.fingerprint !== seenFingerprint) {
          hostKeyFailure = {
            ok: false,
            code: 'HOST_KEY_MISMATCH',
            message: '服务器指纹和上次不一致',
            fingerprint: seenFingerprint,
          }
          return false
        }
        return true
      },
    }

    if (record.authType === 'key') {
      config.privateKey = await readFile(record.keyPath)
      if (secret.passphrase) config.passphrase = secret.passphrase
    } else {
      config.password = secret.password
    }

    return await new Promise<SshConnectResult>((resolve) => {
      let settled = false
      let banner = ''
      const finish = (value: SshConnectResult): void => {
        if (settled) return
        settled = true
        if (!value.ok) {
          try {
            conn.end()
          } catch {
            // 已经断开时 end 可能抛错，忽略。
          }
        }
        resolve(value)
      }

      conn.on('banner', (message: string) => {
        banner = message.replace(/\r/g, '').trim().slice(0, 500)
      })
      conn.on('ready', () => {
        const sessionId = `ssh-${randomUUID()}`
        const session: Session = {
          id: sessionId,
          serverId: record.id,
          conn,
          home: '/',
          banner,
          fingerprint: seenFingerprint,
          closed: false,
        }
        this.sessions.set(sessionId, session)
        this.byServer.set(record.id, sessionId)
        conn.on('close', () => this.dropSession(sessionId))
        conn.on('error', () => this.dropSession(sessionId))
        void this.resolveHome(session).then((home) => {
          session.home = home
          finish({
            ok: true,
            sessionId,
            server: publicServer({ ...record, fingerprint: seenFingerprint }),
            fingerprint: seenFingerprint,
            home,
            banner,
          })
        })
      })
      conn.on('error', (error: Error & { level?: string }) => {
        if (hostKeyFailure) {
          finish(hostKeyFailure)
          return
        }
        const code = error.level === 'client-authentication' ? 'AUTH' : 'NETWORK'
        finish({ ok: false, code, message: error.message })
      })
      conn.on('close', () => {
        if (!settled) {
          finish({
            ok: false,
            code: hostKeyFailure ? hostKeyFailure.code : 'NETWORK',
            message: hostKeyFailure?.message ?? '连接已关闭',
            fingerprint: seenFingerprint || undefined,
          })
        }
      })
      conn.connect(config)
    })
  }

  private success(session: Session): SshConnectSuccess {
    return {
      ok: true,
      sessionId: session.id,
      server: this.publicById(session.serverId),
      fingerprint: session.fingerprint,
      home: session.home,
      banner: session.banner,
    }
  }

  private publicById(serverId: string): SshServer {
    const record = this.loaded?.find((item) => item.id === serverId)
    return record
      ? publicServer(record)
      : {
          id: serverId,
          name: serverId,
          host: '',
          port: DEFAULT_PORT,
          username: '',
          authType: 'password',
          keyPath: '',
          hasPassword: false,
          hasPassphrase: false,
          fingerprint: '',
          lastConnectedAt: 0,
        }
  }

  private async resolveHome(session: Session): Promise<string> {
    try {
      const sftp = await this.sftp(session)
      return await new Promise<string>((resolve) => {
        sftp.realpath('.', (error, path) => resolve(error ? '/' : path))
      })
    } catch {
      return '/'
    }
  }

  async disconnect(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return
    this.dropSession(sessionId)
    try {
      session.terminal?.close()
    } catch {
      // 忽略已关闭的终端
    }
    try {
      session.conn.end()
    } catch {
      // 忽略已关闭的连接
    }
  }

  private dropSession(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.closed = true
    session.terminal = undefined
    this.sessions.delete(sessionId)
    if (this.byServer.get(session.serverId) === sessionId) this.byServer.delete(session.serverId)
    this.send('ssh:session-closed', { sessionId })
    this.send('ssh:terminal-closed', { sessionId, reason: '连接已关闭' })
  }

  private session(sessionId: string): Session {
    const session = this.sessions.get(sessionId)
    if (!session || session.closed) throw new Error('SSH 会话已断开')
    return session
  }

  private async sftp(session: Session): Promise<SFTPWrapper> {
    if (session.sftp) return session.sftp
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      session.conn.sftp((error, value) => (error ? reject(error) : resolve(value)))
    })
    session.sftp = sftp
    return sftp
  }

  async startTerminal(sessionId: string, cols: number, rows: number): Promise<void> {
    const session = this.session(sessionId)
    if (session.terminal) return
    const stream = await new Promise<ClientChannel>((resolve, reject) => {
      session.conn.shell(
        { term: 'xterm-256color', cols: Math.max(20, cols), rows: Math.max(6, rows) },
        (error, value) => (error ? reject(error) : resolve(value)),
      )
    })
    session.terminal = stream
    stream.on('data', (data: Buffer) => {
      this.send('ssh:terminal-data', { sessionId, data: data.toString('utf8') })
    })
    stream.stderr.on('data', (data: Buffer) => {
      this.send('ssh:terminal-data', { sessionId, data: data.toString('utf8') })
    })
    stream.on('close', () => {
      if (session.terminal === stream) session.terminal = undefined
      this.send('ssh:terminal-closed', { sessionId, reason: '终端已关闭' })
    })
    stream.on('error', (error: Error) => {
      this.send('ssh:terminal-closed', { sessionId, reason: error.message })
    })
  }

  terminalInput(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId)
    if (!session?.terminal) return
    session.terminal.write(data)
  }

  terminalResize(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId)
    if (!session?.terminal) return
    session.terminal.setWindow(Math.max(6, rows), Math.max(20, cols), 0, 0)
  }

  closeTerminal(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session?.terminal) return
    try {
      session.terminal.close()
    } catch {
      // 忽略
    }
    session.terminal = undefined
    this.send('ssh:terminal-closed', { sessionId, reason: '终端已关闭' })
  }

  async listDir(sessionId: string, path: string): Promise<SshEntry[]> {
    const session = this.session(sessionId)
    const sftp = await this.sftp(session)
    const dir = remotePath(path)
    return await new Promise<SshEntry[]>((resolve, reject) => {
      sftp.readdir(dir, (error, list) => {
        if (error) {
          reject(error)
          return
        }
        const entries = list
          .filter((item) => item.filename !== '.' && item.filename !== '..')
          .map((item) => ({
            name: item.filename,
            path: posix.join(dir, item.filename),
            dir: item.attrs.isDirectory(),
            size: item.attrs.size,
            mtime: item.attrs.mtime,
            mode: item.attrs.mode,
          }))
        entries.sort((left, right) => {
          if (left.dir !== right.dir) return left.dir ? -1 : 1
          return left.name.localeCompare(right.name, 'zh-CN')
        })
        resolve(entries)
      })
    })
  }

  async mkdir(sessionId: string, path: string): Promise<void> {
    const session = this.session(sessionId)
    const sftp = await this.sftp(session)
    await new Promise<void>((resolve, reject) => {
      sftp.mkdir(remotePath(path), (error) => (error ? reject(error) : resolve()))
    })
  }

  async remove(sessionId: string, path: string, dir: boolean): Promise<void> {
    const session = this.session(sessionId)
    const sftp = await this.sftp(session)
    const target = remotePath(path)
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error | null): void => (error ? reject(error) : resolve())
      if (dir) sftp.rmdir(target, done)
      else sftp.unlink(target, done)
    })
  }

  async rename(sessionId: string, from: string, to: string): Promise<void> {
    const session = this.session(sessionId)
    const sftp = await this.sftp(session)
    await new Promise<void>((resolve, reject) => {
      sftp.rename(remotePath(from), remotePath(to), (error) => (error ? reject(error) : resolve()))
    })
  }

  async upload(
    sessionId: string,
    localPaths: string[],
    remoteDir: string,
    overwrite = false,
  ): Promise<SshUploadResult> {
    const session = this.session(sessionId)
    const sftp = await this.sftp(session)
    const uploadId = `up-${randomUUID()}`
    const dir = remotePath(remoteDir)
    let uploaded = 0
    let failed = 0
    const errors: string[] = []
    const total = localPaths.length

    for (let index = 0; index < localPaths.length; index += 1) {
      const local = localPaths[index]
      const name = basename(local)
      const remote = remoteJoin(dir, name)
      let bytes = 0
      try {
        const info = await stat(local)
        if (!info.isFile()) throw new Error('不是文件')
        bytes = info.size
        const exists = await this.exists(sftp, remote)
        if (exists && !overwrite) throw new Error('远端已存在同名文件')
        this.progress({
          uploadId,
          file: name,
          index,
          total,
          transferred: 0,
          totalBytes: bytes,
          done: false,
          remotePath: remote,
        })
        await new Promise<void>((resolve, reject) => {
          sftp.fastPut(
            local,
            remote,
            {
              step: (transferred: number, _chunk: number, totalBytes: number) => {
                this.progress({
                  uploadId,
                  file: name,
                  index,
                  total,
                  transferred,
                  totalBytes: totalBytes || bytes,
                  done: false,
                  remotePath: remote,
                })
              },
            },
            (error) => (error ? reject(error) : resolve()),
          )
        })
        uploaded += 1
        this.progress({
          uploadId,
          file: name,
          index,
          total,
          transferred: bytes,
          totalBytes: bytes,
          done: true,
          remotePath: remote,
        })
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        errors.push(`${name}: ${message}`)
        this.progress({
          uploadId,
          file: name,
          index,
          total,
          transferred: 0,
          totalBytes: bytes,
          done: true,
          error: message,
          remotePath: remote,
        })
      }
    }

    return { uploadId, uploaded, failed, errors }
  }

  private async exists(sftp: SFTPWrapper, path: string): Promise<boolean> {
    return await new Promise<boolean>((resolve) => {
      sftp.stat(path, (error) => resolve(!error))
    })
  }

  private progress(payload: SshUploadProgress): void {
    this.send('ssh:upload-progress', payload)
  }

  private async load(): Promise<StoredServer[]> {
    if (this.loaded) return this.loaded
    try {
      const raw = await readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<StoreFile>
      const list = Array.isArray(parsed.servers) ? parsed.servers : []
      this.loaded = list
        .filter((item): item is StoredServer => Boolean(item && typeof item.id === 'string'))
        .map((item) => ({ ...item, secret: item.secret && typeof item.secret === 'object' ? item.secret : undefined }))
    } catch {
      this.loaded = []
    }
    return this.loaded
  }

  private secretOf(record: StoredServer): StoredSecret {
    const secret = record.secret ?? {}
    return {
      password: secret.password ? this.decrypt(secret.password) : '',
      passphrase: secret.passphrase ? this.decrypt(secret.passphrase) : '',
    }
  }

  private encrypt(value: string): string {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统不支持安全存储，不能保存密码')
    return safeStorage.encryptString(value).toString('base64')
  }

  private decrypt(value: string): string {
    try {
      return safeStorage.decryptString(Buffer.from(value, 'base64'))
    } catch {
      return ''
    }
  }

  private async persist(servers: StoredServer[]): Promise<void> {
    this.loaded = servers
    const write = async (): Promise<void> => {
      await mkdir(dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      await writeFile(temp, JSON.stringify({ version: 1, servers } satisfies StoreFile, null, 2), 'utf8')
      await rename(temp, this.file)
    }
    this.writeChain = this.writeChain.then(write, write)
    await this.writeChain
  }

  dispose(): void {
    for (const id of [...this.sessions.keys()]) {
      void this.disconnect(id)
    }
  }
}

function publicServer(server: StoredServer): SshServer {
  const { secret: _secret, ...rest } = server
  return { ...rest, hasPassword: Boolean(server.secret?.password), hasPassphrase: Boolean(server.secret?.passphrase) }
}