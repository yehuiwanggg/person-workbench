import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MemoryOverview, ProjectMemory } from '../../../../shared/workbench'
import { MemoryEntry } from './MemoryEntry'
import { MemoryGraphView } from './MemoryGraphView'
import { MemoryManagement } from './MemoryManagement'
import { MemoryActions, useMemoryActions } from './useMemoryActions'
import {
  errorText, itemSearchText, KIND_LABEL, projectLabel, readMemoryView, sameProject,
  TAB_ORDER, writeMemoryView, type MemoryTab, type MemoryView,
} from './memory-view'

export interface MemoryProjectOption {
  root: string
  name: string
  workbench: string
}

export interface MemorySourceOption {
  sessionId: string
  label: string
  root: string | null
  workbench: string
}

interface MemoryPaneProps {
  projectRoot: string | null
  projects: MemoryProjectOption[]
  sources: MemorySourceOption[]
  defaultSourceSessionId: string | null
}

function activeCount(data?: ProjectMemory) {
  return data?.items.filter(item => item.status === 'active').length ?? 0
}

export function MemoryPane({ projectRoot, projects, sources, defaultSourceSessionId }: MemoryPaneProps) {
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [selectedRoot, setSelectedRoot] = useState<string | null>(projectRoot)
  const [sourceId, setSourceId] = useState<string | null>(defaultSourceSessionId)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const epoch = useRef(0)
  const activeRoot = useRef(selectedRoot)
  activeRoot.current = selectedRoot
  const lastDefaultSource = useRef(defaultSourceSessionId)

  useEffect(() => {
    setSelectedRoot(projectRoot)
  }, [projectRoot])

  useEffect(() => {
    if (lastDefaultSource.current === defaultSourceSessionId) return
    lastDefaultSource.current = defaultSourceSessionId
    if (defaultSourceSessionId && sources.some(item => item.sessionId === defaultSourceSessionId)) {
      setSourceId(defaultSourceSessionId)
    }
  }, [defaultSourceSessionId, sources])

  useEffect(() => {
    if (sourceId && sources.some(item => item.sessionId === sourceId)) return
    const fallback = defaultSourceSessionId && sources.some(item => item.sessionId === defaultSourceSessionId)
      ? defaultSourceSessionId
      : sources[0]?.sessionId ?? null
    if (fallback !== sourceId) setSourceId(fallback)
  }, [sources, sourceId, defaultSourceSessionId])

  const apply = useCallback((next: MemoryOverview) => {
    // 活动广播可能不带项目。保留本项目数据，也不能用迟到的异步响应覆盖别的项目。
    if (!sameProject(selectedRoot, activeRoot.current)) return
    setOverview(previous => {
      if (previous && previous.generatedAt > next.generatedAt) return previous
      if (sameProject(next.project.root, selectedRoot)) return next
      if (!previous || !sameProject(previous.project.root, selectedRoot)) return previous
      return { ...next, project: previous.project }
    })
  }, [selectedRoot])

  const load = useCallback(async () => {
    const request = ++epoch.current
    setLoading(true)
    setError('')
    try {
      const next = await window.personWorkbench.memory.overview(selectedRoot)
      if (request === epoch.current) apply(next)
    } catch (reason) {
      if (request === epoch.current) setError(errorText(reason))
    } finally {
      if (request === epoch.current) setLoading(false)
    }
  }, [apply, selectedRoot])

  useEffect(() => {
    if (!selectedRoot) setScope('global')
    setOverview(null)
    void load()
    const off = window.personWorkbench.memory.onChanged(apply)
    return off
  }, [selectedRoot, load, apply])

  const current = overview && sameProject(overview.project.root, selectedRoot) ? overview : null
  const data = current?.[scope]
  const failure = error || data?.error
  const selectedProject = projects.find(item => sameProject(item.root, selectedRoot))
  return (
    <section className="pane pane-memory">
      <header className="memory-head">
        <h1 className="memory-title">记忆</h1>
        <div className="memory-scope-switch" role="group" aria-label="记忆范围">
          {(['global', 'project'] as const).map(value => (
            <button key={value} type="button" aria-pressed={scope === value}
              className={scope === value ? 'is-active' : ''} onClick={() => setScope(value)}
              disabled={value === 'project' && !selectedRoot && !projects.length}
              title={value === 'global' ? '所有项目共享' : selectedRoot ?? '选择一个项目查看项目记忆'}>
              {value === 'global' ? '全局记忆' : '项目记忆'} {activeCount(current?.[value])}
            </button>
          ))}
        </div>
        {scope === 'project' && projects.length > 0 ? (
          <select
            className="memory-project-select"
            value={selectedRoot ?? ''}
            onChange={event => setSelectedRoot(event.target.value || null)}
            aria-label="查看哪个项目的记忆"
            title="记忆归属由来源会话和模型判断，这里只决定查看哪个项目的记忆"
          >
            {projects.map(item => (
              <option key={`${item.workbench}:${item.root}`} value={item.root}>
                {item.workbench === 'design' ? '设计' : item.workbench === 'video' ? '视频' : '开发'} · {item.name}
              </option>
            ))}
          </select>
        ) : null}
        {scope === 'project' && <span className="memory-source" title={selectedRoot ?? ''}>{selectedProject?.name ?? projectLabel(selectedRoot)}</span>}
        <button type="button" className="memory-refresh" onClick={() => void load()} disabled={loading} title="重新读取记忆">
          {loading ? '读取中' : '刷新'}
        </button>
      </header>
      {failure && <div className="memory-error" role="alert">
        <span>{failure}</span><button type="button" onClick={() => void load()}>重试</button>
      </div>}
      {current && data?.available && <MemoryBrowser key={data.root ?? '__global__'} data={data}
        overview={current} sessionId={sourceId} sources={sources}
        onSourceChange={(nextId) => {
          setSourceId(nextId)
          const nextSource = sources.find(item => item.sessionId === nextId)
          // 项目记忆提炼要求来源会话属于当前项目，切换来源时同步查看范围，避免串项目。
          if (scope === 'project' && nextSource?.root) setSelectedRoot(nextSource.root)
        }}
        apply={apply} />}
    </section>
  )
}

interface BrowserProps {
  data: ProjectMemory
  overview: MemoryOverview
  sessionId: string | null
  sources: MemorySourceOption[]
  onSourceChange: (sessionId: string | null) => void
  apply: (next: MemoryOverview) => void
}

function MemoryBrowser({ data, overview, sessionId, sources, onSourceChange, apply }: BrowserProps) {
  const actions = useMemoryActions(data, apply)
  const { root, api, setError, notice, setNotice, error, undo, restore, busy, setLastArchive } = actions
  const scope = root ?? '__global__'
  const [view, setView] = useState<MemoryView>(() => readMemoryView(scope))
  const [tab, setTab] = useState<MemoryTab>('all')
  const [archive, setArchive] = useState(false)
  const [history, setHistory] = useState(false)
  const [more, setMore] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [semantic, setSemantic] = useState<Set<string> | null>(null)
  const request = useRef(0)
  const moreButton = useRef<HTMLButtonElement>(null)
  const needle = query.trim().toLowerCase()
  const archivedCount = data.items.filter(item => item.status === 'archived').length
  const items = useMemo(() => data.items.filter(item => archive ? item.status === 'archived'
    : item.status === 'active' || (history && (item.status === 'expired' || item.status === 'superseded'))),
  [data.items, archive, history])
  const matches = useMemo(() => semantic ?? (needle
    ? new Set(items.filter(item => itemSearchText(item).includes(needle)).map(item => item.id))
    : null), [items, needle, semantic])
  const visible = items.filter(item => (tab === 'all' || item.kind === tab) && (!matches || matches.has(item.id)))

  function changeView(next: MemoryView) {
    setView(next)
    writeMemoryView(scope, next)
  }

  function resetSearch(text = '') {
    request.current++
    setSearching(false)
    setSemantic(null)
    setQuery(text)
  }

  async function search() {
    if (!needle || searching || archive) return
    const seq = ++request.current
    setSearching(true)
    setError('')
    try {
      const found = await (root ? api.searchProject(root, query.trim()) : api.searchGlobal(query.trim()))
      if (request.current === seq) setSemantic(new Set(found.map(item => item.id)))
    } catch (reason) {
      if (request.current === seq) setError(errorText(reason))
    } finally {
      if (request.current === seq) setSearching(false)
    }
  }

  return (
    <MemoryActions.Provider value={actions}>
      <div className="memory-body" onKeyDown={event => {
        if (event.key === 'Escape' && more && !event.defaultPrevented) {
          setMore(false)
          moreButton.current?.focus()
        }
      }}>
        <div className="memory-controls project-memory-controls">
          <div className="memory-search-row">
            <input type="search" className="memory-search" value={query} onChange={event => resetSearch(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') void search()
                if (event.key === 'Escape' && query) { event.stopPropagation(); resetSearch() }
              }} aria-label="搜索记忆" placeholder={archive ? '搜索已归档记忆' : '搜索记忆'} />
            {!archive && <button type="button" className="memory-search-submit" onClick={() => void search()}
              disabled={!needle || searching} title={needle ? '按意思搜索有效记忆' : '先输入搜索词'}>
              {searching ? '检索中' : '语义搜索'}
            </button>}
          </div>
          <div className="memory-view-switch" role="group" aria-label="记忆显示方式">
            {(['list', 'graph'] as const).map(value => (
              <button key={value} type="button" className={view === value ? 'is-active' : ''}
                aria-pressed={view === value} onClick={() => changeView(value)}>{value === 'list' ? '列表' : '星图'}</button>
            ))}
          </div>
          <button type="button" className="memory-action" aria-pressed={archive}
            onClick={() => { setArchive(!archive); setTab('all'); resetSearch() }}>
            {archive ? '返回记忆' : `已归档 ${archivedCount}`}
          </button>
          <button type="button" ref={moreButton} className="memory-action" aria-expanded={more}
            onClick={() => setMore(!more)}>{more ? '收起' : '更多'}{data.candidates.length ? ` · 待确认 ${data.candidates.length}` : ''}</button>
        </div>
        <div hidden={!more}>
          <MemoryManagement
            sessionId={sessionId}
            sources={sources}
            onSourceChange={onSourceChange}
            overview={overview}
          />
        </div>
        <div className="memory-controls project-memory-controls">
          <div className="memory-tabs" role="group" aria-label="记忆分类">
            {TAB_ORDER.map(kind => (
              <button key={kind} type="button" aria-pressed={tab === kind} className={tab === kind ? 'is-active' : ''}
                onClick={() => setTab(kind)}>
                {kind === 'all' ? '全部' : KIND_LABEL[kind]} {kind === 'all' ? items.length : items.filter(item => item.kind === kind).length}
              </button>
            ))}
          </div>
          {!archive && <label className="memory-graph-check" title="包含已过期和被替代的记忆">
            <input type="checkbox" checked={history} onChange={event => setHistory(event.target.checked)} />历史
          </label>}
        </div>
        {semantic && <div className="memory-semantic-note">语义结果 {visible.length} 条
          <button type="button" onClick={() => resetSearch()}>清除</button>
        </div>}
        {view === 'graph' && (items.length || (!archive && data.candidates.length)) ? (
          <MemoryGraphView tab={tab} archive={archive} history={history} matches={matches} query={semantic ? '' : needle}
            onUnavailable={() => { changeView('list'); setNotice('当前环境不支持 3D，已切回列表') }} />
        ) : <div className="project-memory-list">
          {visible.map(entry => <MemoryEntry key={entry.id} entry={entry} />)}
          {!visible.length && <div className="memory-empty">
            {items.length ? '没有匹配的记忆' : archive ? '暂无归档记忆' : root ? '还没有项目记忆' : '还没有全局记忆'}
          </div>}
        </div>}
      </div>
      {(error || notice || undo) && <div className="memory-feedback" aria-live="polite">
        {undo && <><span>已评 1 星，已归档</span>
          <button type="button" disabled={busy.has(undo.id)} onClick={() => void restore(undo.id, undo.rating)}>撤销</button>
          <button type="button" aria-label="关闭归档提示" onClick={() => setLastArchive(null)}>×</button></>}
        {notice && <span>{notice}</span>}
        {error && <><span role="alert">{error}</span><button type="button" onClick={() => setError('')}>关闭</button></>}
      </div>}
    </MemoryActions.Provider>
  )
}
