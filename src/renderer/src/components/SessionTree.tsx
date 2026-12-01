import type { ReactElement } from 'react'
import type {
  SessionSelection,
  SessionWorkbenchNode,
} from '../lib/session-center-model'

interface Props {
  nodes: SessionWorkbenchNode[]
  selection: SessionSelection
  onSelect: (selection: SessionSelection) => void
}

export function SessionTree({ nodes, selection, onSelect }: Props): ReactElement {
  return (
    <nav className="session-tree" aria-label="会话分类">
      {nodes.map((node) => {
        const allSelected = selection.workbench === node.id && selection.cwd === null
        return (
          <section key={node.id} className="session-tree-workbench">
            <button
              type="button"
              className={`session-tree-workbench-row${allSelected ? ' is-active' : ''}`}
              onClick={() => onSelect({ workbench: node.id, cwd: null })}
            >
              <span className="session-tree-name">{node.label}</span>
              <span className="session-tree-count">{node.count}</span>
            </button>
            {node.groups.length > 0 ? (
              <div className="session-tree-projects">
                {node.groups.map((group) => {
                  const active = selection.workbench === node.id && selection.cwd === group.key
                  return (
                    <button
                      key={group.key || '__none__'}
                      type="button"
                      className={`session-tree-project${active ? ' is-active' : ''}`}
                      title={group.path || '未关联项目'}
                      onClick={() => onSelect({ workbench: node.id, cwd: group.key })}
                    >
                      <span className="session-tree-project-label">{group.label}</span>
                      <span className="session-tree-count">{group.sessions.length}</span>
                      {group.path ? <span className="session-tree-project-path">{group.path}</span> : null}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </section>
        )
      })}
    </nav>
  )
}