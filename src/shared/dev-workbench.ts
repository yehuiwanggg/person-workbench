// 开发工作台的数据契约。
//
// 这里只声明壳真正用到的字段：Host 返回的探测结果会随项目类型变化，
// 未列出的字段用 unknown 接住，避免为了“类型完整”把后端实现抄一遍。

export interface DevGitInfo {
  isRepo?: boolean
  branch?: string | null
  remote?: string | null
  remoteName?: string | null
}

export interface DevDetected {
  git?: DevGitInfo
  port?: number | null
  framework?: string | null
  kind?: string | null
  devCommand?: string | null
  buildCommand?: string | null
  testCommand?: string | null
  // HBuilderX 工程没有命令行启动方式，但仍然是可识别的 app 项目。
  hbuilderx?: boolean
  // 微信小程序：没有浏览器预览，只能构建后在微信开发者工具里打开。
  miniprogram?: boolean
  // 项目声明的运行时版本；只有写出来时才有值，不能拿本机版本代替。
  nodeVersion?: string | null
  javaVersion?: string | null
  // 实际使用的包管理器，以及声明值与本机可执行性不一致时的回退信息。
  manager?: string | null
  managerRequested?: string | null
  managerFallback?: boolean
  error?: string | null
  children?: unknown[]
  // 多服务工程：Spring Cloud 服务清单与 compose 基础设施（探测结果）。
  services?: DevService[]
  infra?: DevService[]
}

export interface DevProject {
  id: string
  path: string
  name?: string
  port?: number | null
  previewUrl?: string | null
  // 用户在面板里覆盖过的启动命令；没有覆盖时用 detected.devCommand。
  devCommand?: string | null
  // 用户在面板里覆盖过的构建命令；小程序用它构建 mp-weixin。
  buildCommand?: string | null
  // 小程序项目即使没有记录 id 也需要在树行上识别出来。
  miniprogram?: boolean
  detected?: DevDetected
}

export type DevServerStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'installing'
  | 'exited'
  | 'error'
  | (string & {})

/**
 * 多服务工程里的一个服务定义（Spring Cloud 模块）。
 * key 在工程内唯一（模块相对路径），端口来自 bootstrap.yml 或 compose 兜底。
 */
export interface DevService {
  key: string
  name: string
  module?: string
  port?: number | null
  group?: string
  command?: string | null
  buildCommand?: string | null
  role?: 'app' | 'infra'
  image?: string | null
  dependsOn?: string[]
}

export interface DevServiceState {
  key: string
  name: string
  status: DevServerStatus
  port?: number | null
  url?: string | null
  pid?: number | null
  startedAt?: number | null
  exit?: unknown
  outputLast?: string | null
}

export interface DevInfraState {
  key: string
  name: string
  kind: string
  port?: number | null
  running: boolean
}

export interface DevServer {
  id: string
  path?: string
  status: DevServerStatus
  command?: string | null
  url?: string | null
  port?: number | null
  kind?: string | null
  framework?: string | null
  startedAt?: number | null
  pid?: number | null
  exit?: number | null
  phases?: unknown[]
  // 端口在本次启动前就已被外部进程占用并持续监听：服务在跑，但不是这次启动拉起来的。
  external?: boolean
  // 最近一条业务输出，卡片直接显示；前端没有它时回退到状态文案。
  outputLast?: string | null
  // 多服务工程：项目级状态由各服务聚合而来，卡片据此显示服务计数与摘要。
  services?: DevServiceState[]
  infra?: DevInfraState[]
}

export type MavenGoal = 'clean' | 'install'

export interface DevJob {
  id: string
  projectId?: string
  path?: string
  name?: string
  kind?: string
  status?: string
  phase?: string
  // Maven clean/install 复用 build job，用 goal 区分动作和日志标题。
  goal?: MavenGoal
  startedAt?: number
  finishedAt?: number
  duration?: number
  exitCode?: number | null
  command?: string
  output?: string
  snapshot?: unknown
}

/** 代码编辑流里的一行：新增 / 删除 / 上下文。 */
export interface CodeFlowRow {
  t: 'add' | 'del' | 'ctx'
  text: string
}

/**
 * 一次文件写/改操作。由插件在 tool/call 时按参数算出来，tool/result 后更新 status。
 * rows 只带变化附近的少量行，完整 diff 仍在宿主那边，面板不做代码查看器。
 */
export interface CodeFlowItem {
  id: string
  callId: string
  sessionId: string
  at: number
  tool: string
  path: string
  display: string
  name: string
  language: string
  status: 'writing' | 'done' | 'failed'
  added: number
  deleted: number
  rows: CodeFlowRow[]
  truncated: boolean
  masked: boolean
  error?: string
}

export interface DevStateSnapshot {
  mode?: string
  projects?: DevProject[]
  activeProjectId?: string | null
  servers?: DevServer[]
  jobs?: DevJob[]
  capabilities?: Record<string, unknown>
}

export interface DevTreeEntry {
  name: string
  path: string
  dir: boolean
  children?: DevTreeEntry[]
  more?: boolean
}

export interface DevTreeResponse {
  ok: boolean
  tree: {
    path: string
    name: string
    entries: DevTreeEntry[]
    hasMore?: boolean
  }
}

export interface DevFindItem {
  name: string
  path: string
  rel?: string
}

export interface DevFindResponse {
  ok: boolean
  items: DevFindItem[]
  truncated?: boolean
}

/** 内容搜索命中：文件 + 行号 + 该行片段。 */
export interface DevGrepItem {
  name: string
  path: string
  rel: string
  line: number
  text: string
}

export interface DevGrepResponse {
  ok: boolean
  items: DevGrepItem[]
  scanned?: number
  dirs?: number
  truncated?: boolean
  ms?: number
  error?: string
}

export interface DevSearchResponse {
  files: DevFindResponse
  content: DevGrepResponse
}

export interface DevWorkspace {
  id: string
  path: string
  title?: string
  sessions?: number
}

export interface DevWorkspacesResponse {
  ok: boolean
  workspaces: DevWorkspace[]
}

export interface DevContextResponse {
  ok: boolean
  sessionId?: string
  directory?: string
  root?: string
  source?: string
}

export interface DevRunnable {
  path: string
  name?: string
  folderName?: string
  kind?: string
  framework?: string | null
  // 项目声明的版本，不是本机实际安装版本。
  nodeVersion?: string | null
  javaVersion?: string | null
  devCommand?: string | null
  buildCommand?: string | null
  testCommand?: string | null
  port?: number | null
  branch?: string | null
  remote?: string | null
  // 是否真的能启动；HBuilderX/小程序工程为 false，但仍会出现在 projects 里。
  runnable?: boolean
  hbuilderx?: boolean
  miniprogram?: boolean
  manager?: string | null
  managerFallback?: boolean
  // 多服务工程（Spring Cloud）：完整服务清单与 compose 基础设施。
  services?: DevService[]
  infra?: DevService[]
}

// 卡片和启动栏共用同一个 Maven 判断，避免出现“卡片显示 Maven、启动栏没有”的分叉。
export function isMavenTarget(item: DevRunnable | null | undefined): boolean {
  if (!item) return false
  return (
    item.framework === 'maven' ||
    /(^|[\\/\s])mvnw?(?:\.cmd)?\b/i.test(item.buildCommand ?? '')
  )
}

export interface DevScanResponse {
  ok: boolean
  detected?: DevDetected
  runnable?: DevRunnable[]
  // 所有识别到的项目（含不能自动启动的 HBuilderX 工程），树行据此显示启动图标。
  projects?: DevRunnable[]
}

export interface DevLogLine {
  t?: number
  text: string
}

export interface DevLogsResponse {
  generation?: string
  cursor?: number
  delta?: boolean
  // Host 现在返回 {t,text}；保留 string 兼容旧数据/直出日志。
  lines: Array<string | DevLogLine>
  total: number
  status?: string
}

export interface DevSessionCreateResponse {
  ok: boolean
  sessionId: string
  workspaceId?: string
  cwd?: string
  /** true 表示复用了该目录最近的会话；false 表示新建了会话。 */
  reused?: boolean
}

export interface DevWorkbenchEvent {
  type: string
  id?: string
  [key: string]: unknown
}

/** 文件树变化：由壳监听根目录后推送，只带目录，不带整棵树。 */
export interface TreeChangeEvent {
  root: string
  dirs: string[]
  at: number
}

export interface DevWorkbenchApi {
  request: <T = unknown>(path: string, method?: 'GET' | 'POST', body?: unknown, searchId?: string) => Promise<T>
  cancelSearch: (searchId: string) => void
  openPath: (path: string, root: string) => Promise<void>
  /** 在资源管理器里打开工作区内的目录。 */
  openFolder: (path: string, root: string) => Promise<void>
  pickFolder: () => Promise<string | null>
  /** 项目自己的 favicon/品牌图，转成 64px data URL；没有就返回 null。 */
  projectIcon: (path: string) => Promise<string | null>
  onEvent: (callback: (event: DevWorkbenchEvent) => void) => () => void
  /** 让壳开始监听某个根目录；传 null 停止监听。 */
  watchTree: (root: string | null) => void
  onTreeChange: (callback: (event: TreeChangeEvent) => void) => () => void
}
