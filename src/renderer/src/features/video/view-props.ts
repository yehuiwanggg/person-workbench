import type {
  VideoMutationResult,
  VideoWorkbenchState,
  VideoWorkbenchTab,
} from '../../../../shared/video'

export type VideoRun = <T extends VideoMutationResult>(
  action: (root: string) => Promise<T>,
) => Promise<T | null>

export interface VideoViewProps {
  root: string
  state: VideoWorkbenchState
  busy: boolean
  /** 导出进行中的进度（0–1）与阶段说明；不在导出时为 null。 */
  exportProgress: { progress: number; phase: string } | null
  /** 素材体检进度；不在体检时为 null。 */
  inspectProgress: { progress: number; phase: string } | null
  /** 一键成片进度：当前步骤与整体比例；没在跑时为 null。 */
  pipelineProgress?: { progress: number; step: string } | null
  run: VideoRun
  onTab: (tab: VideoWorkbenchTab) => void
  onHandoff: (text: string) => Promise<boolean>
  notify: (text: string | null) => void
}
