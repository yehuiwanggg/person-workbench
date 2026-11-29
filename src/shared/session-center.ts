import type { WorkbenchId } from './workbench'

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
}

export interface WorkbenchSessionList {
  ok: boolean
  sessions: WorkbenchSessionSummary[]
  error?: string
}

/** 壳层请求左栏切换项目；seq 让同路径的重复请求也能被消费。 */
export interface RootSwitchRequest {
  path: string
  seq: number
}