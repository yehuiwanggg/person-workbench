import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { DevFindItem, DevGrepItem, DevTreeEntry } from '../../../../shared/dev-workbench'
import { baseName } from './dev-workbench-ui'
import { TreeMore, type TreePage } from './files/TreeRow'

interface Props {
  width: number
  root: string | null
  treePage: TreePage | undefined
  onLoadMore: (path: string) => void
  treeError: string | null
  query: string
  onQuery: (value: string) => void
  searching: boolean
  searchError: string | null
  searchTruncated: boolean
  results: DevFindItem[] | null
  hits: DevGrepItem[] | null
  selected: string | null
  activeHitLine?: number | null
  matchCase?: boolean
  wholeWord?: boolean
  regex?: boolean
  onToggleMatchCase?: () => void
  onToggleWholeWord?: () => void
  onToggleRegex?: () => void
  onOpenResult: (item: DevFindItem) => void
  onOpenHit: (item: DevGrepItem) => void
  onResultMenu: (event: ReactMouseEvent<HTMLElement>, item: DevFindItem) => void
  onTreeMenu: (event: ReactMouseEvent<HTMLElement>) => void
  onMenuAt: (x: number, y: number) => void
  renderTree: (entry: DevTreeEntry) => ReactNode
  serverSlot?: ReactNode
}

// 把命中行里的关键词包成 <mark>：服务端只给整行文本，这里按与搜索相同的规则切分，
// 保证「大小写/整词/正则」三个开关打开时高亮范围和真实命中一致。
function highlightLine(
  text: string,
  query: string,
  options: { matchCase?: boolean; wholeWord?: boolean; regex?: boolean } = {},
): ReactNode {
  const needle = query.trim()
  if (!needle) return text
  let source = options.regex ? needle : needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (options.wholeWord) source = `\\b(?:${source})\\b`
  let pattern: RegExp
  try {
    pattern = new RegExp(source, `g${options.matchCase ? '' : 'i'}`)
  } catch {
    return text
  }
  const parts: ReactNode[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (match[0].length === 0) break
    if (at > last) parts.push(text.slice(last, at))
    parts.push(<mark key={key++}>{match[0]}</mark>)
    last = at + match[0].length
  }
  if (!parts.length) return text
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

// 左栏文件区：内容搜索命中/文件名结果/目录树 + 发布 slot；读取和动作都由面板/hook 提供。
export function WorkbenchSidebar({
  width,
  root,
  treePage,
  onLoadMore,
  treeError,
  query,
  onQuery,
  searching,
  searchError,
  searchTruncated,
  results,
  hits,
  selected,
  activeHitLine = null,
  matchCase = false,
  wholeWord = false,
  regex = false,
  onToggleMatchCase,
  onToggleWholeWord,
  onToggleRegex,
  onOpenResult,
  onOpenHit,
  onResultMenu,
  onTreeMenu,
  onMenuAt,
  renderTree,
  serverSlot,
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
          <div className="dev-search-flags">
            <button
              type="button"
              className={`dev-search-flag${matchCase ? ' is-on' : ''}`}
              title="区分大小写"
              aria-label="区分大小写"
              aria-pressed={matchCase}
              onClick={onToggleMatchCase}
            >
              Aa
            </button>
            <button
              type="button"
              className={`dev-search-flag${wholeWord ? ' is-on' : ''}`}
              title="整词匹配"
              aria-label="整词匹配"
              aria-pressed={wholeWord}
              onClick={onToggleWholeWord}
            >
              ab
            </button>
            <button
              type="button"
              className={`dev-search-flag${regex ? ' is-on' : ''}`}
              title="正则匹配"
              aria-label="正则匹配"
              aria-pressed={regex}
              onClick={onToggleRegex}
            >
              .*
            </button>
          </div>
          {trimmed ? (
            <span className="dev-search-count">
              {searching ? '搜索中…' : [hitList.length ? `${hitList.length} 处` : '', resultList.length ? `${resultList.length} 个文件名` : ''].filter(Boolean).join(' / ') || '0'}
            </span>
          ) : null}
          {!trimmed ? (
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
          ) : null}
        </div>
        <div
          className="dev-tree"
          onContextMenu={(event) => {
            if ((event.target as HTMLElement).closest('.tree-row')) return
            onTreeMenu(event)
          }}
        >
          {trimmed ? (
            searching ? (
              <div className="dev-note">搜索中…</div>
            ) : (
              <>
                {searchError ? <div className="dev-note error">{searchError}</div> : null}
                {searchTruncated ? <div className="dev-note">仅显示部分结果，可缩小搜索范围。</div> : null}
                {hitGroups.map((group) => (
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
                          <span className="dev-hit-text">
                            {highlightLine(item.text, trimmed, { matchCase, wholeWord, regex })}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                ))}
                {hitList.length && resultList.length ? <div className="dev-note">文件名</div> : null}
                {resultList.map((item) => (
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
                ))}
                {!searchError && !hitList.length && !resultList.length ? (
                  <div className="dev-note">没有匹配的内容或文件名</div>
                ) : null}
              </>
            )
          ) : (
            <>
              {treeError ? <div className="dev-note error">{treeError}</div> : null}
              {root && !treePage && !treeError ? <div className="dev-note">读取目录…</div> : null}
              {treePage?.entries.map(renderTree)}
              {root && treePage?.hasMore ? <TreeMore depth={0} onClick={() => onLoadMore(root)} /> : null}
            </>
          )}
        </div>
      </section>
      {serverSlot}
    </aside>
  )
}
