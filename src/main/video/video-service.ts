import { randomInt, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { shell } from 'electron'
import {
  comfyDimensions,
  exportIsStale,
  shotNeedsRegen,
  exportArtifactNames,
  exportQualityProfile,
  isVideoAspect,
  isVideoExportQuality,
  isVideoProviderId,
  isVideoRoutePolicy,
  parseResolution,
  providerKindOf,
  shotsToReassign,
  VIDEO_TEMPLATES,
  videoDimensions,
  videoFileStem,
  shotVoiceOverflow,
  shotVoiceStale,
  toPersistedShot,
  voiceSpecOf,
  videoProjectDisplayName,
  videoProjectIdOf,
  VIDEO_PROJECT_PATCH_KEYS,
  isVideoMusicMood,
  isVideoSubtitleAlign,
  isVideoSubtitlePosition,
  videoProjectSlug,
  videoProjectsDir,
  type VideoAspect,
  type VideoComfyDiscovery,
  type VideoEvent,
  type VideoExportEntry,
  type VideoModelAssignments,
  type VideoMutationResult,
  type VideoPricing,
  type VideoProject,
  type VideoProjectPatch,
  type VideoProviderCapability,
  type VideoProviderId,
  type VideoProviderSaveInput,
  type VideoProviderSummary,
  type VideoAssetIssue,
  type VideoAssetReport,
  type VideoProjectSummary,
  type VideoPipelineResult,
  type VideoPublishResult,
  type VideoVoiceOption,
  type VideoShareState,
  type VideoProviderTestResult,
  type VideoRuntimeSettings,
  type VideoShot,
  type VideoShotPatch,
  type VideoShotStatus,
  type VideoTaskView,
  type VideoWorkbenchState,
} from '../../shared/video'
import { buildPublishManifest, publishPlatformOf, type VideoPublishPlatformId } from '../../shared/publish'
import { findAssetIssues, parseMediaReport } from './render/quality'
import { VideoMediaServer } from './media-server'
import { VideoShareServer } from './share-server'
import { buildSrt, subtitleTextOf } from '../../shared/subtitles'
import { ProviderError } from './http'
import { errorMessage } from './providers/types'
import type { ProviderRuntimeConfig, VideoProviderAdapter, VideoShotDraft } from './providers/types'
import { mockProvider } from './providers/mock'
import { ollamaProvider } from './providers/ollama'
import { comfyuiProvider } from './providers/comfyui'
import { klingProvider } from './providers/kling'
import { jimengProvider } from './providers/ark'
import { wanxiangProvider } from './providers/wanxiang'
import { VideoSecretStore } from './secrets'
import { buildTemplateStoryboard } from './storyboard'
import { buildPonyWorkflow, PONY_STEPS } from './providers/pony-workflow'
import { subtitleStyleOf } from '../../shared/subtitle-style'
import { planPipeline } from '../../shared/pipeline'
import { buildAudioMix, buildVoiceTrack, burnSubtitles, encodeImageClip, exportConcat, extractCover, muxAudio, resolveFfmpeg, runFfmpeg } from './render/ffmpeg'
import { listWindowsVoices, synthesizeToWav } from './voice'
import { musicTrackSeconds, overflowShots, planVoiceSegments } from '../../shared/audio'
import { isMusicMood, musicMoodLabel, synthesizeMusic, type MusicMood } from './music'

const MAX_TASKS = 300
const MAX_WORKFLOW_JSON = 1_500_000
const MAX_CONCURRENT_TASKS = 2
const MAX_EXPORT_DIR = 500
const PROJECT_FILE = 'project.json'
const STORYBOARD_FILE = 'storyboard.json'
const PROVIDERS_FILE = 'providers.json'
const SETTINGS_FILE = 'settings.json'
const TASKS_FILE = 'tasks.json'

interface ProviderMeta {
  label: string
  kind: 'local' | 'cloud'
  capability: VideoProviderCapability
  builtIn: boolean
  enabled: boolean
  baseUrl: string
  model: string
  workflowJson: string
  pricing: VideoPricing
  description: string
  secretKeys: string[]
}

const PROVIDER_META: Record<VideoProviderId, ProviderMeta> = {
  mock: {
    label: '本地演示（内置）',
    kind: 'local',
    capability: 'video',
    builtIn: true,
    enabled: true,
    baseUrl: '',
    model: 'mock',
    workflowJson: '',
    pricing: { amount: 0, unit: '镜', note: '内置占位画面，不产生费用' },
    description: '无需配置，生成占位首帧/视频片段，用于在未接入模型时走通流程',
    secretKeys: [],
  },
  template: {
    label: '本地模板（内置）',
    kind: 'local',
    capability: 'text',
    builtIn: true,
    enabled: true,
    baseUrl: '',
    model: 'template',
    workflowJson: '',
    pricing: { amount: 0, unit: '次', note: '内置分镜模板' },
    description: '内置分镜模板，不依赖网络或本地模型',
    secretKeys: [],
  },
  comfyui: {
    label: 'ComfyUI 本地执行器',
    kind: 'local',
    capability: 'video',
    builtIn: false,
    enabled: false,
    baseUrl: 'http://127.0.0.1:8188',
    model: 'local',
    workflowJson: '',
    pricing: { amount: 0, unit: '镜', note: '本机算力/电费，不产生 API 费用' },
    description: '本地 ComfyUI API 工作流；需要粘贴含 {{prompt}} 等占位符的 API 格式 JSON',
    secretKeys: [],
  },
  ollama: {
    label: 'Ollama 本地文本模型',
    kind: 'local',
    capability: 'text',
    builtIn: false,
    enabled: false,
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    workflowJson: '',
    pricing: { amount: 0, unit: '次', note: '本机推理，不产生 API 费用' },
    description: '本地 Ollama，用于生成脚本和分镜 JSON',
    secretKeys: [],
  },
  kling: {
    label: '可灵 AI',
    kind: 'cloud',
    capability: 'video',
    builtIn: false,
    enabled: false,
    baseUrl: 'https://api-beijing.klingai.com',
    model: 'kling-v1-6',
    workflowJson: '',
    pricing: { amount: 2.8, unit: '5s 1080p', note: '参考价，按 5 秒折算；实际以厂商账单为准' },
    description: '云端可灵文生视频；需要 Access Key 与 Secret Key',
    secretKeys: ['accessKey', 'secretKey'],
  },
  jimeng: {
    label: '即梦 Seedance',
    kind: 'cloud',
    capability: 'video',
    builtIn: false,
    enabled: false,
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedance-1-0-pro-250528',
    workflowJson: '',
    pricing: { amount: 1.9, unit: '5s 720p', note: '参考价，按 5 秒折算；实际以厂商账单为准' },
    description: '火山方舟 Seedance 视频生成；需要 API Key',
    secretKeys: ['apiKey'],
  },
  wanxiang: {
    label: '通义万相（Token Plan）',
    kind: 'cloud',
    capability: 'video',
    builtIn: false,
    enabled: false,
    baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com',
    model: 'wan3.0-video',
    workflowJson: '',
    pricing: { amount: 0, unit: 'Token Plan Credits', note: '按 Token Plan Credits 消耗，以百炼订阅用量统计为准；不按 API 调用费另计' },
    description: '阿里云百炼 Token Plan 的万相视频模型（wan3.0-video / happyhorse / happywan）；需要 sk-sp- 开头的 Token Plan API Key，走独立异步视频接口。',
    secretKeys: ['apiKey'],
  },
}

const PROVIDER_IDS = Object.keys(PROVIDER_META) as VideoProviderId[]

interface ProviderRecord {
  enabled?: boolean
  baseUrl?: string
  model?: string
  workflowJson?: string
  lastTest?: VideoProviderTestResult | null
}

interface ProvidersFile {
  version?: unknown
  providers?: Partial<Record<VideoProviderId, ProviderRecord>>
}

interface StoredSettings {
  ffmpegPath: string
  monthlyBudget: number
}

interface TasksFile {
  version?: unknown
  tasks?: VideoTaskView[]
}

interface StoryboardFile {
  version?: unknown
  shots?: VideoShot[]
}

interface TaskRuntime {
  controller: AbortController
}

const templateAdapter: VideoProviderAdapter = {
  id: 'template',
  capability: 'text',
  async test() {
    return { ok: true, message: '内置本地模板可用，无需配置' }
  },
  async generateStoryboard(input) {
    return buildTemplateStoryboard(input)
  },
}

const ADAPTERS: Record<VideoProviderId, VideoProviderAdapter> = {
  mock: mockProvider,
  template: templateAdapter,
  comfyui: comfyuiProvider,
  ollama: ollamaProvider,
  kling: klingProvider,
  jimeng: jimengProvider,
  wanxiang: wanxiangProvider,
}

const COMFY_BASE_URL = 'http://127.0.0.1:8188'
const COMFY_FIXED_DIRS = [
  'D:\\AI\\ComfyUI',
  'D:\\下载\\ComfyUI-master',
  'D:\\ComfyUI',
  'C:\\ComfyUI',
]

function isComfyRoot(dir: string): boolean {
  return existsSync(join(dir, 'main.py')) && existsSync(join(dir, 'models'))
}

/** 在本机找 ComfyUI：先看环境变量，再扫 AI/下载目录与常见固定位置。 */
function findComfyUiRoot(): string | null {
  const candidates = new Set<string>()
  for (const value of [process.env.PERSON_WORKBENCH_COMFYUI_DIR, process.env.COMFYUI_DIR]) {
    if (typeof value === 'string' && value.trim()) candidates.add(resolve(value.trim()))
  }
  for (const parent of ['D:\\AI', 'D:\\下载', 'D:\\', 'C:\\']) {
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        if (!entry.name.toLowerCase().includes('comfyui')) continue
        candidates.add(join(parent, entry.name))
      }
    } catch {
      // 盘符/目录不存在时跳过。
    }
  }
  for (const dir of COMFY_FIXED_DIRS) candidates.add(dir)
  for (const candidate of candidates) {
    if (isComfyRoot(candidate)) return resolve(candidate)
  }
  return null
}

function listComfyCheckpoints(root: string | null): string[] {
  if (!root) return []
  const dir = join(root, 'models', 'checkpoints')
  try {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(safetensors|ckpt|pt|pth)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => {
        const lp = /pony/i.test(left) ? 0 : 1
        const rp = /pony/i.test(right) ? 0 : 1
        if (lp !== rp) return lp - rp
        return left.localeCompare(right)
      })
    return files
  } catch {
    return []
  }
}

function discoverComfyUILocal(): VideoComfyDiscovery {
  const rootDir = findComfyUiRoot()
  const checkpoints = listComfyCheckpoints(rootDir)
  const suggestedModel = checkpoints.find((name) => /pony/i.test(name)) ?? checkpoints[0] ?? null
  const dims = comfyDimensions('16:9')
  return {
    installed: Boolean(rootDir),
    rootDir,
    baseUrl: COMFY_BASE_URL,
    checkpoints,
    suggestedModel,
    workflowJson: rootDir && suggestedModel ? buildPonyWorkflow() : '',
    width: dims.width,
    height: dims.height,
    steps: PONY_STEPS,
    note: rootDir
      ? (suggestedModel
        ? `已找到本机 ComfyUI 与 Pony 类模型，默认低显存工作流 ${PONY_STEPS} 步，适合 8GB 显存。请确保 ComfyUI 运行在 ${COMFY_BASE_URL}（--lowvram --fp16-vae）。`
        : `已找到 ComfyUI（${rootDir}），但 models/checkpoints 下没有可用模型。`)
      : `未找到本机 ComfyUI；可设置 PERSON_WORKBENCH_COMFYUI_DIR，或在模型页手动填写地址和工作流。`,
  }
}

function now(): number {
  return Date.now()
}

function clampString(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  return text.slice(0, max)
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(file, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

function defaultProject(root: string, imageProvider: VideoProviderId = 'mock'): VideoProject {
  // 单项目布局取仓库目录名；多项目布局取 projects/<id>，由 helper 统一判断。
  const name = videoProjectDisplayName(root)
  const stamp = now()
  return {
    version: 1,
    id: randomUUID(),
    name,
    topic: name,
    style: imageProvider === 'comfyui' ? 'anime, detailed illustration, soft lighting' : '自然 · 温暖 · 治愈',
    aspect: '16:9',
    resolution: '1280x720',
    fps: 30,
    targetDuration: 45,
    budgetLimit: 300,
    routePolicy: 'local-first',
    fallbackOnFailure: true,
    requireUploadConfirm: true,
    workflowName: '自由创作',
    assignments: { script: 'template', image: imageProvider, voice: 'planned', music: 'planned' },
    subtitles: false,
    subtitleFontSize: 18,
    subtitleMargin: 24,
    subtitleOutline: true,
    subtitlePosition: 'bottom',
    subtitleAlign: 'center',
    musicFile: null,
    musicVolume: 0.4,
    musicMood: 'calm',
    voiceName: null,
    voiceRate: 0,
    exportQuality: 'balanced',
    exportCover: false,
    createdAt: stamp,
    updatedAt: stamp,
    exportedAt: null,
    exportFile: null,
    exportDir: '',
  }
}

function normalizeProject(raw: unknown, root: string, imageProvider: VideoProviderId = 'mock'): VideoProject {
  const base = defaultProject(root, imageProvider)
  if (!isRecord(raw)) return base
  const aspect: VideoAspect = isVideoAspect(raw.aspect) ? raw.aspect : base.aspect
  const assignmentsRaw = isRecord(raw.assignments) ? raw.assignments : {}
  const pickProvider = (value: unknown, fallback: VideoProviderId): VideoProviderId =>
    isVideoProviderId(value) ? value : fallback
  const assignments: VideoModelAssignments = {
    script: pickProvider(assignmentsRaw.script, base.assignments.script),
    image: pickProvider(assignmentsRaw.image, base.assignments.image),
    voice: typeof assignmentsRaw.voice === 'string' ? assignmentsRaw.voice : base.assignments.voice,
    music: typeof assignmentsRaw.music === 'string' ? assignmentsRaw.music : base.assignments.music,
  }
  const resolution = aspect === '9:16'
    ? '720x1280'
    : aspect === '1:1' ? '720x720' : '1280x720'
  return {
    version: 1,
    id: typeof raw.id === 'string' && raw.id ? raw.id : base.id,
    name: clampString(raw.name, 80, base.name),
    topic: clampString(raw.topic, 200, base.topic),
    style: clampString(raw.style, 160, base.style),
    aspect,
    resolution: clampString(raw.resolution, 30, resolution),
    fps: clampNumber(raw.fps, 12, 60, base.fps),
    targetDuration: clampNumber(raw.targetDuration, 3, 600, base.targetDuration),
    budgetLimit: clampNumber(raw.budgetLimit, 0, 1_000_000, base.budgetLimit),
    routePolicy: isVideoRoutePolicy(raw.routePolicy) ? raw.routePolicy : base.routePolicy,
    fallbackOnFailure: typeof raw.fallbackOnFailure === 'boolean' ? raw.fallbackOnFailure : base.fallbackOnFailure,
    requireUploadConfirm: typeof raw.requireUploadConfirm === 'boolean' ? raw.requireUploadConfirm : base.requireUploadConfirm,
    workflowName: clampString(raw.workflowName, 80, base.workflowName),
    assignments,
    subtitles: typeof raw.subtitles === 'boolean' ? raw.subtitles : base.subtitles,
    subtitleFontSize: Math.round(clampNumber(raw.subtitleFontSize, 8, 48, base.subtitleFontSize)),
    subtitleMargin: Math.round(clampNumber(raw.subtitleMargin, 0, 200, base.subtitleMargin)),
    subtitleOutline: typeof raw.subtitleOutline === 'boolean' ? raw.subtitleOutline : base.subtitleOutline,
    subtitlePosition: isVideoSubtitlePosition(raw.subtitlePosition) ? raw.subtitlePosition : base.subtitlePosition,
    subtitleAlign: isVideoSubtitleAlign(raw.subtitleAlign) ? raw.subtitleAlign : base.subtitleAlign,
    musicFile: typeof raw.musicFile === 'string' && raw.musicFile ? raw.musicFile : null,
    musicVolume: clampNumber(raw.musicVolume, 0, 1, base.musicVolume),
    musicMood: isVideoMusicMood(raw.musicMood) ? raw.musicMood : base.musicMood,
    voiceName: typeof raw.voiceName === 'string' && raw.voiceName.trim() ? raw.voiceName.trim() : null,
    voiceRate: Math.round(clampNumber(raw.voiceRate, -10, 10, base.voiceRate)),
    exportQuality: isVideoExportQuality(raw.exportQuality) ? raw.exportQuality : base.exportQuality,
    exportCover: typeof raw.exportCover === 'boolean' ? raw.exportCover : base.exportCover,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : base.createdAt,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : base.updatedAt,
    exportedAt: typeof raw.exportedAt === 'number' ? raw.exportedAt : null,
    exportFile: typeof raw.exportFile === 'string' ? raw.exportFile : null,
    exportDir: typeof raw.exportDir === 'string' ? raw.exportDir.trim().slice(0, MAX_EXPORT_DIR) : '',
  }
}

function normalizeShot(raw: unknown, index: number): VideoShot | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) return null
  const stamp = typeof raw.updatedAt === 'number' ? raw.updatedAt : now()
  const status: VideoShotStatus = raw.status === 'queued' || raw.status === 'running' || raw.status === 'done' || raw.status === 'error'
    ? raw.status
    : 'idle'
  return {
    id: raw.id,
    index: typeof raw.index === 'number' && Number.isFinite(raw.index) ? Math.max(1, Math.round(raw.index)) : index + 1,
    title: clampString(raw.title, 60, `镜头 ${index + 1}`),
    prompt: clampString(raw.prompt, 4000, ''),
    negativePrompt: clampString(raw.negativePrompt, 1000, ''),
    durationSec: clampNumber(raw.durationSec, 0.5, 60, 3.5),
    shotSize: clampString(raw.shotSize, 30, ''),
    cameraMove: clampString(raw.cameraMove, 40, ''),
    narration: clampString(raw.narration, 600, ''),
    subtitle: clampString(raw.subtitle, 300, ''),
    provider: isVideoProviderId(raw.provider) ? raw.provider : 'mock',
    model: clampString(raw.model, 80, 'mock'),
    status,
    progress: clampNumber(raw.progress, 0, 1, status === 'done' ? 1 : 0),
    costEstimate: clampNumber(raw.costEstimate, 0, 1_000_000, 0),
    seed: typeof raw.seed === 'number' && Number.isFinite(raw.seed) ? Math.round(raw.seed) : null,
    error: typeof raw.error === 'string' ? raw.error : null,
    locked: raw.locked === true,
    assetFile: typeof raw.assetFile === 'string' && raw.assetFile ? raw.assetFile : null,
    previewFile: typeof raw.previewFile === 'string' && raw.previewFile ? raw.previewFile : null,
    assetKind: raw.assetKind === 'video' || raw.assetKind === 'image' ? raw.assetKind : null,
    assetDurationSec: typeof raw.assetDurationSec === 'number' && Number.isFinite(raw.assetDurationSec) && raw.assetDurationSec > 0
      ? raw.assetDurationSec
      : null,
    assetUrl: null,
    previewUrl: null,
    voiceFile: typeof raw.voiceFile === 'string' && raw.voiceFile ? raw.voiceFile : null,
    voiceDurationSec: clampNumber(raw.voiceDurationSec, 0, 600, 0),
    voiceUrl: null,
    voiceSpec: typeof raw.voiceSpec === 'string' && raw.voiceSpec ? raw.voiceSpec : null,
    taskId: typeof raw.taskId === 'string' && raw.taskId ? raw.taskId : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : stamp,
    updatedAt: stamp,
  }
}

function estimateCost(provider: VideoProviderId, durationSec: number): number {
  const meta = PROVIDER_META[provider]
  if (!meta || meta.pricing.amount <= 0) return 0
  const scale = provider === 'kling' || provider === 'jimeng'
    ? Math.max(1, Math.round(durationSec / 5))
    : 1
  return Math.round(meta.pricing.amount * scale * 100) / 100
}

function monthKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${d.getMonth()}`
}

/**
 * 视频工作台的主进程服务。
 *
 * 数据边界：
 * - 项目数据落在 `<项目根>/video/`（project/storyboard/assets/exports），可被 Agent 读取和版本化；
 * - 全局配置/密钥/任务落在 `userData/video/`，其中密钥只有 safeStorage 密文；
 * - 任务队列是内存 + JSON 持久化；真实 Provider 调用在锁外执行，完成后再回到互斥区写文件，
 *   避免长时间网络请求把用户的编辑操作全部卡住。
 */
export class VideoService {
  private readonly userData: string
  private readonly videoHome: string
  private readonly onEvent: (event: VideoEvent) => void
  private readonly secrets: VideoSecretStore
  private readonly media = new VideoMediaServer()
  private readonly share = new VideoShareServer()
  /** 正在进行的导出：用来支持中途取消。 */
  private exportRun: { root: string; controller: AbortController; outputs: string[] } | null = null
  private pipelineRun: { root: string; controller: AbortController } | null = null
  private tasks: VideoTaskView[] = []
  private settings: StoredSettings = { ffmpegPath: '', monthlyBudget: 300 }
  private readonly active = new Map<string, TaskRuntime>()
  private mutationChain: Promise<void> = Promise.resolve()
  private started = false
  private startPromise: Promise<void> | null = null
  private readonly ffmpegCache = new Map<string, string | null>()
  private comfyCache: { at: number; value: VideoComfyDiscovery } | null = null
  private comfyReachCache: { at: number; value: boolean } | null = null
  private voicesCache: { at: number; value: VideoVoiceOption[] } | null = null
  private readonly tempRoot: string | null

  constructor(userData: string, onEvent: (event: VideoEvent) => void = () => undefined, tempRoot?: string) {
    this.userData = userData
    this.videoHome = join(userData, 'video')
    this.onEvent = onEvent
    this.secrets = new VideoSecretStore(join(this.videoHome, 'credentials.json'))
    this.tempRoot = tempRoot ?? null
  }

  async start(): Promise<void> {
    if (this.started) return
    if (!this.startPromise) {
      this.startPromise = (async () => {
        await mkdir(this.videoHome, { recursive: true })
        await this.media.start()
        // 上一次进程被强杀时，任务临时目录来不及删；这里扫一遍超过一天的清掉。
        await this.sweepStaleTaskDirs()
        const storedSettings = await readJsonFile<Partial<StoredSettings>>(join(this.videoHome, SETTINGS_FILE), {})
        this.settings = {
          ffmpegPath: typeof storedSettings.ffmpegPath === 'string' ? storedSettings.ffmpegPath : '',
          monthlyBudget: clampNumber(storedSettings.monthlyBudget, 0, 1_000_000, 300),
        }
        const taskFile = await readJsonFile<TasksFile>(join(this.videoHome, TASKS_FILE), {})
        const restored = Array.isArray(taskFile.tasks) ? taskFile.tasks : []
        // 上次进程退出时未完成的任务无法自动续跑（远端可能已扣费/已有结果），
        // 标成 error 让用户在任务面板手动重试；对应镜头在打开项目时也会恢复为空闲。
        this.tasks = restored
          .filter((task): task is VideoTaskView => isRecord(task) && typeof task.id === 'string' && typeof task.projectRoot === 'string')
          .map((task): VideoTaskView => {
            if (task.status === 'queued' || task.status === 'running') {
              return { ...task, status: 'error', progress: 0, error: '应用重启，任务已中断，可重试', updatedAt: now(), finishedAt: now() }
            }
            return task
          })
          .slice(-MAX_TASKS)
        if (this.tasks.length) await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
        this.started = true
      })().finally(() => { this.startPromise = null })
    }
    await this.startPromise
  }

  async dispose(): Promise<void> {
    for (const runtime of this.active.values()) {
      try { runtime.controller.abort(new Error('应用退出')) } catch { /* ignore */ }
    }
    this.active.clear()
    await this.media.close().catch(() => undefined)
    await this.share.stop().catch(() => undefined)
  }

  /**
   * 清掉上次进程被强杀时残留的任务临时目录（只清一天前的，正在用的不动）。
   *
   * 这些目录里是生成失败的半成品，不清会一直占着系统临时目录。
   */
  private async sweepStaleTaskDirs(): Promise<void> {
    const root = this.tempRoot ?? tmpdir()
    let names: string[] = []
    try {
      names = readdirSync(root)
    } catch {
      return
    }
    const cutoff = now() - 24 * 60 * 60 * 1000
    for (const name of names) {
      if (!name.startsWith('person-workbench-video-task-')) continue
      const full = join(root, name)
      try {
        if ((statSync(full, { throwIfNoEntry: false })?.mtimeMs ?? now()) > cutoff) continue
        await rm(full, { recursive: true, force: true })
      } catch {
        // 删不掉就算了，下次启动再试。
      }
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(task, task)
    this.mutationChain = run.then(() => undefined, () => undefined)
    return run
  }

  private emit(type: VideoEvent['type'], root: string | null, taskId?: string): void {
    try {
      this.onEvent({ type, root, ...(taskId ? { taskId } : {}), at: now() })
    } catch {
      // 事件推送失败不能影响任务写盘。
    }
  }

  /** 一键成片的步骤进度：只带步骤名与整体比例。 */
  private emitPipeline(root: string, step: string, progress: number): void {
    try {
      this.onEvent({ type: 'pipeline', root, step, progress: Math.min(1, Math.max(0, progress)), at: now() })
    } catch {
      // 同上。
    }
  }

  /** 导出进度：只带比例和阶段文案，不刷新整份状态，避免长任务刷屏。 */
  private emitExport(root: string, progress: number, phase: string): void {
    try {
      this.onEvent({
        type: 'export',
        root,
        progress: Math.min(1, Math.max(0, progress)),
        phase,
        at: now(),
      })
    } catch {
      // 同上。
    }
  }

  private ffmpegResolved(): string | null {
    const key = this.settings.ffmpegPath
    if (this.ffmpegCache.has(key)) return this.ffmpegCache.get(key) ?? null
    const extras = [
      join(this.userData, 'video', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    ]
    const resolved = resolveFfmpeg(this.settings.ffmpegPath, extras)
    this.ffmpegCache.set(key, resolved)
    return resolved
  }

  private providerRecords(): Promise<Partial<Record<VideoProviderId, ProviderRecord>>> {
    return readJsonFile<ProvidersFile>(join(this.videoHome, PROVIDERS_FILE), {})
      .then((file) => (isRecord(file.providers) ? file.providers : {}))
  }

  private async saveProviderRecords(records: Partial<Record<VideoProviderId, ProviderRecord>>): Promise<void> {
    await writeJsonAtomic(join(this.videoHome, PROVIDERS_FILE), { version: 1, providers: records })
  }

  private comfyDefaults(): { model: string; workflowJson: string } {
    const meta = PROVIDER_META.comfyui
    const discovered = this.comfyDiscovery()
    return {
      model: discovered.installed && discovered.suggestedModel ? discovered.suggestedModel : meta.model,
      workflowJson: discovered.installed && discovered.workflowJson ? discovered.workflowJson : meta.workflowJson,
    }
  }

  private providerEnabled(id: VideoProviderId, records: Partial<Record<VideoProviderId, ProviderRecord>>): boolean {
    const meta = PROVIDER_META[id]
    if (meta.builtIn) return true
    const record = records[id] ?? {}
    if (typeof record.enabled === 'boolean') return record.enabled
    // 本机自动发现 ComfyUI + Pony 模型时默认开启；用户显式停用后仍以保存的 false 为准。
    if (id === 'comfyui') {
      const discovered = this.comfyDiscovery()
      return Boolean(discovered.installed && discovered.suggestedModel)
    }
    return false
  }

  private providerConfig(id: VideoProviderId, records: Partial<Record<VideoProviderId, ProviderRecord>>): ProviderRuntimeConfig {
    const meta = PROVIDER_META[id]
    const record = records[id] ?? {}
    const comfy = id === 'comfyui' ? this.comfyDefaults() : null
    const savedModel = clampString(record.model, 200, '')
    const savedWorkflow = typeof record.workflowJson === 'string' ? record.workflowJson : ''
    return {
      id,
      baseUrl: clampString(record.baseUrl, 500, meta.baseUrl),
      model: comfy ? (savedModel && savedModel !== 'local' ? savedModel : comfy.model) : (savedModel || meta.model),
      workflowJson: (savedWorkflow.trim() ? savedWorkflow.slice(0, MAX_WORKFLOW_JSON) : (comfy?.workflowJson ?? meta.workflowJson)),
      secrets: meta.secretKeys.length ? this.secrets.get(id) : {},
      pricing: meta.pricing,
      ffmpegPath: this.ffmpegResolved() ?? undefined,
    }
  }

  private isProviderReady(id: VideoProviderId, records: Partial<Record<VideoProviderId, ProviderRecord>>): { ok: boolean; reason?: string } {
    const meta = PROVIDER_META[id]
    if (!meta) return { ok: false, reason: `未知 Provider：${id}` }
    if (meta.builtIn) return { ok: true }
    if (!this.providerEnabled(id, records)) return { ok: false, reason: `${meta.label} 未启用，请在「模型」页开启并配置` }
    if (meta.secretKeys.length && !this.secrets.has(id, meta.secretKeys)) {
      return { ok: false, reason: `${meta.label} 缺少密钥，请在「模型」页填写` }
    }
    return { ok: true }
  }

  private providerSummaries(records: Partial<Record<VideoProviderId, ProviderRecord>>): VideoProviderSummary[] {
    return PROVIDER_IDS.map((id) => {
      const meta = PROVIDER_META[id]
      const record = records[id] ?? {}
      const comfy = id === 'comfyui' ? this.comfyDefaults() : null
      const hasSecret = meta.secretKeys.length
        ? this.secrets.has(id, meta.secretKeys)
        : true
      const savedModel = clampString(record.model, 200, '')
      const savedWorkflow = typeof record.workflowJson === 'string' ? record.workflowJson : ''
      return {
        id,
        label: meta.label,
        kind: providerKindOf(id),
        capability: meta.capability,
        builtIn: meta.builtIn,
        enabled: this.providerEnabled(id, records),
        baseUrl: clampString(record.baseUrl, 500, meta.baseUrl),
        model: comfy ? (savedModel && savedModel !== 'local' ? savedModel : comfy.model) : (savedModel || meta.model),
        workflowJson: (savedWorkflow.trim() ? savedWorkflow.slice(0, MAX_WORKFLOW_JSON) : (comfy?.workflowJson ?? meta.workflowJson)),
        hasSecret,
        pricing: meta.pricing,
        lastTest: record.lastTest ?? null,
        description: meta.description,
      }
    })
  }

  private projectPaths(root: string): {
    root: string
    videoDir: string
    assetsDir: string
    exportsDir: string
    projectFile: string
    storyboardFile: string
  } {
    // root 就是视频工作区（<项目>/video），数据文件直接放在工作区根下。
    const videoDir = resolve(root)
    return {
      root,
      videoDir,
      assetsDir: join(videoDir, 'assets'),
      exportsDir: join(videoDir, 'exports'),
      projectFile: join(videoDir, PROJECT_FILE),
      storyboardFile: join(videoDir, STORYBOARD_FILE),
    }
  }

  private async validateRoot(raw: string): Promise<string> {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('缺少项目目录')
    const root = resolve(raw.trim())
    const info = await stat(root).catch(() => null)
    if (info?.isDirectory()) return root
    if (info) throw new Error('视频工作区不是文件夹')
    // 视频工作区可能还没有创建（新项目第一次打开视频页）；父目录存在就自动建出来。
    const parent = await stat(dirname(root)).catch(() => null)
    if (!parent?.isDirectory()) throw new Error('视频工作区不存在或无法创建')
    await mkdir(root, { recursive: true })
    return root
  }

  private comfyDiscovery(force = false): VideoComfyDiscovery {
    if (!force && this.comfyCache && now() - this.comfyCache.at < 30_000) return this.comfyCache.value
    const value = discoverComfyUILocal()
    this.comfyCache = { at: now(), value }
    return value
  }

  private defaultImageProvider(): VideoProviderId {
    const discovered = this.comfyDiscovery()
    return discovered.installed && discovered.suggestedModel ? 'comfyui' : 'mock'
  }

  /**
   * 和同步版一样，但会先确认 ComfyUI 真的在跑。
   *
   * 「装了但没启动」是最常见的情况：老逻辑会把它当默认 Provider，新用户第一次
   * 「生成画面」就整批失败。探测一次 /system_stats（800ms 超时，结果缓存 30 秒）。
   */
  private async defaultImageProviderAsync(): Promise<VideoProviderId> {
    // 用户显式配好的云端 Provider 优先：他填了 key 就是明确要用它，不该被本地
    // 演示顶掉（之前新项目一律落回 mock，配了通义万相也照样出占位图）。
    const records = await this.providerRecords()
    for (const id of PROVIDER_IDS) {
      const meta = PROVIDER_META[id]
      if (meta.capability !== 'video' || meta.kind !== 'cloud') continue
      if (this.isProviderReady(id, records).ok) return id
    }
    const discovered = this.comfyDiscovery()
    if (!discovered.installed || !discovered.suggestedModel) return 'mock'
    if (await this.comfyReachable(discovered.baseUrl)) return 'comfyui'
    return 'mock'
  }

  /** ComfyUI 的 HTTP 端口通不通；缓存 30 秒，避免每次建项目都等一次超时。 */
  private async comfyReachable(baseUrl: string): Promise<boolean> {
    if (this.comfyReachCache && now() - this.comfyReachCache.at < 30_000) return this.comfyReachCache.value
    let value = false
    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/system_stats`, {
        signal: AbortSignal.timeout(800),
      })
      value = response.ok
    } catch {
      value = false
    }
    this.comfyReachCache = { at: now(), value }
    return value
  }

  async discoverComfyUI(): Promise<VideoComfyDiscovery> {
    await this.start()
    return this.comfyDiscovery(true)
  }

  private async ensureProject(root: string): Promise<VideoProject> {
    const paths = this.projectPaths(root)
    await mkdir(paths.assetsDir, { recursive: true })
    await mkdir(paths.exportsDir, { recursive: true })
    const raw = await readJsonFile<unknown>(paths.projectFile, null)
    const project = normalizeProject(raw, root, this.defaultImageProvider())
    if (!raw) await writeJsonAtomic(paths.projectFile, project)
    // 即使还没有生成分镜，也先落一个空 storyboard.json，方便用户/Agent 直接看到项目数据结构。
    const storyboardInfo = await stat(paths.storyboardFile).catch(() => null)
    if (!storyboardInfo?.isFile()) await writeJsonAtomic(paths.storyboardFile, { version: 1, shots: [] })
    return project
  }

  private async loadProject(root: string): Promise<VideoProject> {
    const paths = this.projectPaths(root)
    const raw = await readJsonFile<unknown>(paths.projectFile, null)
    if (!raw) return this.ensureProject(root)
    return normalizeProject(raw, root, this.defaultImageProvider())
  }

  private async saveProject(root: string, project: VideoProject): Promise<void> {
    await writeJsonAtomic(this.projectPaths(root).projectFile, project)
  }

  private async loadShots(root: string): Promise<VideoShot[]> {
    const paths = this.projectPaths(root)
    const file = await readJsonFile<StoryboardFile>(paths.storyboardFile, {})
    const list = Array.isArray(file.shots) ? file.shots : []
    const shots = list
      .map((item, index) => normalizeShot(item, index))
      .filter((item): item is VideoShot => Boolean(item))
    return shots.sort((a, b) => a.index - b.index)
  }

  private async saveShots(root: string, shots: VideoShot[]): Promise<void> {
    // 只持久化磁盘字段，URL 和临时状态不落盘（字段清单在 shared 里钉死）。
    const list = shots.map((shot) => toPersistedShot(shot))
    await writeJsonAtomic(this.projectPaths(root).storyboardFile, { version: 1, shots: list })
  }

  private taskView(task: VideoTaskView): VideoTaskView {
    return { ...task }
  }

  private shotsWithUrls(root: string, shots: VideoShot[]): VideoShot[] {
    const assetsDir = this.projectPaths(root).assetsDir
    return shots.map((shot) => {
      const assetUrl = shot.assetFile ? this.media.register(join(assetsDir, shot.assetFile)) : null
      const previewUrl = shot.previewFile ? this.media.register(join(assetsDir, shot.previewFile)) : null
      const voiceUrl = shot.voiceFile ? this.media.register(join(assetsDir, shot.voiceFile)) : null
      return { ...shot, assetUrl, previewUrl, voiceUrl }
    })
  }

  private monthlyCost(): number {
    const current = monthKey(now())
    return Math.round(
      this.tasks
        .filter((task) => task.status === 'done' && monthKey(task.finishedAt ?? task.updatedAt) === current)
        .reduce((sum, task) => sum + (Number(task.cost) || 0), 0) * 100,
    ) / 100
  }

  private async stateOf(root: string): Promise<VideoWorkbenchState> {
    const project = await this.loadProject(root)
    const shots = await this.loadShots(root)
    const records = await this.providerRecords()
    const ffmpegResolved = this.ffmpegResolved()
    const runtimeSettings: VideoRuntimeSettings = {
      ...this.settings,
      ffmpegAvailable: Boolean(ffmpegResolved),
      ffmpegResolved,
      monthlyCost: this.monthlyCost(),
    }
    const tasks = this.tasks
      .filter((task) => task.projectRoot === root)
      .slice(-80)
      .reverse()
      .map((task) => this.taskView(task))
    return {
      root,
      project,
      shots: this.shotsWithUrls(root, shots),
      providers: this.providerSummaries(records),
      tasks,
      exports: this.listExports(root, project),
      settings: runtimeSettings,
      templates: [...VIDEO_TEMPLATES],
      musicUrl: project.musicFile ? this.media.register(join(this.projectPaths(root).assetsDir, project.musicFile)) : null,
      exportMissing: this.exportFileMissing(root, project),
      exportStale: exportIsStale(project.exportedAt, shots),
      updatedAt: now(),
    }
  }

  /**
   * 上次导出的成片还在不在。
   * 只记文件名的话，用户把文件挪走/删掉后界面仍会显示「上次导出 xxx.mp4」，
   * 模型读状态时也会被带偏，所以状态里显式给一个标记让界面说实话。
   */
  private exportFileMissing(root: string, project: VideoProject): boolean {
    if (!project.exportFile) return false
    const exportDir = project.exportDir ? resolve(project.exportDir) : this.projectPaths(root).exportsDir
    return !existsSync(join(exportDir, project.exportFile))
  }

  /** 导出目录：项目自定义目录优先，否则用工作区内的 exports/。 */
  private exportDirOf(root: string, project: VideoProject): string {
    return project.exportDir ? resolve(project.exportDir) : this.projectPaths(root).exportsDir
  }

  /**
   * 扫导出目录里的成片历史。
   * 以磁盘为准而不是 project.json：用户手工拷入/改名的文件也能出现在列表里。
   */
  private listExports(root: string, project: VideoProject): VideoExportEntry[] {
    const dir = this.exportDirOf(root, project)
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      return []
    }
    const entries: VideoExportEntry[] = []
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.mp4')) continue
      const info = statSync(join(dir, name), { throwIfNoEntry: false })
      if (!info?.isFile()) continue
      const stem = name.slice(0, -4)
      entries.push({
        file: name,
        url: this.media.register(join(dir, name)),
        size: info.size,
        modifiedAt: info.mtimeMs,
        current: project.exportFile === name,
        hasSubtitles: existsSync(join(dir, `${stem}.srt`)),
        hasCover: existsSync(join(dir, `${stem}_cover.jpg`)),
      })
    }
    return entries.sort((left, right) => right.modifiedAt - left.modifiedAt).slice(0, 30)
  }

  /**
   * 列出一个视频工作区里的所有片子。
   *
   * 兼容两种布局并存：旧的单项目直接放在 `<项目>/video`，多项目放在
   * `video/projects/<id>/`。只读磁盘，不会顺手创建任何目录。
   */
  async listProjects(input: { workspaceRoot: string }): Promise<VideoProjectSummary[]> {
    await this.start()
    const raw = String(input.workspaceRoot ?? '').trim()
    if (!raw) throw new Error('缺少视频工作区目录')
    const workspace = resolve(raw)
    const projects: VideoProjectSummary[] = []
    const collect = async (dir: string, id: string, legacy: boolean): Promise<void> => {
      const projectFile = join(dir, 'project.json')
      const info = await readJsonFile<unknown>(projectFile, null)
      if (!info) return
      const project = normalizeProject(info, dir, this.defaultImageProvider())
      const storyboard = await readJsonFile<{ shots?: unknown[] } | null>(join(dir, STORYBOARD_FILE), null)
      const shots = Array.isArray(storyboard?.shots) ? storyboard.shots.length : 0
      projects.push({
        id,
        root: dir,
        name: project.name || videoProjectDisplayName(dir),
        shotCount: shots,
        updatedAt: project.updatedAt,
        legacy,
      })
    }
    await collect(workspace, '', true)
    const projectsDir = videoProjectsDir(workspace)
    let names: string[] = []
    try {
      names = readdirSync(projectsDir)
    } catch {
      names = []
    }
    for (const name of names) {
      const dir = join(projectsDir, name)
      const info = statSync(dir, { throwIfNoEntry: false })
      if (!info?.isDirectory()) continue
      await collect(dir, name, false)
    }
    return projects.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  /**
   * 在工作区里新建一个片子：目录落在 `video/projects/<slug>/`，写入默认 project/storyboard。
   * 同名目录已存在时追加 `-2`、`-3`，不覆盖已有片子。
   */
  async createProject(input: { workspaceRoot: string; name: string }): Promise<{ root: string; state: VideoWorkbenchState }> {
    await this.start()
    const raw = String(input.workspaceRoot ?? '').trim()
    if (!raw) throw new Error('缺少视频工作区目录')
    const workspace = await this.validateRoot(raw)
    const label = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 60) : '新视频'
    const projectsDir = videoProjectsDir(workspace)
    await mkdir(projectsDir, { recursive: true })
    const base = videoProjectSlug(label)
    let slug = base
    let attempt = 1
    while (existsSync(join(projectsDir, slug))) {
      attempt += 1
      slug = `${base}-${attempt}`
      if (attempt > 50) throw new Error('同名项目太多了，换个名字')
    }
    const root = join(projectsDir, slug)
    await mkdir(root, { recursive: true })
    // 新项目默认用哪个画面 Provider：只有 ComfyUI 真在跑才选它，否则用 Mock。
    // 光看「装没装」会让新用户第一次生成画面全军覆没（连不上 8188，8 条全红）。
    const project = { ...defaultProject(root, await this.defaultImageProviderAsync()), name: label }
    await writeJsonAtomic(join(root, PROJECT_FILE), project)
    await writeJsonAtomic(join(root, STORYBOARD_FILE), { version: 1, shots: [] })
    return { root, state: await this.openProject(root) }
  }

  /**
   * 删除 projects/ 下的某个片子。
   *
   * 只允许删多项目里的子目录：工作区本身（`<项目>/video`）是旧布局的唯一数据源，
   * 删掉等于把整个视频工作台清空，不该由这个入口做。删除走回收站，可撤销。
   */
  async deleteProject(input: { workspaceRoot: string; root: string }): Promise<VideoProjectSummary[]> {
    await this.start()
    const rawWorkspace = String(input.workspaceRoot ?? '').trim()
    const rawTarget = String(input.root ?? '').trim()
    if (!rawWorkspace) throw new Error('缺少视频工作区目录')
    if (!rawTarget) throw new Error('缺少要删除的视频项目目录')
    const workspace = resolve(rawWorkspace)
    const target = resolve(rawTarget)
    const id = videoProjectIdOf(target)
    if (!id) throw new Error('只能删除 projects/ 下的视频项目，工作区本身不能删')
    const expected = join(videoProjectsDir(workspace), id)
    if (expected.toLowerCase() !== target.toLowerCase()) {
      throw new Error('要删除的项目不在当前视频工作区里')
    }
    const info = await stat(target).catch(() => null)
    if (!info?.isDirectory()) throw new Error('这个视频项目已经不存在')
    await this.trashPath(target)
    return this.listProjects({ workspaceRoot: workspace })
  }

  /**
   * 给片子改显示名。
   *
   * 只改 project.json 里的 name，不动目录名：目录名是会话映射和分享路径的一部分，
   * 改目录会让已绑定的 DSH 会话失联。
   */
  async renameProject(input: { root: string; name: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const name = String(input.name ?? '').trim().slice(0, 60)
    if (!name) throw new Error('项目名不能为空')
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      if (project.name === name) return
      project.name = name
      project.updatedAt = now()
      await this.saveProject(root, project)
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: `已改名为「${name}」` }
  }

  async openProject(rawRoot: string): Promise<VideoWorkbenchState> {
    await this.start()
    const root = await this.validateRoot(rawRoot)
    return this.exclusive(async () => {
      const project = await this.ensureProject(root)
      const shots = await this.loadShots(root)
      // 只在“磁盘上的 running/queued”没有对应活动任务时才恢复成空闲：
      // 正常轮询刷新期间不能把正在生成的镜头重置掉，否则 UI 会失去转圈/进度。
      let repaired = false
      for (const shot of shots) {
        if (shot.status !== 'queued' && shot.status !== 'running') continue
        const task = shot.taskId
          ? this.tasks.find((item) => item.id === shot.taskId && item.projectRoot === root)
          : this.tasks.find((item) => item.projectRoot === root && item.shotId === shot.id && (item.status === 'queued' || item.status === 'running'))
        const live = Boolean(task && (task.status === 'queued' || task.status === 'running'))
        if (!live) {
          shot.status = 'idle'
          shot.progress = 0
          shot.taskId = null
          repaired = true
        }
      }
      if (repaired) await this.saveShots(root, shots)
      void project
      return this.stateOf(root)
    })
  }

  async generateStoryboard(input: {
    root: string
    topic?: string
    style?: string
    duration?: number
    aspect?: VideoAspect
  }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    let providerId: VideoProviderId = 'template'
    let preflightNote = ''
    let config!: ProviderRuntimeConfig
    let textInput!: { topic: string; style: string; targetDuration: number; aspect: VideoAspect; shotCount: number }
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      if (typeof input.topic === 'string') project.topic = clampString(input.topic, 200, project.topic)
      if (typeof input.style === 'string') project.style = clampString(input.style, 160, project.style)
      if (typeof input.duration === 'number' && Number.isFinite(input.duration)) {
        project.targetDuration = clampNumber(input.duration, 3, 600, project.targetDuration)
      }
      if (input.aspect && isVideoAspect(input.aspect)) {
        project.aspect = input.aspect
        project.resolution = project.aspect === '9:16' ? '720x1280' : project.aspect === '1:1' ? '720x720' : '1280x720'
      }
      project.updatedAt = now()
      await this.saveProject(root, project)
      providerId = project.assignments.script
      const adapter = ADAPTERS[providerId]
      if (!adapter || adapter.capability !== 'text') {
        providerId = 'template'
      }
      const records = await this.providerRecords()
      const readiness = this.isProviderReady(providerId, records)
      if (!readiness.ok) {
        const blockedLabel = PROVIDER_META[providerId].label
        providerId = 'template'
        preflightNote = `${blockedLabel} 未就绪（${readiness.reason ?? '缺少配置'}），已用本地模板生成分镜`
        config = this.providerConfig(providerId, records)
      } else {
        config = this.providerConfig(providerId, records)
      }
      const shotCount = Math.min(30, Math.max(3, Math.ceil(project.targetDuration / 4)))
      textInput = {
        topic: project.topic,
        style: project.style,
        targetDuration: project.targetDuration,
        aspect: project.aspect,
        shotCount,
      }
    })
    const usedProvider: VideoProviderId = providerId
    const adapter = ADAPTERS[usedProvider]
    let message = preflightNote
    let drafts: VideoShotDraft[] = []
    try {
      if (!adapter.generateStoryboard) throw new ProviderError('当前脚本 Provider 不支持生成分镜')
      const draft = await adapter.generateStoryboard(textInput, config, new AbortController().signal)
      drafts = draft.shots
      if (draft.source === 'ollama') message = `已用 Ollama（${config.model}）生成 ${drafts.length} 个分镜`
    } catch (error) {
      const reason = errorMessage(error)
      const fallback = templateAdapter.generateStoryboard
      if (fallback) {
        const draft = await fallback.call(templateAdapter, textInput, config, new AbortController().signal)
        drafts = draft.shots
      }
      // providerId 在 exclusive 回调里才被改写，TS 的控制流分析仍把它收窄为初始值，这里显式转成字符串比较。
      message = `${String(usedProvider) === 'ollama' ? 'Ollama' : '分镜 Provider'} 调用失败，已用本地模板兜底（${reason.slice(0, 120)}）`
    }
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      const existing = await this.loadShots(root)
      const imageRecords = await this.providerRecords()
      const nowStamp = now()
      const shots: VideoShot[] = drafts.map((draft, index) => {
        const provider = this.videoProviderOrFallback(project.assignments.image)
        return {
          id: randomUUID(),
          index: index + 1,
          title: clampString(draft.title, 60, `镜头 ${index + 1}`),
          prompt: clampString(draft.prompt, 4000, ''),
          negativePrompt: clampString(draft.negativePrompt, 1000, ''),
          durationSec: clampNumber(draft.durationSec, 0.5, 60, project.targetDuration / Math.max(1, drafts.length)),
          shotSize: clampString(draft.shotSize, 30, ''),
          cameraMove: clampString(draft.cameraMove, 40, ''),
          narration: clampString(draft.narration, 600, ''),
          subtitle: clampString(draft.subtitle, 300, ''),
          provider,
          model: provider === 'mock' ? 'mock' : this.providerConfig(provider, imageRecords).model,
          status: 'idle',
          progress: 0,
          costEstimate: estimateCost(provider, clampNumber(draft.durationSec, 0.5, 60, 3.5)),
          seed: randomInt(10000, 99999),
          error: null,
          locked: false,
          assetFile: null,
          previewFile: null,
          assetKind: null,
          assetDurationSec: null,
          assetUrl: null,
          previewUrl: null,
          voiceFile: null,
          voiceDurationSec: 0,
          voiceUrl: null,
          taskId: null,
          createdAt: nowStamp,
          updatedAt: nowStamp,
        }
      })
      // 旧分镜的生成产物不再被新分镜引用；保留磁盘文件作为历史，但清理旧任务的运行状态。
      for (const old of existing) {
        if (old.status === 'queued' || old.status === 'running') {
          this.cancelActiveForShot(root, old.id)
        }
      }
      await this.saveShots(root, shots)
      project.updatedAt = now()
      await this.saveProject(root, project)
    })
    this.emit('state', root)
    const state = await this.stateOf(root)
    return { state, message }
  }

  private videoProviderOrFallback(value: VideoProviderId): VideoProviderId {
    return PROVIDER_META[value]?.capability === 'video' ? value : 'mock'
  }

  private cancelActiveForShot(root: string, shotId: string): void {
    for (const task of this.tasks) {
      if (task.projectRoot === root && task.shotId === shotId && (task.status === 'running' || task.status === 'queued')) {
        task.status = 'cancelled'
        task.updatedAt = now()
        task.finishedAt = now()
        const runtime = this.active.get(task.id)
        try { runtime?.controller.abort(new Error('分镜已重新生成')) } catch { /* ignore */ }
      }
    }
  }

  async updateProject(input: { root: string; patch: VideoProjectPatch }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    let reassigned = 0
    // 在 exclusive 回调里赋值，TS 的控制流分析看不到，所以记字符串标签而不是 provider id。
    let reassignedLabel = ''
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      const patch = input.patch ?? {}
      const previousImage = project.assignments.image
      if (typeof patch.name === 'string') project.name = clampString(patch.name, 80, project.name)
      if (typeof patch.topic === 'string') project.topic = clampString(patch.topic, 200, project.topic)
      if (typeof patch.style === 'string') project.style = clampString(patch.style, 160, project.style)
      if (patch.aspect && isVideoAspect(patch.aspect)) {
        project.aspect = patch.aspect
        project.resolution = project.aspect === '9:16' ? '720x1280' : project.aspect === '1:1' ? '720x720' : '1280x720'
      }
      if (typeof patch.resolution === 'string') project.resolution = clampString(patch.resolution, 30, project.resolution)
      if (typeof patch.fps === 'number') project.fps = clampNumber(patch.fps, 12, 60, project.fps)
      if (typeof patch.targetDuration === 'number') project.targetDuration = clampNumber(patch.targetDuration, 3, 600, project.targetDuration)
      if (typeof patch.budgetLimit === 'number') project.budgetLimit = clampNumber(patch.budgetLimit, 0, 1_000_000, project.budgetLimit)
      if (patch.routePolicy && isVideoRoutePolicy(patch.routePolicy)) project.routePolicy = patch.routePolicy
      if (typeof patch.fallbackOnFailure === 'boolean') project.fallbackOnFailure = patch.fallbackOnFailure
      if (typeof patch.requireUploadConfirm === 'boolean') project.requireUploadConfirm = patch.requireUploadConfirm
      if (typeof patch.workflowName === 'string') project.workflowName = clampString(patch.workflowName, 80, project.workflowName)
      if (typeof patch.subtitles === 'boolean') project.subtitles = patch.subtitles
      if (typeof patch.subtitleFontSize === 'number') project.subtitleFontSize = Math.round(clampNumber(patch.subtitleFontSize, 8, 48, project.subtitleFontSize))
      if (typeof patch.subtitleMargin === 'number') project.subtitleMargin = Math.round(clampNumber(patch.subtitleMargin, 0, 200, project.subtitleMargin))
      if (typeof patch.subtitleOutline === 'boolean') project.subtitleOutline = patch.subtitleOutline
      if (isVideoSubtitlePosition(patch.subtitlePosition)) project.subtitlePosition = patch.subtitlePosition
      if (isVideoSubtitleAlign(patch.subtitleAlign)) project.subtitleAlign = patch.subtitleAlign
      if (patch.musicFile === null || typeof patch.musicFile === 'string') {
        project.musicFile = typeof patch.musicFile === 'string' && patch.musicFile ? patch.musicFile : null
      }
      if (typeof patch.musicVolume === 'number') project.musicVolume = clampNumber(patch.musicVolume, 0, 1, project.musicVolume)
      if (isVideoMusicMood(patch.musicMood)) project.musicMood = patch.musicMood
      if (patch.voiceName === null || typeof patch.voiceName === 'string') {
        project.voiceName = typeof patch.voiceName === 'string' && patch.voiceName.trim() ? patch.voiceName.trim() : null
      }
      if (typeof patch.voiceRate === 'number') project.voiceRate = Math.round(clampNumber(patch.voiceRate, -10, 10, project.voiceRate))
      if (isVideoExportQuality(patch.exportQuality)) project.exportQuality = patch.exportQuality
      if (typeof patch.exportCover === 'boolean') project.exportCover = patch.exportCover
      if (typeof patch.exportDir === 'string') {
        const nextDir = patch.exportDir.trim()
        if (nextDir && !isAbsolute(nextDir)) throw new Error('导出目录必须是绝对路径，例如 D:\\video-exports')
        project.exportDir = nextDir.slice(0, MAX_EXPORT_DIR)
      }
      if (patch.assignments) {
        const next = { ...project.assignments }
        if (isVideoProviderId(patch.assignments.script) && PROVIDER_META[patch.assignments.script].capability === 'text') next.script = patch.assignments.script
        if (isVideoProviderId(patch.assignments.image) && PROVIDER_META[patch.assignments.image].capability === 'video') next.image = patch.assignments.image
        if (typeof patch.assignments.voice === 'string') next.voice = patch.assignments.voice.slice(0, 30)
        if (typeof patch.assignments.music === 'string') next.music = patch.assignments.music.slice(0, 30)
        project.assignments = next
      }
      // 白名单式赋值很容易漏字段（voiceName/voiceRate 就漏过一次，改了设置却
      // 静默不生效）。这里把「传了但没人处理」的键显式报出来，而不是丢掉。
      const handled = new Set(Object.keys(VIDEO_PROJECT_PATCH_KEYS))
      const unknown = Object.keys(patch).filter((key) => !handled.has(key))
      if (unknown.length) throw new Error(`不支持的项目字段：${unknown.join('、')}`)
      project.updatedAt = now()
      await this.saveProject(root, project)
      // 画面模型切换只改项目设置的话，已有分镜仍带着旧 Provider：点「生成」会继续走旧模型，
      // 甚至继续计费。这里把非锁定、非在跑的分镜一起改过来，让切换立刻对后续生成生效。
      if (project.assignments.image !== previousImage) {
        reassigned = await this.reassignShots(root, project.assignments.image)
        reassignedLabel = PROVIDER_META[project.assignments.image].label
      }
    })
    this.emit('state', root)
    const message = reassigned > 0 && reassignedLabel
      ? `项目设置已保存，${reassigned} 个分镜改用 ${reassignedLabel}`
      : '项目设置已保存'
    return { state: await this.stateOf(root), message }
  }

  /**
   * 把画面 Provider 的变更落到已有分镜上。
   * 锁定的分镜是用户明确要保留的，正在跑的分镜等这一轮结束再切换，都跳过。
   * @returns 实际改动的分镜数量。
   */
  private async reassignShots(root: string, providerId: VideoProviderId): Promise<number> {
    const shots = await this.loadShots(root)
    if (!shots.length) return 0
    const records = await this.providerRecords()
    const provider = this.videoProviderOrFallback(providerId)
    const model = provider === 'mock' ? 'mock' : this.providerConfig(provider, records).model
    const stamp = now()
    const targets = shotsToReassign(shots, provider, model)
    for (const shot of targets) {
      shot.provider = provider
      shot.model = model
      shot.costEstimate = estimateCost(provider, shot.durationSec)
      shot.updatedAt = stamp
    }
    if (targets.length) await this.saveShots(root, shots)
    return targets.length
  }

  async applyTemplate(input: { root: string; templateId: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const template = VIDEO_TEMPLATES.find((item) => item.id === input.templateId)
    if (!template) throw new Error('模板不存在')
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      project.workflowName = template.name
      project.topic = template.defaultTopic
      project.style = template.defaultStyle
      project.aspect = template.defaultAspect
      project.resolution = template.defaultAspect === '9:16' ? '720x1280' : template.defaultAspect === '1:1' ? '720x720' : '1280x720'
      project.targetDuration = template.defaultDuration
      project.updatedAt = now()
      await this.saveProject(root, project)
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: `已套用「${template.name}」模板；可继续修改主题后生成分镜` }
  }

  /**
   * 按给定顺序重排镜头。
   *
   * 只改 index（成片按这个顺序拼），不动素材和其它字段；数量对不上说明前端拿到的是
   * 旧状态（期间增删过镜头），直接拒绝比悄悄丢镜头安全。
   */
  /**
   * 把旁白超长的镜头时长延长到刚好容纳旁白。
   *
   * 导出时旁白会被按镜头时长截断——与其让用户自己算「这一镜要加几秒」，
   * 不如一键对齐；只延长不缩短，已经够长的镜头不动。
   */
  async fitShotsToVoice(input: { root: string; shotIds?: string[] }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const wanted = Array.isArray(input.shotIds) && input.shotIds.length ? new Set(input.shotIds) : null
    let changed = 0
    let fixedSeconds = 0
    await this.exclusive(async () => {
      const shots = await this.loadShots(root)
      const stamp = now()
      for (const shot of shots) {
        if (wanted && !wanted.has(shot.id)) continue
        if (!shotVoiceOverflow(shot)) continue
        // 留 0.1 秒余量，避免浮点误差又把「刚好相等」判成超长。
        const next = Math.min(60, Math.ceil((shot.voiceDurationSec + 0.1) * 10) / 10)
        if (next <= shot.durationSec) continue
        fixedSeconds += next - shot.durationSec
        shot.durationSec = next
        shot.updatedAt = stamp
        changed += 1
      }
      if (changed) await this.saveShots(root, shots)
    })
    this.emit('state', root)
    return {
      state: await this.stateOf(root),
      message: changed
        ? `已把 ${String(changed)} 镜延长到旁白长度（共 +${fixedSeconds.toFixed(1)}s）`
        : '没有需要延长的镜头',
    }
  }

  /**
   * 把一条成片打包成「发布包」：成片 + 字幕 + 封面 + 一份平台说明。
   *
   * 发布本身要人去平台点，工作台能做的是把该带的文件凑齐、把规格问题提前说清楚。
   */
  async packageExport(input: {
    root: string
    file: string
    platform: VideoPublishPlatformId
  }): Promise<VideoPublishResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const dir = this.exportDirOf(root, project)
    const file = basename(String(input.file ?? '').trim())
    if (!file.toLowerCase().endsWith('.mp4')) throw new Error('只有 .mp4 成片能打包')
    const video = join(dir, file)
    const info = statSync(video, { throwIfNoEntry: false })
    if (!info?.isFile()) throw new Error('这条成片已经不在导出目录里了')
    const platform = publishPlatformOf(input.platform)
    const stem = file.replace(/\.mp4$/i, '')
    const srtName = `${stem}.srt`
    const coverName = `${stem}_cover.jpg`
    const hasSrt = existsSync(join(dir, srtName))
    const hasCover = existsSync(join(dir, coverName))
    // 包目录：exports/发布包/<成片名>_<平台>；同名先删掉重建，避免残留上一次的文件。
    const packageDir = join(dir, '发布包', `${stem}_${platform.id}`)
    await rm(packageDir, { recursive: true, force: true }).catch(() => undefined)
    await mkdir(packageDir, { recursive: true })
    const files: string[] = [file]
    await copyFile(video, join(packageDir, file))
    if (hasSrt) {
      await copyFile(join(dir, srtName), join(packageDir, srtName))
      files.push(srtName)
    }
    if (hasCover) {
      await copyFile(join(dir, coverName), join(packageDir, coverName))
      files.push(coverName)
    }
    const durationSec = await this.probeDuration(file, join(packageDir, file)).catch(() => 0)
    const readmeName = '发布说明.md'
    // 打包不检查成片新旧的话，用户可能把「改过分镜但没重新导出」的旧片发出去。
    const shots = await this.loadShots(root)
    const staleReasons: string[] = []
    if (project.exportFile && project.exportFile !== file) {
      staleReasons.push('这条不是当前成片（项目里已经换成更新的版本）')
    }
    if (exportIsStale(project.exportedAt, shots)) {
      staleReasons.push('导出之后分镜有改动，成片可能已经过期')
    }
    // 只有「当前成片」才拿导出记录比修改时间：别的历史版本本来就不是那条记录，
    // 再报一次「时间对不上」只是噪音。
    if (project.exportFile === file && project.exportedAt && info.mtimeMs > project.exportedAt + 60_000) {
      staleReasons.push('文件修改时间晚于导出记录，可能被外部替换过')
    }
    const manifest = buildPublishManifest({
      platform,
      title: project.name || stem,
      file,
      durationSec,
      resolution: project.resolution,
      aspect: project.aspect,
      files: [...files, readmeName],
      subtitles: hasSrt ? srtName : null,
      cover: hasCover ? coverName : null,
      extraWarnings: staleReasons,
    })
    await writeFile(join(packageDir, readmeName), manifest, 'utf8')
    files.push(readmeName)
    const warnings = manifest
      .split(/\r?\n/)
      .filter((line) => line.startsWith('- ⚠️ '))
      .map((line) => line.replace('- ⚠️ ', '').trim())
    return {
      dir: packageDir,
      readme: join(packageDir, readmeName),
      platform: platform.id,
      files,
      warnings,
    }
  }

  /** 读一个素材文件的时长；没有 FFmpeg 时返回 null。 */
  private async probeAssetSeconds(path: string): Promise<number | null> {
    const ffmpeg = this.ffmpegResolved()
    if (!ffmpeg) return null
    try {
      const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', path, '-f', 'null', '-'], 30_000)
      return parseMediaReport(stderr).durationSec ?? null
    } catch (error) {
      // ffmpeg 读文件信息时也可能非零退出（例如只有单帧图片），此时 stderr 里仍有 Duration。
      const message = errorMessage(error)
      const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(message)
      if (!match) return null
      const [, hh, mm, ss] = match
      return Number(hh) * 3600 + Number(mm) * 60 + Number(ss)
    }
  }

  /** 用 FFmpeg 读成片时长；读不到时返回 0（说明里就不写时长判断）。 */
  private async probeDuration(label: string, path: string): Promise<number> {
    const ffmpeg = this.ffmpegResolved()
    if (!ffmpeg) return 0
    try {
      const { stderr } = await runFfmpeg(ffmpeg, ['-hide_banner', '-i', path, '-f', 'null', '-'], 30_000)
      const report = parseMediaReport(stderr)
      return report.durationSec ?? 0
    } catch (error) {
      // 只有 stderr 里带 Duration 时才走正常分支；这里吞掉错误，说明里少一行而已。
      void label
      void error
      return 0
    }
  }

  async reorderShots(input: { root: string; shotIds: string[] }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const ordered = Array.isArray(input.shotIds)
      ? input.shotIds.filter((id): id is string => typeof id === 'string' && id !== '')
      : []
    await this.exclusive(async () => {
      const shots = await this.loadShots(root)
      if (!ordered.length || ordered.length !== shots.length) {
        throw new Error('镜头数量对不上，请刷新后重试')
      }
      const byId = new Map(shots.map((shot) => [shot.id, shot]))
      const next: VideoShot[] = []
      for (const id of ordered) {
        const shot = byId.get(id)
        if (!shot) throw new Error('有镜头已不存在，请刷新后重试')
        next.push(shot)
      }
      const stamp = now()
      next.forEach((shot, index) => {
        shot.index = index + 1
        shot.updatedAt = stamp
      })
      await this.saveShots(root, next)
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: '镜头顺序已更新' }
  }

  async updateShots(input: {
    root: string
    patches: Array<{ id: string; patch: VideoShotPatch }>
  }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    let changed = 0
    await this.exclusive(async () => {
      const shots = await this.loadShots(root)
      const byId = new Map(shots.map((shot) => [shot.id, shot]))
      for (const item of input.patches ?? []) {
        const shot = byId.get(item.id)
        if (!shot) continue
        changed += 1
        const patch = item.patch ?? {}
        if (typeof patch.title === 'string') shot.title = clampString(patch.title, 60, shot.title)
        if (typeof patch.prompt === 'string') shot.prompt = clampString(patch.prompt, 4000, shot.prompt)
        if (typeof patch.negativePrompt === 'string') shot.negativePrompt = clampString(patch.negativePrompt, 1000, shot.negativePrompt)
        if (typeof patch.durationSec === 'number') shot.durationSec = clampNumber(patch.durationSec, 0.5, 60, shot.durationSec)
        if (typeof patch.shotSize === 'string') shot.shotSize = clampString(patch.shotSize, 30, shot.shotSize)
        if (typeof patch.cameraMove === 'string') shot.cameraMove = clampString(patch.cameraMove, 40, shot.cameraMove)
        if (typeof patch.narration === 'string') shot.narration = clampString(patch.narration, 600, shot.narration)
        if (typeof patch.subtitle === 'string') shot.subtitle = clampString(patch.subtitle, 300, shot.subtitle)
        if (isVideoProviderId(patch.provider) && PROVIDER_META[patch.provider].capability === 'video') {
          shot.provider = patch.provider
          const meta = PROVIDER_META[patch.provider]
          if (patch.model === undefined) shot.model = patch.provider === 'mock' ? 'mock' : meta.model
        }
        if (typeof patch.model === 'string') shot.model = clampString(patch.model, 80, shot.model)
        if (patch.seed === null || typeof patch.seed === 'number') {
          shot.seed = patch.seed === null ? null : clampNumber(patch.seed, 0, 2_147_483_647, shot.seed ?? randomInt(10000, 99999))
        }
        if (typeof patch.locked === 'boolean') shot.locked = patch.locked
        shot.costEstimate = estimateCost(shot.provider, shot.durationSec)
        shot.updatedAt = now()
      }
      await this.saveShots(root, shots)
    })
    this.emit('state', root)
    return {
      state: await this.stateOf(root),
      message: changed ? `已保存 ${changed} 个镜头的修改` : '没有可修改的镜头',
    }
  }

  async generateShots(input: { root: string; shotIds?: string[] }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    let submitted = 0
    let skippedLocked = 0
    await this.exclusive(async () => {
      const project = await this.ensureProject(root)
      const shots = await this.loadShots(root)
      const records = await this.providerRecords()
      const wanted = Array.isArray(input.shotIds) && input.shotIds.length
        ? new Set(input.shotIds)
        : null
      const stamp = now()
      for (const shot of shots) {
        if (wanted && !wanted.has(shot.id)) continue
        // 锁定镜头对批量、所选和单镜重新生成都一视同仁，避免误覆盖用户满意的镜头。
        if (shot.locked) {
          if (wanted || shot.status === 'idle' || shot.status === 'error') skippedLocked += 1
          continue
        }
        if (!wanted && shot.status !== 'idle' && shot.status !== 'error') continue
        if (shot.status === 'queued' || shot.status === 'running') continue
        if (this.tasks.some((task) => task.projectRoot === root && task.shotId === shot.id && (task.status === 'queued' || task.status === 'running'))) continue
        shot.provider = this.videoProviderOrFallback(shot.provider)
        const providerModel = shot.provider === 'mock' ? 'mock' : this.providerConfig(shot.provider, records).model
        const currentModel = shot.model && shot.model !== 'local' ? shot.model : providerModel
        shot.model = shot.provider === 'mock' ? 'mock' : clampString(currentModel, 80, providerModel)
        shot.status = 'queued'
        shot.progress = 0
        shot.error = null
        shot.updatedAt = stamp
        shot.costEstimate = estimateCost(shot.provider, shot.durationSec)
        const task: VideoTaskView = {
          id: randomUUID(),
          projectRoot: root,
          shotId: shot.id,
          shotIndex: shot.index,
          shotTitle: shot.title,
          provider: shot.provider,
          model: shot.model,
          status: 'queued',
          progress: 0,
          attempts: 0,
          cost: 0,
          error: null,
          createdAt: stamp,
          updatedAt: stamp,
          finishedAt: null,
        }
        this.tasks.push(task)
        shot.taskId = task.id
        submitted += 1
        // 提前检查配置，避免生成任务在队列里等到执行才报“未启用”；这里只记录提示不阻止提交，
        // 真正失败会标红并让用户到模型页补配置。
        const ready = this.isProviderReady(shot.provider, records)
        if (!ready.ok) shot.error = ready.reason ?? null
      }
      this.tasks = this.tasks.slice(-MAX_TASKS)
      await this.saveShots(root, shots)
      await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
      project.updatedAt = stamp
      await this.saveProject(root, project)
    })
    if (submitted) this.emit('state', root)
    this.pump()
    const message = submitted
      ? `已提交 ${submitted} 个生成任务${skippedLocked ? `，${skippedLocked} 个锁定镜头已跳过` : ''}`
      : skippedLocked
        ? `选中的镜头已锁定，取消锁定后再生成（跳过 ${skippedLocked} 个）`
        : '没有待生成的镜头'
    return { state: await this.stateOf(root), message }
  }

  async retryTask(input: { root: string; taskId: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const task = this.tasks.find((item) => item.id === input.taskId && item.projectRoot === root)
    if (!task) throw new Error('任务不存在')
    if (task.status === 'running' || task.status === 'queued') throw new Error('任务仍在进行中')
    return this.generateShots({ root, shotIds: [task.shotId] })
  }

  async cancelTask(input: { root: string; taskId: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    await this.exclusive(async () => {
      const task = this.tasks.find((item) => item.id === input.taskId && item.projectRoot === root)
      if (!task) throw new Error('任务不存在')
      if (task.status === 'done' || task.status === 'error' || task.status === 'cancelled') return
      task.status = 'cancelled'
      task.error = null
      task.progress = 0
      task.updatedAt = now()
      task.finishedAt = now()
      const runtime = this.active.get(task.id)
      try { runtime?.controller.abort(new Error('用户取消')) } catch { /* ignore */ }
      const shots = await this.loadShots(root)
      const shot = shots.find((item) => item.id === task.shotId)
      if (shot) {
        shot.status = 'idle'
        shot.progress = 0
        shot.taskId = null
        shot.error = null
        shot.updatedAt = now()
        await this.saveShots(root, shots)
      }
      await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: '已取消任务' }
  }

  /**
   * 删除一条导出记录：成片连同同名字幕/封面一起进回收站，不做永久删除。
   * 删的如果是项目当前记录的成片，把记录挪到剩下最新的一条，避免界面上留个死引用。
   */
  async deleteExport(input: { root: string; file: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const dir = this.exportDirOf(root, project)
    const file = basename(String(input.file ?? '').trim())
    if (!file.toLowerCase().endsWith('.mp4')) throw new Error('只能删除导出目录里的 .mp4 成片')
    const target = join(dir, file)
    if (!existsSync(target)) throw new Error('这条成片已经不在导出目录里了')
    await this.trashPath(target)
    const stem = file.slice(0, -4)
    for (const extra of [`${stem}.srt`, `${stem}_cover.jpg`]) {
      const sidecar = join(dir, extra)
      if (existsSync(sidecar)) await this.trashPath(sidecar).catch(() => undefined)
    }
    await this.exclusive(async () => {
      const latest = await this.loadProject(root)
      if (latest.exportFile !== file) return
      // 已经删掉了，重新扫一遍剩下的；一条都没有就清空记录。
      const remaining = this.listExports(root, { ...latest, exportFile: null })
      latest.exportFile = remaining[0]?.file ?? null
      latest.exportedAt = remaining[0] ? remaining[0].modifiedAt : null
      latest.updatedAt = now()
      await this.saveProject(root, latest)
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: `已删除 ${file}` }
  }

  /**
   * 把导出目录分享给手机：列表页 + 每条的播放页。
   *
   * 点某一条分享时高亮那一条，但整个导出目录都会暴露（含字幕/封面），
   * 这样换一版片子不用重新扫码。链接带随机 token，停止即失效。
   */
  async startShare(input: { root: string; file: string }): Promise<VideoShareState> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const dir = this.exportDirOf(root, project)
    const current = basename(String(input.file ?? '').trim())
    const exports = this.listExports(root, project)
    const items = exports
      .map((entry) => {
        const video = join(dir, entry.file)
        const info = statSync(video, { throwIfNoEntry: false })
        if (!info?.isFile()) return null
        const stem = entry.file.replace(/\.mp4$/i, '')
        return {
          file: entry.file,
          subtitles: existsSync(join(dir, `${stem}.srt`)) ? `${stem}.srt` : null,
          cover: existsSync(join(dir, `${stem}_cover.jpg`)) ? `${stem}_cover.jpg` : null,
          size: info.size,
          modifiedAt: info.mtimeMs,
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
    if (!items.length) throw new Error('导出目录里还没有可以分享的成片')
    const entries: Array<{ name: string; path: string }> = []
    for (const item of items) {
      entries.push({ name: item.file, path: join(dir, item.file) })
      if (item.subtitles) entries.push({ name: item.subtitles, path: join(dir, item.subtitles) })
      if (item.cover) entries.push({ name: item.cover, path: join(dir, item.cover) })
    }
    const highlight = items.some((item) => item.file === current) ? current : items[0].file
    const { ip, port, token } = await this.share.start(entries, {
      title: project.name || '视频成片',
      highlight,
      items: items.map((item) => ({ ...item, title: project.name || item.file })),
    })
    return {
      on: true,
      ip,
      port,
      url: this.share.pageUrl,
      file: highlight,
      files: this.share.names,
      token,
    }
  }

  /** 停止分享，链接立即失效。 */
  async stopShare(): Promise<VideoShareState> {
    await this.share.stop()
    return { on: false, ip: '', port: 0, url: '', file: null, files: [], token: '' }
  }

  async revealExport(input: { root: string; file: string }): Promise<void> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const file = basename(String(input.file ?? '').trim())
    if (!file) throw new Error('缺少文件名')
    const target = join(this.exportDirOf(root, project), file)
    if (!existsSync(target)) throw new Error('这条成片已经不在导出目录里了')
    shell.showItemInFolder(target)
  }

  /**
   * 定位导出目录里的任意文件（发布包的说明文件在子目录里，revealExport 只认顶层文件名）。
   * 只允许导出目录内部：外部路径一律拒绝，避免被当成「打开任意文件」的入口。
   */
  async revealExportPath(input: { root: string; path: string }): Promise<void> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const exportDir = this.exportDirOf(root, project)
    const target = resolve(String(input.path ?? '').trim())
    if (!target) throw new Error('缺少文件路径')
    const normalizedDir = resolve(exportDir).toLowerCase()
    if (!target.toLowerCase().startsWith(`${normalizedDir}${sep}`) && target.toLowerCase() !== normalizedDir) {
      throw new Error('只能定位导出目录里的文件')
    }
    if (!existsSync(target)) throw new Error('文件已经不在导出目录里了')
    shell.showItemInFolder(target)
  }

  /** 把历史里的某条成片设为「当前成片」，供状态与 Agent 读取。 */
  async setCurrentExport(input: { root: string; file: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const file = basename(String(input.file ?? '').trim())
    if (!file.toLowerCase().endsWith('.mp4')) throw new Error('只能选择 .mp4 成片')
    const target = join(this.exportDirOf(root, project), file)
    const info = statSync(target, { throwIfNoEntry: false })
    if (!info?.isFile()) throw new Error('这条成片已经不在导出目录里了')
    await this.exclusive(async () => {
      const latest = await this.loadProject(root)
      latest.exportFile = file
      latest.exportedAt = info.mtimeMs
      latest.updatedAt = now()
      await this.saveProject(root, latest)
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: `已把 ${file} 设为当前成片` }
  }

  /** 进回收站；回收站不可用（网络盘等）时退回直接删除。 */
  private async trashPath(path: string): Promise<void> {
    try {
      await shell.trashItem(path)
    } catch {
      await rm(path, { force: true })
    }
  }

  /**
   * 背景音乐：本地合成一条与成片等长的底噪音乐。
   *
   * 不接云 Provider——没有账号的机器也要能把整条链路跑完。旧配乐在成功后删除，
   * 失败则保留原文件，避免点一次「重新生成」把可用的音乐弄丢。
   */
  async generateMusic(input: { root: string; mood?: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const ffmpeg = this.ffmpegResolved()
    if (!ffmpeg) {
      throw new Error('未找到 FFmpeg。请安装 FFmpeg 并在「模型」页填写 ffmpeg.exe 路径，或设置 PERSON_WORKBENCH_FFMPEG')
    }
    const shots = await this.loadShots(root)
    const project = await this.ensureProject(root)
    // 显式传了情绪就用传的；否则沿用项目里选的那档，重新生成不用每次重选。
    const mood: MusicMood = isMusicMood(input.mood) ? input.mood : project.musicMood
    const duration = musicTrackSeconds(shots, project.targetDuration)
    const paths = this.projectPaths(root)
    const fileName = `music-${Date.now()}.wav`
    await synthesizeMusic(ffmpeg, join(paths.assetsDir, fileName), duration, mood)
    const previous = project.musicFile
    await this.exclusive(async () => {
      const latest = await this.ensureProject(root)
      latest.musicFile = fileName
      latest.musicMood = mood
      latest.updatedAt = now()
      await this.saveProject(root, latest)
    })
    if (previous && previous !== fileName) {
      await rm(join(paths.assetsDir, previous), { force: true }).catch(() => undefined)
    }
    this.emit('state', root)
    return {
      state: await this.stateOf(root),
      message: `已生成${musicMoodLabel(mood)}配乐：${duration.toFixed(1)} 秒（本地合成）`,
    }
  }

  /**
   * 配音生成：用本地 TTS（Windows System.Speech）把每镜旁白念出来存成 WAV。
   *
   * 逐条串行合成：起一堆 PowerShell 进程既慢又容易打爆内存，而单条旁白通常
   * 百来毫秒就够。合成失败的镜头保留原有配音，不会因为一条失败把整批丢掉。
   */
  /** 系统里可用的本地音色；列一次缓存 5 分钟，避免每次进配音节点都起 PowerShell。 */
  async listVoices(): Promise<VideoVoiceOption[]> {
    if (this.voicesCache && now() - this.voicesCache.at < 5 * 60_000) return this.voicesCache.value
    const value = await listWindowsVoices()
    this.voicesCache = { at: now(), value }
    return value
  }

  async generateVoice(input: { root: string; shotIds?: string[] }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const paths = this.projectPaths(root)
    const wanted = Array.isArray(input.shotIds) && input.shotIds.length ? new Set(input.shotIds) : null
    const project = await this.loadProject(root)
    const shots = await this.loadShots(root)
    const targets = shots.filter((shot) => {
      if (wanted && !wanted.has(shot.id)) return false
      return (shot.narration || shot.subtitle || '').trim() !== ''
    })
    if (!targets.length) {
      return { state: await this.stateOf(root), message: '没有可配音的镜头：先在分镜里填旁白' }
    }
    let doneCount = 0
    let failedCount = 0
    let totalSeconds = 0
    let lastError = ''
    const stamp = now()
    const voiceResults = new Map<string, { file: string; durationSec: number }>()
    for (const shot of targets) {
      const text = (shot.narration || shot.subtitle || '').trim()
      const fileName = `${String(shot.index).padStart(2, '0')}-${shot.id.slice(0, 8)}-voice.wav`
      try {
        const result = await synthesizeToWav(text, join(paths.assetsDir, fileName), {
          voiceName: project.voiceName ?? undefined,
          rate: project.voiceRate,
        })
        shot.voiceFile = fileName
        shot.voiceDurationSec = result.durationSec
        shot.voiceSpec = voiceSpecOf(project)
        shot.updatedAt = stamp
        // 记下这一镜的结果：落盘时只按 id 回填，不把整个内存对象（可能已经过时）
        // 合并到磁盘状态上——上一次就是这么漏抄字段的。
        voiceResults.set(shot.id, { file: fileName, durationSec: result.durationSec })
        doneCount += 1
        totalSeconds += result.durationSec
      } catch (error) {
        failedCount += 1
        lastError = errorMessage(error)
      }
    }
    if (doneCount) {
      const spec = voiceSpecOf(project)
      await this.exclusive(async () => {
        const latest = await this.loadShots(root)
        for (const target of latest) {
          const result = voiceResults.get(target.id)
          if (!result) continue
          target.voiceFile = result.file
          target.voiceDurationSec = result.durationSec
          target.voiceSpec = spec
          target.updatedAt = stamp
        }
        await this.saveShots(root, latest)
      })
      this.emit('state', root)
    }
    const parts = [`已配音 ${doneCount} 镜`]
    if (doneCount) parts.push(`共 ${totalSeconds.toFixed(1)} 秒`)
    if (failedCount) parts.push(`${failedCount} 镜失败${lastError ? `（${lastError.slice(0, 80)}）` : ''}`)
    return { state: await this.stateOf(root), message: parts.join('，') }
  }

  /**
   * 清空全部配音（只要配乐、不要人声时用）。
   *
   * 只清 shot 上的引用和 assets 里的 wav；字幕文本保留——字幕是画面的一部分，
   * 和「要不要有旁白声」是两件事。
   */
  async clearVoice(input: { root: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const paths = this.projectPaths(root)
    let cleared = 0
    const files: string[] = []
    await this.exclusive(async () => {
      const shots = await this.loadShots(root)
      const stamp = now()
      for (const shot of shots) {
        if (shot.voiceFile) files.push(shot.voiceFile)
        if (!shot.voiceFile && !shot.voiceDurationSec && !shot.voiceSpec) continue
        shot.voiceFile = null
        shot.voiceDurationSec = 0
        shot.voiceSpec = null
        shot.updatedAt = stamp
        cleared += 1
      }
      if (cleared) await this.saveShots(root, shots)
    })
    for (const file of files) {
      await rm(join(paths.assetsDir, file), { force: true }).catch(() => undefined)
    }
    this.emit('state', root)
    return {
      state: await this.stateOf(root),
      message: cleared ? `已清空 ${String(cleared)} 镜配音，成片只保留配乐` : '本来就没有配音',
    }
  }

  /**
   * 字幕生成：把每一镜的字幕文案整理成字幕轨（字幕 → 旁白，没有就留空）。
   *
   * 目前不接语音识别：分镜生成时已经把旁白写进了 `subtitle`，这一步负责补齐缺失的、
   * 顺手压成单行并截断超长行。后续接 ASR 时替换这里的实现即可，导出侧不用动。
   */
  async generateSubtitles(input: { root: string }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    let total = 0
    let updated = 0
    await this.exclusive(async () => {
      const shots = await this.loadShots(root)
      const stamp = now()
      for (const shot of shots) {
        const text = subtitleTextOf(shot)
        if (!text) continue
        total += 1
        if (shot.subtitle !== text) {
          shot.subtitle = text
          shot.updatedAt = stamp
          updated += 1
        }
      }
      if (updated) await this.saveShots(root, shots)
    })
    this.emit('state', root)
    const message = total
      ? `字幕已整理：${total} 条${updated ? `，更新 ${updated} 条` : ''}`
      : '还没有可用的字幕文案：先在分镜里填旁白或字幕'
    return { state: await this.stateOf(root), message }
  }

  async exportVideo(input: { root: string; fileName?: string }): Promise<VideoMutationResult & { path: string }> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const project = await this.loadProject(root)
    const shots = await this.loadShots(root)
    const ffmpeg = this.ffmpegResolved()
    if (!ffmpeg) {
      throw new Error('未找到 FFmpeg。请安装 FFmpeg 并在「模型」页填写 ffmpeg.exe 路径，或设置 PERSON_WORKBENCH_FFMPEG')
    }
    const paths = this.projectPaths(root)
    const exportDir = project.exportDir ? resolve(project.exportDir) : paths.exportsDir
    try {
      await mkdir(exportDir, { recursive: true })
    } catch (error) {
      throw new Error(`无法创建导出目录：${exportDir}（${errorMessage(error)}）`)
    }
    const done = shots.filter((shot) => shot.status === 'done')
    if (!done.length) throw new Error('还没有生成完成的镜头，不能导出')
    const missing = done.filter((shot) => !shot.assetFile && !shot.previewFile)
    if (missing.length) throw new Error(`分镜 ${missing.map((shot) => `#${String(shot.index).padStart(2, '0')}`).join('、')} 没有可用素材`)
    // 文件字段还在但文件被删了：以前会一路走到 ffmpeg，报一句「No such file or directory」，
    // 用户既不知道是哪一镜也不知道该干什么。这里先拦下来，说清楚。
    const goneShots = done.filter((shot) => {
      const file = shot.assetFile ?? shot.previewFile
      return Boolean(file) && !existsSync(join(paths.assetsDir, file as string))
    })
    if (goneShots.length) {
      const files = goneShots.map((shot) => shot.assetFile ?? shot.previewFile).filter(Boolean)
      throw new Error(
        `分镜 ${goneShots.map((shot) => `#${String(shot.index).padStart(2, '0')}`).join('、')} 的素材文件不见了`
        + `（${files.slice(0, 3).join('、')}${files.length > 3 ? ' 等' : ''}），请在分镜页重新生成这几镜`,
      )
    }
    // 项目里设的 1080p 之前只是显示用，导出一直写死 720p；这里让它真正生效。
    const dimensions = parseResolution(project.resolution, project.aspect)
    const quality = exportQualityProfile(project.exportQuality)
    const inputs: string[] = []
    const temporary: string[] = []
    const tempDir = await mkdtemp(join(tmpdir(), 'person-workbench-export-'))
    // 取消导出：中断信号传给每个 ffmpeg 子进程；输出文件记下来，取消后清理。
    if (this.exportRun) throw new Error('已经有一个导出在进行，等它结束或先取消')
    const controller = new AbortController()
    const run: { root: string; controller: AbortController; outputs: string[] } = { root, controller, outputs: [] }
    this.exportRun = run
    const signal = controller.signal
    const throwIfAborted = (): void => {
      if (signal.aborted) throw new Error('导出已取消')
    }
    // 导出进度按阶段权重折算：拼接占大头，烧字幕次之，其余很快。
    const totalExportSeconds = done.reduce((sum, shot) => sum + (Number.isFinite(shot.durationSec) ? shot.durationSec : 0), 0)
    const report = (progress: number, phase: string): void => this.emitExport(root, progress, phase)
    report(0.02, '准备导出')
    try {
      let index = 0
      for (const shot of done) {
        index += 1
        const assetPath = shot.assetFile ? join(paths.assetsDir, shot.assetFile) : null
        const previewPath = shot.previewFile ? join(paths.assetsDir, shot.previewFile) : null
        if (assetPath && shot.assetKind === 'video') {
          inputs.push(assetPath)
          continue
        }
        if (!previewPath) throw new Error(`分镜 #${String(shot.index).padStart(2, '0')} 缺少预览帧，无法编码`)
        const clip = join(tempDir, `shot-${index}.mp4`)
        await encodeImageClip(ffmpeg, previewPath, clip, shot.durationSec, {
          width: dimensions.width,
          height: dimensions.height,
          fps: project.fps,
        }, signal)
        temporary.push(clip)
        inputs.push(clip)
      }
      const stem = videoFileStem(input.fileName?.trim() || `${project.name}_${String(project.targetDuration)}s`)
      throwIfAborted()
      const names = exportArtifactNames(stem, new Date())
      const outputName = names.video
      const outputPath = join(exportDir, outputName)
      // 先拼到临时目录：要么烧完字幕再落到导出目录，要么直接拷过去；
      // 任何一步失败都不会在导出目录留下半截成片。
      const concatPath = join(tempDir, 'concat.mp4')
      await exportConcat(ffmpeg, inputs, concatPath, {
        width: dimensions.width,
        height: dimensions.height,
        fps: project.fps,
        crf: quality.crf,
        preset: quality.preset,
        durationsSec: done.map((shot) => shot.durationSec),
      }, {
        durationSec: totalExportSeconds,
        onProgress: (ratio) => report(0.05 + ratio * 0.5, `正在拼接画面 ${Math.round(ratio * 100)}%`),
      }, signal)
      throwIfAborted()
      report(0.56, '画面拼接完成')
      // 配音：有配音的镜头才合成音轨，没有配音的镜头补等长静音保持音画对位。
      const voicePlan = planVoiceSegments(done)
      const voiced = voicePlan.filter((segment) => segment.voiceFile !== null)
      const musicFile = project.musicFile && existsSync(join(paths.assetsDir, project.musicFile))
        ? join(paths.assetsDir, project.musicFile)
        : null
      const totalSeconds = voicePlan.reduce((sum, segment) => sum + segment.durationSec, 0)
      let sourcePath = concatPath
      let voiceNote = ''
      // 配音和配乐统一混成一条音轨再合进画面：两条轨各自 mux 会互相覆盖。
      if (voiced.length || musicFile) {
        report(0.6, '正在合成音轨')
        try {
          let voiceTrack: string | null = null
          if (voiced.length) {
            voiceTrack = join(tempDir, 'voice-track.wav')
            await buildVoiceTrack(ffmpeg, voicePlan.map((segment) => ({
              voicePath: segment.voiceFile ? join(paths.assetsDir, segment.voiceFile) : null,
              durationSec: segment.durationSec,
            })), voiceTrack, tempDir, signal)
          }
          const trackPath = join(tempDir, 'audio-track.wav')
          await buildAudioMix(ffmpeg, {
            voicePath: voiceTrack,
            musicPath: musicFile,
            musicVolume: project.musicVolume,
            durationSec: totalSeconds || project.targetDuration,
          }, trackPath)
          const mixedPath = join(tempDir, 'mixed.mp4')
          await muxAudio(ffmpeg, concatPath, trackPath, mixedPath, quality.audioKbps, signal)
          sourcePath = mixedPath
          report(0.7, '音轨已合入成片')
          const overflow = overflowShots(voicePlan).length
          const parts: string[] = []
          if (voiced.length) parts.push(`配音 ${voiced.length} 镜${overflow ? `（${overflow} 镜旁白超出镜头时长已截断）` : ''}`)
          if (musicFile) parts.push(`配乐音量 ${Math.round(project.musicVolume * 100)}%`)
          voiceNote = parts.length ? `（含${parts.join('，')}）` : ''
        } catch (error) {
          // 音轨合不进去时退回无声成片，别让整次导出报废。
          voiceNote = `（⚠️ 音轨合成失败，这条是无声成片：${errorMessage(error).slice(0, 80)}）`
        }
      }
      throwIfAborted()
      const srtText = project.subtitles ? buildSrt(done) : ''
      let subtitleNote = ''
      if (srtText) {
        const srtName = names.subtitles
        const srtPath = join(exportDir, srtName)
        run.outputs.push(srtPath)
        await writeFile(srtPath, srtText, 'utf8')
        report(0.72, '正在烧录字幕')
        run.outputs.push(outputPath)
        try {
          await burnSubtitles(ffmpeg, sourcePath, srtName, outputPath, {
            width: dimensions.width,
            height: dimensions.height,
            fps: project.fps,
            crf: quality.crf,
            preset: quality.preset,
            cwd: exportDir,
            signal,
            subtitleStyle: subtitleStyleOf(project),
            progress: {
              durationSec: totalSeconds || project.targetDuration,
              onProgress: (ratio) => report(0.72 + ratio * 0.24, `正在烧录字幕 ${Math.round(ratio * 100)}%`),
            },
          })
          subtitleNote = `（含字幕 ${srtName}）`
        } catch (error) {
          // 烧字幕失败不能让整次导出报废：保留无字幕成片 + sidecar 字幕，并说明原因。
          run.outputs.push(outputPath)
          await copyFile(sourcePath, outputPath)
          subtitleNote = `（字幕烧录失败，已保留 ${srtName}：${errorMessage(error).slice(0, 80)}）`
        }
      } else {
        report(0.9, '正在写入成片')
        run.outputs.push(outputPath)
        await copyFile(sourcePath, outputPath)
      }
      throwIfAborted()
      // 封面：从成片里抽一帧存成同名 jpg，平台发布时直接拿去当封面。
      let coverNote = ''
      if (project.exportCover) {
        const coverName = names.cover
        report(0.97, '正在生成封面')
        try {
          run.outputs.push(join(exportDir, coverName))
          await extractCover(ffmpeg, outputPath, join(exportDir, coverName), Math.min(1, totalSeconds / 2), signal)
        } catch (error) {
          coverNote = `（封面抽取失败：${errorMessage(error).slice(0, 80)}）`
        }
      }
      // 最后一道闸：已经取消时不能把项目标成「刚导出」，否则界面上会同时出现
      // 「导出已取消」和一条新成片。
      throwIfAborted()
      await this.exclusive(async () => {
        const latest = await this.loadProject(root)
        latest.exportedAt = now()
        latest.exportFile = outputName
        latest.updatedAt = now()
        await this.saveProject(root, latest)
      })
      report(1, '导出完成')
      this.emit('state', root)
      return {
        state: await this.stateOf(root),
        path: outputPath,
        message: `已导出成片：${outputPath}${voiceNote}${subtitleNote}${coverNote}（${dimensions.width}×${dimensions.height} · ${quality.crf === 18 ? '高' : quality.crf === 26 ? '省体积' : '标准'}画质）`,
      }
    } catch (error) {
      // 取消导出：把已经落到导出目录的文件（字幕、半截成片、封面）清掉，
      // 临时目录由 finally 统一删。不清的话历史列表里会出现打不开的成片。
      if (signal.aborted) {
        for (const path of run.outputs) {
          await rm(path, { force: true }).catch(() => undefined)
        }
        report(0, '导出已取消')
        this.emit('state', root)
        throw new Error('导出已取消')
      }
      throw error
    } finally {
      if (this.exportRun === run) this.exportRun = null
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** 取消正在进行的导出；没有导出在跑时什么也不做。 */
  async cancelExport(): Promise<{ cancelled: boolean }> {
    const run = this.exportRun
    if (!run) return { cancelled: false }
    run.controller.abort(new Error('导出已取消'))
    return { cancelled: true }
  }

  /**
   * 一键成片：生成画面 → 配音 → 配乐 → 字幕 → 体检 → 导出。
   *
   * 只处理「还缺什么」：已经完成的分镜不再重生成、已经配过音的镜头不重复调 TTS，
   * 所以第二次点它通常就是「重新导出」。
   */
  async runPipeline(input: {
    root: string
    fileName?: string
    includeStoryboard?: boolean
  }): Promise<VideoPipelineResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    if (this.pipelineRun) throw new Error('已经有一条一键成片在跑了')
    const controller = new AbortController()
    this.pipelineRun = { root, controller }
    const steps: Array<{ step: string; note: string }> = []
    const total = 6
    let done = 0
    const tick = (step: string): void => {
      done += 1
      this.emitPipeline(root, step, Math.min(0.99, done / total))
    }
    const ensureNotCancelled = (): void => {
      if (controller.signal.aborted) throw new Error('已取消一键成片')
    }
    const summary = async (): Promise<VideoPipelineResult> => {
      const state = await this.stateOf(root)
      return {
        state,
        steps,
        file: state.project.exportFile,
        cancelled: controller.signal.aborted,
        message: controller.signal.aborted ? '已取消一键成片' : steps.map((item) => `${item.step}：${item.note}`).join('；'),
      }
    }
    try {
      let shots = await this.loadShots(root)
      if (!shots.length) {
        if (input.includeStoryboard === false) throw new Error('还没有分镜，先生成脚本和分镜')
        const storyboard = await this.generateStoryboard({ root })
        steps.push({ step: '生成分镜', note: storyboard.message ?? '' })
        shots = await this.loadShots(root)
        if (!shots.length) throw new Error('分镜还是空的，检查一下脚本内容')
      }
      tick('分镜就绪')
      ensureNotCancelled()

      const project = await this.loadProject(root)
      const plan = planPipeline({
        shots,
        hasMusic: Boolean(project.musicFile),
        hasSubtitleText: shots.some((shot) => shot.subtitle.trim().length > 0),
      })
      steps.push({ step: '排期', note: plan.notes.join('；') })

      if (plan.images.length) {
        const queued = await this.generateShots({ root })
        steps.push({ step: '生成画面', note: queued.message ?? '' })
        await this.waitForShotTasks(root, controller.signal)
      } else {
        steps.push({ step: '生成画面', note: '已有画面，跳过' })
      }
      tick('画面就绪')
      ensureNotCancelled()

      const voiced = await this.generateVoice({ root })
      steps.push({ step: '配音', note: voiced.message ?? '' })

      // 旁白超出镜头时长时，把镜头延长到够放——否则导出时会被截断。
      // 必须放在配音之后：配音前还没有旁白时长，这时候判断等于没判断。
      const voicedShots = await this.loadShots(root)
      if (voicedShots.some((shot) => shotVoiceOverflow(shot))) {
        const fitted = await this.fitShotsToVoice({ root })
        steps.push({ step: '按旁白对齐', note: fitted.message ?? '' })
      }

      // 镜头时长变了以后，画面还是旧长度（导出只能冻住最后一帧）——这里把对不上的
      // 镜头重新生成一次，让画面本身就是新时长。
      const staleShots = (await this.loadShots(root)).filter((shot) => shotNeedsRegen(shot))
      if (staleShots.length) {
        const ids = staleShots.map((shot) => shot.id)
        await this.generateShots({ root, shotIds: ids })
        await this.waitForShotTasks(root, controller.signal)
        const after = await this.loadShots(root)
        const still = after.filter((shot) => ids.includes(shot.id) && shotNeedsRegen(shot))
        steps.push({
          step: '重生成画面',
          note: still.length
            ? `${String(ids.length)} 镜里还有 ${String(still.length)} 镜长度对不上（模型只出固定时长），导出时会冻帧补齐`
            : `已按新时长重生成 ${String(ids.length)} 镜`,
        })
      }
      tick('配音就绪')
      ensureNotCancelled()

      const music = await this.generateMusic({ root })
      steps.push({ step: '配乐', note: music.message ?? '' })
      tick('配乐就绪')
      ensureNotCancelled()

      const subtitles = await this.generateSubtitles({ root })
      steps.push({ step: '字幕', note: subtitles.message ?? '' })
      tick('字幕就绪')
      ensureNotCancelled()

      const report = await this.inspectAssets({ root })
      const blocking = report.issues.filter((issue) => issue.kind === 'missing')
      steps.push({
        step: '体检',
        note: report.issues.length
          ? `${String(report.issues.length)} 条问题${blocking.length ? `（其中 ${String(blocking.length)} 条会挡住导出）` : ''}`
          : (report.note || '没问题'),
      })
      tick('体检完成')
      ensureNotCancelled()
      if (blocking.length) {
        throw new Error(`体检发现 ${String(blocking.length)} 条问题会挡住导出，先去时间线页处理`)
      }

      const exported = await this.exportVideo({ root, ...(input.fileName ? { fileName: input.fileName } : {}) })
      steps.push({ step: '导出', note: exported.message ?? '' })
      this.emitPipeline(root, '完成', 1)
      const result = await summary()
      return { ...result, message: `一键成片完成：${exported.message}` }
    } catch (error) {
      const result = await summary()
      const message = errorMessage(error)
      return {
        ...result,
        message: controller.signal.aborted ? '已取消一键成片' : `一键成片中断：${message}`,
      }
    } finally {
      this.pipelineRun = null
      this.emitPipeline(root, '', 0)
    }
  }

  async cancelPipeline(): Promise<{ cancelled: boolean }> {
    const run = this.pipelineRun
    if (!run) return { cancelled: false }
    run.controller.abort(new Error('已取消一键成片'))
    // 正在导出的话一并中断，否则会等到导出跑完才停。
    await this.cancelExport().catch(() => undefined)
    return { cancelled: true }
  }

  /** 等这批镜头的生成任务全部结束（成功或失败），超过 30 分钟按超时处理。 */
  private async waitForShotTasks(root: string, signal: AbortSignal): Promise<void> {
    const startedAt = now()
    for (;;) {
      if (signal.aborted) throw new Error('已取消一键成片')
      if (now() - startedAt > 30 * 60 * 1000) throw new Error('生成画面超时（30 分钟）')
      const running = this.tasks.some((task) => task.projectRoot === root
        && (task.status === 'queued' || task.status === 'running'))
      if (!running) return
      await new Promise<void>((resolve) => setTimeout(resolve, 400))
    }
  }

  /**
   * 导出前体检：逐镜跑一次 ffmpeg（黑场 + 音量 + 时长），把「有文件但内容是空的」
   * 的镜头挑出来。一次 ffmpeg 拿三种信息，几十秒的片子也就几百毫秒。
   */
  async inspectAssets(input: { root: string }): Promise<VideoAssetReport> {
    await this.start()
    const root = await this.validateRoot(input.root)
    const shots = await this.loadShots(root)
    const project = await this.loadProject(root)
    const paths = this.projectPaths(root)
    const ffmpeg = this.ffmpegResolved()
    const done = shots.filter((shot) => shot.status === 'done')
    // 配音过时是纯内存判断（不用 ffmpeg），所以放在 FFmpeg 检查之前、计入体检结果：
    // 导出一条「前两镜老声音、后面新声音」的成片，比黑场更难自己发现。
    const voiceIssues: VideoAssetIssue[] = shots
      .filter((shot) => shotVoiceStale(shot, project))
      .map((shot) => ({
        shotId: shot.id,
        index: shot.index,
        title: shot.title,
        kind: 'voice' as const,
        detail: '配音用的还是旧的音色/语速，建议重新点一次「生成配音」',
      }))
    // 旁白比镜头长：导出时会按镜头时长截断，半句话直接没了。
    for (const shot of shots) {
      if (!shotVoiceOverflow(shot)) continue
      voiceIssues.push({
        shotId: shot.id,
        index: shot.index,
        title: shot.title,
        kind: 'overflow',
        detail: `旁白 ${shot.voiceDurationSec.toFixed(1)}s 超过镜头 ${shot.durationSec.toFixed(1)}s，导出时会被截断`,
      })
    }
    if (!ffmpeg) {
      return {
        checked: 0,
        issues: voiceIssues,
        note: voiceIssues.length
          ? '未找到 FFmpeg，只检查了配音设置'
          : '未找到 FFmpeg，无法体检素材',
      }
    }
    const issues: VideoAssetIssue[] = [...voiceIssues]
    let checked = 0
    let finished = 0
    const total = done.length
    const report = (): void => {
      finished += 1
      try {
        this.onEvent({
          type: 'inspect',
          root,
          progress: total ? finished / total : 1,
          phase: `已检查 ${String(finished)}/${String(total)} 镜`,
          at: now(),
        })
      } catch {
        // 进度事件发不出去不影响体检。
      }
    }
    // 逐个镜头看文件在不在（这一步是纯 IO，很快），再并行跑 ffmpeg 分析。
    const analyzable: Array<{ shot: VideoShot; path: string }> = []
    for (const shot of done) {
      const file = shot.assetFile ?? shot.previewFile
      if (!file) {
        issues.push({
          shotId: shot.id,
          index: shot.index,
          title: shot.title,
          kind: 'missing',
          detail: '没有可用素材',
        })
        report()
        continue
      }
      const full = join(paths.assetsDir, file)
      if (!existsSync(full)) {
        issues.push({
          shotId: shot.id,
          index: shot.index,
          title: shot.title,
          kind: 'missing',
          detail: `素材文件不见了：${file}`,
        })
        report()
        continue
      }
      checked += 1
      // 只对视频素材做黑场/音量分析；纯图片素材没有音轨也没有黑场概念。
      if (shot.assetKind !== 'video') {
        report()
        continue
      }
      analyzable.push({ shot, path: full })
    }
    // 并发跑，但别把 CPU 占满：镜头多的时候一次 4 个。
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = cursor
        cursor += 1
        const item = analyzable[index]
        if (!item) return
        try {
          const { stderr } = await runFfmpeg(ffmpeg, [
            '-hide_banner', '-i', item.path,
            '-vf', 'blackdetect=d=0.1:pix_th=0.10',
            '-af', 'volumedetect',
            '-f', 'null', '-',
          ], 2 * 60 * 1000)
          const media = parseMediaReport(stderr)
          for (const issue of findAssetIssues(media, item.shot.durationSec)) {
            issues.push({ shotId: item.shot.id, index: item.shot.index, title: item.shot.title, ...issue })
          }
        } catch (error) {
          issues.push({
            shotId: item.shot.id,
            index: item.shot.index,
            title: item.shot.title,
            kind: 'missing',
            detail: `读取素材失败：${errorMessage(error).slice(0, 80)}`,
          })
        }
        report()
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, analyzable.length) }, () => worker()))
    return {
      checked,
      issues,
      note: issues.length ? '' : '素材看起来没问题',
    }
  }

  private pump(): void {
    if (!this.started) return
    while (this.active.size < MAX_CONCURRENT_TASKS) {
      const next = this.tasks.find((task) => task.status === 'queued')
      if (!next) break
      // 必须在启动异步任务前把内存状态改成 running：runTask 第一个 await 之前还没写盘，
      // 如果仍留在 queued，下一次 find 会再次选中同一个任务，导致 pump 死循环。
      next.status = 'running'
      next.updatedAt = now()
      const runtime: TaskRuntime = { controller: new AbortController() }
      this.active.set(next.id, runtime)
      void this.runTask(next, runtime).catch(() => undefined)
    }
  }

  private async runTask(task: VideoTaskView, runtime: TaskRuntime): Promise<void> {
    const root = task.projectRoot
    let tempDir = ''
    try {
      tempDir = await mkdtemp(join(this.tempRoot ?? tmpdir(), 'person-workbench-video-task-'))
      await this.exclusive(async () => {
        if (runtime.controller.signal.aborted || task.status === 'cancelled') return
        task.status = 'running'
        task.progress = 0
        task.attempts += 1
        task.error = null
        task.updatedAt = now()
        const shots = await this.loadShots(root)
        const shot = shots.find((item) => item.id === task.shotId)
        if (shot) {
          shot.status = 'running'
          shot.progress = 0
          shot.error = null
          shot.updatedAt = now()
          await this.saveShots(root, shots)
        }
        await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
      })
      if (runtime.controller.signal.aborted || task.status === 'cancelled') throw new Error('已取消')
      this.emit('task', root, task.id)
      const records = await this.providerRecords()
      const ready = this.isProviderReady(task.provider, records)
      if (!ready.ok) throw new ProviderError(ready.reason ?? 'Provider 不可用')
      const config = this.providerConfig(task.provider, records)
      const adapter = ADAPTERS[task.provider]
      if (!adapter.generate) throw new ProviderError('当前 Provider 不支持生成视频')
      const shots = await this.loadShots(root)
      const shot = shots.find((item) => item.id === task.shotId)
      if (!shot) throw new Error('分镜已不存在')
      const project = await this.ensureProject(root)
      const dimensions = videoDimensions(project.aspect)
      const result = await adapter.generate({
        shotId: shot.id,
        title: shot.title,
        prompt: shot.prompt,
        negativePrompt: shot.negativePrompt,
        durationSec: shot.durationSec,
        aspect: project.aspect,
        resolution: project.resolution,
        width: dimensions.width,
        height: dimensions.height,
        seed: shot.seed ?? randomInt(10000, 99999),
        model: shot.model,
      }, config, {
        signal: runtime.controller.signal,
        tempDir,
        onProgress: (progress, note) => {
          if (runtime.controller.signal.aborted) return
          task.progress = clampNumber(progress, 0, 1, task.progress)
          task.updatedAt = now()
          if (note) task.error = null
          this.emit('task', root, task.id)
        },
      })
      if (runtime.controller.signal.aborted) throw new Error('已取消')
      const paths = this.projectPaths(root)
      const stamp = now()
      const stem = `${String(shot.index).padStart(2, '0')}-${shot.id.slice(0, 8)}-${stamp}`
      const assetName = `${stem}.${result.ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`
      await copyFile(result.filePath, join(paths.assetsDir, assetName))
      let previewName: string | null = null
      if (result.previewPath) {
        if (result.previewPath === result.filePath) previewName = assetName
        else {
          const ext = result.previewPath.split('.').pop()?.replace(/[^a-z0-9]/gi, '') || 'png'
          previewName = `${stem}-preview.${ext}`
          await copyFile(result.previewPath, join(paths.assetsDir, previewName))
        }
      }
      await this.exclusive(async () => {
        task.status = 'done'
        task.progress = 1
        task.cost = Math.max(0, result.cost)
        task.error = null
        task.updatedAt = now()
        task.finishedAt = now()
        const latestShots = await this.loadShots(root)
        const target = latestShots.find((item) => item.id === task.shotId)
        if (target) {
          target.status = 'done'
          target.progress = 1
          target.error = null
          target.costEstimate = task.cost
          target.assetKind = result.kind
          target.assetFile = assetName
          target.previewFile = previewName
          // 记录素材真实时长：之后改了分镜时长（或按旁白对齐延长）就能看出「画面
          // 长度和设定对不上」，而不是等导出时画面冻住才发现。
          target.assetDurationSec = result.kind === 'video'
            ? await this.probeAssetSeconds(join(paths.assetsDir, assetName)).catch(() => null)
            : null
          target.assetUrl = null
          target.previewUrl = null
          target.taskId = null
          target.updatedAt = now()
          await this.saveShots(root, latestShots)
        }
        await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
      })
      this.emit('state', root)
    } catch (error) {
      if (runtime.controller.signal.aborted || task.status === 'cancelled') {
        await this.exclusive(async () => {
          if (task.status !== 'cancelled') {
            task.status = 'cancelled'
            task.updatedAt = now()
            task.finishedAt = now()
          }
          const shots = await this.loadShots(root)
          const shot = shots.find((item) => item.id === task.shotId)
          if (shot && shot.status === 'running') {
            shot.status = 'idle'
            shot.progress = 0
            shot.taskId = null
            shot.updatedAt = now()
            await this.saveShots(root, shots)
          }
          await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
        })
        this.emit('state', root)
        return
      }
      const reason = errorMessage(error)
      let fallbackTask: VideoTaskView | null = null
      await this.exclusive(async () => {
        task.status = 'error'
        task.error = reason
        task.updatedAt = now()
        task.finishedAt = now()
        const shots = await this.loadShots(root)
        const shot = shots.find((item) => item.id === task.shotId)
        let shotResolved = false
        if (shot) {
          const project = await this.ensureProject(root)
          const canFallback = PROVIDER_META[task.provider].kind === 'local'
            && project.fallbackOnFailure
            && !project.requireUploadConfirm
            && (shot.status === 'running' || shot.status === 'queued')
          if (canFallback) {
            const records = await this.providerRecords()
            const candidate = this.findCloudFallback(project.assignments.image, records)
            if (candidate && candidate !== task.provider) {
              const fallbackModel = clampString(records[candidate]?.model, 200, PROVIDER_META[candidate].model)
              const fallback: VideoTaskView = {
                id: randomUUID(),
                projectRoot: root,
                shotId: shot.id,
                shotIndex: shot.index,
                shotTitle: shot.title,
                provider: candidate,
                model: fallbackModel,
                status: 'queued',
                progress: 0,
                attempts: 0,
                cost: 0,
                error: null,
                createdAt: now(),
                updatedAt: now(),
                finishedAt: null,
              }
              shot.status = 'queued'
              shot.progress = 0
              shot.provider = candidate
              shot.model = fallbackModel
              shot.error = null
              shot.taskId = fallback.id
              shot.costEstimate = estimateCost(candidate, shot.durationSec)
              shot.updatedAt = now()
              this.tasks.push(fallback)
              fallbackTask = fallback
              task.error = `本地生成失败，已按路由策略自动切换云端（${reason.slice(0, 160)}）`
              shotResolved = true
            }
          }
          if (!shotResolved) {
            shot.status = 'error'
            shot.progress = 0
            shot.error = reason
            shot.taskId = null
            shot.updatedAt = now()
          }
          await this.saveShots(root, shots)
        }
        await writeJsonAtomic(join(this.videoHome, TASKS_FILE), { version: 1, tasks: this.tasks })
      })
      this.emit('state', root)
      if (fallbackTask) this.pump()
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      this.active.delete(task.id)
      this.pump()
    }
  }

  private findCloudFallback(assigned: VideoProviderId, records: Partial<Record<VideoProviderId, ProviderRecord>>): VideoProviderId | null {
    const candidates: VideoProviderId[] = [assigned, 'kling', 'jimeng', 'wanxiang']
    for (const candidate of candidates) {
      if (!isVideoProviderId(candidate) || PROVIDER_META[candidate].kind !== 'cloud') continue
      if (this.isProviderReady(candidate, records).ok) return candidate
    }
    return null
  }

  async saveProvider(input: VideoProviderSaveInput): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    if (!isVideoProviderId(input.id)) throw new Error('未知 Provider')
    const meta = PROVIDER_META[input.id]
    if (meta.builtIn) return { state: await this.stateOf(root), message: '内置 Provider 无需配置' }
    await this.exclusive(async () => {
      const records = await this.providerRecords()
      const current = { ...(records[input.id] ?? {}) }
      if (typeof input.enabled === 'boolean') current.enabled = input.enabled
      if (typeof input.baseUrl === 'string') current.baseUrl = clampString(input.baseUrl, 500, meta.baseUrl)
      if (typeof input.model === 'string') current.model = clampString(input.model, 200, meta.model)
      if (typeof input.workflowJson === 'string') {
        if (input.workflowJson.length > MAX_WORKFLOW_JSON) throw new Error('ComfyUI 工作流 JSON 过大（上限约 1.5MB）')
        current.workflowJson = input.workflowJson
      }
      const next = { ...records, [input.id]: current }
      await this.saveProviderRecords(next)
      this.secrets.set(input.id, input.secrets)
    })
    this.emit('provider', root)
    return { state: await this.stateOf(root), message: `${meta.label} 配置已保存` }
  }

  async testProvider(input: { root: string; id: VideoProviderId }): Promise<VideoProviderTestResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    if (!isVideoProviderId(input.id)) throw new Error('未知 Provider')
    const records = await this.providerRecords()
    const config = this.providerConfig(input.id, records)
    const adapter = ADAPTERS[input.id]
    let result: { ok: boolean; message: string }
    try {
      result = await adapter.test(config)
    } catch (error) {
      result = { ok: false, message: errorMessage(error) }
    }
    const testedAt = now()
    await this.exclusive(async () => {
      const latest = await this.providerRecords()
      await this.saveProviderRecords({ ...latest, [input.id]: { ...(latest[input.id] ?? {}), lastTest: { ...result, at: testedAt } } })
    })
    this.emit('provider', root)
    return { ...result, at: testedAt }
  }

  async saveSettings(input: { root: string; ffmpegPath?: string; monthlyBudget?: number }): Promise<VideoMutationResult> {
    await this.start()
    const root = await this.validateRoot(input.root)
    await this.exclusive(async () => {
      if (typeof input.ffmpegPath === 'string') {
        const next = input.ffmpegPath.trim().slice(0, 500)
        if (next !== this.settings.ffmpegPath) {
          this.settings.ffmpegPath = next
          this.ffmpegCache.clear()
        }
      }
      if (typeof input.monthlyBudget === 'number') {
        this.settings.monthlyBudget = clampNumber(input.monthlyBudget, 0, 1_000_000, this.settings.monthlyBudget)
      }
      await writeJsonAtomic(join(this.videoHome, SETTINGS_FILE), { version: 1, ...this.settings })
    })
    this.emit('state', root)
    return { state: await this.stateOf(root), message: '设置已保存' }
  }
}
