import { ipcMain } from 'electron'
import { networkInterfaces } from 'node:os'
import { pickLanAddress, type LanInterface } from '../shared/network'

export function registerNetworkIpc(): void {
  ipcMain.handle('network:lan', () => {
    const items: LanInterface[] = []
    for (const [name, addresses] of Object.entries(networkInterfaces())) {
      for (const item of addresses ?? []) {
        items.push({
          name,
          address: item.address,
          family: item.family,
          internal: item.internal,
          netmask: item.netmask,
        })
      }
    }
    return pickLanAddress(items)
  })
}