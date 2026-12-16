export type WorkflowNodeKey =
  | '主题与脚本'
  | '剧本拆解'
  | '分镜设计'
  | '画面生成'
  | '配音生成'
  | '音乐生成'
  | '字幕生成'
  | '合成剪辑'
  | '成片导出'

export type WorkflowIconKey =
  | 'input'
  | 'script'
  | 'storyboard'
  | 'picture'
  | 'voice'
  | 'music'
  | 'subtitle'
  | 'compose'
  | 'export'

export interface WorkflowPosition {
  x: number
  y: number
}

export type WorkflowPositions = Record<WorkflowNodeKey, WorkflowPosition>

export interface WorkflowNodeDef {
  key: WorkflowNodeKey
  icon: WorkflowIconKey
  x: number
  y: number
}

export interface WorkflowNodeStatus {
  dot: 'run' | 'start' | 'err' | 'idle'
  text: string
  cost: string
  badge: string
  sub: string
}

export interface WorkflowViewport {
  x: number
  y: number
  scale: number
}

export interface WorkflowBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export const WORKFLOW_NODE_WIDTH = 176
export const WORKFLOW_NODE_HEIGHT = 86
export const WORKFLOW_MIN_SCALE = 0.45
export const WORKFLOW_MAX_SCALE = 1.8
const LAYOUT_STORAGE_PREFIX = 'person-workbench.video.workflow.layout.v1'

/** 默认布局按 960×560 设计；节点位置与尺寸都作为世界坐标使用。 */
export const WORKFLOW_NODES: WorkflowNodeDef[] = [
  { key: '主题与脚本', icon: 'input', x: 20, y: 214 },
  { key: '剧本拆解', icon: 'script', x: 220, y: 84 },
  { key: '分镜设计', icon: 'storyboard', x: 220, y: 226 },
  { key: '画面生成', icon: 'picture', x: 430, y: 44 },
  { key: '配音生成', icon: 'voice', x: 430, y: 160 },
  { key: '音乐生成', icon: 'music', x: 430, y: 276 },
  { key: '字幕生成', icon: 'subtitle', x: 430, y: 392 },
  { key: '合成剪辑', icon: 'compose', x: 640, y: 166 },
  { key: '成片导出', icon: 'export', x: 640, y: 332 },
]

export const WORKFLOW_EDGES: Array<{ from: WorkflowNodeKey; to: WorkflowNodeKey }> = [
  { from: '主题与脚本', to: '剧本拆解' },
  { from: '剧本拆解', to: '分镜设计' },
  { from: '分镜设计', to: '画面生成' },
  { from: '分镜设计', to: '配音生成' },
  { from: '分镜设计', to: '音乐生成' },
  { from: '分镜设计', to: '字幕生成' },
  { from: '画面生成', to: '合成剪辑' },
  { from: '配音生成', to: '合成剪辑' },
  { from: '音乐生成', to: '合成剪辑' },
  { from: '字幕生成', to: '合成剪辑' },
  { from: '合成剪辑', to: '成片导出' },
]

export function defaultWorkflowPositions(): WorkflowPositions {
  return WORKFLOW_NODES.reduce((result, node) => {
    result[node.key] = { x: node.x, y: node.y }
    return result
  }, {} as WorkflowPositions)
}

export function clampWorkflowScale(scale: number): number {
  return Math.min(WORKFLOW_MAX_SCALE, Math.max(WORKFLOW_MIN_SCALE, Number.isFinite(scale) ? scale : 1))
}

export function normalizeWorkflowPositions(raw: unknown): WorkflowPositions {
  const defaults = defaultWorkflowPositions()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const source = raw as Record<string, unknown>
  for (const node of WORKFLOW_NODES) {
    const item = source[node.key]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const position = item as Record<string, unknown>
    if (typeof position.x === 'number' && Number.isFinite(position.x) && typeof position.y === 'number' && Number.isFinite(position.y)) {
      defaults[node.key] = {
        x: Math.max(-1200, Math.min(2400, Math.round(position.x))),
        y: Math.max(-1200, Math.min(2400, Math.round(position.y))),
      }
    }
  }
  return defaults
}

interface LayoutStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function layoutStorage(): LayoutStorage | null {
  const candidate = (globalThis as { localStorage?: LayoutStorage }).localStorage
  return candidate ?? null
}

export function loadWorkflowPositions(rootKey: string): WorkflowPositions {
  try {
    const raw = layoutStorage()?.getItem(`${LAYOUT_STORAGE_PREFIX}:${rootKey}`)
    return normalizeWorkflowPositions(raw ? JSON.parse(raw) as unknown : null)
  } catch {
    return defaultWorkflowPositions()
  }
}

export function saveWorkflowPositions(rootKey: string, positions: WorkflowPositions): void {
  try {
    layoutStorage()?.setItem(`${LAYOUT_STORAGE_PREFIX}:${rootKey}`, JSON.stringify(positions))
  } catch {
    // 隐私模式或存储被禁用时忽略；仅失去布局记忆，不影响画布操作。
  }
}

export function clearWorkflowPositions(rootKey: string): void {
  try {
    layoutStorage()?.removeItem(`${LAYOUT_STORAGE_PREFIX}:${rootKey}`)
  } catch {
    // 同上。
  }
}

export function workflowBounds(positions: WorkflowPositions): WorkflowBounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of WORKFLOW_NODES) {
    const position = positions[node.key]
    minX = Math.min(minX, position.x)
    minY = Math.min(minY, position.y)
    maxX = Math.max(maxX, position.x + WORKFLOW_NODE_WIDTH)
    maxY = Math.max(maxY, position.y + WORKFLOW_NODE_HEIGHT)
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

/** 在画布可用区域内居中并缩放节点集合；顶部给缩放工具条留空间。 */
export function fitWorkflowViewport(
  viewportWidth: number,
  viewportHeight: number,
  positions: WorkflowPositions,
): WorkflowViewport {
  const width = Math.max(180, viewportWidth)
  const height = Math.max(160, viewportHeight)
  const bounds = workflowBounds(positions)
  const paddingX = 32
  const top = 68
  const bottom = 32
  const availableWidth = Math.max(120, width - paddingX * 2)
  const availableHeight = Math.max(120, height - top - bottom)
  const rawScale = Math.min(availableWidth / Math.max(1, bounds.width), availableHeight / Math.max(1, bounds.height), 1.05)
  const scale = clampWorkflowScale(rawScale)
  const contentWidth = bounds.width * scale
  const contentHeight = bounds.height * scale
  return {
    x: paddingX + (availableWidth - contentWidth) / 2 - bounds.minX * scale,
    y: top + (availableHeight - contentHeight) / 2 - bounds.minY * scale,
    scale,
  }
}

/** 节点拖拽时应保持在同一世界坐标；用于方向键微调。 */
export function moveWorkflowNode(
  positions: WorkflowPositions,
  key: WorkflowNodeKey,
  x: number,
  y: number,
): WorkflowPositions {
  return {
    ...positions,
    [key]: {
      x: Math.max(-1200, Math.min(2400, Math.round(x))),
      y: Math.max(-1200, Math.min(2400, Math.round(y))),
    },
  }
}

/** 动态连线：左右相邻走水平贝塞尔，同列上下走垂直贝塞尔。 */
export function workflowEdgePath(
  from: WorkflowNodeKey,
  to: WorkflowNodeKey,
  positions: WorkflowPositions,
): string {
  const source = positions[from]
  const target = positions[to]
  const horizontal = target.x >= source.x + WORKFLOW_NODE_WIDTH - 8
  if (horizontal) {
    const x1 = source.x + WORKFLOW_NODE_WIDTH
    const y1 = source.y + WORKFLOW_NODE_HEIGHT / 2
    const x2 = target.x
    const y2 = target.y + WORKFLOW_NODE_HEIGHT / 2
    const dx = Math.max(34, Math.abs(x2 - x1) * 0.5)
    return `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
  }
  const x1 = source.x + WORKFLOW_NODE_WIDTH / 2
  const y1 = source.y + WORKFLOW_NODE_HEIGHT
  const x2 = target.x + WORKFLOW_NODE_WIDTH / 2
  const y2 = target.y
  const dy = Math.max(28, Math.abs(y2 - y1) * 0.5)
  return `M${x1} ${y1} C${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`
}
