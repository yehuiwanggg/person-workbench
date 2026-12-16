import type { VideoAspect, VideoPricing, VideoProviderCapability, VideoProviderId } from '../../../shared/video'

export interface ProviderRuntimeConfig {
  id: VideoProviderId
  baseUrl: string
  model: string
  workflowJson: string
  secrets: Record<string, string>
  pricing: VideoPricing
  /** 主进程解析好的 FFmpeg 路径；内置 Mock 编码片段时复用，不再重复探测。 */
  ffmpegPath?: string
  /**
   * 轮询间隔（毫秒）。默认 3–5 秒；集成测试里把它调小，避免一条用例等好几秒。
   */
  pollIntervalMs?: number
}

export interface VideoShotDraft {
  title: string
  prompt: string
  negativePrompt?: string
  durationSec: number
  shotSize?: string
  cameraMove?: string
  narration?: string
  subtitle?: string
}

export interface StoryboardDraft {
  shots: VideoShotDraft[]
  source: string
}

export interface VideoTextInput {
  topic: string
  style: string
  targetDuration: number
  aspect: VideoAspect
  shotCount: number
}

export interface VideoGenerationInput {
  shotId: string
  title: string
  prompt: string
  negativePrompt: string
  durationSec: number
  aspect: VideoAspect
  resolution: string
  width: number
  height: number
  seed: number
  model: string
}

/**
 * 生成回调只抛出可读错误；密钥、请求头等敏感内容由 Provider 自己吞掉，
 * 不要把完整 HTTP 响应写进错误信息里，避免任务日志泄露密钥。
 */
export interface VideoGenerationContext {
  signal: AbortSignal
  tempDir: string
  onProgress: (progress: number, note?: string) => void
}

export interface VideoGenerationResult {
  kind: 'video' | 'image'
  filePath: string
  previewPath?: string
  ext: string
  cost: number
  remoteTaskId?: string
}

export interface VideoProviderTestResult {
  ok: boolean
  message: string
}

export interface VideoProviderAdapter {
  id: VideoProviderId
  capability: VideoProviderCapability
  test(config: ProviderRuntimeConfig): Promise<VideoProviderTestResult>
  generate?(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult>
  generateStoryboard?(
    input: VideoTextInput,
    config: ProviderRuntimeConfig,
    signal: AbortSignal,
  ): Promise<StoryboardDraft>
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
