/**
 * 工作台布局的纯函数与默认值。
 *
 * 布局偏好保存在渲染进程 localStorage，属于“这台机器上的这个用户”，
 * 不写 DSH 配置，也不跟项目/会话绑定。所有宽度都用同一套 clamp，
 * 避免恢复一个上次在宽屏上拉大的值时把中间预览挤没。
 */
export const LAYOUT_VERSION = 1
export const LAYOUT_STORAGE_KEY = 'person-workbench.layout.v1'

export const MIN_CHAT_WIDTH = 340
export const MIN_DEV_SIDE_WIDTH = 220
export const MAX_DEV_SIDE_WIDTH = 420
/** 中间预览至少留这么宽，否则工具条会挤成两行。 */
export const DEV_MAIN_MIN_WIDTH = 600
/** 文件树分隔条 + 左右栏分隔条的宽度。 */
export const LAYOUT_GUTTERS = 10
export const MAX_CHAT_RATIO = 0.6

export const MIN_PUBLISH_RATIO = 0.12
export const MAX_PUBLISH_RATIO = 0.85

export interface LayoutPreferences {
  version: 1
  chatWidth: number
  devSideWidth: number
  publishRatio: number
}

export const DEFAULT_LAYOUT: LayoutPreferences = {
  version: LAYOUT_VERSION,
  chatWidth: 420,
  devSideWidth: 300,
  publishRatio: 0.5,
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 把 localStorage 里的未知值收敛成合法布局；旧版本或坏数据直接回默认。 */
export function parseLayout(raw: string | null): LayoutPreferences {
  if (!raw) return DEFAULT_LAYOUT
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return DEFAULT_LAYOUT
    const value = parsed as Partial<LayoutPreferences>
    if (value.version !== LAYOUT_VERSION) return DEFAULT_LAYOUT
    return {
      version: LAYOUT_VERSION,
      chatWidth: finite(value.chatWidth, DEFAULT_LAYOUT.chatWidth),
      devSideWidth: finite(value.devSideWidth, DEFAULT_LAYOUT.devSideWidth),
      publishRatio: finite(value.publishRatio, DEFAULT_LAYOUT.publishRatio),
    }
  } catch {
    return DEFAULT_LAYOUT
  }
}

export function clampPublishRatio(value: number): number {
  return Math.max(MIN_PUBLISH_RATIO, Math.min(MAX_PUBLISH_RATIO, value))
}

export function clampChatWidth(width: number, devSideWidth: number, viewportWidth: number): number {
  const maxByCenter = viewportWidth - devSideWidth - LAYOUT_GUTTERS - DEV_MAIN_MIN_WIDTH
  const max = Math.max(MIN_CHAT_WIDTH, Math.min(viewportWidth * MAX_CHAT_RATIO, maxByCenter))
  return Math.max(MIN_CHAT_WIDTH, Math.min(max, width))
}

/** 文件树能拉到多宽；不能把中间预览压到 DEV_MAIN_MIN_WIDTH 以下。 */
export function maxDevSideWidth(viewportWidth: number, chatWidth: number): number {
  const maxByCenter = viewportWidth - chatWidth - LAYOUT_GUTTERS - DEV_MAIN_MIN_WIDTH
  return Math.max(MIN_DEV_SIDE_WIDTH, Math.min(MAX_DEV_SIDE_WIDTH, maxByCenter))
}

export function clampDevSideWidth(width: number, viewportWidth: number, chatWidth: number): number {
  return Math.max(MIN_DEV_SIDE_WIDTH, Math.min(maxDevSideWidth(viewportWidth, chatWidth), width))
}

/** 恢复/窗口 resize 时一次收敛三项；顺序先右栏再文件栏，避免互相挤压。 */
export function clampLayout(layout: LayoutPreferences, viewportWidth: number): LayoutPreferences {
  const chatWidth = clampChatWidth(layout.chatWidth, layout.devSideWidth, viewportWidth)
  const devSideWidth = clampDevSideWidth(layout.devSideWidth, viewportWidth, chatWidth)
  return {
    version: LAYOUT_VERSION,
    chatWidth,
    devSideWidth,
    publishRatio: clampPublishRatio(layout.publishRatio),
  }
}