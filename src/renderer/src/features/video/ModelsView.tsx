import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoComfyDiscovery, VideoProviderId, VideoProviderSummary } from '../../../../shared/video'
import { ProviderDialog } from './ProviderDialog'
import { ExportSettings } from './models/ExportSettings'
import { ModelAssignment } from './models/ModelAssignment'
import { ModelInspector } from './models/ModelInspector'
import { ProviderRow } from './models/ProviderRow'
import { ROUTE_LABELS } from './models/provider-status'
import { errorText, providerIsReady } from './video-ui'
import type { VideoViewProps } from './view-props'

export function ModelsView({ root, state, busy, run, notify }: VideoViewProps): ReactElement {
  const { project, providers, settings } = state
  const [selectedId, setSelectedId] = useState<VideoProviderId>(() => project.assignments.image || 'mock')
  const [editingId, setEditingId] = useState<VideoProviderId | null>(null)
  const [testingId, setTestingId] = useState<VideoProviderId | null>(null)
  const [ffmpegDraft, setFfmpegDraft] = useState(settings.ffmpegPath)
  const [budgetDraft, setBudgetDraft] = useState(String(settings.monthlyBudget))
  const [comfyDiscovery, setComfyDiscovery] = useState<VideoComfyDiscovery | null>(null)
  const [discovering, setDiscovering] = useState(false)

  useEffect(() => {
    setFfmpegDraft(settings.ffmpegPath)
    setBudgetDraft(String(settings.monthlyBudget))
  }, [settings.ffmpegPath, settings.monthlyBudget])

  useEffect(() => {
    let cancelled = false
    window.personWorkbench.video.discoverComfyUI({ root })
      .then((discovery) => { if (!cancelled) setComfyDiscovery(discovery) })
      .catch(() => { if (!cancelled) setComfyDiscovery(null) })
    return () => { cancelled = true }
  }, [root])

  const refreshDiscovery = async (): Promise<void> => {
    setDiscovering(true)
    try {
      setComfyDiscovery(await window.personWorkbench.video.discoverComfyUI({ root }))
    } catch (failure) {
      notify(errorText(failure))
    } finally {
      setDiscovering(false)
    }
  }

  const attachComfy = async (): Promise<void> => {
    const model = comfyDiscovery?.suggestedModel
    if (!comfyDiscovery || !model) return
    const saved = await run((projectRoot) => window.personWorkbench.video.saveProvider({
      root: projectRoot,
      id: 'comfyui',
      enabled: true,
      baseUrl: comfyDiscovery.baseUrl,
      model,
      workflowJson: comfyDiscovery.workflowJson,
    }))
    if (!saved) return
    await run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { assignments: { image: 'comfyui' } },
    }))
  }

  const localProviders = providers.filter((item) => item.kind === 'local')
  const cloudProviders = providers.filter((item) => item.kind === 'cloud')
  const localReady = localProviders.filter((item) => providerIsReady(item)).length
  const cloudReady = cloudProviders.filter((item) => providerIsReady(item)).length
  const selected = providers.find((item) => item.id === selectedId) ?? providers[0] ?? null
  const editing = providers.find((item) => item.id === editingId) ?? null
  const selectedIsDefault = selected
    ? (selected.capability === 'text' ? project.assignments.script : project.assignments.image) === selected.id
    : false

  const updateAssign = (patch: Partial<typeof project.assignments>): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({ root: projectRoot, patch: { assignments: patch } }))
  }

  const updatePatch = (patch: Parameters<typeof window.personWorkbench.video.updateProject>[0]['patch']): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({ root: projectRoot, patch }))
  }

  const toggleProvider = async (provider: VideoProviderSummary): Promise<void> => {
    if (provider.builtIn) return
    await run((projectRoot) => window.personWorkbench.video.saveProvider({
      root: projectRoot, id: provider.id, enabled: !provider.enabled,
    }))
  }

  const testProvider = async (provider: VideoProviderSummary): Promise<void> => {
    setTestingId(provider.id)
    try {
      const result = await window.personWorkbench.video.testProvider({ root, id: provider.id })
      notify(result.ok ? `${provider.label}：${result.message}` : `${provider.label} 测试失败：${result.message}`)
    } catch (failure) {
      notify(`${provider.label} 测试失败：${errorText(failure)}`)
    } finally {
      setTestingId(null)
    }
  }

  const saveSettings = async (): Promise<void> => {
    const monthlyBudget = Number(budgetDraft)
    await run((projectRoot) => window.personWorkbench.video.saveSettings({
      root: projectRoot,
      ffmpegPath: ffmpegDraft.trim(),
      monthlyBudget: Number.isFinite(monthlyBudget) ? monthlyBudget : settings.monthlyBudget,
    }))
  }

  const setDefault = (provider: VideoProviderSummary): void => {
    if (provider.capability === 'text') updateAssign({ script: provider.id })
    else updateAssign({ image: provider.id })
  }

  const renderRows = (items: VideoProviderSummary[], emptyHint: string, configureId: VideoProviderId): ReactElement => (
    items.length ? (
      <div className="m-provider-list">
        {items.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            selected={selected?.id === provider.id}
            busy={busy}
            testing={testingId === provider.id}
            onSelect={(item) => setSelectedId(item.id)}
            onTest={(item) => void testProvider(item)}
            onToggle={(item) => void toggleProvider(item)}
            onConfigure={(item) => { setSelectedId(item.id); setEditingId(item.id) }}
          />
        ))}
      </div>
    ) : (
      <div className="m-empty">
        <b>{emptyHint}</b>
        <button className="btn sm" type="button" onClick={() => setEditingId(configureId)}>添加模型</button>
      </div>
    )
  )

  return (
    <>
      <div className="stage models-stage">
        <section className="models-wrap" aria-label="模型与供应商">
          <div className="m-head">
            <div>
              <h2>模型与供应商</h2>
              <p>本地模型运行在本机；云端模型按量或按 Token Plan Credits 计费。密钥会经系统安全存储加密。</p>
            </div>
            <div className="m-head-summary">
              <span><b>{localReady}</b> 个本地可用</span>
              <span className="sep" />
              <span><b>{cloudReady}</b> / {cloudProviders.length} 个云端已配置</span>
            </div>
          </div>

          <div className="m-stats">
            <div className="m-stat">
              <span className="m-stat-label">本地模型</span>
              <div className="m-stat-value">{localReady}<small>个可用</small></div>
              <span className="m-stat-note">本机运行，不消耗 API 费用</span>
            </div>
            <div className="m-stat">
              <span className="m-stat-label">云端模型</span>
              <div className="m-stat-value">{cloudReady}<small>/ {cloudProviders.length} 已配置</small></div>
              <span className="m-stat-note">按量或 Credits 计费</span>
            </div>
            <div className="m-stat">
              <span className="m-stat-label">默认路由</span>
              <div className="m-stat-value">{ROUTE_LABELS[project.routePolicy]}</div>
              <span className="m-stat-note">{project.fallbackOnFailure ? '失败时可降级云端' : '失败不自动降级'}</span>
            </div>
            <div className="m-stat">
              <span className="m-stat-label">本月云费用</span>
              <div className="m-stat-value">¥{settings.monthlyCost.toFixed(2)}<small>/ ¥{settings.monthlyBudget}</small></div>
              <span className="m-stat-note">Credits 消耗以厂商控制台为准</span>
            </div>
          </div>

          {comfyDiscovery?.installed && comfyDiscovery.suggestedModel ? (
            <div className="m-notice">
              <span className={`m-notice-dot ${providers.find((item) => item.id === 'comfyui')?.lastTest?.ok ? 'ok' : 'info'}`} />
              <div className="m-notice-main">
                <b>已识别本机 ComfyUI · Pony 本地动漫生成</b>
                <small>
                  {comfyDiscovery.rootDir} · {comfyDiscovery.suggestedModel} · 低显存 {comfyDiscovery.steps} 步 / {comfyDiscovery.width}×{comfyDiscovery.height}
                  （8GB 显存 / 16GB 内存可用）；生成前请先启动 ComfyUI（start_comfyui.bat，端口 8188）
                </small>
              </div>
              <div className="m-notice-actions">
                {project.assignments.image === 'comfyui' ? (
                  <span className="tag ok">当前画面模型</span>
                ) : (
                  <button className="btn sm primary" type="button" disabled={busy} onClick={() => void attachComfy()}>设为画面模型</button>
                )}
                <button className="btn sm ghost" type="button" disabled={discovering} onClick={() => void refreshDiscovery()}>
                  {discovering ? '检测中…' : '重新检测'}
                </button>
              </div>
            </div>
          ) : comfyDiscovery ? (
            <div className="m-notice is-muted">
              <span className="m-notice-dot off" />
              <div className="m-notice-main">
                <b>未找到本机 ComfyUI</b>
                <small>可设置 PERSON_WORKBENCH_COMFYUI_DIR，或在下方 ComfyUI 行点击「配置」手动填写地址与工作流。</small>
              </div>
            </div>
          ) : null}

          <header className="m-section-head">
            <div><b>本地模型</b><span>本机运行，素材不出本机；占用显存与电费，不产生 API 费用</span></div>
            <span className="m-section-count">{localProviders.length} 个</span>
          </header>
          {renderRows(localProviders, '还没有可用的本地模型', 'comfyui')}

          <header className="m-section-head">
            <div><b>云端模型</b><span>按量或按 Token Plan Credits 计费；调用前会提示将素材上传到对应云厂商</span></div>
            <span className="m-section-count">{cloudProviders.length} 个</span>
          </header>
          {renderRows(cloudProviders, '还没有配置云端模型', 'jimeng')}

          <ModelAssignment
            project={project}
            providers={providers}
            settings={settings}
            busy={busy}
            onAssign={updateAssign}
            onPatch={updatePatch}
          />
          <ExportSettings
            ffmpegDraft={ffmpegDraft}
            budgetDraft={budgetDraft}
            settings={settings}
            busy={busy}
            onFfmpegDraft={setFfmpegDraft}
            onBudgetDraft={setBudgetDraft}
            onSave={() => void saveSettings()}
          />
        </section>

        <ModelInspector
          provider={selected}
          busy={busy}
          testing={selected ? testingId === selected.id : false}
          isDefault={selectedIsDefault}
          onTest={(item) => void testProvider(item)}
          onEdit={(item) => { setSelectedId(item.id); setEditingId(item.id) }}
          onSetDefault={setDefault}
        />
      </div>

      {editing ? (
        <ProviderDialog
          key={editing.id}
          root={root}
          provider={editing}
          busy={busy}
          run={run}
          onClose={() => setEditingId(null)}
        />
      ) : null}
    </>
  )
}
