import { useState } from 'react'
import type { ProjectMemoryCandidate, ProjectMemoryItem, ProjectMemoryKind } from '../../../../shared/workbench'
import { KIND_LABEL, KIND_ORDER } from './memory-view'
import { useMemory } from './useMemoryActions'

interface EditorProps {
  entry?: ProjectMemoryItem | ProjectMemoryCandidate
  onClose: () => void
}

export function MemoryEditor({ entry, onClose }: EditorProps) {
  const { busy, run, api, root } = useMemory()
  const [kind, setKind] = useState<ProjectMemoryKind>(entry?.kind ?? 'note')
  const [topic, setTopic] = useState(entry?.topic ?? '')
  const [text, setText] = useState(entry?.text ?? '')
  const isCandidate = entry && 'reason' in entry
  const label = isCandidate ? '候选记忆' : '记忆'
  const key = entry?.id ?? 'add'
  const saving = busy.has(key)

  async function save() {
    if (!text.trim() || saving) return
    const fields = { kind, topic: topic.trim() || null, text }
    const ok = await run(key, () => {
      if (!entry) return root ? api.addProjectItem({ root, ...fields }) : api.addGlobalItem(fields)
      const input = { ...fields, id: entry.id }
      if (isCandidate) return root ? api.updateProjectCandidate({ root, ...input }) : api.updateGlobalCandidate(input)
      return root ? api.updateProjectItem({ root, ...input }) : api.updateGlobalItem(input)
    }, entry ? '已保存修改' : '已添加记忆')
    if (ok) onClose()
  }

  return (
    <form className="project-memory-edit" onSubmit={event => { event.preventDefault(); void save() }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape' && !saving) {
          event.stopPropagation()
          onClose()
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          void save()
        }
      }}>
      <div className="project-memory-form-row">
        <select className="project-memory-select" value={kind} disabled={saving} aria-label={`${label}类型`}
          onChange={event => setKind(event.target.value as ProjectMemoryKind)}>
          {KIND_ORDER.map(value => <option key={value} value={value}>{KIND_LABEL[value]}</option>)}
        </select>
        <input className="project-memory-topic" value={topic} maxLength={40} placeholder="主题（可选）"
          aria-label={`${label}主题`} disabled={saving} onChange={event => setTopic(event.target.value)} />
      </div>
      <textarea className="project-memory-input" value={text} rows={4} disabled={saving} autoFocus
        aria-label={`${label}内容`} maxLength={isCandidate ? 2000 : 8000} placeholder="输入记忆内容"
        onChange={event => setText(event.target.value)} />
      <div className="project-memory-actions">
        <button type="submit" className="memory-action is-primary" disabled={saving || !text.trim()}
          title={text.trim() ? 'Ctrl + Enter 保存' : '请输入记忆内容'}>
          {saving ? '保存中…' : entry ? '保存修改' : '添加记忆'}
        </button>
        <button type="button" className="memory-action" onClick={onClose} disabled={saving}>取消</button>
      </div>
    </form>
  )
}
