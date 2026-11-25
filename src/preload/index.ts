import { contextBridge, ipcRenderer } from 'electron'
import type { DshState, PersonWorkbenchApi } from '../shared/types'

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
  }
}

contextBridge.exposeInMainWorld('personWorkbench', api)