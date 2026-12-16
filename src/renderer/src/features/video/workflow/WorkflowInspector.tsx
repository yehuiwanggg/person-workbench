import type { ReactElement } from 'react'
import { VIDEO_MUSIC_MOODS, shotVoiceStale } from '../../../../../shared/video'
import type {
  VideoProject,
  VideoProviderId,
  VideoProviderSummary,
  VideoMusicMood,
  VideoRuntimeSettings,
  VideoShot,
  VideoVoiceOption,
  VideoWorkbenchTab,
} from '../../../../../shared/video'
import { formatDuration, providerIsReady, providerKind, voiceLabel, voiceRateLabel } from '../video-ui'
import type { WorkflowNodeKey, WorkflowNodeStatus } from './workflow-layout'

interface WorkflowInspectorProps {
  selected: WorkflowNodeKey
  status: WorkflowNodeStatus
  project: VideoProject
  shots: VideoShot[]
  providers: VideoProviderSummary[]
  settings: VideoRuntimeSettings
  /** 上次导出的成片是否已经不在导出目录里。 */
  exportMissing: boolean
  /** 导出后分镜又改过，成片不是最新内容。 */
  exportStale: boolean
  /** 配乐的本地可播地址；没有配乐时为 null。 */
  musicUrl: string | null
  busy: boolean
  topicDraft: string
  styleDraft: string
  durationDraft: string
  aspectDraft: string
  imageProvider: VideoProviderSummary | undefined
  onTopicDraft: (value: string) => void
  onStyleDraft: (value: string) => void
  onDurationDraft: (value: string) => void
  onAspectDraft: (value: string) => void
  onSaveParameters: () => void
  onGenerateStoryboard: () => void
  onGenerateShots: () => void
  onGenerateSubtitles: () => void
  onToggleSubtitles: () => void
  onGenerateVoice: () => void
  /** 本地配音音色列表（Windows SAPI）。 */
  voices: VideoVoiceOption[]
  onVoiceChange: (name: string | null) => void
  onVoiceRate: (rate: number) => void
  onGenerateMusic: () => void
  onMusicVolume: (value: number) => void
  onMusicMood: (mood: VideoMusicMood) => void
  onSubtitleStyle: (patch: {
    subtitleFontSize?: number
    subtitleMargin?: number
    subtitleOutline?: boolean
    subtitlePosition?: 'bottom' | 'top'
    subtitleAlign?: 'left' | 'center' | 'right'
  }) => void
  onClearMusic: () => void
  onAssignProvider: (kind: 'script' | 'image', id: VideoProviderId) => void
  onTab: (tab: VideoWorkbenchTab) => void
}

export function WorkflowInspector(props: WorkflowInspectorProps): ReactElement {
  const {
    selected, status, project, shots, providers, settings, exportMissing, exportStale, musicUrl, busy,
    topicDraft, styleDraft, durationDraft, aspectDraft, imageProvider,
    onTopicDraft, onStyleDraft, onDurationDraft, onAspectDraft,
    onSaveParameters, onGenerateStoryboard, onGenerateShots, onAssignProvider, onTab,
    onGenerateSubtitles,
    onToggleSubtitles,
    onGenerateVoice,
    onGenerateMusic,
    onMusicVolume,
    onMusicMood,
    onSubtitleStyle,
    onClearMusic,
    voices,
    onVoiceChange,
    onVoiceRate,
  } = props
  const scriptProviders = providers.filter((item) => item.capability === 'text')
  const videoProviders = providers.filter((item) => item.capability === 'video')
  const scriptProvider = providers.find((item) => item.id === project.assignments.script)
  const running = shots.filter((shot) => shot.status === 'running' || shot.status === 'queued')
  const done = shots.filter((shot) => shot.status === 'done')
  const failed = shots.filter((shot) => shot.status === 'error')
  const localCount = shots.filter((shot) => providerKind(shot.provider) === 'local').length
  const voicedCount = shots.filter((shot) => shot.voiceFile !== null).length
  const voiceTotal = shots.reduce((sum, shot) => sum + (shot.voiceDurationSec || 0), 0)
  // 音色/语速改过以后，旧配音和新配音混在一条成片里最难受：这里数出来提醒重配。
  const staleVoiceCount = shots.filter((shot) => shotVoiceStale(shot, project)).length

  return (
    <aside className="inspector wf-inspector" aria-label="节点属性">
      <div className="ins-head"><span>节点属性</span><span className="grow" /><span className="mono">{selected}</span></div>
      <div className="ins-body">
        <div className="ins-title"><b>{selected}</b><span className="tag info">{status.badge}</span></div>
        {selected === '主题与脚本' ? (
          <>
            <div className="ins-sec">
              <div className="frow"><span className="flabel">主题</span><div className="fctrl"><textarea className="finput prompt-edit" rows={3} value={topicDraft} onChange={(event) => onTopicDraft(event.target.value)} aria-label="项目主题" /></div></div>
              <div className="frow"><span className="flabel">风格</span><div className="fctrl"><input className="finput" value={styleDraft} onChange={(event) => onStyleDraft(event.target.value)} aria-label="画面风格" /></div></div>
              <div className="frow"><span className="flabel">时长</span><div className="fctrl"><input className="finput mono" value={durationDraft} onChange={(event) => onDurationDraft(event.target.value)} aria-label="目标时长（秒）" inputMode="decimal" /></div></div>
              <div className="frow"><span className="flabel">画幅</span><div className="fctrl"><select className="select" value={aspectDraft} onChange={(event) => onAspectDraft(event.target.value)}><option value="16:9">16:9</option><option value="9:16">9:16</option><option value="1:1">1:1</option></select></div></div>
              <div className="frow"><span className="flabel">项目</span><div className="fctrl"><div className="fbox">{project.name}</div></div></div>
            </div>
            <div className="ins-sec">
              <div className="ins-sec-h"><span>生成设置</span><span className="grow" /><span className="more">输入节点</span></div>
              <div className="ins-tip">主题、风格、时长和画幅修改后，点击下方「生成分镜」才会写入项目并生效。</div>
            </div>
          </>
        ) : null}

        {selected === '剧本拆解' || selected === '分镜设计' ? (
          <>
            <div className="ins-sec">
              <div className="frow">
                <span className="flabel">拆解模型</span>
                <div className="fctrl">
                  <select className="select" value={project.assignments.script} disabled={busy} onChange={(event) => onAssignProvider('script', event.target.value as VideoProviderId)} aria-label="剧本拆解模型">
                    {scriptProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.kind === 'local' ? '本地' : '云'} · {provider.label}{providerIsReady(provider) ? '' : '（未就绪）'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="frow"><span className="flabel">当前状态</span><div className="fctrl"><div className="fbox">{shots.length ? `已生成 ${shots.length} 镜，共 ${formatDuration(shots.reduce((sum, shot) => sum + shot.durationSec, 0))}` : '尚未生成分镜；先保存主题并生成分镜'}</div></div></div>
              <div className="frow"><span className="flabel">说明</span><div className="fctrl"><div className="fbox">{scriptProvider?.id === 'ollama' ? '调用 Ollama 生成 JSON 分镜；失败自动回退本地模板。' : '使用内置本地模板生成分镜，不依赖外部模型。'}</div></div></div>
            </div>
            <div className="ins-sec">
              <div className="ins-sec-h"><span>成本</span><span className="grow" /><span className="more">本机生成</span></div>
              <div className="cost-box"><div className="big">¥0.00<small>无额外费用</small></div><div className="sub">本地文本模型不产生 API 费用；云模型计费后续接入</div></div>
            </div>
          </>
        ) : null}

        {selected === '画面生成' ? (
          <>
            <div className="ins-sec">
              <div className="frow">
                <span className="flabel">画面模型</span>
                <div className="fctrl">
                  <select className="select" value={project.assignments.image} disabled={busy} onChange={(event) => onAssignProvider('image', event.target.value as VideoProviderId)} aria-label="画面生成模型">
                    {videoProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.kind === 'local' ? '本地' : '云'} · {provider.label}{providerIsReady(provider) ? '' : '（未就绪）'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="frow"><span className="flabel">镜头状态</span><div className="fctrl"><div className="source-tags"><span className="source-tag local">本地 {localCount} 镜</span><span className="source-tag cloud">云 {shots.length - localCount} 镜</span><span className="faint">{done.length} 完成 · {running.length} 进行中 · {failed.length} 失败</span></div></div></div>
              <div className="frow"><span className="flabel">模型状态</span><div className="fctrl"><div className={`fbox${imageProvider && !providerIsReady(imageProvider) ? ' warn' : ''}`}>{imageProvider ? (providerIsReady(imageProvider) ? `${imageProvider.label} 已就绪` : `${imageProvider.label} 尚未启用或缺少密钥，请到「模型」页配置`) : '未选择'}</div></div></div>
              <div className="frow"><span className="flabel">生成说明</span><div className="fctrl"><div className="fbox">按镜头提交队列；失败可单镜重试，锁定镜头不参与批量生成。</div></div></div>
            </div>
            <div className="ins-sec">
              <div className="ins-sec-h"><span>成本与耗时</span><span className="grow" /><span className="more">按当前镜头估算</span></div>
              <div className="cost-box"><div className="big">¥{shots.reduce((sum, shot) => sum + shot.costEstimate, 0).toFixed(2)}<small>预估</small></div><div className="sub">共 {shots.length} 镜 · 目标 {formatDuration(project.targetDuration)}；实际以厂商账单为准</div></div>
            </div>
          </>
        ) : null}

        {selected === '配音生成' ? (
          <div className="ins-sec">
            <div className="kv"><span>配音来源</span><b>本地 TTS · 分镜旁白</b></div>
            <div className="kv"><span>已配音</span><b className="mono">{voicedCount} / {shots.length}</b></div>
            <div className="kv"><span>总时长</span><b className="mono">{voiceTotal.toFixed(1)}s</b></div>
            <div className="frow">
              <span className="flabel">音色</span>
              <div className="fctrl">
                <select
                  className="select"
                  value={project.voiceName ?? ''}
                  disabled={busy}
                  onChange={(event) => onVoiceChange(event.target.value || null)}
                >
                  <option value="">自动（中文语音）</option>
                  {voices.map((voice) => (
                    <option key={voice.name} value={voice.name}>
                      {voiceLabel(voice)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="frow">
              <span className="flabel">语速</span>
              <div className="fctrl">
                <input
                  type="range"
                  min={-5}
                  max={5}
                  step={1}
                  value={project.voiceRate}
                  disabled={busy}
                  onChange={(event) => onVoiceRate(Number(event.target.value))}
                />
                <span className="mono">{voiceRateLabel(project.voiceRate)}</span>
              </div>
            </div>
            <div className="fbox ins-gap">用 Windows 自带的语音合成朗读每镜旁白，不联网、不花钱；导出时按镜头时长对齐合成音轨。</div>
            {staleVoiceCount ? (
              <div className="fbox ins-gap voice-stale">
                有 {staleVoiceCount} 镜还是用旧的音色/语速配的，建议重新点一次「生成配音」，否则成片里会混着两种声音。
              </div>
            ) : null}
            <div className="fhint">旁白超出镜头时长会被截断，导出提示里会标出镜号。</div>
          </div>
        ) : null}

        {selected === '音乐生成' ? (
          <div className="ins-sec">
            <div className="kv"><span>配乐来源</span><b>本地合成（{project.musicFile ? '已生成' : '未生成'}）</b></div>
            <div className="frow">
              <span className="flabel">情绪</span>
              <div className="fctrl">
                <select
                  className="select"
                  value={project.musicMood}
                  disabled={busy}
                  onChange={(event) => {
                    const next = VIDEO_MUSIC_MOODS.find((mood) => mood.id === event.target.value)
                    if (next) onMusicMood(next.id)
                  }}
                  aria-label="配乐情绪"
                >
                  {VIDEO_MUSIC_MOODS.map((mood) => (
                    <option key={mood.id} value={mood.id}>{mood.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="fhint">{VIDEO_MUSIC_MOODS.find((mood) => mood.id === project.musicMood)?.hint ?? ''}</div>
            <div className="frow">
              <span className="flabel">音量</span>
              <div className="fctrl">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(project.musicVolume * 100)}
                  disabled={busy || !project.musicFile}
                  onChange={(event) => onMusicVolume(Number(event.target.value) / 100)}
                  aria-label="配乐音量"
                />
                <span className="mono">{Math.round(project.musicVolume * 100)}%</span>
              </div>
            </div>
            <div className="fbox ins-gap">导出时配乐和旁白混成一条音轨，配乐按这里的音量压低，不会盖住配音。</div>
            {musicUrl ? <audio className="voice-preview" controls src={musicUrl} /> : null}
            <div className="fhint">本地合成用的是几个正弦音叠成的底噪音乐，接真 Provider 前的占位。</div>
          </div>
        ) : null}

        {selected === '字幕生成' ? (
          <div className="ins-sec">
            <div className="kv"><span>字幕来源</span><b>分镜字幕 / 旁白</b></div>
            <div className="kv"><span>已就绪</span><b className="mono">{shots.filter((shot) => (shot.subtitle || shot.narration).trim() !== '').length} / {shots.length}</b></div>
            <div className="kv"><span>烧进成片</span><b>{project.subtitles ? '开' : '关'}</b></div>
            <div className="frow">
              <span className="flabel">字号</span>
              <div className="fctrl">
                <input
                  type="range"
                  min={12}
                  max={34}
                  step={1}
                  value={project.subtitleFontSize}
                  disabled={busy || !project.subtitles}
                  onChange={(event) => onSubtitleStyle({ subtitleFontSize: Number(event.target.value) })}
                  aria-label="字幕字号"
                />
                <span className="mono">{project.subtitleFontSize}</span>
              </div>
            </div>
            <div className="frow">
              <span className="flabel">底边距</span>
              <div className="fctrl">
                <input
                  type="range"
                  min={0}
                  max={80}
                  step={4}
                  value={project.subtitleMargin}
                  disabled={busy || !project.subtitles}
                  onChange={(event) => onSubtitleStyle({ subtitleMargin: Number(event.target.value) })}
                  aria-label="字幕底边距"
                />
                <span className="mono">{project.subtitleMargin}</span>
              </div>
            </div>
            <div className="frow">
              <span className="flabel">描边</span>
              <div className="fctrl">
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={project.subtitleOutline}
                    disabled={busy || !project.subtitles}
                    onChange={(event) => onSubtitleStyle({ subtitleOutline: event.target.checked })}
                    aria-label="字幕描边"
                  />
                  <span>{project.subtitleOutline ? '开' : '关'}</span>
                </label>
              </div>
            </div>
            <div className="frow">
              <span className="flabel">位置</span>
              <div className="fctrl">
                <select
                  className="select"
                  value={project.subtitlePosition}
                  disabled={busy || !project.subtitles}
                  onChange={(event) => {
                    const next = event.target.value === 'top' ? 'top' : 'bottom'
                    onSubtitleStyle({ subtitlePosition: next })
                  }}
                  aria-label="字幕位置"
                >
                  <option value="bottom">底部</option>
                  <option value="top">顶部</option>
                </select>
                <select
                  className="select"
                  value={project.subtitleAlign}
                  disabled={busy || !project.subtitles}
                  onChange={(event) => {
                    const value = event.target.value
                    if (value === 'left' || value === 'center' || value === 'right') {
                      onSubtitleStyle({ subtitleAlign: value })
                    }
                  }}
                  aria-label="字幕对齐"
                >
                  <option value="left">左对齐</option>
                  <option value="center">居中</option>
                  <option value="right">右对齐</option>
                </select>
              </div>
            </div>
            <div className="fbox ins-gap">{project.subtitles ? '导出时会用 FFmpeg 把字幕烧进画面，同时在导出目录留一份 .srt。' : '当前只在导出目录写一份 .srt；需要烧进画面时打开下方开关。'}</div>
            <div className="fhint">字幕按镜头顺序和时长排列，和成片的时间轴一致。</div>
          </div>
        ) : null}

        {selected === '合成剪辑' ? (
          <div className="ins-sec">
            <div className="kv"><span>FFmpeg</span><b>{settings.ffmpegAvailable ? '已就绪' : '未找到'}</b></div>
            <div className="kv"><span>输出规格</span><b className="mono">{project.resolution} · {project.fps}fps</b></div>
            <div className="fbox ins-gap">{settings.ffmpegAvailable ? `路径：${settings.ffmpegResolved ?? 'PATH'}` : '请到「模型」页填写 ffmpeg.exe 路径，或安装 FFmpeg 后刷新。'}</div>
            <div className="fhint">当前导出按镜头顺序拼接视频轨；配音、字幕、音乐轨道后续接入。</div>
          </div>
        ) : null}

        {selected === '成片导出' ? (
          <div className="ins-sec">
            <div className="kv"><span>导出状态</span><b>{project.exportFile ? (exportMissing ? '文件已丢失' : '已导出') : '尚未导出'}</b></div>
            <div className="kv"><span>输出文件</span><b className="mono">{project.exportFile ?? '—'}</b></div>
            <div className="fbox ins-gap">
              {exportMissing
                ? '记录里的成片已经不在导出目录（被移动或删除），到「成片」页重新导出一次。'
                : exportStale
                  ? '导出之后分镜又改过，这条成片不是最新内容，建议重新导出。'
                : '在「成片」页检查镜头就绪情况、选择导出目录并导出 MP4。'}
            </div>
          </div>
        ) : null}
      </div>
      <div className="ins-foot">
        {selected === '主题与脚本' ? (
          <>
            <button className="btn sm" type="button" disabled={busy} onClick={onSaveParameters}>保存参数</button>
            <button className="btn sm primary" type="button" disabled={busy || !topicDraft.trim()} onClick={onGenerateStoryboard}>{shots.length ? '重新生成分镜' : '生成分镜'}</button>
          </>
        ) : null}
        {selected === '剧本拆解' ? (
          <>
            <button className="btn sm ghost" type="button" onClick={() => onTab('models')}>去模型页</button>
            <button className="btn sm primary" type="button" disabled={busy || !topicDraft.trim()} onClick={onGenerateStoryboard}>{shots.length ? '重新生成分镜' : '生成分镜'}</button>
          </>
        ) : null}
        {selected === '分镜设计' ? (
          <>
            <button className="btn sm" type="button" onClick={() => onTab('storyboard')} disabled={!shots.length}>打开分镜板</button>
            <button className="btn sm primary" type="button" disabled={busy || !topicDraft.trim()} onClick={onGenerateStoryboard}>{shots.length ? '重新生成分镜' : '生成分镜'}</button>
          </>
        ) : null}
        {selected === '画面生成' ? (
          <>
            <button className="btn sm ghost" type="button" onClick={() => onTab('models')}>去模型页</button>
            <button className="btn sm primary" type="button" disabled={busy || !shots.length} onClick={onGenerateShots}>生成待生成镜头</button>
          </>
        ) : null}
        {selected === '合成剪辑' || selected === '成片导出' ? (
          <button className="btn sm primary" type="button" onClick={() => onTab('timeline')}>打开成片页</button>
        ) : null}
        {selected === '字幕生成' ? (
          <>
            <button
              className="btn sm"
              type="button"
              disabled={busy || !shots.length}
              onClick={onToggleSubtitles}
            >
              {project.subtitles ? '关闭烧录' : '烧进成片'}
            </button>
            <button className="btn sm primary" type="button" disabled={busy || !shots.length} onClick={onGenerateSubtitles}>整理字幕</button>
          </>
        ) : null}
        {selected === '配音生成' ? (
          <>
            <button className="btn sm" type="button" onClick={() => onTab('models')}>查看模型分配</button>
            <button className="btn sm primary" type="button" disabled={busy || !shots.length} onClick={onGenerateVoice}>生成配音</button>
          </>
        ) : null}
        {selected === '音乐生成' ? (
          <>
            {project.musicFile ? (
              <button className="btn sm ghost" type="button" disabled={busy} onClick={onClearMusic}>移除配乐</button>
            ) : null}
            <button className="btn sm primary" type="button" disabled={busy} onClick={onGenerateMusic}>
              {project.musicFile ? '重新生成' : '生成配乐'}
            </button>
          </>
        ) : null}
      </div>
    </aside>
  )
}
