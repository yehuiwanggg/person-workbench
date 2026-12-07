import type { KeyboardEvent, ReactElement } from 'react'
import type { ResourceTableData } from '../../../../shared/resources'
import { TableGrid } from './TableGrid'

interface QueryPaneProps {
  text: string
  result: ResourceTableData | null
  error: string | null
  running: boolean
  onChange: (text: string) => void
  onRun: () => void
}

export function QueryPane({ text, result, error, running, onChange, onRun }: QueryPaneProps): ReactElement {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      onRun()
    }
  }

  return (
    <div className="db-query-pane">
      <header className="db-query-head">
        <div>
          <h2>查询</h2>
          <span>只读</span>
        </div>
        <button type="button" className="res-primary" onClick={onRun} disabled={running} title="Ctrl+Enter">
          {running ? '执行中…' : '执行'}
        </button>
      </header>

      <textarea
        className="db-query-editor"
        value={text}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="SELECT * FROM table LIMIT 100"
      />

      {error ? <div className="res-banner is-error">{error}</div> : null}

      <section className="db-query-result">
        <header>
          <h3>结果</h3>
          <span>{result ? `${result.rows.length} 行` : ''}</span>
        </header>
        {result ? (
          <TableGrid columns={result.columns} rows={result.rows} emptyText="查询没有返回行" />
        ) : (
          <div className="db-pane-state">{error ? null : <p>执行查询后在这里显示结果。</p>}</div>
        )}
      </section>
    </div>
  )
}