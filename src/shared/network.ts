/** 手机访问预览用的局域网地址。 */
export interface NetworkApi {
  lanAddress(): Promise<string | null>
}

export interface LanInterface {
  name: string
  address: string
  family: string
  internal: boolean
  netmask?: string
}

/**
 * 选一个手机能访问的 IPv4 私网地址。
 * 优先 192.168，其次 10.，最后 172.16–31；跳过回环、虚拟网卡和公网地址。
 */
export function pickLanAddress(items: LanInterface[]): string | null {
  const candidates = items.filter(
    (item) =>
      !item.internal &&
      (item.family === 'IPv4' || item.family === '4') &&
      /^\d{1,3}(\.\d{1,3}){3}$/.test(item.address) &&
      !item.address.startsWith('127.') &&
      !item.address.startsWith('169.254.') &&
      item.address !== '0.0.0.0',
  )
  if (!candidates.length) return null
  const rank = (address: string): number => {
    if (address.startsWith('192.168.')) return 0
    if (address.startsWith('10.')) return 1
    const second = Number(address.split('.')[1])
    if (address.startsWith('172.') && second >= 16 && second <= 31) return 2
    return 3
  }
  const privateOnly = candidates.filter((item) => rank(item.address) < 3)
  const pool = privateOnly.length ? privateOnly : candidates
  pool.sort((left, right) => rank(left.address) - rank(right.address))
  return pool[0]?.address ?? null
}