import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Workbench } from '../index.js'
import { restoreArtifacts } from '../lib/artifacts.js'
import { sourceControl } from '../lib/source-control.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'workbench-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('source control keeps staged and unstaged changes distinct before the first commit', async t => {
  const path = await fixture(t)
  const file = '示例 [1].txt'
  const git = (action, extra = {}) => sourceControl({ path, action, ...extra })
  try {
    assert.equal((await git('status')).isRepo, false)
  } catch (error) {
    if (!error.message.includes('未检测到 Git')) throw error
    return t.skip('需要本机 Git')
  }
  await git('init')
  await writeFile(join(path, file), 'first\n')
  assert.match((await git('diff', { file, untracked: true })).text, /\+first/)
  await git('stage', { file })
  await writeFile(join(path, file), 'second\n')
  assert.deepEqual((await git('status')).files, [{ path: file, index: 'A', worktree: 'M' }])
  assert.match((await git('diff', { file, staged: true })).text, /\+first/)
  assert.match((await git('diff', { file })).text, /\+second/)
  await git('unstage', { file })
  assert.equal((await git('status')).files[0].index, '?')
  assert.equal(await readFile(join(path, file), 'utf8'), 'second\n')
})

test('a damaged second artifact leaves the original outputs intact', async t => {
  const root = await fixture(t)
  const snapshot = join(root, 'snapshot')
  const dirs = ['dist', 'build'].map(rel => ({ rel, files: 1, bytes: 3, verified: true }))
  for (const { rel } of dirs) {
    await mkdir(join(root, rel))
    await mkdir(join(snapshot, rel), { recursive: true })
    await writeFile(join(root, rel, 'app'), 'old')
    await writeFile(join(snapshot, rel, 'app'), rel === 'build' ? '' : 'new')
  }
  const restore = () => restoreArtifacts(root, snapshot, dirs, ['dist', 'build'])
  await assert.rejects(restore(), /清单/)
  for (const { rel } of dirs) assert.equal(await readFile(join(root, rel, 'app'), 'utf8'), 'old')
  await writeFile(join(snapshot, 'build', 'app'), 'new')
  await restore()
  for (const { rel } of dirs) assert.equal(await readFile(join(root, rel, 'app'), 'utf8'), 'new')
})

test('concurrent saves preserve the final state after reload', async t => {
  const wb = new Workbench({}, {})
  wb.file = join(await fixture(t), 'state.json')
  const writes = []
  for (let i = 0; i < 20; i++) {
    wb.state.notify.webhook = String(i)
    writes.push(wb.save())
  }
  await Promise.all(writes)
  const reopened = new Workbench({}, {})
  reopened.file = wb.file
  await reopened.load()
  assert.equal(reopened.state.notify.webhook, '19')
})

test('resolve a Git conflict, reject a stale edit, and preserve unrelated files', async t => {
  const path = await fixture(t)
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try { git('--version') } catch { return t.skip('需要 Git') }
  git('init', '-b', 'main')
  git('config', 'user.name', 'Workbench Test')
  git('config', 'user.email', 'test@example.invalid')
  const file = 'merge.txt'
  const target = join(path, file)
  await writeFile(target, 'base\n')
  git('add', '--', file); git('commit', '-m', 'base')
  git('checkout', '-b', 'incoming')
  await writeFile(target, 'incoming\n')
  git('commit', '-am', 'incoming')
  git('checkout', 'main')
  await writeFile(target, 'current\n')
  git('commit', '-am', 'current')
  assert.throws(() => git('merge', 'incoming'))
  const call = (action, extra = {}) => sourceControl({ path, file, action, ...extra })
  const snapshot = await call('conflict')
  assert.match(snapshot.base.text, /base/)
  assert.match(snapshot.ours.text, /current/)
  assert.match(snapshot.theirs.text, /incoming/)
  await writeFile(target, 'external edit\n')
  await assert.rejects(call('resolve', { version: snapshot.version, choice: 'ours' }), /修改/)
  const next = await call('conflict')
  await writeFile(join(path, 'untouched.txt'), 'untracked')
  await call('resolve', { version: next.version, choice: 'edited', text: 'combined\n' })
  assert.equal(git('ls-files', '-u'), '')
  assert.equal(git('show', ':merge.txt'), 'combined\n')
  assert.equal(git('ls-files', '--', 'untouched.txt'), '')
})

test('Git workspace browses revisions and manages branches, tags, stash and the index', async t => {
  const path = await fixture(t)
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', args, { cwd:path, encoding:'utf8', stdio:['ignore','pipe','pipe'] })
  try { git('--version') } catch { return t.skip('需要 Git') }
  git('init','-b','main')
  const call = (action, extra = {}) => sourceControl({path,action,...extra})
  assert.deepEqual((await call('history',{tab:'graph'})).commits, [])
  await writeFile(join(path,'settings.ts'),'export const retries = 2\n')
  await call('stage-group',{files:['settings.ts']})
  await call('unstage-group',{files:['settings.ts']})
  assert.match(git('status','--porcelain'),/^\?\?/)
  await call('stage-group',{files:['settings.ts']})
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial settings')
  git('config','user.name','Test'); git('config','user.email','test@example.invalid')
  await call('branch-create',{name:'topic'})
  await call('branch-switch',{name:'main'})
  await call('tag-create',{name:'v-test'})
  const refs = await call('references')
  assert.deepEqual(refs.branches,['main','topic'])
  assert.deepEqual(refs.tags,['v-test'])
  const {commits} = await call('history',{tab:'file',file:'settings.ts'})
  assert.equal(commits[0].author,'Test')
  assert.deepEqual((await call('commit-files',{id:commits[0].id})).files,['settings.ts'])
  assert.match((await call('commit-diff',{id:commits[0].id,file:'settings.ts'})).text,/\+export const/)
  await writeFile(join(path,'settings.ts'),'export const retries = 3\n')
  await call('stash-save',{name:'increase retries'})
  const stash = (await call('references')).stash[0]
  await call('stash-apply',{id:stash[0]})
  assert.match(await readFile(join(path,'settings.ts'),'utf8'),/retries = 3/)
})
