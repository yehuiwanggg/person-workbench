import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoProjectSummary, VideoWorkbenchTab } from '../../../../shared/video'
import { ModelsView } from './ModelsView'
import { StoryboardView } from './StoryboardView'
import { TemplatesView } from './TemplatesView'
import { TimelineView } from './TimelineView'
import { WorkflowView } from './WorkflowView'
import { useVideoWorkbench } from './useVideoWorkbench'
import { formatClock, providerIsReady } from './video-ui'
import './video.css'
import './video-polish.css'

interface VideoWorkbenchPaneProps {
  /** 视频工作区：<项目>/video，数据文件直接放在该目录下。 */
  workspaceRoot: string | null
  active: boolean
  onHandoff: (text: string) => Promise<boolean>
  /** 当前打开的视频项目目录变化时回报给壳层，让右侧会话跟着切。 */
  onProjectChange?: (root: string) => void
  /** 视频项目被删除时回报，壳层据此清掉会话映射。 */
  onProjectDeleted?: (root: string) => void
}

const TABS: Array<{ id: VideoWorkbenchTab; label: string }> = [
  { id: 'workflow', label: '工作流' },
  { id: 'storyboard', label: '分镜' },
  { id: 'timeline', label: '成片' },
  { id: 'templates', label: '模板与任务' },
  { id: 'models', label: '模型' },
]

export function VideoWorkbenchPane({
  workspaceRoot, active, onHandoff, onProjectChange, onProjectDeleted,
}: VideoWorkbenchPaneProps): ReactElement | null {
  // 一个视频工作区可以有多条片子（projects/<id>/），页面内部记住当前打开哪一条。
  // 切换只换视频项目的数据源，不切右侧 DSH 会话——会话绑定是单独一步。
  const [projects, setProjects] = useState<VideoProjectSummary[]>([])
  const [projectRoot, setProjectRoot] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [creatingBusy, setCreatingBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const controller = useVideoWorkbench(projectRoot, active)
  const { state, loading, error, notice, busy, exportProgress, inspectProgress, pipelineProgress, refresh, run, setNotice, clearError } = controller
  const [tab, setTab] = useState<VideoWorkbenchTab>('workflow')

  useEffect(() => {
    setTab('workflow')
  }, [projectRoot])

  // 项目一变就把目录回报给壳层：右侧会话要跟着换，Agent 的 cwd 才是当前这条片子。
  useEffect(() => {
    if (!projectRoot) return
    onProjectChange?.(projectRoot)
  }, [projectRoot, onProjectChange])

  // 列出工作区里的片子：旧布局（video/ 本身）和多项目（video/projects/<id>）都在内。
  useEffect(() => {
    if (!active || !workspaceRoot) {
      setProjects([])
      setProjectRoot(null)
      return
    }
    let cancelled = false
    void window.personWorkbench.video.listProjects({ workspaceRoot })
      .then((list) => {
        if (cancelled) return
        setProjects(list)
        setProjectRoot((current) => {
          if (current && list.some((item) => item.root === current)) return current
          // 默认打开最近更新的那条；一条都没有时退回工作区本身（打开即新建默认项目）。
          return list[0]?.root ?? workspaceRoot
        })
      })
      .catch(() => {
        if (cancelled) return
        setProjects([])
        setProjectRoot(workspaceRoot)
      })
    return () => { cancelled = true }
  }, [workspaceRoot, active])

  /**
   * 重新拉项目列表。
   *
   * 「刷新」原来只重新读当前项目：在别处（DSH 会话、另一半窗口）新建的片子要切一次页
   * 才会出现在下拉里。改成连同列表一起刷新。
   */
  const reloadProjects = async (): Promise<void> => {
    if (!workspaceRoot) return
    try {
      const list = await window.personWorkbench.video.listProjects({ workspaceRoot })
      setProjects(list)
      setProjectRoot((current) => (
        current && list.some((item) => item.root === current) ? current : list[0]?.root ?? workspaceRoot
      ))
    } catch {
      // 列表刷新失败不影响当前项目的内容。
    }
  }

  const reloadAll = async (): Promise<void> => {
    await Promise.all([refresh(), reloadProjects()])
  }

  const createProject = async (): Promise<void> => {
    if (!workspaceRoot || creatingBusy) return
    const name = draftName.trim()
    if (!name) return
    setCreatingBusy(true)
    try {
      const created = await window.personWorkbench.video.createProject({ workspaceRoot, name })
      const list = await window.personWorkbench.video.listProjects({ workspaceRoot })
      setProjects(list)
      setProjectRoot(created.root)
      onProjectChange?.(created.root)
      setCreating(false)
      setDraftName('')
      setNotice(`已新建视频项目：${name}`)
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '新建视频项目失败')
    } finally {
      setCreatingBusy(false)
    }
  }

  /** 删除当前这条片子：只有 projects/ 下的才允许，删除后回到列表里剩下的第一条。 */
  /** 改显示名：只动 project.json 里的 name，目录与会话绑定都不变。 */
  const renameProject = async (): Promise<void> => {
    if (!projectRoot || renameBusy) return
    const name = renameDraft.trim()
    if (!name) return
    setRenameBusy(true)
    try {
      const result = await window.personWorkbench.video.renameProject({ root: projectRoot, name })
      if (result?.message) setNotice(result.message)
      setProjects((current) => current.map((item) => (item.root === projectRoot ? { ...item, name } : item)))
      setRenaming(false)
      setRenameDraft('')
      await refresh()
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '改名失败')
    } finally {
      setRenameBusy(false)
    }
  }

  const deleteProject = async (): Promise<void> => {
    if (!workspaceRoot || !projectRoot || creatingBusy) return
    setCreatingBusy(true)
    try {
      const remaining = await window.personWorkbench.video.deleteProject({ workspaceRoot, root: projectRoot })
      const removed = projectRoot
      setProjects(remaining)
      setProjectRoot(remaining[0]?.root ?? workspaceRoot)
      setConfirmDelete(false)
      onProjectDeleted?.(removed)
      setNotice('视频项目已移到回收站')
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '删除视频项目失败')
    } finally {
      setCreatingBusy(false)
    }
  }

  const providerSummary = useMemo(() => {
    if (!state) return ''
    const localReady = state.providers.filter((item) => item.kind === 'local' && providerIsReady(item)).length
    const cloudReady = state.providers.filter((item) => item.kind === 'cloud' && providerIsReady(item)).length
    return `本地 ${localReady} 个可用 · 云 ${cloudReady} 个已配置`
  }, [state])

  // projects/<id> 下的才是多项目里的片子；工作区本身不允许删。
  const isMultiProject = Boolean(projectRoot) && projectRoot !== workspaceRoot

  if (!active) return null

  if (!workspaceRoot) {
    return (
      <div className="pane-video">
        <div className="video-workbench">
          <div className="video-empty">
            <b>还没有打开项目</b>
            <span>先在「开发」工作台左侧打开一个项目目录，再回到「视频」页创建分镜和生成镜头。</span>
          </div>
        </div>
      </div>
    )
  }

  if (!state) {
    return (
      <div className="pane-video">
        <div className="video-workbench">
          {loading ? (
            <div className="video-loading">正在读取视频项目…</div>
          ) : (
            <div className="video-empty">
              <b>视频项目读取失败</b>
              <span>{error || '请确认项目目录仍然可访问。'}</span>
              <button className="btn sm" type="button" onClick={() => void refresh()}>重试</button>
            </div>
          )}
        </div>
      </div>
    )
  }

  const tabViews = {
    workflow: (
      <WorkflowView
        key={`${state.root}-workflow`}
        root={state.root}
        state={state}
        busy={busy}
        exportProgress={exportProgress}
        inspectProgress={inspectProgress}
        run={run}
        onTab={setTab}
        onHandoff={onHandoff}
        notify={setNotice}
      />
    ),
    storyboard: (
      <StoryboardView
        key={`${state.root}-storyboard`}
        root={state.root}
        state={state}
        busy={busy}
        exportProgress={exportProgress}
        inspectProgress={inspectProgress}
        run={run}
        onTab={setTab}
        onHandoff={onHandoff}
        notify={setNotice}
      />
    ),
    timeline: (
      <TimelineView
        key={`${state.root}-timeline`}
        root={state.root}
        state={state}
        busy={busy}
        exportProgress={exportProgress}
        inspectProgress={inspectProgress}
        pipelineProgress={pipelineProgress}
        run={run}
        onTab={setTab}
        onHandoff={onHandoff}
        notify={setNotice}
      />
    ),
    templates: (
      <TemplatesView
        key={`${state.root}-templates`}
        root={state.root}
        state={state}
        busy={busy}
        exportProgress={exportProgress}
        inspectProgress={inspectProgress}
        run={run}
        onTab={setTab}
        onHandoff={onHandoff}
        notify={setNotice}
      />
    ),
    models: (
      <ModelsView
        key={`${state.root}-models`}
        root={state.root}
        state={state}
        busy={busy}
        exportProgress={exportProgress}
        inspectProgress={inspectProgress}
        run={run}
        onTab={setTab}
        onHandoff={onHandoff}
        notify={setNotice}
      />
    ),
  }

  return (
    <div className="pane-video">
      <div className="video-workbench">
        <header className="projbar">
          <span className="proj-ico">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="4" width="8.5" height="8" rx="2" /><path d="m10.5 7 3.5-2v6l-3.5-2Z" /></svg>
          </span>
          {renaming ? (
            <span className="vproject-create">
              <input
                className="finput"
                autoFocus
                value={renameDraft}
                placeholder="视频名称"
                aria-label="视频名称"
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void renameProject()
                  if (event.key === 'Escape') { setRenaming(false); setRenameDraft('') }
                }}
              />
              <button className="btn sm primary" type="button" disabled={renameBusy || !renameDraft.trim()} onClick={() => void renameProject()}>
                {renameBusy ? '保存中…' : '保存'}
              </button>
              <button className="btn sm ghost" type="button" onClick={() => { setRenaming(false); setRenameDraft('') }}>取消</button>
            </span>
          ) : projects.length > 1 ? (
            <select
              className="select vproject-select"
              value={projectRoot ?? state.root}
              disabled={busy || creating}
              onChange={(event) => setProjectRoot(event.target.value)}
              aria-label="切换视频项目"
              title={state.root}
            >
              {projects.map((item) => (
                <option key={item.root} value={item.root}>{item.name}</option>
              ))}
              {projects.some((item) => item.root === projectRoot) ? null : (
                <option value={projectRoot ?? ''}>{state.project.name}</option>
              )}
            </select>
          ) : (
            <span className="proj-name" title={state.root}>{state.project.name}</span>
          )}
          {renaming ? null : (
            <button
              className="btn sm ghost"
              type="button"
              disabled={busy}
              title="改显示名（不影响目录和已有会话）"
              onClick={() => { setRenameDraft(state.project.name); setRenaming(true) }}
            >
              改名
            </button>
          )}
          {creating ? (
            <span className="vproject-create">
              <input
                className="finput"
                autoFocus
                value={draftName}
                placeholder="新视频名称"
                aria-label="新视频名称"
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void createProject()
                  if (event.key === 'Escape') { setCreating(false); setDraftName('') }
                }}
              />
              <button className="btn sm primary" type="button" disabled={creatingBusy || !draftName.trim()} onClick={() => void createProject()}>
                {creatingBusy ? '创建中…' : '创建'}
              </button>
              <button className="btn sm ghost" type="button" onClick={() => { setCreating(false); setDraftName('') }}>取消</button>
            </span>
          ) : (
            <>
              <button className="btn sm" type="button" disabled={busy} onClick={() => setCreating(true)}>新建视频</button>
              {/* 只有 projects/ 下的片子能删：工作区本身是旧布局的数据源，删了等于清空整个视频台。 */}
              {isMultiProject ? (
                confirmDelete ? (
                  <span className="vproject-delete">
                    <button className="btn sm danger" type="button" disabled={creatingBusy} onClick={() => void deleteProject()}>
                      {creatingBusy ? '删除中…' : '确认删除'}
                    </button>
                    <button className="btn sm ghost" type="button" onClick={() => setConfirmDelete(false)}>取消</button>
                  </span>
                ) : (
                  <button className="btn sm ghost" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>删除此项目</button>
                )
              ) : null}
            </>
          )}
          <span className="proj-workspace" title={`视频工作区：${state.root}`}>
            工作区 <b>{state.root.split(/[\\/]/).filter(Boolean).pop() ?? 'video'}</b>
          </span>
          <span className="proj-tags">
            <span className="tag">{state.project.aspect}</span>
            <span className="tag">{state.project.targetDuration}s</span>
            <span className="tag">{state.shots.length} 镜</span>
          </span>
          <span className="sep" />
          <span className="proj-meta">工作流 <b>{state.project.workflowName}</b></span>
          <span className="proj-save">
            <span className={`dot${busy ? ' run' : ''}`} />
            {busy ? '处理中…' : `已保存 ${formatClock(state.project.updatedAt)}`}
          </span>
          <div className="grow" />
          <button className="btn sm" type="button" disabled={busy || loading} onClick={() => void reloadAll()}>刷新</button>
          <span className={`tag ${state.settings.ffmpegAvailable ? 'ok' : 'warn'}`}>
            {state.settings.ffmpegAvailable ? 'FFmpeg 就绪' : 'FFmpeg 未配置'}
          </span>
        </header>

        <nav className="vtabs" aria-label="视频工作台视图">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`vtab${tab === item.id ? ' is-on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
              {item.id === 'storyboard' ? <span className="n">{state.shots.length}</span> : null}
            </button>
          ))}
          <div className="vtabs-right">{providerSummary}{state.settings.ffmpegAvailable ? '' : ' · FFmpeg 未配置'}</div>
        </nav>

        {error ? (
          <div className="video-banner err" role="alert">
            <span>{error}</span>
            <span className="grow" />
            <button className="btn sm ghost" type="button" onClick={clearError}>知道了</button>
          </div>
        ) : null}

        {tabViews[tab]}

        <div className={`pw-toast${notice ? ' is-on' : ''}`} role="status">
          <span className="ok">●</span>
          <span className="t">{notice ?? ''}</span>
        </div>
      </div>
    </div>
  )
}
