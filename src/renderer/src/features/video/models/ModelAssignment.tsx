import type { ReactElement } from 'react'
import type {
  VideoProject,
  VideoProjectPatch,
  VideoProviderId,
  VideoProviderSummary,
  VideoRuntimeSettings,
} from '../../../../../shared/video'
import { providerIsReady } from '../video-ui'
import { ROUTE_LABELS } from './provider-status'

interface ModelAssignmentProps {
  project: VideoProject
  providers: VideoProviderSummary[]
  settings: VideoRuntimeSettings
  busy: boolean
  onAssign: (patch: Partial<VideoProject['assignments']>) => void
  onPatch: (patch: VideoProjectPatch) => void
}

export function ModelAssignment({ project, providers, settings, busy, onAssign, onPatch }: ModelAssignmentProps): ReactElement {
  const textProviders = providers.filter((item) => item.capability === 'text')
  const videoProviders = providers.filter((item) => item.capability === 'video')
  return (
    <div className="m-panel">
      <div className="m-panel-head">
        <div>
          <b>当前项目模型分配</b>
          <span>按任务类型选择本地或云端模型；已有镜头可在分镜板里单独覆盖。</span>
        </div>
        <span className={`tag ${project.routePolicy === 'manual' ? '' : 'ok'}`}>{ROUTE_LABELS[project.routePolicy]}</span>
      </div>

      <div className="m-assign-grid">
        <label className="m-assign-item">
          <span className="m-assign-label"><b>剧本 / 分镜</b><small>文本</small></span>
          <select
            className="select"
            aria-label="剧本与分镜模型"
            value={project.assignments.script}
            onChange={(event) => onAssign({ script: event.target.value as VideoProviderId })}
            disabled={busy}
          >
            {textProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.kind === 'local' ? '本地' : '云'} · {provider.label}{providerIsReady(provider) ? '' : '（未就绪）'}
              </option>
            ))}
          </select>
        </label>
        <label className="m-assign-item">
          <span className="m-assign-label"><b>关键帧 / 画面</b><small>视频</small></span>
          <select
            className="select"
            aria-label="关键帧与画面模型"
            value={project.assignments.image}
            onChange={(event) => onAssign({ image: event.target.value as VideoProviderId })}
            disabled={busy}
          >
            {videoProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.kind === 'local' ? '本地' : '云'} · {provider.label}{providerIsReady(provider) ? '' : '（未就绪）'}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="m-assign-later">
        <span>配音</span>
        <span>音乐</span>
        <span>字幕</span>
        <em>后续迭代接入，当前不参与生成</em>
      </div>

      <div className="m-route-row">
        <div className="m-route-group">
          <span className="m-field-label">默认路由</span>
          <div className="seg" role="group" aria-label="默认路由策略">
            {(['local-first', 'cloud-first', 'manual'] as const).map((policy) => (
              <button
                key={policy}
                className={project.routePolicy === policy ? 'is-on' : ''}
                type="button"
                disabled={busy}
                aria-pressed={project.routePolicy === policy}
                onClick={() => onPatch({ routePolicy: policy })}
              >
                {ROUTE_LABELS[policy]}
              </button>
            ))}
          </div>
        </div>
        <div className="m-route-switches">
          <label className={`switch${project.fallbackOnFailure ? ' is-on' : ''}`}>
            <i />
            <input
              type="checkbox"
              checked={project.fallbackOnFailure}
              onChange={(event) => onPatch({ fallbackOnFailure: event.target.checked })}
              disabled={busy}
            />
            失败自动降级云端
          </label>
          <label className={`switch${project.requireUploadConfirm ? ' is-on' : ''}`}>
            <i />
            <input
              type="checkbox"
              checked={project.requireUploadConfirm}
              onChange={(event) => onPatch({ requireUploadConfirm: event.target.checked })}
              disabled={busy}
            />
            云素材上传前确认
          </label>
        </div>
      </div>

      <div className="m-panel-foot">
        <span>项目预算上限 ¥{project.budgetLimit} · 本月云预算 ¥{settings.monthlyBudget}</span>
        <span className="grow" />
        <span>当前接入脚本与画面模型；配音、音乐、字幕后续迭代</span>
      </div>
    </div>
  )
}
