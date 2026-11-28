import { mergeFile } from './merge-file.js'
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

async function gitExecutable() {
  const dirs = (process.env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, ''))
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (base) dirs.push(join(base, 'Git', 'cmd'))
    }
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'))
    if (process.env.USERPROFILE) dirs.push(join(process.env.USERPROFILE, 'scoop', 'apps', 'git', 'current', 'cmd'))
  }
  for (const dir of dirs.filter(isAbsolute)) {
    const exe = join(dir, process.platform === 'win32' ? 'git.exe' : 'git')
    if (await stat(exe).then(s => s.isFile(), () => false)) return exe
  }
  throw new Error('未检测到 Git，请安装后刷新')
}

export async function sourceControl(body) {
  if (typeof body.path !== 'string' || !isAbsolute(body.path)) throw new Error('项目路径无效')
  const exe = await gitExecutable()
  let cwd = body.path
  async function run(args, allowDifference = false, encoding = 'utf8') {
    try {
      return (await exec(exe, ['--literal-pathspecs', '--no-pager', ...args], {
        cwd, encoding, windowsHide: true, timeout: body.action === 'fetch' || body.action === 'commit' ? 90000 : 15000, maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      })).stdout
    } catch (error) {
      if (allowDifference && error.code === 1) return error.stdout
      throw new Error(error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'Git 输出超过 4 MB，请在 DSH 中查看' : String(error.stderr || error.message).trim())
    }
  }
  try {
    cwd = (await run(['rev-parse', '--show-toplevel'])).trimEnd()
  } catch (error) {
    if (!error.message.includes('not a git repository')) throw error
    if (body.action === 'init') { await run(['init']); return { ok: true } }
    if (body.action === 'status') return { isRepo: false, files: [], history: [] }
    throw error
  }
  if (body.action === 'init') return { ok: true }
  if (body.action === 'merge-abort') {
    // 只允许真正的 merge 中止；rebase/cherry-pick 有自己的 --abort，不能混用。
    await run(['merge', '--abort'])
    return { ok: true }
  }
  if (body.action === 'status') {
    const [raw, names, branch] = await Promise.all([
      run(['status', '--porcelain=v1', '-z', '--no-renames', '-uall']),
      run(['remote']),
      run(['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => run(['symbolic-ref', '--short', 'HEAD'])),
    ])
    const remotes = names.trim().split(/\r?\n/).filter(Boolean)
    const name = remotes.includes('origin') ? 'origin' : remotes[0]
    const hasHead = branch.trim() === 'HEAD' || Boolean((await run(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')).trim())
    const upstream = (await run(['rev-parse', '--abbrev-ref', '@{upstream}']).catch(() => '')).trim()
    const counts = upstream ? (await run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).trim().split(/\s+/).map(Number) : []
    return {
      isRepo: true, root: cwd, branch: branch.trim(), remoteName: name || 'origin',
      upstream, ahead: counts[0] ?? null, behind: counts[1] ?? null, hasHead,
      remote: name ? (await run(['remote', 'get-url', name])).trim() : '',
      files: raw.split('\0').filter(Boolean).map(row => ({ index: row[0], worktree: row[1], path: row.slice(3) })),
    }
  }
  const lines = value => value.trimEnd().split('\n').filter(Boolean)
  if (body.action === 'commit') {
    // 直接在 Git 弹窗里提交：message 来自渲染层，仍然作为独立 argv 传给 git，
    // 不经过 shell，避免引号和特殊字符被解释成命令。
    const message = typeof body.message === 'string' ? body.message.trim() : ''
    if (!message) throw new Error('请填写提交说明')
    if (message.length > 5000) throw new Error('提交说明不能超过 5000 个字符')
    const args = ['commit', '-m', message]
    if (body.amend === true) args.push('--amend')
    const output = await run(args)
    const hash = (await run(['rev-parse', '--short', 'HEAD'])).trim()
    return { ok: true, hash, output: output.slice(-4000) }
  }
  if (body.action === 'history') {
    const limit = Number.isInteger(body.limit) ? Math.max(1, Math.min(200, body.limit)) : 100
    const skip = Number.isInteger(body.skip) ? Math.max(0, body.skip) : 0
    const args = ['log', `-${limit}`, '--topo-order', '--decorate=short', '--format=%H%x00%P%x00%s%x00%an%x00%ah%x00%D']
    if (skip > 0) args.push(`--skip=${skip}`)
    if (body.tab === 'graph') args.push('--branches', '--remotes', '--tags')
    const head = await run(['rev-parse', '--verify', 'HEAD']).catch(() => '')
    if (head) args.push('HEAD')
    else if (body.tab !== 'graph') return { commits: [] }
    if (body.tab === 'file') {
      if (!body.file || typeof body.file !== 'string') return { commits: [] }
      args.push('--follow', '--', body.file)
    }
    const commits = lines(await run(args)).map(row => {
      const [id, parents, title, author, date, refs] = row.split('\0')
      return { id, parents: parents.split(' ').filter(Boolean), title, author, date, refs }
    })
    // 取满一页就认为可能还有下一页；调用方再请求会自然拿到空数组。
    return { commits, hasMore: commits.length === limit }
  }
  if (body.action === 'commit-files' || body.action === 'commit-diff') {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(body.id)) throw new Error('提交 ID 无效')
    const parents = (await run(['show', '-s', '--format=%P', body.id])).trim().split(' ').filter(Boolean)
    const args = ['diff-tree', '--root', '-r', '--no-commit-id', '--no-renames', '--no-ext-diff', '--no-textconv']
    if (body.action === 'commit-files') args.push('--name-only', '-z')
    else args.push('-p')
    if (parents[0]) args.push(parents[0])
    args.push(body.id, '--')
    if (body.action === 'commit-diff') {
      if (!body.file || typeof body.file !== 'string') throw new Error('请选择文件')
      args.push(body.file)
    }
    const output = await run(args)
    return body.action === 'commit-files' ? { files: output.split('\0').filter(Boolean) } : { text: output.slice(0, 100000), truncated: output.length > 100000 }
  }
  if (body.action === 'references') {
    const [branches, remote, tags, stash] = await Promise.all([
      run(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']), run(['remote', '-v']),
      run(['tag', '--list']), run(['stash', 'list', '--format=%H%x00%gd%x00%gs']),
    ])
    return { branches: lines(branches), remotes: lines(remote).filter(row => row.endsWith(' (fetch)')),
      tags: lines(tags), stash: lines(stash).map(row => row.split('\0')) }
  }
  if (['branch-create', 'branch-switch', 'tag-create'].includes(body.action)) {
    const name = body.name
    if (typeof name !== 'string' || !name || name.startsWith('-') || name.includes('@{')) throw new Error('名称无效')
    await run(['check-ref-format', 'refs/' + (body.action === 'tag-create' ? 'tags/' : 'heads/') + name])
    if (body.action === 'tag-create') await run(['tag', '--', name])
    else await run(body.action === 'branch-create' ? ['switch', '-c', name] : ['switch', '--no-guess', '--', name])
    return { ok: true }
  }
  if (body.action === 'fetch') { await run(['fetch', '--all']); return { ok: true } }
  if (body.action === 'remote-save') {
    if (!/^[\w][\w./-]*$/.test(body.name) || !/^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@[^:\s]+:)[^\s]+$/i.test(body.url)) throw new Error('远端名称或 URL 无效')
    const names = lines(await run(['remote']))
    await run(['remote', names.includes(body.name) ? 'set-url' : 'add', body.name, body.url])
    return { ok: true }
  }
  if (body.action === 'stash-save') { await run(['stash', 'push', '-u', '-m', String(body.name || '工作台储藏')]); return { ok: true } }
  if (body.action === 'stash-apply') {
    const ids = lines(await run(['stash', 'list', '--format=%H']))
    if (!ids.includes(body.id)) throw new Error('储藏记录已变化')
    await run(['stash', 'apply', body.id])
    return { ok: true }
  }
  const validFile = file => typeof file === 'string' && file && !isAbsolute(file) && !file.split(/[\\/]/).some(part => !part || part === '..' || part === '.')
  if (body.action === 'stage-group' || body.action === 'unstage-group') {
    if (!Array.isArray(body.files) || !body.files.length || !body.files.every(validFile)) throw new Error('文件列表无效')
    // Pass pathspecs via stdin to avoid the Windows command-line length limit.
    const args = [body.action === 'stage-group' ? 'add' : 'reset', '--pathspec-from-file=-', '--pathspec-file-nul']
    await new Promise((resolve, reject) => {
      const child = execFile(exe, ['--literal-pathspecs', ...args], { cwd, windowsHide: true, timeout: 30000 }, (error, _, stderr) =>
        error ? reject(new Error(stderr || error.message)) : resolve())
      child.stdin.on('error', reject)
      child.stdin.end(body.files.join('\0') + '\0')
    })
    return { ok: true }
  }
  const file = body.file
  if (!validFile(file)) throw new Error('文件路径无效')
  if (body.action === 'conflict' || body.action === 'resolve') return mergeFile(cwd, body, run)
  if (body.action === 'stage') await run(['add', '--', file])
  else if (body.action === 'unstage') {
    // git reset <path> 也支持尚无首次提交的索引。
    await run(['reset', '--', file])
  } else if (body.action === 'diff') {
    const opts = ['diff', '--no-color', '--no-ext-diff', '--no-textconv']
    const text = body.untracked
      ? await run([...opts, '--no-index', '--', '/dev/null', file], true)
      : await run([...opts, ...(body.staged ? ['--cached'] : []), '--', file])
    return { text: text.slice(0, 100000), truncated: text.length > 100000 }
  } else throw new Error('未知的 Git 操作')
  return { ok: true }
}
