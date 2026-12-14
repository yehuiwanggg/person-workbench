import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { linkPlugin } from './link-plugin.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const plugins = ['dsh-remote-bridge', 'dsh-remote-gateway']
const home =
  process.env.PERSON_WORKBENCH_DSH_HOME || join(process.env.APPDATA || '', 'Person Workbench', 'dsh')
const profile = join(home, 'profiles', 'web')

for (const name of plugins) {
  if (!existsSync(join(root, 'plugins', name, 'package.json'))) {
    console.error(`找不到远程插件：${join(root, 'plugins', name)}`)
    process.exit(1)
  }
}
if (!existsSync(join(profile, 'package.json'))) {
  console.error(`找不到 DSH profile：${profile}`)
  console.error('先运行一次 npm run dev，让 DSH 创建 profile，再执行本脚本。')
  process.exit(1)
}

const modules = join(profile, 'node_modules')
mkdirSync(modules, { recursive: true })

for (const name of plugins) {
  linkPlugin({ modules, name, source: resolve(root, 'plugins', name) })
}

const packagePath = join(profile, 'package.json')
const backupPath = join(profile, 'package.json.bak-before-remote-bridge')
if (!existsSync(backupPath)) copyFileSync(packagePath, backupPath)

const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
pkg.dependencies = pkg.dependencies || {}
pkg.dsh = pkg.dsh || {}
pkg.dsh.profile = pkg.dsh.profile || {}
pkg.dsh.profile.bundles = pkg.dsh.profile.bundles || []
for (const name of plugins) {
  const source = resolve(root, 'plugins', name)
  pkg.dependencies[name] = `link:${source.replace(/\\/g, '/')}`
  if (!pkg.dsh.profile.bundles.includes(name)) pkg.dsh.profile.bundles.push(name)
}
writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`已写入 profile：${packagePath}`)
console.log('重启 person-workbench 后生效。')
