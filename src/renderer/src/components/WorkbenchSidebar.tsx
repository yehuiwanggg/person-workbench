import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { DevFindItem, DevGrepItem, DevTreeEntry } from '../../../shared/dev-workbench'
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
  hits: DevGrepItem[] | null
  selected: string | null
  activeHitLine?: number | null
  onOpenResult: (item: DevFindItem) => void
  onOpenHit: (item: DevGrepItem) => void
  onResultMenu: (event: ReactMouseEvent<HTMLElement>, item: DevFindItem) => void
  onTreeMenu: (event: ReactMouseEvent<HTMLElement>) => void
  onMenuAt: (x: number, y: number) => void
  renderTree: (entry: DevTreeEntry) => ReactNode
  publishSlot?: ReactNode
}

// 把命中行里的关键词包成 <mark>：服务端只给整行文本，这里按查询词切分。
function highlightLine(text: string, query: string): ReactNode {
  const needle = query.trim()
  if (!needle) return text
  const lower = text.toLowerCase()
  const target = needle.toLowerCase()
  const parts: ReactNode[] = []
  let start = 0
  let found = lower.indexOf(target)
  let key = 0
  while (found >= 0) {
    if (found > start) parts.push(text.slice(start, found))
    parts.push(<mark key={key++}>{text.slice(found, found + target.length)}</mark>)
    start = found + target.length
    found = lower.indexOf(target, start)
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}

// 左栏文件区：内容搜索命中/文件名结果/目录树 + 发布 slot；读取和动作都由面板/hook 提供。
export function WorkbenchSidebar({
  width,
  root,
  tree,
  treeError,
  query,
  onQuery,
  searching,
  results,
  hits,
  selected,
  activeHitLine = null,
  onOpenResult,
  onOpenHit,
  onResultMenu,
  onTreeMenu,
  onMenuAt,
  renderTree,
  publishSlot,
}: Props) {
  const trimmed = query.trim()
  const hitList = hits ?? []
  const resultList = results ?? []
  // 搜索命中按文件分组：同一文件只显示一次路径，下面列命中行，避免几十条结果糊成一片。
  const hitGroups: { path: string; rel: string; items: DevGrepItem[] }[] = []
  const groupIndex = new Map<string, number>()
  for (const item of hitList) {
    let at = groupIndex.get(item.path)
    if (at === undefined) {
      at = hitGroups.length
      groupIndex.set(item.path, at)
      hitGroups.push({ path: item.path, rel: item.rel || item.name, items: [] })
    }
    hitGroups[at].items.push(item)
  }
  return (
    <aside className="dev-side" style={{ width }}>
      <section className="dev-section dev-files">
        <div className="dev-section-head">
          <span>文件</span>
          <div className="dev-search-box">
            <input
              className="dev-search"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder="搜索文件内容"
              spellCheck={false}
              disabled={!root}
            />
            {trimmed ? (
              <button
                type="button"
                className="dev-search-clear"
                title="清除搜索"
                aria-label="清除搜索"
                onClick={() => onQuery('')}
              >
                ×
              </button>
            ) : null}
          </div>
          {trimmed ? (
            <span className="dev-search-count">
              {searching ? '搜索中…' : hitList.length ? `${hitList.length} 处` : resultList.length ? `${resultList.length} 个文件` : '0'}
            </span>
          ) : null}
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
          {trimmed ? (
            searching ? (
              <div className="dev-note">搜索中…</div>
            ) : hitList.length ? (
              hitGroups.map((group) => (
                <div className="dev-hit-group" key={group.path}>
                  <div className={`dev-hit-file${selected === group.path ? ' is-selected' : ''}`} title={group.path}>
                    {group.rel}
                  </div>
                  {group.items.map((item) => (
                    <button
                      key={`${item.path}:${item.line}`}
                      type="button"
                      className={`dev-hit${selected === item.path && activeHitLine === item.line ? ' is-selected' : ''}`}
                      title={`${item.path}:${item.line}`}
                      onClick={() => onOpenHit(item)}
                    >
                      <span className="dev-hit-line">
                        <b>{item.line}</b>
                        <span className="dev-hit-text">{highlightLine(item.text, trimmed)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ))
            ) : resultList.length ? (
              resultList.map((item) => (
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
              <div className="dev-note">没有匹配的内容或文件名</div>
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
