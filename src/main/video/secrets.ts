import { safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 视频 Provider 密钥存储：只把 safeStorage 密文写到磁盘，明文只活在主进程内存。
 * 文件结构与 SSH 凭据保持一致的「0600 思路」：目录 0700，文件 0600（Windows 上
 * 由用户目录 ACL 兜底）；解密失败按未配置处理，不会把密文当明文发给远端。
 */
interface SecretsFile {
  version?: unknown
  providers?: unknown
}

type ProviderSecrets = Record<string, Record<string, string>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export class VideoSecretStore {
  private readonly file: string
  private cache: ProviderSecrets | null = null

  constructor(file: string) {
    this.file = file
  }

  private encrypt(value: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统不支持安全存储，无法保存模型密钥')
    }
    return safeStorage.encryptString(value).toString('base64')
  }

  private decrypt(value: string): string {
    try {
      return safeStorage.decryptString(Buffer.from(value, 'base64'))
    } catch {
      return ''
    }
  }

  private load(): ProviderSecrets {
    if (this.cache) return this.cache
    const out: ProviderSecrets = {}
    try {
      if (!existsSync(this.file)) {
        this.cache = out
        return out
      }
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as SecretsFile
      const providers = isRecord(parsed.providers) ? parsed.providers : {}
      for (const [providerId, raw] of Object.entries(providers)) {
        if (!isRecord(raw)) continue
        const map: Record<string, string> = {}
        for (const [key, value] of Object.entries(raw)) {
          if (typeof value === 'string' && value) map[key] = value
        }
        if (Object.keys(map).length) out[providerId] = map
      }
    } catch {
      // 凭据文件损坏时按未配置处理，后续保存会重写一份新的。
    }
    this.cache = out
    return out
  }

  /** 每个字段存的是密文；调用方只拿明文返回值。 */
  get(providerId: string): Record<string, string> {
    const stored = this.load()[providerId] ?? {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(stored)) {
      const plain = this.decrypt(value)
      if (plain) out[key] = plain
    }
    return out
  }

  has(providerId: string, keys: readonly string[]): boolean {
    const stored = this.load()[providerId] ?? {}
    return keys.length > 0 && keys.every((key) => Boolean(stored[key]))
  }

  /**
   * 保存时只更新传入的字段：undefined 表示保持原值，空字符串表示清除该字段。
   * 这样编辑模型配置不会因为没重新输入密钥而把已有 Key 清空。
   */
  set(providerId: string, secrets: Record<string, string> | undefined): void {
    if (!secrets) return
    const all = this.load()
    const next: Record<string, string> = { ...(all[providerId] ?? {}) }
    let changed = false
    for (const [key, value] of Object.entries(secrets)) {
      if (typeof value !== 'string') continue
      if (!value) {
        if (key in next) {
          delete next[key]
          changed = true
        }
        continue
      }
      next[key] = this.encrypt(value)
      changed = true
    }
    if (!changed) return
    if (Object.keys(next).length) all[providerId] = next
    else delete all[providerId]
    this.persist(all)
  }

  private persist(all: ProviderSecrets): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const payload = { version: 1, providers: all }
    writeFileSync(this.file, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    this.cache = all
  }

  clear(providerId: string): void {
    const all = this.load()
    if (!all[providerId]) return
    delete all[providerId]
    this.persist(all)
  }
}
