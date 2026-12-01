import { createPortal } from 'react-dom'
import type { DevDeploy, DevTarget, MavenGoal } from '../../../shared/dev-workbench'
import { baseName } from '../lib/dev-workbench-ui'
import { SshPanel } from '../SshPanel'

export type PublishTab = 'publish' | 'ssh'

export interface PublishPanelProps {
  host: HTMLElement
  tab: PublishTab
  activePath: string | null
  targets: DevTarget[]
  busy: string | null
  isMaven: boolean
  lastDeploy: DevDeploy | null
  skipBuild: boolean
  onTab: (tab: PublishTab) => void
  onSkipBuild: (value: boolean) => void
  onGit: () => void
  onDeploy: (target: DevTarget) => void
  onBuild: () => void
  onMaven: (goal: MavenGoal) => void
}

export function PublishPanel({
  host,
  tab,
  activePath,
  targets,
  busy,
  isMaven,
  lastDeploy,
  skipBuild,
  onTab,
  onSkipBuild,
  onGit,
  onDeploy,
  onBuild,
  onMaven,
}: PublishPanelProps) {
  return createPortal(
    <section className="dev-section dev-publish">
      <div className="dev-section-head">
        <span>{tab === 'publish' ? '发布' : '服务器'}</span>
        {tab === 'publish' && activePath ? <span className="dev-sub">{baseName(activePath)}</span> : null}
        <div className="dev-publish-tabs">
          <button type="button" className={tab === 'publish' ? 'is-active' : ''} onClick={() => onTab('publish')}>
            发布
          </button>
          <button type="button" className={tab === 'ssh' ? 'is-active' : ''} onClick={() => onTab('ssh')}>
            服务器
          </button>
        </div>
      </div>

      <div className={`dev-publish-body${tab === 'ssh' ? ' is-server' : ''}`}>
        {tab === 'publish' ? (
          <>
            <div className="dev-actions">
              <button type="button" disabled={!activePath} onClick={onGit}>
                Git
              </button>
            </div>

            <div className="dev-targets">
              {targets.length ? (
                targets.map((target) => (
                  <div className="dev-target" key={target.id}>
                    <div className="dev-target-name">
                      {target.name || target.type || target.id}
                      <span className="dev-muted">{target.env || ''}</span>
                    </div>
                    <button type="button" onClick={() => onDeploy(target)} disabled={Boolean(busy)}>
                      部署
                    </button>
                  </div>
                ))
              ) : (
                <div className="dev-muted">未配置发布目标</div>
              )}
              <div className="dev-actions">
                <button type="button" onClick={onBuild} disabled={Boolean(busy)}>
                  构建
                </button>
                <label className="dev-check">
                  <input type="checkbox" checked={skipBuild} onChange={(event) => onSkipBuild(event.target.checked)} />
                  跳过构建
                </label>
              </div>
              {isMaven ? (
                <div className="dev-actions dev-maven">
                  <span className="dev-muted">Maven</span>
                  <button
                    type="button"
                    onClick={() => onMaven('clean')}
                    disabled={!activePath || Boolean(busy)}
                    title="mvn -q clean"
                  >
                    Clean
                  </button>
                  <button
                    type="button"
                    onClick={() => onMaven('install')}
                    disabled={!activePath || Boolean(busy)}
                    title="mvn -q -DskipTests install"
                  >
                    Install
                  </button>
                </div>
              ) : null}
              {lastDeploy ? (
                <div className="dev-muted">
                  上次部署：{lastDeploy.status || ''} · {lastDeploy.targetName || lastDeploy.target || ''}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        <SshPanel active={tab === 'ssh'} />
      </div>
    </section>,
    host,
  )
}