import type { VideoProviderSummary } from '../../../../../shared/video'

export const ROUTE_LABELS = {
  'local-first': '本地优先',
  'cloud-first': '云优先',
  manual: '手动',
} as const

export type ProviderTone = 'builtin' | 'off' | 'warn' | 'ok' | 'err' | 'info'

export interface ProviderStatusView {
  cls: string
  tone: ProviderTone
  text: string
}

export function providerStatusOf(provider: VideoProviderSummary): ProviderStatusView {
  if (provider.builtIn) return { cls: 'tag', tone: 'builtin', text: '内置' }
  if (!provider.enabled) return { cls: 'tag muted', tone: 'off', text: '未启用' }
  if (provider.kind === 'cloud' && !provider.hasSecret) return { cls: 'tag warn', tone: 'warn', text: '缺少密钥' }
  if (provider.lastTest?.ok) return { cls: 'tag ok', tone: 'ok', text: '已连接' }
  if (provider.lastTest) return { cls: 'tag err', tone: 'err', text: '连接失败' }
  return { cls: 'tag info', tone: 'info', text: '已启用' }
}

export function capabilityLabel(capability: VideoProviderSummary['capability']): string {
  return capability === 'text' ? '文本 / 分镜' : '视频 / 图像'
}

export function priceLabel(provider: VideoProviderSummary): string {
  if (provider.pricing.amount > 0) return `参考 ${provider.pricing.amount} 元 / ${provider.pricing.unit}`
  if (provider.pricing.unit.includes('Credits')) return 'Token Plan Credits'
  return '免费'
}

export function priceShort(provider: VideoProviderSummary): string {
  if (provider.pricing.amount > 0) return `¥${provider.pricing.amount}`
  if (provider.pricing.unit.includes('Credits')) return 'Credits'
  return '免费'
}
