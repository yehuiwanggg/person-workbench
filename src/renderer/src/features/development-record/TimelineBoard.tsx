import type { CSSProperties } from 'react'
import type { DevelopmentNode } from '../../../../shared/development-record'
import {
  RECORD_NODE_H,
  RECORD_NODE_W,
  type PlacedNode,
  type RecordLayout
} from './record-layout'

interface TimelineBoardProps {
  layout: RecordLayout
  selected: string
  onSelect: (id: string) => void
  /** 每个节点正在发生的编辑数；只有运行中节点会显示在气泡里。 */
  editCounts?: ReadonlyMap<string, number>
}

function connectorPath(point: PlacedNode): string | null {
  const parent = point.parent
  if (!parent) {
    // 分页只加载了后半段时，父节点可能不在本页：用一段虚线提示「上面还有历史」。
    return point.orphan ? `M ${point.anchorX} ${point.y - 34} L ${point.anchorX} ${point.y}` : null
  }
  if (point.side === 'center') {
    return `M ${parent.anchorX} ${parent.y} L ${point.anchorX} ${point.y}`
  }
  const middle = (parent.y + point.y) / 2
  return `M ${parent.anchorX} ${parent.y} C ${parent.anchorX} ${middle}, ${point.anchorX} ${middle}, ${point.anchorX} ${point.y}`
}

function nodeStyle(point: PlacedNode): CSSProperties {
  return {
    left: point.cardLeft,
    top: point.y - RECORD_NODE_H / 2,
    width: RECORD_NODE_W,
    height: RECORD_NODE_H
  }
}

function bubbleEdge(point: PlacedNode): number {
  return point.side === 'left' ? point.cardLeft + RECORD_NODE_W : point.cardLeft
}

function nodeMeta(node: DevelopmentNode): string {
  const sessions = node.sessionCount > 0 ? `${node.sessionCount} 个会话` : '未开始'
  return `${node.state || '等待指令'} · ${sessions}`
}

export function TimelineBoard({ layout, selected, onSelect, editCounts }: TimelineBoardProps): JSX.Element {
  return (
    <div className="rec-stage" style={{ width: layout.width, height: layout.height }}>
      <svg className="rec-lines" width={layout.width} height={layout.height} aria-hidden="true">
        <line
          className="rec-axis"
          x1={layout.axisX}
          y1={20}
          x2={layout.axisX}
          y2={layout.height - 28}
        />
        <line
          className="rec-trunk-glow"
          x1={layout.trunkX}
          y1={layout.trunkTop - 18}
          x2={layout.trunkX}
          y2={layout.trunkBottom + 18}
        />
        <line
          className="rec-trunk"
          x1={layout.trunkX}
          y1={layout.trunkTop}
          x2={layout.trunkX}
          y2={layout.trunkBottom}
        />
        <circle className="rec-trunk-cap" cx={layout.trunkX} cy={layout.trunkBottom} r={4} />
        {layout.days.map((day) => (
          <g key={day.key} className="rec-day-tick">
            <line x1={layout.axisX} y1={day.y} x2={layout.axisX + 12} y2={day.y} />
          </g>
        ))}
        {layout.placed.map((point) => {
          const path = connectorPath(point)
          if (!path) return null
          return (
            <path
              key={point.node.id}
              className={`rec-link tone-${point.tone}${point.orphan ? ' is-orphan' : ''}`}
              d={path}
            />
          )
        })}
        {layout.placed.map((point) => (
          <line
            key={`spur-${point.node.id}`}
            className={`rec-spur tone-${point.tone}`}
            x1={point.anchorX}
            y1={point.y}
            x2={bubbleEdge(point)}
            y2={point.y}
          />
        ))}
      </svg>
      {layout.days.map((day) => (
        <span
          key={day.key}
          className="rec-day-label"
          style={{ left: 14, top: day.y - 8 }}
          title={day.full}
        >
          {day.label}
        </span>
      ))}
      {layout.placed.map((point) => (
        <button
          key={`dot-${point.node.id}`}
          type="button"
          className={[
            'rec-dot',
            `tone-${point.tone}`,
            point.current ? 'is-current' : '',
            point.node.state === '进行中' ? 'is-running' : '',
            point.node.id === selected ? 'is-selected' : ''
          ].filter(Boolean).join(' ')}
          style={{ left: point.anchorX - 11, top: point.y - 11 }}
          aria-label={`查看 ${point.node.title || '等待首条指令'}`}
          aria-pressed={point.node.id === selected}
          onClick={() => onSelect(point.node.id)}
        >
          <span className="rec-dot-core" aria-hidden="true" />
        </button>
      ))}
      {layout.placed.map((point) => {
        const edits = editCounts?.get(point.node.id) ?? 0
        return (
          <button
            key={point.node.id}
            type="button"
            data-node-id={point.node.id}
            className={[
              'rec-node',
              `tone-${point.tone}`,
              `side-${point.side}`,
              point.current ? 'is-current' : '',
              point.node.id === selected ? 'is-selected' : '',
              point.node.state === '进行中' ? 'is-running' : '',
              edits > 0 ? 'has-edits' : ''
            ].filter(Boolean).join(' ')}
            style={nodeStyle(point)}
            aria-pressed={point.node.id === selected}
            onClick={() => onSelect(point.node.id)}
          >
            <span className="rec-node-copy">
              <span className="rec-node-title">{point.node.title || '等待首条指令'}</span>
              <span className="rec-node-meta">{nodeMeta(point.node)}</span>
            </span>
            {point.current ? <span className="rec-node-now">当前</span> : null}
            {edits > 0 ? (
              <span
              className={`rec-node-edits${point.node.state === '进行中' ? ' is-live' : ''}`}
              title={point.node.state === '进行中' ? `正在编辑 ${edits} 处` : `这轮开发编辑了 ${edits} 处`}
            >
                <i aria-hidden="true" />
                编辑流 {edits}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}