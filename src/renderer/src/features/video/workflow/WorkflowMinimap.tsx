import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import {
  WORKFLOW_NODE_HEIGHT,
  WORKFLOW_NODE_WIDTH,
  WORKFLOW_NODES,
  workflowBounds,
  type WorkflowNodeKey,
  type WorkflowPositions,
  type WorkflowViewport,
} from './workflow-layout'

interface WorkflowMinimapProps {
  positions: WorkflowPositions
  selected: WorkflowNodeKey
  viewport: WorkflowViewport
  canvasSize: { width: number; height: number }
  onSeek: (worldX: number, worldY: number) => void
}

const MAP_WIDTH = 168
const MAP_HEIGHT = 96
const WORLD_PAD = 48

export function WorkflowMinimap({ positions, selected, viewport, canvasSize, onSeek }: WorkflowMinimapProps): ReactElement {
  const bounds = workflowBounds(positions)
  const totalWidth = bounds.width + WORLD_PAD * 2
  const totalHeight = bounds.height + WORLD_PAD * 2
  const mapScale = Math.min(MAP_WIDTH / totalWidth, MAP_HEIGHT / totalHeight)
  const offsetX = (MAP_WIDTH - totalWidth * mapScale) / 2 - (bounds.minX - WORLD_PAD) * mapScale
  const offsetY = (MAP_HEIGHT - totalHeight * mapScale) / 2 - (bounds.minY - WORLD_PAD) * mapScale
  const visibleX = canvasSize.width ? -viewport.x / viewport.scale : 0
  const visibleY = canvasSize.height ? -viewport.y / viewport.scale : 0
  const visibleWidth = canvasSize.width / viewport.scale
  const visibleHeight = canvasSize.height / viewport.scale
  const centerWorldX = (bounds.minX + bounds.maxX) / 2
  const centerWorldY = (bounds.minY + bounds.maxY) / 2

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    event.stopPropagation()
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    onSeek(
      ((event.clientX - rect.left) - offsetX) / mapScale,
      ((event.clientY - rect.top) - offsetY) / mapScale,
    )
  }

  return (
    <div
      className="wf-minimap"
      data-wf-interactive
      role="button"
      tabIndex={0}
      aria-label="工作流缩略图，点击定位节点；按回车回到中心"
      title="点击缩略图快速定位"
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSeek(centerWorldX, centerWorldY)
        }
      }}
    >
      <svg width={MAP_WIDTH} height={MAP_HEIGHT} viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} onPointerDown={onPointerDown} aria-hidden="true">
        <rect className="wf-map-bg" x="0" y="0" width={MAP_WIDTH} height={MAP_HEIGHT} rx="10" />
        {WORKFLOW_NODES.map((node) => {
          const item = positions[node.key]
          return (
            <rect
              key={node.key}
              className={`wf-map-node${selected === node.key ? ' is-sel' : ''}`}
              x={offsetX + item.x * mapScale}
              y={offsetY + item.y * mapScale}
              width={WORKFLOW_NODE_WIDTH * mapScale}
              height={WORKFLOW_NODE_HEIGHT * mapScale}
              rx="2.5"
            />
          )
        })}
        <rect
          className="wf-map-view"
          x={offsetX + visibleX * mapScale}
          y={offsetY + visibleY * mapScale}
          width={Math.max(4, visibleWidth * mapScale)}
          height={Math.max(4, visibleHeight * mapScale)}
          rx="3"
        />
      </svg>
    </div>
  )
}
