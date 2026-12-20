import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoProjectSummary, VideoWorkbenchTab } from '../../../../shared/video'
import { ModelsView } from './ModelsView'
import { StoryboardView } from './StoryboardView'
import { TemplatesView } from './TemplatesView'
import { TimelineView } from './TimelineView'
import { WorkflowView } from './WorkflowView'
import { useVideoWorkbench } from './useVideoWorkbench'
import { formatClock, providerIsReady } from './video-ui'
import { samePath } from '../dev-workbench/project-path'
import './video.css'
import './video-polish.css'

type ProjectEntry = VideoProjectSummary & { workspaceRoot: string }

interface VideoWorkbenchPaneProps {
  /** 视频工作台自己的工作区列表：独立默认工作区在前，兼容旧布局的工作区在后。 */
  workspaces: string[]
  /** 新建视频项目时使用的独立工作区。 */
  defaultWorkspaceRoot: string | null
  /** 壳层记住的上次选中片子。 */
  initialProjectRoot?: string | null
  active: boolean
  onHandoff: (text: string) => Promise<boolean>
  /** 当前选中的片子变化时回报，壳层据此恢复或切换该片子的独立会话。 */
  onProjectChange?: (root: string, workspaceRoot: string, name: string) => void
  /** 视频项目被删除时回报，壳层据此清掉会话映射。 */
  onProjectDeleted?: (root: string) => void
  /** 选择一个本地目录作为新的视频工作区。 */
  onAddWorkspace?: () => Promise<string | null>
}

const TABS: Array<{ id: VideoWorkbenchTab; label: string }> = [
  { id: 'workflow', label: '工作流' },
  { id: 'storyboard', label: '分镜' },
  { id: 'timeline', label: '成片' },
  { id: 'templates', label: '模板与任务' },
  { id: 'models', label: '模型' },
]

async function loadAllProjects(workspaces: string[]): Promise<ProjectEntry[]> {
  const seen = new Set<string>()
  const lists = await Promise.all(
    workspaces.map(async (workspaceRoot) => {
      try {
        const rows = await window.personWorkbench.video.listProjects({ workspaceRoot })
        return rows.map((row) => ({ ...row, workspaceRoot }))
      } catch {
        return []
      }
    }),
  )
  const merged: ProjectEntry[] = []
  for (const row of lists.flat()) {
    const key = row.root.replace(/\\/g, '/').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(row)
  }
  return merged.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
}

export function VideoWorkbenchPane({
  workspaces, defaultWorkspaceRoot, initialProjectRoot, active, onHandoff, onProjectChange, onProjectDeleted, onAddWorkspace,
}: VideoWorkbenchPaneProps): ReactElement | null {
  const [projects, setProjects] = useState<ProjectEntry[]>([])
  const [projectRoot, setProjectRoot] = useState<string | null>(initialProjectRoot ?? null)
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [creatingBusy, setCreatingBusy] = useState(false)
  // 删除确认绑定具体片子的目录和名称，切换片子立即失效。
  const [confirmDelete, setConfirmDelete] = useState<{ root: string; name: string } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [tab, setTab] = useState<VideoWorkbenchTab>('workflow')
  const selectedRootRef = useRef<string | null>(projectRoot)
  selectedRootRef.current = projectRoot
  const onProjectChangeRef = useRef(onProjectChange)
  onProjectChangeRef.current = onProjectChange
  const workspacesKey = workspaces.join('\n')

  const controller = useVideoWorkbench(projectRoot, active)
  const {
    state, loading, ready, error, notice, busy, exportProgress, inspectProgress, pipelineProgress,
    refresh, run, setNotice, clearError,
  } = controller

  const currentEntry = useMemo(
    () => projects.find((item) => projectRoot && samePath(item.root, projectRoot)) ?? null,
    [projects, projectRoot],
  )

  const reportSelection = useCallback((root: string, list: ProjectEntry[]): void => {
    const entry = list.find((item) => samePath(item.root, root))
    if (entry) onProjectChangeRef.current?.(entry.root, entry.workspaceRoot, entry.name)
  }, [])

  // 换片子就重置所有确认/编辑状态与页面内步骤，旧片子的数据不会带到新片子。
  useEffect(() => {
    setTab('workflow')
    setConfirmDelete(null)
    setRenaming(false)
    setRenameDraft('')
    setCreating(false)
    setDraftName('')
  }, [projectRoot])

  const reloadProjects = useCallback(async (preferredRoot?: string | null): Promise<void> => {
    if (!workspaces.length) {
      setProjects([])
      setListError(null)
      return
    }
    setListLoading(true)
    setListError(null)
    try {
      const list = await loadAllProjects(workspaces)
      setProjects(list)
      const current = preferredRoot ?? selectedRootRef.current ?? initialProjectRoot ?? null
      const chosen = (current && list.find((item) => samePath(item.root, current))) || list[0] || null
      if (chosen) {
        setProjectRoot(chosen.root)
        reportSelection(chosen.root, list)
      } else {
        setProjectRoot(null)
      }
    } catch (failure) {
      setListError(failure instanceof Error ? failure.message : '读取视频项目失败')
    } finally {
      setListLoading(false)
    }
  }, [workspaces, initialProjectRoot, reportSelection])

  useEffect(() => {
    if (!active) return
    void reloadProjects()
    // 工作区列表变化时重新枚举；selectedRootRef 保证用户选中的片子不会被后台列表更新替换。
  }, [active, workspacesKey, reloadProjects])

  const selectProject = (root: string): void => {
    const entry = projects.find((item) => samePath(item.root, root))
    if (!entry) return
    setProjectRoot(entry.root)
    reportSelection(entry.root, projects)
  }

  const reloadAll = async (): Promise<void> => {
    await Promise.all([refresh(), reloadProjects()])
  }

  const createProject = async (): Promise<void> => {
    const workspaceRoot = defaultWorkspaceRoot ?? workspaces[0] ?? null
    if (!workspaceRoot || creatingBusy) return
    const name = draftName.trim()
    if (!name) return
    setCreatingBusy(true)
    try {
      const created = await window.personWorkbench.video.createProject({ workspaceRoot, name })
      const list = await loadAllProjects(workspaces)
      setProjects(list)
      setProjectRoot(created.root)
      reportSelection(created.root, list)
      setCreating(false)
      setDraftName('')
      setNotice(`已新建视频项目：${name}`)
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '新建视频项目失败')
    } finally {
      setCreatingBusy(false)
    }
  }

  const renameProject = async (): Promise<void> => {
    const root = projectRoot
    if (!root || renameBusy) return
    const name = renameDraft.trim()
    if (!name) return
    setRenameBusy(true)
    try {
      const result = await window.personWorkbench.video.renameProject({ root, name })
      if (result?.message) setNotice(result.message)
      setProjects((current) => current.map((item) => (samePath(item.root, root) ? { ...item, name } : item)))
      setRenaming(false)
      setRenameDraft('')
      if (selectedRootRef.current === root) {
        const entry = projects.find((item) => samePath(item.root, root))
        if (entry) onProjectChangeRef.current?.(entry.root, entry.workspaceRoot, name)
        await refresh()
      }
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '改名失败')
    } finally {
      setRenameBusy(false)
    }
  }

  const deleteProject = async (): Promise<void> => {
    const target = confirmDelete
    if (!target || creatingBusy) return
    if (!samePath(target.root, projectRoot)) {
      setConfirmDelete(null)
      return
    }
    const entry = projects.find((item) => samePath(item.root, target.root))
    if (!entry) return
    setCreatingBusy(true)
    try {
      await window.personWorkbench.video.deleteProject({
        workspaceRoot: entry.workspaceRoot,
        root: target.root,
      })
      const list = await loadAllProjects(workspaces)
      setProjects(list)
      setConfirmDelete(null)
      onProjectDeleted?.(target.root)
      const next = list.find((item) => samePath(item.workspaceRoot, entry.workspaceRoot)) ?? list[0] ?? null
      setProjectRoot(next?.root ?? null)
      if (next) reportSelection(next.root, list)
      setNotice('视频项目已移到回收站')
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : '删除视频项目失败')
    } finally {
      setCreatingBusy(false)
    }
  }

  const addWorkspace = async (): Promise<void> => {
    if (!onAddWorkspace) return
    const picked = await onAddWorkspace()
    if (picked) await reloadProjects()
  }

  const providerSummary = useMemo(() => {
    if (!state) return ''
    const localReady = state.providers.filter((item) => item.kind === 'local' && providerIsReady(item)).length
    const cloudReady = state.providers.filter((item) => item.kind === 'cloud' && providerIsReady(item)).length
    return `本地 ${localReady} 个可用 · 云 ${cloudReady} 个已配置`
  }, [state])

  const isMultiProject = Boolean(currentEntry && !currentEntry.legacy && currentEntry.root !== currentEntry.workspaceRoot)
  const confirmMatchesCurrent = Boolean(
    confirmDelete && projectRoot && samePath(confirmDelete.root, projectRoot),
  )
  const actionLocked = busy || loading || !ready || creatingBusy

  if (!active) return null

  if (!projectRoot) {
    return (
      <div className="pane-video">
        <div className="video-workbench">
          {listLoading ? (
            <div className="video-loading">正在读取视频项目…</div>
          ) : listError ? (
            <div className="video-empty">
              <b>视频项目读取失败</b>
              <span>{listError}</span>
              <button className="btn sm" type="button" onClick={() => void reloadProjects()}>重试</button>
            </div>
          ) : (
            <div className="video-empty">
              <b>还没有视频项目</b>
              <span>视频工作台独立管理自己的项目，无需打开开发项目。新建一条片子，或打开已有的视频工作区。</span>
              <div className="video-empty-actions">
                <button className="btn sm primary" type="button" onClick={() => setCreating(true)}>新建视频项目</button>
                {onAddWorkspace ? (
                  <button className="btn sm" type="button" onClick={() => void addWorkspace()}>打开视频工作区</button>
                ) : null}
              </div>
              {creating ? (
                <div className="vproject-create">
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
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    )
  }

  if (!state) {
    return (
      <div className="pane-video">
        <div className="video-workbench">
          {loading || listLoading ? (
            <div className="video-loading">正在读取视频项目…</div>
          ) : (
            <div className="video-empty">
              <b>视频项目读取失败</b>
              <span>{error || listError || '请确认项目目录仍然可访问。'}</span>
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
        busy={busy || !ready}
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
        busy={busy || !ready}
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
        busy={busy || !ready}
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
        busy={busy || !ready}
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
        busy={busy || !ready}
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
              disabled={actionLocked || creating || renaming}
              onChange={(event) => selectProject(event.target.value)}
              aria-label="切换视频项目"
              title={state.root}
            >
              {projects.map((item) => (
                <option key={item.root} value={item.root}>{item.name}</option>
              ))}
              {projects.some((item) => samePath(item.root, projectRoot ?? '')) ? null : (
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
              disabled={actionLocked}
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
              <button className="btn sm" type="button" disabled={actionLocked} onClick={() => setCreating(true)}>新建视频</button>
              {onAddWorkspace ? (
                <button className="btn sm ghost" type="button" disabled={actionLocked} onClick={() => void addWorkspace()} title="打开一个已有的视频工作区目录">打开工作区</button>
              ) : null}
              {/* 只有 projects/ 下的片子能删：工作区本身是旧布局的数据源，删了等于清空整个视频台。 */}
              {isMultiProject ? (
                confirmMatchesCurrent ? (
                  <span className="vproject-delete">
                    <button className="btn sm danger" type="button" disabled={creatingBusy || !ready} onClick={() => void deleteProject()}>
                      {creatingBusy ? '删除中…' : `确认删除「${confirmDelete?.name ?? ''}」`}
                    </button>
                    <button className="btn sm ghost" type="button" onClick={() => setConfirmDelete(null)}>取消</button>
                  </span>
                ) : (
                  <button
                    className="btn sm ghost"
                    type="button"
                    disabled={actionLocked}
                    onClick={() => { if (projectRoot) setConfirmDelete({ root: projectRoot, name: state.project.name }) }}
                  >
                    删除此项目
                  </button>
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
            <span className={`dot${busy || !ready ? ' run' : ''}`} />
            {busy || !ready ? '处理中…' : `已保存 ${formatClock(state.project.updatedAt)}`}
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
