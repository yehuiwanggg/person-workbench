import { useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import type {
  ResourceConnectionSummary,
  ResourceDatabase,
  ResourcesSnapshot,
} from '../../../../shared/resources'
import { resourceSessionKey } from '../../../../shared/resources'
import {
  aggregateRuntime,
  connectionTarget,
  isRedisConnection,
  kindLabel,
  runtimeLabel,
} from './resource-utils'
import type { ConnectionTreeController } from './useConnectionTree'

export interface TreeSelection {
  connectionId: string
  database: string | null
}

export interface ActiveTreeTable {
  connectionId: string
  database: string | null
  table: string
}

interface ConnectionTreeProps {
  connections: ResourceConnectionSummary[]
  snapshot: ResourcesSnapshot | null
  tree: ConnectionTreeController
  selection: TreeSelection | null
  activeTable: ActiveTreeTable | null
  search: string
  onSearch: (value: string) => void
  onSelectConnection: (connection: ResourceConnectionSummary) => void
  onSelectDatabase: (connection: ResourceConnectionSummary, database: ResourceDatabase) => void
  onOpenTable: (
    connection: ResourceConnectionSummary,
    database: ResourceDatabase,
    table: string,
  ) => void
}

function indent(depth: number): CSSProperties {
  return { paddingLeft: 8 + depth * 13 }
}

function databaseValue(
  connection: ResourceConnectionSummary,
  database: ResourceDatabase,
): string | null {
  // SQLite 一个文件就是一个库，会话 key 用 null，和主进程保持一致。
  return connection.kind === 'sqlite' ? null : database.name
}

export function ConnectionTree({
  connections,
  snapshot,
  tree,
  selection,
  activeTable,
  search,
  onSearch,
  onSelectConnection,
  onSelectDatabase,
  onOpenTable,
}: ConnectionTreeProps): ReactElement {
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set())
  const needle = search.trim().toLowerCase()
  const hit = (text: string): boolean => !needle || text.toLowerCase().includes(needle)

  const groupOpen = (key: string): boolean => !closedGroups.has(key)

  const toggleGroup = (key: string): void => {
    const next = new Set(closedGroups)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setClosedGroups(next)
  }

  const tablesHit = (
    connection: ResourceConnectionSummary,
    database: ResourceDatabase,
  ): boolean => {
    const key = resourceSessionKey(connection.id, databaseValue(connection, database))
    const data = tree.databases[key]?.tables
    if (!data) return false
    return [...data.tables.map((table) => table.name), ...data.views].some((name) => hit(name))
  }

  const connectionVisible = (connection: ResourceConnectionSummary): boolean => {
    if (!needle) return true
    if (hit(connection.name) || hit(kindLabel(connection.kind)) || hit(connectionTarget(connection))) {
      return true
    }
    const node = tree.connections[connection.id]
    return Boolean(node?.databases.some((database) => hit(database.name) || tablesHit(connection, database)))
  }

  const databaseVisible = (
    connection: ResourceConnectionSummary,
    database: ResourceDatabase,
  ): boolean => {
    if (!needle) return true
    if (hit(connection.name)) return true
    return hit(database.name) || tablesHit(connection, database)
  }

  return (
    <div className="res-tree-shell">
      <input
        className="res-tree-search"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        placeholder="搜索库或表"
        spellCheck={false}
      />

      <div className="res-tree" role="tree">
        {connections.length === 0 ? (
          <p className="res-tree-empty">还没有数据库连接。</p>
        ) : (
          connections.map((connection) => {
            if (!connectionVisible(connection)) return null
            const redis = isRedisConnection(connection)
            const node = tree.connections[connection.id]
            // Redis 没有「库」的展开层：库号在右侧工作区切换，树里只作为连接入口。
            const expanded = !redis && (tree.expandedConnections.has(connection.id) || Boolean(needle))
            const state = aggregateRuntime(snapshot, connection.id)
            const isSelected =
              selection?.connectionId === connection.id && selection.database === null
            const databases = (node?.databases ?? []).filter((database) =>
              databaseVisible(connection, database),
            )

            return (
              <div key={connection.id} className="res-tree-section">
                <button
                  type="button"
                  className={`res-node is-connection${isSelected ? ' is-selected' : ''}`}
                  style={indent(0)}
                  onClick={() => {
                    onSelectConnection(connection)
                    if (!redis) tree.toggleConnection(connection.id)
                  }}
                  title={connectionTarget(connection)}
                >
                  {redis ? (
                    <span className="res-node-caret is-placeholder" aria-hidden="true" />
                  ) : (
                    <span className={`res-node-caret${expanded ? ' is-open' : ''}`}>▸</span>
                  )}
                  <span className={`res-status-dot is-${state?.status ?? 'stopped'}`} />
                  <span className="res-node-label is-strong">{connection.name}</span>
                  <span className="res-node-state">{runtimeLabel(state)}</span>
                </button>

                {!redis && expanded ? (
                  <div className="res-tree-children">
                    {node?.loading && node.databases.length === 0 ? (
                      <div className="res-node-note" style={indent(1)}>
                        正在读取库…
                      </div>
                    ) : null}
                    {node?.error ? (
                      <div className="res-node-note is-error" style={indent(1)}>
                        {node.error}
                      </div>
                    ) : null}
                    {node && !node.loading && !node.error && databases.length === 0 ? (
                      <div className="res-node-note" style={indent(1)}>
                        {needle ? '没有匹配的库' : '没有可访问的库'}
                      </div>
                    ) : null}

                    {databases.map((database) => {
                      const value = databaseValue(connection, database)
                      const key = resourceSessionKey(connection.id, value)
                      const dbState = tree.databases[key]
                      const dbExpanded = tree.expandedDatabases.has(key) || Boolean(needle)
                      const dbSelected =
                        selection?.connectionId === connection.id && selection.database === value

                      const tableRows = (dbState?.tables?.tables ?? []).map((table) => ({
                        name: table.name,
                        meta: table.rows,
                      }))
                      const viewRows = (dbState?.tables?.views ?? []).map((name) => ({
                        name,
                        meta: 0,
                      }))
                      const groups = [
                        { id: 'tables', label: '表', rows: tableRows },
                        { id: 'views', label: '视图', rows: viewRows },
                      ]

                      return (
                        <div key={key}>
                          <button
                            type="button"
                            className={`res-node is-database${database.system ? ' is-system' : ''}${dbSelected ? ' is-selected' : ''}`}
                            style={indent(1)}
                            onClick={() => {
                              onSelectDatabase(connection, database)
                              tree.toggleDatabase(connection.id, value)
                            }}
                            title={database.name}
                          >
                            <span className={`res-node-caret${dbExpanded ? ' is-open' : ''}`}>▸</span>
                            <span className="res-node-label">{database.name}</span>
                            {dbState?.tables ? (
                              <span className="res-node-count">{dbState.tables.tables.length}</span>
                            ) : null}
                          </button>

                          {dbExpanded ? (
                            <div className="res-tree-children">
                              {dbState?.loading && !dbState.tables ? (
                                <div className="res-node-note" style={indent(2)}>
                                  正在读取表…
                                </div>
                              ) : null}
                              {dbState?.error ? (
                                <div className="res-node-note is-error" style={indent(2)}>
                                  {dbState.error}
                                </div>
                              ) : null}

                              {dbState?.tables
                                ? groups.map((group) => {
                                    const rows = group.rows.filter((row) => hit(row.name))
                                    if (needle && rows.length === 0) return null
                                    const groupKey = `${key}\u0001${group.id}`
                                    const open = groupOpen(groupKey) || Boolean(needle)
                                    return (
                                      <div key={groupKey}>
                                        <button
                                          type="button"
                                          className="res-node is-group"
                                          style={indent(2)}
                                          onClick={() => toggleGroup(groupKey)}
                                        >
                                          <span className={`res-node-caret${open ? ' is-open' : ''}`}>
                                            ▸
                                          </span>
                                          <span className="res-node-label">{group.label}</span>
                                          <span className="res-node-count">{group.rows.length}</span>
                                        </button>
                                        {open
                                          ? rows.map((row) => {
                                              const active =
                                                activeTable?.connectionId === connection.id &&
                                                activeTable.database === value &&
                                                activeTable.table === row.name
                                              return (
                                                <button
                                                  key={row.name}
                                                  type="button"
                                                  className={`res-node is-table${active ? ' is-active' : ''}`}
                                                  style={indent(3)}
                                                  onClick={() =>
                                                    onOpenTable(connection, database, row.name)
                                                  }
                                                  title={`${row.name} · ${row.meta} 行`}
                                                >
                                                  <span className="res-node-label">{row.name}</span>
                                                  <span className="res-node-count">{row.meta}</span>
                                                </button>
                                              )
                                            })
                                          : null}
                                      </div>
                                    )
                                  })
                                : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}