import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const electronDir = join(root, 'node_modules', 'electron')
const executable = join(
  electronDir,
  'dist',
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'
)

if (existsSync(executable)) process.exit(0)

const installer = join(electronDir, 'install.js')
if (!existsSync(installer)) {
  console.warn('未找到 electron，跳过二进制补齐；请先执行 npm install。')
  process.exit(0)
}

console.log('Electron 二进制缺失，开始下载...')
execFileSync(process.execPath, [installer], {
  cwd: electronDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
  }
})