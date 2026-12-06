import { createPortal } from 'react-dom'
import type { DevDeploy, DevTarget } from '../../../../shared/dev-workbench'
import { baseName } from './dev-workbench-ui'
import { SshPanel } from '../ssh/SshPanel'

export interface PublishPanelProps {
  host: HTMLElement
  activePath: string | null
  targets: DevTarget[]
  busy: string | null
  building: boolean
  lastDeploy: DevDeploy | null
  skipBuild: boolean
  onSkipBuild: (value: boolean) => void
  onDeploy: (target: DevTarget) => void
}

export function PublishPanel({
  host,
  activePath,
  targets,
  busy,
  building,
  lastDeploy,
  skipBuild,
  onSkipBuild,
  onDeploy,
}: PublishPanelProps) {
  // 构建请求返回后任务还在后台跑，busy 已经清空；这里用 building 把运行期也锁住。
  const locked = Boolean(busy) || building
  return createPortal(
    <section className="dev-section dev-publish">
      <div className="dev-section-head">
        <span>服务器</span>
        {activePath ? <span className="dev-sub">{baseName(activePath)}</span> : null}
      </div>

      {/* 右栏只保留服务器。部署目标本身就是服务器地址，所以部署/跳过构建/上次部署跟着服务器走，
          Maven 与构建入口在预览操作栏，发布 tab 已取消。
          TODO(待删候选): 部署 / 跳过构建 / 上次部署 之前就不好用，用户观察期内用着没问题就整块删除，
          删除时连同 DevTarget 部署链路、skipBuild 状态、lastDeploy 一起清。 */}
      <div className="dev-publish-body is-server">
        {activePath && targets.length ? (
          <div className="dev-targets dev-server-deploy">
            {targets.map((target) => (
              <div className="dev-target" key={target.id}>
                <div className="dev-target-name">
                  {target.name || target.type || target.id}
                  <span className="dev-muted">{target.env || ''}</span>
                </div>
                <button type="button" onClick={() => onDeploy(target)} disabled={locked}>
                  部署
                </button>
              </div>
            ))}
            <div className="dev-actions">
              <label className="dev-check">
                <input type="checkbox" checked={skipBuild} onChange={(event) => onSkipBuild(event.target.checked)} />
                跳过构建
              </label>
            </div>
            {lastDeploy ? (
              <div className="dev-muted">
                上次部署：{lastDeploy.status || ''} · {lastDeploy.targetName || lastDeploy.target || ''}
              </div>
            ) : null}
          </div>
        ) : null}
        <SshPanel active />
      </div>
    </section>,
    host,
  )
}
