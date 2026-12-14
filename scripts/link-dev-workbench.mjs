import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { linkPlugin } from './link-plugin.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 插件源码随仓库放在 plugins/dsh-dev-workbench；仍允许环境变量覆盖成外部开发目录。
const source = process.env.PERSON_WORKBENCH_DEV_PLUGIN || resolve(root, 'plugins', 'dsh-dev-workbench')
const home =
  process.env.PERSON_WORKBENCH_DSH_HOME || join(process.env.APPDATA || '', 'Person Workbench', 'dsh')
const profile = join(home, 'profiles', 'web')

if (!existsSync(join(source, 'package.json'))) {
  console.error(`找不到开发工作台插件：${source}`)
  process.exit(1)
}
if (!existsSync(join(profile, 'package.json'))) {
  console.error(`找不到 DSH profile：${profile}`)
  console.error('先运行一次 npm run dev，让 DSH 创建 profile，再执行本脚本。')
  process.exit(1)
}

const modules = join(profile, 'node_modules')
mkdirSync(modules, { recursive: true })

linkPlugin({ modules, name: 'dsh-dev-workbench', source })

const packagePath = join(profile, 'package.json')
const backupPath = join(profile, 'package.json.bak-before-dev-workbench')
if (!existsSync(backupPath)) copyFileSync(packagePath, backupPath)

const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
pkg.dependencies = pkg.dependencies || {}
pkg.dependencies['dsh-dev-workbench'] = `link:${source.replace(/\\/g, '/')}`
pkg.dsh = pkg.dsh || {}
pkg.dsh.profile = pkg.dsh.profile || {}
pkg.dsh.profile.bundles = pkg.dsh.profile.bundles || []
if (!pkg.dsh.profile.bundles.includes('dsh-dev-workbench')) {
  pkg.dsh.profile.bundles.push('dsh-dev-workbench')
}
writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`已写入 profile：${packagePath}`)
console.log('重启 person-workbench 后生效。')