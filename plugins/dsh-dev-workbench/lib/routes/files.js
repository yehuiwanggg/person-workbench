// 只读文件与目录接口：/scan /inspect /tree /find /file /fs。
// 全部只读、只答本机；路径校验放在这一层，业务探测交给 detect/tree。
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { collectProjects, detectAt, detectWorkspace } from '../detect.js'
import { FILE_PREVIEW_BYTES, findFiles, readTree, searchText } from '../tree.js'
import { sendError, sendJson } from '../http.js'

export async function handleFilesReadRoute({ route, method, url, res, wb, deps }) {
  if (method !== 'GET') return false
  const { crumbsOf, listDirectories, listRoots } = deps
  switch (route) {
    case '/scan': {
      // 只探不存：面板用它决定「这棵树上哪几行该有启动按钮」。
      const target = url.searchParams.get('path') || ''
      if (!target) return sendError(res, 400, '缺少 path')
      const detected = await detectWorkspace(target)
      const projects = await collectProjects(resolve(target), 2)
      return sendJson(res, 200, {
        ok: true,
        detected,
        runnable: projects.filter((item) => item.runnable),
        projects,
      })
    }
    case '/inspect': {
      // 单个文件夹的探测结果，不落盘、不建记录。
      // 用途：会话进到某个子目录但那里还没有项目记录时，面板也要能显示仓库/命令/发布线索。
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
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const rawDepth = Number(url.searchParams.get('depth') || 2)
      const depth = Number.isFinite(rawDepth) ? Math.min(Math.max(Math.trunc(rawDepth), 1), 4) : 2
      return sendJson(res, 200, { ok: true, tree: await readTree(target, depth) })
    }
    case '/find': {
      // 文件名快速搜索：文件框顶部那格搜索框用它。
      // 和 /tree 一样只读、只答本机；目录校验放在这里是为了目录不存在时给 400，
      // 而不是让 findFiles 内部当成空结果，用户会以为「没有这个文件」。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const query = (url.searchParams.get('q') || '').slice(0, 200)
      const rawLimit = Number(url.searchParams.get('limit') || 40)
      return sendJson(res, 200, await findFiles(target, query, rawLimit))
    }
    case '/grep': {
      // 文件内容搜索：搜索框里输入关键词时，列出命中的文件和行片段。
      // 和 /find 同为只读接口；目录校验放这里，保证目录不存在时报 400。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const query = (url.searchParams.get('q') || '').slice(0, 200)
      const rawLimit = Number(url.searchParams.get('limit') || 60)
      // 三个匹配开关由界面传入，缺省全关：大小写不敏感、按字面量、非整词。
      const result = await searchText(target, query, rawLimit, {
        caseSensitive: url.searchParams.get('case') === '1',
        wholeWord: url.searchParams.get('word') === '1',
        regex: url.searchParams.get('regex') === '1',
      })
      if (!result.ok) return sendError(res, 400, result.error || '搜索失败')
      return sendJson(res, 200, result)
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