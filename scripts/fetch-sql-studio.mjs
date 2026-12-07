import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 下载 sql-studio 官方二进制到 resources/sql-studio/<platform>-<arch>/。
 *
 * 二进制不进 git（54MB），但便携包会从 resources 复制到 resources/sql-studio，
 * 所以每次干净检出后先跑一次 `npm run fetch:sql-studio` 再打包。
 */
const root = fileURLToPath(new URL('..', import.meta.url))
const version = '0.1.54'
const platform = `${process.platform}-${process.arch}`
const dir = join(root, 'resources', 'sql-studio', platform)
const exe = join(dir, process.platform === 'win32' ? 'sql-studio.exe' : 'sql-studio')
const zip = join(dir, 'sql-studio.zip')
const force = process.argv.includes('--force')

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error(`[sql-studio] 目前只提供 win32-x64 的自动下载，当前是 ${platform}`)
  process.exit(1)
}
if (existsSync(exe) && !force) {
  console.log(`[sql-studio] 已存在，跳过：${exe}`)
  process.exit(0)
}

mkdirSync(dir, { recursive: true })
const asset = `https://github.com/frectonz/sql-studio/releases/download/${version}/sql-studio-x86_64-pc-windows-msvc.zip`
console.log(`[sql-studio] 下载 ${asset}`)
const response = await fetch(asset)
if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
const bytes = Buffer.from(await response.arrayBuffer())
if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('下载内容不是 zip')
writeFileSync(zip, bytes)

console.log('[sql-studio] 解压')
const script = `Expand-Archive -LiteralPath '${zip.replaceAll("'", "''")}' -DestinationPath '${dir.replaceAll("'", "''")}' -Force`
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
  stdio: 'inherit',
})
rmSync(zip, { force: true })

const license = await fetch('https://raw.githubusercontent.com/frectonz/sql-studio/main/LICENSE')
if (license.ok) writeFileSync(join(dir, 'LICENSE'), await license.text())

if (!existsSync(exe)) throw new Error(`解压后没有找到 ${exe}`)
console.log(`[sql-studio] 完成：${exe}（${(readFileSync(exe).length / 1024 / 1024).toFixed(1)} MB）`)