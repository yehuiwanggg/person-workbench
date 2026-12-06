import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import type { DevTreeEntry } from '../../../../../shared/dev-workbench'
import { pathKey } from '../project-path'

export interface TreePage {
  entries: DevTreeEntry[]
  hasMore: boolean
}

export function TreeMore({ depth, onClick }: { depth: number; onClick: () => void }): ReactElement {
  return (
    <button type="button" className="tree-row tree-load-more" style={{ paddingLeft: 26 + depth * 13 }} onClick={onClick}>
      加载更多
    </button>
  )
}

export interface TreeRowProps {
  entry: DevTreeEntry
  depth: number
  expanded: Record<string, boolean>
  pages: ReadonlyMap<string, TreePage>
  onLoadMore: (path: string) => void
  selected: string | null
  onToggle: (entry: DevTreeEntry) => void
  onSelect: (path: string) => void
  onOpen: (path: string) => void
  onMenu: (event: ReactMouseEvent<HTMLElement>, entry: DevTreeEntry) => void
}

export function TreeRow(props: TreeRowProps): ReactElement {
  const {
    entry,
    depth,
    expanded,
    pages,
    onLoadMore,
    selected,
    onToggle,
    onSelect,
    onOpen,
    onMenu,
  } = props
  const open = Boolean(expanded[pathKey(entry.path)])
  const page = entry.dir && open ? pages.get(pathKey(entry.path)) : undefined
  const activate = (): void => {
    if (entry.dir) onToggle(entry)
    else {
      onSelect(entry.path)
      onOpen(entry.path)
    }
  }
  return (
    <div>
      <div
        className={`tree-row${selected === entry.path ? ' is-selected' : ''}`}
        style={{ paddingLeft: 7 + depth * 13 }}
        title={entry.path}
        role="button"
        aria-expanded={entry.dir ? open : undefined}
        tabIndex={0}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            activate()
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onMenu(event, entry)
        }}
      >
        <span className="tree-caret">{entry.dir ? (open ? '▾' : '▸') : ''}</span>
        {entry.dir ? (
          <svg
            className={`tree-folder${open ? ' is-open' : ''}`}
            viewBox="0 0 16 16"
            width="14"
            height="14"
            aria-hidden="true"
          >
            <path d="M1.6 3.4c0-.7.5-1.2 1.2-1.2h3.1l1.5 1.5h5.8c.7 0 1.2.5 1.2 1.2v1H1.6v-2.5Z" fill="#d9a521" />
            <path d="M1.6 4.9h12.8v7.5c0 .7-.5 1.2-1.2 1.2H2.8c-.7 0-1.2-.5-1.2-1.2V4.9Z" fill="#f0c24b" />
            <path d="M1.6 4.9h12.8v1.1H1.6V4.9Z" fill="#f7d878" />
          </svg>
        ) : null}
        <span className={`tree-name${entry.dir ? ' is-dir' : ''}`}>{entry.name}</span>
      </div>
      {page?.entries.map((child) => (
        <TreeRow
          key={child.path}
          entry={child}
          depth={depth + 1}
          expanded={expanded}
          pages={pages}
          onLoadMore={onLoadMore}
          selected={selected}
          onToggle={onToggle}
          onSelect={onSelect}
          onOpen={onOpen}
          onMenu={onMenu}
        />
      ))}
      {page?.hasMore ? <TreeMore depth={depth + 1} onClick={() => onLoadMore(entry.path)} /> : null}
    </div>
  )
}
