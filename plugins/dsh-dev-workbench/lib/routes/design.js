import { existsSync, mkdirSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { sendError, sendJson } from '../http.js'

function designRoot(body) {
  const raw = body && typeof body.root === 'string' ? body.root.trim() : ''
  if (!raw || !isAbsolute(raw)) throw new Error('缺少绝对路径的设计目录')
  const root = resolve(raw)
  if (existsSync(root) && !statSync(root).isDirectory()) throw new Error('设计路径不是目录')
  mkdirSync(root, { recursive: true })
  return root
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

/**
 * 设计工作台的 Host API。
 *
 * 路由放在 dev-workbench 现有的 /dsh-dev-workbench 前缀下，沿用回环 + Host 校验；
 * 不新开 webServer 前缀，壳层经同一个 devwb:request 代理访问。
 * 设计静态文件由独立的随机端口提供，这里只返回清单/版本/画布地址。
 */
export async function handleDesignRoute({ route, body, res, wb }) {
  if (!route.startsWith('/design/')) return false
  const action = route.slice('/design/'.length)
  let root
  try {
    root = designRoot(body)
  } catch (error) {
    sendError(res, 400, error instanceof Error ? error.message : '设计目录不合法')
    return true
  }

  try {
    if (action === 'state') {
      const info = await wb.ensureDesignServer(root)
      const files = wb.designFileList(root)
      const variables = wb.designVariableList(root)
      const assets = wb.designAssetList(root)
      const versions = wb.designVersionList(root)
      const links = wb.designLinkList(root)
      sendJson(res, 200, {
        ok: true,
        root,
        origin: info.origin,
        port: info.port,
        files,
        variables,
        assets,
        versions,
        links,
        theme: wb.designThemeGet(root),
        updatedAt: files.reduce((latest, file) => Math.max(latest, file.mtime || 0), Date.now()),
      })
      return true
    }

    // 设计基底主题：GET 查当前、POST 切换；只写一个点文件，不碰设计稿。
    if (action === 'theme') {
      if (body?.theme) {
        const theme = wb.designThemeSet(root, text(body.theme))
        sendJson(res, 200, { ok: true, root, theme })
      } else {
        sendJson(res, 200, { ok: true, root, theme: wb.designThemeGet(root) })
      }
      return true
    }

    if (action === 'open') {
      const info = await wb.broadcastDesignOpen(root, 'manual')
      sendJson(res, 200, { ok: true, root, origin: info.origin, port: info.port })
      return true
    }

    if (action === 'snapshot') {
      const version = wb.designSnapshot(root, text(body?.label))
      sendJson(res, 200, { ok: true, root, version })
      return true
    }

    if (action === 'versions') {
      sendJson(res, 200, { ok: true, root, versions: wb.designVersionList(root) })
      return true
    }

    if (action === 'restore') {
      const id = text(body?.id)
      if (!id) throw new Error('缺少版本 id')
      // “恢复前”快照由 designRestore 在锁定目标版本之后创建，
      // 避免快照触发淘汰时把待恢复的目标版本清掉。
      const restored = wb.designRestore(root, id)
      sendJson(res, 200, { ok: true, root, restored })
      return true
    }

    if (action === 'new') {
      const kind = text(body?.kind, 'web')
      const file = wb.designCreateScreen(root, kind)
      const info = await wb.ensureDesignServer(root)
      sendJson(res, 200, { ok: true, root, file, origin: info.origin })
      return true
    }

    if (action === 'upload') {
      const asset = wb.designUploadAsset(root, text(body?.name), text(body?.data))
      sendJson(res, 200, { ok: true, root, asset })
      return true
    }

    if (action === 'trash') {
      const rel = text(body?.rel)
      if (!rel) throw new Error('缺少素材路径')
      const removed = wb.designTrashAsset(root, rel)
      sendJson(res, 200, { ok: true, root, ...removed })
      return true
    }

    if (action === 'file') {
      const file = wb.designReadSource(root, text(body?.rel))
      sendJson(res, 200, {
        ok: true,
        root,
        rel: file.rel,
        size: file.size,
        text: file.text,
        version: file.version,
      })
      return true
    }

    if (action === 'save') {
      const saved = wb.designWriteSource(root, text(body?.rel), body?.text, text(body?.version))
      sendJson(res, 200, { ok: true, root, rel: saved.rel, size: saved.size, version: saved.version })
      return true
    }

    if (action === 'share') {
      // enabled 缺省 = 只查状态；false = 关掉；true/缺 file = 用当前屏开始分享。
      if (body?.enabled === false) {
        sendJson(res, 200, { ok: true, ...wb.designShareStop(root) })
        return true
      }
      const file = text(body?.file) || wb.designFileList(root)[0]?.rel || 'index.html'
      if (body?.enabled === true) {
        const state = await wb.designShareStart(root, file)
        sendJson(res, 200, { ok: true, ...state })
        return true
      }
      sendJson(res, 200, { ok: true, ...wb.designShareState(root) })
      return true
    }

    if (action === 'share/file') {
      const state = await wb.designShareUpdate(root, text(body?.file))
      sendJson(res, 200, { ok: true, ...state })
      return true
    }

    sendError(res, 404, '未知的设计接口')
    return true
  } catch (error) {
    sendError(res, 400, error instanceof Error ? error.message : String(error))
    return true
  }
}