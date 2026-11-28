import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

// Keep editable previews inside the Host's 256 KiB JSON request budget.
const EDIT_LIMIT = 96 * 1024
function decode(buffer) {
  if (buffer.includes(0)) return null
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer) }
  catch { return null }
}

export async function mergeFile(root, body, run) {
  const file = body.file
  const raw = await run(['ls-files', '-u', '-z', '--', file])
  const stages = new Map()
  for (const row of raw.split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t')
    if (row.slice(tab + 1) !== file) continue
    const [mode, oid, stage] = row.slice(0, tab).split(' ')
    if (!['100644', '100755'].includes(mode)) throw new Error('此冲突涉及链接或子模块，请在 Git 中处理')
    stages.set(stage, oid)
  }
  if (!stages.size) throw new Error('文件的冲突状态已变化，请刷新')
  const target = join(root, file)
  const parent = await realpath(dirname(target))
  if (relative(await realpath(root), parent).split(/[\\/]/).includes('..')) throw new Error('文件超出仓库范围')
  const info = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (info && !info.isFile()) throw new Error('仅支持普通文件')
  const hash = createHash('sha256').update(raw).update(info ? 'present' : 'absent')
  let content = null
  if (info && info.size <= EDIT_LIMIT) {
    const buffer = await readFile(target)
    hash.update(buffer)
    content = decode(buffer)
  } else if (info) {
    for await (const chunk of createReadStream(target)) hash.update(chunk)
  }
  const version = hash.digest('hex')
  async function side(stage) {
    const oid = stages.get(stage)
    if (!oid) return { exists: false, text: null }
    const size = Number(await run(['cat-file', '-s', oid]))
    const text = size <= EDIT_LIMIT ? decode(await run(['cat-file', 'blob', oid], false, 'buffer')) : null
    return { exists: true, text }
  }
  if (body.action === 'conflict') {
    const [base, ours, theirs] = await Promise.all([side('1'), side('2'), side('3')])
    return { base, ours, theirs, content, version }
  }
  if (version !== body.version) throw new Error('文件已被其他操作修改，请刷新后重新解决')
  if (body.choice === 'ours' || body.choice === 'theirs') {
    const stage = body.choice === 'ours' ? '2' : '3'
    if (!stages.has(stage)) { await run(['rm', '--', file]); return { ok: true } }
    await run(['checkout', '--' + body.choice, '--', file])
  } else if (body.choice === 'edited' && content !== null && typeof body.text === 'string') {
    if (/^(<{7,}|={7,}|>{7,}|\|{7,})(?:\s|$)/m.test(body.text)) throw new Error('合并结果仍含冲突标记')
    const tmp = join(parent, '.merge-' + randomUUID())
    try {
      await writeFile(tmp, body.text, { flag: 'wx', mode: info.mode })
      await rename(tmp, target)
    } finally { await rm(tmp, { force: true }) }
  } else throw new Error('请选择要保留的版本')
  await run(['add', '--', file])
  return { ok: true }
}
