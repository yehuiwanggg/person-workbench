import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import {
  WORKFLOW_NODE_HEIGHT,
  WORKFLOW_NODE_WIDTH,
  type WorkflowNodeDef,
  type WorkflowNodeStatus,
  type WorkflowPosition,
} from './workflow-layout'
import { WorkflowNodeIcon, nodeIconTone } from './WorkflowNodeIcon'

interface WorkflowNodeProps {
  node: WorkflowNodeDef
  status: WorkflowNodeStatus
  position: WorkflowPosition
  selected: boolean
  dragging: boolean
  onClick: () => void
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
}

export function WorkflowNode({
  node, status, position, selected, dragging, onClick,
  onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown,
}: WorkflowNodeProps): ReactElement {
  return (
    <button
      type="button"
      data-wf-interactive
      className={`wf-node${selected ? ' is-sel' : ''}${dragging ? ' is-dragging' : ''}`}
      style={{ left: position.x, top: position.y, width: WORKFLOW_NODE_WIDTH, height: WORKFLOW_NODE_HEIGHT }}
      aria-label={`${node.key}，拖动调整位置，方向键微调，回车选中`}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
    >
      <span className="wf-port is-left" aria-hidden="true" />
      <span className="wf-port is-right" aria-hidden="true" />
      <span className="wf-node-head">
        <span className={`wf-node-ico${nodeIconTone(node.icon)}`}><WorkflowNodeIcon icon={node.icon} /></span>
        <span className="wf-node-name">{node.key}</span>
        <span className="wf-node-grip" aria-hidden="true"><i /><i /><i /></span>
      </span>
      <span className="wf-node-sub">{status.sub}</span>
      <span className="wf-node-foot">
        <span className={`dot ${status.dot}`} />
        <span>{status.text}</span>
        <span className={`wf-node-cost${status.cost === '¥0.00' ? ' is-free' : ''}`}>{status.cost}</span>
      </span>
    </button>
  )
}
