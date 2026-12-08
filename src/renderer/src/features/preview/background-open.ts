export interface BackgroundOpenDetail {
  path: string
  url: string
}

export const BACKGROUND_OPEN_EVENT = 'person-workbench:open-background-preview'

/** 工作台面板尚未挂载时先暂存，等它挂载后再补开。 */
let pending: BackgroundOpenDetail | null = null

/**
 * 顶部状态条点「打开」时调用。
 * 用事件而不是直接调状态，是为了让渲染层保持解耦；暂存一份是为了覆盖
 * DSH 引擎刚启动、工作台面板还没挂载的短暂窗口，否则这次点击会被丢掉。
 */
export function requestBackgroundOpen(detail: BackgroundOpenDetail): void {
  pending = detail
  window.dispatchEvent(new CustomEvent<BackgroundOpenDetail>(BACKGROUND_OPEN_EVENT, { detail }))
}

/** 取出并清空暂存的打开请求；消费方拿到后自行渲染。 */
export function takePendingBackgroundOpen(): BackgroundOpenDetail | null {
  const detail = pending
  pending = null
  return detail
}