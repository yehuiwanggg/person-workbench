import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

// 测试文件按目录发现，避免每加一个测试都要改 package.json。
// 插件测试目录里还有独立脚本（find.mjs），因此按 *.test.mjs 或 find.mjs 收。
const ROOTS = [
  { dir: 'test', match: (name) => name.endsWith('.test.ts') || name.endsWith('.test.mjs') },
  {
    dir: 'plugins/dsh-dev-workbench/test',
    match: (name) => name.endsWith('.test.mjs') || name === 'find.mjs',
  },
  {
    dir: 'plugins/dsh-remote-bridge/test',
    match: (name) => name.endsWith('.test.mjs'),
  },
  {
    dir: 'plugins/dsh-remote-gateway/test',
    match: (name) => name.endsWith('.test.mjs'),
  },
]

async function collect(dir, match) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (!entry.isFile() || !match(entry.name)) continue
    files.push(join(dir, entry.name))
  }
  return files
}

const files = []
for (const root of ROOTS) {
  files.push(...(await collect(root.dir, root.match)))
}

if (files.length === 0) {
  console.error('没有发现测试文件')
  process.exit(1)
}

files.sort()
console.log(`发现 ${files.length} 个测试文件`)

// 用 node --import tsx 运行，避免 Windows 上直接 spawn .cmd。
const child = spawn(process.execPath, ['--import', 'tsx', '--test', ...files], {
  stdio: 'inherit',
})
child.on('exit', (code) => process.exit(code ?? 1))