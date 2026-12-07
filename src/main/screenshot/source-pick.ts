export interface ScreenSourceCandidate {
  id: string
  displayId: string
  width: number
  height: number
}

/**
 * 多屏回退抓图时，优先按 display_id 精确匹配；没有 display_id 的旧系统再按宽高比找。
 * usedIds 防止两块同尺寸屏幕在回退路径里共用同一张图，导出时变成两张一样的截图。
 */
export function pickScreenSource(
  candidates: ScreenSourceCandidate[],
  displayId: string,
  width: number,
  height: number,
  usedIds: ReadonlySet<string>,
): ScreenSourceCandidate | null {
  const available = candidates.filter(
    (item) =>
      !usedIds.has(item.id) &&
      item.width > 0 &&
      item.height > 0,
  )
  if (available.length === 0) return null
  const preferred = available.find((item) => item.displayId === displayId)
  if (preferred) return preferred
  const ratio = width / height
  const fallback = available.find(
    (item) => Math.abs(item.width / item.height - ratio) < 0.02,
  )
  return fallback ?? (available.length === 1 ? available[0] : null)
}