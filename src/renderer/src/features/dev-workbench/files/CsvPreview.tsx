import { useMemo } from 'react'
import { MAX_CSV_COLUMNS, MAX_CSV_ROWS, parseCsv } from '../../../../../shared/csv'

interface Props {
  text: string
  name: string
}

// CSV/TSV 表格预览：只读、首行当表头、限制显示行列；完整内容可在“文本”视图查看。
export function CsvPreview({ text, name }: Props): JSX.Element {
  const table = useMemo(
    () => parseCsv(text, { delimiter: /\.tsv$/i.test(name) ? '\t' : undefined }),
    [text, name],
  )
  if (table.rows.length === 0) {
    return (
      <div className="dev-file-empty">
        <span>这个 CSV/TSV 文件没有可显示的内容</span>
      </div>
    )
  }
  const header = table.rows[0]
  const body = table.rows.slice(1)
  const columns = Math.max(header.length, ...body.map((row) => row.length))
  const cell = (row: string[], index: number): string => row[index] ?? ''
  const truncated = table.truncatedRows || table.truncatedColumns

  return (
    <div className="dev-csv-viewer">
      <div className="dev-csv-scroll">
        <table className="dev-csv-table">
          <thead>
            <tr>
              {Array.from({ length: columns }, (_, index) => (
                <th key={index} scope="col">
                  {cell(header, index) || <span className="dev-csv-empty-head">列 {index + 1}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {Array.from({ length: columns }, (_, colIndex) => (
                  <td key={colIndex}>{cell(row, colIndex)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated ? (
        <div className="dev-file-note" role="status">
          共 {table.totalRows} 行、{table.totalColumns} 列，仅显示前 {MAX_CSV_ROWS} 行 / {MAX_CSV_COLUMNS} 列；完整内容可切到“文本”查看。
        </div>
      ) : null}
    </div>
  )
}
