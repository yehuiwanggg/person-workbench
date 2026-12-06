import type { DevTreeEntry } from './dev-workbench'

/**
 * 文件树的增量合并工具。
 *
 * 树由磁盘监听驱动刷新：每次只重读变化的目录，然后按路径把新的兄弟节点
 * 合进旧树。未变化的节点保持原引用，React 就只更新差异的那几行，
 * 不会因为一次外部保存导致整棵树重建、选中/展开/滚动位置被重置。
 */
export function sameTreePath(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false
  return left.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() ===
    right.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function sameEntry(left: DevTreeEntry, right: DevTreeEntry): boolean {
  return (
    left.name === right.name &&
    left.dir === right.dir &&
    Boolean(left.more) === Boolean(right.more)
  )
}

function sameChildren(left: DevTreeEntry[] | undefined, right: DevTreeEntry[] | undefined): boolean {
  if (!left || !right) return !left && !right
  return left.length === right.length && left.every((entry, index) => entry === right[index])
}

/** 按顺序合并同目录的兄弟节点；返回旧数组中未变化的对象本身。 */
export function mergeTreeEntries(current: DevTreeEntry[], next: DevTreeEntry[]): DevTreeEntry[] {
  const byPath = new Map(current.map((entry) => [entry.path, entry]))
  const merged = next.map((entry) => {
    const previous = byPath.get(entry.path)
    if (!previous || previous.dir !== entry.dir) return entry
    // depth=1 的单目录刷新不会带孙辈 children。这里的“没有 children”
    // 表示这次没读，不是“目录变空了”，必须保留旧子项；只有显式空数组
    // 才是真的空了。
    const children =
      entry.children === undefined
        ? previous.children
        : previous.children
          ? mergeTreeEntries(previous.children, entry.children)
          : entry.children
    // 只有子项顺序和引用都完全一致才算没变，否则 React 会拿到陈旧行。
    if (sameEntry(previous, entry) && sameChildren(previous.children, children)) return previous
    return { ...entry, children }
  })
  return sameChildren(current, merged) ? current : merged
}

/**
 * 用某个目录的最新子项替换旧树里同路径目录的 children；
 * 传入根本身时替换最外层的兄弟节点。返回 [新树, 是否有变化]。
 */
export function replaceTreeDir(
  entries: DevTreeEntry[],
  root: string,
  dir: string,
  nextChildren: DevTreeEntry[],
): [DevTreeEntry[], boolean] {
  if (sameTreePath(root, dir)) {
    const merged = mergeTreeEntries(entries, nextChildren)
    return [merged, merged !== entries]
  }
  let changed = false
  const walk = (nodes: DevTreeEntry[]): DevTreeEntry[] => {
    let localChanged = false
    const result = nodes.map((node) => {
      if (sameTreePath(node.path, dir)) {
        const children = mergeTreeEntries(node.children ?? [], nextChildren)
        // 内容没变时保留原节点，避免一次刷新重建整条路径上的目录。
        if (node.children !== undefined && sameChildren(node.children, children)) return node
        localChanged = true
        return { ...node, children }
      }
      // 空 children 也代表“已加载但没有子项”，不能再递归生成新数组，
      // 否则每个空目录都会被当成变化，未变化的兄弟节点引用全部失效。
      if (!node.children || node.children.length === 0) return node
      const children = walk(node.children)
      if (children === node.children) return node
      localChanged = true
      return { ...node, children }
    })
    if (localChanged) changed = true
    return localChanged ? result : nodes
  }
  const next = walk(entries)
  return [next, changed]
}