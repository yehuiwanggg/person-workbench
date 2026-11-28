import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import {
  workbenchLabel,
  type AppCapability,
  type MemoryOverview,
  type ProjectMemoryItem,
  type ProjectMemoryKind,
  type WorkbenchArea,
} from '../../shared/workbench'

type MemoryTab = 'all' | ProjectMemoryKind

interface MemoryPaneProps {
  projectRoot: string | null
}

const AREA_ORDER: WorkbenchArea[] = ['dev', 'design', 'memory', 'shell']
const ACTIVITY_PAGE = 40
const KIND_ORDER: ProjectMemoryKind[] = ['rule', 'decision', 'progress', 'note']
const KIND_LABEL: Record<ProjectMemoryKind, string> = {
  rule: '规则',
  decision: '决策',
  progress: '进度',
  note: '笔记',
}
const TAB_ORDER: MemoryTab[] = ['all', 'rule', 'decision', 'progress', 'note']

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

function sameProject(left: string | null | undefined, right: string | null | undefined): boolean {
  return (left ?? '').toLowerCase() === (right ?? '').toLowerCase()
}

function projectLabel(root: string | null): string {
  if (!root) return '未打开项目'
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

export function MemoryPane({ projectRoot }: MemoryPaneProps): ReactElement {
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<MemoryTab>('all')
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE)
  const [newKind, setNewKind] = useState<ProjectMemoryKind>('note')
  const [newTopic, setNewTopic] = useState('')
  const [newText, setNewText] = useState('')
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editKind, setEditKind] = useState<ProjectMemoryKind>('note')
  const [editTopic, setEditTopic] = useState('')
  const [editText, setEditText] = useState('')
  const [saving, setSaving] = useState(false)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback((): void => {
    setLoading(true)
    void window.personWorkbench.memory
      .overview(projectRoot)
      .then((next) => {
        setOverview(next)
        setError(null)
      })
      .catch((reason) => {
        setError(errorText(reason))
      })
      .finally(() => setLoading(false))
  }, [projectRoot])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setEditingId(null)
    setMutationError(null)
    setNotice(null)
    setTab('all')
    setQuery('')
    void window.personWorkbench.memory
      .overview(projectRoot)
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
      // record 广播时不带项目上下文，不能让它把当前项目的列表清空。
      if (!alive || !sameProject(next.project.root, projectRoot)) return
      setOverview(next)
      setError(null)
    })
    return () => {
      alive = false
      off()
    }
  }, [projectRoot])

  const showMutation = (reason: unknown): void => {
    setMutationError(errorText(reason))
    setNotice(null)
  }

  const applyOverview = (next: MemoryOverview, message: string): void => {
    setOverview(next)
    setMutationError(null)
    setNotice(message)
  }

  const addItem = (): void => {
    if (!projectRoot || adding || !newText.trim()) return
    setAdding(true)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .addProjectItem({
        root: projectRoot,
        kind: newKind,
        text: newText,
        topic: newTopic.trim() || null,
      })
      .then((next) => {
        applyOverview(next, '已添加')
        setNewText('')
        setNewTopic('')
      })
      .catch(showMutation)
      .finally(() => setAdding(false))
  }

  const beginEdit = (item: ProjectMemoryItem): void => {
    setEditingId(item.id)
    setEditKind(item.kind)
    setEditTopic(item.topic ?? '')
    setEditText(item.text)
    setMutationError(null)
    setNotice(null)
  }

  const cancelEdit = (): void => {
    setEditingId(null)
    setEditText('')
    setEditTopic('')
    setMutationError(null)
  }

  const saveEdit = (): void => {
    if (!projectRoot || !editingId || saving || !editText.trim()) return
    setSaving(true)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .updateProjectItem({
        root: projectRoot,
        id: editingId,
        kind: editKind,
        text: editText,
        topic: editTopic.trim() || null,
      })
      .then((next) => {
        applyOverview(next, '已保存')
        setEditingId(null)
      })
      .catch(showMutation)
      .finally(() => setSaving(false))
  }

  const removeItem = (item: ProjectMemoryItem): void => {
    if (!projectRoot || saving) return
    if (!window.confirm('删除这条记忆？')) return
    setSaving(true)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .deleteProjectItem(projectRoot, item.id)
      .then((next) => {
        applyOverview(next, '已删除')
        if (editingId === item.id) setEditingId(null)
      })
      .catch(showMutation)
      .finally(() => setSaving(false))
  }

  const needle = query.trim().toLowerCase()
  const project = overview?.project
  const items = project?.items ?? []
  const filteredItems = useMemo<ProjectMemoryItem[]>(() => {
    const source = items.filter(item => tab === 'all' || item.kind === tab)
    if (!needle) return source
    return source.filter(item => {
      const haystack = `${item.text} ${item.topic ?? ''} ${KIND_LABEL[item.kind]}`.toLowerCase()
      return haystack.includes(needle)
    })
  }, [items, needle, tab])

  const capabilities = overview?.capabilities ?? []
  const activity = overview?.activity ?? []
  const visibleActivity = activity.slice(0, activityLimit)

  return (
    <section className="pane pane-memory">
      <header className="memory-head">
        <div>
          <h1 className="memory-title">记忆</h1>
          <div className="memory-stats">
            能力 {capabilities.length} · 活动 {activity.length} · 项目记忆 {items.length}
          </div>
        </div>
        <button type="button" className="memory-refresh" onClick={load} disabled={loading} title="重新读取项目记忆">
          {loading ? '读取中' : '刷新'}
        </button>
      </header>

      <div className="memory-body">
        {error ? (
          <div className="memory-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={load}>重试</button>
          </div>
        ) : null}

        <section className="memory-section">
          <div className="memory-section-head">
            <h2 className="memory-section-title">项目记忆</h2>
            <span
              className={`memory-source ${project?.available ? '' : 'is-off'}`}
              title={projectRoot ?? undefined}
            >
              {projectRoot ? `${projectLabel(projectRoot)}${project?.available ? '' : ' · 不可用'}` : '未打开项目'}
            </span>
          </div>

          {!projectRoot ? (
            <div className="memory-empty">打开开发工作台的项目后，记忆会按项目保存</div>
          ) : (
            <>
              <div className="project-memory-form">
                <div className="project-memory-form-row">
                  <select
                    className="project-memory-select"
                    value={newKind}
                    onChange={event => setNewKind(event.target.value as ProjectMemoryKind)}
                    aria-label="记忆类型"
                  >
                    {KIND_ORDER.map(kind => (
                      <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>
                    ))}
                  </select>
                  <input
                    className="project-memory-topic"
                    value={newTopic}
                    onChange={event => setNewTopic(event.target.value)}
                    maxLength={40}
                    placeholder="主题（可选）"
                    aria-label="记忆主题"
                  />
                </div>
                <textarea
                  className="project-memory-input"
                  value={newText}
                  onChange={event => setNewText(event.target.value)}
                  maxLength={8000}
                  rows={3}
                  placeholder="记录规则、决策、进度或笔记"
                  aria-label="记忆内容"
                />
                <div className="project-memory-actions">
                  <button
                    type="button"
                    className="memory-action is-primary"
                    onClick={addItem}
                    disabled={adding || !newText.trim()}
                  >
                    {adding ? '添加中…' : '添加'}
                  </button>
                  {notice ? <span className="memory-notice" role="status">{notice}</span> : null}
                  {mutationError ? <span className="memory-notice is-error" role="alert">{mutationError}</span> : null}
                </div>
              </div>

              <div className="memory-controls project-memory-controls">
                <div className="memory-tabs" role="tablist" aria-label="项目记忆分类">
                  {TAB_ORDER.map(kind => (
                    <button
                      key={kind}
                      type="button"
                      role="tab"
                      aria-selected={tab === kind}
                      className={tab === kind ? 'is-active' : ''}
                      onClick={() => setTab(kind)}
                    >
                      {kind === 'all' ? '全部' : KIND_LABEL[kind]}
                      {' '}
                      {kind === 'all' ? items.length : items.filter(item => item.kind === kind).length}
                    </button>
                  ))}
                </div>
                <input
                  className="memory-search"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="搜索记忆"
                  aria-label="搜索项目记忆"
                />
              </div>

              {project?.error ? <div className="long-term-note is-error" role="alert">{project.error}</div> : null}
              <div className="project-memory-list">
                {filteredItems.map(item => (
                  <article className={`project-memory-row kind-${item.kind}`} key={item.id}>
                    <div className="project-memory-head">
                      <span className={`project-memory-kind kind-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
                      {item.topic ? <span className="project-memory-topic-label">{item.topic}</span> : null}
                      <time className="project-memory-time" dateTime={item.updatedAt}>
                        {dateText(item.updatedAt || item.createdAt)}
                      </time>
                      {editingId !== item.id ? (
                        <div className="project-memory-row-actions">
                          <button type="button" className="memory-action" onClick={() => beginEdit(item)}>编辑</button>
                          <button
                            type="button"
                            className="memory-action is-danger"
                            onClick={() => removeItem(item)}
                            disabled={saving}
                          >
                            删除
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {editingId === item.id ? (
                      <div className="project-memory-edit">
                        <div className="project-memory-form-row">
                          <select
                            className="project-memory-select"
                            value={editKind}
                            onChange={event => setEditKind(event.target.value as ProjectMemoryKind)}
                            aria-label="记忆类型"
                          >
                            {KIND_ORDER.map(kind => (
                              <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>
                            ))}
                          </select>
                          <input
                            className="project-memory-topic"
                            value={editTopic}
                            onChange={event => setEditTopic(event.target.value)}
                            maxLength={40}
                            placeholder="主题（可选）"
                            aria-label="记忆主题"
                          />
                        </div>
                        <textarea
                          className="project-memory-input"
                          value={editText}
                          onChange={event => setEditText(event.target.value)}
                          maxLength={8000}
                          rows={4}
                          aria-label="记忆内容"
                        />
                        <div className="project-memory-actions">
                          <button
                            type="button"
                            className="memory-action is-primary"
                            onClick={saveEdit}
                            disabled={saving || !editText.trim()}
                          >
                            {saving ? '保存中…' : '保存'}
                          </button>
                          <button type="button" className="memory-action" onClick={cancelEdit} disabled={saving}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="project-memory-text">{item.text}</div>
                    )}
                  </article>
                ))}
                {!filteredItems.length && !loading ? (
                  <div className="memory-empty">
                    {items.length ? '没有匹配的记忆' : '还没有项目记忆'}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </section>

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
      </div>
    </section>
  )
}