import { memo, useEffect, useMemo, useState } from 'react'
import readXlsxFile from 'read-excel-file/universal-single-thread'
import { MAX_CSV_COLUMNS, MAX_CSV_ROWS } from '../../../../../shared/csv'

interface Props {
  url: string
  name: string
  onExternal: () => void
}

type Cell = string | number | boolean | Date | null
interface SheetData {
  sheet: string
  data: Cell[][]
}
interface SheetRow {
  number: number
  cells: Cell[]
}
interface SheetView {
  empty: boolean
  header: Cell[] | null
  rows: SheetRow[]
  totalRows: number
  totalColumns: number
  truncated: boolean
}

function errorLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const line = raw.split('\n')[0]?.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() ?? ''
  return line.slice(0, 160) || '未知错误'
}

function isBlankCell(value: Cell): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

function cellText(value: Cell): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return ''
    const hasTime = value.getHours() !== 0 || value.getMinutes() !== 0 || value.getSeconds() !== 0
    return hasTime ? value.toLocaleString('zh-CN') : value.toLocaleDateString('zh-CN')
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return value
}

/**
 * 把工作表裁成适合预览的网格：
 * - 去掉首尾空行/空列，避免大片空白；
 * - 首行有多个非空单元格（或只有一列）时当作表头，否则整张表按正文渲染，
 *   文档式两列表格不会被硬套上「列 1 / 列 2」表头；
 * - 保留 Excel 的原始行号，超过上限时提示截断。
 */
function buildSheetView(data: Cell[][]): SheetView {
  let firstRow = -1
  let lastRow = -1
  let lastCol = -1
  for (let r = 0; r < data.length; r++) {
    const row = data[r] ?? []
    for (let c = 0; c < row.length; c++) {
      if (isBlankCell(row[c])) continue
      if (firstRow < 0) firstRow = r
      lastRow = r
      if (c > lastCol) lastCol = c
    }
  }
  if (firstRow < 0) {
    return { empty: true, header: null, rows: [], totalRows: 0, totalColumns: 0, truncated: false }
  }
  const totalRows = lastRow - firstRow + 1
  const totalColumns = lastCol + 1
  const columns = Math.min(totalColumns, MAX_CSV_COLUMNS)
  const first = data[firstRow] ?? []
  const filled = first.slice(0, columns).filter((cell) => !isBlankCell(cell)).length
  const useHeader = filled >= 2 || columns === 1
  const header = useHeader ? Array.from({ length: columns }, (_, c) => first[c] ?? null) : null
  const bodyStart = useHeader ? firstRow + 1 : firstRow
  const rows: SheetRow[] = []
  for (let r = bodyStart; r <= lastRow && rows.length < MAX_CSV_ROWS; r++) {
    const source = data[r] ?? []
    rows.push({
      number: r + 1,
      cells: Array.from({ length: columns }, (_, c) => source[c] ?? null),
    })
  }
  const dataRows = Math.max(0, lastRow - bodyStart + 1)
  return {
    empty: false,
    header,
    rows,
    totalRows,
    totalColumns,
    truncated: dataRows > MAX_CSV_ROWS || totalColumns > MAX_CSV_COLUMNS,
  }
}

// Excel(.xlsx) 预览：读取全部工作表，网格按需裁切，多工作表可切换。
export default memo(function XlsxPreview({ url, name, onExternal }: Props): JSX.Element {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [sheets, setSheets] = useState<SheetData[]>([])
  const [sheetIndex, setSheetIndex] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setStatus('loading')
    setError('')
    setSheets([])
    setSheetIndex(0)
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(`读取文件失败（HTTP ${response.status}）`)
        const buffer = await response.arrayBuffer()
        if (cancelled) return
        const parsed = (await readXlsxFile(buffer)) as unknown as SheetData[]
        if (cancelled) return
        setSheets(parsed)
        setStatus('ready')
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return
        setStatus('error')
        setError(errorLine(err))
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [url, reloadKey])

  const active = sheets[sheetIndex]
  const view = useMemo(() => (active ? buildSheetView(active.data ?? []) : null), [active])

  if (status === 'loading') {
    return (
      <div className="dev-file-empty">
        <span className="spinner" />
        <span>正在解析 Excel 表格…</span>
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className="dev-file-empty">
        <span>表格解析失败：{error}</span>
        <span className="dev-file-empty-actions">
          <button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button>
          <button type="button" onClick={onExternal}>用默认程序打开</button>
        </span>
      </div>
    )
  }

  return (
    <div className="dev-xlsx-viewer" aria-label={`${name} 表格预览`}>
      {sheets.length > 1 ? (
        <div className="dev-sheet-tabs" role="tablist" aria-label="工作表">
          {sheets.map((sheet, index) => (
            <button
              key={`${sheet.sheet}-${index}`}
              type="button"
              role="tab"
              aria-selected={index === sheetIndex}
              className={index === sheetIndex ? 'is-active' : ''}
              onClick={() => setSheetIndex(index)}
            >
              {sheet.sheet || `工作表 ${index + 1}`}
            </button>
          ))}
        </div>
      ) : null}
      {!view || view.empty ? (
        <div className="dev-file-empty">
          <span>这个工作表是空的</span>
        </div>
      ) : (
        <>
          <div className="dev-xlsx-scroll">
            <table className="dev-xlsx-table">
              {view.header ? (
                <thead>
                  <tr>
                    <th className="dev-xlsx-rownum" scope="col" aria-label="行号" />
                    {view.header.map((cell, index) => {
                      const text = cellText(cell)
                      return (
                        <th key={index} scope="col" title={text || undefined}>
                          {text || <span className="dev-csv-empty-head">列 {index + 1}</span>}
                        </th>
                      )
                    })}
                  </tr>
                </thead>
              ) : null}
              <tbody>
                {view.rows.map((row) => (
                  <tr key={row.number}>
                    <th className="dev-xlsx-rownum" scope="row">
                      {row.number}
                    </th>
                    {row.cells.map((cell, index) => {
                      const text = cellText(cell)
                      const numeric = typeof cell === 'number' && Number.isFinite(cell)
                      return (
                        <td
                          key={index}
                          className={numeric ? 'is-number' : undefined}
                          title={text.length > 18 ? text : undefined}
                        >
                          {text}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="dev-xlsx-status" role="status">
            {sheets.length > 1 ? `工作表 ${sheetIndex + 1} / ${sheets.length} · ` : ''}
            共 {view.totalRows} 行 × {view.totalColumns} 列
            {view.truncated
              ? `，仅显示前 ${MAX_CSV_ROWS} 行 / ${MAX_CSV_COLUMNS} 列`
              : ''}
          </div>
        </>
      )}
    </div>
  )
})
