// Maven 聚合工程：启动前到底还要不要先 install 依赖模块。
//
// 背景：聚合工程不能 `mvn -pl X -am spring-boot:run`（父 pom 没有主类，插件会报
// "Unable to find a suitable main class"），所以原来的做法是每次启动都先
// `mvn -pl X -am -DskipTests install` 再把依赖装进本地仓库。对 ruoyi 这类多模块
// 工程，这一步要 1–3 分钟，而 `spring-boot:run` 本身只会编译改过的类——绝大多数
// 启动根本不需要重装。
//
// 现在的判断：逐个看兄弟模块的 src/main 是否比 target/classes 新，只有真改过的
// 模块才 install；启动模块自己不 install（spring-boot:run 会编译它）。
// 读的只是 mtime，扫不到几千个文件，启动路径上可以接受。

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 遍历时跳过的目录：依赖、产物、IDE 缓存，里面不会有要编译的源码。 */
const SKIP_DIRS = new Set(['node_modules', 'target', '.git', '.idea', '.gradle', '.mvn'])
/** 单模块扫描上限，避免超大仓库把启动拖成几百毫秒。 */
const MAX_ENTRIES = 4000

export function parseModules(pomXml) {
  const text = String(pomXml || '')
  const modules = []
  const pattern = /<module>\s*([^<\s]+)\s*<\/module>/g
  let match
  while ((match = pattern.exec(text))) modules.push(match[1])
  return modules
}

/** 从 `mvn -pl <模块> spring-boot:run` 里取出启动模块名；不是这种命令就返回空串。 */
export function runModuleOf(command) {
  // 多级聚合工程的模块路径自带 `/`（如 ruoyi-modules/ruoyi-system），
  // 也兼容 Maven 的 `groupId:artifactId` 写法；漏掉它们会让启动前 install 整个被跳过。
  const match = String(command || '').match(/-pl\s+([\w.,/\\:-]+)\s+spring-boot:run/)
  return match ? match[1] : ''
}

async function isDirectory(path) {
  const info = await stat(path).catch(() => null)
  return Boolean(info && info.isDirectory())
}

/** 目录里最新的 mtime；目录不存在返回 0。 */
async function newestMtime(dir) {
  let newest = 0
  let seen = 0
  const stack = [dir]
  while (stack.length && seen < MAX_ENTRIES) {
    const current = stack.pop()
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(full)
        continue
      }
      seen += 1
      const info = await stat(full).catch(() => null)
      if (info && info.mtimeMs > newest) newest = info.mtimeMs
    }
  }
  return newest
}

async function fileMtime(path) {
  const info = await stat(path).catch(() => null)
  return info ? info.mtimeMs : 0
}

/** 模块变更时间：源码与模块 pom 取较新者，pom 里改依赖/插件也要重新安装。 */
async function moduleTimestamp(moduleDir) {
  const newestSrc = await newestMtime(join(moduleDir, 'src', 'main'))
  const pomAt = await fileMtime(join(moduleDir, 'pom.xml'))
  return Math.max(newestSrc, pomAt)
}

/**
 * 这个模块是否需要重新 install。
 *
 * 优先用「上次成功运行时记下的源码时间」做基线：git 检出/切分支会把所有文件的
 * mtime 刷成现在，拿它跟 target/classes 比就会误判成「全都改过」，每次启动都要
 * 重装一遍。没有基线（第一次跑）时才退回比较 target/classes。
 *
 * - 没有 src/main（纯 pom 模块）：不需要；
 * - 基线存在且源码没比基线新：不需要；
 * - 没有基线、也没有 target/classes（从没编译过）：需要。
 */
export async function moduleNeedsInstall(moduleDir, baseline) {
  const src = join(moduleDir, 'src', 'main')
  if (!(await isDirectory(src))) return false
  const newest = await moduleTimestamp(moduleDir)
  if (typeof baseline === 'number' && baseline > 0) return newest > baseline
  const classes = join(moduleDir, 'target', 'classes')
  if (!(await isDirectory(classes))) return true
  return newest > (await newestMtime(classes))
}

async function readPom(dir) {
  return readFile(join(dir, 'pom.xml'), 'utf8').catch(() => '')
}

/**
 * 展开成「真正有源码的模块路径」。
 *
 * 聚合工程里 `<module>` 可以再嵌套（ruoyi 的 ruoyi-common 本身还是聚合 pom，
 * 下面才是 ruoyi-common-core 这些）。只看根 pom 会把它们当成没源码的空模块，
 * 改动永远检测不到。返回相对根目录的路径，直接能喂给 `mvn -pl`。
 */
export async function collectModules(root, names, prefix = '') {
  const out = []
  for (const name of names) {
    const rel = prefix ? `${prefix}/${name}` : name
    const pom = await readPom(join(root, rel))
    const nested = parseModules(pom)
    if (nested.length) out.push(...(await collectModules(root, nested, rel)))
    else out.push(rel)
  }
  return out
}

/** 上次成功启动时记下的各模块源码时间；放在 target/ 里，不污染工程的源码树。 */
const STAMP_FILE = join('target', '.workbench-maven.json')

export async function readBuildStamp(root, meta = {}) {
  try {
    const raw = await readFile(join(root, STAMP_FILE), 'utf8')
    const data = JSON.parse(raw)
    if (!data || typeof data.modules !== 'object' || !data.modules) return null
    // 换了本地仓库（环境设置 / MAVEN_OPTS）后旧基线不再可信：新仓库里可能根本没有
    // 兄弟模块的构件，必须重新 install，否则 spring-boot:run 会报 artifact is missing。
    if (meta && typeof meta.repo === 'string') {
      const saved = typeof data.repo === 'string' ? data.repo : ''
      if (saved !== meta.repo) return null
    }
    return data.modules
  } catch {
    return null
  }
}

/** 从注入的环境变量里取出本地 Maven 仓库路径，用于校验构建基线是否仍有效。 */
export function mavenRepoOf(env) {
  const raw = env && typeof env.MAVEN_OPTS === 'string' ? env.MAVEN_OPTS : ''
  const match = /-Dmaven\.repo\.local=(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(raw)
  const value = match ? match[1] || match[2] || match[3] || '' : ''
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

export async function writeBuildStamp(root, modules, meta = {}) {
  if (!modules || !Object.keys(modules).length) return
  const dir = join(root, 'target')
  const repo = meta && typeof meta.repo === 'string' ? meta.repo : ''
  await mkdir(dir, { recursive: true }).catch(() => undefined)
  await writeFile(
    join(root, STAMP_FILE),
    JSON.stringify({ at: Date.now(), ...(repo ? { repo } : {}), modules }),
    'utf8',
  ).catch(() => undefined)
}

/** 构建/启动失败时丢掉基线：下次启动宁可多装一次，也不要拿旧产物启动。 */
export async function clearBuildStamp(root) {
  await rm(join(root, STAMP_FILE), { force: true }).catch(() => undefined)
}

/**
 * 启动前要不要构建、构建哪些模块。
 *
 * @param {{ root: string, command?: string, modules?: string[], stamp?: Record<string, number> }} input
 * @returns {Promise<{ needed: boolean, command: string, changed: string[], stamp: Record<string, number> }>}
 */
export async function planSpringInstall(input) {
  const root = String(input && input.root ? input.root : '')
  const runModule = runModuleOf(input && input.command)
  const stamp = (input && input.stamp) || null
  let modules = Array.isArray(input && input.modules) && input.modules.length ? input.modules : null
  if (!modules) modules = parseModules(await readPom(root))
  const all = await collectModules(root, modules)
  const candidates = all.filter((name) => name && name !== runModule)
  const changed = []
  const next = {}
  for (const name of candidates) {
    const dir = join(root, name)
    const src = join(dir, 'src', 'main')
    if (!(await isDirectory(src))) continue
    next[name] = await moduleTimestamp(dir)
    // 没有基线 = 这个仓库还没被工作台成功启动过。此时不能按 mtime 猜「已经编译好了」：
    // 本地 Maven 仓库里可能根本没有兄弟模块的构件（新克隆、换了 repository、
    // 刚做过 mvn clean），spring-boot:run 只能看到 reactor 里的 admin，
    // 会直接报 ruoyi-xxx:5.6.2 is missing。第一次宁可全装一遍。
    if (!stamp) {
      changed.push(name)
      continue
    }
    if (await moduleNeedsInstall(dir, stamp[name])) changed.push(name)
  }
  if (!changed.length) return { needed: false, command: '', changed: [], stamp: next }
  // 只装改过的模块，但必须带 `-am`：reactor 只选中叶子模块时，父 pom
  // （ruoyi-common / ruoyi-modules 这类聚合 pom）不会被安装，叶子模块读 artifact
  // descriptor 就会报 `org.dromara:ruoyi-modules:pom:5.6.2 (absent)`。
  // `-am` 只补上被依赖的祖先，不会把整棵树重跑一遍。
  return { needed: true, command: `mvn -pl ${changed.join(',')} -am -DskipTests install`, changed, stamp: next }
}

/**
 * 手动 install 成功后刷新基线：下次启动不必重复判断/重复安装。
 * 包含所有有源码的模块（含启动模块），因为根目录 install 已经把它们都装进仓库了。
 */
export async function refreshBuildStamp(root, meta = {}) {
  const modules = parseModules(await readPom(root))
  const all = await collectModules(root, modules)
  const stamp = {}
  for (const name of all) {
    const dir = join(root, name)
    if (!(await isDirectory(join(dir, 'src', 'main')))) continue
    stamp[name] = await moduleTimestamp(dir)
  }
  await writeBuildStamp(root, stamp, meta)
  return stamp
}
