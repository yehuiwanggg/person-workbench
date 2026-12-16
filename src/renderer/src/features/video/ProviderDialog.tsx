import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoProviderSummary } from '../../../../shared/video'
import type { VideoRun } from './view-props'

interface Props {
  root: string
  provider: VideoProviderSummary
  busy: boolean
  run: VideoRun
  onClose: () => void
}

interface FormState {
  enabled: boolean
  baseUrl: string
  model: string
  workflowJson: string
  accessKey: string
  secretKey: string
  apiKey: string
}

function initialForm(provider: VideoProviderSummary): FormState {
  return {
    enabled: !provider.builtIn ? provider.enabled : true,
    baseUrl: provider.baseUrl,
    model: provider.model,
    workflowJson: provider.workflowJson,
    accessKey: '',
    secretKey: '',
    apiKey: '',
  }
}

/**
 * Provider 接出弹窗：本地（ComfyUI/Ollama）与云（可灵/即梦/通义万相）共用同一套表单。
 * 密钥输入框永远留空，保存时只提交用户本次填写的字段，避免把已有密钥覆盖成空。
 */
export function ProviderDialog({ provider, busy, run, onClose }: Props): ReactElement {
  const [form, setForm] = useState<FormState>(() => initialForm(provider))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const update = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const isCloud = provider.kind === 'cloud'
  const isComfy = provider.id === 'comfyui'
  const isOllama = provider.id === 'ollama'
  const isKling = provider.id === 'kling'
  const isJimeng = provider.id === 'jimeng'
  const isWanxiang = provider.id === 'wanxiang'

  const save = async (): Promise<void> => {
    const secrets: Record<string, string> = {}
    if (isKling) {
      if (form.accessKey.trim()) secrets.accessKey = form.accessKey.trim()
      if (form.secretKey.trim()) secrets.secretKey = form.secretKey.trim()
    }
    if ((isJimeng || isWanxiang) && form.apiKey.trim()) secrets.apiKey = form.apiKey.trim()
    const result = await run((projectRoot) => window.personWorkbench.video.saveProvider({
      root: projectRoot,
      id: provider.id,
      enabled: form.enabled,
      baseUrl: form.baseUrl.trim(),
      model: form.model.trim(),
      workflowJson: form.workflowJson,
      secrets,
    }))
    if (result) onClose()
  }

  return (
    <div className="pw-modal" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="pw-dialog modal-wide" role="dialog" aria-modal="true" aria-labelledby="video-provider-dialog-title">
        <div className="pw-dialog-head">
          <b id="video-provider-dialog-title">配置 {provider.label}</b>
          <span className="tag info">{provider.kind === 'local' ? '本地' : '云'}</span>
          <span className="grow" />
          <button className="btn sm ghost" type="button" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="pw-form">
          <div className="pw-hint">{provider.description}</div>
          {!provider.builtIn ? (
            <label className={`switch switch-between${form.enabled ? ' is-on' : ''}`}>
              <span>启用此 Provider（生成任务才会使用）</span>
              <i />
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(event) => update('enabled', event.target.checked)}
                aria-label="启用此 Provider"
              />
            </label>
          ) : null}
          {!provider.builtIn ? (
            <>
              <div className="frow">
                <span className="flabel">{isCloud ? 'API 地址' : '服务地址'}</span>
                <div className="fctrl">
                  <input
                    className="finput mono"
                    value={form.baseUrl}
                    onChange={(event) => update('baseUrl', event.target.value)}
                    aria-label="服务地址"
                    spellCheck={false}
                  />
                </div>
              </div>
              <div className="frow">
                <span className="flabel">模型</span>
                <div className="fctrl">
                  <input
                    className="finput mono"
                    value={form.model}
                    onChange={(event) => update('model', event.target.value)}
                    aria-label="模型标识"
                    spellCheck={false}
                  />
                </div>
              </div>
              {isComfy ? (
                <>
                  <div className="frow align-top">
                    <span className="flabel">工作流 JSON</span>
                    <div className="fctrl">
                      <textarea
                        className="finput mono prompt-edit workflow-json"
                        rows={9}
                        value={form.workflowJson}
                        onChange={(event) => update('workflowJson', event.target.value)}
                        placeholder='粘贴 ComfyUI 的 API 格式工作流，例如 {"3":{"class_type":"KSampler","inputs":{"seed":"{{seed}}"}}}'
                        spellCheck={false}
                        aria-label="ComfyUI 工作流 JSON"
                      />
                    </div>
                  </div>
                  <div className="pw-hint">
                    支持占位符：<code>{'{{prompt}}'}</code>、<code>{'{{negative_prompt}}'}</code>、<code>{'{{width}}'}</code>、
                    <code>{'{{height}}'}</code>、<code>{'{{duration}}'}</code>、<code>{'{{seed}}'}</code>。
                    整个值只有占位符且为数字字段时会保留数字类型。
                  </div>
                </>
              ) : null}
              {isOllama ? (
                <div className="pw-hint">测试会请求 <code>{'/api/tags'}</code>；模型名可填写 <code>qwen2.5:7b</code> 这类 Ollama 名称。</div>
              ) : null}
              {isKling ? (
                <>
                  <div className="frow">
                    <span className="flabel">Access Key</span>
                    <div className="fctrl">
                      <input
                        className="finput mono"
                        type="password"
                        value={form.accessKey}
                        onChange={(event) => update('accessKey', event.target.value)}
                        placeholder={provider.hasSecret ? '已保存，留空保持不变' : '填写 Access Key'}
                        aria-label="可灵 Access Key"
                        autoComplete="off"
                      />
                    </div>
                  </div>
                  <div className="frow">
                    <span className="flabel">Secret Key</span>
                    <div className="fctrl">
                      <input
                        className="finput mono"
                        type="password"
                        value={form.secretKey}
                        onChange={(event) => update('secretKey', event.target.value)}
                        placeholder={provider.hasSecret ? '已保存，留空保持不变' : '填写 Secret Key'}
                        aria-label="可灵 Secret Key"
                        autoComplete="off"
                      />
                    </div>
                  </div>
                </>
              ) : null}
              {isJimeng || isWanxiang ? (
                <div className="frow">
                  <span className="flabel">API Key</span>
                  <div className="fctrl">
                    <input
                      className="finput mono"
                      type="password"
                      value={form.apiKey}
                      onChange={(event) => update('apiKey', event.target.value)}
                      placeholder={provider.hasSecret ? '已保存，留空保持不变' : isWanxiang ? '填写 Token Plan API Key（sk-sp- 开头）' : '填写方舟 API Key'}
                      aria-label={isWanxiang ? '通义万相 Token Plan API Key' : '即梦 API Key'}
                      autoComplete="off"
                    />
                  </div>
                </div>
              ) : null}
              {isWanxiang ? (
                <div className="pw-hint">
                  Token Plan API Key 以 <code>sk-sp-</code> 开头；接口地址默认 <code>https://token-plan.cn-beijing.maas.aliyuncs.com</code>。
                  模型可填 <code>wan3.0-video</code>（万相 3.0）、<code>happyhorse-1.1-t2v</code> 或 <code>happywan</code>，以你的套餐模型列表为准。
                  视频要走独立异步接口，不能填千问文本模型的 Base URL。
                </div>
              ) : null}
              {isCloud ? (
                <div className="pw-hint">
                  密钥通过 Electron safeStorage 加密保存，只在主进程解密；云生成前会按项目设置提示素材上传。
                  不同账号可用模型名不同，若接口报模型不存在，请按厂商控制台填写模型标识。
                </div>
              ) : null}
            </>
          ) : (
            <div className="pw-hint">内置 Provider 无需配置；它会作为本地兜底，保证未接入真实模型时也能走通流程。</div>
          )}
        </div>
        <div className="provider-modal-actions">
          <button className="btn sm ghost" type="button" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn sm primary" type="button" onClick={() => void save()} disabled={busy || provider.builtIn}>
            {busy ? '保存中…' : '保存配置'}
          </button>
        </div>
      </div>
    </div>
  )
}
