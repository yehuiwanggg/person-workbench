import { pathKey } from './project-path'

/** 项目卡片顺序的纯逻辑：叠加已保存顺序、移动指定项目、清理存储值。不碰 DOM / localStorage，方便单测。 */
export function applyProjectOrder<T extends { path: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  if (order.length === 0) return [...items]
  const position = new Map<string, number>()
  order.forEach((path, index) => {
    const key = pathKey(path)
    if (key && !position.has(key)) position.set(key, index)
  })
  return items
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort((left, right) => {
      const leftPos = position.get(pathKey(left.item.path))
      const rightPos = position.get(pathKey(right.item.path))
      if (leftPos === undefined && rightPos === undefined) return left.originalIndex - right.originalIndex
      if (leftPos === undefined) return 1
      if (rightPos === undefined) return -1
      return leftPos - rightPos
    })
    .map((entry) => entry.item)
}

/**
 * 把可见项目按当前视觉顺序重新排一次并返回新的完整顺序；没有变化返回 null。
 * visiblePaths 是当前卡片顺序（0 开始的下标）；knownPaths 用来清掉已经不在工作区里的旧路径。
 */
export function moveProjectOrder(
  order: readonly string[],
  visiblePaths: readonly string[],
  sourcePath: string,
  targetIndex: number,
  knownPaths: readonly string[] = visiblePaths,
): string[] | null {
  const sourceKey = pathKey(sourcePath)
  const from = visiblePaths.findIndex((path) => pathKey(path) === sourceKey)
  if (from < 0) return null
  const target = Math.max(0, Math.min(visiblePaths.length - 1, targetIndex))
  if (target === from) return null
  const nextVisible = [...visiblePaths]
  const [moved] = nextVisible.splice(from, 1)
  if (!moved) return null
  nextVisible.splice(target, 0, moved)
  const visibleKeys = new Set(nextVisible.map(pathKey))
  const knownKeys = new Set(knownPaths.map(pathKey))
  const rest = order.filter((path) => {
    const key = pathKey(path)
    return !visibleKeys.has(key) && knownKeys.has(key)
  })
  const restKeys = new Set(rest.map(pathKey))
  for (const path of knownPaths) {
    const key = pathKey(path)
    if (visibleKeys.has(key) || restKeys.has(key)) continue
    rest.push(path)
    restKeys.add(key)
  }
  return [...nextVisible, ...rest]
}

/** 过滤 localStorage 中读到的原始值：只保留非空字符串并按路径去重。 */
export function sanitizeProjectOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) continue
    const key = pathKey(item)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}
