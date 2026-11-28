import { GitHistory, SplitDiff, gitRequest as request, type Revision } from './GitHistory'
import { GitLibrary, type References, type Section } from './GitLibrary'
import { MergeEditor } from './MergeEditor'
import './source-control.css'
import { useCallback, useEffect, useRef, useState } from 'react'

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
const actions = { commit: '提交', push: '推送', pull: '拉取' }
const labels: Record<string, string> = { M: '修改', A: '新增', D: '删除', U: '冲突', '?': '未跟踪', T: '类型变化' }
const conflicts = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function GitDialog({ path, paths, onPath, onClose, onReviewDsh, onAskDsh }: {
  path: string; paths: string[]; onPath: (path: string) => void
  onReviewDsh: () => void; onClose: () => void; onAskDsh: (text: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [repo, setRepo] = useState<Repository | null>(null)
  const [selection, select] = useState<Selection | null>(null)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [refs, setRefs] = useState<References | null>(null)
  const [section, setSection] = useState<Section>('')
  const [revision, setRevision] = useState<Revision | null>(null)
  const [version, setVersion] = useState(0)
  const [draftReady, setDraftReady] = useState(false)
  const [missing, setMissing] = useState(false)
  const [pending, setPending] = useState<Action | null>(null)

  const dirty = useRef(false)
  const onDraft = useCallback((value: boolean) => { dirty.current = value }, [])
  const mayLeave = () => !dirty.current || window.confirm('放弃尚未保存的合并结果？')
  function close() { if (mayLeave()) onClose() }

  async function refresh() {
    const state = await request<Repository>(path, 'status')
    const references = state.isRepo ? await request<References>(path, 'references') : null
    setRepo(state); setRefs(references)
    setRevision(null); setVersion(v => v + 1)
    setMissing(false)
    const first = state.files.find(f => conflicts.has(f.index + f.worktree)) ?? state.files[0]
    select(first ? { file: first, staged: first.worktree === ' ' } : null)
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
    node.showModal()
    // 首次打开时 busy=true，选择器还是 disabled，浏览器会把焦点落到关闭按钮上，
    // 出现一圈只属于“打开”的焦点框。把焦点先放在对话框本身，Tab 再进工具栏。
    node.focus()
    void perform(refresh)
    return () => node.close()
  }, [path])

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

  function handoff(text: string) {
    onAskDsh(text)
    setDraftReady(true)
  }
  async function ask(action: Action) {
    const env = await window.personWorkbench.environment.getState(path, true)
    const tool = env.resolved?.git ?? env.toolchains.find(item => item.kind === 'git')
    if (!tool) { setMissing(true); setPending(action); return }
    const dir = tool.path.replace(/[\\/]+$/, '')
    const executable = /git\.exe$/i.test(dir) ? dir : /[\\/](bin|cmd)$/i.test(dir) ? dir + '\\git.exe' : dir + '\\bin\\git.exe'
    const fresh = await request<Repository>(path, 'status')
    if (fresh.files.some(f => conflicts.has(f.index + f.worktree)) && action === 'commit') throw new Error('请先解决合并冲突')
    if (!fresh.isRepo) throw new Error('请先初始化仓库')
    const instructions = {
      commit: '检查 status 和差异。如有暂存内容，只提交暂存区；否则先确认文件范围。' + (message.trim() ? '提交说明：' + message.trim() : '生成简洁的中文提交说明。'),
      push: '检查分支和远端后推送当前分支；遇到分叉或鉴权失败时停止，不要强推。',
      pull: '检查工作区后快进拉取当前分支；有本地修改、冲突或分叉时停止并说明。',
    }
    handoff(`请处理 Git ${actions[action]}。项目：${path}；仓库：${fresh.root}；分支：${fresh.branch}；远端：${fresh.remote || '未配置'}；Git：${executable}。${instructions[action]}`)
  }
  function mutate(action: string, extra = {}) {
    return perform(async () => { await request(path, action, extra); await refresh() })
  }
  function group(title: string, files: Change[], staged: boolean, conflict = false) {
    return <details open className="scm-group"><summary>{title} <small>{files.length}</small>{!conflict && files.length > 0 && <button className="git-all" type="button" disabled={busy} title={staged ? '全部取消暂存' : '暂存全部更改'} onClick={event => {
        event.preventDefault()
        void mutate(staged ? 'unstage-group' : 'stage-group', { files: files.map(item => item.path) })
      }}>{staged ? '−' : '+'}</button>}</summary>
      {files.map(file => {
        const code = conflict ? 'U' : staged ? file.index : file.worktree
        return <div key={file.path} className={'scm-row' + (selection?.file.path === file.path && selection.staged === staged ? ' selected' : '')}>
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
  const normal = files.filter(f => !conflicts.has(f.index + f.worktree))
  const conflicted = files.filter(f => conflicts.has(f.index + f.worktree))
  return <dialog ref={dialog} className="scm-dialog" tabIndex={-1} aria-labelledby="scm-title" onCancel={event => { event.preventDefault(); close() }}>
    <header><span className="scm-symbol" aria-hidden="true">⑂</span><strong id="scm-title">源代码管理</strong>
      <select aria-label="选择仓库" value={path} disabled={busy} onChange={e => { if (mayLeave()) onPath(e.target.value) }}>
        {[...new Set([path,...paths])].map(p => <option key={p} value={p} title={p}>{p.split(/[\\/]/).filter(Boolean).pop()}</option>)}</select>
      <button className="scm-close" onClick={close} aria-label="关闭 Git 源代码管理">×</button></header>
    <div className="scm-toolbar"><button className="scm-branch" disabled={!repo?.isRepo} onClick={() => setSection(section==='branches'?'':'branches')}>⑂　{repo?.branch || '仓库'}　⌄</button>
      <button disabled={!repo?.isRepo} onClick={() => setSection('remotes')}>{repo?.remote ? repo.remoteName : '远端'}</button>
      <small className="scm-remote-label" title={repo?.upstream || '未配置跟踪分支'}>{repo?.upstream ? `↓ ${repo.behind}　↑ ${repo.ahead}` : '未跟踪'}</small>
      <button disabled={busy} onClick={() => void perform(refresh)}>刷新</button>
      {repo?.isRepo && <><button disabled={busy || !refs?.remotes.length} onClick={() => void mutate('fetch')}>获取</button>
        <button title="交给 DSH" disabled={busy} onClick={() => void perform(() => ask('pull'))}>↓ 拉取</button>
        <button title="交给 DSH" disabled={busy} onClick={() => void perform(() => ask('push'))}>↑ 推送</button></>}
    </div>
    {draftReady && <div className="git-draft" role="status">已交给 DSH 预填，发送前可检查草稿。<button onClick={onReviewDsh}>查看 DSH 草稿</button></div>}
    {error && <p className="scm-error" role="alert">{error}</p>}
    {missing ? <section className="scm-empty"><strong>未检测到 Git</strong><div>
      <button onClick={() => handoff('请在 Windows 安装 Git for Windows，并检查 git --version 和可执行文件路径。')}>交给 DSH 安装</button>
      <button onClick={() => window.open('https://git-scm.com/download/win', '_blank', 'noopener,noreferrer')}>自己安装</button>
      <button disabled={busy} onClick={() => void perform(pending ? () => ask(pending) : refresh)}>重新检测</button></div></section>
    : repo?.isRepo ? <div className="scm-body"><aside>
      <div className="git-change-list"><textarea aria-label="提交说明" placeholder="提交说明" value={message} onChange={e => setMessage(e.target.value)} />
      <button className="scm-commit" title="交给 DSH" disabled={busy || conflicted.length > 0} onClick={() => void perform(() => ask('commit'))}>✓　提交</button>
      {conflicted.length > 0 && group('合并冲突', conflicted, false, true)}
      {group('暂存的更改', normal.filter(f => f.index !== ' ' && f.index !== '?'), true)}
      {group('更改', normal.filter(f => f.worktree !== ' '), false)}
      </div><GitLibrary refs={refs} branch={repo.branch} section={section} busy={busy} setSection={setSection} mutate={mutate} />
    </aside><div className="git-main"><section className="scm-preview" aria-label="文件差异">
      <div className="git-editor-tab">{revision?.file.split('/').pop() || selection?.file.path.split('/').pop() || '工作区'} <small>{revision?.id.slice(0,8) || (selection?.staged ? selection.file.index : selection?.file.worktree)}</small></div>
      <h3>{revision?.file || selection?.file.path || repo.root}</h3>
      {!revision && selection && conflicts.has(selection.file.index + selection.file.worktree) ?
        <MergeEditor key={selection.file.path} path={path} file={selection.file.path} onDraft={onDraft} onDone={refresh} />
      : revision || selection ? <SplitDiff text={preview} left={revision ? '父提交' : selection?.staged ? 'HEAD' : '索引'} right={revision ? revision.id.slice(0,8) : selection?.staged ? '索引' : '工作区'} /> : <div className="scm-clean"><b>✓</b><strong>工作区干净</strong></div>}
    </section><GitHistory path={path} version={version} file={selection?.file.path} open={r => { if (mayLeave()) setRevision(r) }} /></div></div>

    : <section className="scm-empty">{repo ? <><p>当前目录尚未建立 Git 仓库</p><button disabled={busy} onClick={() => mutate('init')}>初始化仓库</button></> : busy ? '正在读取仓库…' : null}</section>}
    <div className="git-statusbar"><span>⑂　{repo?.branch || '仓库'}</span><span>{repo?.upstream || ''}</span><span>{repo?.root || path}</span></div>
  </dialog>
}
