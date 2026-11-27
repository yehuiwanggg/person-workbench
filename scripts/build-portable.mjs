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

function nodeVersion(executable) {
  try {
    return execFileSync(executable, ['-v'], { encoding: 'utf8', windowsHide: true }).trim()
  } catch {
    return ''
  }
}

function nodeOk(executable) {
  const match = nodeVersion(executable).match(/^v(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 24 || (major === 24 && minor >= 9)
}

function findNode() {
  const candidates = [
    process.env.PERSON_WORKBENCH_NODE,
    process.execPath,
    'D:\\deepseek-harness\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\node.exe',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate) && nodeOk(candidate))
}

const node = findNode()
if (!node) throw new Error('找不到 Node 24.9+；设置 PERSON_WORKBENCH_NODE 后重试。')
assertFile(join(root, 'node_modules', 'electron', 'dist', 'electron.exe'), 'Electron 未安装，请先 npm install')

console.log('[portable] build renderer/main')
run('npm.cmd', ['run', 'build'], root)

console.log('[portable] stage electron')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(root, 'node_modules', 'electron', 'dist'), out, { recursive: true })
renameSync(join(out, 'electron.exe'), join(out, 'Person Workbench.exe'))

console.log('[portable] stage app')
mkdirSync(appDir, { recursive: true })
cpSync(join(root, 'out'), join(appDir, 'out'), { recursive: true })
cpSync(join(root, 'plugins', 'dsh-dev-workbench'), join(appDir, 'plugins', 'dsh-dev-workbench'), { recursive: true })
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