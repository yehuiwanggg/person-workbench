import type { ReactElement } from 'react'

interface DesignZoomBarProps {
  zoom: number
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
  onReset: () => void
  grid?: boolean
  onToggleGrid?: () => void
}

/** 画布和单页查看共用的缩放条：减 / 百分比（点击回到 100%）/ 加 / 适合。 */
export function DesignZoomBar(props: DesignZoomBarProps): ReactElement {
  const { zoom, onZoomIn, onZoomOut, onFit, onReset, grid, onToggleGrid } = props
  return (
    <div className="design-zoom">
      {onToggleGrid ? (
        <button
          type="button"
          className={grid ? 'is-on' : ''}
          onClick={onToggleGrid}
          title={grid ? '隐藏网格' : '显示网格'}
        >
          网格
        </button>
      ) : null}
      <button type="button" onClick={onZoomOut} title="缩小（Ctrl + 滚轮）">−</button>
      <button type="button" className="design-zoom-value" onClick={onReset} title="回到 100%">
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" onClick={onZoomIn} title="放大（Ctrl + 滚轮）">+</button>
      <button type="button" onClick={onFit} title="缩放到能看见全部">适合</button>
    </div>
  )
}
