import type { ReactElement } from 'react'

/**
 * 空项目的第一步引导。
 *
 * 新项目进「工作流」时只有一张空画布和九个「待运行」节点，用户看不出该先点哪儿：
 * 主题默认只是文件夹名，生成按钮藏在右侧检查器里。这里把「写主题 → 生成分镜」
 * 直接摆到画布上方，顺带说明本地演示模型开箱可用。
 */
interface VideoOnboardingProps {
  topicDraft: string
  durationDraft: string
  aspectDraft: string
  busy: boolean
  onTopicDraft: (value: string) => void
  onDurationDraft: (value: string) => void
  onAspectDraft: (value: string) => void
  onGenerateStoryboard: () => void
  onOpenTemplates: () => void
}

export function VideoOnboarding(props: VideoOnboardingProps): ReactElement {
  const { topicDraft, durationDraft, aspectDraft, busy } = props
  return (
    <div className="wf-onboard" role="region" aria-label="第一步：生成分镜">
      <div className="wf-onboard-lead">
        <span className="step">第一步</span>
        <div className="text">
          <b>先用一句话说清楚这条片子拍什么</b>
          <span>主题 + 时长 + 画幅，工作台会拆成逐镜分镜；之后每一步都能改。</span>
        </div>
      </div>
      <div className="wf-onboard-form">
        <input
          className="finput wf-onboard-topic"
          value={topicDraft}
          onChange={(event) => props.onTopicDraft(event.target.value)}
          placeholder="例如：30 秒竖屏，介绍新品的三个使用场景"
          aria-label="视频主题"
          spellCheck={false}
        />
        <input
          className="finput mono wf-onboard-duration"
          value={durationDraft}
          onChange={(event) => props.onDurationDraft(event.target.value)}
          aria-label="目标时长（秒）"
          inputMode="decimal"
        />
        <select
          className="select wf-onboard-aspect"
          value={aspectDraft}
          onChange={(event) => props.onAspectDraft(event.target.value)}
          aria-label="画幅"
        >
          <option value="16:9">16:9</option>
          <option value="9:16">9:16</option>
          <option value="1:1">1:1</option>
        </select>
        <button
          className="btn sm primary"
          type="button"
          disabled={busy || !topicDraft.trim()}
          onClick={props.onGenerateStoryboard}
        >
          {busy ? '生成中…' : '生成分镜'}
        </button>
      </div>
      <div className="wf-onboard-hint">
        <span>本地演示模型开箱可用，不需要 API Key；想换真人模型或云模型，到「模型」页配置。</span>
        <button className="btn sm ghost" type="button" onClick={props.onOpenTemplates}>用模板开始</button>
      </div>
    </div>
  )
}
