import { useState } from 'react'
import type { MemoryOverview } from '../../../../shared/workbench'
import { MemoryActivity } from './MemoryActivity'
import { MemoryEditor } from './MemoryEditor'
import { MemoryEntry } from './MemoryEntry'
import { useMemory } from './useMemoryActions'

export function MemoryManagement({
  sessionId, sources = [], onSourceChange, overview,
}: {
  sessionId: string | null
  sources?: Array<{ sessionId: string; label: string; root: string | null; workbench: string }>
  onSourceChange?: (sessionId: string | null) => void
  overview: MemoryOverview
}) {
  const { root, api, busy, run, data } = useMemory()
  const [adding, setAdding] = useState(false)
  const candidates = data.candidates
  const extracting = busy.has('extract')
  const saving = busy.has('auto')
  const source = sources.find(item => item.sessionId === sessionId) ?? null

  function toggleExtract(enabled: boolean) {
    void run('auto', () => root ? api.setAutoExtract(root, enabled) : api.setGlobalAutoExtract(enabled),
      enabled ? '已开启自动提炼' : '已关闭自动提炼和写入')
  }

  function toggleWrite(enabled: boolean) {
    void run('auto', () => root ? api.setAutoWrite(root, enabled) : api.setGlobalAutoWrite(enabled),
      enabled ? '已开启自动写入' : '已切换为手动确认')
  }

  function extract() {
    if (!sessionId) return
    void run('extract', () => root ? api.extractProjectItems(root, sessionId) : api.extractGlobalItems(sessionId), next => {
      const added = next.candidates.length - candidates.length
      return added > 0 ? `已生成 ${added} 条候选` : '没有新的候选记忆'
    })
  }

  return (
    <section className="memory-management" aria-label="更多记忆管理">
      <div className="project-memory-extract">
        {sources.length ? (
          <label className="project-memory-source" title="选择要提炼的会话；写入范围由模型按内容判断">
            <span>提炼来源</span>
            <select
              value={sessionId ?? ''}
              onChange={event => onSourceChange?.(event.target.value || null)}
              aria-label="选择提炼来源会话"
            >
              {sources.map(item => (
                <option key={`${item.workbench}:${item.sessionId}`} value={item.sessionId}>{item.label}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="project-memory-auto" title="对话结束后自动提炼记忆">
          <input type="checkbox" checked={data.autoExtract} disabled={saving}
            onChange={event => toggleExtract(event.target.checked)} />自动提炼
        </label>
        <label className="project-memory-auto" title={data.autoExtract ? '关闭后，候选需要手动确认' : '请先开启自动提炼'}>
          <input type="checkbox" checked={data.autoWrite} disabled={saving || !data.autoExtract}
            onChange={event => toggleWrite(event.target.checked)} />自动写入
        </label>
        <button type="button" className="memory-action" onClick={extract} disabled={extracting || !sessionId}
          title={sessionId ? `从所选来源会话提炼待确认候选${source ? `：${source.label}` : ''}` : '先选择一个会话作为提炼来源'}>
          {extracting ? '正在提炼…' : '从所选会话提炼'}
        </button>
        <button type="button" className="memory-action" disabled={adding} onClick={() => setAdding(true)}>手动添加</button>
      </div>
      {adding && <MemoryEditor onClose={() => setAdding(false)} />}
      {candidates.length > 0 && <section className="project-memory-candidates" aria-label="待确认的记忆候选">
        <div className="project-memory-candidates-title">待确认候选 {candidates.length}</div>
        {candidates.map(entry => <MemoryEntry key={entry.id} entry={entry} />)}
      </section>}
      <details>
        <summary>能力清单与最近活动</summary>
        <MemoryActivity overview={overview} />
      </details>
    </section>
  )
}
