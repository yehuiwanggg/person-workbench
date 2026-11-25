import type { DevWorkbenchApi } from './dev-workbench'

export type DshStatus = 'starting' | 'running' | 'error' | 'stopped'

export interface DshState {
  status: DshStatus
  port: number | null
  url: string | null
  error: string | null
  nodePath: string | null
  dshHome: string
  reused: boolean
}

export interface PersonWorkbenchApi {
  getDshState: () => Promise<DshState>
  restartDsh: () => Promise<DshState>
  onDshState: (callback: (state: DshState) => void) => () => void
  devWorkbench: DevWorkbenchApi
}