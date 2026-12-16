import type { VideoProviderId, VideoProviderSummary, VideoProviderKind, VideoShot, VideoVoiceOption } from '../../../../shared/video'

/** 音色下拉里的显示名：`Microsoft Huihui Desktop（zh-CN · 女）`。 */
export function voiceLabel(voice: VideoVoiceOption): string {
  const gender = voice.gender === 'Female' ? '女' : voice.gender === 'Male' ? '男' : ''
  const tail = [voice.culture, gender].filter(Boolean).join(' · ')
  return tail ? `${voice.name}（${tail}）` : voice.name
}

/** 语速档位的说法：0 是常速。 */
export function voiceRateLabel(rate: number): string {
  if (!rate) return '常速'
  return rate > 0 ? `快 ${String(rate)} 档` : `慢 ${String(-rate)} 档`
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function formatClock(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const date = new Date(ts)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatDuration(totalSec: number): string {
  const total = Math.max(0, Math.round(totalSec))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`
}

export function formatClockDuration(seconds: number): string {
  const safe = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function providerKind(id: VideoProviderId): VideoProviderKind {
  return id === 'kling' || id === 'jimeng' || id === 'wanxiang' ? 'cloud' : 'local'
}

export function providerLabel(providers: VideoProviderSummary[], id: VideoProviderId): string {
  return providers.find((item) => item.id === id)?.label ?? id
}

export function providerIsReady(provider: VideoProviderSummary): boolean {
  if (provider.builtIn) return true
  if (!provider.enabled) return false
  if (provider.kind === 'cloud') return provider.hasSecret
  return true
}

export function shotSourceLabel(provider: VideoProviderId): string {
  return providerKind(provider) === 'cloud' ? '云' : '本地'
}

export function shotStatusLabel(status: VideoShot['status']): string {
  if (status === 'done') return '已完成'
  if (status === 'running') return '生成中'
  if (status === 'queued') return '排队中'
  if (status === 'error') return '失败'
  return '待生成'
}

export function shotStatusClass(status: VideoShot['status']): string {
  if (status === 'done') return 'ok'
  if (status === 'running' || status === 'queued') return 'run'
  if (status === 'error') return 'err'
  return ''
}

export function joinPath(base: string, ...parts: string[]): string {
  const separator = base.includes('\\') ? '\\' : '/'
  const trimmed = base.replace(/[\\/]+$/, '')
  return [trimmed, ...parts].join(separator)
}

export function parentPath(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut > 0 ? path.slice(0, cut) : path
}

export function sameShotProvider(provider: VideoProviderId, capability: 'video' | 'text', providers: VideoProviderSummary[]): boolean {
  return providers.some((item) => item.id === provider && item.capability === capability)
}

export function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}
