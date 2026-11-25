import { contextBridge, ipcRenderer } from 'electron'
import type { DshState, PersonWorkbenchApi } from '../shared/types'
import type { DevGitResult } from '../shared/dev-workbench'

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
}

contextBridge.exposeInMainWorld('personWorkbench', api)