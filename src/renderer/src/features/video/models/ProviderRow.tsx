import type { ReactElement } from 'react'
import type { VideoProviderSummary } from '../../../../../shared/video'
import { capabilityLabel, priceShort, providerStatusOf } from './provider-status'

interface ProviderRowProps {
  provider: VideoProviderSummary
  selected: boolean
  busy: boolean
  testing: boolean
  onSelect: (provider: VideoProviderSummary) => void
  onTest: (provider: VideoProviderSummary) => void
  onToggle: (provider: VideoProviderSummary) => void
  onConfigure: (provider: VideoProviderSummary) => void
}

function ProviderGlyph({ kind }: { kind: VideoProviderSummary['kind'] }): ReactElement {
  if (kind === 'cloud') {
    return (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6.2 15.2h8.1a3.1 3.1 0 0 0 .4-6.2 5.2 5.2 0 0 0-9.9-1.3 3.8 3.8 0 0 0 1.4 7.5Z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.8" y="4" width="14.4" height="9.2" rx="1.8" />
      <path d="M7.2 16.2h5.6M10 13.2v3" />
    </svg>
  )
}

export function ProviderRow({ provider, selected, busy, testing, onSelect, onTest, onToggle, onConfigure }: ProviderRowProps): ReactElement {
  const status = providerStatusOf(provider)
  const select = (): void => onSelect(provider)
  return (
    <article
      className={`m-provider-row is-${status.tone}${selected ? ' is-sel' : ''}${!provider.builtIn && !provider.enabled ? ' is-off' : ''}`}
      tabIndex={0}
      role="group"
      aria-label={`${provider.label}，${status.text}`}
      aria-current={selected ? 'true' : undefined}
      onClick={select}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          select()
        }
      }}
    >
      <span className={`m-provider-ico ${provider.kind}`}><ProviderGlyph kind={provider.kind} /></span>
      <div className="m-provider-main">
        <div className="m-provider-title">
          <b>{provider.label}</b>
          <span className={status.cls}>{status.text}</span>
          <span className="m-provider-kind">{provider.kind === 'local' ? '本机' : '云端'} · {capabilityLabel(provider.capability)}</span>
        </div>
        <div className="m-provider-meta">
          <span className="mono" title={provider.baseUrl || undefined}>{provider.builtIn ? '内置，无需配置' : (provider.baseUrl || '未填写地址')}</span>
          {!provider.builtIn && provider.kind === 'cloud' ? <span>{provider.hasSecret ? '凭据已配置' : '待填写密钥'}</span> : null}
        </div>
        <div className="m-provider-model">
          <span className="model-pill">{provider.model || '—'}</span>
          {provider.lastTest ? (
            <span className={`source-tag ${provider.lastTest.ok ? 'local' : 'cloud'}`} title={provider.lastTest.message}>
              {provider.lastTest.ok ? '最近测试成功' : '最近测试失败'}
            </span>
          ) : null}
        </div>
      </div>
      <div className="m-provider-side">
        <span className="m-provider-price">{priceShort(provider)}</span>
        <div className="m-provider-actions">
          <button
            className="btn sm"
            type="button"
            disabled={testing}
            title={testing ? '正在测试连接…' : `测试 ${provider.label} 连接`}
            onClick={(event) => { event.stopPropagation(); onTest(provider) }}
          >
            {testing ? '测试中…' : '测试'}
          </button>
          {!provider.builtIn ? (
            <button
              className="btn sm"
              type="button"
              disabled={busy}
              title={busy ? '正在处理其他操作…' : provider.enabled ? `停用 ${provider.label}` : `启用 ${provider.label}`}
              onClick={(event) => { event.stopPropagation(); onToggle(provider) }}
            >
              {provider.enabled ? '停用' : '启用'}
            </button>
          ) : null}
          {!provider.builtIn ? (
            <button
              className="btn sm primary-ghost"
              type="button"
              title={`配置 ${provider.label}`}
              onClick={(event) => { event.stopPropagation(); onConfigure(provider) }}
            >
              配置
            </button>
          ) : null}
        </div>
      </div>
    </article>
  )
}
