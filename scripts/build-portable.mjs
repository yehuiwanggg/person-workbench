import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'dist', 'person-workbench-portable')
const appDir = join(out, 'resources', 'app')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status})`)
}

function assertFile(path, message) {
  if (!existsSync(path)) throw new Error(`${message}: ${path}`)
}

/**
 * 把 .ico 写进 exe 的 PE 资源，替换资源管理器显示的文件图标。
 * 走 Win32 资源更新 API，等价于 rcedit 做的事，避免额外依赖。
 * 约定：RT_ICON=3（每张子图 id 从 1 开始）、RT_GROUP_ICON=14（组 id 1=默认应用图标组），
 * 与 Electron/Windows 一致；实测 ExtractAssociatedIcon 显示的即组 1。
 */
function embedExeIcon(exePath, icoPath) {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PeResIcon {
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode, EntryPoint="BeginUpdateResourceW")]
  public static extern IntPtr BeginUpdateResource(string pFileName, bool bDeleteExistingResources);
  [DllImport("kernel32", SetLastError=true)]
  public static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);
  [DllImport("kernel32", SetLastError=true)]
  public static extern bool EndUpdateResource(IntPtr hUpdate, bool bDiscard);
}
"@
$exe = '${exePath.replace(/'/g, "''")}'
$ico = '${icoPath.replace(/'/g, "''")}'
$b = [System.IO.File]::ReadAllBytes($ico)
$count = [BitConverter]::ToUInt16($b, 4)
$entries = @()
for ($i = 0; $i -lt $count; $i++) {
  $base = 6 + $i * 16
  $entries += [pscustomobject]@{
    W = [byte]$b[$base]; H = [byte]$b[$base+1]; Color = [byte]$b[$base+2]; Res = [byte]$b[$base+3]
    Planes = [BitConverter]::ToUInt16($b, $base+4); Bits = [BitConverter]::ToUInt16($b, $base+6)
    Bytes = [BitConverter]::ToUInt32($b, $base+8); Offset = [BitConverter]::ToUInt32($b, $base+12)
  }
}
$grp = New-Object System.IO.MemoryStream
$gw = New-Object System.IO.BinaryWriter($grp)
$gw.Write([uint16]0); $gw.Write([uint16]1); $gw.Write([uint16]$count)
$idx = 0
foreach ($e in $entries) {
  $gw.Write([byte]$e.W); $gw.Write([byte]$e.H); $gw.Write([byte]$e.Color); $gw.Write([byte]$e.Res)
  $gw.Write([uint16]$e.Planes); $gw.Write([uint16]$e.Bits); $gw.Write([uint32]$e.Bytes); $gw.Write([uint16]($idx+1))
  $idx++
}
$gw.Flush(); $grpBytes = $grp.ToArray(); $gw.Close(); $grp.Close()

$h = [PeResIcon]::BeginUpdateResource($exe, $false)
if ($h -eq [IntPtr]::Zero) { throw "BeginUpdateResource failed ($([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
$RT_ICON = [IntPtr]3; $RT_GROUP_ICON = [IntPtr]14; $lang = [uint16]0
$idx = 0
foreach ($e in $entries) {
  $img = New-Object byte[] $e.Bytes
  [Array]::Copy($b, $e.Offset, $img, 0, $e.Bytes)
  if (-not [PeResIcon]::UpdateResource($h, $RT_ICON, [IntPtr]($idx+1), $lang, $img, [uint32]$img.Length)) { throw "RT_ICON $($idx+1) ($([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
  $idx++
}
if (-not [PeResIcon]::UpdateResource($h, $RT_GROUP_ICON, [IntPtr]1, $lang, $grpBytes, [uint32]$grpBytes.Length)) { throw "RT_GROUP_ICON ($([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
if (-not [PeResIcon]::EndUpdateResource($h, $false)) { throw "EndUpdateResource ($([Runtime.InteropServices.Marshal]::GetLastWin32Error()))" }
`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    stdio: 'inherit',
  })
  if (result.status !== 0) throw new Error(`powershell icon embed failed (${result.status})`)
}

function nodeVersion(executable) {
  try {
    return execFileSync(executable, ['-v'], { encoding: 'utf8', windowsHide: true }).trim()
  } catch {
    return ''
  }
}

function nodeOk(executable) {
  const match = nodeVersion(executable).match(/^v?(\d+)\.(\d+)\.(\d+)/)
  if (!match) return false
  const [major, minor, patch] = match.slice(1).map(Number)
  // 与 @deepseek-ai/dsh 的 engines.node `^24.22.3 || >=26.13.1` 保持一致。
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 3)
  if (major === 26) return minor > 13 || (minor === 13 && patch >= 1)
  return major > 26
}

function findNode() {
  const candidates = [
    process.env.PERSON_WORKBENCH_NODE,
    process.execPath,
    'D:\\deepseek-harness-0.3.0\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\node.exe',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate) && nodeOk(candidate))
}

const node = findNode()
if (!node) throw new Error('找不到 Node 24.22.3+ 或 26.13.1+；设置 PERSON_WORKBENCH_NODE 后重试。')
assertFile(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), 'Electron 未安装，请先 npm install')

console.log('[portable] build renderer/main')
run('npm.cmd', ['run', 'build'], root)

console.log('[portable] stage electron')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(root, 'node_modules', 'electron', 'dist'), out, { recursive: true })
renameSync(join(out, 'electron.exe'), join(out, 'Person Workbench.exe'))

// exe 文件图标：Electron 自带的 electron.exe 是通用图标，需要在 PE 资源里替换。
// 用 Win32 BeginUpdateResource/UpdateResource/EndUpdateResource 把 build/icon.ico 写进
// RT_ICON(组内每张图) + RT_GROUP_ICON(组 id 1，即资源管理器显示的应用图标组)。
// 失败不影响构建产物可用（仅文件图标回退为 Electron 默认），所以捕获后告警不抛错。
const exePath = join(out, 'Person Workbench.exe')
const icoPath = join(root, 'build', 'icon.ico')
if (existsSync(icoPath)) {
  console.log('[portable] embed exe icon')
  try {
    embedExeIcon(exePath, icoPath)
  } catch (error) {
    console.warn(`[portable] warning: exe icon 未写入 (${error.message})`)
  }
}

console.log('[portable] stage app')
mkdirSync(appDir, { recursive: true })
cpSync(join(root, 'out'), join(appDir, 'out'), { recursive: true })
// 窗口/任务栏图标在运行时从 app/build/icon.ico 读取（见 src/main/index.ts resolveWindowIcon），
// 所以 build 目录必须随 app 一起装进便携版，否则便携版窗口会回退到 Electron 默认图标。
cpSync(join(root, 'build'), join(appDir, 'build'), { recursive: true })
// 内置插件必须整体随便携包走；只复制其中一个是“桌面能开、手机功能缺失”的常见来源。
for (const name of ['dsh-dev-workbench', 'dsh-remote-bridge', 'dsh-remote-gateway']) {
  cpSync(join(root, 'plugins', name), join(appDir, 'plugins', name), { recursive: true })
}
// sql-studio 是资源页的运行依赖；二进制不进 git，干净环境先跑 fetch:sql-studio。
const sqlStudioDir = join(root, 'resources', 'sql-studio')
if (existsSync(sqlStudioDir)) {
  cpSync(sqlStudioDir, join(out, 'resources', 'sql-studio'), { recursive: true })
} else {
  console.warn('[portable] 未找到 resources/sql-studio，资源页在便携包里将不可用（先跑 npm run fetch:sql-studio）')
}
writeFileSync(
  join(appDir, 'package.json'),
  `${JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      private: true,
      description: pkg.description,
      main: './out/main/index.js',
      license: pkg.license,
      dependencies: pkg.dependencies,
    },
    null,
    2,
  )}\n`,
  'utf8',
)

console.log('[portable] install production dependencies')
run('npm.cmd', ['install', '--omit=dev', '--no-audit', '--no-fund'], appDir)

console.log('[portable] stage node runtime')
mkdirSync(join(out, 'resources', 'node'), { recursive: true })
cpSync(node, join(out, 'resources', 'node', 'node.exe'))

writeFileSync(join(out, 'portable.flag'), 'person-workbench portable\n', 'utf8')
writeFileSync(
  join(out, '启动.vbs'),
  `Option Explicit\r\nDim shell, fso, root, env\r\nSet shell = CreateObject("WScript.Shell")\r\nSet fso = CreateObject("Scripting.FileSystemObject")\r\nroot = fso.GetParentFolderName(WScript.ScriptFullName)\r\nshell.CurrentDirectory = root\r\nSet env = shell.Environment("Process")\r\nenv.Remove "ELECTRON_RUN_AS_NODE"\r\nshell.Run Chr(34) & root & "\\Person Workbench.exe" & Chr(34), 1, False\r\n`,
  'utf8',
)
writeFileSync(
  join(out, '启动.cmd'),
  '@echo off\r\ncd /d "%~dp0"\r\nset ELECTRON_RUN_AS_NODE=\r\nstart "" "Person Workbench.exe"\r\n',
  'utf8',
)

const appSize = (() => {
  const stack = [appDir]
  let total = 0
  while (stack.length) {
    const current = stack.pop()
    const info = statSync(current)
    if (info.isDirectory()) {
      for (const name of readdirSync(current)) stack.push(join(current, name))
    } else {
      total += info.size
    }
  }
  return total
})()

console.log(`[portable] done: ${out}`)
console.log(`[portable] node: ${node} (${nodeVersion(node)})`)
console.log(`[portable] app resources: ${(appSize / 1024 / 1024).toFixed(1)} MB`)
