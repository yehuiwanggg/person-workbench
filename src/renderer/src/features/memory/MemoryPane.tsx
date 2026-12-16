import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
} from '../../../../shared/workbench'
import { buildMemoryGraph, memoryNodeIdOfCandidate } from './memory-graph'

const MemoryGraph3D = lazy(() =>
  import('./MemoryGraph3D').then(module => ({ default: module.MemoryGraph3D })),
)

type MemoryTab = 'all' | ProjectMemoryKind
type MemoryView = 'list' | 'graph'
type MemoryRange = '7' | '30' | 'all'
type MemoryScope = 'global' | 'project'

const MEMORY_VIEW_KEY = 'person-workbench.memory-view.v1'
const RANGE_LABEL: Record<MemoryRange, string> = {
  '7': '近 7 天',
  '30': '近 30 天',
  all: '全部',
}

interface MemoryPaneProps {
  projectRoot: string | null
  sessionId: string | null
}

const AREA_ORDER: WorkbenchArea[] = ['dev', 'design', 'video', 'memory', 'shell']
const ACTIVITY_PAGE = 10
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

function readMemoryView(root: string | null): MemoryView {
  try {
    const raw = localStorage.getItem(MEMORY_VIEW_KEY)
    if (!raw) return 'list'
    const stored = JSON.parse(raw) as Record<string, unknown>
    return stored[(root ?? '').toLowerCase()] === 'graph' ? 'graph' : 'list'
  } catch {
    return 'list'
  }
}

function writeMemoryView(root: string | null, view: MemoryView): void {
  try {
    const raw = localStorage.getItem(MEMORY_VIEW_KEY)
    const stored = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    stored[(root ?? '').toLowerCase()] = view
    localStorage.setItem(MEMORY_VIEW_KEY, JSON.stringify(stored))
  } catch {
    // 视图偏好只是显示状态，损坏时退回列表，不影响任何记忆数据。
  }
}

function itemSearchText(item: ProjectMemoryItem): string {
  const evidence = item.evidence
    .map(entry => `${evidenceLabel(entry)} ${evidenceBody(entry)}`)
    .join(' ')
  return `${item.text} ${item.topic ?? ''} ${KIND_LABEL[item.kind]} ${PROVENANCE_LABEL[item.provenance]} ${evidence}`.toLowerCase()
}

function candidateSearchText(candidate: ProjectMemoryCandidate): string {
  return `${candidate.text} ${candidate.topic ?? ''} ${candidate.reason} ${KIND_LABEL[candidate.kind]}`.toLowerCase()
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = (): void => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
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
  const [scope, setScope] = useState<MemoryScope>('global')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [semanticIds, setSemanticIds] = useState<string[] | null>(null)
  const [semanticFor, setSemanticFor] = useState('')
  const [searching, setSearching] = useState(false)
  const [tab, setTab] = useState<MemoryTab>('all')
  const [activityPage, setActivityPage] = useState(0)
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
  const [view, setView] = useState<MemoryView>(() => readMemoryView('__global__'))
  const graphShellRef = useRef<HTMLDivElement>(null)
  const graphScrollKeyRef = useRef('')
  const [showHistory, setShowHistory] = useState(false)
  const [range, setRange] = useState<MemoryRange>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const reducedMotion = useReducedMotion()
  const isGlobal = scope === 'global'
  const hasScope = isGlobal || Boolean(projectRoot)
  const scopeKey = isGlobal ? '__global__' : projectRoot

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
    setActivityPage(0)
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
      if (!alive) return
      setOverview(previous => {
        // record 广播时不带项目上下文，只更新全局快照，不能把当前项目的列表清空。
        if (!previous || sameProject(next.project.root, projectRoot)) return next
        return { ...next, project: previous.project }
      })
      setError(null)
    })
    return () => {
      alive = false
      off()
    }
  }, [projectRoot])

  useEffect(() => {
    // 视图偏好按范围保存；切换项目或全局/项目记忆时恢复上次用的列表/星图。
    setView(readMemoryView(scopeKey))
    setShowHistory(false)
    setRange('all')
    setSelectedId(null)
  }, [scopeKey])

  useEffect(() => {
    writeMemoryView(scopeKey, view)
  }, [scopeKey, view])

  useEffect(() => {
    // 关闭项目后不能停在一个已经没有数据的项目记忆视图。
    if (!projectRoot && scope === 'project') setScope('global')
  }, [projectRoot, scope])

  useEffect(() => {
    // 切换范围时清掉上一个范围的搜索、编辑和候选状态，避免行 id 串到另一边。
    setTab('all')
    setQuery('')
    setSemanticIds(null)
    setSemanticFor('')
    setEditingId(null)
    setEditingCandidateId(null)
    setCandidateBusyId(null)
    setSelectedId(null)
    setMutationError(null)
    setNotice(null)
  }, [scope])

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
    if (!hasScope || autoSaving) return
    setAutoSaving(true)
    setMutationError(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.setGlobalAutoExtract(enabled)
      : memory.setAutoExtract(projectRoot || '', enabled)
    void request
      .then((next) => applyOverview(next, enabled ? '已开启自动提炼' : '已关闭自动提炼'))
      .catch(showMutation)
      .finally(() => setAutoSaving(false))
  }

  const toggleAutoWrite = (enabled: boolean): void => {
    if (!hasScope || autoSaving) return
    setAutoSaving(true)
    setMutationError(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.setGlobalAutoWrite(enabled)
      : memory.setAutoWrite(projectRoot || '', enabled)
    void request
      .then((next) => applyOverview(next, enabled ? '已开启自动写入' : '已关闭自动写入'))
      .catch(showMutation)
      .finally(() => setAutoSaving(false))
  }

  const addItem = (): void => {
    if (!hasScope || adding || !newText.trim()) return
    setAdding(true)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const input = {
      kind: newKind,
      text: newText,
      topic: newTopic.trim() || null,
    }
    const request = isGlobal
      ? memory.addGlobalItem(input)
      : memory.addProjectItem({ root: projectRoot || '', ...input })
    void request
      .then((next) => {
        applyOverview(next, isGlobal ? '已添加到全局记忆' : '已添加')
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
    if (!hasScope || !editingId || saving || !editText.trim()) return
    setSaving(true)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const input = {
      id: editingId,
      kind: editKind,
      text: editText,
      topic: editTopic.trim() || null,
    }
    const request = isGlobal
      ? memory.updateGlobalItem(input)
      : memory.updateProjectItem({ root: projectRoot || '', ...input })
    void request
      .then((next) => {
        applyOverview(next, '已保存')
        setEditingId(null)
      })
      .catch(showMutation)
      .finally(() => setSaving(false))
  }

  const removeItem = (item: ProjectMemoryItem): void => {
    if (!hasScope || saving) return
    if (!window.confirm(isGlobal ? '删除这条全局记忆？' : '删除这条记忆？')) return
    setSaving(true)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.deleteGlobalItem(item.id)
      : memory.deleteProjectItem(projectRoot || '', item.id)
    void request
      .then((next) => {
        applyOverview(next, '已删除')
        if (editingId === item.id) setEditingId(null)
      })
      .catch(showMutation)
      .finally(() => setSaving(false))
  }

  const extractItems = (): void => {
    if (!hasScope || extracting) return
    if (!sessionId) {
      setMutationError('先在开发工作台打开一个会话，再提炼记忆')
      setNotice(null)
      return
    }
    const before = (isGlobal ? overview?.global.candidates : overview?.project.candidates)?.length ?? 0
    setExtracting(true)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.extractGlobalItems(sessionId)
      : memory.extractProjectItems(projectRoot || '', sessionId)
    void request
      .then((next) => {
        const added = (isGlobal ? next.global.candidates : next.project.candidates).length - before
        applyOverview(next, added > 0 ? `已生成 ${added} 条候选` : '没有新的候选记忆')
      })
      .catch(showMutation)
      .finally(() => setExtracting(false))
  }

  const acceptCandidate = (candidate: ProjectMemoryCandidate): void => {
    if (!hasScope || candidateBusyId) return
    const scopeItems = isGlobal ? overview?.global.items : overview?.project.items
    const conflicts = candidate.topic
      ? (scopeItems ?? []).filter(item =>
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
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.acceptGlobalCandidate(candidate.id, { supersede: conflicts.length > 0 })
      : memory.acceptProjectCandidate(projectRoot || '', candidate.id, { supersede: conflicts.length > 0 })
    void request
      .then(next => applyOverview(
        next,
        conflicts.length ? '已替代旧记忆' : isGlobal ? '已加入全局记忆' : '已加入项目记忆',
      ))
      .catch(showMutation)
      .finally(() => setCandidateBusyId(null))
  }

  const dismissCandidate = (candidate: ProjectMemoryCandidate): void => {
    if (!hasScope || candidateBusyId) return
    setCandidateBusyId(candidate.id)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal
      ? memory.dismissGlobalCandidate(candidate.id)
      : memory.dismissProjectCandidate(projectRoot || '', candidate.id)
    void request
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
    if (!hasScope || !editingCandidateId || candidateSaving || !candidateText.trim()) return
    setCandidateSaving(true)
    setMutationError(null)
    setNotice(null)
    const memory = window.personWorkbench.memory
    const input = {
      id: editingCandidateId,
      kind: candidateKind,
      text: candidateText,
      topic: candidateTopic.trim() || null,
    }
    const request = isGlobal
      ? memory.updateGlobalCandidate(input)
      : memory.updateProjectCandidate({ root: projectRoot || '', ...input })
    void request
      .then((next) => {
        applyOverview(next, '候选已修改')
        setEditingCandidateId(null)
      })
      .catch(showMutation)
      .finally(() => setCandidateSaving(false))
  }

  const needle = query.trim().toLowerCase()
  const project = isGlobal ? overview?.global : overview?.project
  const projectItems = project?.items
  const projectCandidates = project?.candidates
  const items = useMemo(
    () => (projectItems ?? []).filter(item => item.status !== 'deleted'),
    [projectItems],
  )
  const candidates = useMemo(() => projectCandidates ?? [], [projectCandidates])
  const runSemanticSearch = useCallback((): void => {
    const text = query.trim()
    if (!hasScope || !text) return
    setSearching(true)
    setMutationError(null)
    const memory = window.personWorkbench.memory
    const request = isGlobal ? memory.searchGlobal(text) : memory.searchProject(projectRoot || '', text)
    void request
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
  }, [hasScope, isGlobal, projectRoot, query])
  const filteredItems = useMemo<ProjectMemoryItem[]>(() => {
    const source = items.filter(item => tab === 'all' || item.kind === tab)
    const useSemantic = semanticIds !== null && semanticFor === query.trim()
    if (useSemantic) {
      const ids = new Set(semanticIds)
      return source.filter(item => ids.has(item.id))
    }
    if (!needle) return source
    return source.filter(item => itemSearchText(item).includes(needle))
  }, [items, needle, tab, semanticFor, semanticIds, query])

  const graph = useMemo(() => buildMemoryGraph(items, candidates), [items, candidates])
  const graphVisibleIds = useMemo<Set<string>>(() => {
    const ids = new Set<string>()
    const cutoff = range === 'all' ? 0 : Date.now() - Number(range) * 86_400_000
    for (const item of items) {
      if (!showHistory && item.status !== 'active') continue
      if (tab !== 'all' && item.kind !== tab) continue
      if (cutoff && Date.parse(item.updatedAt || item.createdAt) < cutoff) continue
      ids.add(item.id)
    }
    for (const candidate of candidates) {
      if (tab !== 'all' && candidate.kind !== tab) continue
      if (cutoff && Date.parse(candidate.createdAt) < cutoff) continue
      ids.add(memoryNodeIdOfCandidate(candidate.id))
    }
    return ids
  }, [items, candidates, tab, showHistory, range])
  const graphHighlightIds = useMemo<Set<string> | null>(() => {
    const useSemantic = semanticIds !== null && semanticFor === query.trim()
    if (!needle && !useSemantic) return null
    const ids = new Set<string>()
    if (useSemantic) {
      for (const id of semanticIds ?? []) ids.add(id)
    } else {
      for (const item of items) {
        if (itemSearchText(item).includes(needle)) ids.add(item.id)
      }
    }
    for (const candidate of candidates) {
      if (useSemantic) continue
      if (candidateSearchText(candidate).includes(needle)) {
        ids.add(memoryNodeIdOfCandidate(candidate.id))
      }
    }
    return ids
  }, [items, candidates, needle, semanticIds, semanticFor, query])
  const visibleGraphCount = useMemo(
    () => graph.nodes.filter(node => graphVisibleIds.has(node.id)).length,
    [graph, graphVisibleIds],
  )
  const selectedNode = selectedId ? graph.nodes.find(node => node.id === selectedId) : undefined
  const selectedItem = selectedNode && !selectedNode.candidate
    ? items.find(item => item.id === selectedNode.id)
    : undefined
  const selectedCandidate = selectedNode?.candidate
    ? candidates.find(candidate => memoryNodeIdOfCandidate(candidate.id) === selectedNode.id)
    : undefined

  useEffect(() => {
    // 数据被删除/替代后，详情卡不能继续显示已经不存在的条目。
    if (selectedId && !graph.nodes.some(node => node.id === selectedId)) setSelectedId(null)
  }, [graph, selectedId])

  useEffect(() => {
    if (selectedId && !graphVisibleIds.has(selectedId)) setSelectedId(null)
  }, [graphVisibleIds, selectedId])

  useEffect(() => {
    // 切到星图时把它滚进视口：加高后的画布在 1440×900 下会超出首屏，不滚就只能看到上半截。
    // 不依赖 graph：数据是异步回来的，把 graph 放进依赖会让数据到达时清掉这里的定时器，
    // 反而只滚到“加载中”的空画布；进入视图后固定补两次，覆盖首帧和布局稳定。
    if (view !== 'graph') {
      graphScrollKeyRef.current = ''
      return
    }
    const key = `${scopeKey ?? ''}|graph`
    if (graphScrollKeyRef.current === key) return
    graphScrollKeyRef.current = key
    const scrollToGraph = (): void => {
      const shell = graphShellRef.current
      if (!shell) return
      let parent = shell.parentElement
      while (parent) {
        const style = window.getComputedStyle(parent)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
          // 只补画布底部超出容器的那一段，不能直接跳容器最底（下面还有能力清单和活动）。
          const delta = shell.getBoundingClientRect().bottom - parent.getBoundingClientRect().bottom
          if (delta > 0) parent.scrollTop += delta
          return
        }
        parent = parent.parentElement
      }
      shell.scrollIntoView({ block: 'end' })
    }
    const first = window.setTimeout(scrollToGraph, 240)
    const settle = window.setTimeout(scrollToGraph, 900)
    return () => {
      window.clearTimeout(first)
      window.clearTimeout(settle)
    }
  }, [view, scopeKey])

  const focusRow = useCallback((id: string): void => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.getElementById(id)?.scrollIntoView({ block: 'center' })
      })
    })
  }, [])

  const editItemFromGraph = (item: ProjectMemoryItem): void => {
    setView('list')
    beginEdit(item)
    focusRow(`memory-item-${item.id}`)
  }

  const editCandidateFromGraph = (candidate: ProjectMemoryCandidate): void => {
    setView('list')
    beginCandidateEdit(candidate)
    focusRow(`memory-candidate-${candidate.id}`)
  }

  const handleGraphUnavailable = useCallback((): void => {
    setView('list')
    setNotice('当前环境不支持 3D，已切回列表')
  }, [])

  const capabilities = overview?.capabilities ?? []
  const activity = overview?.activity ?? []
  const globalMemoryCount = (overview?.global.items ?? []).filter(item => item.status !== 'deleted').length
  const projectMemoryCount = (overview?.project.items ?? []).filter(item => item.status !== 'deleted').length
  const activityPageCount = Math.max(1, Math.ceil(activity.length / ACTIVITY_PAGE))
  const activeActivityPage = Math.min(activityPage, activityPageCount - 1)
  const visibleActivity = activity.slice(
    activeActivityPage * ACTIVITY_PAGE,
    (activeActivityPage + 1) * ACTIVITY_PAGE,
  )

  useEffect(() => {
    // 活动被清理或刷新后条目变少，当前页可能越过末页，往回夹一次。
    setActivityPage(page => Math.min(page, activityPageCount - 1))
  }, [activityPageCount])

  return (
    <section className="pane pane-memory">
      <header className="memory-head">
        <div>
          <h1 className="memory-title">记忆</h1>
          <div className="memory-stats">
            能力 {capabilities.length} · 活动 {activity.length} · 全局记忆 {globalMemoryCount} · 项目记忆 {projectMemoryCount}
            {candidates.length ? ` · 待确认 ${candidates.length}` : ''}
          </div>
        </div>
        <button type="button" className="memory-refresh" onClick={load} disabled={loading} title="重新读取记忆">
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
            <h2 className="memory-section-title">{isGlobal ? '全局记忆' : '项目记忆'}</h2>
            <div className="memory-scope-switch" role="tablist" aria-label="记忆范围">
              <button
                type="button"
                role="tab"
                aria-selected={isGlobal}
                className={isGlobal ? 'is-active' : ''}
                onClick={() => setScope('global')}
              >
                全局记忆 {globalMemoryCount}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isGlobal}
                className={!isGlobal ? 'is-active' : ''}
                disabled={!projectRoot}
                title={projectRoot ? '按当前项目保存的记忆' : '打开开发工作台项目后查看'}
                onClick={() => setScope('project')}
              >
                项目记忆 {projectMemoryCount}
              </button>
            </div>
            <span
              className={`memory-source ${project?.available ? '' : 'is-off'}`}
              title={isGlobal ? '保存在应用数据目录，所有项目共享' : projectRoot ?? undefined}
            >
              {isGlobal
                ? '所有项目共享'
                : projectRoot
                  ? `${projectLabel(projectRoot)}${project?.available ? '' : ' · 不可用'}`
                  : '未打开项目'}
            </span>
          </div>

          {scope === 'project' && !projectRoot ? (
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
                    <article
                      className={`project-memory-candidate kind-${candidate.kind}`}
                      id={`memory-candidate-${candidate.id}`}
                      key={candidate.id}
                    >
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
                <div className="memory-tabs" role="tablist" aria-label={`${isGlobal ? '全局记忆' : '项目记忆'}分类`}>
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
                    aria-label={`搜索${isGlobal ? '全局' : '项目'}记忆`}
                  />
                  <button
                    type="button"
                    className="memory-search-submit"
                    onClick={runSemanticSearch}
                    disabled={!hasScope || !query.trim() || searching}
                    title="按意思搜索，而不只是字面匹配"
                  >
                    {searching ? '检索中' : '语义'}
                  </button>
                </div>
                <div className="memory-view-switch" role="group" aria-label={`${isGlobal ? '全局' : '项目'}记忆显示方式`}>
                  <button
                    type="button"
                    className={view === 'list' ? 'is-active' : ''}
                    aria-pressed={view === 'list'}
                    onClick={() => setView('list')}
                  >
                    列表
                  </button>
                  <button
                    type="button"
                    className={view === 'graph' ? 'is-active' : ''}
                    aria-pressed={view === 'graph'}
                    onClick={() => setView('graph')}
                  >
                    星图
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
              {view === 'graph' ? (
                <div className="memory-graph-block">
                  {graph.nodes.length === 0 ? (
                    <div className="memory-empty">{isGlobal ? '还没有全局记忆' : '还没有项目记忆'}</div>
                  ) : (
                    <>
                      <div className="memory-graph-shell" ref={graphShellRef}>
                        <Suspense fallback={<div className="memory-graph-loading">加载星图…</div>}>
                          <MemoryGraph3D
                            graph={graph}
                            selectedId={selectedId}
                            visibleIds={graphVisibleIds}
                            highlightIds={graphHighlightIds}
                            kindLabels={KIND_LABEL}
                            reducedMotion={reducedMotion}
                            onSelect={setSelectedId}
                            onUnavailable={handleGraphUnavailable}
                          />
                        </Suspense>
                        {!visibleGraphCount ? (
                          <div className="memory-graph-empty">没有匹配的记忆</div>
                        ) : null}
                        {selectedNode ? (
                          <aside className="memory-graph-detail" aria-label="记忆详情">
                            <header className="memory-graph-detail-head">
                              <span className={`project-memory-kind kind-${selectedNode.kind}`}>
                                {KIND_LABEL[selectedNode.kind]}
                              </span>
                              {selectedNode.topic !== '未分组' ? (
                                <span className="project-memory-topic-label">{selectedNode.topic}</span>
                              ) : null}
                              {selectedNode.status !== 'active' && !selectedNode.candidate ? (
                                <span className={`project-memory-status is-${selectedNode.status}`}>
                                  {STATUS_LABEL[selectedNode.status]}
                                </span>
                              ) : null}
                              <button
                                type="button"
                                className="memory-graph-detail-close"
                                onClick={() => setSelectedId(null)}
                                title="关闭"
                              >
                                ×
                              </button>
                            </header>
                            <div className="memory-graph-detail-text">{selectedNode.text}</div>
                            {selectedCandidate?.reason ? (
                              <div className="project-memory-candidate-reason">{selectedCandidate.reason}</div>
                            ) : null}
                            {selectedItem ? <EvidenceList evidence={selectedItem.evidence} /> : null}
                            {selectedCandidate ? <EvidenceList evidence={selectedCandidate.evidence} /> : null}
                            <div className="project-memory-meta-line">
                              {selectedItem
                                ? `${dateText(selectedItem.updatedAt)} · ${selectedItem.evidence.length} 条证据 · ${selectedItem.revisions.length} 次修订`
                                : `${dateText(selectedCandidate?.createdAt)} · 候选待确认`}
                            </div>
                            <div className="memory-graph-detail-actions">
                              {selectedItem ? (
                                <>
                                  <button
                                    type="button"
                                    className="memory-action"
                                    onClick={() => { if (selectedItem) editItemFromGraph(selectedItem) }}
                                  >
                                    编辑
                                  </button>
                                  <button
                                    type="button"
                                    className="memory-action is-danger"
                                    onClick={() => { if (selectedItem) removeItem(selectedItem) }}
                                    disabled={saving}
                                  >
                                    删除
                                  </button>
                                </>
                              ) : null}
                              {selectedCandidate ? (
                                <>
                                  <button
                                    type="button"
                                    className="memory-action"
                                    onClick={() => { if (selectedCandidate) editCandidateFromGraph(selectedCandidate) }}
                                    disabled={candidateBusyId !== null}
                                  >
                                    编辑
                                  </button>
                                  <button
                                    type="button"
                                    className="memory-action is-primary"
                                    onClick={() => { if (selectedCandidate) acceptCandidate(selectedCandidate) }}
                                    disabled={candidateBusyId !== null}
                                  >
                                    {candidateBusyId === selectedCandidate?.id ? '加入中…' : '加入记忆'}
                                  </button>
                                  <button
                                    type="button"
                                    className="memory-action"
                                    onClick={() => { if (selectedCandidate) dismissCandidate(selectedCandidate) }}
                                    disabled={candidateBusyId !== null}
                                  >
                                    忽略
                                  </button>
                                </>
                              ) : null}
                            </div>
                          </aside>
                        ) : null}
                      </div>
                      <div className="memory-graph-footer">
                        <label className="memory-graph-check">
                          <input
                            type="checkbox"
                            checked={showHistory}
                            onChange={event => setShowHistory(event.target.checked)}
                          />
                          历史
                        </label>
                        <div className="memory-graph-range" role="group" aria-label="时间范围">
                          {(['7', '30', 'all'] as MemoryRange[]).map(value => (
                            <button
                              key={value}
                              type="button"
                              className={range === value ? 'is-active' : ''}
                              aria-pressed={range === value}
                              onClick={() => setRange(value)}
                            >
                              {RANGE_LABEL[value]}
                            </button>
                          ))}
                        </div>
                        <span className="memory-graph-count">
                          {visibleGraphCount} / {graph.nodes.length}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="project-memory-list">
                {filteredItems.map(item => (
                  <article
                    className={`project-memory-row kind-${item.kind} status-${item.status}`}
                    id={`memory-item-${item.id}`}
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
                    {items.length ? '没有匹配的记忆' : isGlobal ? '还没有全局记忆' : '还没有项目记忆'}
                  </div>
                ) : null}
                </div>
              )}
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
            {activity.length > ACTIVITY_PAGE ? (
              <div className="activity-pager">
                <button
                  type="button"
                  className="activity-page-button"
                  onClick={() => setActivityPage(page => Math.max(0, page - 1))}
                  disabled={activeActivityPage === 0}
                >
                  上一页
                </button>
                <span className="activity-page-status">
                  {activeActivityPage + 1} / {activityPageCount}
                </span>
                <button
                  type="button"
                  className="activity-page-button"
                  onClick={() => setActivityPage(page => Math.min(activityPageCount - 1, page + 1))}
                  disabled={activeActivityPage >= activityPageCount - 1}
                >
                  下一页
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </section>
  )
}