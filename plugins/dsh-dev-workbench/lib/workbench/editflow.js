// 代码编辑流：把「AI 正在改哪个文件、改了哪些行」在工具调用发生的当下推给壳。
//
// 为什么不用 workspace/changes：宿主那条事件是在一个 turn 收尾时（stopping / turn/end）
// 才 append 一次汇总，属于「事后再看」。而 tool/call 是每调一个工具就有一条，参数里
// 已经带着 write 的全文、edit 的 old/new_string、apply_patch 的补丁文本，足够在文件
// 真正落盘之前算出这次要加/要删哪些行。
//
// 粒度说明：DSH 的工具参数是整块到达的，没有逐字符流，所以这里的「实时」= 每次工具
// 调用（通常几秒一次），不是逐字。想让面板逐字打字，得改引擎的事件模型，不做。
import { readFileSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { clip } from '../shared.js'

/** 单次最多展示的差异行数：面板是「看一眼」的 HUD，不是 diff 查看器。 */
const MAX_ROWS = 160
/** 超过这个大小的文件不读旧内容（只报路径和工具），big file 的 diff 没有意义。 */
const MAX_FILE_BYTES = 512 * 1024
/** 中间段超过这个规模就不做 LCS，整段当替换处理，避免矩阵撑爆内存。 */
const LCS_BUDGET = 200_000
/** 最近保留多少条编辑记录给后打开面板的客户端补历史。 */
const RING = 40

/** 会改文件的工具。read/view 之类只读工具不进来，否则面板会被「正在看文件」刷屏。 */
const EDIT_TOOLS = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])

/** 敏感文件只报「改了什么文件」，不把内容推给渲染层。 */
const SECRET_PATTERN = /(^\.env|\.pem$|\.key$|id_rsa|id_ed25519|credential|secret|token)/i

const LANGUAGE_BY_EXT = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript',
  '.mjs': 'javascript', '.cjs': 'javascript', '.json': 'json', '.css': 'css',
  '.scss': 'scss', '.less': 'less', '.html': 'xml', '.htm': 'xml', '.vue': 'xml',
  '.xml': 'xml', '.md': 'markdown', '.py': 'python', '.java': 'java', '.kt': 'kotlin',
  '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php', '.sh': 'bash',
  '.yml': 'yaml', '.yaml': 'yaml', '.sql': 'sql', '.ps1': 'powershell',
  '.cmd': 'dos', '.bat': 'dos', '.dockerfile': 'dockerfile', '.toml': 'ini',
}

export function languageFor(file) {
  const lower = String(file || '').toLowerCase()
  if (lower.endsWith('dockerfile')) return 'dockerfile'
  return LANGUAGE_BY_EXT[extname(lower)] || 'plaintext'
}

function splitLines(text) {
  const value = String(text ?? '')
  if (!value) return []
  const lines = value.split(/\r?\n/)
  // 文件末尾的换行不算一行：否则每份带结尾换行的文件都会被多算一条新增。
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** 标准 LCS 回溯：返回 ctx/add/del 行，保持原顺序，输出可以直接按行渲染。 */
function lcsRows(a, b) {
  const n = a.length
  const m = b.length
  const width = m + 1
  const dp = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
    }
  }
  const rows = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ t: 'ctx', text: a[i] })
      i += 1
      j += 1
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      rows.push({ t: 'del', text: a[i] })
      i += 1
    } else {
      rows.push({ t: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) { rows.push({ t: 'del', text: a[i] }); i += 1 }
  while (j < m) { rows.push({ t: 'add', text: b[j] }); j += 1 }
  return rows
}

/**
 * 行级差异。先削掉公共前后缀，只对真正变化的中段做 LCS——一次 edit 通常只改几行，
 * 这样既快又能保留准确的上下文；整文件重写才会走到「整段替换」的快路径。
 */
export function diffRows(before, after, limit = MAX_ROWS) {
  const a = splitLines(before)
  const b = splitLines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  // 两边完全一致：没有改动就不该冒出上下文行，面板只显示真正的变化。
  if (midA.length === 0 && midB.length === 0) return { added: 0, deleted: 0, rows: [], truncated: false }
  let rows
  if (midA.length * midB.length > LCS_BUDGET) {
    rows = [...midA.map((text) => ({ t: 'del', text })), ...midB.map((text) => ({ t: 'add', text }))]
  } else {
    rows = lcsRows(midA, midB)
  }
  const added = rows.reduce((sum, row) => sum + (row.t === 'add' ? 1 : 0), 0)
  const deleted = rows.reduce((sum, row) => sum + (row.t === 'del' ? 1 : 0), 0)
  const contextBefore = a.slice(Math.max(0, start - 2), start).map((text) => ({ t: 'ctx', text }))
  const contextAfter = a.slice(endA, Math.min(a.length, endA + 2)).map((text) => ({ t: 'ctx', text }))
  const full = [...contextBefore, ...rows, ...contextAfter]
  const truncated = full.length > limit
  return { added, deleted, rows: truncated ? full.slice(0, limit) : full, truncated }
}

function readText(file) {
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    return readFileSync(file, 'utf8')
  } catch {
    // 文件还不存在（新建）很正常，按空文件处理。
    return null
  }
}

function parseArgs(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function resolveTarget(cwd, file) {
  const raw = String(file || '').trim()
  if (!raw) return ''
  return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
}

function displayOf(cwd, absolute) {
  const rel = relative(cwd, absolute)
  return rel && !rel.startsWith('..') ? rel.split('\\').join('/') : absolute
}

/** apply_patch 的补丁文本拆成逐文件的 hunk，行数按 +/- 前缀统计。 */
function patchTargets(patch, cwd) {
  const targets = []
  let current = null
  for (const line of splitLines(patch)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      current = {
        mode: header[1],
        path: resolveTarget(cwd, header[2].trim()),
        rows: [],
        added: 0,
        deleted: 0,
      }
      targets.push(current)
      continue
    }
    if (!current) continue
    if (line.startsWith('*** ')) continue
    if (line.startsWith('+')) {
      current.added += 1
      if (current.rows.length < MAX_ROWS) current.rows.push({ t: 'add', text: line.slice(1) })
    } else if (line.startsWith('-')) {
      current.deleted += 1
      if (current.rows.length < MAX_ROWS) current.rows.push({ t: 'del', text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      if (current.rows.length < MAX_ROWS) current.rows.push({ t: 'ctx', text: line.slice(1) })
    }
  }
  return targets
}

function baseItem({ callId, sessionId, tool, path: file, cwd, added, deleted, rows, truncated, masked, at }) {
  return {
    id: randomUUID(),
    callId,
    sessionId,
    at,
    tool,
    path: file,
    display: displayOf(cwd, file),
    name: basename(file),
    language: languageFor(file),
    status: 'writing',
    added,
    deleted,
    rows: masked ? [] : rows,
    truncated,
    masked: Boolean(masked),
  }
}

/**
 * 把一次 tool/call 变成一条（或多条）编辑记录。
 * 返回的数组会挂到 ring 里并广播；工具结果到达时再按 callId 改成 done/failed。
 */
export function describeEditCall({ name, arguments: rawArgs, cwd, sessionId, callId, at }) {
  if (!EDIT_TOOLS.has(name)) return []
  const args = parseArgs(rawArgs)
  const items = []

  if (name === 'write') {
    const file = resolveTarget(cwd, args.file_path)
    if (!file) return []
    const content = typeof args.content === 'string' ? args.content : ''
    const before = readText(file) ?? ''
    const diff = diffRows(before, content)
    items.push(baseItem({
      callId, sessionId, tool: name, path: file, cwd, at,
      added: diff.added, deleted: diff.deleted, rows: diff.rows, truncated: diff.truncated,
      masked: SECRET_PATTERN.test(basename(file)),
    }))
    return items
  }

  if (name === 'edit' || name === 'str_replace_editor') {
    const file = resolveTarget(cwd, args.file_path || args.path)
    if (!file) return []
    const oldText = typeof args.old_string === 'string' ? args.old_string : typeof args.old_str === 'string' ? args.old_str : ''
    const newText = typeof args.new_string === 'string' ? args.new_string : typeof args.new_str === 'string' ? args.new_str : ''
    const before = readText(file) ?? ''
    let after = before
    if (oldText && before.includes(oldText)) {
      after = args.replace_all
        ? before.split(oldText).join(newText)
        : before.slice(0, before.indexOf(oldText)) + newText + before.slice(before.indexOf(oldText) + oldText.length)
    } else {
      // 磁盘内容和 old_string 对不上（已经被别的步骤改过）：只 diff 参数本身，
      // 至少让用户看到「这次打算改成什么样」，不要因为读不到旧文件就什么都不显示。
      after = newText
    }
    const diff = diffRows(oldText && before.includes(oldText) ? before : oldText, after)
    items.push(baseItem({
      callId, sessionId, tool: name, path: file, cwd, at,
      added: diff.added, deleted: diff.deleted, rows: diff.rows, truncated: diff.truncated,
      masked: SECRET_PATTERN.test(basename(file)),
    }))
    return items
  }

  if (name === 'apply_patch') {
    const patch = typeof args.input === 'string' ? args.input : typeof args.patch === 'string' ? args.patch : ''
    for (const target of patchTargets(patch, cwd)) {
      items.push(baseItem({
        callId, sessionId, tool: name, path: target.path, cwd, at,
        added: target.added, deleted: target.deleted, rows: target.rows,
        truncated: target.rows.length >= MAX_ROWS,
        masked: SECRET_PATTERN.test(basename(target.path)),
      }))
    }
    return items
  }

  return []
}

export function ingestCodeEdit(session, event) {
  if (!event || (event.type !== 'tool/call' && event.type !== 'tool/result')) return
  if (!Array.isArray(this.codeFlow)) this.codeFlow = []

  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const sessionId = session && session.id ? String(session.id) : ''
  const cwd = (session && typeof session.cwd === 'string' && session.cwd)
    || (session && session.header && typeof session.header.cwd === 'string' && session.header.cwd)
    || process.cwd()
  const at = Number(event.time) || Date.now()

  if (event.type === 'tool/call') {
    const callId = String(data.callId || '')
    const items = describeEditCall({
      name: String(data.name || ''),
      arguments: data.arguments,
      cwd,
      sessionId,
      callId,
      at,
    })
    for (const item of items) {
      this.codeFlow.push(item)
      if (this.codeFlow.length > RING) this.codeFlow.splice(0, this.codeFlow.length - RING)
      this.broadcast({ type: 'edit', item })
    }
    return
  }

  // tool/result：只有结果回来才知道这次到底成功没有，状态从「写入中」改成终态。
  const source = data.message && data.message.source && typeof data.message.source === 'object' ? data.message.source : {}
  const callId = String(source.callId || '')
  if (!callId) return
  const failed = Boolean(data.error)
  const error = failed ? clip(String(data.error.reason || data.error.name || '工具失败'), 400) : ''
  let touched = false
  for (const item of this.codeFlow) {
    if (item.callId !== callId || item.status !== 'writing') continue
    item.status = failed ? 'failed' : 'done'
    if (error) item.error = error
    touched = true
    this.broadcast({ type: 'edit', item })
  }
  // 面板晚打开时补不到历史：ring 里已经有终态，/edit-flow 直接读就行。
  if (!touched) return
}

export function readCodeFlow(limit) {
  const list = Array.isArray(this.codeFlow) ? this.codeFlow : []
  const max = Math.max(1, Math.min(Number(limit) || 20, RING))
  return list.slice(-max)
}

export const codeFlowMethods = { ingestCodeEdit, readCodeFlow }