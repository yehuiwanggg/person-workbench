import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const electronDir = join(root, 'node_modules', 'electron')
const platformPath =
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'
const executable = join(electronDir, 'dist', platformPath)
const pathFile = join(electronDir, 'path.txt')

// electron-vite 通过 path.txt 找可执行文件：只有 dist 没有 path.txt 时会报
// “Electron uninstall”。二进制已经在就直接补上指针，不要重新下载。
if (existsSync(executable)) {
  if (!existsSync(pathFile) || readFileSync(pathFile, 'utf-8').trim() !== platformPath) {
    writeFileSync(pathFile, platformPath, 'utf-8')
  }
  process.exit(0)
}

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
