import type { ReactElement } from 'react'
import { WORKFLOW_EDGES, workflowEdgePath, type WorkflowNodeKey, type WorkflowPositions } from './workflow-layout'

interface WorkflowEdgesProps {
  positions: WorkflowPositions
  isEdgeActive: (from: WorkflowNodeKey, to: WorkflowNodeKey) => boolean
}

export function WorkflowEdges({ positions, isEdgeActive }: WorkflowEdgesProps): ReactElement {
  return (
    <svg className="wf-edges" aria-hidden="true">
      <defs>
        <marker id="wf-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path className="wf-arrow" d="M1.2 1.6 6.4 4 1.2 6.4" />
        </marker>
        <marker id="wf-arr-active" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path className="wf-arrow is-on" d="M1.2 1.6 6.4 4 1.2 6.4" />
        </marker>
      </defs>
      {WORKFLOW_EDGES.map((edge) => {
        const active = isEdgeActive(edge.from, edge.to)
        return (
          <path
            key={`${edge.from}-${edge.to}`}
            d={workflowEdgePath(edge.from, edge.to, positions)}
            className={active ? 'is-active' : undefined}
            markerEnd={`url(#${active ? 'wf-arr-active' : 'wf-arr'})`}
          />
        )
      })}
    </svg>
  )
}
