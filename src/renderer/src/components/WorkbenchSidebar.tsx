import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { DevFindItem, DevTreeEntry } from '../../../shared/dev-workbench'
import { baseName } from '../lib/dev-workbench-ui'

interface Props {
  width: number
  root: string | null
  tree: DevTreeEntry[] | null
  treeError: string | null
  query: string
  onQuery: (value: string) => void
  searching: boolean
  results: DevFindItem[] | null
  selected: string | null
  onOpenResult: (item: DevFindItem) => void
  onResultMenu: (event: ReactMouseEvent<HTMLElement>, item: DevFindItem) => void
  onTreeMenu: (event: ReactMouseEvent<HTMLElement>) => void
  onMenuAt: (x: number, y: number) => void
  renderTree: (entry: DevTreeEntry) => ReactNode
  publishSlot?: ReactNode
}

// 左栏文件区：搜索/结果/目录树 + 发布 slot；读取和动作都由面板/hook 提供。
export function WorkbenchSidebar({
  width,
  root,
  tree,
  treeError,
  query,
  onQuery,
  searching,
  results,
  selected,
  onOpenResult,
  onResultMenu,
  onTreeMenu,
  onMenuAt,
  renderTree,
  publishSlot,
}: Props) {
  return (
    <aside className="dev-side" style={{ width }}>
      <section className="dev-section dev-files">
        <div className="dev-section-head">
          <span>文件</span>
          <input
            className="dev-search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="搜索文件"
            spellCheck={false}
            disabled={!root}
          />
          <button
            type="button"
            className="dev-files-more"
            title="文件操作"
            disabled={!root}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              onMenuAt(rect.right - 190, rect.bottom + 4)
            }}
          >
            ⋯
          </button>
        </div>
        <div
          className="dev-tree"
          onContextMenu={(event) => {
            if ((event.target as HTMLElement).closest('.tree-row')) return
            onTreeMenu(event)
          }}
        >
          {treeError ? <div className="dev-note error">{treeError}</div> : null}
          {!tree && !treeError ? <div className="dev-note">读取目录…</div> : null}
          {query.trim() ? (
            searching ? (
              <div className="dev-note">搜索中…</div>
            ) : results && results.length ? (
              results.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  className={`tree-row tree-result${selected === item.path ? ' is-selected' : ''}`}
                  title={item.path}
                  onClick={() => onOpenResult(item)}
                  onContextMenu={(event) => onResultMenu(event, item)}
                >
                  <span className="tree-name">{item.rel || item.name || baseName(item.path)}</span>
                  <span className="tree-path">{item.path}</span>
                </button>
              ))
            ) : (
              <div className="dev-note">没有匹配的文件</div>
            )
          ) : (
            tree?.map(renderTree)
          )}
        </div>
      </section>
      {publishSlot}
    </aside>
  )
}
