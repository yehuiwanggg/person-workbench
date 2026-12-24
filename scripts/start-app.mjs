import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 双击启动器（启动.cmd / 启动.vbs）背后的实际入口。
 *
 * 两件事必须按顺序做，少一步就会出「网关插件没加载」或跑错产物的怪问题：
 * 1. 补插件链接：DSH 从 profile 里的 junction 加载插件，重克隆/换机后不重新 link
 *    就不会有 dsh-remote-gateway，手机端会一直显示中继离线、8791 也没人监听。
 * 2. 交给 electron-vite preview：它自己会先构建三个目标再拉起 Electron，
 *    所以这里不再单独 build，避免整包构建两遍。
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const cli = join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')

if (!existsSync(cli)) {
  console.error('electron-vite 未安装，请先在项目目录执行 npm install。')
  process.exit(1)
}

// electron-vite 依赖 node_modules/electron/path.txt 定位二进制；
// npm install 中断后常留下 dist 却没有 path.txt，启动会报“Electron uninstall”。
execFileSync(process.execPath, [join(root, 'scripts', 'ensure-electron.mjs')], { cwd: root, stdio: 'inherit' })

// profile 由首次 `npm run dev` 创建；还没有 profile 时跳过链接，等首次启动后再补。
const home =
  process.env.PERSON_WORKBENCH_DSH_HOME || join(process.env.APPDATA || '', 'Person Workbench', 'dsh')
if (existsSync(join(home, 'profiles', 'web', 'package.json'))) {
  for (const script of ['link-dev-workbench.mjs', 'link-remote-bridge.mjs']) {
    execFileSync(process.execPath, [join(root, 'scripts', script)], { cwd: root, stdio: 'inherit' })
  }
}

const child = spawn(process.execPath, [join(root, 'scripts', 'electron-vite.mjs'), 'preview'], {
  cwd: root,
  stdio: 'inherit',
})
child.on('exit', (code) => process.exit(code ?? 0))
child.on('error', (error) => {
  console.error(error.message)
  process.exit(1)
})
