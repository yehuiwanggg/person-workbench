import type { ReactElement } from 'react'
import { WORKFLOW_NODES, type WorkflowNodeKey, type WorkflowNodeStatus } from './workflow-layout'
import { useWorkflowCanvas } from './useWorkflowCanvas'
import { WorkflowCanvasToolbar } from './WorkflowCanvasToolbar'
import { WorkflowEdges } from './WorkflowEdges'
import { WorkflowMinimap } from './WorkflowMinimap'
import { WorkflowNode } from './WorkflowNode'

interface WorkflowCanvasProps {
  root: string
  selected: WorkflowNodeKey
  statuses: Record<WorkflowNodeKey, WorkflowNodeStatus>
  isEdgeActive: (from: WorkflowNodeKey, to: WorkflowNodeKey) => boolean
  onSelect: (key: WorkflowNodeKey) => void
}

export function WorkflowCanvas({ root, selected, statuses, isEdgeActive, onSelect }: WorkflowCanvasProps): ReactElement {
  const canvas = useWorkflowCanvas(root, onSelect)
  return (
    <section
      ref={canvas.canvasRef}
      className={`wf-canvas${canvas.panning ? ' is-panning' : ''}`}
      aria-label="工作流画布：拖动空白平移，滚轮缩放，拖动节点调整位置"
      onPointerDown={canvas.onCanvasPointerDown}
      onPointerMove={canvas.onCanvasPointerMove}
      onPointerUp={canvas.endPan}
      onPointerCancel={canvas.endPan}
      onDoubleClick={(event) => {
        if ((event.target as Element).closest('[data-wf-interactive]')) return
        canvas.fitView()
      }}
    >
      <div
        className="wf-viewport"
        style={{ transform: `translate3d(${canvas.viewport.x}px, ${canvas.viewport.y}px, 0) scale(${canvas.viewport.scale})` }}
      >
        <WorkflowEdges positions={canvas.positions} isEdgeActive={isEdgeActive} />
        {WORKFLOW_NODES.map((node) => (
          <WorkflowNode
            key={node.key}
            node={node}
            status={statuses[node.key]}
            position={canvas.positions[node.key]}
            selected={selected === node.key}
            dragging={canvas.draggingKey === node.key}
            onClick={() => canvas.onNodeClick(node.key)}
            onPointerDown={(event) => canvas.onNodePointerDown(event, node.key)}
            onPointerMove={canvas.onNodePointerMove}
            onPointerUp={canvas.endNodeDrag}
            onPointerCancel={canvas.endNodeDrag}
            onKeyDown={(event) => canvas.onNodeKeyDown(event, node.key)}
          />
        ))}
      </div>

      <WorkflowCanvasToolbar
        scalePercent={Math.round(canvas.viewport.scale * 100)}
        canZoomIn={canvas.canZoomIn}
        canZoomOut={canvas.canZoomOut}
        onZoomIn={() => canvas.zoomAt(1.16)}
        onZoomOut={() => canvas.zoomAt(0.86)}
        onFit={() => canvas.fitView()}
        onReset={canvas.resetLayout}
      />

      <div className="wf-hint" aria-hidden="true">
        <span><i className="wf-hint-dot" />拖动空白平移</span>
        <span><i className="wf-hint-dot" />滚轮缩放</span>
        <span><i className="wf-hint-dot" />拖动节点调整</span>
      </div>

      <WorkflowMinimap
        positions={canvas.positions}
        selected={selected}
        viewport={canvas.viewport}
        canvasSize={canvas.canvasSize}
        onSeek={canvas.onMinimapSeek}
      />
    </section>
  )
}
