import { useEffect, useState } from 'react'

interface Version { exists: boolean; text: string | null }
interface Conflict { ours: Version; theirs: Version; content: string | null; version: string }
type Choice = 'ours' | 'theirs' | 'edited'

function blocks(text: string) {
  // Git's merge, diff3 and zdiff3 styles. Preserve all text outside the selected block.
  const pattern = /^(<{7,})(?: [^\r\n]*)?\r?\n([\s\S]*?)^={7,}\r?\n([\s\S]*?)^>{7,}(?: [^\r\n]*)?(?:\r?\n|$)/gm
  return Array.from(text.matchAll(pattern), match => ({
    start: match.index!, end: match.index! + match[0].length,
    ours: match[2].split(/^\|{7,}(?: [^\r\n]*)?\r?\n/m)[0], theirs: match[3],
  }))
}

export function MergeEditor({ path, file, onDone, onDraft }: {
  path: string; file: string; onDone: () => Promise<void>; onDraft: (dirty: boolean) => void
}) {
  const [data, setData] = useState<Conflict | null>(null)
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState<Choice>('edited')
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    window.personWorkbench.devWorkbench.request<Conflict>('/git/source-control', 'POST', { path, file, action: 'conflict' })
      .then(value => { if (live) { setData(value); setDraft(value.content ?? '') } }, e => { if (live) setError(String(e)) })
    return () => { live = false; onDraft(false) }
  }, [path, file, onDraft])
  if (!data) return <p role="status">{error || '正在读取冲突版本…'}</p>
  const chunks = blocks(draft)
  const position = Math.min(index, chunks.length - 1)
  const block = chunks[position]
  const editable = data.content !== null
  function replace(text: string) {
    setDraft(text); setChoice('edited'); onDraft(true); setError('')
  }
  function accept(side: 'ours' | 'theirs') {
    if (!data) return
    if (editable && block) replace(draft.slice(0, block.start) + block[side] + draft.slice(block.end))
    else { setChoice(side); onDraft(true) }
  }
  async function save() {
    if (!data) return
    setSaving(true); setError('')
    try {
      const body = { path, file, action: 'resolve', choice, version: data.version, ...(choice === 'edited' ? { text: draft } : {}) }
      await window.personWorkbench.devWorkbench.request('/git/source-control', 'POST', body)
      onDraft(false)
      await onDone()
    } catch (e) { setError(String(e)) } finally { setSaving(false) }
  }
  const preview = choice === 'edited' ? draft : data[choice].text
  return <div className="merge-editor">
    <div className="merge-nav"><strong>合并编辑器</strong>{block && editable ?
      <div><button disabled={position === 0} onClick={() => setIndex(position - 1)} aria-label="上一处冲突">‹</button>
        <span>冲突 {position + 1} / {chunks.length}</span>
        <button disabled={position === chunks.length - 1} onClick={() => setIndex(position + 1)} aria-label="下一处冲突">›</button></div>
      : <span>{choice === 'edited' && !editable ? '请选择文件版本' : '待确认结果'}</span>}</div>
    <div className="merge-sources">{(['ours', 'theirs'] as const).map(side => {
      const version = data[side]
      const text = block && editable ? block[side] : version.text
      return <section key={side} className={'merge-source ' + side}><div><strong>{side === 'ours' ? '当前版本' : '传入版本'}</strong>
        <button disabled={saving} onClick={() => accept(side)}>{block && editable ? '采用此处' : version.exists ? '采用整份' : '采用删除'}</button></div>
        <pre>{!version.exists ? '此版本已删除文件' : text ?? '二进制或大文件'}</pre></section>
    })}</div>
    <div className="merge-result-head"><strong>合并结果</strong>{block && editable && <button onClick={() => replace(draft.slice(0, block.start) + block.ours + block.theirs + draft.slice(block.end))}>保留双方此处</button>}</div>
    {preview !== null && editable ? <textarea className="merge-result" aria-label="编辑合并结果" value={preview} onChange={e => {
      const crlf = data.content?.includes('\r\n')
      replace(crlf ? e.target.value.replace(/\r?\n/g, '\r\n') : e.target.value)
    }} /> : <div className="merge-placeholder">{choice === 'edited' ? '请选择上方要保留的版本' : data[choice].exists ? '保存后采用所选文件' : '保存后删除此文件'}</div>}
    {error && <p className="scm-error" role="alert">{error}</p>}
    <footer><span>{choice === 'edited' && chunks.length ? `剩余 ${chunks.length} 处冲突` : '保存后将更新暂存区'}</span>
      <button className="merge-save" disabled={saving || (choice === 'edited' && (!editable || chunks.length > 0))} onClick={() => void save()}>{saving ? '正在保存…' : '保存并标记已解决'}</button></footer>
  </div>
}
