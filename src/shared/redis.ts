/**
 * Redis 浏览器的数据模型与纯函数。
 *
 * Redis 没有表结构：能展示的是「库 → 键 → 类型/过期时间/值」。这里把键值和
 * 格式化的规则放进 shared，主进程和渲染层用同一份定义，纯函数也能直接测。
 */

export const REDIS_KEY_TYPES = ['string', 'list', 'set', 'zset', 'hash', 'stream'] as const

export type RedisKeyType = (typeof REDIS_KEY_TYPES)[number]

/** TYPE 命令在键不存在时返回 none。 */
export type RedisAnyType = RedisKeyType | 'none'

export interface RedisKeySummary {
  key: string
  type: RedisKeyType
  /** 秒；-1 表示永久，-2 表示键已不存在。 */
  ttl: number
}

export interface RedisKeyList {
  /** 下一次 SCAN 的游标；'0' 表示这次遍历已经结束。 */
  cursor: string
  keys: RedisKeySummary[]
  /** 本次命令实际检查过的键数量，用于提示「扫了 N 个键找到 M 个匹配」。 */
  scanned: number
}

export interface RedisKeyField {
  field: string
  value: string
}

export interface RedisKeyEntry {
  member: string
  score: string
}

export interface RedisStreamEntry {
  id: string
  fields: RedisKeyField[]
}

/**
 * 一个键的只读快照。不同类型只填充对应字段，其余保持空数组/null：
 * 渲染层按 type 分支渲染，不需要再为每种类型各写一套 IPC 协议。
 */
export interface RedisKeyValue {
  key: string
  type: RedisKeyType
  ttl: number
  /** MEMORY USAGE 的字节数；Redis 版本或权限不支持时为 null。 */
  size: number | null
  /** 集合类类型的元素总数（LLEN/SCARD/HLEN/ZCARD/XLEN）；string 为 0。 */
  total: number
  /** 集合元素超过单页上限时为 true。 */
  truncated: boolean
  /** string 类型的内容。 */
  text: string | null
  /** string 内容不是可读文本（含 NUL 或非法 UTF-8）时，text 变为十六进制预览。 */
  binary: boolean
  /** list / set 的元素。 */
  items: string[]
  /** hash 的字段。 */
  fields: RedisKeyField[]
  /** zset 的成员和分数（分数保持字符串，避免大整数精度丢失）。 */
  entries: RedisKeyEntry[]
  /** stream 的条目。 */
  streams: RedisStreamEntry[]
}

/** Redis 默认 16 个库；本机没改 databases 配置时足够用。 */
export const REDIS_MAX_DATABASE = 15

/** 建连默认端口，和 SQL 的 3306/5432 一样在表单里可改。 */
export const REDIS_DEFAULT_PORT = 6379

/** 一次 SCAN 最多返回多少键、每个集合值最多读多少元素。 */
export const REDIS_KEY_PAGE_SIZE = 200
export const REDIS_VALUE_PAGE_SIZE = 200
/** string 值最多读 256 KiB，超出部分标记截断。 */
export const REDIS_VALUE_MAX_BYTES = 256 * 1024
/** SCAN 的 COUNT：提醒参数，服务端仍可能返回更多。 */
export const REDIS_SCAN_COUNT = 500

/** 搜索框留空等于匹配全部键。 */
export function normalizeRedisPattern(input: string | null | undefined): string {
  const value = (input ?? '').trim()
  if (!value) return '*'
  if (value.length > 200) throw new Error('匹配模式过长（最多 200 个字符）')
  return value
}

/**
 * 库号统一存成字符串：它和 SQL 的库名共用 ResourcesApi.database 字段，
 * 渲染层不需要为 Redis 单独处理类型。
 */
export function normalizeRedisDb(
  input: string | number | null | undefined,
  fallback = '0',
): string {
  const raw = input === null || input === undefined ? '' : String(input).trim()
  if (!raw) return fallback
  if (!/^\d{1,2}$/.test(raw) || Number(raw) > REDIS_MAX_DATABASE) {
    throw new Error(`Redis 库号需为 0–${REDIS_MAX_DATABASE} 的整数`)
  }
  return String(Number(raw))
}

export function formatRedisTtl(ttl: number): string {
  if (ttl === -1) return '永久'
  if (ttl < 0) return '已过期'
  if (ttl < 60) return `${ttl} 秒`
  if (ttl < 3600) return `${Math.round(ttl / 60)} 分`
  if (ttl < 86_400) return `${Math.round(ttl / 3600)} 小时`
  return `${Math.round(ttl / 86_400)} 天`
}

export interface RedisText {
  text: string
  binary: boolean
}

/** 只保留前 512 字节的十六进制预览，避免把大二进制值整个塞进 IPC。 */
function hexPreview(bytes: Uint8Array): RedisText {
  let text = ''
  const limit = Math.min(bytes.length, 512)
  for (let index = 0; index < limit; index += 1) {
    text += bytes[index].toString(16).padStart(2, '0')
  }
  return { text, binary: true }
}

/**
 * 二进制安全地展示字符串值：非法 UTF-8 或含 NUL 时不硬解成乱码，
 * 改为十六进制，避免把 JPEG/Protobuf 这类值显示成替换符。
 *
 * 参数用 Uint8Array 而不是 Buffer：这份代码同时被主进程和渲染层的
 * tsconfig 编译，渲染层没有 @types/node。
 */
export function decodeRedisText(bytes: Uint8Array): RedisText {
  if (bytes.includes(0)) return hexPreview(bytes)
  try {
    // fatal 让解码在遇到非法字节时抛错，而不是静默插入 U+FFFD。
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), binary: false }
  } catch {
    return hexPreview(bytes)
  }
}

export function isRedisKeyType(value: string): value is RedisKeyType {
  return (REDIS_KEY_TYPES as readonly string[]).includes(value)
}