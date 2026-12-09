// 只读文件与目录接口：/scan /inspect /tree /find /file /fs。
// 全部只读、只答本机；路径校验放在这一层，业务探测交给 detect/tree。
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { collectProjects, detectAt, detectWorkspace } from '../detect.js'
import { FILE_PREVIEW_BYTES, findFiles, readTree, readTreePage, searchText, searchWorkspace } from '../tree.js'
import { sendError, sendJson } from '../http.js'

export async function handleFilesReadRoute({ route, method, url, res, wb, deps }) {
  if (method !== 'GET') return false
  const { crumbsOf, listDirectories, listRoots } = deps
  switch (route) {
    case '/scan': {
      // 只探不存，为项目总览提供识别结果。
      const target = url.searchParams.get('path') || ''
      if (!target) return sendError(res, 400, '缺少 path')
      const detected = await detectWorkspace(target)
      // 根目录本身就是多服务工程时，子模块是它的组成部分而不是独立项目：
      // 再拆成卡片会把 7 个服务重复列一遍，总览也就失去了「一个工程一张卡」的语义。
      const multiRoot = Array.isArray(detected.services) && detected.services.length > 1
      const projects = multiRoot ? [] : await collectProjects(resolve(target), 2)
      return sendJson(res, 200, {
        ok: true,
        detected,
        runnable: projects.filter((item) => item.runnable),
        projects,
      })
    }
    case '/inspect': {
      // 单个文件夹的探测结果，不落盘、不建记录。
      // 用途：会话进到某个子目录但那里还没有项目记录时，面板也要能显示仓库和命令信息。
      const target = url.searchParams.get('path') || ''
      if (!target) return sendError(res, 400, '缺少 path')
      const detected = await detectAt(resolve(target))
      return sendJson(res, 200, { ok: true, detected })
    }
    case '/tree': {
      // 项目地图：只读目录树，用来在面板里画出「项目长什么样、哪里在动」。
      // 刻意做得很浅（默认 2 层）、很小（每层 40 条、总共 400 个节点）：
      // 这不是文件管理器，是一张给人看的结构图，塞满反而看不出重点。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const limit = Number(url.searchParams.get('limit'))
      if (url.searchParams.has('limit')) {
        if (!Number.isSafeInteger(limit) || limit < 1) return sendError(res, 400, '目录条目数量无效')
        try {
          return sendJson(res, 200, { ok: true, tree: await readTreePage(target, limit) })
        } catch (error) {
          const missing = error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
          return sendError(res, missing ? 404 : 500, missing ? '目录不存在' : '无法读取目录')
        }
      }
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const rawDepth = Number(url.searchParams.get('depth') || 2)
      const depth = Number.isFinite(rawDepth) ? Math.min(Math.max(Math.trunc(rawDepth), 1), 4) : 2
      return sendJson(res, 200, { ok: true, tree: await readTree(target, depth) })
    }
    case '/find':
    case '/grep':
    case '/search': {
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const query = (url.searchParams.get('q') || '').slice(0, 200)
      const controller = new AbortController()
      const abort = () => controller.abort()
      res.once('close', abort)
      try {
        if (res.destroyed) return true
        const options = {
          caseSensitive: url.searchParams.get('case') === '1',
          wholeWord: url.searchParams.get('word') === '1',
          regex: url.searchParams.get('regex') === '1',
          signal: controller.signal,
        }
        const result = route === '/find'
          ? await findFiles(target, query, Number(url.searchParams.get('limit') || 40), controller.signal)
          : route === '/grep'
            ? await searchText(target, query, Number(url.searchParams.get('limit') || 60), options)
            : { ok: true, ...(await searchWorkspace(target, query, { ...options, fileLimit: 40, contentLimit: 60 })) }
        if (controller.signal.aborted || res.destroyed) return true
        if (!result.ok) return sendError(res, 400, result.error || '搜索失败')
        return sendJson(res, 200, result)
      } finally {
        res.removeListener('close', abort)
      }
    }
    case '/file': {
      // 只读预览：文件树点一下看内容，不写盘、不执行。
      // 限制三件事：只读文本、有大小上限、路径必须落在某个已知工作区里
      // （这条接口能读任意本地文件，所以不能只靠“本机来源”这一道闸）。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info) return sendError(res, 400, '文件不存在')
      if (!info.isFile()) return sendError(res, 400, '不是一个文件')
      const allowedRoots = wb.state.projects.map((item) => item.path).filter(Boolean)
      const inside = allowedRoots.some((root) => {
        const base = resolve(root)
        const rel = relative(base, target)
        return rel && !rel.startsWith('..') && !isAbsolute(rel)
      })
      if (!inside) return sendError(res, 403, '只能预览工作区里的文件')
      if (info.size > FILE_PREVIEW_BYTES) {
        return sendJson(res, 200, {
          ok: true,
          path: target,
          name: basename(target),
          bytes: info.size,
          tooLarge: true,
          previewLimit: FILE_PREVIEW_BYTES,
        })
      }
      const buffer = await readFile(target).catch(() => null)
      if (!buffer) return sendError(res, 400, '读不了这个文件')
      // 前 8000 字节里出现 NUL 就当二进制处理：不当文本塞进面板，避免乱码和卡顿。
      const head = buffer.subarray(0, 8000)
      const binary = head.includes(0)
      return sendJson(res, 200, {
        ok: true,
        path: target,
        name: basename(target),
        bytes: info.size,
        binary,
        text: binary ? '' : buffer.toString('utf8'),
      })
    }
    case '/fs': {
      // 空路径回落到用户主目录：目录选择器第一次打开必须有东西可选，
      // 否则用户只能自己去别处找路径再粘贴回来。
      const requested = url.searchParams.get('path') || ''
      // 用户可能只贴一个盘符（D:），也可能是带 .. 的相对写法；先 resolve 成绝对路径，
      // 这样 parent/crumbs 才有意义，也不会在上溯时把 'D:' 当成当前目录下的同名子目录。
      const target = requested ? resolve(requested) : homedir()
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      return sendJson(res, 200, {
        path: target,
        parent: dirname(target) === target ? '' : dirname(target),
        crumbs: crumbsOf(target),
        roots: await listRoots(),
        home: homedir(),
        entries: await listDirectories(target),
      })
    }
    default:
      return false
  }
}