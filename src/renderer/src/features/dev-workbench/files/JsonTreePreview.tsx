import { memo, useMemo, useState } from 'react'
import { parseStructured, type StructuredKind } from './structured'

interface Props {
  text: string
  structured: StructuredKind
}

// 单个容器默认最多渲染 200 个子节点，避免 512KB 单行 JSON（例如几十万个数组元素）
// 一次挂满 DOM；需要时按批展开。YAML 锚点可以造出自引用对象，用祖先集合截断。
const MAX_VISIBLE_CHILDREN = 200
const CHILD_BATCH = 200
const MAX_DEPTH = 64

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null
}

function primitiveText(value: unknown): { text: string; tone: string } {
  if (value === null) return { text: 'null', tone: 'null' }
  if (typeof value === 'string') return { text: JSON.stringify(value), tone: 'string' }
  if (typeof value === 'number') return { text: String(value), tone: 'number' }
  if (typeof value === 'boolean') return { text: String(value), tone: 'boolean' }
  return { text: String(value), tone: 'other' }
}

function entriesOf(value: Record<string, unknown> | unknown[]): Array<[string, unknown]> {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as [string, unknown])
    : Object.entries(value)
}

interface NodeProps {
  value: unknown
  label?: string
  indexed?: boolean
  depth: number
  ancestors: ReadonlySet<object>
}

function TreeNode({ value, label, indexed = false, depth, ancestors }: NodeProps): JSX.Element {
  const [open, setOpen] = useState(depth < 2)
  const [visibleCount, setVisibleCount] = useState(MAX_VISIBLE_CHILDREN)
  const labelNode = label !== undefined ? (
    <span className="dev-json-key">
      {indexed ? `[${label}]` : label}
      <span className="dev-json-colon">:</span>
    </span>
  ) : null

  if (!isContainer(value)) {
    const primitive = primitiveText(value)
    return (
      <div className="dev-json-row">
        {labelNode}
        <span className={`dev-json-value is-${primitive.tone}`}>{primitive.text}</span>
      </div>
    )
  }
  if (ancestors.has(value)) {
    return (
      <div className="dev-json-row">
        {labelNode}
        <span className="dev-json-summary">↻ 循环引用</span>
      </div>
    )
  }
  if (depth >= MAX_DEPTH) {
    return (
      <div className="dev-json-row">
        {labelNode}
        <span className="dev-json-summary">嵌套过深，请切换文本查看</span>
      </div>
    )
  }

  const entries = entriesOf(value)
  const brackets = Array.isArray(value) ? ['[', ']'] : ['{', '}']
  const summary = Array.isArray(value) ? `${entries.length} 项` : `${entries.length} 个键`
  const shown = entries.slice(0, visibleCount)
  const nextAncestors = new Set(ancestors)
  nextAncestors.add(value)
  const isArray = Array.isArray(value)

  return (
    <div className="dev-json-node">
      <div className="dev-json-row">
        <button
          type="button"
          className="dev-json-toggle"
          aria-expanded={open}
          aria-label={open ? `折叠 ${label ?? '根节点'}` : `展开 ${label ?? '根节点'}`}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? '▾' : '▸'}
        </button>
        {labelNode}
        <span className="dev-json-brace">{brackets[0]}</span>
        {open ? null : (
          <>
            <span className="dev-json-summary">{summary}</span>
            <span className="dev-json-brace">{brackets[1]}</span>
          </>
        )}
      </div>
      {open ? (
        <div className="dev-json-children">
          {shown.map(([key, child]) => (
            <TreeNode
              key={key}
              value={child}
              label={key}
              indexed={isArray}
              depth={depth + 1}
              ancestors={nextAncestors}
            />
          ))}
          {entries.length > visibleCount ? (
            <button
              type="button"
              className="dev-json-more"
              onClick={() => setVisibleCount((current) => current + CHILD_BATCH)}
            >
              显示更多（剩余 {entries.length - visibleCount} 项）
            </button>
          ) : null}
          <div className="dev-json-row dev-json-close">
            <span className="dev-json-brace">{brackets[1]}</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

// JSON/YAML 树形预览：折叠展开、类型着色；解析失败时提示可切回文本查看。
export default memo(function JsonTreePreview({ text, structured }: Props): JSX.Element {
  const parsed = useMemo(() => parseStructured(text, structured), [text, structured])
  if (!parsed.ok) {
    return (
      <div className="dev-file-empty">
        <span>{structured === 'json' ? 'JSON' : 'YAML'} 解析失败：{parsed.error}</span>
        <span>可以切换到“文本”查看原文。</span>
      </div>
    )
  }
  return (
    <div className="dev-json-tree" role="tree" aria-label="结构化数据预览">
      <TreeNode value={parsed.value} depth={0} ancestors={new Set()} />
    </div>
  )
})
