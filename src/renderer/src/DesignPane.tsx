import type { ReactElement } from 'react'
import { APP_CAPABILITIES } from '../../shared/workbench'

const PLANNED = APP_CAPABILITIES.filter(item => item.workbench === 'design')

export function DesignPane(): ReactElement {
  return (
    <section className="pane pane-design">
      <div className="design-placeholder">
        <div className="design-mark" aria-hidden="true">D</div>
        <div className="design-heading">
          <h1>设计工作台</h1>
          <span className="memory-badge is-planned">规划中</span>
        </div>
        <div className="design-planned">
          {PLANNED.map(item => <span key={item.id}>{item.title}</span>)}
        </div>
      </div>
    </section>
  )
}