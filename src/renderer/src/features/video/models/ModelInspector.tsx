import type { ReactElement } from 'react'
import type { VideoProviderSummary } from '../../../../../shared/video'
import { capabilityLabel, priceLabel, providerStatusOf } from './provider-status'

interface ModelInspectorProps {
  provider: VideoProviderSummary | null
  busy: boolean
  testing: boolean
  isDefault: boolean
  onTest: (provider: VideoProviderSummary) => void
  onEdit: (provider: VideoProviderSummary) => void
  onSetDefault: (provider: VideoProviderSummary) => void
}

export function ModelInspector({ provider, busy, testing, isDefault, onTest, onEdit, onSetDefault }: ModelInspectorProps): ReactElement {
  if (!provider) {
    return (
      <aside className="inspector m-inspector" aria-label="模型详情">
        <div className="ins-head"><span>模型详情</span><span className="grow" /></div>
        <div className="ins-body">
          <div className="m-insp-empty">
            <b>选择一个模型</b>
            <span>在左侧模型列表里点击任意 Provider，查看计费、地址、凭据与连接测试结果。</span>
          </div>
        </div>
      </aside>
    )
  }
  const status = providerStatusOf(provider)
  return (
    <aside className="inspector m-inspector" aria-label="模型详情">
      <div className="ins-head"><span>模型详情</span><span className="grow" /><span className="mono">{provider.kind === 'local' ? 'LOCAL' : 'CLOUD'}</span></div>
      <div className="ins-body provider-ins-body">
        <div className="m-insp-hero">
          <span className={`m-provider-ico ${provider.kind}`} aria-hidden="true">{provider.kind === 'local' ? 'L' : 'C'}</span>
          <div className="m-insp-name">
            <b>{provider.label}</b>
            <span>{provider.kind === 'local' ? '本地模型' : '云端模型'} · {capabilityLabel(provider.capability)}</span>
          </div>
        </div>
        <div className="m-insp-status">
          <span className={status.cls}>{status.text}</span>
          {isDefault ? <span className="tag ok">当前项目默认</span> : null}
        </div>

        <div className="ins-sec">
          <div className="ins-sec-h"><span>基本信息</span></div>
          <div className="kv"><span>能力</span><b>{capabilityLabel(provider.capability)}</b></div>
          <div className="kv"><span>地址</span><b className="mono allow-wrap">{provider.baseUrl || '内置'}</b></div>
          <div className="kv"><span>模型</span><b className="mono allow-wrap">{provider.model || '—'}</b></div>
          <div className="kv"><span>凭据</span><b>{provider.builtIn ? '无需凭据' : provider.kind === 'cloud' ? (provider.hasSecret ? '已保存' : '未配置') : '不需要'}</b></div>
          <div className="kv"><span>计费</span><b>{priceLabel(provider)}</b></div>
        </div>

        <div className="ins-sec">
          <div className="ins-sec-h"><span>说明</span></div>
          <div className="fbox">{provider.description}</div>
          {provider.pricing.note ? <div className="fhint">{provider.pricing.note}</div> : null}
        </div>

        {provider.capability === 'video' && provider.id === 'comfyui' ? (
          <div className="ins-sec">
            <div className="ins-sec-h"><span>ComfyUI 工作流</span><span className="grow" /><span className="more">{provider.workflowJson ? '已配置' : '未配置'}</span></div>
            <div className="fbox mono">
              {provider.workflowJson
                ? provider.workflowJson.slice(0, 280) + (provider.workflowJson.length > 280 ? '…' : '')
                : '在「配置」里粘贴 ComfyUI API 格式工作流 JSON，使用 {{prompt}} 等占位符。'}
            </div>
          </div>
        ) : null}

        <div className="ins-sec">
          <div className="ins-sec-h"><span>连接测试</span><span className="grow" /><span className="more">{provider.lastTest ? new Date(provider.lastTest.at).toLocaleString() : '尚未测试'}</span></div>
          {provider.lastTest ? (
            <div className={`fbox${provider.lastTest.ok ? ' ok' : ' err'}`}>{provider.lastTest.ok ? '成功' : '失败'}：{provider.lastTest.message}</div>
          ) : (
            <div className="fhint">点击下方「测试连接」检查地址、密钥或模型是否可用，不会产生生成费用。</div>
          )}
        </div>
      </div>
      <div className="ins-foot m-insp-foot">
        <button
          className="btn sm primary"
          type="button"
          disabled={busy || isDefault}
          title={isDefault ? '已是当前项目该任务类型的默认模型' : '把该模型设为当前项目默认'}
          onClick={() => onSetDefault(provider)}
        >
          {isDefault ? '当前默认' : '设为项目默认'}
        </button>
        <button
          className="btn sm"
          type="button"
          disabled={testing}
          title={testing ? '正在测试连接…' : '测试该 Provider 的连接'}
          onClick={() => onTest(provider)}
        >
          {testing ? '测试中…' : '测试连接'}
        </button>
        {!provider.builtIn ? (
          <button className="btn sm ghost" type="button" title="编辑地址、模型与密钥" onClick={() => onEdit(provider)}>编辑配置</button>
        ) : null}
      </div>
    </aside>
  )
}
