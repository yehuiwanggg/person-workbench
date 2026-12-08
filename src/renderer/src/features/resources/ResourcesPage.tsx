import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ResourceConnectionSummary,
  ResourceDatabase,
} from '../../../../shared/resources'
import { resourceSessionKey } from '../../../../shared/resources'
import { ConnectionDialog } from './ConnectionDialog'
import { ConnectionTree } from './ConnectionTree'
import type { TreeSelection } from './ConnectionTree'
import { DatabaseWorkspace } from './DatabaseWorkspace'
import { RedisWorkspace } from './redis/RedisWorkspace'
import {
  aggregateRuntime,
  connectionTarget,
  isBusy,
  isOpen,
  isRedisConnection,
  kindLabel,
  runtimeLabel,
} from './resource-utils'
import { useConnectionTree } from './useConnectionTree'
import { useDatabase } from './useDatabase'
import { useResources } from './useResources'

export function ResourcesPage(): ReactElement {
  const resources = useResources()
  const tree = useConnectionTree(resources)
  const tabs = useDatabase()
  const [selection, setSelection] = useState<TreeSelection | null>(null)
  const [search, setSearch] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ResourceConnectionSummary | null>(null)

  // 固定快照里的连接数组引用，避免标题和选中效应的依赖每次渲染都变化。
  const connections = useMemo(
    () => resources.snapshot?.connections ?? [],
    [resources.snapshot],
  )

  useEffect(() => {
    if (selection && connections.some((connection) => connection.id === selection.connectionId)) {
      return
    }
    setSelection(connections[0] ? { connectionId: connections[0].id, database: null } : null)
  }, [connections, selection])

  // Redis 没有页签：选中连接本身就代表当前工作区，优先于 SQL 页签。
  const headerSession = useMemo<TreeSelection | null>(() => {
    const selected = selection
      ? connections.find((connection) => connection.id === selection.connectionId)
      : null
    if (selected?.kind === 'redis') return selection
    return tabs.activeTab
      ? { connectionId: tabs.activeTab.connectionId, database: tabs.activeTab.database }
      : selection
  }, [connections, selection, tabs.activeTab])
  const headerConnection = useMemo(
    () => connections.find((connection) => connection.id === headerSession?.connectionId) ?? null,
    [connections, headerSession],
  )
  // 配置里的默认库和当前选中的库可能不同，标题与会话都跟随选中的库。
  const headerDatabase = headerConnection
    ? headerConnection.kind === 'sqlite'
      ? null
      : isRedisConnection(headerConnection)
        ? (headerConnection.database ?? '0')
        : (headerSession?.database ?? headerConnection.database ?? null)
    : null
  // Redis 的会话 key 带库号，而工作区里的库是局部状态，页头用连接级聚合。
  const headerKey =
    headerConnection && !isRedisConnection(headerConnection)
      ? resourceSessionKey(headerConnection.id, headerDatabase)
      : null
  const headerRuntime =
    headerConnection && isRedisConnection(headerConnection)
      ? aggregateRuntime(resources.snapshot, headerConnection.id)
      : headerKey
        ? resources.snapshot?.runtimes[headerKey]
        : undefined
  const headerTables = headerKey ? tree.databases[headerKey]?.tables : undefined
  const running = headerRuntime?.status === 'running'
  // Redis 的 running 没有 url，断开入口按状态判断，不能复用 isOpen。
  const open = Boolean(running && headerConnection && isRedisConnection(headerConnection)) || isOpen(headerRuntime)

  const selectConnection = useCallback((connection: ResourceConnectionSummary): void => {
    setSelection({ connectionId: connection.id, database: null })
  }, [])

  const selectDatabase = useCallback(
    (connection: ResourceConnectionSummary, database: ResourceDatabase): void => {
      setSelection({
        connectionId: connection.id,
        database: connection.kind === 'sqlite' ? null : database.name,
      })
    },
    [],
  )

  const openTable = useCallback(
    (connection: ResourceConnectionSummary, database: ResourceDatabase, table: string): void => {
      const value = connection.kind === 'sqlite' ? null : database.name
      tabs.openTable(connection.id, value, table)
      setSelection({ connectionId: connection.id, database: value })
    },
    [tabs],
  )

  const connect = (): void => {
    if (!headerConnection) return
    // Redis 的库号是连接参数，缺省时用连接配置里保存的库。
    const database = isRedisConnection(headerConnection)
      ? (headerConnection.database ?? '0')
      : headerDatabase
    void resources.start(headerConnection.id, database)
  }

  const disconnect = async (): Promise<void> => {
    if (!headerConnection) return
    const id = headerConnection.id
    await resources.stop(id)
    tabs.dropConnection(id)
    tree.dropConnection(id)
  }

  const openQuery = (): void => {
    if (!headerConnection) return
    tabs.openQuery(headerConnection.id, headerDatabase)
    setSelection({
      connectionId: headerConnection.id,
      database: headerSession?.database ?? null,
    })
  }

  const removeHeader = async (): Promise<void> => {
    if (!headerConnection) return
    if (!window.confirm(`删除连接「${headerConnection.name}」？数据库文件不会被删除。`)) return
    const id = headerConnection.id
    await resources.remove(id)
    tabs.dropConnection(id)
    tree.dropConnection(id)
    setSelection(null)
  }

  const openDialog = (connection: ResourceConnectionSummary | null): void => {
    setEditing(connection)
    setDialogOpen(true)
  }

  const meta = headerConnection
    ? [
        kindLabel(headerConnection.kind),
        connectionTarget(headerConnection),
        headerTables
          ? `${headerTables.tables.length} 表 · ${headerTables.views.length} 视图`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  return (
    <div className="resources-page">
      <aside className="resources-side">
        <header className="resources-side-head">
          <div>
            <h1>数据库</h1>
          </div>
          <button
            type="button"
            className="res-icon-button is-accent"
            onClick={() => openDialog(null)}
            title="新建连接"
          >
            +
          </button>
        </header>

        <ConnectionTree
          connections={connections}
          snapshot={resources.snapshot}
          tree={tree}
          selection={selection}
          activeTable={tabs.activeTable}
          search={search}
          onSearch={setSearch}
          onSelectConnection={selectConnection}
          onSelectDatabase={selectDatabase}
          onOpenTable={openTable}
        />
      </aside>

      <section className="resources-main">
        {!resources.snapshot ? (
          <div className="res-center">
            <div className="res-spinner" />
            <p>正在读取连接…</p>
          </div>
        ) : !headerConnection ? (
          <div className="res-empty">
            <h2>连接一个数据库</h2>
            <button type="button" className="res-primary" onClick={() => openDialog(null)}>
              新建连接
            </button>
          </div>
        ) : (
          <>
            <header className="resources-main-head">
              <div className="res-title-block">
                <div className="res-title-row">
                  <h2>{headerConnection.name}</h2>
                  <span className={`res-status-pill is-${headerRuntime?.status ?? 'stopped'}`}>
                    {runtimeLabel(headerRuntime)}
                  </span>
                  {headerDatabase && headerDatabase !== headerConnection.database ? (
                    <span className="res-status-pill is-plain">{headerDatabase}</span>
                  ) : null}
                </div>
                <p>{meta}</p>
              </div>
              <div className="res-actions">
                {running && !isRedisConnection(headerConnection) ? (
                  <button type="button" className="res-secondary" onClick={openQuery}>
                    查询
                  </button>
                ) : null}
                {running && tabs.activeTab?.kind === 'table' && !isRedisConnection(headerConnection) ? (
                  <button
                    type="button"
                    className="res-secondary"
                    onClick={() => void tabs.refresh()}
                  >
                    刷新
                  </button>
                ) : null}
                {running && headerRuntime?.url ? (
                  <button
                    type="button"
                    className="res-secondary"
                    onClick={() => void window.personWorkbench.resources.openExternal(headerRuntime.url ?? '')}
                  >
                    系统打开
                  </button>
                ) : null}
                {open || isBusy(headerRuntime) ? (
                  <button type="button" className="res-secondary" onClick={() => void disconnect()}>
                    断开
                  </button>
                ) : (
                  <button type="button" className="res-primary" onClick={connect}>
                    连接
                  </button>
                )}
                <button
                  type="button"
                  className="res-secondary"
                  onClick={() => openDialog(headerConnection)}
                >
                  编辑
                </button>
                <button type="button" className="res-danger" onClick={() => void removeHeader()}>
                  删除
                </button>
              </div>
            </header>

            {resources.error ? <div className="res-banner is-error">{resources.error}</div> : null}
            {headerRuntime?.status === 'failed' && headerRuntime.error ? (
              <div className="res-banner is-error">{headerRuntime.error}</div>
            ) : null}

            <div className="resources-content">
              {headerConnection && isRedisConnection(headerConnection) ? (
                <RedisWorkspace
                  connection={headerConnection}
                  snapshot={resources.snapshot}
                  start={resources.start}
                />
              ) : tabs.tabs.length > 0 ? (
                <DatabaseWorkspace database={tabs} onNewQuery={openQuery} />
              ) : headerRuntime?.status === 'starting' ? (
                <div className="res-center">
                  <div className="res-spinner" />
                  <p>正在启动 sql-studio…</p>
                </div>
              ) : headerRuntime?.status === 'failed' ? (
                <div className="res-center">
                  <h3>连接失败</h3>
                  <p>{headerRuntime.error ?? 'sql-studio 没有启动成功。'}</p>
                  <button type="button" className="res-primary" onClick={connect}>
                    重试
                  </button>
                </div>
              ) : (
                <div className="res-center">
                  <h3>{headerDatabase ?? headerConnection.name}</h3>
                  <p>{meta}</p>
                  {running ? (
                    <button type="button" className="res-primary" onClick={openQuery}>
                      新建查询
                    </button>
                  ) : (
                    <button type="button" className="res-primary" onClick={connect}>
                      连接
                    </button>
                  )}
                  {!running ? (
                    <button
                      type="button"
                      className="res-link"
                      onClick={() => void resources.load()}
                    >
                      重新读取连接
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </>
        )}
      </section>

      <ConnectionDialog
        open={dialogOpen}
        connection={editing}
        onClose={() => setDialogOpen(false)}
        onSaved={(id) => {
          tree.dropConnection(id)
          setSelection({ connectionId: id, database: null })
          void resources.load()
        }}
      />
    </div>
  )
}