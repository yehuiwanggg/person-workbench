import { DiffView, GitHistory, type DiffMode, gitRequest as request, type Revision } from './GitHistory'
import { GitLibrary, type References, type Section } from './GitLibrary'
import { MergeEditor } from './MergeEditor'
import './source-control.css'
import { useEffect, useRef, useState } from 'react'

interface Change { path: string; index: string; worktree: string }
interface Repository {
  isRepo: boolean
  root?: string
  branch?: string
  remote?: string
  remoteName?: string
  files: Change[]
  upstream?: string; ahead?: number | null; behind?: number | null
}
type Action = 'commit' | 'push' | 'pull'
type Selection = { file: Change; staged: boolean }
type Operation = { action: Action; state: 'running' | 'success' | 'error'; message: string }
const actions = { commit: '提交', push: '推送', pull: '拉取' }
const labels: Record<string, string> = { M: '修改', A: '新增', D: '删除', U: '冲突', '?': '未跟踪', T: '类型变化' }
const conflicts = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function GitDialog({ path, paths, onPath, onClose }: {
  path: string; paths: string[]; onPath: (path: string) => void; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [repo, setRepo] = useState<Repository | null>(null)
  const [selection, select] = useState<Selection | null>(null)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const [refs, setRefs] = useState<References | null>(null)
  const [section, setSection] = useState<Section>('')
  const [revision, setRevision] = useState<Revision | null>(null)
  const [version, setVersion] = useState(0)
  const [missing, setMissing] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [diffMode, setDiffMode] = useState<DiffMode>('split')
  const [wrapDiff, setWrapDiff] = useState(true)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const fileKey = (file: Change, staged: boolean): string => `${staged ? '1' : '0'}|${file.path}`

  const dirty = useRef(false)
  const onDraft = (value: boolean) => { dirty.current = value }
  const mayLeave = () => !dirty.current || window.confirm('放弃尚未保存的合并结果？')
  function close() { if (mayLeave()) onClose() }

  async function refresh(history = true) {
    const state = await request<Repository>(path, 'status')
    const references = state.isRepo ? await request<References>(path, 'references') : null
    setRepo(state); setRefs(references)
    // 只有显式刷新和操作完成才重载提交图；窗口聚焦时静默同步工作区，避免打断查看。
    if (history) setVersion(v => v + 1)
    setMissing(false)
    // 刷新时保留当前文件；只有文件确实消失时才回退，避免暂存/自动刷新把选中打回第一行。
    select(current => {
      if (current) {
        const same = state.files.find(file => file.path === current.file.path && (current.staged ? file.worktree === ' ' : file.worktree !== ' '))
        // 文件没变就保留原对象，diff effect 不会因为一次静默刷新重新拉取并闪一下。
        if (same) return current
      }
      const first = state.files.find(file => conflicts.has(file.index + file.worktree)) ?? state.files[0]
      return first ? { file: first, staged: first.worktree === ' ' } : null
    })
  }
  async function perform(task: () => Promise<void>) {
    if (!mayLeave()) return false
    setBusy(true)
    setError('')
    try { await task(); return true } catch (reason) {
      const detail = messageOf(reason)
      setError(detail)
      if (detail.includes('未检测到 Git')) setMissing(true)
      return false
    } finally { setBusy(false) }
  }
  useEffect(() => {
    const node = dialog.current!
    setChecked(new Set())
    node.showModal()
    // 首次打开时 busy=true，选择器还是 disabled，浏览器会把焦点落到关闭按钮上，
    // 出现一圈只属于“打开”的焦点框。把焦点先放在对话框本身，Tab 再进工具栏。
    node.focus()
    void perform(refresh)
    return () => node.close()
    // perform/refresh 每次渲染都会重建，放进依赖会在弹窗打开期间反复重载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  useEffect(() => {
    // 回到窗口时只静默同步工作区，不重载提交图；查看历史/提交详情期间不再走 10 秒轮询。
    const tick = (): void => {
      if (busy || dirty.current) return
      // 静默刷新不经过 perform，避免聚焦时按钮短暂进入 busy 状态。
      void refresh(false).catch(reason => setError(messageOf(reason)))
    }
    window.addEventListener('focus', tick)
    return () => { window.removeEventListener('focus', tick) }
    // refresh 刻意不放进依赖：它每次渲染都会重建，绑定新监听会抖动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, path])

  useEffect(() => {
    // 刷新后丢掉已经不存在的勾选，避免批量操作把旧路径当成新文件。
    setChecked(current => {
      if (current.size === 0 || !repo) return current
      const valid = new Set<string>()
      for (const key of current) {
        const split = key.indexOf('|')
        const staged = key.slice(0, split) === '1'
        const filePath = key.slice(split + 1)
        if (repo.files.some(file => file.path === filePath && (staged ? file.worktree === ' ' : file.worktree !== ' '))) valid.add(key)
      }
      return valid.size === current.size ? current : valid
    })
  }, [repo])

  useEffect(() => {
    if (!revision && (!selection || conflicts.has(selection.file.index + selection.file.worktree))) return
    let current = true
    const detail = revision ?? { file: selection!.file.path, staged: selection!.staged, untracked: selection!.file.index === '?' }
    setPreview('正在读取差异…')
    void request<{ text: string; truncated: boolean }>(path, revision ? 'commit-diff' : 'diff', { ...detail }).then(result => {
      if (current) setPreview((result.text || '无文本差异') + (result.truncated ? '\n… 差异预览已截断' : ''))
    }, reason => { if (current) setPreview(messageOf(reason)) })
    return () => { current = false }
  }, [path, selection, revision])

  function remoteAction(action: 'push' | 'pull') {
    return window.personWorkbench.devWorkbench.request<{ ok: boolean; detail?: string; output?: string }>(
      '/git/action', 'POST', { path, action },
    ).then(result => {
      if (!result?.ok) throw new Error(result?.detail || result?.output || `${actions[action]}失败`)
      return result.detail || `${actions[action]}完成`
    })
  }
  async function runAction(action: Action, task: () => Promise<string>) {
    if (!mayLeave()) return
    setBusy(true)
    setError('')
    setOperation({ action, state: 'running', message: `正在${actions[action]}…` })
    try {
      const message = await task()
      setOperation({ action, state: 'success', message })
      await refresh()
    } catch (reason) {
      const detail = messageOf(reason)
      setError(detail)
      setOperation({ action, state: 'error', message: detail })
      if (detail.includes('未检测到 Git')) setMissing(true)
    } finally {
      setBusy(false)
    }
  }
  function commitChange() {
    const text = message.trim()
    if (!text) { setError('请填写提交说明'); return }
    if (repo?.files.some(file => conflicts.has(file.index + file.worktree))) { setError('请先解决合并冲突'); return }
    void runAction('commit', async () => {
      const result = await request<{ ok: boolean; hash?: string }>(path, 'commit', { message: text, amend })
      setMessage('')
      setAmend(false)
      return result.hash ? `已提交 ${result.hash}` : '已提交'
    })
  }
  function refreshRemote(action: 'push' | 'pull') {
    void runAction(action, () => remoteAction(action))
  }
  function mutate(action: string, extra = {}) {
    return perform(async () => { await request(path, action, extra); await refresh() })
  }
  function toggleChecked(file: Change, staged: boolean) {
    const key = fileKey(file, staged)
    setChecked(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  async function applyChecked(mode: 'stage' | 'unstage') {
    const entries = [...checked].map(key => {
      const split = key.indexOf('|')
      const staged = key.slice(0, split) === '1'
      const filePath = key.slice(split + 1)
      return { staged, path: filePath }
    }).filter(item => (mode === 'stage' ? !item.staged : item.staged))
    if (entries.length === 0) return
    const ok = await perform(async () => {
      await request(path, mode === 'stage' ? 'stage-group' : 'unstage-group', { files: entries.map(item => item.path) })
      setChecked(new Set())
      await refresh()
    })
    if (!ok) setChecked(new Set())
  }
  function group(title: string, files: Change[], staged: boolean, conflict = false) {
    return <details open className="scm-group"><summary>{title} <small>{files.length}</small>{conflict && files.length > 0 ? <button className="scm-merge-abort" type="button" disabled={busy} title="中止当前合并，回到合并前状态" onClick={event => {
        event.preventDefault()
        if (window.confirm('中止当前合并？已解决的内容会丢失。')) void mutate('merge-abort')
      }}>中止合并</button> : null}{!conflict && files.length > 0 && <button className="git-all" type="button" disabled={busy} title={staged ? '全部取消暂存' : '暂存全部更改'} onClick={event => {
        event.preventDefault()
        void mutate(staged ? 'unstage-group' : 'stage-group', { files: files.map(item => item.path) })
      }}>{staged ? '−' : '+'}</button>}</summary>
      {files.map(file => {
        const code = conflict ? 'U' : staged ? file.index : file.worktree
        return <div key={file.path} className={'scm-row' + (selection?.file.path === file.path && selection.staged === staged ? ' selected' : '')}>
          {!conflict && <input type="checkbox" className="scm-pick" checked={checked.has(fileKey(file, staged))} disabled={busy} aria-label={`选择 ${file.path}`} onChange={() => toggleChecked(file, staged)} />}
          <button type="button" className="scm-file" onClick={() => { if (mayLeave()) { setRevision(null); select({ file, staged }) } }} title={file.path}>
            <b data-code={code} title={labels[code] || code}>{code}</b><span>{file.path.split('/').pop()}</span><small>{file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : ''}</small>
          </button>
          {!conflict && <button className="scm-stage" title={staged ? '取消暂存' : '暂存更改'} aria-label={(staged ? '取消暂存 ' : '暂存 ') + file.path}
            disabled={busy} onClick={() => mutate(staged ? 'unstage' : 'stage', { file: file.path })}>{staged ? '−' : '+'}</button>}
        </div>
      })}
    </details>
  }
  const files = repo?.files ?? []
  const checkedStaged = [...checked].filter(key => key.startsWith('1|')).length
  const checkedWorktree = checked.size - checkedStaged
  const normal = files.filter(f => !conflicts.has(f.index + f.worktree))
  const conflicted = files.filter(f => conflicts.has(f.index + f.worktree))
  return <dialog ref={dialog} className="scm-dialog" tabIndex={-1} aria-labelledby="scm-title" onCancel={event => { event.preventDefault(); close() }}>
    <header><span className="scm-symbol" aria-hidden="true">⑂</span><strong id="scm-title">源代码管理</strong>
      <select aria-label="选择仓库" value={path} disabled={busy} onChange={e => { if (mayLeave()) onPath(e.target.value) }}>
        {[...new Set([path,...paths])].map(p => <option key={p} value={p} title={p}>{p.split(/[\\/]/).filter(Boolean).pop()}</option>)}</select>
      <button className="scm-close" onClick={close} aria-label="关闭 Git 源代码管理">×</button></header>
    <div className="scm-toolbar"><button className="scm-branch" disabled={!repo?.isRepo} onClick={() => setSection(section==='branches'?'':'branches')}>{'⑂\u3000'}{repo?.branch || '仓库'}{'\u3000⌄'}</button>
      <button disabled={!repo?.isRepo} onClick={() => setSection('remotes')}>{repo?.remote ? repo.remoteName : '远端'}</button>
      <small className="scm-remote-label" title={repo?.upstream || '未配置跟踪分支'}>{repo?.upstream ? `↓ ${repo.behind}\u3000↑ ${repo.ahead}` : '未跟踪'}</small>
      <button disabled={busy} onClick={() => void perform(refresh)}>刷新</button>
      {repo?.isRepo && <><button disabled={busy || !refs?.remotes.length} onClick={() => void mutate('fetch')}>获取</button>
        <button title="拉取当前分支" disabled={busy} onClick={() => refreshRemote('pull')}>↓ 拉取</button>
        <button title="推送当前分支" disabled={busy} onClick={() => refreshRemote('push')}>↑ 推送</button></>}
    </div>
    {operation && <div className={`scm-operation ${operation.state}`} role="status">
      {operation.state === 'running' ? <span className="scm-spinner" aria-hidden="true" /> : null}
      {operation.message}
    </div>}
    {error && <p className="scm-error" role="alert">{error}</p>}
    {missing ? <section className="scm-empty"><strong>未检测到 Git</strong><div>
      <button onClick={() => window.open('https://git-scm.com/download/win', '_blank', 'noopener,noreferrer')}>安装 Git</button>
      <button disabled={busy} onClick={() => void perform(async () => { setMissing(false); await refresh() })}>重新检测</button></div></section>
    : repo?.isRepo ? <div className="scm-body"><aside>
      <div className="git-change-list"><textarea aria-label="提交说明" placeholder="提交说明" value={message} onChange={e => setMessage(e.target.value)} />
      <button className="scm-commit" title="提交已暂存的更改" disabled={busy || conflicted.length > 0 || !message.trim()} onClick={commitChange}>{busy && operation?.action === 'commit' ? '提交中…' : '✓　提交'}</button>
      <label className="scm-amend"><input type="checkbox" checked={amend} disabled={busy} onChange={event => setAmend(event.target.checked)} />修正上次提交</label>
      {checked.size > 0 && <div className="scm-batch">
        <span>已选 {checked.size}</span>
        {checkedWorktree > 0 && <button type="button" disabled={busy} onClick={() => void applyChecked('stage')}>暂存所选</button>}
        {checkedStaged > 0 && <button type="button" disabled={busy} onClick={() => void applyChecked('unstage')}>取消暂存所选</button>}
        <button type="button" disabled={busy} onClick={() => setChecked(new Set())}>清除</button>
      </div>}
      {conflicted.length > 0 && group('合并冲突', conflicted, false, true)}
      {group('暂存的更改', normal.filter(f => f.index !== ' ' && f.index !== '?'), true)}
      {group('更改', normal.filter(f => f.worktree !== ' '), false)}
      </div><GitLibrary refs={refs} branch={repo.branch} section={section} busy={busy} setSection={setSection} mutate={mutate} />
    </aside><div className="git-main"><section className="scm-preview" aria-label="文件差异">
      <div className="git-editor-tab"><span>{revision?.file.split('/').pop() || selection?.file.path.split('/').pop() || '工作区'} <small>{revision?.id.slice(0,8) || (selection?.staged ? selection.file.index : selection?.file.worktree)}</small></span>
        {!revision && selection && !conflicts.has(selection.file.index + selection.file.worktree) ? <div className="git-diff-tools">
          <button type="button" className={diffMode === 'split' ? 'is-active' : ''} onClick={() => setDiffMode('split')}>分栏</button>
          <button type="button" className={diffMode === 'unified' ? 'is-active' : ''} onClick={() => setDiffMode('unified')}>统一</button>
          <label><input type="checkbox" checked={wrapDiff} onChange={event => setWrapDiff(event.target.checked)} />换行</label>
        </div> : null}
        {revision ? <div className="git-diff-tools">
          <button type="button" className={diffMode === 'split' ? 'is-active' : ''} onClick={() => setDiffMode('split')}>分栏</button>
          <button type="button" className={diffMode === 'unified' ? 'is-active' : ''} onClick={() => setDiffMode('unified')}>统一</button>
          <label><input type="checkbox" checked={wrapDiff} onChange={event => setWrapDiff(event.target.checked)} />换行</label>
        </div> : null}
      </div>
      <h3>{revision?.file || selection?.file.path || repo.root}</h3>
      {!revision && selection && conflicts.has(selection.file.index + selection.file.worktree) ?
        <MergeEditor key={selection.file.path} path={path} file={selection.file.path} onDraft={onDraft} onDone={refresh} />
      : revision || selection ? <DiffView text={preview} left={revision ? '父提交' : selection?.staged ? 'HEAD' : '索引'} right={revision ? revision.id.slice(0,8) : selection?.staged ? '索引' : '工作区'} mode={diffMode} wrap={wrapDiff} /> : <div className="scm-clean"><b>✓</b><strong>工作区干净</strong></div>}
    </section><GitHistory path={path} version={version} file={selection?.file.path} open={r => { if (mayLeave()) setRevision(r) }} /></div></div>

    : <section className="scm-empty">{repo ? <><p>当前目录尚未建立 Git 仓库</p><button disabled={busy} onClick={() => mutate('init')}>初始化仓库</button></> : busy ? '正在读取仓库…' : null}</section>}
    <div className="git-statusbar"><span>{'⑂\u3000'}{repo?.branch || '仓库'}</span><span>{repo?.upstream || ''}</span><span>{repo?.root || path}</span></div>
  </dialog>
}
