import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react'
import type { DevRunnable, DevTreeEntry } from '../../../../../shared/dev-workbench'

export interface TreeRowProps {
  entry: DevTreeEntry
  depth: number
  expanded: Record<string, boolean>
  selected: string | null
  onToggle: (entry: DevTreeEntry) => void
  onSelect: (path: string) => void
  onOpen: (path: string) => void
  onMenu: (event: ReactMouseEvent<HTMLElement>, entry: DevTreeEntry) => void
  project?: DevRunnable | null
  serverStatus?: string | null
  projectFor?: (path: string) => DevRunnable | null
  serverStatusFor?: (path: string) => string | null
  onLaunch?: (item: DevRunnable) => void
  onStop?: (path: string) => void
  onConfig?: (item: DevRunnable) => void
}

export function TreeRow(props: TreeRowProps): ReactElement {
  const {
    entry,
    depth,
    expanded,
    selected,
    onToggle,
    onSelect,
    onOpen,
    onMenu,
    project,
    serverStatus,
    onLaunch,
    onStop,
    onConfig,
  } = props
  const open = Boolean(expanded[entry.path])
  const running = serverStatus === 'running'
  const starting = serverStatus === 'starting' || serverStatus === 'installing'
  const miniprogram = Boolean(project?.miniprogram)
  const launchable = Boolean(project?.runnable) && !miniprogram
  const actionTitle = miniprogram
    ? '微信小程序：配置构建命令'
    : !launchable
      ? '配置启动命令'
      : running
        ? '停止'
        : starting
          ? '启动中…'
          : '启动'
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
        {project ? (
          <span
            className={`tree-run${running ? ' is-running' : ''}${starting ? ' is-starting' : ''}${miniprogram ? ' is-mini' : ''}${!launchable && !miniprogram ? ' is-config' : ''}`}
            role="button"
            tabIndex={0}
            title={actionTitle}
            aria-label={actionTitle}
            onClick={(event) => {
              event.stopPropagation()
              if (miniprogram) onLaunch?.(project)
              else if (!launchable) onConfig?.(project)
              else if (running || starting) onStop?.(entry.path)
              else onLaunch?.(project)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              if (miniprogram) onLaunch?.(project)
              else if (running || starting) onStop?.(entry.path)
              else onLaunch?.(project)
            }}
          >
            {starting ? '◌' : running ? '■' : miniprogram ? '▣' : '▶'}
          </span>
        ) : null}
        {entry.more ? <span className="tree-more">…</span> : null}
      </div>
      {entry.dir && open && entry.children
        ? entry.children.map((child) => (
            <TreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              expanded={expanded}
              selected={selected}
              onToggle={onToggle}
              onSelect={onSelect}
              onOpen={onOpen}
              onMenu={onMenu}
              project={props.projectFor?.(child.path) ?? null}
              serverStatus={props.serverStatusFor?.(child.path) ?? null}
              projectFor={props.projectFor}
              serverStatusFor={props.serverStatusFor}
              onLaunch={onLaunch}
              onStop={onStop}
              onConfig={onConfig}
            />
          ))
        : null}
    </div>
  )
}