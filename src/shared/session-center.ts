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
  /** 会话创建时间；标题还没读到时，列表先用它作为排序/时间兜底。 */
  createdAt?: number
  summary: string
  live: boolean
  /** DSH 官方归档状态；旧插件没有该字段时按 false 处理。 */
  archived?: boolean
  /** 渐进加载：标题/摘要还没读到时为 true，前端显示加载态而不是“未命名/暂无摘要”。 */
  titlePending?: boolean
  summaryPending?: boolean
}

export interface WorkbenchSessionList {
  ok: boolean
  sessions: WorkbenchSessionSummary[]
  total?: number
  /** 当前 DSH 是否支持官方归档接口。 */
  archiveAvailable?: boolean
  error?: string
}

/** 会话中心分批补标题：只对缺失或活跃的会话调用。 */
export interface WorkbenchSessionTitleUpdate {
  id: string
  title: string
  updatedAt: number
  /** 读取失败或会话已不存在；前端结束该行加载态，下次打开再重试。 */
  missing?: boolean
}

export interface WorkbenchSessionTitlesResult {
  ok: boolean
  titles?: WorkbenchSessionTitleUpdate[]
  error?: string
}

/** 会话中心为当前页补摘要。 */
export interface WorkbenchSessionSummaryUpdate {
  id: string
  summary: string
  updatedAt: number
  missing?: boolean
}

export interface WorkbenchSessionSummariesResult {
  ok: boolean
  summaries?: WorkbenchSessionSummaryUpdate[]
  error?: string
}

/** 壳层请求左栏切换项目；seq 让同路径的重复请求也能被消费。 */
export interface RootSwitchRequest {
  path: string
  seq: number
}
