import { contextBridge, ipcRenderer } from 'electron'
import type { DshState, PersonWorkbenchApi } from '../shared/types'
import type { DevGitResult } from '../shared/dev-workbench'
import type {
  DefaultEnvironmentPatch,
  EnvironmentState,
  ProjectEnvironmentPatch,
  ProjectInspection,
  ResolvedEnvironment,
  Toolchain,
  ToolchainKind,
} from '../shared/environment'

const api: PersonWorkbenchApi = {
  getDshState: () => ipcRenderer.invoke('dsh:get-state') as Promise<DshState>,
  restartDsh: () => ipcRenderer.invoke('dsh:restart') as Promise<DshState>,
  onDshState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: DshState): void => {
      callback(state)
    }
    ipcRenderer.on('dsh:state', listener)
    return () => {
      ipcRenderer.removeListener('dsh:state', listener)
    }
  },
  devWorkbench: {
    request: <T = unknown>(path: string, method?: 'GET' | 'POST', body?: unknown) =>
      ipcRenderer.invoke('devwb:request', { path, method, body }) as Promise<T>,
    openPath: (path: string) => ipcRenderer.invoke('devwb:openPath', path) as Promise<void>,
    pickFolder: () => ipcRenderer.invoke('devwb:pickFolder') as Promise<string | null>,
    gitCommit: (path: string, message: string) =>
      ipcRenderer.invoke('devwb:gitCommit', { path, message }) as Promise<DevGitResult>,
  },
  environment: {
    getState: (projectPath?: string | null, force?: boolean) =>
      ipcRenderer.invoke('env:get-state', projectPath ?? null, force === true) as Promise<EnvironmentState>,
    resolve: (projectPath: string) =>
      ipcRenderer.invoke('env:resolve', projectPath) as Promise<ResolvedEnvironment>,
    inspect: (projectPath: string) =>
      ipcRenderer.invoke('env:inspect', projectPath) as Promise<ProjectInspection>,
    chooseDataRoot: () => ipcRenderer.invoke('env:choose-data-root') as Promise<EnvironmentState | null>,
    setDataRoot: (path: string) => ipcRenderer.invoke('env:set-data-root', path) as Promise<EnvironmentState>,
    setDefault: (patch: DefaultEnvironmentPatch, projectPath?: string | null) =>
      ipcRenderer.invoke('env:set-default', patch, projectPath ?? null) as Promise<EnvironmentState>,
    setProject: (projectPath: string, patch: ProjectEnvironmentPatch) =>
      ipcRenderer.invoke('env:set-project', projectPath, patch) as Promise<EnvironmentState>,
    pickToolchain: (kind: ToolchainKind) =>
      ipcRenderer.invoke('env:pick-toolchain', kind) as Promise<Toolchain | null>,
    pickFolder: (title?: string) =>
      ipcRenderer.invoke('env:pick-folder', title ?? '选择目录') as Promise<string | null>,
    openPath: (path: string) => ipcRenderer.invoke('env:open-path', path) as Promise<void>,
  },
}

contextBridge.exposeInMainWorld('personWorkbench', api)