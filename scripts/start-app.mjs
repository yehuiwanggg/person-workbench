import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 双击启动器（启动.cmd / 启动.vbs）背后的实际入口。
 *
 * 三件事必须按顺序做，少一步就会出「跑的是旧代码」或「网关插件没加载」：
 * 1. 补插件链接：DSH 从 profile 里的 junction 加载插件，重克隆/换机后不重新 link
 *    就不会有 dsh-remote-gateway，手机端会一直显示中继离线、8791 也没人监听。
 * 2. 先构建再启动：electron-vite preview 只读 out/，不构建会把旧的主进程代码启动起来。
 * 3. 用 electron-vite.mjs 启动，复用它的退出清理（引擎子进程随窗口一起收掉）。
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

if (!existsSync(cli)) {
  console.error('electron-vite 未安装，请先在项目目录执行 npm install。')
  process.exit(1)
}

// profile 由首次 `npm run dev` 创建；还没有 profile 时跳过链接，等首次启动后再补。
const home =
  process.env.PERSON_WORKBENCH_DSH_HOME || join(process.env.APPDATA || '', 'Person Workbench', 'dsh')
if (existsSync(join(home, 'profiles', 'web', 'package.json'))) {
  for (const script of ['link-dev-workbench.mjs', 'link-remote-bridge.mjs']) {
    execFileSync(process.execPath, [join(root, 'scripts', script)], { cwd: root, stdio: 'inherit' })
  }
}

console.log('正在构建…')
execFileSync(process.execPath, [cli, 'build'], { cwd: root, stdio: 'inherit' })

const child = spawn(process.execPath, [join(root, 'scripts', 'electron-vite.mjs'), 'preview'], {
  cwd: root,
  stdio: 'inherit',
})
child.on('exit', (code) => process.exit(code ?? 0))
child.on('error', (error) => {
  console.error(error.message)
  process.exit(1)
})