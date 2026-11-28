import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  workbenchLabel,
  type AppCapability,
  type MemoryOverview,
  type MemoryProgress,
  type MemoryRule,
  type WorkbenchArea,
} from '../../shared/workbench'
import {
  hindsightStatusLabel,
  type HindsightOverview,
  type HindsightPageContent,
  type HindsightPageSummary,
} from '../../shared/hindsight'

type MemoryTab = 'rules' | 'progress'

interface MemoryPaneProps {
  onOpenSettings?: () => void
}

const AREA_ORDER: WorkbenchArea[] = ['dev', 'design', 'memory', 'shell']
const ACTIVITY_PAGE = 40

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // 去掉 Electron IPC 包装，页面只展示主进程返回的真实原因。
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

function dateText(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function statusText(capability: AppCapability): string {
  return capability.status === 'ready' ? '可用' : '规划中'
}

export function MemoryPane({ onOpenSettings }: MemoryPaneProps): ReactElement {
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<MemoryTab>('rules')
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE)
  const [hindsight, setHindsight] = useState<HindsightOverview | null>(null)
  const [hindsightLoading, setHindsightLoading] = useState(true)
  const [hindsightError, setHindsightError] = useState<string | null>(null)
  const [hindsightQuery, setHindsightQuery] = useState('')
  const [hindsightResults, setHindsightResults] = useState<HindsightPageSummary[] | null>(null)
  const [hindsightSearching, setHindsightSearching] = useState(false)
  const [hindsightPage, setHindsightPage] = useState<HindsightPageContent | null>(null)
  const [hindsightPageLoading, setHindsightPageLoading] = useState(false)
  const hindsightReaderRef = useRef<HTMLElement>(null)

  const refreshHindsight = (force = false): void => {
    setHindsightLoading(true)
    setHindsightError(null)
    void window.personWorkbench.hindsight
      .overview(force)
      .then((next) => setHindsight(next))
      .catch((reason) => {
        setHindsightError(errorText(reason))
      })
      .finally(() => setHindsightLoading(false))
  }

  const refresh = (): void => {
    setLoading(true)
    void window.personWorkbench.memory
      .overview()
      .then((next) => {
        setOverview(next)
        setError(null)
      })
      .catch((reason) => {
        setError(errorText(reason))
      })
      .finally(() => setLoading(false))
    refreshHindsight(true)
  }

  useEffect(() => {
    let alive = true
    void window.personWorkbench.memory
      .overview()
      .then((next) => {
        if (!alive) return
        setOverview(next)
        setError(null)
      })
      .catch((reason) => {
        if (alive) setError(errorText(reason))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    const off = window.personWorkbench.memory.onChanged((next) => {
      if (!alive) return
      setOverview(next)
      setError(null)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.personWorkbench.hindsight
      .overview()
      .then((next) => {
        if (!alive) return
        setHindsight(next)
        setHindsightError(null)
      })
      .catch((reason) => {
        if (alive) setHindsightError(errorText(reason))
      })
      .finally(() => {
        if (alive) setHindsightLoading(false)
      })
    const off = window.personWorkbench.hindsight.onChanged((next) => {
      if (alive) setHindsight(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const runHindsightSearch = (): void => {
    const needle = hindsightQuery.trim()
    if (!needle) {
      setHindsightResults(null)
      return
    }
    setHindsightSearching(true)
    setHindsightError(null)
    void window.personWorkbench.hindsight
      .search(needle)
      .then((next) => setHindsightResults(next))
      .catch((reason) => {
        setHindsightError(errorText(reason))
      })
      .finally(() => setHindsightSearching(false))
  }

  const openHindsightPage = (id: string): void => {
    setHindsightPageLoading(true)
    setHindsightError(null)
    void window.personWorkbench.hindsight
      .readPage(id)
      .then((next) => setHindsightPage(next))
      .catch((reason) => {
        setHindsightError(errorText(reason))
      })
      .finally(() => setHindsightPageLoading(false))
  }

  useEffect(() => {
    if (!hindsightPage) return
    // 页面正文在列表下方，读完自动滚到可见位置，否则点击后看起来像没反应。
    hindsightReaderRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [hindsightPage])

  const needle = query.trim().toLowerCase()
  const rules = useMemo<MemoryRule[]>(() => {
    const source = overview?.longTerm.rules ?? []
    if (!needle) return source
    return source.filter(item => `${item.id} ${item.topic ?? ''} ${item.text}`.toLowerCase().includes(needle))
  }, [needle, overview])
  const progress = useMemo<MemoryProgress[]>(() => {
    const source = overview?.longTerm.progress ?? []
    if (!needle) return source
    return source.filter(item => `${item.id} ${item.text}`.toLowerCase().includes(needle))
  }, [needle, overview])

  const capabilities = overview?.capabilities ?? []
  const activity = overview?.activity ?? []
  const longTermCount = (overview?.longTerm.rules.length ?? 0) + (overview?.longTerm.progress.length ?? 0)
  const visibleActivity = activity.slice(0, activityLimit)
  const hindsightPages = hindsightResults ?? hindsight?.pages ?? []

  return (
    <section className="pane pane-memory">
      <header className="memory-head">
        <div>
          <h1 className="memory-title">记忆</h1>
          <div className="memory-stats">
            能力 {capabilities.length} · 活动 {activity.length} · 长期记忆 {longTermCount}
          </div>
        </div>
        <button type="button" className="memory-refresh" onClick={refresh} disabled={loading} title="重新读取本地记忆">
          {loading ? '读取中' : '刷新'}
        </button>
      </header>

      <div className="memory-body">
        {error ? (
          <div className="memory-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={refresh}>重试</button>
          </div>
        ) : null}

        <section className="memory-section">
          <div className="memory-section-head">
            <h2 className="memory-section-title">能力清单</h2>
            <span className="memory-count">{capabilities.length}</span>
          </div>
          <div className="capability-groups">
            {AREA_ORDER.map((area) => {
              const items = capabilities.filter(item => item.workbench === area)
              if (!items.length) return null
              return (
                <div className="capability-group" key={area}>
                  <div className="capability-group-title">
                    {area === 'shell' ? '应用' : workbenchLabel(area)}
                    <span>{items.length}</span>
                  </div>
                  <div className="capability-grid">
                    {items.map(item => (
                      <article className="capability-card" key={item.id}>
                        <div className="capability-top">
                          <span className="capability-name">{item.title}</span>
                          <span className={`memory-badge ${item.status === 'ready' ? 'is-ready' : 'is-planned'}`}>
                            {statusText(item)}
                          </span>
                        </div>
                        <div className="capability-detail">{item.detail}</div>
                        <div className="capability-id">{item.id}</div>
                      </article>
                    ))}
                  </div>
                </div>
              )
            })}
            {!capabilities.length && !loading ? <div className="memory-empty">暂无能力记录</div> : null}
          </div>
        </section>

        <section className="memory-section">
          <div className="memory-section-head">
            <h2 className="memory-section-title">Hindsight</h2>
            <span className={`memory-source ${hindsight?.status === 'ready' ? '' : 'is-off'}`}>
              {hindsightLoading
                ? '读取中'
                : hindsightStatusLabel(hindsight?.status ?? 'unconfigured')}
              {hindsight?.status === 'ready' ? ` · ${hindsight.pages.length}` : ''}
            </span>
          </div>
          <div className="memory-controls hindsight-controls">
            <input
              className="memory-search"
              value={hindsightQuery}
              onChange={(event) => {
                const value = event.target.value
                setHindsightQuery(value)
                if (!value.trim()) setHindsightResults(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') runHindsightSearch()
              }}
              placeholder="搜索 Hindsight 页面"
              aria-label="搜索 Hindsight 页面"
            />
            <button
              type="button"
              className="memory-action"
              onClick={runHindsightSearch}
              disabled={hindsightSearching}
            >
              {hindsightSearching ? '搜索中' : '搜索'}
            </button>
            {onOpenSettings ? (
              <button type="button" className="memory-action" onClick={onOpenSettings}>
                设置
              </button>
            ) : null}
          </div>

          {hindsightError ? (
            <div className="long-term-note is-error" role="alert">{hindsightError}</div>
          ) : null}
          {!hindsightError && hindsight && hindsight.status !== 'ready' && !hindsightLoading ? (
            <div className="long-term-note">
              {hindsight.error ?? 'Hindsight 尚未配置'}
            </div>
          ) : null}

          {hindsight?.status === 'ready' ? (
            <div className="hindsight-pages">
              {hindsightPages.map(item => (
                <button
                  type="button"
                  className="hindsight-page"
                  key={item.id}
                  onClick={() => openHindsightPage(item.id)}
                >
                  <span className="hindsight-page-name">{item.name}</span>
                  {item.folder || item.description ? (
                    <span className="hindsight-page-meta">
                      {[item.folder, item.description].filter(Boolean).join(' · ')}
                    </span>
                  ) : null}
                </button>
              ))}
              {!hindsightPages.length && !hindsightLoading ? (
                <div className="memory-empty">
                  {hindsightResults ? '没有匹配的页面' : 'Hindsight 里还没有页面'}
                </div>
              ) : null}
            </div>
          ) : null}

          {hindsightPageLoading ? <div className="long-term-note">读取页面中…</div> : null}
          {hindsightPage ? (
            <article className="hindsight-reader" ref={hindsightReaderRef}>
              <div className="hindsight-reader-head">
                <strong>{hindsightPage.name}</strong>
                <button
                  type="button"
                  className="memory-action"
                  onClick={() => setHindsightPage(null)}
                >
                  关闭
                </button>
              </div>
              <pre className="hindsight-body">{hindsightPage.body || '（页面没有正文）'}</pre>
            </article>
          ) : null}
        </section>

        <section className="memory-section">
          <div className="memory-section-head">
            <h2 className="memory-section-title">最近活动</h2>
            <span className="memory-count">{activity.length}</span>
          </div>
          <div className="activity-list">
            {visibleActivity.map(item => (
              <div className="activity-row" key={item.id}>
                <time className="activity-time" dateTime={item.at}>{dateText(item.at)}</time>
                <span className={`activity-area area-${item.workbenchId}`}>
                  {item.workbenchId === 'shell' ? '应用' : workbenchLabel(item.workbenchId)}
                </span>
                <div className="activity-main">
                  <div className="activity-title">{item.title}</div>
                  {item.detail ? <div className="activity-detail">{item.detail}</div> : null}
                </div>
              </div>
            ))}
            {!visibleActivity.length && !loading ? <div className="memory-empty">暂无活动</div> : null}
            {activity.length > activityLimit ? (
              <button
                type="button"
                className="memory-more"
                onClick={() => setActivityLimit(value => value + ACTIVITY_PAGE)}
              >
                显示更多
              </button>
            ) : null}
          </div>
        </section>

        <section className="memory-section">
          <div className="memory-section-head">
            <h2 className="memory-section-title">长期记忆</h2>
            <span className={`memory-source ${overview?.longTerm.available ? '' : 'is-off'}`}>
              {overview?.longTerm.available ? `${overview.longTerm.source} · ${dateText(overview.longTerm.updatedAt)}` : '未连接'}
            </span>
          </div>
          <div className="memory-controls">
            <div className="memory-tabs" role="tablist" aria-label="长期记忆分类">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'rules'}
                className={tab === 'rules' ? 'is-active' : ''}
                onClick={() => setTab('rules')}
              >
                规则 {overview?.longTerm.rules.length ?? 0}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'progress'}
                className={tab === 'progress' ? 'is-active' : ''}
                onClick={() => setTab('progress')}
              >
                进度 {overview?.longTerm.progress.length ?? 0}
              </button>
            </div>
            <input
              className="memory-search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="搜索记忆"
              aria-label="搜索长期记忆"
            />
          </div>

          {tab === 'rules' ? (
            <div className="long-term-list">
              {rules.map(item => (
                <article className="long-term-row" key={item.id}>
                  <div className="long-term-head">
                    <span className="long-term-id">{item.id}</span>
                    {item.topic ? <span className="long-term-topic">{item.topic}</span> : null}
                    <time className="long-term-time" dateTime={item.updatedAt ?? undefined}>
                      {dateText(item.updatedAt ?? item.createdAt)}
                    </time>
                  </div>
                  <div className="long-term-text">{item.text}</div>
                </article>
              ))}
              {!rules.length && !loading ? <div className="memory-empty">没有匹配的规则</div> : null}
            </div>
          ) : (
            <div className="long-term-list">
              {progress.map(item => (
                <article className="long-term-row" key={item.id}>
                  <div className="long-term-head">
                    <span className="long-term-id">{item.id}</span>
                    <time className="long-term-time" dateTime={item.at || undefined}>{dateText(item.at)}</time>
                  </div>
                  <div className="long-term-text">{item.text}</div>
                </article>
              ))}
              {!progress.length && !loading ? <div className="memory-empty">没有匹配的进度</div> : null}
            </div>
          )}

          {!overview?.longTerm.available && !loading ? (
            <div className="long-term-note">
              {overview?.longTerm.error ?? 'memory-keeper 记忆文件不可用'}
            </div>
          ) : null}
        </section>
      </div>
    </section>
  )
}