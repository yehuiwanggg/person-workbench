import type { ReactElement } from 'react'
import type { ResourceCell } from '../../../../shared/resources'
import { formatCell } from './database-utils'

interface TableGridProps {
  columns: string[]
  rows: ResourceCell[][]
  rowOffset?: number
  emptyText?: string
}

export function TableGrid({ columns, rows, rowOffset = 0, emptyText = '没有数据' }: TableGridProps): ReactElement {
  return (
    <div className="db-grid-wrap">
      <table className="db-grid">
        <thead>
          <tr>
            <th className="db-grid-index">#</th>
            {columns.map((column, columnIndex) => (
              <th key={`${column}-${columnIndex}`} title={column}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={`${rowOffset + rowIndex}`}>
              <td className="db-grid-index">{rowOffset + rowIndex + 1}</td>
              {columns.map((column, columnIndex) => {
                const cell = formatCell(row[columnIndex] ?? null)
                return (
                  <td
                    key={`${column}-${columnIndex}`}
                    className={`is-${cell.kind}`}
                    title={cell.text.length > 32 || cell.text.includes('\n') ? cell.text : undefined}
                  >
                    {cell.text}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <div className="db-grid-empty">{emptyText}</div> : null}
    </div>
  )
}