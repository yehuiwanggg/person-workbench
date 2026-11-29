import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import {
  workbenchLabel,
  type AppCapability,
  type MemoryOverview,
  type ProjectMemoryCandidate,
  type ProjectMemoryEvidence,
  type ProjectMemoryItem,
  type ProjectMemoryKind,
  type ProjectMemoryProvenance,
  type ProjectMemoryStatus,
  type WorkbenchArea,
} from '../../shared/workbench'

type MemoryTab = 'all' | ProjectMemoryKind

interface MemoryPaneProps {
  projectRoot: string | null
  sessionId: string | null
}

const AREA_ORDER: WorkbenchArea[] = ['dev', 'design', 'memory', 'shell']
const ACTIVITY_PAGE = 40
const KIND_ORDER: ProjectMemoryKind[] = ['rule', 'decision', 'gotcha', 'progress', 'note']
const KIND_LABEL: Record<ProjectMemoryKind, string> = {
  rule: '规则',
  decision: '决策',
  gotcha: '坑',
  progress: '进度',
  note: '笔记',
}
const TAB_ORDER: MemoryTab[] = ['all', 'rule', 'decision', 'gotcha', 'progress', 'note']
const PROVENANCE_LABEL: Record<ProjectMemoryProvenance, string> = {
  explicit: '用户明确',
  observed: '会话观察',
  inferred: '模型推断',
  legacy: '旧版迁移',
}
const STATUS_LABEL: Record<ProjectMemoryStatus, string> = {
  active: '有效',
  superseded: '已替代',
  expired: '已过期',
  deleted: '已删除',
}

function evidenceLabel(evidence: ProjectMemoryEvidence): string {
  if (evidence.type === 'file') {
    return `文件 ${evidence.path ?? ''}${evidence.line ? `:${evidence.line}` : ''}`.trim()
  }
  if (evidence.type === 'commit') return `提交 ${evidence.commit ?? ''}`.trim()
  if (evidence.type === 'test') return `测试 ${evidence.command ?? ''}`.trim()
  if (evidence.type === 'session') return '会话原话'
  return '手动记录'
}

function evidenceBody(evidence: ProjectMemoryEvidence): string {
  return evidence.quote ?? evidence.excerpt ?? evidence.path ?? evidence.command ?? evidence.commit ?? ''
}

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

function EvidenceList({ evidence }: { evidence: ProjectMemoryEvidence[] }): ReactElement | null {
  if (!evidence.length) return null
  return (
    <div className="project-memory-evidence">
      {evidence.map((entry, index) => (
        <div className="project-memory-evidence-row" key={`${entry.type}-${index}`} title={evidenceBody(entry)}>
          <span className="project-memory-evidence-type">{evidenceLabel(entry)}</span>
          <span className="project-memory-evidence-body">{evidenceBody(entry)}</span>
        </div>
      ))}
    </div>
  )
}

export function MemoryPane({ projectRoot, sessionId }: MemoryPaneProps): ReactElement {
  const [overview, setOverview] = useState<MemoryOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [semanticIds, setSemanticIds] = useState<string[] | null>(null)
  const [semanticFor, setSemanticFor] = useState('')
  const [searching, setSearching] = useState(false)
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
  const [extracting, setExtracting] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false)
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null)
  const [candidateKind, setCandidateKind] = useState<ProjectMemoryKind>('note')
  const [candidateTopic, setCandidateTopic] = useState('')
  const [candidateText, setCandidateText] = useState('')
  const [candidateSaving, setCandidateSaving] = useState(false)
  const [candidateBusyId, setCandidateBusyId] = useState<string | null>(null)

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
    setExtracting(false)
    setCandidateBusyId(null)
    setEditingCandidateId(null)
    setCandidateSaving(false)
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

  const toggleAutoExtract = (enabled: boolean): void => {
    if (!projectRoot || autoSaving) return
    setAutoSaving(true)
    setMutationError(null)
    void window.personWorkbench.memory
      .setAutoExtract(projectRoot, enabled)
      .then((next) => applyOverview(next, enabled ? '已开启自动提炼' : '已关闭自动提炼'))
      .catch(showMutation)
      .finally(() => setAutoSaving(false))
  }

  const toggleAutoWrite = (enabled: boolean): void => {
    if (!projectRoot || autoSaving) return
    setAutoSaving(true)
    setMutationError(null)
    void window.personWorkbench.memory
      .setAutoWrite(projectRoot, enabled)
      .then((next) => applyOverview(next, enabled ? '已开启自动写入' : '已关闭自动写入'))
      .catch(showMutation)
      .finally(() => setAutoSaving(false))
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

  const extractItems = (): void => {
    if (!projectRoot || extracting) return
    if (!sessionId) {
      setMutationError('先在开发工作台打开一个会话，再提炼记忆')
      setNotice(null)
      return
    }
    const before = project?.candidates.length ?? 0
    setExtracting(true)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .extractProjectItems(projectRoot, sessionId)
      .then((next) => {
        const added = next.project.candidates.length - before
        applyOverview(next, added > 0 ? `已生成 ${added} 条候选` : '没有新的候选记忆')
      })
      .catch(showMutation)
      .finally(() => setExtracting(false))
  }

  const acceptCandidate = (candidate: ProjectMemoryCandidate): void => {
    if (!projectRoot || candidateBusyId) return
    const conflicts = candidate.topic
      ? (overview?.project.items ?? []).filter(item =>
        item.status === 'active'
        && item.topic
        && item.topic.toLowerCase() === candidate.topic!.toLowerCase(),
      )
      : []
    if (conflicts.length) {
      const old = conflicts.map(item => item.text).join('；')
      if (!window.confirm(`主题「${candidate.topic}」已有记忆：${old}\n\n用这条替代旧条目？`)) return
    }
    setCandidateBusyId(candidate.id)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .acceptProjectCandidate(projectRoot, candidate.id, { supersede: conflicts.length > 0 })
      .then(next => applyOverview(next, conflicts.length ? '已替代旧记忆' : '已加入项目记忆'))
      .catch(showMutation)
      .finally(() => setCandidateBusyId(null))
  }

  const dismissCandidate = (candidate: ProjectMemoryCandidate): void => {
    if (!projectRoot || candidateBusyId) return
    setCandidateBusyId(candidate.id)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .dismissProjectCandidate(projectRoot, candidate.id)
      .then(next => applyOverview(next, '已忽略候选'))
      .catch(showMutation)
      .finally(() => setCandidateBusyId(null))
  }

  const beginCandidateEdit = (candidate: ProjectMemoryCandidate): void => {
    setEditingCandidateId(candidate.id)
    setCandidateKind(candidate.kind)
    setCandidateTopic(candidate.topic ?? '')
    setCandidateText(candidate.text)
    setMutationError(null)
    setNotice(null)
  }

  const cancelCandidateEdit = (): void => {
    setEditingCandidateId(null)
    setCandidateKind('note')
    setCandidateTopic('')
    setCandidateText('')
    setMutationError(null)
  }

  const saveCandidateEdit = (): void => {
    if (!projectRoot || !editingCandidateId || candidateSaving || !candidateText.trim()) return
    setCandidateSaving(true)
    setMutationError(null)
    setNotice(null)
    void window.personWorkbench.memory
      .updateProjectCandidate({
        root: projectRoot,
        id: editingCandidateId,
        kind: candidateKind,
        text: candidateText,
        topic: candidateTopic.trim() || null,
      })
      .then((next) => {
        applyOverview(next, '候选已修改')
        setEditingCandidateId(null)
      })
      .catch(showMutation)
      .finally(() => setCandidateSaving(false))
  }

  const needle = query.trim().toLowerCase()
  const project = overview?.project
  const items = (project?.items ?? []).filter(item => item.status !== 'deleted')
  const candidates = project?.candidates ?? []
  const runSemanticSearch = useCallback((): void => {
    const text = query.trim()
    if (!projectRoot || !text) return
    setSearching(true)
    setMutationError(null)
    void window.personWorkbench.memory
      .searchProject(projectRoot, text)
      .then((found) => {
        setSemanticIds(found.map(item => item.id))
        setSemanticFor(text)
      })
      .catch((reason) => {
        setSemanticIds(null)
        setSemanticFor('')
        setMutationError(errorText(reason))
      })
      .finally(() => setSearching(false))
  }, [projectRoot, query])
  const filteredItems = useMemo<ProjectMemoryItem[]>(() => {
    const source = items.filter(item => tab === 'all' || item.kind === tab)
    const useSemantic = semanticIds !== null && semanticFor === query.trim()
    if (useSemantic) {
      const ids = new Set(semanticIds)
      return source.filter(item => ids.has(item.id))
    }
    if (!needle) return source
    return source.filter(item => {
      const evidence = item.evidence
        .map(entry => `${evidenceLabel(entry)} ${evidenceBody(entry)}`)
        .join(' ')
      const haystack = `${item.text} ${item.topic ?? ''} ${KIND_LABEL[item.kind]} ${PROVENANCE_LABEL[item.provenance]} ${evidence}`.toLowerCase()
      return haystack.includes(needle)
    })
  }, [items, needle, tab, semanticFor, semanticIds, query])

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
            {candidates.length ? ` · 待确认 ${candidates.length}` : ''}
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
              <div className="project-memory-extract">
                <button
                  type="button"
                  className="memory-action is-primary"
                  onClick={extractItems}
                  disabled={extracting || !sessionId}
                  title={sessionId ? '会把这轮会话文本发给当前 DSH 模型，生成候选后由你确认' : '先在开发工作台打开一个会话'}
                >
                  {extracting ? '正在提炼…' : '从开发会话提炼'}
                </button>
                {candidates.length ? (
                  <span className="project-memory-candidate-count">待确认 {candidates.length}</span>
                ) : null}
                <label className="project-memory-auto" title="每轮对话结束后自动生成候选；默认不直接写入记忆">
                  <input
                    type="checkbox"
                    checked={project?.autoExtract === true}
                    onChange={event => toggleAutoExtract(event.target.checked)}
                    disabled={autoSaving}
                  />
                  自动提炼
                </label>
                <label
                  className="project-memory-auto"
                  title="自动提炼后直接写入记忆，不再逐条确认；同主题冲突不会自动替代"
                >
                  <input
                    type="checkbox"
                    checked={project?.autoWrite === true}
                    onChange={event => toggleAutoWrite(event.target.checked)}
                    disabled={autoSaving || !project?.autoExtract}
                  />
                  自动写入
                </label>
              </div>

              {notice || mutationError ? (
                <div className="project-memory-status" aria-live="polite">
                  {notice ? <span className="memory-notice">{notice}</span> : null}
                  {mutationError ? <span className="memory-notice is-error" role="alert">{mutationError}</span> : null}
                </div>
              ) : null}

              {candidates.length ? (
                <section className="project-memory-candidates" aria-label="待确认的记忆候选">
                  <div className="project-memory-candidates-title">待确认候选</div>
                  {candidates.map(candidate => (
                    <article className={`project-memory-candidate kind-${candidate.kind}`} key={candidate.id}>
                      <div className="project-memory-head">
                        <span className={`project-memory-kind kind-${candidate.kind}`}>
                          {KIND_LABEL[candidate.kind]}
                        </span>
                        {candidate.topic ? <span className="project-memory-topic-label">{candidate.topic}</span> : null}
                        <time className="project-memory-time" dateTime={candidate.createdAt}>
                          {dateText(candidate.createdAt)}
                        </time>
                      </div>
                      {editingCandidateId === candidate.id ? (
                        <div className="project-memory-edit">
                          <div className="project-memory-form-row">
                            <select
                              className="project-memory-select"
                              value={candidateKind}
                              onChange={event => setCandidateKind(event.target.value as ProjectMemoryKind)}
                              aria-label="候选记忆类型"
                            >
                              {KIND_ORDER.map(kind => (
                                <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>
                              ))}
                            </select>
                            <input
                              className="project-memory-topic"
                              value={candidateTopic}
                              onChange={event => setCandidateTopic(event.target.value)}
                              maxLength={40}
                              placeholder="主题（可选）"
                              aria-label="候选记忆主题"
                            />
                          </div>
                          <textarea
                            className="project-memory-input"
                            value={candidateText}
                            onChange={event => setCandidateText(event.target.value)}
                            maxLength={2000}
                            rows={4}
                            aria-label="候选记忆内容"
                          />
                          <div className="project-memory-actions">
                            <button
                              type="button"
                              className="memory-action is-primary"
                              onClick={saveCandidateEdit}
                              disabled={candidateSaving || !candidateText.trim()}
                            >
                              {candidateSaving ? '保存中…' : '保存修改'}
                            </button>
                            <button type="button" className="memory-action" onClick={cancelCandidateEdit}>
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="project-memory-text">{candidate.text}</div>
                          {candidate.reason ? (
                            <div className="project-memory-candidate-reason">{candidate.reason}</div>
                          ) : null}
                          <EvidenceList evidence={candidate.evidence} />
                          <div className="project-memory-row-actions">
                            <button
                              type="button"
                              className="memory-action"
                              onClick={() => beginCandidateEdit(candidate)}
                              disabled={candidateBusyId !== null}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="memory-action is-primary"
                              onClick={() => acceptCandidate(candidate)}
                              disabled={candidateBusyId !== null}
                            >
                              {candidateBusyId === candidate.id ? '加入中…' : '加入记忆'}
                            </button>
                            <button
                              type="button"
                              className="memory-action"
                              onClick={() => dismissCandidate(candidate)}
                              disabled={candidateBusyId !== null}
                            >
                              忽略
                            </button>
                          </div>
                        </>
                      )}
                    </article>
                  ))}
                </section>
              ) : null}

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
                  placeholder="记录规则、决策、坑、进度或笔记"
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
                <div className="memory-search-row">
                  <input
                    className="memory-search"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      setSemanticIds(null)
                      setSemanticFor('')
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        runSemanticSearch()
                      }
                    }}
                    placeholder="搜索记忆"
                    aria-label="搜索项目记忆"
                  />
                  <button
                    type="button"
                    className="memory-search-submit"
                    onClick={runSemanticSearch}
                    disabled={!projectRoot || !query.trim() || searching}
                    title="按意思搜索，而不只是字面匹配"
                  >
                    {searching ? '检索中' : '语义'}
                  </button>
                </div>
              </div>

              {project?.error ? <div className="long-term-note is-error" role="alert">{project.error}</div> : null}
              {semanticIds !== null && semanticFor === query.trim() ? (
                <div className="memory-semantic-note">
                  语义结果 {semanticIds.length} 条
                  <button type="button" onClick={() => { setSemanticIds(null); setSemanticFor('') }}>清除</button>
                </div>
              ) : null}
              <div className="project-memory-list">
                {filteredItems.map(item => (
                  <article
                    className={`project-memory-row kind-${item.kind} status-${item.status}`}
                    key={item.id}
                  >
                    <div className="project-memory-head">
                      <span className={`project-memory-kind kind-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
                      {item.topic ? <span className="project-memory-topic-label">{item.topic}</span> : null}
                      <span className="project-memory-provenance">{PROVENANCE_LABEL[item.provenance]}</span>
                      {item.provenance === 'inferred' && !item.confirmedByUser ? (
                        <span className="project-memory-auto-badge">自动</span>
                      ) : null}
                      {item.status !== 'active' ? (
                        <span className={`project-memory-status is-${item.status}`}>{STATUS_LABEL[item.status]}</span>
                      ) : null}
                      <time className="project-memory-time" dateTime={item.updatedAt}>
                        {dateText(item.updatedAt || item.createdAt)}
                      </time>
                      {item.status === 'active' && editingId !== item.id ? (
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
                      <>
                        <div className="project-memory-text">{item.text}</div>
                        <EvidenceList evidence={item.evidence} />
                        <div className="project-memory-meta-line">
                          {item.validUntil ? `有效至 ${dateText(item.validUntil)}` : '长期有效'}
                          {item.supersedes ? ' · 替代了旧条目' : ''}
                          {item.revisions.length ? ` · ${item.revisions.length} 次修订` : ''}
                        </div>
                      </>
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