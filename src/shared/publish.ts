/**
 * 发布包：把一条成片连同字幕、封面和一份说明打包成一个文件夹。
 *
 * 说明里写清楚平台规格、文件清单和需要人工确认的点——发布这一步总要人来做，
 * 工作台能做的是把「该带什么、会不会被压、标题能写多长」提前讲明白。
 */

export type VideoPublishPlatformId = 'douyin' | 'shipin' | 'bilibili' | 'xiaohongshu' | 'shorts'

export interface VideoPublishPlatform {
  id: VideoPublishPlatformId
  label: string
  /** 平台建议画幅。和项目画幅不一致时说明里要提示。 */
  aspect: '16:9' | '9:16' | '1:1'
  /** 建议时长上限（秒）；0 表示不限。 */
  maxDurationSec: number
  /** 标题字数上限。 */
  titleMax: number
  /** 常用话题标签。 */
  hashtags: string[]
  notes: string[]
}

export const VIDEO_PUBLISH_PLATFORMS: readonly VideoPublishPlatform[] = [
  {
    id: 'douyin',
    label: '抖音',
    aspect: '9:16',
    maxDurationSec: 180,
    titleMax: 55,
    hashtags: ['#AI视频', '#知识分享'],
    notes: ['竖屏优先，横屏素材会加黑边', '封面建议单独上传，画面别放小字'],
  },
  {
    id: 'shipin',
    label: '视频号',
    aspect: '9:16',
    maxDurationSec: 1800,
    titleMax: 60,
    hashtags: ['#AI创作'],
    notes: ['竖屏优先，标题取前 20 字更容易被看到'],
  },
  {
    id: 'bilibili',
    label: 'B 站',
    aspect: '16:9',
    maxDurationSec: 3600,
    titleMax: 80,
    hashtags: ['#AI'],
    notes: ['横屏优先', '投稿时可单独上传封面，建议 16:9'],
  },
  {
    id: 'xiaohongshu',
    label: '小红书',
    aspect: '1:1',
    maxDurationSec: 300,
    titleMax: 20,
    hashtags: ['#AI视频', '#自我提升'],
    notes: ['竖屏或方形都能发，标题 20 字以内'],
  },
  {
    id: 'shorts',
    label: 'Shorts / Reels',
    aspect: '9:16',
    maxDurationSec: 60,
    titleMax: 100,
    hashtags: ['#Shorts'],
    notes: ['必须竖屏，超过 60 秒不会被当成 Shorts'],
  },
]

export function isVideoPublishPlatformId(value: unknown): value is VideoPublishPlatformId {
  return VIDEO_PUBLISH_PLATFORMS.some((platform) => platform.id === value)
}

export function publishPlatformOf(id: VideoPublishPlatformId): VideoPublishPlatform {
  const found = VIDEO_PUBLISH_PLATFORMS.find((platform) => platform.id === id)
  if (!found) throw new Error('未知的发布平台')
  return found
}

export interface PublishManifestInput {
  platform: VideoPublishPlatform
  /** 项目名/标题候选。 */
  title: string
  /** 成片文件名与时长（秒）。 */
  file: string
  durationSec: number
  resolution: string
  aspect: string
  /** 随包带上的文件（相对包目录）。 */
  files: string[]
  /** 字幕文件名；没有字幕时为空。 */
  subtitles: string | null
  /** 封面文件名；没有封面时为空。 */
  cover: string | null
  /** 调用方补充的警告（成片过期等），排在规格警告前面。 */
  extraWarnings?: string[]
}

/** 生成发布说明（Markdown）。纯函数，方便单测。 */
export function buildPublishManifest(input: PublishManifestInput): string {
  const { platform } = input
  const warnings: string[] = [...(input.extraWarnings ?? [])]
  if (input.aspect !== platform.aspect) {
    warnings.push(`画幅是 ${input.aspect}，${platform.label} 建议 ${platform.aspect}`)
  }
  if (platform.maxDurationSec > 0 && input.durationSec > platform.maxDurationSec) {
    warnings.push(`时长 ${input.durationSec.toFixed(1)}s 超过 ${platform.label} 建议的 ${String(platform.maxDurationSec)}s`)
  }
  const title = input.title.trim()
  if (title.length > platform.titleMax) {
    warnings.push(`标题 ${String(title.length)} 字，超过 ${platform.label} 的 ${String(platform.titleMax)} 字上限`)
  }

  const lines: string[] = []
  lines.push(`# 发布包 · ${platform.label}`)
  lines.push('')
  lines.push(`- 成片：\`${input.file}\``)
  lines.push(`- 时长：${input.durationSec.toFixed(1)} 秒`)
  lines.push(`- 规格：${input.resolution} · ${input.aspect}`)
  if (input.subtitles) lines.push(`- 字幕：\`${input.subtitles}\`（平台支持时可作为外挂字幕上传）`)
  if (input.cover) lines.push(`- 封面：\`${input.cover}\``)
  lines.push('')
  lines.push('## 标题候选')
  lines.push('')
  const shortTitle = title.length > platform.titleMax ? `${title.slice(0, platform.titleMax)}…` : title
  lines.push(shortTitle || '（项目还没写标题，发布前补一个）')
  lines.push('')
  lines.push(`## 话题标签`)
  lines.push('')
  lines.push(platform.hashtags.join(' ') || '（无）')
  lines.push('')
  lines.push('## 发布前确认')
  lines.push('')
  if (warnings.length) {
    for (const warning of warnings) lines.push(`- ⚠️ ${warning}`)
  } else {
    lines.push(`- ✅ 画幅、时长、标题都符合${platform.label}的规格`)
  }
  for (const note of platform.notes) lines.push(`- ${note}`)
  lines.push('')
  lines.push('## 包内文件')
  lines.push('')
  for (const file of input.files) lines.push(`- \`${file}\``)
  lines.push('')
  return lines.join('\n')
}
