import { useState } from 'react'
import type { ProjectMemoryCandidate, ProjectMemoryEvidence, ProjectMemoryItem } from '../../../../shared/workbench'
import { MemoryEditor } from './MemoryEditor'
import { MemoryRating } from './MemoryRating'
import { dateText, evidenceBody, evidenceLabel, KIND_LABEL, PROVENANCE_LABEL, STATUS_LABEL } from './memory-view'
import { useMemory } from './useMemoryActions'

function EvidenceList({ evidence }: { evidence: ProjectMemoryEvidence[] }) {
  if (!evidence.length) return null
  return (
    <div className="project-memory-evidence">
      {evidence.map((entry, index) => (
        <div className="project-memory-evidence-row" key={`${entry.type}-${index}`}>
          <span className="project-memory-evidence-type">{evidenceLabel(entry)}</span>
          <span className="project-memory-evidence-body">{evidenceBody(entry)}</span>
        </div>
      ))}
    </div>
  )
}

function CandidateActions({ candidate, edit }: { candidate: ProjectMemoryCandidate; edit: () => void }) {
  const { root, data, api, busy, run } = useMemory()
  const { id, topic } = candidate
  const saving = busy.has(id)
  const [confirming, setConfirming] = useState<'dismiss' | 'replace' | null>(null)
  const conflicts = topic ? data.items.filter(item => item.status === 'active'
    && item.topic?.toLowerCase() === topic.toLowerCase()) : []

  function accept() {
    if (conflicts.length && confirming !== 'replace') {
      setConfirming('replace')
      return
    }
    const options = { supersede: conflicts.length > 0 }
    void run(id, () => root ? api.acceptProjectCandidate(root, id, options) : api.acceptGlobalCandidate(id, options),
      conflicts.length ? '已替代旧记忆' : '已加入记忆')
  }

  function dismiss() {
    void run(id, () => root ? api.dismissProjectCandidate(root, id) : api.dismissGlobalCandidate(id), '已忽略候选')
  }

  return (
    <div className="project-memory-row-actions" onKeyDown={event => {
      if (event.key === 'Escape' && confirming) { event.stopPropagation(); setConfirming(null) }
    }}>
      {confirming ? <>
        {confirming === 'replace' && <div className="project-memory-text">
          将替代同主题记忆<br />{conflicts.map(item => item.text).join('\n')}
        </div>}
        <button type="button" className="memory-action is-danger" disabled={saving}
          onClick={confirming === 'replace' ? accept : dismiss}>
          {confirming === 'replace' ? '确认替代旧记忆' : '确认忽略候选'}
        </button>
        <button type="button" className="memory-action" onClick={() => setConfirming(null)} disabled={saving}>取消</button>
      </> : <>
        <button type="button" className="memory-action" disabled={saving} onClick={edit}>编辑</button>
        <button type="button" className="memory-action is-primary" disabled={saving} onClick={accept}>加入记忆</button>
        <button type="button" className="memory-action" disabled={saving} onClick={() => setConfirming('dismiss')}>忽略</button>
      </>}
    </div>
  )
}

function ItemDetails({ item, edit }: { item: ProjectMemoryItem; edit: () => void }) {
  const { api, root, busy, run } = useMemory()
  const [confirming, setConfirming] = useState(false)
  const saving = busy.has(item.id)
  function remove() {
    void run(item.id, () => root ? api.deleteProjectItem(root, item.id) : api.deleteGlobalItem(item.id), '已删除记忆')
  }
  return (
    <details className="memory-entry-details" onToggle={event => {
      if (!event.currentTarget.open) setConfirming(false)
    }} onKeyDown={event => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setConfirming(false)
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary>更多</summary>
      <div className="project-memory-meta-line">
        {PROVENANCE_LABEL[item.provenance]}
        {item.validUntil && ` · 有效至 ${dateText(item.validUntil)}`}
        {item.supersedes && ' · 替代了旧条目'}
        {item.revisions.length > 0 && ` · ${item.revisions.length} 次修订`}
      </div>
      <EvidenceList evidence={item.evidence} />
      <div className="project-memory-row-actions">
        {confirming ? <>
          <button type="button" className="memory-action is-danger" disabled={saving} onClick={remove}>
            确认删除这条{root ? '项目' : '全局'}记忆
          </button>
          <button type="button" className="memory-action" disabled={saving} onClick={() => setConfirming(false)}>取消</button>
        </> : <>
          {(item.status === 'active' || item.status === 'expired') &&
            <button type="button" className="memory-action" disabled={saving} onClick={edit}>编辑</button>}
          <button type="button" className="memory-action is-danger" disabled={saving}
            onClick={() => setConfirming(true)}>删除</button>
        </>}
      </div>
    </details>
  )
}

export function MemoryEntry({ entry }: { entry: ProjectMemoryItem | ProjectMemoryCandidate }) {
  const { busy, restore } = useMemory()
  const [editing, setEditing] = useState(false)
  const candidate = 'reason' in entry
  const status = candidate ? 'candidate' : entry.status
  const time = candidate ? entry.createdAt : entry.learning?.archivedAt || entry.updatedAt || entry.createdAt
  const edit = () => setEditing(true)
  return (
    <article className={`${candidate ? 'project-memory-candidate' : 'project-memory-row'} kind-${entry.kind} status-${status}`}>
      <div className="project-memory-head">
        <span className={`project-memory-kind kind-${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
        {entry.topic && <span className="project-memory-topic-label">{entry.topic}</span>}
        {status !== 'active' && <span className={`project-memory-status is-${status}`}>
          {status === 'candidate' ? '待确认' : STATUS_LABEL[status]}
        </span>}
        {!candidate && !editing && entry.status === 'active' && <MemoryRating item={entry} />}
        {status === 'archived' && <button className="memory-action memory-restore" type="button"
          onClick={() => void restore(entry.id)} disabled={busy.has(entry.id)}>
          {busy.has(entry.id) ? '恢复中…' : '恢复记忆'}
        </button>}
      </div>
      {editing ? <MemoryEditor entry={entry} onClose={() => setEditing(false)} /> : <>
        <div className="project-memory-text">{entry.text}</div>
        {candidate ? <>
          {entry.reason && <div className="project-memory-candidate-reason">{entry.reason}</div>}
          <EvidenceList evidence={entry.evidence} />
          <CandidateActions candidate={entry} edit={edit} />
        </> : <ItemDetails item={entry} edit={edit} />}
        <time className="project-memory-time" dateTime={time}>
          {dateText(time)}
          {status === 'archived' ? ' · 归档' : entry.provenance === 'inferred' && !entry.confirmedByUser ? ' · 自动记忆' : ''}
        </time>
      </>}
    </article>
  )
}
