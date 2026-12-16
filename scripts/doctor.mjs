import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const appData = process.env.APPDATA
  || (process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : join(homedir(), '.config'))
const source = process.env.PERSON_WORKBENCH_DEV_PLUGIN || resolve(root, 'plugins', 'dsh-dev-workbench')
const home = process.env.PERSON_WORKBENCH_DSH_HOME || join(appData, 'Person Workbench', 'dsh')
const profile = join(home, 'profiles', 'web')
const recordPath = join(appData, 'Person Workbench', 'dsh-engine.json')

let failed = false
let warned = false

function ok(label, detail = '') {
  console.log(`[ok]   ${label}${detail ? `  ${detail}` : ''}`)
}
function warn(label, detail = '') {
  warned = true
  console.log(`[warn] ${label}${detail ? `  ${detail}` : ''}`)
}
function fail(label, detail = '') {
  failed = true
  console.log(`[fail] ${label}${detail ? `  ${detail}` : ''}`)
}

function versionOf(executable) {
  try {
    const out = execFileSync(executable, ['-v'], { encoding: 'utf8', windowsHide: true }).trim()
    const match = out.match(/^v?(\d+\.\d+\.\d+)/)
    return match ? match[1] : null
  } catch {
    return null
  }
}

function nodeIsEnough(executable) {
  const version = versionOf(executable)
  if (!version) return false
  const [major, minor, patch] = version.split('.').map(Number)
  // 与 @deepseek-ai/dsh 的 engines.node `^24.22.3 || >=26.13.1` 保持一致。
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 3)
  if (major === 26) return minor > 13 || (minor === 13 && patch >= 1)
  return major > 26
}

console.log(`person-workbench doctor\n`)
const current = process.versions.node
if (Number(current.split('.')[0]) >= 22) ok('当前 Node（构建/安装）', `v${current}`)
else fail('当前 Node 需要 >=22', `v${current}`)

const electron = join(
  root,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? 'Electron.app/Contents/MacOS/Electron'
      : 'electron',
)
if (existsSync(electron)) ok('Electron 二进制')
else fail('Electron 二进制缺失', '执行 npm install 或 npm run postinstall')

const dshBin = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
if (existsSync(dshBin)) ok('@deepseek-ai/dsh 引擎包')
else fail('@deepseek-ai/dsh 缺失', '执行 npm install')

const nodeCandidates = [
  process.env.PERSON_WORKBENCH_DSH_NODE,
  process.env.DSH_NODE,
  process.env.ProgramFiles ? join(process.env.ProgramFiles, 'nodejs', 'node.exe') : null,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe') : null,
  'D:\\deepseek-harness-0.3.0\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\node.exe',
  '/usr/local/bin/node',
  '/opt/homebrew/bin/node',
].filter(Boolean)
let runtimeNode = nodeCandidates.find((candidate) => existsSync(candidate) && nodeIsEnough(candidate)) ?? null
if (!runtimeNode) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', process.platform === 'win32' ? ['node.exe'] : ['node'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    runtimeNode = out.split(/\r?\n/).map((line) => line.trim()).find((line) => line && nodeIsEnough(line)) ?? null
  } catch {
    runtimeNode = null
  }
}
if (runtimeNode) ok('DSH 运行时 Node', `v${versionOf(runtimeNode)}  ${runtimeNode}`)
else fail('找不到 Node 24.22.3+ 或 26.13.1+', '设置 PERSON_WORKBENCH_DSH_NODE 指向满足要求的 Node 可执行文件')

if (existsSync(join(source, 'package.json'))) {
  let version = '?'
  try {
    version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version ?? '?'
  } catch {
    // 版本读不到不影响路径检查
  }
  ok('开发工作台插件源码', `v${version}  ${source}`)
} else {
  fail('开发工作台插件源码不存在', source)
}

if (!existsSync(join(profile, 'package.json'))) {
  warn('DSH profile 还没创建', `先运行一次 npm run dev，再执行 npm run link:dev-workbench`)
} else {
  try {
    const pkg = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
    const dependency = pkg?.dependencies?.['dsh-dev-workbench']
    const bundles = pkg?.dsh?.profile?.bundles ?? []
    if (dependency) ok('profile 依赖', dependency)
    else fail('profile 未登记 dsh-dev-workbench', '执行 npm run link:dev-workbench')
    if (bundles.includes('dsh-dev-workbench')) ok('profile bundle 已启用')
    else fail('profile bundle 未启用', '执行 npm run link:dev-workbench')

    const linkPath = join(profile, 'node_modules', 'dsh-dev-workbench')
    if (!existsSync(linkPath)) {
      fail('profile 里没有插件链接', '执行 npm run link:dev-workbench')
    } else if (lstatSync(linkPath).isSymbolicLink()) {
      const target = realpathSync(linkPath)
      if (target.toLowerCase() === realpathSync(source).toLowerCase()) ok('插件链接', `→ ${target}`)
      else fail('插件链接指向了别处', target)
    } else {
      warn('profile 里的插件不是链接', linkPath)
    }
  } catch (error) {
    fail('profile package.json 解析失败', error instanceof Error ? error.message : String(error))
  }
}

if (existsSync(recordPath)) {
  try {
    const record = JSON.parse(readFileSync(recordPath, 'utf8'))
    let alive = false
    try {
      process.kill(Number(record.pid), 0)
      alive = true
    } catch {
      alive = false
    }
    if (alive) ok('引擎记录（进程运行中）', `pid=${record.pid} port=${record.port}`)
    else warn('旧引擎记录（进程已退出）', `pid=${record.pid}；启动时会自动忽略/重写`)
  } catch {
    warn('引擎记录无法解析', recordPath)
  }
} else {
  ok('没有遗留的引擎记录')
}

console.log('')
if (failed) {
  console.log('结果：有阻塞项，按上面 [fail] 处理后再试。')
  process.exit(1)
}
if (warned) {
  console.log('结果：可运行，但先处理上面的 [warn]。')
  process.exit(0)
}
console.log('结果：安装检查通过。运行 npm run dev 启动；首次在右侧登录 DSH。')
