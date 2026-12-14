import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { SKIP_DIRS, TREE_SKIP_DIRS } from './shared.js'
const TREE_MAX_ENTRIES = 40
const TREE_MAX_CHILDREN = 20
const TREE_MAX_NODES = 400
/** 只读预览的最大字节数：再大就不往面板里塞，只报大小。 */
export const FILE_PREVIEW_BYTES = 512 * 1024
function orderedTreeEntries(entries) {
  return entries
    .filter((entry) => !isHiddenEntry(entry.name, TREE_SKIP_DIRS))
    .sort((left, right) => {
      const dirDelta = Number(right.isDirectory()) - Number(left.isDirectory())
      return dirDelta || left.name.localeCompare(right.name) || (left.name < right.name ? -1 : Number(left.name > right.name))
    })
}

function isHiddenEntry(name, names) {
  const lower = name.toLowerCase()
  return lower === '.git' || names.has(lower) || /(?:\.tmp|\.swp|\.swx|\.crswap|~)$/.test(lower)
}

/** Return a fresh sorted prefix so a change between clicks cannot shift entries across page boundaries. */
export async function readTreePage(target, limit) {
  const entries = orderedTreeEntries(await readdir(target, { withFileTypes: true }))
  return {
    path: target,
    name: basename(target) || target,
    entries: entries.slice(0, limit).map((entry) => ({
      name: entry.name,
      path: join(target, entry.name),
      dir: entry.isDirectory(),
    })),
    hasMore: entries.length > limit,
  }
}

export async function readTree(target, depth) {
  const info = await stat(target).catch(() => null)
  if (!info || !info.isDirectory()) return { path: target, name: basename(target) || target, entries: [] }
  const entries = await readdir(target, { withFileTypes: true }).catch(() => [])
  const sorted = orderedTreeEntries(entries)

  // 顶层必须先完整截出来，不能一边展开子目录一边消耗预算：
  // 之前 400 个节点是全局共享的，前面的大目录把预算吃光后，后面的顶层目录会整块消失，
  // 用户看到的就是“项目没出现在左侧”。现在顶层固定占自己的名额，子目录另算。
  const top = sorted.slice(0, TREE_MAX_ENTRIES)
  let childBudget = Math.max(0, TREE_MAX_NODES - top.length)

  const walk = async (dir, left, limit, budget) => {
    if (left <= 1 || budget.left <= 0) return []
    const childInfo = await stat(dir).catch(() => null)
    if (!childInfo || !childInfo.isDirectory()) return []
    const children = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const rows = []
    const pending = []
    const ordered = orderedTreeEntries(children)
    // 先把本层所有直接子项列出来，再展开目录。
    // 以前是一边展开子目录一边扣预算，前面的两个大目录就能把后面的
    // scripts、测试.txt 等兄弟挤掉，看起来像文件丢了。
    for (const entry of ordered) {
      if (rows.length >= limit || budget.left <= 0) break
      budget.left -= 1
      const full = join(dir, entry.name)
      const node = { name: entry.name, path: full, dir: entry.isDirectory() }
      rows.push(node)
      if (node.dir && left > 1) pending.push({ node, full })
    }
    // 兄弟都列完后，再把剩余预算按目录均分给它们的子项，避免第一个大目录独占。
    for (let index = 0; index < pending.length; index += 1) {
      const { node, full } = pending[index]
      if (budget.left <= 0) {
        node.more = true
        continue
      }
      const share = Math.floor(budget.left / Math.max(1, pending.length - index))
      const subBudget = { left: Math.min(TREE_MAX_CHILDREN, share) }
      if (subBudget.left <= 0) {
        node.more = true
        continue
      }
      // 深度到边界时不再递归：不要给叶子目录塞一个空 children，
      // 否则前端会把它当成“已经加载过且为空”，点击展开就永远没反应。
      if (left > 2) {
        node.children = await walk(full, left - 1, TREE_MAX_CHILDREN, subBudget)
        node.more = node.children.length >= TREE_MAX_CHILDREN || subBudget.left <= 0
        budget.left -= Math.min(TREE_MAX_CHILDREN, share) - subBudget.left
      }
    }
    return rows
  }

  const rows = []
  for (let index = 0; index < top.length; index += 1) {
    const entry = top[index]
    const full = join(target, entry.name)
    const node = { name: entry.name, path: full, dir: entry.isDirectory() }
    if (node.dir && depth > 1) {
      // 每个顶层目录按剩余数量分一份子预算，避免第一个大目录把兄弟目录的展开名额全吃掉。
      const share = Math.floor(childBudget / Math.max(1, top.length - index))
      const budget = { left: Math.min(TREE_MAX_CHILDREN, share) }
      node.children = await walk(full, depth, TREE_MAX_CHILDREN, budget)
      node.more = node.children.length >= TREE_MAX_CHILDREN || budget.left <= 0
      childBudget -= Math.min(TREE_MAX_CHILDREN, share) - budget.left
    }
    rows.push(node)
  }
  // 顶层超过 40 条时，在最后一行给一个“还有更多”的省略号。
  if (sorted.length > top.length && rows.length) rows[rows.length - 1].more = true
  return { path: target, name: basename(target) || target, entries: rows }
}

// ---------------------------------------------------------------- 文件名搜索

/**
 * 文件框的搜索：只按文件名匹配，不读文件内容。
 *
 * 为什么不复用 /tree：树是「看得懂的结构」，每层限条数；搜索要的是「不管埋多深，
 * 名字对就列出来」。但也不能无上限——用户可能从 D:\ 或整个工作区搜，
 * 所以对目录数、扫过的条目、耗时和命中数都设了闸，超了就给 truncated。
 *
 * 跳过 SKIP_DIRS（依赖/产物）与 .git：搜索的目的是找源码，翻 node_modules 只会把
 * 真正想找的文件挤出前 40 条。非 .git 的隐藏目录保留（.github、.vscode 里的文件也常要改）。
 */
const FIND_MAX_DIRS = 6000
const FIND_MAX_SCAN = 40000
// 1.5s 在机械盘/并行测试下会在读到深层目录前 cutoff，导致完整的深层文件名
// 排在大量浅层前缀命中之后；3s 仍是有界扫描，但让 BFS 有机会走完主要目录。
const FIND_MAX_MS = 3000
const FIND_MAX_DEPTH = 12
const FIND_DEFAULT_LIMIT = 40

export async function findFiles(target, query, limit = FIND_DEFAULT_LIMIT, signal) {
  return (await searchWorkspace(target, query, { fileLimit: limit, signal })).files
}

// ---------------------------------------------------------------- 文件内容搜索

/**
 * 文件框搜索的第二路：按内容匹配，返回「文件 + 行号 + 该行片段」。
 *
 * 为什么只扫白名单后缀：内容搜索必须把文件读进内存才能逐行找，如果对所有文件都读，
 * 遇到日志、压缩包、数据库文件会把整个面板拖慢。这里只读常见的源码/配置/文档，
 * 并且单文件超过 200KB 直接跳过——再大的文件行号也没法在编辑器里定位。
 * 每文件最多 3 条、总共最多 80 条，避免一个关键词在压缩版本里命中上千行。
 */
const GREP_MAX_FILE_BYTES = 200 * 1024
const GREP_MAX_PER_FILE = 3
const GREP_MAX_HITS = 80

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.jsonc',
  '.html', '.htm', '.xml', '.vue', '.svelte', '.astro',
  '.css', '.scss', '.sass', '.less',
  '.md', '.markdown', '.txt',
  '.java', '.kt', '.kts', '.groovy', '.gradle',
  '.py', '.rb', '.go', '.rs', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.swift', '.lua', '.r', '.sql',
  '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env',
])
const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'readme', 'license', 'gitignore', 'env'])

function isTextCandidate(name) {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot >= 0) return TEXT_EXTENSIONS.has(lower.slice(dot))
  return TEXT_NAMES.has(lower)
}

// 内容搜索解码：先看 BOM，再尝试严格 UTF-8，失败后按 GBK 解（中文 Windows 常见）。
function decodeSearchText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2))
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2))
  }
  const body =
    buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
      ? buffer.subarray(3)
      : buffer
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    try {
      return new TextDecoder('gbk').decode(body)
    } catch {
      return body.toString('utf8')
    }
  }
}

// 把用户输入编译成正则：支持「精确大小写 / 整词 / 正则」三个开关。
// 非正则模式下输入按字面量处理，避免 . * 等字符被当成元字符；
// 三个开关都在这里合成同一个正则，搜索循环里只调 test()，不做两套分支。
function createMatcher(query, options = {}) {
  const caseSensitive = Boolean(options.caseSensitive)
  const wholeWord = Boolean(options.wholeWord)
  const regex = Boolean(options.regex)
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (wholeWord) source = `\\b(?:${source})\\b`
  try {
    return new RegExp(source, caseSensitive ? '' : 'i')
  } catch {
    return null
  }
}

export async function searchText(target, query, limit = 60, options = {}) {
  return (await searchWorkspace(target, query, { ...options, contentLimit: limit })).content
}

function compareFileHits(left, right) {
  return right.score - left.score ||
    left.name.length - right.name.length ||
    left.rel.length - right.rel.length ||
    left.rel.localeCompare(right.rel)
}

function scoreFilename(name, keyword) {
  const lower = name.toLowerCase()
  if (lower === keyword) return 100
  if (lower.startsWith(keyword)) return 80
  return lower.includes(keyword) ? 60 : 0
}

/** One bounded walk serves both filename and content search. Results are ranked across all visited entries. */
export async function searchWorkspace(target, query, options = {}) {
  const keyword = String(query || '').trim()
  const lowerKeyword = keyword.toLowerCase()
  const fileLimit = options.fileLimit === undefined ? 0 :
    Math.min(Math.max(Math.trunc(Number(options.fileLimit) || FIND_DEFAULT_LIMIT), 1), 80)
  const contentLimit = options.contentLimit === undefined ? 0 :
    Math.min(Math.max(Math.trunc(Number(options.contentLimit) || 60), 1), GREP_MAX_HITS)
  const matcher = keyword && contentLimit ? createMatcher(keyword, options) : null
  const signal = options.signal
  const ranked = []
  const items = []
  let dirs = 0
  let scanned = 0
  let visited = 0
  let fileOverflow = false
  let contentOverflow = false
  let omittedLines = false
  let depthLimit = false
  let cutoff = false
  const started = Date.now()
  const root = resolve(target || '')
  const info = keyword && !signal?.aborted ? await stat(root).catch(() => null) : null
  const queue = info?.isDirectory() ? [{ dir: root, depth: 0 }] : []
  const expired = () => signal?.aborted || Date.now() - started >= FIND_MAX_MS

  for (let head = 0; head < queue.length; head += 1) {
    if (dirs >= FIND_MAX_DIRS || expired()) {
      cutoff = true
      break
    }
    const current = queue[head]
    dirs += 1
    const entries = await readdir(current.dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (expired() || visited >= FIND_MAX_SCAN) {
        cutoff = true
        break
      }
      visited += 1
      if (isHiddenEntry(entry.name, SKIP_DIRS)) continue
      if (entry.isDirectory()) {
        if (current.depth < FIND_MAX_DEPTH) {
          queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 })
        } else depthLimit = true
        continue
      }
      if (!entry.isFile()) continue
      scanned += 1
      const name = entry.name
      const score = fileLimit ? scoreFilename(name, lowerKeyword) : 0
      const searchContent = matcher && !contentOverflow && isTextCandidate(name)
      if (!score && !searchContent) continue
      const full = join(current.dir, name)
      const rel = relative(root, full).replace(/\\/g, '/')
      if (score) {
        const hit = { path: full, name, rel, score }
        if (ranked.length === fileLimit) fileOverflow = true
        if (ranked.length < fileLimit || compareFileHits(hit, ranked.at(-1)) < 0) {
          const index = ranked.findIndex((item) => compareFileHits(hit, item) < 0)
          ranked.splice(index === -1 ? ranked.length : index, 0, hit)
          if (ranked.length > fileLimit) ranked.pop()
        }
      }
      if (!searchContent) continue
      const fileInfo = await stat(full).catch(() => null)
      if (!fileInfo || fileInfo.size > GREP_MAX_FILE_BYTES || expired()) continue
      const buffer = await readFile(full, { signal }).catch(() => null)
      if (!buffer || buffer.subarray(0, 2048).includes(0)) continue
      const content = decodeSearchText(buffer)
      if (!matcher.test(content)) continue
      const lines = content.split(/\r?\n/)
      let found = 0
      for (let index = 0; index < lines.length; index += 1) {
        if (expired()) {
          cutoff = true
          break
        }
        if (!matcher.test(lines[index])) continue
        if (found === GREP_MAX_PER_FILE) {
          omittedLines = true
          break
        }
        if (items.length === contentLimit) {
          contentOverflow = true
          break
        }
        found += 1
        items.push({
          path: full,
          name,
          rel,
          line: index + 1,
          text: lines[index].replace(/\s+/g, ' ').trim().slice(0, 200),
        })
      }
      if (cutoff) break
    }
    if (cutoff || (contentOverflow && !fileLimit)) break
  }

  const ms = Date.now() - started
  const invalidRegex = Boolean(keyword && contentLimit && !matcher)
  return {
    files: {
      ok: true,
      items: ranked.map(({ path, name, rel }) => ({ path, name, rel })),
      scanned, dirs, truncated: cutoff || depthLimit || fileOverflow, ms,
    },
    content: {
      ok: !invalidRegex,
      ...(invalidRegex ? { error: '正则表达式无效' } : {}),
      items, scanned, dirs, truncated: cutoff || depthLimit || contentOverflow || omittedLines, ms,
    },
  }
}
