import type { KeyboardEvent, ReactElement } from 'react'
import { QueryPane } from './QueryPane'
import { TablePane } from './TablePane'
import type { DatabaseController } from './useDatabase'

interface DatabaseWorkspaceProps {
  database: DatabaseController
  onNewQuery: () => void
}

export function DatabaseWorkspace({ database, onNewQuery }: DatabaseWorkspaceProps): ReactElement {
  const activate = (id: string): void => database.selectTab(id)

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    activate(id)
  }

  return (
    <div className="db-workspace">
      <div className="db-tabs" role="tablist">
        <div className="db-tabs-strip">
          {database.tabs.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === database.activeId}
              tabIndex={0}
              title={
                tab.kind === 'table' && tab.database ? `${tab.database} / ${tab.title}` : tab.title
              }
              className={tab.id === database.activeId ? 'db-tab is-active' : 'db-tab'}
              onClick={() => activate(tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, tab.id)}
              onContextMenu={(event) => {
                // 右键直接关闭页签：这些页签只是查看入口，重开成本低；
                // 屏蔽系统菜单，避免右键弹出“检查元素”之类和关闭动作抢同一次点击。
                event.preventDefault()
                event.stopPropagation()
                database.closeTab(tab.id)
              }}
            >
              <span className={tab.kind === 'query' ? 'db-tab-mark is-query' : 'db-tab-mark'}>
                {tab.kind === 'query' ? 'Q' : 'T'}
              </span>
              <span>{tab.title}</span>
              <button
                type="button"
                className="db-tab-close"
                title="关闭"
                onClick={(event) => {
                  event.stopPropagation()
                  database.closeTab(tab.id)
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="db-tab-add" onClick={onNewQuery} title="新建查询">
          查询 +
        </button>
      </div>

      <div className="db-body">
        {database.activeTab?.kind === 'table' ? (
          <TablePane
            info={database.tableInfo}
            columns={database.tableColumns}
            data={database.tableData}
            page={database.tablePage}
            loading={database.tableLoading}
            error={database.tableError}
            onPage={database.setTablePage}
            onRefresh={() => void database.refresh()}
          />
        ) : database.activeTab?.kind === 'query' ? (
          <QueryPane
            text={database.queryText}
            result={database.queryResult}
            error={database.queryError}
            running={database.querying}
            onChange={database.setQueryText}
            onRun={() => void database.runQuery()}
          />
        ) : (
          <div className="db-empty">
            <h2>{database.activeTab?.title ?? '数据库'}</h2>
            <button type="button" className="res-primary" onClick={onNewQuery}>
              新建查询
            </button>
          </div>
        )}
      </div>
    </div>
  )
}