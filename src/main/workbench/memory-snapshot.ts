import type { ProjectMemoryItem } from '../../shared/workbench'

export interface MemorySnapshotItem {
  id: string
  kind: string
  text: string
  topic: string | null
  updatedAt: string
  validUntil?: string | null
  weight: number
  rating: number | null
}

const STABLE_KINDS = new Set(['rule', 'decision', 'gotcha'])
const MAX_BODY_BYTES = 256 * 1024
const MAX_ITEMS = 500

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

// 空字符串的两个引号已计入元数据。按 Unicode 码点截断，保留 JSON 转义后的精确字节数。
function fitText(text: string, bytes: number): string {
  let remaining = bytes - 3 // 末尾的省略号
  let end = 0
  for (const char of text) {
    remaining -= jsonBytes(char) - 2
    if (remaining < 0) break
    end += char.length
  }
  return `${text.slice(0, end)}…`
}

/** 先为每条预留元数据和最短摘要，再把短文本省下的字节均分给长文本。 */
export function snapshotMemoryItems(
  items: ProjectMemoryItem[],
  now = Date.now(),
  limit = MAX_ITEMS,
  root: string | null = null,
): MemorySnapshotItem[] {
  const active = items
    .filter(item => item.status === 'active' && item.learning?.rating !== 1)
    .filter(item => !item.validUntil || Date.parse(item.validUntil) > now)
    .sort((left, right) => {
      const weight = (right.learning?.weight ?? 50) - (left.learning?.weight ?? 50)
      if (weight) return weight
      const stable = Number(STABLE_KINDS.has(right.kind)) - Number(STABLE_KINDS.has(left.kind))
      if (stable) return stable
      return (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0)
    })
    .slice(0, Math.min(MAX_ITEMS, Math.max(0, limit)))
  let remaining = MAX_BODY_BYTES - jsonBytes(root ? { root, items: [] } : { scope: 'global', items: [] })
  const rows: MemorySnapshotItem[] = []
  const sizes: Array<{ row: MemorySnapshotItem; bytes: number }> = []
  for (const item of active) {
    const row = {
      id: item.id,
      kind: item.kind,
      text: '',
      topic: item.topic,
      updatedAt: item.updatedAt,
      validUntil: item.validUntil,
      weight: item.learning?.weight ?? 50,
      rating: item.learning?.rating ?? null,
    }
    const overhead = jsonBytes(row) + (rows.length ? 1 : 0)
    if (remaining - overhead < (rows.length + 1) * 24) break
    remaining -= overhead
    row.text = item.text.length <= 2000 ? item.text : item.text.slice(0, 1999).replace(/[\uD800-\uDBFF]$/, '') + '…'
    rows.push(row)
    sizes.push({ row, bytes: jsonBytes(row.text) - 2 })
  }
  sizes.sort((left, right) => left.bytes - right.bytes)
  for (const [index, entry] of sizes.entries()) {
    const budget = Math.floor(remaining / (sizes.length - index))
    if (entry.bytes > budget) entry.row.text = fitText(entry.row.text, budget)
    remaining -= Math.min(budget, entry.bytes)
  }
  return rows
}
