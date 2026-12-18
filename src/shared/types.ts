import type { BootApi } from './boot'
import type { DesignApi } from './design'
import type { DevWorkbenchApi } from './dev-workbench'
import type { DevelopmentRecordApi } from './development-record'
import type { EnvironmentApi } from './environment'
import type { FileTreeApi } from './file-ops'
import type { HotReloadApi } from './hot-reload'
import type { NetworkApi } from './network'
import type { PreviewApi } from './preview'
import type { ResourcesApi } from './resources'
import type { ScreenshotApi } from './screenshot'
import type {
  ChatAppearanceSettings,
  NotificationSettings,
  SettingsState,
  ShortcutAction,
  StartupSettings,
} from './settings'
import type { SshApi } from './ssh'
import type { SystemApi } from './system'
import type { TaskApi } from './task'
import type { LocalTerminalApi } from './terminal'
import type { VideoApi } from './video'
import type { MemoryApi, WorkbenchApi } from './workbench'
import type { MobileRemoteApi } from './mobile-remote'
import type { RemoteGatewayApi } from './remote-gateway'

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
  readText: () => Promise<string>
}

export interface SettingsApi {
  getState: () => Promise<SettingsState>
  setShortcut: (action: ShortcutAction, accelerator: string) => Promise<SettingsState>
  resetShortcuts: () => Promise<SettingsState>
  setNotifications: (settings: NotificationSettings) => Promise<SettingsState>
  setChat: (settings: ChatAppearanceSettings) => Promise<SettingsState>
  setStartup: (settings: StartupSettings) => Promise<SettingsState>
  testNotification: () => Promise<boolean>
  setCaptureMode: (active: boolean) => Promise<SettingsState>
  onChanged: (callback: (state: SettingsState) => void) => () => void
  onOpenRequested: (callback: () => void) => () => void
}

export interface PersonWorkbenchApi {
  boot: BootApi
  getDshState: () => Promise<DshState>
  restartDsh: () => Promise<DshState>
  onDshState: (callback: (state: DshState) => void) => () => void
  devWorkbench: DevWorkbenchApi
  developmentRecord: DevelopmentRecordApi
  files: FileTreeApi
  environment: EnvironmentApi
  hotReload: HotReloadApi
  system: SystemApi
  network: NetworkApi
  preview: PreviewApi
  resources: ResourcesApi
  clipboard: ClipboardApi
  settings: SettingsApi
  mobileRemote: MobileRemoteApi
  remoteGateway: RemoteGatewayApi
  screenshot: ScreenshotApi
  task: TaskApi
  design: DesignApi
  workbench: WorkbenchApi
  memory: MemoryApi
  video: VideoApi
  ssh: SshApi
  localTerminal: LocalTerminalApi
}
