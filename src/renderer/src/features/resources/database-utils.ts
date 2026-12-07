import type { ResourceCell } from '../../../../shared/resources'

export const TABLE_PAGE_SIZE = 50

export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '')
}

export interface FormattedCell {
  text: string
  kind: 'null' | 'number' | 'boolean' | 'text'
}

export function formatCell(cell: ResourceCell): FormattedCell {
  if (cell === null) return { text: 'NULL', kind: 'null' }
  if (typeof cell === 'number') return { text: String(cell), kind: 'number' }
  if (typeof cell === 'boolean') return { text: cell ? 'true' : 'false', kind: 'boolean' }
  return { text: cell, kind: 'text' }
}

export function pageCount(rowCount: number): number {
  return Math.max(1, Math.ceil(Math.max(0, rowCount) / TABLE_PAGE_SIZE))
}

export function pageRange(page: number, rowCount: number): string {
  if (rowCount <= 0) return '0 行'
  const start = page * TABLE_PAGE_SIZE + 1
  const end = Math.min(rowCount, (page + 1) * TABLE_PAGE_SIZE)
  return `${start}–${end} / ${rowCount}`
}