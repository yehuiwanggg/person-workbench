import { createPortal } from 'react-dom'
import { SshPanel } from '../ssh/SshPanel'
import { baseName } from './dev-workbench-ui'

export function ServerPanel({ host, activePath }: { host: HTMLElement; activePath: string | null }) {
  return createPortal(
    <section className="dev-section dev-publish">
      <div className="dev-section-head">
        <span>服务器</span>
        {activePath ? <span className="dev-sub">{baseName(activePath)}</span> : null}
      </div>
      <div className="dev-publish-body is-server">
        <SshPanel active />
      </div>
    </section>,
    host,
  )
}
