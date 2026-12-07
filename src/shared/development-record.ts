export type RecordPlacement = 'main' | 'branch' | 'continue'
export type RecordEventKind = 'prompt' | 'start' | 'result' | 'tool' | 'files' | 'end'

export interface RecordEvent {
  sessionId: string
  sequence: number
  at: number
  kind: RecordEventKind
  text: string
}

export interface DevelopmentNode {
  id: string
  parentId: string | null
  placement: 'main' | 'branch'
  title: string
  at: number
  state: string
  /** 挂在这个节点上的会话数；续接会话会共享同一节点。 */
  sessionCount: number
  /** 节点内最后一条事件的时间；没有事件时退回 created at。 */
  lastAt: number
  /** 绑定到这个节点上的会话 id（不含 session- 前缀），用于关联实时编辑流。 */
  sessionIds: string[]
}

export interface RecordSessionInfo {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  live: boolean
}

export interface DevelopmentRecordEvent {
  sessionId: string
  /** 会话最初的工作区根。只有工作台登记过的项目才会自动建档。 */
  root?: string
  /** 子 agent 会话不进入开发记录。 */
  subagent?: boolean
}

export interface DevelopmentRecordApi {
  list: (root: string, before?: number) => Promise<{
    nodes: DevelopmentNode[]
    cursor: number | null
  }>
  detail: (root: string, node: string) => Promise<RecordEvent[]>
  open: (root: string, placement: RecordPlacement, anchor?: string) => Promise<string>
  /** 读取宿主会话索引，把该项目尚未记录的历史会话补成主线（仅在空记录时使用）。 */
  sync: (root: string, limit?: number) => Promise<{ scanned: number; imported: number }>
  /** 删除一个节点及其会话绑定；子节点挂回它的父节点。 */
  remove: (root: string, node: string) => Promise<boolean>
  /** 登记当前工作台里打开过的项目根，作为自动采集的白名单。 */
  setRoots: (roots: string[]) => Promise<void>
  onChanged: (listener: (root: string) => void) => () => void
}