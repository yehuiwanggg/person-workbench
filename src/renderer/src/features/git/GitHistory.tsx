import { Fragment, useEffect, useRef, useState } from 'react'
import { commitTimeText } from '../../../../shared/commit-time'

export function gitRequest<T>(path: string, action: string, extra: Record<string, unknown> = {}) {
  return window.personWorkbench.devWorkbench.request<T>('/git/source-control', 'POST', { path, action, ...extra })
}

type Line = { n: number; text: string }
type Row = { left?: Line; right?: Line; changed?: boolean; note?: string }

function diffRows(patch: string): Row[] {
  const rows: Row[] = []
  let left = 0, right = 0, hunk = false
  let removed: Line[] = [], added: Line[] = []
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ left: removed[i], right: added[i], changed: true })
    removed = []; added = []
  }
  for (const line of patch.split('\n')) {
    const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (range) {
      flush(); hunk = true; left = Number(range[1]); right = Number(range[2])
      rows.push({ note: line }); continue
    }
    if (!hunk) continue
    if (line.startsWith('-')) removed.push({ n: left++, text: line.slice(1) })
    else if (line.startsWith('+')) added.push({ n: right++, text: line.slice(1) })
    else if (line.startsWith(' ')) {
      flush()
      rows.push({ left: { n: left++, text: line.slice(1) }, right: { n: right++, text: line.slice(1) } })
    } else if (line) { flush(); rows.push({ note: line }) }
  }
  flush()
  return rows.length ? rows : [{ note: patch || '无文本差异' }]
}

function lineContent(text: string, other?: string) {
  if (other !== undefined && text !== other) {
    let first = 0, last = text.length, end = other.length
    while (first < last && first < end && text[first] === other[first]) first++
    while (last > first && end > first && text[last - 1] === other[end - 1]) { last--; end-- }
    return <>{text.slice(0,first)}<mark>{text.slice(first,last)}</mark>{text.slice(last)}</>
  }
  return text
}

export type DiffMode = 'split' | 'unified'

export function DiffView({ text, left, right, mode = 'split', wrap = false }: {
  text: string; left: string; right: string; mode?: DiffMode; wrap?: boolean
}) {
  const rows = diffRows(text)
  const className = `scm-diff ${mode === 'split' ? 'split-diff' : 'unified-diff'}${wrap ? '' : ' is-nowrap'}`
  const leftColumn = useRef<HTMLDivElement>(null)
  const rightColumn = useRef<HTMLDivElement>(null)
  const syncing = useRef(false)
  const syncScroll = (from: HTMLDivElement | null, to: HTMLDivElement | null): void => {
    if (!from || !to || syncing.current) return
    syncing.current = true
    to.scrollTop = from.scrollTop
    to.scrollLeft = from.scrollLeft
    // 两列互相触发 scroll 时用一帧的锁避免来回抖动。
    requestAnimationFrame(() => { syncing.current = false })
  }
  if (mode === 'unified') {
    return <div className={className} data-mode="unified">
      {rows.map((row, i) => row.note ? <div key={i} className="git-range">{row.note}</div>
        : row.changed ? <Fragment key={i}>
          {row.left ? <div className="git-line removed"><i>{row.left.n}</i><code>{row.left.text}</code></div> : null}
          {row.right ? <div className="git-line added"><i>{row.right.n}</i><code>{row.right.text}</code></div> : null}
        </Fragment> : <div key={i} className="git-line"><i>{row.right?.n ?? row.left?.n}</i><code>{row.left?.text ?? row.right?.text ?? ''}</code></div>)}
    </div>
  }
  if (mode === 'split' && !wrap) {
    return <div className={className} data-mode="split">
      <div className="git-diff-head"><span>{left}</span><span>{right}</span></div>
      <div className="git-split-cols">
        <div className="git-split-col" ref={leftColumn} onScroll={() => syncScroll(leftColumn.current, rightColumn.current)}>
          {rows.map((row, i) => row.note ? <div key={i} className="git-range">{row.note}</div> :
            <div key={i} className={`git-cell left${row.changed && row.left ? ' changed' : ''}`}><i>{row.left?.n}</i>
              <code>{lineContent(row.left?.text ?? '', row.changed ? row.right?.text : undefined)}</code></div>)}
        </div>
        <div className="git-split-col" ref={rightColumn} onScroll={() => syncScroll(rightColumn.current, leftColumn.current)}>
          {rows.map((row, i) => row.note ? <div key={i} className="git-range">{row.note}</div> :
            <div key={i} className={`git-cell right${row.changed && row.right ? ' changed' : ''}`}><i>{row.right?.n}</i>
              <code>{lineContent(row.right?.text ?? '', row.changed ? row.left?.text : undefined)}</code></div>)}
        </div>
      </div>
    </div>
  }
  return <div className={className} data-mode="split">
    <div className="git-diff-head"><span>{left}</span><span>{right}</span></div>
    {rows.map((row, i) => row.note ?
      <div key={i} className="git-range">{row.note}</div> :
      <Fragment key={i}>
        <div className={`git-cell left${row.changed && row.left ? ' changed' : ''}`}><i>{row.left?.n}</i>
          <code>{lineContent(row.left?.text ?? '',row.changed ? row.right?.text : undefined)}</code></div>
        <div className={`git-cell right${row.changed && row.right ? ' changed' : ''}`}><i>{row.right?.n}</i>
          <code>{lineContent(row.right?.text ?? '',row.changed ? row.left?.text : undefined)}</code></div>
      </Fragment>)}
  </div>
}

// 旧名字保留给历史调用方；新代码使用 DiffView，便于同时支持分栏/统一视图。
export const SplitDiff = DiffView

interface Commit { id: string; parents: string[]; title: string; author: string; date: string; refs: string }
export interface Revision { id: string; file: string }
const colors = ['#357fbc', '#c77b38', '#7c66ad', '#378875', '#ba6274']
function graph(commits: Commit[]) {
  const lanes: string[] = []
  return commits.map(commit => {
    const before = [...lanes]
    let here = lanes.indexOf(commit.id)
    if (here < 0) { here = lanes.length; lanes.push(commit.id) }
    lanes.splice(here, 1)
    const newParents = commit.parents.filter(id => !lanes.includes(id))
    lanes.splice(here, 0, ...newParents)
    const x = (lane: number) => lane * 12 + 9
    const paths = before.filter(id => id !== commit.id).map(id => ({ a: before.indexOf(id), b: lanes.indexOf(id), start: 0 }))
    paths.push(...commit.parents.map(id => ({ a: here, b: lanes.indexOf(id), start: 14 })))
    return <svg aria-hidden="true" width={x(Math.max(before.length, lanes.length, here + 1))} height="28">
      {before.includes(commit.id) && <path d={`M${x(here)} 0v14`} stroke={colors[here % colors.length]} />}
      {paths.map((p,i) => <path key={i} fill="none" strokeWidth="1.6" stroke={colors[p.b % colors.length]}
        d={`M${x(p.a)} ${p.start} C${x(p.a)} 23 ${x(p.b)} 18 ${x(p.b)} 28`} />)}
      <circle cx={x(here)} cy="14" r="4" fill={colors[here % colors.length]} /></svg>
  })
}

export function GitHistory({path, file, version, open}: {
  path: string; file?: string; version: number; open: (revision: Revision) => void
}) {
  const [tab, setTab] = useState('graph')
  const [commits, setCommits] = useState<Commit[]>([])
  const [selected, setSelected] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const historyFile = tab === 'file' ? file : undefined
  const contextRef = useRef('')
  const loadedRef = useRef(0)
  useEffect(() => {
    let live = true
    const context = `${path}|${tab}|${historyFile ?? ''}`
    const reset = contextRef.current !== context
    // 切换仓库/页签才清空列表；版本刷新保持现有列表和选中，避免提交图闪一下或滚回顶部。
    if (reset) {
      contextRef.current = context
      loadedRef.current = 0
      setSelected(''); setFiles([]); setCommits([])
    }
    setError('')
    gitRequest<{ commits: Commit[]; hasMore?: boolean }>(path,'history',{
      tab,
      file: historyFile,
      limit: Math.max(100, loadedRef.current),
    }).then(r => {
      if (!live) return
      setCommits(r.commits)
      loadedRef.current = r.commits.length
      setHasMore(r.hasMore ?? r.commits.length >= 100)
      // 刷新后原选中提交仍存在就保留详情；被 rebase/amend 掉才退回列表。
      setSelected(current => (current && r.commits.some(commit => commit.id === current) ? current : ''))
    }, e => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [path, tab, historyFile, version])
  async function loadMore() {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    try {
      const result = await gitRequest<{ commits: Commit[]; hasMore?: boolean }>(path, 'history', {
        tab, file: historyFile, skip: commits.length, limit: 100,
      })
      setCommits(current => {
        const next = [...current, ...result.commits]
        loadedRef.current = next.length
        return next
      })
      setHasMore(result.hasMore ?? result.commits.length >= 100)
    } catch (reason) {
      setError(String(reason))
    } finally {
      setLoadingMore(false)
    }
  }
  useEffect(() => {
    let live = true
    setFiles([])
    if (selected) gitRequest<{files:string[]}>(path,'commit-files',{id:selected}).then(r => {
      if (live) setFiles(r.files)
    }, e => { if (live) setError(String(e)) })
    return () => { live = false }
  }, [selected,path])
  const rails = tab === 'graph' ? graph(commits) : []
  return <section className="git-history-pane">
    <nav>{[['graph','提交图'],['log','提交历史'],['file','文件历史']].map(([id,title]) =>
      <button key={id} aria-pressed={tab === id} disabled={id==='file' && !file} onClick={() => setTab(id)}>{title}</button>)}</nav>
    {error && <div role="alert">{error}</div>}
    <div className="git-history-content"><div className="git-commits">
      <div className="git-columns"><span>提交信息</span><span>作者</span><span>时间</span><span>提交哈希</span></div>
      {!commits.length && <small>暂无提交记录</small>}
      {commits.map((c,i) => {
        const time = commitTimeText(c.date)
        return <button key={c.id} className={'git-commit-row '+(selected === c.id ? 'current' : '')} title={c.title+' · '+time.full}
          onClick={() => setSelected(selected === c.id ? '' : c.id)}>
          <span>{rails[i]}<em>{c.title}</em>{c.refs && <small>{c.refs}</small>}</span><span>{c.author}</span>
          <span className="git-commit-time" title={time.full}>{time.text}</span><code>{c.id.slice(0,8)}</code></button>
      })}
      {hasMore && <button className="git-more" type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? '正在加载…' : '加载更多'}</button>}
    </div>{selected && <div className="git-detail"><strong>{selected.slice(0,8)} · 更改文件</strong>
      {files.map(f => <button key={f} onClick={() => open({id:selected,file:f})}>{f}</button>)}</div>}</div>
  </section>
}
