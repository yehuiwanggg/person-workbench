import type { ReactElement } from 'react'
import type { VideoTaskView } from '../../../../shared/video'
import { providerIsReady, providerLabel, shotSourceLabel } from './video-ui'
import type { VideoViewProps } from './view-props'

function taskDot(task: VideoTaskView): string {
  if (task.status === 'running' || task.status === 'queued') return 'start'
  if (task.status === 'done') return 'run'
  if (task.status === 'error') return 'err'
  return 'idle'
}

function taskStatusText(task: VideoTaskView): string {
  if (task.status === 'queued') return '排队中'
  if (task.status === 'running') return `生成中 ${Math.round(task.progress * 100)}%`
  if (task.status === 'done') return '已完成'
  if (task.status === 'error') return '失败'
  return '已取消'
}

function taskDuration(task: VideoTaskView): string {
  const end = task.finishedAt ?? Date.now()
  const seconds = Math.max(0, Math.round((end - task.createdAt) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export function TemplatesView({ state, busy, run, onTab }: VideoViewProps): ReactElement {
  const { project, templates, tasks, providers, settings } = state
  const doneTasks = tasks.filter((task) => task.status === 'done')
  const failedTasks = tasks.filter((task) => task.status === 'error')
  const finished = tasks.filter((task) => task.finishedAt !== null)
  const successRate = doneTasks.length + failedTasks.length
    ? Math.round(doneTasks.length / (doneTasks.length + failedTasks.length) * 100)
    : 0
  const avgSeconds = finished.length
    ? Math.round(finished.reduce((sum, task) => sum + Math.max(0, (task.finishedAt ?? task.updatedAt) - task.createdAt), 0) / finished.length / 1000)
    : 0
  const budget = Math.max(1, settings.monthlyBudget)
  const progress = Math.min(100, Math.round(settings.monthlyCost / budget * 100))
  const imageProvider = providers.find((item) => item.id === project.assignments.image)

  const applyTemplate = async (templateId: string): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.applyTemplate({
      root: projectRoot,
      templateId,
    }))
    if (result) onTab('workflow')
  }

  const retryTask = async (taskId: string): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.retryTask({ root: projectRoot, taskId }))
  }

  const cancelTask = async (taskId: string): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.cancelTask({ root: projectRoot, taskId }))
  }

  return (
    <div className="stage">
      <section className="tpl-wrap" aria-label="工作流模板与任务">
        <div className="stats">
          <div className="stat-card">
            <div className="l">本月运行</div>
            <div className="v">{tasks.length}<small>次</small></div>
          </div>
          <div className="stat-card">
            <div className="l">成功率</div>
            <div className="v">{successRate}%</div>
          </div>
          <div className="stat-card">
            <div className="l">平均耗时</div>
            <div className="v">{avgSeconds}<small>秒</small></div>
          </div>
          <div className="stat-card">
            <div className="l">本月云费用</div>
            <div className="v">¥{settings.monthlyCost.toFixed(2)}<small>/ ¥{settings.monthlyBudget}</small></div>
          </div>
        </div>

        <div className="tpl-sec-h">
          <b>工作流模板</b>
          <span>选一个模板开始，或把当前工作流另存为模板（模板绑定模型路由）</span>
          <span className="tag">内置 {templates.length}</span>
        </div>
        <div className="tpl-grid">
          {templates.map((template) => (
            <article key={template.id} className="tpl" tabIndex={0}>
              <div className="tpl-head">
                <b>{template.name}</b>
                <span className="tag">官方</span>
              </div>
              <p className="tpl-desc">{template.description}</p>
              <div className="tpl-flow">
                {template.flow.map((step, index) => (
                  <span key={`${template.id}-${step}`} className={index === 2 ? 'hl' : undefined}>
                    {step}{index < template.flow.length - 1 ? <i>→</i> : null}
                  </span>
                ))}
              </div>
              <div className="tpl-meta">
                <span>{template.durationRange}</span>
                <span>{template.defaultAspect}</span>
                <span>{template.defaultStyle}</span>
              </div>
              <div className="tpl-foot">
                <span className="uses">默认使用 {imageProvider ? providerLabel(providers, imageProvider.id) : 'Mock'}</span>
                <button className="btn sm use" type="button" disabled={busy} onClick={() => void applyTemplate(template.id)}>使用模板</button>
              </div>
            </article>
          ))}
        </div>

        <div className="tpl-new">
          <span>
            <b>用模板新建视频项目</b>
            <small>套用模板会写入当前项目的工作流名称、主题、画幅与时长；不会自动覆盖已有分镜，可确认后再生成</small>
          </span>
          <button className="btn sm" type="button" onClick={() => onTab('workflow')}>去工作流</button>
        </div>
      </section>

      <aside className="inspector" aria-label="最近运行">
        <div className="ins-head"><span>最近运行</span><span className="grow" /><span className="tag info">{tasks.length} 个任务</span></div>
        <div className="ins-body">
          <div className="ins-sec">
            {tasks.length ? tasks.slice(0, 12).map((task) => (
              <div key={task.id} className="task">
                <span className={`dot ${taskDot(task)}`} />
                <div className="task-main">
                  <div className="task-line">
                    <b>#{String(task.shotIndex).padStart(2, '0')} {task.shotTitle}</b>
                    <span className="t">{taskDuration(task)}</span>
                  </div>
                  <div className="task-sub">
                    {taskStatusText(task)} · {shotSourceLabel(task.provider)} · {providerLabel(providers, task.provider)} · {task.model}
                    {task.cost > 0 ? ` · ¥${task.cost.toFixed(2)}` : ''}
                  </div>
                  {task.status === 'running' || task.status === 'queued' ? (
                    <div className="task-bar"><i style={{ width: `${Math.max(4, Math.round(task.progress * 100))}%` }} /></div>
                  ) : null}
                  {task.status === 'error' && task.error ? (
                    <div className="task-sub" title={task.error}>{task.error}</div>
                  ) : null}
                  <div className="task-actions">
                    {task.status === 'running' || task.status === 'queued' ? (
                      <button className="btn sm ghost" type="button" disabled={busy} onClick={() => void cancelTask(task.id)}>取消</button>
                    ) : null}
                    {task.status === 'error' || task.status === 'cancelled' ? (
                      <button className="btn sm" type="button" disabled={busy} onClick={() => void retryTask(task.id)}>重试</button>
                    ) : null}
                    <button className="btn sm ghost" type="button" onClick={() => onTab('storyboard')}>查看分镜</button>
                  </div>
                </div>
              </div>
            )) : (
              <div className="fhint">还没有运行记录。到「工作流」生成分镜或「分镜」板提交生成任务后，这里会显示进度、失败原因和重试入口。</div>
            )}
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>本月用量</span><span className="grow" /><span className="more">¥{settings.monthlyCost.toFixed(2)} / ¥{settings.monthlyBudget}</span></div>
            <div className="usage">
              <div className="usage-row">
                <span style={{ width: 56 }}>云模型</span>
                <span className="bar"><i style={{ width: `${progress}%` }} /></span>
                <span className="v">¥{settings.monthlyCost.toFixed(2)}</span>
              </div>
              <div className="usage-row">
                <span style={{ width: 56 }}>本地模型</span>
                <span className="bar"><i style={{ width: '0%' }} /></span>
                <span className="v">¥0.00</span>
              </div>
              <div className="usage-row">
                <span style={{ width: 56 }}>预算剩余</span>
                <span className="bar"><i className="alt" style={{ width: `${100 - progress}%` }} /></span>
                <span className="v">¥{Math.max(0, settings.monthlyBudget - settings.monthlyCost).toFixed(2)}</span>
              </div>
            </div>
            <div className="fhint">费用按云模型参考价估算，本地模型仅耗本机算力；实际以厂商账单为准。</div>
          </div>
        </div>
        <div className="ins-foot">
          <button className="btn sm" type="button" onClick={() => onTab('models')}>模型与预算</button>
          <button className="btn sm ghost" type="button" disabled={!providerIsReady(imageProvider ?? providers[0])} onClick={() => onTab('workflow')}>去工作流</button>
        </div>
      </aside>
    </div>
  )
}
