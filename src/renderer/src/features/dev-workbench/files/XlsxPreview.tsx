import { useEffect, useMemo, useState } from 'react'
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

function errorLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const line = raw.split('\n')[0]?.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() ?? ''
  return line.slice(0, 160) || '未知错误'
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

// Excel(.xlsx) 预览：读取全部工作表，表格只展示前 500 行 / 60 列，多工作表可切换。
export default function XlsxPreview({ url, name, onExternal }: Props): JSX.Element {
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
  const table = useMemo(() => {
    if (!active) return null
    const rows = active.data
    const totalRows = rows.length
    const totalColumns = rows.reduce((max, row) => Math.max(max, row.length), 0)
    const shown = rows.slice(0, MAX_CSV_ROWS)
    const header = shown[0] ?? []
    const columns = Math.min(totalColumns, MAX_CSV_COLUMNS)
    return {
      header,
      body: shown.slice(1),
      columns,
      totalRows,
      totalColumns,
      truncated: totalRows > MAX_CSV_ROWS || totalColumns > MAX_CSV_COLUMNS,
    }
  }, [active])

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
      {!table || table.totalRows === 0 || table.columns === 0 ? (
        <div className="dev-file-empty">
          <span>这个工作表是空的</span>
        </div>
      ) : (
        <>
          <div className="dev-csv-scroll">
            <table className="dev-csv-table">
              <thead>
                <tr>
                  {Array.from({ length: table.columns }, (_, index) => (
                    <th key={index} scope="col">
                      {cellText(table.header[index] ?? null) || (
                        <span className="dev-csv-empty-head">列 {index + 1}</span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.body.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {Array.from({ length: table.columns }, (_, colIndex) => (
                      <td key={colIndex}>{cellText(row[colIndex] ?? null)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {table.truncated ? (
            <div className="dev-file-note" role="status">
              共 {table.totalRows} 行、{table.totalColumns} 列，仅显示前 {MAX_CSV_ROWS} 行 / {MAX_CSV_COLUMNS} 列。
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
