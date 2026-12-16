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
  run: VideoRun
  onTab: (tab: VideoWorkbenchTab) => void
  onHandoff: (text: string) => Promise<boolean>
  notify: (text: string | null) => void
}
