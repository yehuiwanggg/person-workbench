import { lstatSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 把插件目录链接进 DSH profile 的 node_modules，重复执行保持幂等。
 *
 * 不能只用 existsSync 判断目标是否存在：仓库目录被重命名或移动后，profile 里
 * 留下的是悬空 junction —— existsSync 会顺着链接去检查目标、返回 false，于是
 * 代码走到"新建链接"分支，symlinkSync 又因为目录项已存在抛 EEXIST，启动器
 * 第一步补链接就失败，构建和 Electron 都不会启动，双击启动器表现为没反应。
 *
 * 这里改用 lstatSync 看目录项本身：悬空链接能识别出来，先 unlink 再重建。
 */
export function linkPlugin({ modules, name, source }) {
  const target = join(modules, name)

  let entry = null
  try {
    entry = lstatSync(target)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  if (!entry) {
    symlinkSync(source, target, 'junction')
    console.log(`已链接：${target} -> ${source}`)
    return
  }

  if (!entry.isSymbolicLink()) {
    console.error(`目标已存在但不是指向插件的链接：${target}`)
    process.exit(1)
  }

  const expected = realpathSync(source).toLowerCase()
  let current = null
  try {
    current = realpathSync(target).toLowerCase()
  } catch {
    // 悬空链接：链接指向的旧仓库路径已经不存在，重建即可。
  }

  if (current === expected) {
    console.log(`已链接：${target}`)
    return
  }

  unlinkSync(target)
  symlinkSync(source, target, 'junction')
  console.log(current ? `已切换：${target} -> ${source}` : `已修复悬空链接：${target} -> ${source}`)
}