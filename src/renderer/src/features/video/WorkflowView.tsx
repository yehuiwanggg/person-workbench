import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoMusicMood, VideoProviderId, VideoVoiceOption } from '../../../../shared/video'
import { formatDuration, providerKind } from './video-ui'
import type { VideoViewProps } from './view-props'
import { WorkflowCanvas } from './workflow/WorkflowCanvas'
import { WorkflowInspector } from './workflow/WorkflowInspector'
import { VideoOnboarding } from './VideoOnboarding'
import type { WorkflowNodeKey, WorkflowNodeStatus } from './workflow/workflow-layout'

export function WorkflowView({ state, busy, run, onTab }: VideoViewProps): ReactElement {
  const { project, shots, providers, settings } = state
  const [selected, setSelected] = useState<WorkflowNodeKey>('画面生成')
  const [topicDraft, setTopicDraft] = useState(project.topic)
  const [styleDraft, setStyleDraft] = useState(project.style)
  const [durationDraft, setDurationDraft] = useState(String(project.targetDuration))
  const [aspectDraft, setAspectDraft] = useState<string>(project.aspect)

  useEffect(() => {
    setTopicDraft(project.topic)
    setStyleDraft(project.style)
    setDurationDraft(String(project.targetDuration))
    setAspectDraft(project.aspect)
  }, [project.id, project.topic, project.style, project.targetDuration, project.aspect])

  const scriptProvider = providers.find((item) => item.id === project.assignments.script)
  const imageProvider = providers.find((item) => item.id === project.assignments.image)
  const running = shots.filter((shot) => shot.status === 'running' || shot.status === 'queued')
  const done = shots.filter((shot) => shot.status === 'done')
  const failed = shots.filter((shot) => shot.status === 'error')
  const localCount = shots.filter((shot) => providerKind(shot.provider) === 'local').length
  const cloudCount = shots.length - localCount
  const pictureCost = shots.reduce((sum, shot) => sum + shot.costEstimate, 0)
  const subtitleCount = shots.filter((shot) => (shot.subtitle || shot.narration).trim() !== '').length
  const voicedCount = shots.filter((shot) => shot.voiceFile !== null).length
  const totalDuration = shots.reduce((sum, shot) => sum + shot.durationSec, 0) || project.targetDuration

  const statuses = useMemo<Record<WorkflowNodeKey, WorkflowNodeStatus>>(() => ({
    '主题与脚本': {
      // 空项目时这一节点就是唯一的起点，徽标要直接说出来，而不是只写「输入」。
      dot: 'run', text: shots.length ? '已就绪' : '从这里开始', cost: '¥0.00',
      badge: shots.length ? '输入' : '第一步',
      sub: shots.length
        ? `${project.targetDuration}s · ${project.aspect} · ${project.style ? '已设置风格' : '未设置风格'}`
        : '写一句主题，生成第一版分镜',
    },
    '剧本拆解': {
      dot: shots.length ? 'run' : 'idle', text: shots.length ? '已完成' : '待运行', cost: '¥0.00',
      badge: scriptProvider ? `${scriptProvider.kind === 'local' ? '本地' : '云'} · ${scriptProvider.label.replace(/本地|云端/g, '').slice(0, 6)}` : '—',
      sub: '拆解主题为分镜脚本',
    },
    '分镜设计': {
      dot: shots.length ? 'run' : 'idle', text: shots.length ? '已完成' : '待运行', cost: '¥0.00',
      badge: `${shots.length} 镜`, sub: `${shots.length} 镜 · ${formatDuration(totalDuration)}`,
    },
    '画面生成': {
      dot: running.length ? 'start' : failed.length ? 'err' : shots.length && done.length === shots.length ? 'run' : 'idle',
      text: running.length ? `生成中 ${done.length}/${shots.length}` : failed.length ? `${failed.length} 镜失败` : done.length === shots.length && shots.length ? '已完成' : '待运行',
      cost: `¥${pictureCost.toFixed(2)}`, badge: imageProvider ? (imageProvider.kind === 'local' ? '本地' : '云') : '—',
      sub: `本地 ${localCount} · 云 ${cloudCount}`,
    },
    '配音生成': {
      dot: voicedCount ? 'run' : 'idle',
      text: voicedCount ? `${voicedCount} 镜` : '待运行',
      cost: '¥0.00',
      badge: '本地 TTS',
      sub: voicedCount ? `${voicedCount} / ${shots.length} 镜有配音` : '用系统语音朗读旁白',
    },
    '音乐生成': {
      dot: project.musicFile ? 'run' : 'idle',
      text: project.musicFile ? '已生成' : '待运行',
      cost: '¥0.00',
      badge: '本地合成',
      sub: project.musicFile ? `音量 ${Math.round(project.musicVolume * 100)}% · 导出时混入` : '合成一条与成片等长的背景音乐',
    },
    '字幕生成': {
      dot: subtitleCount ? 'run' : 'idle',
      text: subtitleCount ? `${subtitleCount} 条` : '待运行',
      cost: '¥0.00',
      badge: project.subtitles ? '烧进成片' : '仅 .srt',
      sub: subtitleCount ? `${subtitleCount} / ${shots.length} 镜有字幕` : '按分镜旁白整理字幕轨',
    },
    '合成剪辑': {
      dot: settings.ffmpegAvailable ? 'run' : 'err', text: settings.ffmpegAvailable ? '可用' : '未配置 FFmpeg',
      cost: '¥0.00', badge: '本地 FFmpeg', sub: `${project.resolution} · ${project.fps}fps`,
    },
    '成片导出': {
      dot: project.exportFile && !state.exportMissing ? 'run' : project.exportFile ? 'err' : 'idle',
      text: project.exportFile
        ? state.exportMissing ? '文件已丢失' : state.exportStale ? '需重新导出' : '已导出'
        : '待运行',
      cost: '¥0.00', badge: 'MP4', sub: `${project.resolution} · ${project.fps}fps`,
    },
  }), [done.length, failed.length, imageProvider, localCount, cloudCount, pictureCost, project.aspect, project.exportFile, project.fps, project.musicFile, project.musicVolume, project.resolution, project.style, project.targetDuration, running.length, scriptProvider, settings.ffmpegAvailable, shots.length, state.exportMissing, state.exportStale, totalDuration])

  const saveParameters = async (): Promise<void> => {
    const duration = Number(durationDraft)
    await run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: {
        topic: topicDraft,
        style: styleDraft,
        targetDuration: Number.isFinite(duration) ? duration : project.targetDuration,
        aspect: aspectDraft as typeof project.aspect,
      },
    }))
  }

  const generateStoryboard = async (): Promise<void> => {
    if (!topicDraft.trim()) return
    if (shots.length && !window.confirm('重新生成分镜会覆盖当前分镜表和已有生成状态（素材文件仍保留在磁盘），继续吗？')) return
    const duration = Number(durationDraft)
    const result = await run((projectRoot) => window.personWorkbench.video.generateStoryboard({
      root: projectRoot,
      topic: topicDraft,
      style: styleDraft,
      duration: Number.isFinite(duration) ? duration : project.targetDuration,
      aspect: aspectDraft as typeof project.aspect,
    }))
    if (result) onTab('storyboard')
  }

  const generateShots = async (): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.generateShots({ root: projectRoot }))
    if (result && shots.length) onTab('storyboard')
  }

  const generateSubtitles = async (): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.generateSubtitles({ root: projectRoot }))
  }

  const generateVoice = async (): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.generateVoice({ root: projectRoot }))
  }

  /** 音色列表进页面时拉一次：起 PowerShell 有点慢，不在每次点开节点时拉。 */
  const [voices, setVoices] = useState<VideoVoiceOption[]>([])
  useEffect(() => {
    let cancelled = false
    void window.personWorkbench.video.listVoices()
      .then((list) => { if (!cancelled) setVoices(list) })
      .catch(() => { if (!cancelled) setVoices([]) })
    return () => { cancelled = true }
  }, [])

  const setVoice = (patch: { voiceName?: string | null; voiceRate?: number }): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({ root: projectRoot, patch }))
  }

  const generateMusic = async (): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.generateMusic({ root: projectRoot }))
  }

  const setMusicVolume = (value: number): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { musicVolume: value },
    }))
  }

  /** 字幕样式（字号/底边距/描边）：只改设置，下次导出烧字幕时生效。 */
  const setSubtitleStyle = (patch: {
    subtitleFontSize?: number
    subtitleMargin?: number
    subtitleOutline?: boolean
    subtitlePosition?: 'bottom' | 'top'
    subtitleAlign?: 'left' | 'center' | 'right'
  }): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({ root: projectRoot, patch }))
  }

  /** 换情绪只改项目设置；重新生成配乐时会用这一档。 */
  const setMusicMood = (mood: VideoMusicMood): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { musicMood: mood },
    }))
  }

  const clearMusic = (): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { musicFile: null },
    }))
  }

  const toggleSubtitles = (): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { subtitles: !project.subtitles },
    }))
  }

  const assignProvider = (kind: 'script' | 'image', id: VideoProviderId): void => {
    void run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { assignments: { [kind]: id } },
    }))
  }

  const isEdgeActive = (from: WorkflowNodeKey, to: WorkflowNodeKey): boolean => {
    if (from === '主题与脚本' || from === '剧本拆解') return shots.length > 0
    if (from === '分镜设计') return shots.length > 0 && to !== '配音生成' && to !== '音乐生成' && to !== '字幕生成'
    if (to === '合成剪辑') return done.length > 0 && from === '画面生成'
    if (from === '合成剪辑') return Boolean(project.exportFile)
    return false
  }

  return (
    <div className="stage wf-stage">
      <div className="wf-main">
        {shots.length === 0 ? (
          <VideoOnboarding
            topicDraft={topicDraft}
            durationDraft={durationDraft}
            aspectDraft={aspectDraft}
            busy={busy}
            onTopicDraft={setTopicDraft}
            onDurationDraft={setDurationDraft}
            onAspectDraft={setAspectDraft}
            onGenerateStoryboard={() => void generateStoryboard()}
            onOpenTemplates={() => onTab('templates')}
          />
        ) : null}
        <WorkflowCanvas
          root={state.root}
          selected={selected}
          statuses={statuses}
          isEdgeActive={isEdgeActive}
          onSelect={setSelected}
        />
        <div className="wf-runbar">
          <div className="checks">
            <span className="check">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
              {shots.length ? `${shots.length} 镜已分镜` : '尚未生成分镜'}
            </span>
            <span className={`check${settings.ffmpegAvailable ? '' : ' warn'}`}>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
              {settings.ffmpegAvailable ? 'FFmpeg 就绪' : 'FFmpeg 未配置'}
            </span>
            <span className="check">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
              模型来源 本地 {localCount} · 云 {cloudCount}
            </span>
          </div>
          <div className="est">
            <b>预计 {formatDuration(totalDuration)} · ¥{pictureCost.toFixed(2)}</b>
            <span>画面 ¥{pictureCost.toFixed(2)} + 配音 {voicedCount} 镜（本地 TTS）+ 音乐待接入</span>
          </div>
        </div>
      </div>
      <WorkflowInspector
        selected={selected}
        status={statuses[selected]}
        project={project}
        shots={shots}
        providers={providers}
        settings={settings}
        exportMissing={state.exportMissing}
        exportStale={state.exportStale}
        musicUrl={state.musicUrl}
        busy={busy}
        topicDraft={topicDraft}
        styleDraft={styleDraft}
        durationDraft={durationDraft}
        aspectDraft={aspectDraft}
        imageProvider={imageProvider}
        onTopicDraft={setTopicDraft}
        onStyleDraft={setStyleDraft}
        onDurationDraft={setDurationDraft}
        onAspectDraft={setAspectDraft}
        onSaveParameters={() => void saveParameters()}
        onGenerateStoryboard={() => void generateStoryboard()}
        onGenerateShots={() => void generateShots()}
        onGenerateSubtitles={() => void generateSubtitles()}
        onToggleSubtitles={toggleSubtitles}
        onGenerateVoice={() => void generateVoice()}
        voices={voices}
        onVoiceChange={(name) => setVoice({ voiceName: name })}
        onVoiceRate={(rate) => setVoice({ voiceRate: rate })}
        onGenerateMusic={() => void generateMusic()}
        onMusicVolume={setMusicVolume}
        onMusicMood={setMusicMood}
        onSubtitleStyle={setSubtitleStyle}
        onClearMusic={clearMusic}
        onAssignProvider={assignProvider}
        onTab={onTab}
      />
    </div>
  )
}
