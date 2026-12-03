import { basename, join, resolve } from 'node:path'
import { listDesignAssets } from '../design/assets.js'
import {
  DesignServer,
  createDesignScreen,
  listDesignFiles,
  parseDesignLinks,
  readDesignVariables,
} from '../design/static-server.js'
import { captureVersion, listVersions, restoreVersion } from '../design/versions.js'

function serverKey(root) {
  return resolve(root).toLowerCase().replace(/[\\/]+$/, '')
}

/**
 * 设计工作台的宿主侧状态。
 *
 * 设计文件不复制到 userData：项目里的 design/ 才是权威，画布只是读它；
 * 服务器和版本快照随宿主内存生命周期存在，DSH 重启后重新打开即可重建。
 */
export const designMethods = {
  async ensureDesignServer(root) {
    if (!(this.designServers instanceof Map)) this.designServers = new Map()
    const target = resolve(root)
    const key = serverKey(target)
    const existing = this.designServers.get(key)
    if (existing) return existing.info()

    const server = new DesignServer({
      root: target,
      onChange: (files) => {
        this.broadcast({
          type: 'design',
          action: 'change',
          root: target,
          files,
          at: Date.now(),
        })
      },
      log: (message) => {
        if (this.config?.log === true) console.warn(`[design] ${message}`)
      },
    })
    const info = await server.open()
    this.designServers.set(key, server)
    return info
  },

  closeDesignServers() {
    if (!(this.designServers instanceof Map)) return
    for (const server of this.designServers.values()) {
      try {
        server.close()
      } catch {
        // 已经关闭的服务器不用再报错。
      }
    }
    this.designServers.clear()
  },

  designSnapshot(root, label) {
    if (!(this.designVersions instanceof Map)) this.designVersions = new Map()
    return captureVersion(this.designVersions, root, label)
  },

  designVersionList(root) {
    return listVersions(this.designVersions ?? new Map(), root)
  },

  designRestore(root, id) {
    return restoreVersion(this.designVersions ?? new Map(), root, id)
  },

  designFileList(root) {
    return listDesignFiles(root)
  },

  designVariableList(root) {
    return readDesignVariables(root)
  },

  // 屏间跳转：画布画连线、演示时点按钮换屏都靠这份映射。
  designLinkList(root) {
    return parseDesignLinks(root)
  },

  designAssetList(root) {
    return listDesignAssets(root)
  },

  designCreateScreen(root, kind) {
    const rel = createDesignScreen(root, kind)
    this.designSnapshot(root, `新建 ${rel}`)
    return rel
  },

  async broadcastDesignOpen(root, reason) {
    // 工具/关键词传项目根，路由传设计目录；统一落到 <root>/design。
    const target = basename(resolve(root)).toLowerCase() === 'design'
      ? resolve(root)
      : join(resolve(root), 'design')
    const info = await this.ensureDesignServer(target)
    this.broadcast({
      type: 'design',
      action: 'open',
      root: target,
      origin: info.origin,
      reason: reason || 'tool',
      at: Date.now(),
    })
    return info
  },
}