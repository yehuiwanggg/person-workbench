import { randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const mode = process.argv[2] || 'dev'
const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

if (!existsSync(cli)) {
  console.error('electron-vite 未安装，请先执行 npm install。')
  process.exit(1)
}

// 某些终端会把 ELECTRON_RUN_AS_NODE 设成 1，Electron 会退化成 Node 进程。
const owner = randomUUID()
const env = { ...process.env, PERSON_WORKBENCH_ENGINE_OWNER: owner }
delete env.ELECTRON_RUN_AS_NODE

const args = [cli, mode]
// 允许调用方追加 electron-vite 参数（启动器在产物已是最新时会传 --skipBuild）。
args.push(...process.argv.slice(3))
// electron-vite 默认只热更新 renderer；主进程/preload 需要显式 --watch 才会重建并重启 Electron。
if (mode === 'dev') args.push('--watch')

const child = spawn(process.execPath, args, {
  cwd: root,
  env,
  stdio: 'inherit'
})

function stopEngine() {
  // 只有 dev wrapper 会写这个文件；读不到就说明这次没有由本进程拉起引擎。
  const record = join(process.env.APPDATA || '', 'Person Workbench', 'dsh-engine.json')
  try {
    const parsed = JSON.parse(readFileSync(record, 'utf8'))
    if (parsed.owner !== owner) return
    const pid = Number(parsed.pid)
    if (pid > 0) {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        process.kill(pid, 'SIGTERM')
      }
    }
  } catch {
    return
  }
  try {
    rmSync(record, { force: true })
  } catch {
    // 忽略清理失败，不阻塞退出
  }
}

let cleaned = false
function cleanupOnce() {
  if (cleaned) return
  cleaned = true
  stopEngine()
}

child.on('exit', (code) => {
  cleanupOnce()
  process.exit(code ?? 0)
})

child.on('error', (error) => {
  cleanupOnce()
  console.error(error.message)
  process.exit(1)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanupOnce()
    child.kill(signal)
    process.exit(0)
  })
}
