import { basename, join, resolve } from 'node:path'
import { listDesignAssets, saveDesignAsset, trashDesignAsset } from '../design/assets.js'
import { qrMatrix, qrPath } from '../design/qr.js'
import { DesignShare } from '../design/share.js'
import { readDesignSource, saveDesignSource } from '../design/source.js'
import {
  DesignServer,
  createDesignScreen,
  listDesignFiles,
  parseDesignLinks,
  readDesignTheme,
  readDesignVariables,
  writeDesignTheme,
} from '../design/static-server.js'
import { captureVersion, listVersions, restoreVersion } from '../design/versions.js'
import { resolveDesignRoot } from './registry.js'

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
    if (!(this.designServerPending instanceof Map)) this.designServerPending = new Map()
    const target = resolve(root)
    const key = serverKey(target)
    const existing = this.designServers.get(key)
    if (existing) return existing.info()
    // 两个视图/两次点击可能同时打开同一设计目录；先到先建，后到的等同一个
    // open()，否则会起两个静态服务器、只把最后一个登记进 map，前一个泄漏。
    const pending = this.designServerPending.get(key)
    if (pending) return pending

    const task = (async () => {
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
      try {
        const info = await server.open()
        if (!this.disposed) this.designServers.set(key, server)
        return info
      } catch (error) {
        server.close()
        throw error
      } finally {
        this.designServerPending.delete(key)
      }
    })()
    this.designServerPending.set(key, task)
    return task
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

  // 设计基底主题存在 design/.design-theme（点开头，不会出现在屏列表里）；
  // 磁盘是权威，重启后仍沿用用户上次选的风格。
  designThemeGet(root) {
    return readDesignTheme(root)
  },

  designThemeSet(root, theme) {
    return writeDesignTheme(root, theme)
  },

  // 屏间跳转：画布画连线、演示时点按钮换屏都靠这份映射。
  designLinkList(root) {
    return parseDesignLinks(root)
  },

  designAssetList(root) {
    return listDesignAssets(root)
  },
  designUploadAsset(root, name, data) {
    return saveDesignAsset(root, name, data)
  },

  designTrashAsset(root, rel) {
    return trashDesignAsset(root, rel)
  },

  designReadSource(root, rel) {
    return readDesignSource(root, rel)
  },

  designWriteSource(root, rel, text, version) {
    return saveDesignSource(root, rel, text, version)
  },

  // 手机预览：同一设计目录只开一个分享入口，重复点击沿用旧的并更新起始屏。
  async designShareStart(root, file) {
    if (!(this.designShares instanceof Map)) this.designShares = new Map()
    const target = resolve(root)
    const key = serverKey(target)
    const existing = this.designShares.get(key)
    if (existing && !existing.closed) {
      existing.updateFile(file)
      return this.designShareState(target)
    }
    const share = new DesignShare({
      root: target,
      file,
      onClose: (reason) => {
        this.designShares?.delete(key)
        // 自动关闭（30 分钟没人看）也要让界面把二维码收掉，不能留一个失效链接。
        this.broadcast({ type: 'design', action: 'share', root: target, on: false, reason, at: Date.now() })
      },
      log: (message) => {
        if (this.config?.log === true) console.warn(`[design] ${message}`)
      },
    })
    await share.open()
    this.designShares.set(key, share)
    return this.designShareState(target)
  },

  designShareState(root) {
    const share = this.designShares?.get(serverKey(root))
    if (!share || share.closed) return { on: false, url: '', ip: '', port: 0, file: '' }
    const status = share.status()
    let qr = null
    try {
      const matrix = qrMatrix(status.url)
      qr = { size: matrix.length + 8, path: qrPath(matrix) }
    } catch {
      // 链接长到放不进二维码时不阻塞分享，界面仍可复制地址。
      qr = null
    }
    return { ...status, qr }
  },

  async designShareUpdate(root, file) {
    const share = this.designShares?.get(serverKey(root))
    if (!share || share.closed) throw new Error('分享没有开着')
    share.updateFile(file)
    return this.designShareState(root)
  },

  designShareStop(root) {
    const share = this.designShares?.get(serverKey(root))
    if (share) share.close('manual')
    return this.designShareState(root)
  },

  closeDesignShares() {
    if (!(this.designShares instanceof Map)) return
    for (const share of this.designShares.values()) {
      try {
        share.close('dispose')
      } catch {
        // 已经关闭。
      }
    }
    this.designShares.clear()
  },

  designCreateScreen(root, kind) {
    const rel = createDesignScreen(root, kind)
    this.designSnapshot(root, `新建 ${rel}`)
    return rel
  },

  async broadcastDesignOpen(root, reason) {
    // 已登记设计项目或 design 目录直接使用；开发项目根仍落到 <root>/design。
    const target = resolveDesignRoot(root, root, this.workbenchRegistry)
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
