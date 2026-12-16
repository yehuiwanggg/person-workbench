import type { ReactElement } from 'react'

interface WorkflowCanvasToolbarProps {
  scalePercent: number
  canZoomIn: boolean
  canZoomOut: boolean
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
  onReset: () => void
}

export function WorkflowCanvasToolbar({ scalePercent, canZoomIn, canZoomOut, onZoomIn, onZoomOut, onFit, onReset }: WorkflowCanvasToolbarProps): ReactElement {
  return (
    <div className="wf-zoom" data-wf-interactive role="toolbar" aria-label="画布缩放与布局">
      <button type="button" className="wf-tool-btn" aria-label="缩小画布" title="缩小 (滚轮向下)" disabled={!canZoomOut} onClick={onZoomOut}>−</button>
      <button type="button" className="wf-zoom-pct" title="适应画布" onClick={onFit}>{scalePercent}%</button>
      <button type="button" className="wf-tool-btn" aria-label="放大画布" title="放大 (滚轮向上)" disabled={!canZoomIn} onClick={onZoomIn}>＋</button>
      <span className="wf-tool-sep" aria-hidden="true" />
      <button type="button" className="wf-tool-btn is-text" title="把全部节点放入视野" onClick={onFit}>适应画布</button>
      <button type="button" className="wf-tool-btn is-text" title="恢复默认节点位置" onClick={onReset}>重置布局</button>
    </div>
  )
}
