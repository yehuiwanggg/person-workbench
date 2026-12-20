import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { buildMemoryGraph, memoryNodeIdOfCandidate } from './memory-graph'
import { MemoryEntry } from './MemoryEntry'
import { candidateSearchText, KIND_LABEL, type MemoryTab } from './memory-view'
import { useMemory } from './useMemoryActions'

const MemoryGraph3D = lazy(() => import('./MemoryGraph3D').then(module => ({ default: module.MemoryGraph3D })))
const ranges = { '7': '近 7 天', '30': '近 30 天', all: '全部' }

interface GraphViewProps {
  tab: MemoryTab
  archive: boolean
  history: boolean
  query: string
  matches: Set<string> | null
  onUnavailable: () => void
}

export function MemoryGraphView({ tab, archive, history, query, matches, onUnavailable }: GraphViewProps) {
  const { data } = useMemory()
  const [range, setRange] = useState('all')
  const [selection, select] = useState<string | null>(null)
  const picker = useRef<HTMLSelectElement>(null)
  const detail = useRef<HTMLElement>(null)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const graph = useMemo(() => buildMemoryGraph(data.items, data.candidates), [data.items, data.candidates])
  const visible = useMemo(() => {
    const cutoff = range === 'all' ? 0 : Date.now() - Number(range) * 86_400_000
    return new Set(graph.nodes.filter(node => {
      if (archive ? node.status !== 'archived' : node.status === 'archived') return false
      if (!archive && !history && node.status !== 'active') return false
      if (tab !== 'all' && node.kind !== tab) return false
      return !cutoff || Date.parse(node.at) >= cutoff
    }).map(node => node.id))
  }, [graph, archive, history, tab, range])
  const highlighted = useMemo(() => {
    if (!matches) return null
    const ids = new Set(matches)
    if (query) for (const candidate of data.candidates) {
      if (candidateSearchText(candidate).includes(query)) ids.add(memoryNodeIdOfCandidate(candidate.id))
    }
    return ids
  }, [matches, data.candidates, query])

  const selected = selection && visible.has(selection) ? selection : null
  const entry = selected && (data.items.find(item => item.id === selected)
    ?? data.candidates.find(item => memoryNodeIdOfCandidate(item.id) === selected))
  useEffect(() => {
    if (!selected) select(null)
    else detail.current?.focus({ preventScroll: true })
  }, [selected])

  function close() {
    select(null)
    picker.current?.focus({ preventScroll: true })
  }

  return (
    <div className="memory-graph-block">
      <div className="memory-graph-footer">
        <select ref={picker} value={selected ?? ''} aria-label="选择记忆节点"
          onChange={event => select(event.target.value || null)}>
          <option value="">选择记忆节点</option>
          {graph.nodes.filter(node => visible.has(node.id)).map(node => (
            <option key={node.id} value={node.id}>{node.text.slice(0, 44)}</option>
          ))}
        </select>
        <div className="memory-graph-range" role="group" aria-label="时间范围">
          {Object.entries(ranges).map(([value, label]) => (
            <button key={value} type="button" className={range === value ? 'is-active' : ''}
              aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>
          ))}
        </div>
        <span className="memory-graph-count">{visible.size} / {graph.nodes.length}</span>
      </div>
      <div className="memory-graph-shell">
        <Suspense fallback={<div className="memory-graph-loading">加载星图…</div>}>
          <MemoryGraph3D graph={graph} selectedId={selected} visibleIds={visible} highlightIds={highlighted}
            kindLabels={KIND_LABEL} reducedMotion={reduced} onSelect={select} onUnavailable={onUnavailable} />
        </Suspense>
        {!visible.size && <div className="memory-graph-empty">没有匹配的记忆</div>}
        {entry && <aside className="memory-graph-detail" aria-label="记忆详情" tabIndex={-1} ref={detail}
          onKeyDown={event => { if (event.key === 'Escape') close() }}>
          <button type="button" className="memory-graph-detail-close" onClick={close} aria-label="关闭记忆详情">×</button>
          <MemoryEntry key={selected} entry={entry} />
        </aside>}
      </div>
    </div>
  )
}
