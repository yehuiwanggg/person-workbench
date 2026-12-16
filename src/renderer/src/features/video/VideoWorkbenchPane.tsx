import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoWorkbenchTab } from '../../../../shared/video'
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
}

const TABS: Array<{ id: VideoWorkbenchTab; label: string }> = [
  { id: 'workflow', label: '工作流' },
  { id: 'storyboard', label: '分镜' },
  { id: 'timeline', label: '成片' },
  { id: 'templates', label: '模板与任务' },
  { id: 'models', label: '模型' },
]

export function VideoWorkbenchPane({ workspaceRoot, active, onHandoff }: VideoWorkbenchPaneProps): ReactElement | null {
  const controller = useVideoWorkbench(workspaceRoot, active)
  const { state, loading, error, notice, busy, exportProgress, refresh, run, setNotice, clearError } = controller
  const [tab, setTab] = useState<VideoWorkbenchTab>('workflow')

  useEffect(() => {
    setTab('workflow')
  }, [workspaceRoot])

  const providerSummary = useMemo(() => {
    if (!state) return ''
    const localReady = state.providers.filter((item) => item.kind === 'local' && providerIsReady(item)).length
    const cloudReady = state.providers.filter((item) => item.kind === 'cloud' && providerIsReady(item)).length
    return `本地 ${localReady} 个可用 · 云 ${cloudReady} 个已配置`
  }, [state])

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
          <span className="proj-name" title={state.root}>{state.project.name}</span>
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
          <button className="btn sm" type="button" disabled={busy || loading} onClick={() => void refresh()}>刷新</button>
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
