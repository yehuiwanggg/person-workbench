/** DSH 一轮对话结束；只带 sessionId，工作台归属由渲染层按当前映射判断。 */
export interface TaskTurnEndEvent {
  sessionId: string
  at: number
}

export interface TaskApi {
  onTurnEnd: (callback: (event: TaskTurnEndEvent) => void) => () => void
}