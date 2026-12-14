import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import type { MobileRemoteJwk, MobileRemoteUser } from '../../shared/mobile-remote'
import { DEFAULT_CONTROL_PLANE_URL } from '../../shared/mobile-remote'

export interface StoredWorkbench {
  id: string
  name: string
  publicJwk: MobileRemoteJwk
  privateJwk: MobileRemoteJwk
  secret: string
}

export interface StoredTokens {
  accessToken: string
  refreshToken: string
  accessExpiresAt: number
}

interface SecretBlob {
  tokens: StoredTokens | null
  workbench: { privateJwk: MobileRemoteJwk; secret: string } | null
}

interface PersistedShape {
  installationId: string
  version: 1
  serverUrl: string
  account: MobileRemoteUser | null
  workbench: { id: string; name: string; publicJwk: MobileRemoteJwk } | null
  /** safeStorage 加密后的 base64；包含账号令牌、工作台私钥与工作台密钥。 */
  secrets: string | null
}

export interface StoreSnapshot {
  serverUrl: string
  account: MobileRemoteUser | null
  workbench: StoredWorkbench | null
  tokens: StoredTokens | null
}

const EMPTY_SECRETS: SecretBlob = { tokens: null, workbench: null }

/**
 * 手机远程配置的本地存储。
 * 账号令牌和工作台私钥属于凭据，统一走 safeStorage 加密后落盘；
 * 其余元数据（账号名、工作台 id/公钥）可以明文保存。
 */
export class MobileRemoteStore {
  private readonly file: string
  private data: PersistedShape
  private secrets: SecretBlob

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'mobile-remote.json')
    this.data = this.load()
    this.secrets = this.readSecrets()
  }

  private load(): PersistedShape {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<PersistedShape>
      return {
        version: 1,
        installationId: parsed.installationId ?? randomUUID(),
        serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : DEFAULT_CONTROL_PLANE_URL,
        account: parsed.account ?? null,
        workbench: parsed.workbench ?? null,
        secrets: typeof parsed.secrets === 'string' ? parsed.secrets : null,
      }
    } catch {
      return {
        version: 1,
        installationId: randomUUID(),
        serverUrl: DEFAULT_CONTROL_PLANE_URL,
        account: null,
        workbench: null,
        secrets: null,
      }
    }
  }

  private readSecrets(): SecretBlob {
    if (!this.data.secrets) return { ...EMPTY_SECRETS }
    try {
      if (!safeStorage.isEncryptionAvailable()) return { ...EMPTY_SECRETS }
      const raw = safeStorage.decryptString(Buffer.from(this.data.secrets, 'base64'))
      const parsed = JSON.parse(raw) as Partial<SecretBlob>
      return {
        tokens: parsed.tokens ?? null,
        workbench: parsed.workbench ?? null,
      }
    } catch {
      return { ...EMPTY_SECRETS }
    }
  }

  get installationId(): string {
    return this.data.installationId
  }

  snapshot(): StoreSnapshot {
    const { tokens, workbench } = this.secrets
    return {
      serverUrl: this.data.serverUrl,
      account: this.data.account,
      tokens,
      workbench:
        this.data.workbench && workbench
          ? {
              id: this.data.workbench.id,
              name: this.data.workbench.name,
              publicJwk: this.data.workbench.publicJwk,
              privateJwk: workbench.privateJwk,
              secret: workbench.secret,
            }
          : null,
    }
  }

  setServerUrl(serverUrl: string): void {
    this.data.serverUrl = serverUrl
    this.persist()
  }

  setSession(account: MobileRemoteUser, tokens: StoredTokens): void {
    this.data.account = account
    this.secrets.tokens = tokens
    this.persist()
  }

  setTokens(tokens: StoredTokens): void {
    this.secrets.tokens = tokens
    this.persist()
  }

  setWorkbench(workbench: StoredWorkbench): void {
    this.data.workbench = {
      id: workbench.id,
      name: workbench.name,
      publicJwk: workbench.publicJwk,
    }
    this.secrets.workbench = { privateJwk: workbench.privateJwk, secret: workbench.secret }
    this.persist()
  }

  clearWorkbench(): void {
    this.data.workbench = null
    this.secrets.workbench = null
    this.persist()
  }

  clearSession(): void {
    this.data.account = null
    this.data.workbench = null
    this.secrets = { ...EMPTY_SECRETS }
    this.persist()
  }

  private persist(): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统不支持安全存储，不能保存账号令牌与工作台凭据')
    }
    this.data.secrets = safeStorage.encryptString(JSON.stringify(this.secrets)).toString('base64')
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      // 与 settings.json 相同：先写临时文件再原子替换，避免崩溃留下半个 JSON。
      writeFileSync(temp, `${JSON.stringify(this.data, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      renameSync(temp, this.file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
  }
}
