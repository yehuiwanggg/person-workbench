import { useCallback, useState } from 'react'
import type { ResourceConnectionSummary, ResourcesSnapshot } from '../../../../../shared/resources'
import {
  REDIS_MAX_DATABASE,
  formatRedisTtl,
} from '../../../../../shared/redis'
import { useRedisBrowser } from '../useRedisBrowser'
import { RedisValueView } from './RedisValueView'

interface RedisWorkspaceProps {
  connection: ResourceConnectionSummary
  snapshot: ResourcesSnapshot | null
  start: (id: string, database: string | null) => Promise<ResourcesSnapshot | null>
}

const DATABASE_OPTIONS = Array.from({ length: REDIS_MAX_DATABASE + 1 }, (_, index) => String(index))

/**
 * Redis 的连接视图：上面选库/搜索，左边键列表，右边键值。
 *
 * 连接由 useRedisBrowser 按需拉起，页面只负责展示当前库的 SCAN 结果；
 * 每次切库都会重新连一次，因为 ioredis 的库是建连时选定的。
 */
export function RedisWorkspace({ connection, snapshot, start }: RedisWorkspaceProps): JSX.Element {
  const browser = useRedisBrowser({ connection, snapshot, start })
  const { database: activeDatabase, deleteKey } = browser
  const [draft, setDraft] = useState('')

  const handleDelete = useCallback(
    async (key: string): Promise<boolean> => {
      // 删除不可撤销：确认框里带上库号，避免在多个库之间误删。
      const ok = window.confirm(
        `确定删除键「${key}」吗？\n\n当前库：DB ${activeDatabase}，删除后无法撤销。`,
      )
      if (!ok) return false
      return deleteKey(key)
    },
    [activeDatabase, deleteKey],
  )

  return (
    <div className="rd">
      <div className="rd-toolbar">
        <label className="rd-db">
          <span>库</span>
          <select
            value={browser.database}
            onChange={(event) => browser.setDatabase(event.target.value)}
          >
            {DATABASE_OPTIONS.map((value) => (
              <option key={value} value={value}>
                DB {value}
              </option>
            ))}
          </select>
        </label>
        <form
          className="rd-search"
          onSubmit={(event) => {
            event.preventDefault()
            void browser.search(draft)
          }}
        >
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="匹配模式，例如 user:*"
            spellCheck={false}
          />
          <button type="submit" className="res-secondary">
            搜索
          </button>
        </form>
        <span className="rd-count">
          {browser.total === null ? '键总数读取中…' : `库内 ${browser.total} 个键`}
        </span>
        <button
          type="button"
          className="res-secondary"
          onClick={() => void browser.refresh()}
          title="刷新"
        >
          ↻
        </button>
      </div>

      {browser.error ? <div className="res-banner is-error">{browser.error}</div> : null}

      <div className="rd-body">
        <div className="rd-keys" role="listbox" aria-label="键列表">
          {browser.loading ? (
            <p className="rd-note">正在扫描…</p>
          ) : browser.keys.length === 0 ? (
            <p className="rd-empty">没有匹配的键</p>
          ) : (
            browser.keys.map((item) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={browser.selectedKey === item.key}
                className={`rd-key${browser.selectedKey === item.key ? ' is-active' : ''}`}
                onClick={() => void browser.selectKey(item.key)}
                title={item.key}
              >
                <span className={`rd-type is-${item.type}`}>{item.type}</span>
                <span className="rd-key-name">{item.key}</span>
                <span className="rd-ttl">{formatRedisTtl(item.ttl)}</span>
              </button>
            ))
          )}
          {browser.cursor !== '0' ? (
            <button
              type="button"
              className="rd-more"
              disabled={browser.loadingMore}
              onClick={() => void browser.loadMore()}
            >
              {browser.loadingMore ? '加载中…' : '加载更多'}
            </button>
          ) : null}
        </div>

        <RedisValueView
          value={browser.value}
          loading={browser.valueLoading}
          error={browser.valueError}
          onDelete={handleDelete}
        />
      </div>
    </div>
  )
}