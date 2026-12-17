import type { VideoPublishPlatformId } from './publish'
/**
 * 视频工作台前后端共用的类型与静态模板。
 *
 * 只放纯数据/纯类型，不依赖 Electron 或 Node：主进程、预加载和渲染层
 * 都从这里取契约，避免字段在两边各写一份后对不上。
 */

export type VideoWorkbenchTab = 'workflow' | 'storyboard' | 'timeline' | 'templates' | 'models'

export type VideoProviderId = 'mock' | 'template' | 'comfyui' | 'ollama' | 'kling' | 'jimeng' | 'wanxiang'
export type VideoProviderKind = 'local' | 'cloud'
export type VideoProviderCapability = 'video' | 'text'
export type VideoRoutePolicy = 'local-first' | 'cloud-first' | 'manual'
export type VideoAspect = '16:9' | '9:16' | '1:1'
export type VideoShotStatus = 'idle' | 'queued' | 'running' | 'done' | 'error'
export type VideoTaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'
export type VideoExportQuality = 'high' | 'balanced' | 'small'

export interface VideoPricing {
  /** 按 unit 计费的参考价；仅用于提交前预估，不代表厂商实际账单。 */
  amount: number
  unit: string
  note: string
}

export interface VideoProviderTestResult {
  ok: boolean
  message: string
  at: number
}

export interface VideoProviderSummary {
  id: VideoProviderId
  label: string
  kind: VideoProviderKind
  capability: VideoProviderCapability
  builtIn: boolean
  enabled: boolean
  baseUrl: string
  model: string
  workflowJson: string
  hasSecret: boolean
  pricing: VideoPricing
  lastTest: VideoProviderTestResult | null
  description: string
}

export interface VideoProviderSaveInput {
  root: string
  id: VideoProviderId
  enabled?: boolean
  baseUrl?: string
  model?: string
  workflowJson?: string
  secrets?: Record<string, string>
}

export interface VideoModelAssignments {
  script: VideoProviderId
  image: VideoProviderId
  /** 配音/音乐尚未接入真实 Provider，先保留字段，渲染层会标成待接入。 */
  voice: string
  music: string
}

export interface VideoProject {
  version: 1
  id: string
  name: string
  topic: string
  style: string
  aspect: VideoAspect
  resolution: string
  fps: number
  targetDuration: number
  budgetLimit: number
  routePolicy: VideoRoutePolicy
  fallbackOnFailure: boolean
  requireUploadConfirm: boolean
  workflowName: string
  assignments: VideoModelAssignments
  /** 导出时把字幕烧进成片；关闭时只写 sidecar .srt。 */
  subtitles: boolean
  /** 烧录字幕的字号（ASS 的 FontSize；相对画面高度缩放，16–34 比较好看）。 */
  subtitleFontSize: number
  /** 字幕离画面底部的距离（ASS 的 MarginV）。 */
  subtitleMargin: number
  /** 给字幕加描边，深色/浅色背景上都更清楚。 */
  subtitleOutline: boolean
  /** 字幕贴底还是贴顶（贴顶时 subtitleMargin 变成离顶距离）。 */
  subtitlePosition: VideoSubtitlePosition
  /** 字幕水平对齐。 */
  subtitleAlign: VideoSubtitleAlign
  /** 背景音乐文件（assets/ 下相对名）；为空表示还没有配乐。 */
  musicFile: string | null
  /** 配乐在成片里的音量（相对旁白），0–1。 */
  musicVolume: number
  /** 配乐情绪档位；重新生成配乐时沿用这个值。 */
  musicMood: VideoMusicMood
  /** 本地配音使用的系统语音名；null 表示自动挑一个中文语音。 */
  voiceName: string | null
  /** 本地配音语速：SAPI 的 -10…10 档，0 为常速。 */
  voiceRate: number
  /** 导出画质档位：high 保画质、balanced 默认、small 省体积。 */
  exportQuality: VideoExportQuality
  /** 导出时抽一帧存成封面图（同名 .jpg）。 */
  exportCover: boolean
  createdAt: number
  updatedAt: number
  exportedAt: number | null
  exportFile: string | null
  /** 用户选择的视频导出目录；留空时使用当前视频工作区的 `exports/`。 */
  exportDir: string
}

export type VideoProjectPatch = Partial<Pick<
  VideoProject,
  | 'name'
  | 'topic'
  | 'style'
  | 'aspect'
  | 'resolution'
  | 'fps'
  | 'targetDuration'
  | 'budgetLimit'
  | 'routePolicy'
  | 'fallbackOnFailure'
  | 'requireUploadConfirm'
  | 'workflowName'
  | 'subtitles'
  | 'subtitleFontSize'
  | 'subtitleMargin'
  | 'subtitleOutline'
  | 'subtitlePosition'
  | 'subtitleAlign'
  | 'musicFile'
  | 'musicVolume'
  | 'musicMood'
  | 'voiceName'
  | 'voiceRate'
  | 'exportQuality'
  | 'exportCover'
  | 'exportDir'
>> & {
  assignments?: Partial<VideoModelAssignments>
}

/**
 * 可改字段清单。
 *
 * 用 Record 把「补丁能带哪些键」钉死：给 VideoProjectPatch 加了新字段而这里没补，
 * 会直接编译报错；主进程据此还能把「传了但没人处理」的键报出来，而不是静默丢弃。
 */
export const VIDEO_PROJECT_PATCH_KEYS: Record<keyof VideoProjectPatch, true> = {
  name: true,
  topic: true,
  style: true,
  aspect: true,
  resolution: true,
  fps: true,
  targetDuration: true,
  budgetLimit: true,
  routePolicy: true,
  fallbackOnFailure: true,
  requireUploadConfirm: true,
  workflowName: true,
  subtitles: true,
  subtitleFontSize: true,
  subtitleMargin: true,
  subtitleOutline: true,
  subtitlePosition: true,
  subtitleAlign: true,
  musicFile: true,
  musicVolume: true,
  musicMood: true,
  voiceName: true,
  voiceRate: true,
  exportQuality: true,
  exportCover: true,
  exportDir: true,
  assignments: true,
}

export interface VideoShot {
  id: string
  index: number
  title: string
  prompt: string
  negativePrompt: string
  durationSec: number
  shotSize: string
  cameraMove: string
  narration: string
  subtitle: string
  provider: VideoProviderId
  model: string
  status: VideoShotStatus
  progress: number
  costEstimate: number
  seed: number | null
  error: string | null
  locked: boolean
  /** 持久化时是 assets/ 下的相对文件名，返回渲染层时同时带 assetUrl。 */
  assetFile: string | null
  previewFile: string | null
  assetKind: 'video' | 'image' | null
  /**
   * 素材的实际时长（秒）。生成完成时探测一次；探测不到（没 FFmpeg）为 null。
   * 和 durationSec 对不上说明「画面比设定的短/长」，导出会停顿或反复裁切。
   */
  assetDurationSec: number | null
  assetUrl: string | null
  previewUrl: string | null
  /** 配音文件（assets/ 下相对名）与时长；为空表示这一镜还没有配音。 */
  voiceFile: string | null
  voiceDurationSec: number
  voiceUrl: string | null
  /**
   * 生成这条配音时用的音色/语速（`voiceSpecOf(project)` 的值）。
   * 和项目当前设置不一致时说明这条配音是旧设置配的，界面上要提示重配。
   */
  voiceSpec?: string | null
  taskId: string | null
  createdAt: number
  updatedAt: number
}

/**
 * 只存在于渲染层、不落盘的字段（媒体服务地址）。
 *
 * 落盘和跨对象拷贝都以「持久化字段」为准；新增 VideoShot 字段时，
 * 下面那张 Record 表会因为缺项直接编译不过，防止再出现「逐字段拷贝漏抄」
 * 导致设置静默失效。
 */
export const VIDEO_SHOT_RUNTIME_FIELDS = ['assetUrl', 'previewUrl', 'voiceUrl'] as const

export type VideoShotRuntimeField = typeof VIDEO_SHOT_RUNTIME_FIELDS[number]
export type VideoShotPersistedField = Exclude<keyof VideoShot, VideoShotRuntimeField>

export const VIDEO_SHOT_PERSISTED_FIELDS: Record<VideoShotPersistedField, true> = {
  id: true,
  index: true,
  title: true,
  prompt: true,
  negativePrompt: true,
  durationSec: true,
  shotSize: true,
  cameraMove: true,
  narration: true,
  subtitle: true,
  provider: true,
  model: true,
  status: true,
  progress: true,
  costEstimate: true,
  seed: true,
  error: true,
  locked: true,
  assetFile: true,
  previewFile: true,
  assetKind: true,
  assetDurationSec: true,
  voiceFile: true,
  voiceDurationSec: true,
  voiceSpec: true,
  taskId: true,
  createdAt: true,
  updatedAt: true,
}

/** 落盘视图：去掉渲染层才有的字段。 */
export function toPersistedShot(shot: VideoShot): VideoShot {
  const persisted: VideoShot = { ...shot }
  for (const field of VIDEO_SHOT_RUNTIME_FIELDS) persisted[field] = null
  return persisted
}

export type VideoShotPatch = Partial<Pick<
  VideoShot,
  | 'title'
  | 'prompt'
  | 'negativePrompt'
  | 'durationSec'
  | 'shotSize'
  | 'cameraMove'
  | 'narration'
  | 'subtitle'
  | 'provider'
  | 'model'
  | 'seed'
  | 'locked'
>>

/**
 * 切换画面模型时，哪些分镜要跟着换 Provider。
 *
 * 分镜自己存着一份 provider/model，生成时按分镜的值走；只改项目设置而不改分镜，
 * 用户以为切到了本地模型，实际还在调云端（甚至继续计费）。这里只挑「还没在跑、
 * 没被锁定、且确实和目标任务不一致」的分镜：
 * - 锁定 = 用户明确要保留这一镜，不动；
 * - 排队/生成中 = 这一轮先跑完，等结束再说。
 */
export function shotsToReassign(
  shots: readonly VideoShot[],
  provider: VideoProviderId,
  model: string,
): VideoShot[] {
  return shots.filter((shot) => {
    if (shot.locked) return false
    if (shot.status === 'queued' || shot.status === 'running') return false
    return shot.provider !== provider || shot.model !== model
  })
}

/**
 * 成片导出后分镜是否又改过。
 *
 * 只比 `project.updatedAt` 会把「改了字幕开关」这类无关操作也算成过期，
 * 所以只看镜头本身的时间戳：有镜头在导出之后被改过/重新生成过，就该提示重新导出。
 */
export function exportIsStale(
  exportedAt: number | null,
  shots: readonly Pick<VideoShot, 'updatedAt' | 'status'>[],
): boolean {
  if (!exportedAt) return false
  // 只算会进成片的镜头（已完成），失败/待生成的不影响已导出的成片。
  return shots.some((shot) => shot.status === 'done' && shot.updatedAt > exportedAt)
}

/**
 * 导出目录里的一条成片记录。
 * 历史来自磁盘扫描而不是 project.json：用户手工丢进来的、拷走的，界面上都能对上。
 */
export interface VideoShareState {
  /** 分享服务是否在跑。 */
  on: boolean
  ip: string
  port: number
  /** 分享的成片地址（手机扫码/打开这个）。 */
  url: string
  /** 当前分享的成片文件名。 */
  file: string | null
  /** 同时可访问的文件（成片 + 字幕 + 封面）。 */
  files: string[]
  /** 链接里的 token；停止后失效。 */
  token: string
}

/** 素材体检里发现的一条问题。 */
/** 本地可用的配音音色（来自 Windows SAPI）。 */
export interface VideoVoiceOption {
  name: string
  culture: string
  gender: string
}

export interface VideoAssetIssue {
  shotId: string
  /** 分镜序号（从 1 开始）。 */
  index: number
  title: string
  kind: 'blank' | 'silent' | 'duration' | 'missing' | 'voice' | 'overflow'
  detail: string
}

export interface VideoAssetReport {
  /** 检查过多少条有素材的镜头。 */
  checked: number
  issues: VideoAssetIssue[]
  /** 体检没做完的原因（例如没配 FFmpeg）。 */
  note: string
}

/** 发布包生成结果。 */
export interface VideoPublishResult {
  /** 包目录（绝对路径）。 */
  dir: string
  /** 说明文件路径。 */
  readme: string
  platform: VideoPublishPlatformId
  /** 包内文件（相对包目录）。 */
  files: string[]
  /** 需要人工确认的规格问题。 */
  warnings: string[]
}

/** 一键成片的结果：每步做了什么、最终成片在哪。 */
export interface VideoPipelineResult {
  state: VideoWorkbenchState
  /** 各步骤的执行摘要（按顺序）。 */
  steps: Array<{ step: string; note: string }>
  /** 成片绝对路径；失败时为 null。 */
  file: string | null
  cancelled: boolean
  message: string
}

export interface VideoExportEntry {
  /** 文件名（不含目录）。 */
  file: string
  /** 本地可播放地址（经媒体服务登记）；文件被移走时为 null。 */
  url: string | null
  /** 字节数。 */
  size: number
  /** 修改时间（epoch 毫秒）。 */
  modifiedAt: number
  /** 是否项目当前记录的成片。 */
  current: boolean
  /** 同名 sidecar：字幕轨。 */
  hasSubtitles: boolean
  /** 同名 sidecar：封面图。 */
  hasCover: boolean
}

export interface VideoTaskView {
  id: string
  projectRoot: string
  shotId: string
  shotIndex: number
  shotTitle: string
  provider: VideoProviderId
  model: string
  status: VideoTaskStatus
  progress: number
  attempts: number
  cost: number
  error: string | null
  createdAt: number
  updatedAt: number
  finishedAt: number | null
}

export interface VideoSettings {
  ffmpegPath: string
  monthlyBudget: number
}

export interface VideoRuntimeSettings extends VideoSettings {
  ffmpegAvailable: boolean
  ffmpegResolved: string | null
  monthlyCost: number
}

/** 字幕贴底还是贴顶。 */
export type VideoSubtitlePosition = 'bottom' | 'top'

/** 字幕水平对齐。 */
export type VideoSubtitleAlign = 'left' | 'center' | 'right'

export function isVideoSubtitlePosition(value: unknown): value is VideoSubtitlePosition {
  return value === 'bottom' || value === 'top'
}

export function isVideoSubtitleAlign(value: unknown): value is VideoSubtitleAlign {
  return value === 'left' || value === 'center' || value === 'right'
}

/** 本地配乐的情绪档位。合成参数在 src/main/video/music.ts。 */
export type VideoMusicMood = 'calm' | 'warm' | 'upbeat'

export const VIDEO_MUSIC_MOODS: ReadonlyArray<{ id: VideoMusicMood; label: string; hint: string }> = [
  { id: 'calm', label: '舒缓', hint: '安静的五度，适合口播与产品展示' },
  { id: 'warm', label: '温暖', hint: '低一些的暖色，适合生活与故事' },
  { id: 'upbeat', label: '轻快', hint: '亮一点、颤音更快，适合卡点与活动' },
]

export function isVideoMusicMood(value: unknown): value is VideoMusicMood {
  return value === 'calm' || value === 'warm' || value === 'upbeat'
}

export interface VideoTemplate {
  id: string
  name: string
  category: string
  description: string
  flow: string[]
  durationRange: string
  defaultDuration: number
  defaultAspect: VideoAspect
  defaultStyle: string
  defaultTopic: string
  builtIn: boolean
}

export interface VideoWorkbenchState {
  root: string
  project: VideoProject
  shots: VideoShot[]
  providers: VideoProviderSummary[]
  tasks: VideoTaskView[]
  /** 导出目录里的成片历史（按修改时间倒序，最多 30 条）。 */
  exports: VideoExportEntry[]
  settings: VideoRuntimeSettings
  templates: VideoTemplate[]
  /** 配乐的本地可播地址；没有配乐时为 null。 */
  musicUrl: string | null
  /**
   * 上次导出的成片是否还在导出目录里。
   * 用户可能手工挪走/删掉成片，界面不能继续显示一个不存在的文件。
   */
  exportMissing: boolean
  /** 导出之后分镜又改过：成片已经不是最新内容。 */
  exportStale: boolean
  updatedAt: number
}

export interface VideoMutationResult {
  state: VideoWorkbenchState
  message?: string
}

export interface VideoEvent {
  type: 'state' | 'task' | 'provider' | 'export' | 'inspect' | 'pipeline'
  root: string | null
  taskId?: string
  /** 导出进度（0–1），只在 type === 'export' 时有值。 */
  progress?: number
  /** 当前导出阶段的中文说明。 */
  phase?: string
  /** 一键成片：当前步骤名，以及整条流水线的完成比例（0–1）。 */
  step?: string
  at: number
}

export interface VideoComfyDiscovery {
  installed: boolean
  rootDir: string | null
  baseUrl: string
  checkpoints: string[]
  suggestedModel: string | null
  workflowJson: string
  /** 本机 Pony / SDXL 想定参数，用于界面提示与测试。 */
  width: number
  height: number
  steps: number
  note: string
}

export interface VideoApi {
  openProject: (root: string) => Promise<VideoWorkbenchState>
  generateStoryboard: (input: {
    root: string
    topic?: string
    style?: string
    duration?: number
    aspect?: VideoAspect
  }) => Promise<VideoMutationResult>
  updateProject: (input: { root: string; patch: VideoProjectPatch }) => Promise<VideoMutationResult>
  updateShots: (input: {
    root: string
    patches: Array<{ id: string; patch: VideoShotPatch }>
  }) => Promise<VideoMutationResult>
  generateShots: (input: { root: string; shotIds?: string[] }) => Promise<VideoMutationResult>
  /** 整理字幕文案（字幕 → 旁白），导出时按开关烧进成片。 */
  generateSubtitles: (input: { root: string }) => Promise<VideoMutationResult>
  /** 用本地 TTS 给每镜旁白配音，导出时合成到成片音轨。 */
  generateVoice: (input: { root: string; shotIds?: string[] }) => Promise<VideoMutationResult>
  /** 列出系统里可用的本地配音音色（Windows SAPI）。 */
  listVoices: () => Promise<VideoVoiceOption[]>
  /** 本地合成一条与成片等长的背景音乐。 */
  generateMusic: (input: { root: string; mood?: string }) => Promise<VideoMutationResult>
  /** 删除一条导出记录（成片 + 同名 sidecar，进回收站）。 */
  deleteExport: (input: { root: string; file: string }) => Promise<VideoMutationResult>
  /** 在系统文件管理器里定位某条成片。 */
  revealExport: (input: { root: string; file: string }) => Promise<void>
  /** 在文件管理器里定位导出目录内的任意文件（发布包的说明文件等）。 */
  revealExportPath: (input: { root: string; path: string }) => Promise<void>
  /** 把历史里的某条成片设为「当前成片」。 */
  setCurrentExport: (input: { root: string; file: string }) => Promise<VideoMutationResult>
  /** 按给定 id 顺序重排镜头（index 从 1 重新编号）。 */
  reorderShots: (input: { root: string; shotIds: string[] }) => Promise<VideoMutationResult>
  /** 列出某个视频工作区里的所有片子（旧布局 + projects/ 下的多项目）。 */
  listProjects: (input: { workspaceRoot: string }) => Promise<VideoProjectSummary[]>
  /** 在工作区里新建一个片子，返回它的目录与初始状态。 */
  createProject: (input: { workspaceRoot: string; name: string }) => Promise<{ root: string; state: VideoWorkbenchState }>
  /** 删除 projects/ 下的某个片子（进回收站），返回剩余的片子列表。 */
  deleteProject: (input: { workspaceRoot: string; root: string }) => Promise<VideoProjectSummary[]>
  /** 给片子改显示名（不动目录名，避免破坏会话映射与分享路径）。 */
  renameProject: (input: { root: string; name: string }) => Promise<VideoMutationResult>
  /** 起一个局域网分享服务，让手机直接看成片（只暴露这条成片和它的字幕/封面）。 */
  startShare: (input: { root: string; file: string }) => Promise<VideoShareState>
  /** 停止分享。 */
  stopShare: () => Promise<VideoShareState>
  /** 取消正在进行的导出（没有导出在跑时什么也不做）。 */
  cancelExport: () => Promise<{ cancelled: boolean }>
  /** 导出前体检：逐镜检查黑帧、静音、时长偏差。 */
  inspectAssets: (input: { root: string }) => Promise<VideoAssetReport>
  /** 清空全部配音（只要配乐时用）；字幕文本保留。 */
  clearVoice: (input: { root: string }) => Promise<VideoMutationResult>
  /** 把旁白超长的镜头时长延长到刚好容纳旁白（一次可以处理多条）。 */
  fitShotsToVoice: (input: { root: string; shotIds?: string[] }) => Promise<VideoMutationResult>
  /** 把成片 + 字幕 + 封面打成一个发布包，附一份平台说明。 */
  packageExport: (input: { root: string; file: string; platform: VideoPublishPlatformId }) => Promise<VideoPublishResult>
  /**
   * 一键成片：生成画面 → 配音 → 配乐 → 字幕 → 体检 → 导出。
   * 已经完成的步骤会跳过（只看还缺什么），中途可用 cancelPipeline 取消。
   */
  runPipeline: (input: { root: string; fileName?: string; includeStoryboard?: boolean }) => Promise<VideoPipelineResult>
  cancelPipeline: () => Promise<{ cancelled: boolean }>
  cancelTask: (input: { root: string; taskId: string }) => Promise<VideoMutationResult>
  retryTask: (input: { root: string; taskId: string }) => Promise<VideoMutationResult>
  exportVideo: (input: { root: string; fileName?: string }) => Promise<VideoMutationResult & { path: string }>
  applyTemplate: (input: { root: string; templateId: string }) => Promise<VideoMutationResult>
  saveProvider: (input: VideoProviderSaveInput) => Promise<VideoMutationResult>
  testProvider: (input: { root: string; id: VideoProviderId }) => Promise<VideoProviderTestResult>
  saveSettings: (input: {
    root: string
    ffmpegPath?: string
    monthlyBudget?: number
  }) => Promise<VideoMutationResult>
  /** 打开系统目录选择器；取消时返回 null。 */
  chooseExportDir: (input: { root: string; current?: string }) => Promise<string | null>
  /** 在系统文件管理器中打开导出目录。 */
  openExportDir: (input: { path: string }) => Promise<void>
  /** 查找本机 ComfyUI 与 Pony 类 checkpoint，并给出低显存默认工作流。 */
  discoverComfyUI: (input: { root?: string }) => Promise<VideoComfyDiscovery>
  onEvent: (callback: (event: VideoEvent) => void) => () => void
  /** 模型侧 video_open 工具广播的信号：把左侧切到视频页。 */
  onSignal: (callback: (signal: VideoSignal) => void) => () => void
}

/**
 * 视频工作台信号。
 * 目前只有 `open`：模型调 video_open 时让壳切到视频页；
 * 具体读写仍走 IPC，不靠信号传数据。
 */
export interface VideoSignal {
  type: 'video'
  action: 'open'
  root: string
  reason?: string
  at?: number
}

/**
 * 内置模板只固化「工作流名称 + 默认参数 + 开题提示」，不偷偷替换用户已经写好的脚本。
 * 用户点模板后再点「生成分镜」才会按模板默认值重写分镜。
 */
export const VIDEO_TEMPLATES: readonly VideoTemplate[] = [
  {
    id: 'product-seeding',
    name: '产品种草',
    category: '种草',
    description: '从卖点拆解到多镜分镜，适合 30–60 秒新品短片，强调使用场景与产品细节。',
    flow: ['卖点', '分镜', '画面', '配音', '合成'],
    durationRange: '30–60s',
    defaultDuration: 45,
    defaultAspect: '16:9',
    defaultStyle: '自然 · 温暖 · 治愈',
    defaultTopic: '山野咖啡 45 秒品牌短片',
    builtIn: true,
  },
  {
    id: 'talking-head',
    name: '口播讲解',
    category: '口播',
    description: '一段口播稿自动拆句、配画面与字幕，适合知识讲解、产品测评与经验分享。',
    flow: ['口播稿', '拆句', '画面', '配音', '字幕'],
    durationRange: '15–60s',
    defaultDuration: 30,
    defaultAspect: '9:16',
    defaultStyle: '清晰 · 直接 · 信息密度高',
    defaultTopic: '新品 3 个卖点，30 秒讲清楚',
    builtIn: true,
  },
  {
    id: 'story',
    name: '故事短片',
    category: '故事',
    description: '三幕式分镜与角色一致性，适合 60–180 秒品牌故事、短剧与情绪向内容。',
    flow: ['大纲', '角色', '分镜', '画面', '配乐'],
    durationRange: '60–180s',
    defaultDuration: 60,
    defaultAspect: '16:9',
    defaultStyle: '电影感 · 叙事 · 低饱和',
    defaultTopic: '一场发生在雨夜咖啡馆的重逢',
    builtIn: true,
  },
  {
    id: 'article-video',
    name: '图文成片',
    category: '图文',
    description: '粘贴文章或链接，提炼要点并生成配图短视频，适合资讯、公众号与小红书。',
    flow: ['文章', '要点', '配图', '旁白', '合成'],
    durationRange: '15–45s',
    defaultDuration: 30,
    defaultAspect: '9:16',
    defaultStyle: '图文卡片 · 干净 · 易读',
    defaultTopic: '把一篇文章讲成 30 秒短视频',
    builtIn: true,
  },
  {
    id: 'music-beat',
    name: '音乐卡点',
    category: '卡点',
    description: '按音乐节拍切分镜头，适合产品混剪、旅行 vlog 与活动回顾。',
    flow: ['音乐', '卡点', '素材', '混剪', '导出'],
    durationRange: '15–30s',
    defaultDuration: 30,
    defaultAspect: '9:16',
    defaultStyle: '节奏感 · 高对比 · 快切',
    defaultTopic: '周末山野 vlog 音乐卡点',
    builtIn: true,
  },
  {
    id: 'live-clip',
    name: '直播切片',
    category: '切片',
    description: '从长视频里挑高光片段，自动裁剪、加字幕与封面，适合直播回放二次分发。',
    flow: ['长视频', '高光', '裁剪', '字幕', '导出'],
    durationRange: '15–60s',
    defaultDuration: 30,
    defaultAspect: '9:16',
    defaultStyle: '高光 · 标题醒目 · 竖屏',
    defaultTopic: '直播里最值得回放的 3 个瞬间',
    builtIn: true,
  },
]

export function isVideoAspect(value: unknown): value is VideoAspect {
  return value === '16:9' || value === '9:16' || value === '1:1'
}

export function isVideoRoutePolicy(value: unknown): value is VideoRoutePolicy {
  return value === 'local-first' || value === 'cloud-first' || value === 'manual'
}

export function isVideoExportQuality(value: unknown): value is VideoExportQuality {
  return value === 'high' || value === 'balanced' || value === 'small'
}

export interface ExportQualityProfile {
  /** x264 的恒定质量参数，越小越清晰、文件越大。 */
  crf: number
  /** 编码预设：越慢越省体积，解码端兼容性都一样。 */
  preset: string
  /** 音频码率（kbps）。 */
  audioKbps: number
}

/**
 * 画质档位对应的编码参数。
 * 只暴露三档，避免让用户直接面对 crf/preset 这些 FFmpeg 术语。
 */
export function exportQualityProfile(quality: VideoExportQuality): ExportQualityProfile {
  if (quality === 'high') return { crf: 18, preset: 'medium', audioKbps: 192 }
  if (quality === 'small') return { crf: 26, preset: 'veryfast', audioKbps: 96 }
  return { crf: 20, preset: 'veryfast', audioKbps: 128 }
}

/**
 * 解析项目里的 `resolution`（形如 `1920x1080`）。
 *
 * 之前导出一直按画幅写死 720p/1280p，用户在项目里设的 1080p 只是显示用的——
 * 这里让它真正生效：解析失败或超出范围时退回画幅对应的默认尺寸。
 */
export function parseResolution(value: unknown, aspect: VideoAspect): { width: number; height: number } {
  const fallback = videoDimensions(aspect)
  if (typeof value !== 'string') return fallback
  const match = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(value.trim())
  if (!match) return fallback
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isFinite(width) || !Number.isFinite(height)) return fallback
  // 偶数宽高是 yuv420p 的硬要求；上下限防止手填出离谱尺寸。
  const safe = (n: number): number => Math.round(n / 2) * 2
  if (width < 240 || height < 240 || width > 3840 || height > 3840) return fallback
  return { width: safe(width), height: safe(height) }
}

export function isVideoProviderId(value: unknown): value is VideoProviderId {
  return value === 'mock'
    || value === 'template'
    || value === 'comfyui'
    || value === 'ollama'
    || value === 'kling'
    || value === 'jimeng'
    || value === 'wanxiang'
}

/** 视频尺寸按「短边 720」取整，导出与 ComfyUI 占位符都从这里取，避免两边不一致。 */
export function videoDimensions(aspect: VideoAspect): { width: number; height: number } {
  if (aspect === '9:16') return { width: 720, height: 1280 }
  if (aspect === '1:1') return { width: 720, height: 720 }
  return { width: 1280, height: 720 }
}

/**
 * Pony / SDXL 的安全生成尺寸：采用官方常用的 1024 级分辨率桶。
 * 8GB 显存下 1344×768 ≈ 1.03MP，比直接跑 1280×720 的更宽画幅更稳定，
 * 导出时 FFmpeg 会统一缩放到项目要求的 1280×720 / 720×1280。
 */
export function comfyDimensions(aspect: VideoAspect): { width: number; height: number } {
  if (aspect === '9:16') return { width: 768, height: 1344 }
  if (aspect === '1:1') return { width: 1024, height: 1024 }
  return { width: 1344, height: 768 }
}

function trimVideoRoot(root: string): string {
  return root.trim().replace(/[\\/]+$/, '')
}

/**
 * 本地配音用的音色/语速签名。
 *
 * 配音文件生成时记下这个值；项目设置改了以后，签名不一致的镜头就说明配音过时了
 * （新旧声音混在一条成片里最难受）。
 */
export function voiceSpecOf(project: Pick<VideoProject, 'voiceName' | 'voiceRate'>): string {
  const name = (project.voiceName ?? '').trim() || 'auto'
  const rate = Math.round(Number.isFinite(project.voiceRate) ? project.voiceRate : 0)
  return `${name}|${String(rate)}`
}

/** 这一镜的配音是不是用旧音色/语速配的。 */
export function shotVoiceStale(shot: Pick<VideoShot, 'voiceFile' | 'voiceSpec'>, project: Pick<VideoProject, 'voiceName' | 'voiceRate'>): boolean {
  if (!shot.voiceFile) return false
  // 老数据没有签名：当作「用的当前设置」，不打扰用户。
  if (!shot.voiceSpec) return false
  return shot.voiceSpec !== voiceSpecOf(project)
}

/**
 * 旁白比镜头长（导出时会被截断，最后半句话直接没了）。
 * 和导出时的判定用同一个阈值：50ms 以内当作编码误差。
 */
export function shotVoiceOverflow(shot: Pick<VideoShot, 'voiceFile' | 'voiceDurationSec' | 'durationSec'>): boolean {
  if (!shot.voiceFile) return false
  return shot.voiceDurationSec > shot.durationSec + 0.05
}

/**
 * 素材画面长度和分镜设定对不上（差 0.25s 以上）。
 *
 * 导出时虽然会把画面裁/补到设定长度，但「短了」意味着最后那段是冻住的画面，
 * 观感是停滞——正确做法是重新生成这一镜；「长了」会被裁掉，属于白算的时长。
 * 探测不到素材时长（没装 FFmpeg 或素材是图片）时返回 false，不误报。
 */
export function shotNeedsRegen(
  shot: Pick<VideoShot, 'assetKind' | 'assetFile' | 'assetDurationSec' | 'durationSec'>,
): boolean {
  if (shot.assetKind !== 'video' || !shot.assetFile) return false
  if (shot.assetDurationSec === null) return false
  return Math.abs(shot.assetDurationSec - shot.durationSec) > 0.25
}

/** 视频工作台的项目目录：项目根下的 video/，与 design/ 同级。 */
export function videoDirOf(projectRoot: string): string {
  const base = trimVideoRoot(projectRoot)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base}${separator}video`
}

/** 从 video 目录反推项目根；只去掉最后一段 video。 */
export function projectRootOfVideo(videoRoot: string): string {
  const base = trimVideoRoot(videoRoot)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  const cut = base.lastIndexOf(separator)
  const last = cut >= 0 ? base.slice(cut + 1) : base
  if (last.toLowerCase() !== 'video') return base
  return cut > 0 ? base.slice(0, cut) : base
}

/** 多项目工作区里每个片子所在的子目录名。 */
const VIDEO_PROJECTS_DIR = 'projects'

/** 视频工作区下的「多项目」目录：`<项目>/video/projects`。 */
export function videoProjectsDir(videoRoot: string): string {
  const base = trimVideoRoot(videoRoot)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base}${separator}${VIDEO_PROJECTS_DIR}`
}

/**
 * 判断一个目录是不是多项目工作区里的某个片子，返回它在 `projects/` 下的目录名。
 * 单项目（旧的 `<项目>/video` 布局）返回 null。
 */
export function videoProjectIdOf(projectDir: string): string | null {
  const base = trimVideoRoot(projectDir)
  if (!base) return null
  const separator = base.includes('\\') ? '\\' : '/'
  const cut = base.lastIndexOf(separator)
  if (cut <= 0) return null
  const parent = base.slice(0, cut)
  const name = base.slice(cut + 1)
  const parentName = parent.slice(parent.lastIndexOf(separator) + 1).toLowerCase()
  return parentName === VIDEO_PROJECTS_DIR && name !== '' ? name : null
}

/**
 * 片子在工作台里显示的默认名字。
 *
 * 单项目布局取仓库目录名（`<项目>/video` → 项目名）；多项目布局取
 * `<项目>/video/projects/<id>` 里的 id，但 id 是 slug，展示时还原成空格更自然。
 */
export function videoProjectDisplayName(projectDir: string): string {
  const base = trimVideoRoot(projectDir)
  if (!base) return '未命名项目'
  const id = videoProjectIdOf(base)
  if (id) return id.replace(/-/g, ' ')
  const separator = base.includes('\\') ? '\\' : '/'
  const repoRoot = projectRootOfVideo(base)
  const last = repoRoot.slice(repoRoot.lastIndexOf(separator) + 1)
  return last || '未命名项目'
}

/** 把用户输入的项目名变成安全的目录名（复用文件名清洗规则）。 */
export function videoProjectSlug(name: string): string {
  return videoFileStem(name || 'video')
}

/**
 * 视频工作区里的一个片子。
 *
 * 一个 `<项目>/video` 既可以只放一个片子（旧布局，直接放在 video/ 下），
 * 也可以把多个片子放在 `video/projects/<id>/` 里；两种布局并存，旧项目不动。
 */
export interface VideoProjectSummary {
  /** `projects/` 下的目录名；旧布局为空串。 */
  id: string
  /** 该片子的视频工作区目录（可直接传给 openProject）。 */
  root: string
  name: string
  shotCount: number
  updatedAt: number
  /** 旧布局：项目文件直接躺在 `<项目>/video` 下。 */
  legacy: boolean
}

/**
 * 项目根：如果开发页当前选中的是 design/ 或 video/ 子目录
 * （常见于单独打开设计稿文件夹），视频页仍回到真正的项目根，
 * 避免生成 `design/video/` 这种嵌套目录。
 */
export function videoProjectRootOf(root: string): string {
  const base = trimVideoRoot(root)
  if (!base) return ''
  const separator = base.includes('\\') ? '\\' : '/'
  const cut = base.lastIndexOf(separator)
  const last = cut >= 0 ? base.slice(cut + 1) : base
  const lower = last.toLowerCase()
  if ((lower === 'design' || lower === 'video') && cut > 0) return base.slice(0, cut)
  return base
}

/**
 * 视频工作台自己的工作区：项目根下的 video/ 目录本身，与 design/ 同级。
 * 传入项目根、design/、video/ 都统一得到这个目录；project.json、assets/、
 * exports/ 直接放在该工作区根下，不再额外套一层 video/。
 */
export function videoWorkspaceOf(root: string): string {
  const projectRoot = videoProjectRootOf(root)
  return projectRoot ? videoDirOf(projectRoot) : ''
}

export function providerKindOf(id: VideoProviderId): VideoProviderKind {
  return id === 'kling' || id === 'jimeng' || id === 'wanxiang' ? 'cloud' : 'local'
}

/** 把任意项目名清成可用作文件名的单段文本。 */
export function videoFileStem(value: string): string {
  const cleaned = Array.from(value)
    .map((char) => (char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char))
    .join('')
  return cleaned
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48) || 'video'
}

/**
 * 一次导出的三个产物文件名（成片、字幕、封面）。
 *
 * 三者必须共用同一个带时间戳的前缀：早期版本里字幕/封面只用了不带时间戳的
 * 项目名，同一个项目导出两次会互相覆盖，历史列表也认不出哪条成片带字幕。
 */
export function exportArtifactNames(
  stem: string,
  stamp: Date,
): { video: string; subtitles: string; cover: string } {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const suffix = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
    + `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
  const video = `${stem}_${suffix}.mp4`
  const base = video.slice(0, -4)
  return { video, subtitles: `${base}.srt`, cover: `${base}_cover.jpg` }
}

/**
 * 把某个镜头在顺序里上移/下移一位，返回新的 id 顺序。
 *
 * 只做纯计算，真正的落盘由主进程按这个顺序重排 index。已经在头/尾时返回原顺序
 * （调用方据此判断是否需要发起写操作）。
 */
export function moveShotOrder(
  ids: readonly string[],
  shotId: string,
  direction: 'up' | 'down',
): string[] {
  const list = [...ids]
  const from = list.indexOf(shotId)
  if (from < 0) return list
  const to = direction === 'up' ? from - 1 : from + 1
  if (to < 0 || to >= list.length) return list
  const [moved] = list.splice(from, 1)
  list.splice(to, 0, moved)
  return list
}
