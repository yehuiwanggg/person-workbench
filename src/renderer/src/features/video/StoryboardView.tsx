import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoProviderId, VideoShot } from '../../../../shared/video'
import { moveShotOrder } from '../../../../shared/video'
import {
  providerIsReady,
  providerKind,
  shotSourceLabel,
  shotStatusClass,
  shotStatusLabel,
} from './video-ui'
import type { VideoViewProps } from './view-props'

type StatusFilter = 'all' | 'done' | 'active' | 'idle' | 'error'
type SourceFilter = 'all' | 'local' | 'cloud'

function padNo(value: number): string {
  return String(value).padStart(2, '0')
}

export function StoryboardView({ state, busy, run, onTab, onHandoff }: VideoViewProps): ReactElement {
  const { shots, providers, project } = state
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [batchProvider, setBatchProvider] = useState<VideoProviderId>(project.assignments.image)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [titleDraft, setTitleDraft] = useState('')
  const [promptDraft, setPromptDraft] = useState('')
  const [narrationDraft, setNarrationDraft] = useState('')
  const [durationDraft, setDurationDraft] = useState('')

  const videoProviders = providers.filter((item) => item.capability === 'video')
  const selectedShot = shots.find((shot) => shot.id === selectedId) ?? null
  const previewShot = shots.find((shot) => shot.id === previewId) ?? null

  useEffect(() => {
    if (!shots.length) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !shots.some((shot) => shot.id === selectedId)) {
      setSelectedId(shots[0].id)
    }
  }, [shots, selectedId])

  useEffect(() => {
    setChecked((current) => {
      const next = new Set<string>()
      for (const id of current) if (shots.some((shot) => shot.id === id)) next.add(id)
      return next.size === current.size ? current : next
    })
  }, [shots])

  useEffect(() => {
    if (!selectedShot) {
      setTitleDraft('')
      setPromptDraft('')
      setNarrationDraft('')
      setDurationDraft('')
      return
    }
    setTitleDraft(selectedShot.title)
    setPromptDraft(selectedShot.prompt)
    setNarrationDraft(selectedShot.narration)
    setDurationDraft(String(selectedShot.durationSec))
    // 只在选中镜头或该镜头被服务端更新时重置草稿；刷新整份项目状态不应覆盖用户正在输入的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedShot?.id, selectedShot?.updatedAt])

  useEffect(() => {
    if (!previewShot) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreviewId(null)
      else if (event.key === 'ArrowLeft') stepPreview(-1)
      else if (event.key === 'ArrowRight') stepPreview(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const visibleShots = useMemo(() => shots.filter((shot) => {
    const statusMatch = statusFilter === 'all'
      || (statusFilter === 'active' ? shot.status === 'running' || shot.status === 'queued' : shot.status === statusFilter)
    const cloud = providerKind(shot.provider) === 'cloud'
    const sourceMatch = sourceFilter === 'all' || (sourceFilter === 'local' ? !cloud : cloud)
    return statusMatch && sourceMatch
  }), [shots, statusFilter, sourceFilter])

  const counts = useMemo(() => ({
    all: shots.length,
    done: shots.filter((shot) => shot.status === 'done').length,
    active: shots.filter((shot) => shot.status === 'running' || shot.status === 'queued').length,
    idle: shots.filter((shot) => shot.status === 'idle').length,
    error: shots.filter((shot) => shot.status === 'error').length,
  }), [shots])

  const dirty = Boolean(selectedShot && (
    titleDraft !== selectedShot.title
    || promptDraft !== selectedShot.prompt
    || narrationDraft !== selectedShot.narration
    || Math.abs((Number(durationDraft) || 0) - selectedShot.durationSec) > 0.001
  ))

  const patchShot = async (id: string, patch: Parameters<typeof window.personWorkbench.video.updateShots>[0]['patches'][number]['patch']): Promise<boolean> => {
    const result = await run((projectRoot) => window.personWorkbench.video.updateShots({
      root: projectRoot,
      patches: [{ id, patch }],
    }))
    return Boolean(result)
  }

  const saveSelected = async (): Promise<void> => {
    if (!selectedShot || !dirty) return
    const duration = Number(durationDraft)
    await patchShot(selectedShot.id, {
      title: titleDraft,
      prompt: promptDraft,
      narration: narrationDraft,
      durationSec: Number.isFinite(duration) ? duration : selectedShot.durationSec,
    })
  }

  const regenerateShot = async (shot: VideoShot): Promise<void> => {
    if (shot.locked) return
    await run((projectRoot) => window.personWorkbench.video.generateShots({
      root: projectRoot,
      shotIds: [shot.id],
    }))
  }

  /** 上移/下移一镜：先算好新顺序再整体提交，避免多次请求把顺序弄乱。 */
  const moveShot = async (shot: VideoShot, direction: 'up' | 'down'): Promise<void> => {
    const ids = shots.map((item) => item.id)
    const next = moveShotOrder(ids, shot.id, direction)
    if (next.every((id, index) => id === ids[index])) return
    await run((projectRoot) => window.personWorkbench.video.reorderShots({ root: projectRoot, shotIds: next }))
  }

  const toggleChecked = (id: string): void => {
    setChecked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAllVisible = (): void => {
    setChecked((current) => {
      const next = new Set(current)
      visibleShots.forEach((shot) => next.add(shot.id))
      return next
    })
  }

  const applyBatchModel = async (): Promise<void> => {
    const ids = Array.from(checked)
    if (!ids.length) return
    const provider = providers.find((item) => item.id === batchProvider)
    const model = batchProvider === 'mock' ? 'mock' : provider?.model ?? batchProvider
    const result = await run((projectRoot) => window.personWorkbench.video.updateShots({
      root: projectRoot,
      patches: ids.map((id) => ({ id, patch: { provider: batchProvider, model } })),
    }))
    if (result) setChecked(new Set())
  }

  const generateChecked = async (): Promise<void> => {
    const ids = Array.from(checked)
    if (!ids.length) return
    const result = await run((projectRoot) => window.personWorkbench.video.generateShots({
      root: projectRoot,
      shotIds: ids,
    }))
    if (result) setChecked(new Set())
  }

  const selectProvider = async (providerId: VideoProviderId): Promise<void> => {
    if (!selectedShot) return
    const provider = providers.find((item) => item.id === providerId)
    await patchShot(selectedShot.id, {
      provider: providerId,
      model: providerId === 'mock' ? 'mock' : provider?.model ?? providerId,
    })
  }

  const stepPreview = (delta: number): void => {
    if (!previewShot) return
    const list = visibleShots.length ? visibleShots : shots
    if (!list.length) return
    const index = list.findIndex((shot) => shot.id === previewShot.id)
    const next = list[(index + delta + list.length) % list.length]
    if (next) {
      setPreviewId(next.id)
      setSelectedId(next.id)
    }
  }

  const statusButtons: Array<{ key: StatusFilter; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'done', label: '已完成' },
    { key: 'active', label: '生成中' },
    { key: 'idle', label: '待生成' },
    { key: 'error', label: '失败' },
  ]

  const renderProviderName = (shot: VideoShot): string => {
    const provider = providers.find((item) => item.id === shot.provider)
    return provider ? provider.label : shot.provider
  }

  return (
    <>
      <div className="sb-toolbar" role="toolbar" aria-label="分镜筛选">
        <div className="seg" role="group" aria-label="按状态筛选">
          {statusButtons.map((item) => (
            <button
              key={item.key}
              className={statusFilter === item.key ? 'is-on' : ''}
              type="button"
              onClick={() => setStatusFilter(item.key)}
            >
              {item.label}<span className="n">{counts[item.key]}</span>
            </button>
          ))}
        </div>
        <select
          className="select sm"
          aria-label="按模型来源筛选"
          value={sourceFilter}
          onChange={(event) => setSourceFilter(event.target.value as SourceFilter)}
        >
          <option value="all">全部来源</option>
          <option value="local">本地模型</option>
          <option value="cloud">云模型</option>
        </select>
        <div className="grow" />
        <div className="seg" role="group" aria-label="视图">
          <button className={viewMode === 'grid' ? 'is-on' : ''} type="button" onClick={() => setViewMode('grid')}>分镜板</button>
          <button className={viewMode === 'list' ? 'is-on' : ''} type="button" onClick={() => setViewMode('list')}>列表</button>
        </div>
      </div>

      <div className="stage">
      <section className="sb-wrap" aria-label="分镜列表">
        {checked.size > 0 ? (
          <div className="batch-bar">
            <span>已选 <b>{checked.size}</b> 镜</span>
            <button className="btn sm" type="button" onClick={selectAllVisible}>全选当前</button>
            <select
              className="select sm"
              aria-label="批量切换模型"
              value={batchProvider}
              onChange={(event) => setBatchProvider(event.target.value as VideoProviderId)}
            >
              {videoProviders.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.kind === 'local' ? '本地' : '云'} · {provider.label}
                </option>
              ))}
            </select>
            <button className="btn sm" type="button" disabled={busy} onClick={() => void applyBatchModel()}>应用模型</button>
            <button className="btn sm" type="button" disabled={busy} onClick={() => void generateChecked()}>生成所选</button>
            <span className="grow" />
            <button className="btn sm ghost" type="button" onClick={() => setChecked(new Set())}>清空</button>
          </div>
        ) : null}

        {!shots.length ? (
          <div className="video-empty">
            <b>还没有分镜</b>
            <span>先到「工作流」填写主题并生成分镜，或者到「模板与任务」套用一个模板。</span>
            <button className="btn sm primary" type="button" onClick={() => onTab('workflow')}>去工作流</button>
          </div>
        ) : visibleShots.length === 0 ? (
          <div className="video-empty">
            <b>当前筛选下没有镜头</b>
            <span>调整状态或模型来源筛选，或者查看全部镜头。</span>
            <button className="btn sm" type="button" onClick={() => { setStatusFilter('all'); setSourceFilter('all') }}>查看全部</button>
          </div>
        ) : (
          <div className={`sb-grid${viewMode === 'list' ? ' is-list' : ''}`} id="sb-grid">
            {visibleShots.map((shot) => {
              const cloud = providerKind(shot.provider) === 'cloud'
              const statusClass = shotStatusClass(shot.status)
              const percent = Math.round((shot.progress || 0) * 100)
              const thumbUrl = shot.previewUrl ?? (shot.assetKind === 'image' ? shot.assetUrl : null)
              return (
                <article
                  key={shot.id}
                  className={`shot${selectedId === shot.id ? ' is-sel' : ''}`}
                  tabIndex={0}
                  data-no={padNo(shot.index)}
                  onClick={() => setSelectedId(shot.id)}
                  onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(shot.id) } }}
                >
                  <div
                    className="shot-thumb"
                    title={thumbUrl ? '点击查看大图' : undefined}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, input, label')) return
                      setSelectedId(shot.id)
                      if (thumbUrl || shot.assetUrl) setPreviewId(shot.id)
                    }}
                  >
                    {thumbUrl ? <img src={thumbUrl} alt={`${shot.title} 预览`} /> : <div className="shot-thumb-fallback"><span>{padNo(shot.index)}</span></div>}
                    <span className="shot-no">{padNo(shot.index)}</span>
                    <span className={`shot-state ${statusClass}`}><i />{shotStatusLabel(shot.status)}</span>
                    <span className="shot-dur">{shot.durationSec}s</span>
                    {shot.status === 'running' || shot.status === 'queued' ? (
                      <div className="gen-mask">
                        <span className="pct">{shot.status === 'queued' ? '排队中' : `生成中 ${percent}%`}</span>
                        <span className="gen-bar"><i style={{ width: `${shot.status === 'queued' ? 6 : Math.max(8, percent)}%` }} /></span>
                        <span className="sub">{renderProviderName(shot)} · {shot.status === 'queued' ? '等待队列' : '正在生成'}</span>
                      </div>
                    ) : null}
                    {shot.status === 'error' ? (
                      <div className="err-mask">
                        <span className="t">生成失败</span>
                        <span className="s">{shot.error?.slice(0, 80) || '请查看详情或重试'}</span>
                        <button
                          className="btn sm"
                          type="button"
                          disabled={busy || shot.locked}
                          onClick={(event) => { event.stopPropagation(); void regenerateShot(shot) }}
                        >
                          重试
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div className="shot-body">
                    <div className="shot-line"><b>{shot.title}</b><span className="shot-cam">{shot.shotSize} · {shot.cameraMove}</span></div>
                    <p className="shot-prompt">{shot.prompt}</p>
                    <div className="shot-foot">
                      <label className="shot-check" title="选择镜头用于批量操作" onClick={(event) => event.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked.has(shot.id)}
                          onChange={() => toggleChecked(shot.id)}
                          aria-label={`选择镜头 ${padNo(shot.index)}`}
                        />
                      </label>
                      <span className={`model-chip ${cloud ? 'cloud' : 'local'}`}>{shotSourceLabel(shot.provider)} · {shot.model}</span>
                      {/* 本地/演示生成没有花费，写「¥0.00」只是噪音。 */}
                      {shot.costEstimate > 0 ? <span className="shot-cost">¥{shot.costEstimate.toFixed(2)}</span> : null}
                      <div className="shot-move">
                        <button
                          className="shot-re"
                          type="button"
                          aria-label={`上移 ${padNo(shot.index)}`}
                          disabled={busy || shot.index <= 1}
                          title="上移"
                          onClick={(event) => { event.stopPropagation(); void moveShot(shot, 'up') }}
                        >
                          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 12V4" /><path d="m4 8 4-4 4 4" /></svg>
                        </button>
                        <button
                          className="shot-re"
                          type="button"
                          aria-label={`下移 ${padNo(shot.index)}`}
                          disabled={busy || shot.index >= shots.length}
                          title="下移"
                          onClick={(event) => { event.stopPropagation(); void moveShot(shot, 'down') }}
                        >
                          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4v8" /><path d="m4 8 4 4 4-4" /></svg>
                        </button>
                      </div>
                      <button
                        className="shot-re"
                        type="button"
                        aria-label={`重新生成 ${padNo(shot.index)}`}
                        disabled={busy || shot.locked}
                        title={shot.locked ? '镜头已锁定，解锁后可重新生成' : '重新生成'}
                        onClick={(event) => { event.stopPropagation(); void regenerateShot(shot) }}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M13 3v3h-3" /></svg>
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}

        <div className="sb-more">
          <span>共 <b>{shots.length}</b> 镜 · 显示 <b>{visibleShots.length}</b> 镜</span>
        </div>
      </section>

      <aside className="inspector" aria-label="镜头详情">
        <div className="ins-head"><span>镜头详情</span><span className="grow" /><span className="mono">{selectedShot ? `#${padNo(selectedShot.index)}` : '—'}</span></div>
        {selectedShot ? (
          <>
            <div className="ins-body">
              <div className="ins-preview">
                {selectedShot.assetKind === 'video' && selectedShot.assetUrl ? (
                  <video controls src={selectedShot.assetUrl} poster={selectedShot.previewUrl ?? undefined} />
                ) : (selectedShot.previewUrl ?? selectedShot.assetUrl) ? (
                  <img src={selectedShot.previewUrl ?? selectedShot.assetUrl ?? ''} alt={`${selectedShot.title} 预览`} />
                ) : (
                  <div className="ins-preview-fallback">
                    <span>{padNo(selectedShot.index)}</span>
                    <small>{shotStatusLabel(selectedShot.status)}</small>
                  </div>
                )}
              </div>
              <div className="ins-title"><b>{selectedShot.title}</b><span className={`tag ${shotStatusClass(selectedShot.status)}`}>{shotStatusLabel(selectedShot.status)}</span></div>
              <div className="ins-sec">
                <div className="kv"><span>时长</span><b className="mono">{selectedShot.durationSec}s</b></div>
                <div className="kv"><span>生成模型</span><b>{selectedShot.model}</b></div>
                <div className="kv"><span>模型来源</span><b>{shotSourceLabel(selectedShot.provider)} · {providerKind(selectedShot.provider) === 'cloud' ? '云端时长/积分计费' : '本机算力'}</b></div>
                <div className="kv"><span>预估成本</span><b className="mono">¥{selectedShot.costEstimate.toFixed(2)}</b></div>
                <div className="kv"><span>随机种子</span><b className="mono">{selectedShot.seed ?? '—'}</b></div>
                {selectedShot.error ? <div className="fbox err" style={{ marginTop: 6 }}>{selectedShot.error}</div> : null}
              </div>
              <div className="ins-sec">
                <div className="ins-sec-h"><span>切换生成模型</span><span className="grow" /><span className="more">本地 / 云</span></div>
                <select
                  className="select sm block"
                  value={selectedShot.provider}
                  disabled={busy}
                  onChange={(event) => void selectProvider(event.target.value as VideoProviderId)}
                  aria-label="切换生成模型"
                >
                  {videoProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.kind === 'local' ? '本地' : '云'} · {provider.label}{providerIsReady(provider) ? '' : '（未就绪）'}
                    </option>
                  ))}
                </select>
                {selectedShot.provider === 'comfyui' ? (
                  <div className="fhint">Pony 模型建议使用英文 Danbooru 标签（如 score_9, 1girl, silver hair, ...）；中文提示词也能生成，但细节可控性较弱。</div>
                ) : null}
                <div className="fhint">单镜覆盖只改当前镜头；批量路由可在工作流或模型页设置。未就绪的模型生成前请先到「模型」页配置。</div>
              </div>
              <div className="ins-sec">
                <div className="ins-sec-h">
                  <span>修改镜头</span>
                  <span className="grow" />
                  <button
                    className="btn sm ghost"
                    type="button"
                    onClick={() => { void onHandoff(`请修改视频工作台分镜 #${padNo(selectedShot.index)}「${selectedShot.title}」：${selectedShot.prompt}`) }}
                    title="把当前镜头上下文交给右侧 DSH"
                  >
                    交给 DSH
                  </button>
                </div>
                <div className="frow"><span className="flabel">标题</span><div className="fctrl"><input className="finput" value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} aria-label="镜头标题" /></div></div>
                <div className="frow"><span className="flabel">时长</span><div className="fctrl"><input className="finput mono" value={durationDraft} onChange={(event) => setDurationDraft(event.target.value)} aria-label="镜头时长（秒）" inputMode="decimal" /></div></div>
                <div className="frow" style={{ alignItems: 'flex-start' }}>
                  <span className="flabel">画面提示词</span>
                  <div className="fctrl"><textarea className="finput prompt-edit" rows={5} value={promptDraft} onChange={(event) => setPromptDraft(event.target.value)} aria-label="画面提示词" /></div>
                </div>
                <div className="frow" style={{ alignItems: 'flex-start' }}>
                  <span className="flabel">旁白</span>
                  <div className="fctrl"><textarea className="finput prompt-edit" rows={3} value={narrationDraft} onChange={(event) => setNarrationDraft(event.target.value)} aria-label="旁白" /></div>
                </div>
                <div className="fhint">修改后点「保存修改」写入分镜；之后重新生成才会使用新提示词。</div>
              </div>
            </div>
            <div className="ins-foot">
              <button className="btn sm primary" type="button" disabled={!dirty || busy} onClick={() => void saveSelected()}>保存修改</button>
              <button className="btn sm" type="button" disabled={busy || selectedShot.locked || selectedShot.status === 'running' || selectedShot.status === 'queued'} onClick={() => void regenerateShot(selectedShot)}>重新生成</button>
              <button className="btn sm ghost" type="button" disabled={busy} onClick={() => void patchShot(selectedShot.id, { locked: !selectedShot.locked })}>{selectedShot.locked ? '解锁' : '锁定'}</button>
            </div>
          </>
        ) : (
          <div className="ins-body"><div className="fhint">选择一个镜头查看详情。</div></div>
        )}
      </aside>
      </div>

      {previewShot ? (
        <div className="pw-modal sb-preview-modal" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setPreviewId(null) }}>
          <div className="pw-dialog preview-dialog" role="dialog" aria-modal="true" aria-label="镜头大图预览">
            <div className="pw-dialog-head">
              <b>{previewShot.title}</b>
              <span className="tag">#{padNo(previewShot.index)}</span>
              <span className="grow" />
              <button className="btn sm ghost" type="button" onClick={() => setPreviewId(null)} aria-label="关闭预览">✕</button>
            </div>
            <div className="preview-big">
              {previewShot.assetKind === 'video' && previewShot.assetUrl ? (
                <video controls src={previewShot.assetUrl} poster={previewShot.previewUrl ?? undefined} />
              ) : (previewShot.previewUrl ?? previewShot.assetUrl) ? (
                <img src={previewShot.previewUrl ?? previewShot.assetUrl ?? ''} alt={`${previewShot.title} 预览`} />
              ) : null}
            </div>
            <div className="preview-meta">
              <p>{previewShot.prompt}</p>
              <div className="preview-info">
                <span className={`model-chip ${providerKind(previewShot.provider) === 'cloud' ? 'cloud' : 'local'}`}>{shotSourceLabel(previewShot.provider)} · {renderProviderName(previewShot)}</span>
                <span className="shot-cost">¥{previewShot.costEstimate.toFixed(2)}</span>
                <span className="grow" />
                <button className="btn sm" type="button" onClick={() => stepPreview(-1)}>← 上一镜</button>
                <button className="btn sm" type="button" onClick={() => stepPreview(1)}>下一镜 →</button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
