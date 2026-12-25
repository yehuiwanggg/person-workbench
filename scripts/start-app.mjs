import { execFileSync, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILD_IN_PROGRESS_PATH, inspectBuildFreshness } from './build-freshness.mjs'

/**
 * 双击启动器（启动.cmd / 启动.vbs）背后的实际入口。
 *
 * 启动顺序：
 * 1. 确认 Electron 二进制与插件链接就绪（已就绪时直接跳过，不重复跑脚本）；
 * 2. 产物比源码新时跳过构建，源码/依赖/配置变化才重新构建；
 * 3. 以 --skipBuild 交给 electron-vite preview 启动 Electron。
 *    避免每次双击都完整构建三个目标（实测渲染层约需十几到三十秒）。
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const startedAt = Date.now()
const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

function log(message) {
  console.log(`[启动 +${((Date.now() - startedAt) / 1000).toFixed(2)}s] ${message}`)
}

/** 需要重新构建时显示一个非交互小提示窗；主窗口出现后由脚本自己关闭。 */
function showBuildSplash() {
  if (process.platform !== 'win32') return null
  const script = join(root, 'scripts', 'startup-splash.ps1')
  if (!existsSync(script)) return null
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script],
      { cwd: root, stdio: 'ignore', windowsHide: true },
    )
    child.on('error', () => undefined)
    return child
  } catch {
    return null
  }
}

if (!existsSync(cli)) {
  console.error('electron-vite 未安装，请先在项目目录执行 npm install。')
  process.exit(1)
}

// electron-vite 依赖 node_modules/electron/path.txt 定位二进制；
// npm install 中断后常留下 dist 却没有 path.txt，启动会报“Electron uninstall”。
const electronDir = join(root, 'node_modules', 'electron')
const platformPath =
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'
const electronExecutable = join(electronDir, 'dist', platformPath)
let electronReady = existsSync(electronExecutable)
if (electronReady) {
  try {
    electronReady = readFileSync(join(electronDir, 'path.txt'), 'utf8').trim() === platformPath
  } catch {
    electronReady = false
  }
}
if (!electronReady) {
  log('补齐 Electron 运行文件')
  execFileSync(process.execPath, [join(root, 'scripts', 'ensure-electron.mjs')], { cwd: root, stdio: 'inherit' })
}

// profile 由首次 `npm run dev` 创建；还没有 profile 时跳过链接，等首次启动后再补。
const home =
  process.env.PERSON_WORKBENCH_DSH_HOME || join(process.env.APPDATA || '', 'Person Workbench', 'dsh')

function pluginSources() {
  return [
    {
      name: 'dsh-dev-workbench',
      source: process.env.PERSON_WORKBENCH_DEV_PLUGIN || join(root, 'plugins', 'dsh-dev-workbench'),
    },
    { name: 'dsh-remote-bridge', source: join(root, 'plugins', 'dsh-remote-bridge') },
    { name: 'dsh-remote-gateway', source: join(root, 'plugins', 'dsh-remote-gateway') },
  ]
}

/** 链接和 profile package.json 都正确时不重复执行两个链接脚本。 */
function pluginsReady() {
  const profile = join(home, 'profiles', 'web')
  const packagePath = join(profile, 'package.json')
  if (!existsSync(packagePath)) return true
  let pkg
  try {
    pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  } catch {
    return false
  }
  const deps = pkg.dependencies ?? {}
  const bundles = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
  for (const { name, source } of pluginSources()) {
    if (!existsSync(join(source, 'package.json'))) return false
    if (deps[name] !== `link:${source.replace(/\\/g, '/')}`) return false
    if (!bundles.includes(name)) return false
    try {
      const entry = lstatSync(join(profile, 'node_modules', name))
      if (!entry.isSymbolicLink()) return false
      if (realpathSync(join(profile, 'node_modules', name)).toLowerCase() !== realpathSync(source).toLowerCase()) return false
    } catch {
      return false
    }
  }
  return true
}

if (!pluginsReady()) {
  log('更新插件链接')
  for (const script of ['link-dev-workbench.mjs', 'link-remote-bridge.mjs']) {
    execFileSync(process.execPath, [join(root, 'scripts', script)], { cwd: root, stdio: 'inherit' })
  }
}

const freshness = inspectBuildFreshness(root)
let splash = null
if (freshness.fresh) {
  log('构建产物已是最新，跳过构建')
} else {
  log(`${freshness.reason}，开始构建（源码有变化时需要重新构建，可能需要几十秒）`)
  splash = showBuildSplash()
  const marker = join(root, BUILD_IN_PROGRESS_PATH)
  const buildStartedAt = Date.now()
  mkdirSync(join(root, 'out'), { recursive: true })
  writeFileSync(marker, new Date().toISOString(), 'utf8')
  try {
    execFileSync(process.execPath, [cli, 'build'], { cwd: root, stdio: 'inherit' })
  } catch (error) {
    console.error('[启动] 构建失败，未完成标记已保留，下次启动会重试构建。')
    splash?.kill()
    process.exit(error?.status ?? 1)
  }
  rmSync(marker, { force: true })
  log(`构建完成（${((Date.now() - buildStartedAt) / 1000).toFixed(1)}s）`)
}

log('启动 Electron')
const child = spawn(process.execPath, [join(root, 'scripts', 'electron-vite.mjs'), 'preview', '--skipBuild'], {
  cwd: root,
  stdio: 'inherit',
})
child.on('exit', (code) => {
  splash?.kill()
  process.exit(code ?? 0)
})
child.on('error', (error) => {
  console.error(error.message)
  splash?.kill()
  process.exit(1)
})
