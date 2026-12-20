/**
 * 多工作台与记忆页共用的静态定义和 IPC 类型。
 *
 * 这里只放不依赖 Electron 的纯数据/纯函数，主进程、预加载和渲染层共用；
 * 记忆文件的读取和活动落盘在 main/workbench.ts，避免渲染层直接碰文件系统。
 */

export type WorkbenchId = 'dev' | 'design' | 'video' | 'memory'

/** 活动可以来自工作台，也可以来自壳层（截图、设置、切换工作台）。 */
export type WorkbenchArea = WorkbenchId | 'shell'

export type WorkbenchStatus = 'ready' | 'planned'

export interface WorkbenchDefinition {
  id: WorkbenchId
  label: string
  title: string
  description: string
  status: WorkbenchStatus
}

export const WORKBENCHES: readonly WorkbenchDefinition[] = [
  {
    id: 'dev',
    label: '开发',
    title: '开发工作台',
    description: '工作区、运行预览、构建与 Git',
    status: 'ready',
  },
  {
    id: 'design',
    label: '设计',
    title: '设计工作台',
    description: 'UI 画布、原型与图片预览',
    status: 'ready',
  },
  {
    id: 'video',
    label: '视频',
    title: '视频工作台',
    description: '脚本分镜、本地/云模型生成、时间线与导出',
    status: 'ready',
  },
  {
    id: 'memory',
    label: '记忆',
    title: '记忆',
    description: '能力清单、最近活动与项目记忆',
    status: 'ready',
  },
]

export const DEFAULT_WORKBENCH: WorkbenchId = 'dev'

export function isWorkbenchId(value: unknown): value is WorkbenchId {
  return value === 'dev' || value === 'design' || value === 'video' || value === 'memory'
}

export function isWorkbenchArea(value: unknown): value is WorkbenchArea {
  return value === 'shell' || isWorkbenchId(value)
}

export function parseWorkbenchId(value: unknown): WorkbenchId {
  return isWorkbenchId(value) ? value : DEFAULT_WORKBENCH
}

export function parseWorkbenchArea(value: unknown): WorkbenchArea {
  return isWorkbenchArea(value) ? value : 'shell'
}

export function workbenchTitle(id: WorkbenchArea): string {
  if (id === 'shell') return '应用'
  return WORKBENCHES.find(item => item.id === id)?.title ?? '应用'
}

export function workbenchLabel(id: WorkbenchArea): string {
  if (id === 'shell') return '应用'
  return WORKBENCHES.find(item => item.id === id)?.label ?? '应用'
}

export type CapabilityStatus = 'ready' | 'planned'

export interface AppCapability {
  id: string
  workbench: WorkbenchArea
  title: string
  detail: string
  status: CapabilityStatus
}

/**
 * 能力清单是“应用现在有什么”的静态事实，由代码维护。
 * 设计工作台 v1 已落地画布与原型预览；素材管理仍是 planned，
 * 避免记忆页或后续 DSH 工具把还没做的能力当成可执行能力。
 */
export const APP_CAPABILITIES: readonly AppCapability[] = [
  {
    id: 'dev.workspace',
    workbench: 'dev',
    title: '工作区与文件树',
    detail: '打开目录、浏览文件、搜索与文件操作',
    status: 'ready',
  },
  {
    id: 'dev.preview',
    workbench: 'dev',
    title: '运行与预览',
    detail: '启动本地服务、Web/H5 预览与运行日志',
    status: 'ready',
  },
  {
    id: 'dev.build',
    workbench: 'dev',
    title: '构建与测试',
    detail: '按项目环境执行构建、测试和 Maven 生命周期命令',
    status: 'ready',
  },
  {
    id: 'dev.git',
    workbench: 'dev',
    title: 'Git 源代码管理',
    detail: '状态、差异、暂存、提交、分支与远端操作',
    status: 'ready',
  },
  {
    id: 'dev.ssh',
    workbench: 'dev',
    title: 'SSH 与 SFTP',
    detail: '服务器文件浏览、上传下载和终端',
    status: 'ready',
  },
  {
    id: 'dev.hot-reload',
    workbench: 'dev',
    title: 'Java 热更新',
    detail: 'Maven 编译后同步 class，配合 DevTools 热重启',
    status: 'ready',
  },
  {
    id: 'dev.environment',
    workbench: 'dev',
    title: '工具链环境',
    detail: 'JDK、Maven 本地仓库与项目环境覆盖',
    status: 'ready',
  },
  {
    id: 'design.canvas',
    workbench: 'design',
    title: '设计画布',
    detail: 'UI 原型、多屏预览与元素点选',
    status: 'ready',
  },
  {
    id: 'design.assets',
    workbench: 'design',
    title: '素材与图片预览',
    detail: '图片/字体浏览、路径复制与素材引用',
    status: 'ready',
  },
  {
    id: 'design.prototype',
    workbench: 'design',
    title: '原型预览',
    detail: '交互原型与多尺寸预览',
    status: 'ready',
  },
  {
    id: 'video.storyboard',
    workbench: 'video',
    title: '视频脚本与分镜',
    detail: '主题、脚本拆解、分镜表与镜头提示词编辑',
    status: 'ready',
  },
  {
    id: 'video.providers',
    workbench: 'video',
    title: '本地 / 云模型',
    detail: 'ComfyUI、Ollama、可灵、即梦的接入、测试与路由设置',
    status: 'ready',
  },
  {
    id: 'video.generate',
    workbench: 'video',
    title: '逐镜生成与队列',
    detail: '按镜头提交本地/云任务、进度、重试与取消',
    status: 'ready',
  },
  {
    id: 'video.export',
    workbench: 'video',
    title: '成片时间线与导出',
    detail: '顺序拼接镜头并通过 FFmpeg 导出 MP4',
    status: 'ready',
  },
  {
    id: 'memory.overview',
    workbench: 'memory',
    title: '记忆总览',
    detail: '能力清单、最近活动与全局/项目记忆',
    status: 'ready',
  },
  {
    id: 'memory.project',
    workbench: 'memory',
    title: '本地记忆',
    detail: '全局与项目两级保存规则、决策、进度与笔记，可从会话提炼候选',
    status: 'ready',
  },
  {
    id: 'shell.screenshot',
    workbench: 'shell',
    title: '截图',
    detail: '选区、标注、复制与保存',
    status: 'ready',
  },
  {
    id: 'shell.shortcuts',
    workbench: 'shell',
    title: '快捷键设置',
    detail: '截图与打开设置的按键绑定',
    status: 'ready',
  },
  {
    id: 'shell.workbench-tabs',
    workbench: 'shell',
    title: '多工作台切换',
    detail: '开发、设计与记忆工作台',
    status: 'ready',
  },
]

export interface ActivityEntry {
  id: string
  at: string
  workbenchId: WorkbenchArea
  title: string
  detail?: string
  capabilityId?: string
}

export interface ActivityInput {
  workbenchId: WorkbenchArea
  title: string
  detail?: string
  capabilityId?: string
}

export type ProjectMemoryKind = 'rule' | 'decision' | 'gotcha' | 'progress' | 'note'

export type ProjectMemoryProvenance = 'explicit' | 'observed' | 'inferred' | 'legacy'

export type ProjectMemoryStatus = 'active' | 'archived' | 'superseded' | 'expired' | 'deleted'

export interface MemoryLearning {
  rating: 1 | 2 | 3 | 4 | 5 | null
  ratedAt: string | null
  injectionCount: number
  effectiveUseCount: number
  lastInjectedAt: string | null
  lastUsedAt: string | null
  correctionCount: number
  weight: number
  archivedAt: string | null
  protected: boolean
  observedAt: string
  sourceProjectId: string | null
}

export type ProjectMemoryEvidenceType = 'session' | 'file' | 'commit' | 'test' | 'manual'

/**
 * 证据是记忆可信度的核心：模型提炼的条目必须能回指到会话原话，
 * 手工条目则由用户自己确认。这里不保存整段会话，只留能核对的最小片段。
 */
export interface ProjectMemoryEvidence {
  type: ProjectMemoryEvidenceType
  sessionId?: string | null
  quote?: string | null
  path?: string | null
  line?: number | null
  commit?: string | null
  command?: string | null
  excerpt?: string | null
}

/** 修订保留旧文本，而不是覆盖历史；用于回答“这条以前是什么”。 */
export interface ProjectMemoryRevision {
  kind: ProjectMemoryKind
  text: string
  topic: string | null
  status: ProjectMemoryStatus
  updatedAt: string
}

export interface ProjectMemoryItem {
  id: string
  learning?: MemoryLearning
  kind: ProjectMemoryKind
  text: string
  topic: string | null
  provenance: ProjectMemoryProvenance
  status: ProjectMemoryStatus
  evidence: ProjectMemoryEvidence[]
  validUntil: string | null
  supersedes: string | null
  confirmedByUser: boolean
  revisions: ProjectMemoryRevision[]
  createdAt: string
  updatedAt: string
}

/**
 * 模型提炼出的候选记忆。候选不会直接进入正式记忆，必须由用户确认；
 * reason 只用于审核时解释“为什么值得记”，不参与后续检索。
 */
export interface ProjectMemoryCandidate {
  id: string
  kind: ProjectMemoryKind
  text: string
  topic: string | null
  reason: string
  provenance: ProjectMemoryProvenance
  evidence: ProjectMemoryEvidence[]
  validUntil: string | null
  confirmedByUser: boolean
  sourceSessionId: string | null
  createdAt: string
}

/**
 * 项目记忆以工作区根目录为边界；root 为空表示当前没有打开项目。
 * 全局记忆复用该结构，root 恒为 null、name 为“全局记忆”，无项目也可用。
 */
export interface ProjectMemory {
  root: string | null
  name: string | null
  available: boolean
  updatedAt: string | null
  items: ProjectMemoryItem[]
  candidates: ProjectMemoryCandidate[]
  /** 新范围默认自动整理，保留已保存的选择。 */
  autoExtract: boolean
  /** 关闭后进入手动审核模式，依赖 autoExtract 开启。 */
  autoWrite: boolean
  error?: string
}

export interface ProjectMemoryInput {
  root: string
  kind: ProjectMemoryKind
  text: string
  topic?: string | null
  provenance?: ProjectMemoryProvenance
  evidence?: ProjectMemoryEvidence[]
  validUntil?: string | null
}

export interface ProjectMemoryUpdateInput {
  root: string
  id: string
  kind?: ProjectMemoryKind
  text?: string
  topic?: string | null
  validUntil?: string | null
}

/** 候选确认前允许用户修改模型生成的措辞/分类，避免只能“原样接受”。 */
export interface ProjectMemoryCandidateUpdateInput {
  root: string
  id: string
  kind?: ProjectMemoryKind
  text?: string
  topic?: string | null
}

export type GlobalMemoryInput = Omit<ProjectMemoryInput, 'root'>
export type GlobalMemoryUpdateInput = Omit<ProjectMemoryUpdateInput, 'root'>
export type GlobalMemoryCandidateUpdateInput = Omit<ProjectMemoryCandidateUpdateInput, 'root'>

/** 同主题已有 active 条目时，接受候选必须显式确认是否替代旧条。 */
export interface ProjectMemoryAcceptOptions {
  supersede?: boolean
}

export interface MemoryOverview {
  generatedAt: string
  capabilities: AppCapability[]
  activity: ActivityEntry[]
  project: ProjectMemory
  /** 工作台级全局记忆，无项目时也始终可用。 */
  global: ProjectMemory
}

export interface MemoryApi {
  overview: (root: string | null) => Promise<MemoryOverview>
  rate: (root: string | null, id: string, rating: number | null) => Promise<MemoryOverview>
  restore: (root: string | null, id: string) => Promise<MemoryOverview>
  /**
   * 把当前项目的 active 记忆快照推给 DSH 插件。
   * 注入发生在宿主 agent/pre-step 里，主进程无法直接改提示词，只能先同步快照。
   */
  syncProject: (root: string) => Promise<void>
  /** 登记设计、视频等独立工作台的项目根，供自动提炼与注入按 cwd 识别。 */
  registerProjectRoots: (roots: string[]) => Promise<void>
  addProjectItem: (input: ProjectMemoryInput) => Promise<MemoryOverview>
  updateProjectItem: (input: ProjectMemoryUpdateInput) => Promise<MemoryOverview>
  deleteProjectItem: (root: string, id: string) => Promise<MemoryOverview>
  extractProjectItems: (root: string, sessionId?: string | null) => Promise<MemoryOverview>
  searchProject: (root: string, query: string) => Promise<ProjectMemoryItem[]>
  setAutoExtract: (root: string, enabled: boolean) => Promise<MemoryOverview>
  setAutoWrite: (root: string, enabled: boolean) => Promise<MemoryOverview>
  updateProjectCandidate: (input: ProjectMemoryCandidateUpdateInput) => Promise<MemoryOverview>
  acceptProjectCandidate: (
    root: string,
    id: string,
    options?: ProjectMemoryAcceptOptions,
  ) => Promise<MemoryOverview>
  dismissProjectCandidate: (root: string, id: string) => Promise<MemoryOverview>
  addGlobalItem: (input: GlobalMemoryInput) => Promise<MemoryOverview>
  updateGlobalItem: (input: GlobalMemoryUpdateInput) => Promise<MemoryOverview>
  deleteGlobalItem: (id: string) => Promise<MemoryOverview>
  extractGlobalItems: (sessionId?: string | null) => Promise<MemoryOverview>
  searchGlobal: (query: string) => Promise<ProjectMemoryItem[]>
  setGlobalAutoExtract: (enabled: boolean) => Promise<MemoryOverview>
  setGlobalAutoWrite: (enabled: boolean) => Promise<MemoryOverview>
  updateGlobalCandidate: (input: GlobalMemoryCandidateUpdateInput) => Promise<MemoryOverview>
  acceptGlobalCandidate: (
    id: string,
    options?: ProjectMemoryAcceptOptions,
  ) => Promise<MemoryOverview>
  dismissGlobalCandidate: (id: string) => Promise<MemoryOverview>
  record: (input: ActivityInput) => Promise<void>
  onChanged: (callback: (overview: MemoryOverview) => void) => () => void
}

export interface WorkbenchApi {
  /** 设计/记忆/视频这类壳内工作台需要自己的目录；开发工作台用用户选择的项目目录。 */
  ensureWorkspace: (id: 'design' | 'memory' | 'video') => Promise<string>
  /** 新建设计工作台自己的独立项目目录。 */
  createDesignProject: (name: string) => Promise<string>
  /** 将用户选择的目录解析为设计根（项目根则取其 design/ 子目录）。 */
  resolveDesignRoot: (picked: string) => Promise<string>
  /** 写入或解除设计与开发的可选软关联（AGENTS.md 托管区块）。 */
  writeDesignLink: (input: { designRoot: string; devRoot: string | null; devName?: string | null }) => Promise<void>
}
