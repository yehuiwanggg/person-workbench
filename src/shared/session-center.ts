import type { WorkbenchId } from './workbench'

/** 壳层把会话交给官方 DSH 桥的结果：已确认 / 页面未就绪待补发 / 失败或被更新请求取代。 */
export type OpenSessionResult = 'ok' | 'pending' | 'failed'

/** 会话中心的一行。workbench 由主进程按 cwd 归类，前端只按当前 tab 过滤。 */
export interface WorkbenchSessionSummary {
  id: string
  title: string
  cwd: string
  projectName: string
  workbench: WorkbenchId
  updatedAt: number
  summary: string
  live: boolean
  /** DSH 官方归档状态；旧插件没有该字段时按 false 处理。 */
  archived?: boolean
}

export interface WorkbenchSessionList {
  ok: boolean
  sessions: WorkbenchSessionSummary[]
  total?: number
  /** 当前 DSH 是否支持官方归档接口。 */
  archiveAvailable?: boolean
  error?: string
}

/** 壳层请求左栏切换项目；seq 让同路径的重复请求也能被消费。 */
export interface RootSwitchRequest {
  path: string
  seq: number
}
