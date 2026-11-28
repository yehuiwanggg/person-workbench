import { useEffect, useState } from 'react'

interface Version { exists: boolean; text: string | null }
interface Conflict { base: Version; ours: Version; theirs: Version; content: string | null; version: string }
type Choice = 'ours' | 'theirs' | 'edited'

function blocks(text: string) {
  // Git's merge, diff3 and zdiff3 styles. Preserve all text outside the selected block.
  const pattern = /^(<{7,})(?: [^\r\n]*)?\r?\n([\s\S]*?)^={7,}\r?\n([\s\S]*?)^>{7,}(?: [^\r\n]*)?(?:\r?\n|$)/gm
  return Array.from(text.matchAll(pattern), match => {
    const parts = match[2].split(/^\|{7,}(?: [^\r\n]*)?\r?\n/m)
    return {
      start: match.index!, end: match.index! + match[0].length,
      // diff3/zdiff3 的 ||||||| 段就是共同祖先；有这个段时它才是真正的 3-way 依据。
      ours: parts[0], base: parts.length > 1 ? parts.slice(1).join('') : null, theirs: match[3],
    }
  })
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
  function acceptBase() {
    if (!data || !editable || !block || block.base === null) return
    replace(draft.slice(0, block.start) + block.base + draft.slice(block.end))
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
    <div className="merge-sources">{(['base', 'ours', 'theirs'] as const).map(side => {
      // 旧宿主可能还没热更出 base；缺字段时按空版本渲染，避免整个应用被一个 undefined 打崩。
      const version = data[side] ?? { exists: false, text: null }
      const text = block && editable ? (side === 'base' ? block.base : block[side]) : version.text
      const label = side === 'base' ? '共同祖先' : side === 'ours' ? '当前版本' : '传入版本'
      return <section key={side} className={'merge-source ' + side}><div><strong>{label}</strong>
        {side === 'base' ? (block && editable && block.base !== null ?
          <button disabled={saving} onClick={acceptBase}>采用基准</button> : null) :
          <button disabled={saving} onClick={() => accept(side)}>{block && editable ? '采用此处' : version.exists ? '采用整份' : '采用删除'}</button>}</div>
        <pre>{!version.exists ? (side === 'base' ? '此冲突没有共同祖先' : '此版本已删除文件') : text ?? '二进制或大文件'}</pre></section>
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
