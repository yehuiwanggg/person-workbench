import { useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ResourceColumnInfo,
  ResourceTableData,
  ResourceTableInfo,
} from '../../../../shared/resources'
import { pageCount, pageRange, TABLE_PAGE_SIZE } from './database-utils'
import { TableGrid } from './TableGrid'

interface TablePaneProps {
  info: ResourceTableInfo | null
  columns: ResourceColumnInfo[]
  data: ResourceTableData | null
  page: number
  loading: boolean
  error: string | null
  onPage: (page: number) => void
  onRefresh: () => void
}

export function TablePane({
  info,
  columns,
  data,
  page,
  loading,
  error,
  onPage,
  onRefresh,
}: TablePaneProps): ReactElement {
  const [mode, setMode] = useState<'data' | 'structure'>('data')
  const pages = pageCount(info?.rowCount ?? 0)

  if (!info) {
    return (
      <div className="db-pane-state">
        {error ? <p>{error}</p> : <div className="res-spinner" />}
      </div>
    )
  }

  return (
    <div className="db-table-pane">
      <header className="db-table-head">
        <div className="db-table-title">
          <h2>{info.name}</h2>
          <span>{pageRange(page, info.rowCount)}</span>
        </div>
        <div className="db-table-actions">
          <button
            type="button"
            className={mode === 'data' ? 'db-segment is-active' : 'db-segment'}
            onClick={() => setMode('data')}
          >
            数据
          </button>
          <button
            type="button"
            className={mode === 'structure' ? 'db-segment is-active' : 'db-segment'}
            onClick={() => setMode('structure')}
          >
            结构
          </button>
          <button type="button" className="res-secondary" onClick={onRefresh} disabled={loading}>
            刷新
          </button>
        </div>
      </header>

      {error ? <div className="res-banner is-error">{error}</div> : null}

      {mode === 'data' ? (
        <>
          <div className="db-grid-area">
            <TableGrid
              columns={data?.columns ?? []}
              rows={data?.rows ?? []}
              rowOffset={page * TABLE_PAGE_SIZE}
              emptyText={loading ? '载入中…' : '没有数据'}
            />
          </div>
          <footer className="db-pager">
            <span>{pageRange(page, info.rowCount)}</span>
            <div>
              <button
                type="button"
                className="res-secondary"
                disabled={page <= 0 || loading}
                onClick={() => onPage(page - 1)}
              >
                上一页
              </button>
              <span className="db-pager-count">
                {page + 1} / {pages}
              </span>
              <button
                type="button"
                className="res-secondary"
                disabled={page >= pages - 1 || loading}
                onClick={() => onPage(page + 1)}
              >
                下一页
              </button>
            </div>
          </footer>
        </>
      ) : (
        <div className="db-structure">
          <div className="db-stat-row">
            <div>
              <span>行</span>
              <strong>{info.rowCount}</strong>
            </div>
            <div>
              <span>列</span>
              <strong>{info.columnCount}</strong>
            </div>
            <div>
              <span>索引</span>
              <strong>{info.indexCount}</strong>
            </div>
            <div>
              <span>大小</span>
              <strong>{info.tableSize}</strong>
            </div>
          </div>

          <section className="db-structure-section">
            <h3>字段</h3>
            <div className="db-grid-wrap is-structure">
              <table className="db-grid">
                <thead>
                  <tr>
                    <th className="db-grid-index">#</th>
                    <th>字段</th>
                    <th>类型</th>
                    <th>允许空</th>
                    <th>主键</th>
                  </tr>
                </thead>
                <tbody>
                  {columns.map((column, index) => (
                    <tr key={column.name}>
                      <td className="db-grid-index">{index + 1}</td>
                      <td>{column.name}</td>
                      <td>{column.dataType}</td>
                      <td>{column.nullable ? 'YES' : 'NO'}</td>
                      <td>{column.primaryKey ? 'PK' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="db-structure-section">
            <h3>DDL</h3>
            <pre className="db-ddl">{info.sql}</pre>
          </section>
        </div>
      )}
    </div>
  )
}