import type { BootApi } from './boot'
import type { DevWorkbenchApi } from './dev-workbench'
import type { EnvironmentApi } from './environment'
import type { FileTreeApi } from './file-ops'
import type { HotReloadApi } from './hot-reload'
import type { NetworkApi } from './network'
import type { SshApi } from './ssh'
import type { SystemApi } from './system'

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

export interface ClipboardApi {
  writeText: (text: string) => Promise<void>
}

export interface PersonWorkbenchApi {
  boot: BootApi
  getDshState: () => Promise<DshState>
  restartDsh: () => Promise<DshState>
  onDshState: (callback: (state: DshState) => void) => () => void
  devWorkbench: DevWorkbenchApi
  files: FileTreeApi
  environment: EnvironmentApi
  hotReload: HotReloadApi
  system: SystemApi
  network: NetworkApi
  clipboard: ClipboardApi
  ssh: SshApi
}