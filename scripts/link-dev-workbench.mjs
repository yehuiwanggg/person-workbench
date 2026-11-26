import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const target = join(modules, 'dsh-dev-workbench')
mkdirSync(modules, { recursive: true })

if (existsSync(target)) {
  const stat = lstatSync(target)
  if (!stat.isSymbolicLink()) {
    console.error(`目标已存在但不是指向插件的链接：${target}`)
    process.exit(1)
  }
  const current = realpathSync(target)
  if (current.toLowerCase() === realpathSync(source).toLowerCase()) {
    console.log(`已链接：${target}`)
  } else {
    // 旧版本指向仓库外的插件；迁移时换成仓库内副本，避免继续依赖外部目录。
    unlinkSync(target)
    symlinkSync(source, target, 'junction')
    console.log(`已切换：${target} -> ${source}`)
  }
} else {
  symlinkSync(source, target, 'junction')
  console.log(`已链接：${target} -> ${source}`)
}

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