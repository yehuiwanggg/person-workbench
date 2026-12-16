import type { VideoProject } from './video'

/**
 * 烧录字幕的样式（对应 FFmpeg `subtitles` 滤镜的 `force_style`）。
 *
 * 单独放在 shared 里：主进程拼 ffmpeg 参数，界面显示同一套默认值，避免两边各写一份。
 * 所有字段都是必填——构造点只有 `subtitleStyleOf()` 一个，漏传字段会直接编译报错
 * （之前就因为对象字面量漏传 position/align 导致导出结果和设置不一致）。
 */
export interface SubtitleStyle {
  /** ASS 的 FontSize，libass 按 PlayRes 缩放，所以换画幅不用重设。 */
  fontSize: number
  /** 离画面边缘的距离：贴底时是离底，贴顶时是离顶。 */
  marginV: number
  /** 是否描边（深色背景上不开会糊）。 */
  outline: boolean
  /** 贴底还是贴顶。 */
  position: 'bottom' | 'top'
  /** 水平对齐。 */
  align: 'left' | 'center' | 'right'
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontSize: 18,
  marginV: 24,
  outline: true,
  position: 'bottom',
  align: 'center',
}

/** 从项目设置推出字幕样式。调用方不要再手写对象字面量。 */
export function subtitleStyleOf(project: Pick<
  VideoProject,
  'subtitleFontSize' | 'subtitleMargin' | 'subtitleOutline' | 'subtitlePosition' | 'subtitleAlign'
>): SubtitleStyle {
  return {
    fontSize: project.subtitleFontSize,
    marginV: project.subtitleMargin,
    outline: project.subtitleOutline,
    position: project.subtitlePosition,
    align: project.subtitleAlign,
  }
}

/** 拼 `force_style` 参数。纯函数，方便单测。 */
export function subtitleForceStyle(style?: Partial<SubtitleStyle> | null): string {
  const fontSize = Math.min(48, Math.max(8, Math.round(style?.fontSize ?? DEFAULT_SUBTITLE_STYLE.fontSize)))
  const marginV = Math.min(200, Math.max(0, Math.round(style?.marginV ?? DEFAULT_SUBTITLE_STYLE.marginV)))
  const outline = style?.outline ?? DEFAULT_SUBTITLE_STYLE.outline
  // ASS 的 Alignment：1–3 贴底左/中/右，7–9 贴顶左/中/右。
  const column = style?.align === 'left' ? 1 : style?.align === 'right' ? 3 : 2
  const alignment = style?.position === 'top' ? column + 6 : column
  return [
    'FontName=Microsoft YaHei',
    `FontSize=${String(fontSize)}`,
    `Outline=${outline ? '1' : '0'}`,
    'Shadow=0',
    `MarginV=${String(marginV)}`,
    `Alignment=${String(alignment)}`,
  ].join(',')
}
