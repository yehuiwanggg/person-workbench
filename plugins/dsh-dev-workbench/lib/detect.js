import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawn as spawnProcess } from 'node:child_process'
import {
  baseName,
  exists,
  gitInfo,
  mapLimit,
  readJsonLoose,
  readJsonSafe,
  readTextSafe,
  SKIP_DIRS,
  str,
} from './shared.js'
import { detectSpringServices } from './services.js'

function xmlTag(xml, name) {
  const match = xml.match(new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`, 'i'))
  return match ? match[1].trim() : ''
}

function pomProperties(xml) {
  const block = xml.match(/<properties>([\s\S]*?)<\/properties>/i)
  const values = new Map()
  if (!block) return values
  for (const match of block[1].matchAll(/<([A-Za-z0-9_.-]+)>\s*([^<]+?)\s*<\/\1>/g)) {
    values.set(match[1], match[2].trim())
  }
  return values
}

function resolvePomValue(value, properties) {
  let next = value
  for (let depth = 0; depth < 3; depth += 1) {
    next = next.replace(/\$\{([^}]+)\}/g, (raw, key) => properties.get(key) ?? raw)
  }
  return next.includes('${') ? '' : next
}

/**
 * 项目声明的 Node 版本：package.json engines.node 优先，其次 .nvmrc / .node-version。
 * 这里返回声明值而不是本机实际版本，卡片只负责告诉用户“项目要求什么”。
 */
export function nodeVersionOf(pkg, nvmrc = '', nodeVersionFile = '') {
  const engines = pkg && pkg.engines && pkg.engines.node
  if (typeof engines === 'string' && engines.trim()) return engines.trim()
  for (const source of [nvmrc, nodeVersionFile]) {
    const line = String(source || '')
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find((item) => item && !item.startsWith('#'))
    if (line) return line.replace(/^v(?=\d)/, '')
  }
  return ''
}

/**
 * 项目声明的 Java 版本：Maven 从 java.version / maven.compiler.* 读，Gradle 从
 * sourceCompatibility / jvmToolchain 读。Spring Boot 父 pom 隐式管理的版本没有写出来，
 * 这种情况返回空串，不拿本机 JDK 猜。
 */
export function javaVersionOf(pom = '', gradle = '') {
  const xml = String(pom || '')
  if (xml.trim()) {
    const properties = pomProperties(xml)
    const tags = [
      'java.version',
      'maven.compiler.release',
      'maven.compiler.source',
      'maven.compiler.target',
    ]
    for (const tag of tags) {
      const raw = xmlTag(xml, tag)
      if (!raw) continue
      const value = resolvePomValue(raw, properties)
      if (value) return value
    }
    const pluginRelease = xml.match(
      /<artifactId>\s*maven-compiler-plugin\s*<\/artifactId>[\s\S]*?<release>\s*([^<]+?)\s*<\/release>/i,
    )?.[1]
    if (pluginRelease) {
      const value = resolvePomValue(pluginRelease.trim(), properties)
      if (value) return value
    }
  }
  const text = String(gradle || '')
  if (!text.trim()) return ''
  const compatibility = text.match(
    /(?:sourceCompatibility|targetCompatibility)\s*(?:=\s*|\(\s*)['"]?(?:JavaVersion\.VERSION_)?(\d+(?:\.\d+)?)/i,
  )
  const toolchain = text.match(/(?:jvmToolchain|JavaLanguageVersion\.of)\s*\(\s*(\d+)\s*\)/i)
  return compatibility?.[1] || toolchain?.[1] || ''
}

/** 常见的开发服务器默认端口：探测不到配置时给个可信的提示值。 */
const DEFAULT_PORTS = {
  vite: 5173,
  sveltekit: 5173,
  astro: 4321,
  next: 3000,
  nuxt: 3000,
  remix: 3000,
  cra: 3000,
  node: 3000,
  angular: 4200,
  'vue-cli': 8080,
  gulp: 3000,
  // 非 node 生态：端口取各自框架的默认值，只用来提示，用户可在设置里覆盖。
  django: 8000,
  flask: 5000,
  python: 8000,
  maven: 8080,
  gradle: 8080,
  go: 8080,
  flutter: 0,
  uniapp: 5173,
}
const LOCKFILE_MANAGERS = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
]

function managerNameOf(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  const name = raw.split('@')[0].toLowerCase()
  return ['npm', 'pnpm', 'yarn', 'bun'].includes(name) ? name : ''
}

/**
 * 选包管理器：先看 package.json 的 packageManager 字段，再看锁文件的修改时间。
 *
 * 不能按“pnpm 优先”的固定顺序猜：water_app 里 pnpm-lock 和 package-lock 同时存在，
 * pnpm-lock 更旧，实际是 npm 装的；另一台机器上还有个坏掉的 pnpm shim，
 * 固定优先 pnpm 会生成一条根本跑不起来的命令。
 */
export function choosePackageManager(pkg, locks) {
  const declared = managerNameOf(pkg && pkg.packageManager)
  if (declared) return declared
  let newest = null
  for (const lock of Array.isArray(locks) ? locks : []) {
    if (!lock || !lock.name || !Number.isFinite(lock.mtimeMs)) continue
    if (!newest || lock.mtimeMs > newest.mtimeMs) newest = lock
  }
  return newest ? newest.name : 'npm'
}

async function packageManagerOf(dir, pkg) {
  const locks = []
  for (const [file, name] of LOCKFILE_MANAGERS) {
    const info = await stat(join(dir, file)).catch(() => null)
    if (info && info.isFile()) locks.push({ name, mtimeMs: info.mtimeMs })
  }
  return choosePackageManager(pkg, locks)
}

const MANAGER_CACHE_OK_MS = 5 * 60 * 1000
const MANAGER_CACHE_FAIL_MS = 30 * 1000
// 包管理器是否可执行在会话里几乎不变；每次探测都 spawn 一个 --version 太贵。
// 成功缓存久一点，失败缓存短一点，用户装好 pnpm 后不用等五分钟。
const managerCache = new Map()

/** npm 随 Node 一起装；其他管理器必须真的能执行 --version，而不是只在 PATH 上有个文件。 */
async function managerRuns(name) {
  if (name === 'npm') return true
  const now = Date.now()
  const cached = managerCache.get(name)
  if (cached && cached.expires > now) return cached.ok
  const ok = await probeManager(name)
  managerCache.set(name, {
    ok,
    expires: Date.now() + (ok ? MANAGER_CACHE_OK_MS : MANAGER_CACHE_FAIL_MS),
  })
  return ok
}

async function probeManager(name) {
  const resolved = await resolveOnPath(name)
  if (!resolved) return false
  return await new Promise((resolveReady) => {
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      resolveReady(ok)
    }
    let child
    try {
      child =
        process.platform === 'win32'
          ? spawnProcess('cmd.exe', ['/d', '/s', '/c', `"${resolved}" --version`], {
              windowsHide: true,
              stdio: 'ignore',
            })
          : spawnProcess(resolved, ['--version'], { windowsHide: true, stdio: 'ignore' })
    } catch {
      finish(false)
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已经退出就没什么可杀的了。
      }
      finish(false)
    }, 4000)
    child.on('error', () => {
      clearTimeout(timer)
      finish(false)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      finish(code === 0)
    })
  })
}

/**
 * 返回实际可用的管理器和用户声明的管理器。声明值写坏/没装时回退 npm，
 * 界面据此提示“项目声明 pnpm，本机不可用，已用 npm”。
 */
export async function resolvePackageManager(dir, pkg, isUsable = managerRuns) {
  const requested = await packageManagerOf(dir, pkg)
  if (requested === 'npm' || (await isUsable(requested))) {
    return { manager: requested, requested, fallback: false }
  }
  return { manager: 'npm', requested, fallback: true }
}

function frameworkOf(pkg) {
  if (!pkg || typeof pkg !== 'object') return ''
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
  const order = [
    ['next', 'next'],
    ['nuxt', 'nuxt'],
    ['@sveltejs/kit', 'sveltekit'],
    ['astro', 'astro'],
    ['@remix-run/dev', 'remix'],
    ['@angular/core', 'angular'],
    ['react-scripts', 'cra'],
    ['@vue/cli-service', 'vue-cli'],
    ['vite', 'vite'],
    ['electron', 'electron'],
    ['express', 'node'],
    ['koa', 'node'],
    ['fastify', 'node'],
  ]
  for (const [name, framework] of order) if (deps[name]) return framework
  return ''
}



/**
 * 认那种「不是 package.json 项目」的工程：python / java / go / flutter / uni-app。
 *
 * 只看各自的清单文件，不扫源码：判断错一个类型只会让启动按钮给一条错命令，
 * 而扫源码在真实项目里既慢又容易误判。命令留空表示「认得出、但不知道该怎么起」。
 */
/**
 * 认出「这是什么项目」以及「怎么装、怎么构建、怎么跑、怎么测」。
 *
 * 判定的顺序是有意的：先看 package.json（node 生态最明确），再看各语言各自的清单文件。
 * 每个分支都返回同一形状：`{kind, framework, devCommand, buildCommand, testCommand, port}`，
 * 后面 install/build/run 三步只是复用这几个值，不再分生态判断。
 */
async function ecosystemOf(dir, pkg, scripts, manager) {
  // 管理器是否可执行已经在 detectAt 里验证过；这里只负责拼命令，不再二次判断。
  const run = (script) => `${manager} run ${script}`
  const hasScript = (name) => typeof scripts[name] === 'string' && scripts[name].trim()

  // ---- node：优先 dev 脚本；没有 dev 但有 build 的项目（纯后端库）走 build + start
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
    const nodeBuild = hasScript('build') ? run('build') : ''
    const nodeTest = hasScript('test') ? run('test') : ''
    // uni-app（HBuilderX 那套）也是 package.json 项目，但产物是 App/H5，归到 app 更贴切。
    if (deps['@dcloudio/uni-app'] || deps['@dcloudio/vite-plugin-uni']) {
      const script = ['dev:h5', 'dev:app', 'dev'].find((key) => hasScript(key))
      return {
        kind: 'app',
        framework: 'uniapp',
        devCommand: script ? run(script) : '',
        buildCommand: hasScript('build:h5') ? run('build:h5') : nodeBuild,
        testCommand: nodeTest,
        port: DEFAULT_PORTS.uniapp,
      }
    }
    const devScript = ['dev', 'start', 'serve', 'preview'].find((key) => hasScript(key))
    // 只有 build/start 的常见于「先编译再跑」的后端：build 之后跑 start。
    const buildFirst = !devScript && hasScript('build') && hasScript('start')
    const nodeCommand = devScript ? run(devScript) : buildFirst ? run('start') : ''
    // 认不出启动脚本就继续往下（pom.xml / go.mod 等）：仓库里放个 package.json 做工具链
    // 是很常见的，不能因为它就把 Java/Go 项目判成 node。
    if (nodeCommand) {
      return {
        kind: deps.electron ? 'app' : 'web',
        framework: '',
        devCommand: nodeCommand,
        buildFirst,
        buildCommand: buildFirst ? nodeBuild : '',
        testCommand: nodeTest,
        port: 0,
      }
    }
  }

  // ---- flutter / dart
  const pubspec = await readTextSafe(join(dir, 'pubspec.yaml'))
  if (/^\s*flutter\s*:/m.test(pubspec)) {
    return { kind: 'app', framework: 'flutter', devCommand: 'flutter run', buildCommand: 'flutter build apk --debug', testCommand: 'flutter test', port: 0 }
  }

  // ---- python：虚拟环境 / poetry / uv 优先，命令必须用它们的解释器
  const venvPython = await venvPythonOf(dir)
  const py = venvPython ? `"${venvPython}"` : 'python'
  const pyproject = await readTextSafe(join(dir, 'pyproject.toml'))
  const requirements = (await readTextSafe(join(dir, 'requirements.txt'))) + pyproject
  // poetry / uv 管的活动项目，依赖装在它们自己的环境里，裸 python 会 ImportError。
  const poetry = /\[tool\.poetry\]/.test(pyproject) || (await exists(join(dir, 'poetry.lock')))
  const uv = (await exists(join(dir, 'uv.lock'))) || (await exists(join(dir, 'uv.toml')))
  const prefix = poetry ? 'poetry run ' : uv ? 'uv run ' : ''
  const interpreter = prefix ? `${prefix}python` : py
  // 用项目的解释器跑 pytest（venv 里才有它）：直接写 `pytest` 在系统 PATH 上通常不存在。
  const pytest =
    (await exists(join(dir, 'tests'))) || /pytest/.test(requirements)
      ? poetry || uv
        ? `${prefix}python -m pytest -q`
        : `${interpreter} -m pytest -q`
      : ''
  const firstExisting = async (names) => {
    for (const name of names) if (await exists(join(dir, name))) return name
    return ''
  }
  if (await exists(join(dir, 'manage.py'))) {
    return {
      kind: 'python',
      framework: 'django',
      devCommand: `${prefix}python manage.py runserver 8000`,
      buildCommand: '',
      testCommand: `${prefix}python manage.py test`,
      port: DEFAULT_PORTS.django,
    }
  }
  if (/\bflask\b/i.test(requirements)) {
    const entry = await firstExisting(['app.py', 'main.py', 'wsgi.py', 'server.py'])
    return {
      kind: 'python',
      framework: 'flask',
      devCommand: entry ? `${interpreter} ${entry}` : `${prefix}flask run`,
      buildCommand: '',
      testCommand: pytest,
      port: DEFAULT_PORTS.flask,
    }
  }
  // FastAPI/uvicorn 项目的惯例是 app/main.py 里 app = FastAPI()
  if (/\bfastapi\b/i.test(requirements)) {
    const module = (await exists(join(dir, 'app/main.py'))) ? 'app.main:app' : (await exists(join(dir, 'main.py'))) ? 'main:app' : ''
    if (module) {
      return {
        kind: 'python',
        framework: 'fastapi',
        devCommand: `${interpreter} -m uvicorn ${module} --host 127.0.0.1 --port 8000`,
        buildCommand: '',
        testCommand: pytest,
        port: DEFAULT_PORTS.python,
      }
    }
  }
  if (/streamlit/i.test(requirements)) {
    const entry = await firstExisting(['app.py', 'main.py', 'streamlit_app.py'])
    return { kind: 'web', framework: 'streamlit', devCommand: `${prefix}streamlit run ${entry || 'app.py'}`, buildCommand: '', testCommand: pytest, port: 8501 }
  }
  if (requirements.trim()) {
    const entry = await firstExisting(['main.py', 'app.py', 'run.py'])
    return { kind: 'python', framework: 'python', devCommand: entry ? `${interpreter} ${entry}` : '', buildCommand: '', testCommand: pytest, port: DEFAULT_PORTS.python }
  }
  // 没有依赖清单也认一下入口脚本：很多小工具就一个 main.py
  for (const name of ['main.py', 'app.py', 'run.py']) {
    if (await exists(join(dir, name))) return { kind: 'python', framework: 'python', devCommand: `${interpreter} ${name}`, buildCommand: '', testCommand: pytest, port: DEFAULT_PORTS.python }
  }

  // ---- java：Maven 多模块是最常见的坑（聚合 pom 上没有启动插件）
  const pom = await readTextSafe(join(dir, 'pom.xml'))
  if (pom) return await mavenPlan(dir, pom)

  const gradleFile = (await exists(join(dir, 'build.gradle'))) ? 'build.gradle' : (await exists(join(dir, 'build.gradle.kts'))) ? 'build.gradle.kts' : ''
  if (gradleFile) {
    const gradle = await readTextSafe(join(dir, gradleFile))
    // 有 wrapper 用 wrapper：没装的机器上 gradle 命令可能不存在，而仓库自带的 wrapper 一定有。
    const hasWrapper = (await exists(join(dir, 'gradlew.bat'))) || (await exists(join(dir, 'gradlew')))
    const g = hasWrapper ? (process.platform === 'win32' ? '.\\gradlew' : './gradlew') : 'gradle'
    const android = gradle.includes('com.android.application')
    const boot = gradle.includes('org.springframework.boot')
    return {
      kind: android ? 'app' : 'java',
      framework: android ? 'android' : boot ? 'spring' : 'gradle',
      devCommand: android ? `${g} assembleDebug` : boot ? `${g} bootRun` : '',
      buildCommand: android ? '' : `${g} build -x test`,
      testCommand: `${g} test`,
      port: DEFAULT_PORTS.gradle,
    }
  }

  // ---- go / rust / dotnet / php / ruby
  if (await exists(join(dir, 'go.mod'))) {
    return { kind: 'go', framework: 'go', devCommand: 'go run .', buildCommand: 'go build -o app.exe .', testCommand: 'go test ./...', port: DEFAULT_PORTS.go }
  }
  if (await exists(join(dir, 'Cargo.toml'))) {
    return { kind: 'rust', framework: 'rust', devCommand: 'cargo run', buildCommand: 'cargo build', testCommand: 'cargo test', port: 0 }
  }
  const csproj = (await readdir(dir).catch(() => [])).find((name) => name.endsWith('.csproj') || name.endsWith('.sln'))
  if (csproj) {
    return { kind: 'dotnet', framework: 'dotnet', devCommand: 'dotnet run', buildCommand: 'dotnet build', testCommand: 'dotnet test', port: 5000 }
  }
  const composer = await readTextSafe(join(dir, 'composer.json'))
  if (composer) {
    const artisan = await exists(join(dir, 'artisan'))
    return {
      kind: 'php',
      framework: artisan ? 'laravel' : 'php',
      devCommand: artisan ? 'php artisan serve --port=8000' : 'php -S 127.0.0.1:8000 -t public',
      buildCommand: '',
      testCommand: artisan ? 'php artisan test' : '',
      port: 8000,
    }
  }
  const gemfile = await readTextSafe(join(dir, 'Gemfile'))
  if (gemfile) {
    const rails = (await exists(join(dir, 'config/application.rb'))) || /rails/i.test(gemfile)
    return {
      kind: 'ruby',
      framework: rails ? 'rails' : 'ruby',
      devCommand: rails ? 'bundle exec rails server -p 3000' : 'bundle exec ruby app.rb',
      buildCommand: '',
      testCommand: rails ? 'bundle exec rails test' : '',
      port: 3000,
    }
  }

  return null
}

/**
 * Maven 的启动计划。
 *
 * 两种情况差别很大，混在一起就会出现「spring-boot:run 报 MojoExecutionException」：
 *   · 单体项目：pom 里直接有启动插件 → `mvn spring-boot:run`
 *   · 聚合项目（packaging=pom 或带 <modules>）：根的 pom 没有可运行的主类，
 *     必须先挑出**带 spring-boot-maven-plugin 的模块**，用 -pl/-am 跑它。
 * 找不到插件时退回「先 package、再 java -jar」：cmd 不展开通配符，所以用 for 循环选 jar。
 */
async function findMainClass(dir) {
  // 有些 pom 声明了 spring-boot 依赖但模块本身是库（没有 main），
  // 直接 mvn spring-boot:run 只会得到 "Unable to find a suitable main class"。
  // 反过来，工具类里也常带一个仅供手测的 main，所以按命名约定优先。
  const root = join(dir, "src", "main", "java")
  if (!(await exists(root))) return ""
  const stack = [root]
  const found = []
  let seen = 0
  while (stack.length) {
    const current = stack.pop()
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (seen > 400) break
      if (entry.isDirectory()) {
        stack.push(join(current, entry.name))
        continue
      }
      if (!entry.name.endsWith(".java")) continue
      seen += 1
      const text = await readTextSafe(join(current, entry.name))
      if (!/public\s+static\s+void\s+main\s*\(/.test(text)) continue
      const pkg = (text.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1] || ""
      const simple = entry.name.replace(/\.java$/, "")
      found.push({ full: pkg ? `${pkg}.${simple}` : simple, simple })
    }
  }
  if (!found.length) return ""
  const entry = found.find((item) => /(Application|App|Main|Run|Startup|Bootstrap|Server)$/.test(item.simple))
  return entry ? entry.full : found[0].full
}

async function mavenPlan(dir, pom) {
  const isAggregator = /<packaging>\s*pom\s*<\/packaging>/.test(pom) || /<modules>/.test(pom)
  const plugin = /spring-boot-maven-plugin/.test(pom)
  const mainClass = await findMainClass(dir)
  if (!isAggregator) {
    const buildCommand = 'mvn -DskipTests package'
    const testCommand = 'mvn test'
    if (plugin && mainClass) {
      return { kind: 'java', framework: 'spring', devCommand: 'mvn spring-boot:run', buildCommand, testCommand, port: (await javaPortOf(dir)) || DEFAULT_PORTS.maven }
    }
    if (mainClass && /(Application|App|Main|Run|Startup|Bootstrap|Server)$/.test(mainClass.split(".").pop() || "")) {
      // 普通 Java main：用 exec 插件跑，避免依赖可执行 jar 和通配符展开。
      return { kind: 'java', framework: 'maven', devCommand: `mvn exec:java -Dexec.mainClass=${mainClass}`, buildCommand, testCommand, port: DEFAULT_PORTS.maven }
    }
    // 库模块（没有 main）：能构建、能跑测试，但没有可启动的进程。
    return { kind: 'java', framework: 'maven', devCommand: '', buildCommand, testCommand, port: DEFAULT_PORTS.maven }
  }

  // 聚合项目：逐个模块看 pom，找带启动插件的那个（通常就是启动模块）。
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const modules = []
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
    const modulePom = await readTextSafe(join(dir, entry.name, 'pom.xml'))
    if (!modulePom) continue
    modules.push({ name: entry.name, pom: modulePom })
  }
  // Spring Cloud 多服务工程：递归识别所有可启动模块和 compose 基础设施。
  // 这类工程每个模块只是整体的一部分，只启动 candidates[0]（通常是 auth）没有意义，
  // 必须按服务编排；返回完整的 services 清单交给运行层逐个拉起。
  const multi = await detectSpringServices(dir, pom)
  if (multi.services.length > 1) {
    const primary =
      multi.services.find((item) => item.group === '网关') ||
      multi.services.find((item) => item.group !== '监控') ||
      multi.services[0]
    return {
      kind: 'java',
      framework: 'spring',
      devCommand: primary.command,
      buildCommand: 'mvn -DskipTests install',
      testCommand: 'mvn test',
      port: primary.port || DEFAULT_PORTS.maven,
      services: multi.services,
      infra: multi.infra,
      composeFile: multi.composeFile,
    }
  }

  const candidates = []
  for (const item of modules) {
    if (!/spring-boot-maven-plugin/.test(item.pom)) continue
    if (!(await findMainClass(join(dir, item.name)))) continue
    candidates.push(item)
  }
  const runnable = candidates[0]
  if (runnable) {
    // 不能用 `mvn -pl X -am spring-boot:run`：-am 会把父 pom 也放进 reactor，
    // 父 pom 没有主类，插件在它上面直接报 "Unable to find a suitable main class"。
    // 正确做法是先把依赖模块 install 进本地仓库，再只对启动模块跑 spring-boot:run
    // —— 只有一个项目在 reactor 里，插件才不会去父 pom 上找主类。
    const moduleDir = join(dir, runnable.name)
    return {
      kind: 'java',
      framework: 'spring',
      devCommand: `mvn -pl ${runnable.name} spring-boot:run`,
      buildCommand: `mvn -pl ${runnable.name} -am -DskipTests install`,
      testCommand: `mvn -pl ${runnable.name} -am test`,
      port: (await javaPortOf(moduleDir)) || DEFAULT_PORTS.maven,
    }
  }
  if (modules.length) {
    // 没有哪个模块带启动插件，多半是纯库的聚合工程：不编启动命令，
    // 让界面提示「可在运行配置里自己填」，好过点了报一堆看不懂的错。
    return {
      kind: 'java',
      framework: 'maven',
      devCommand: '',
      buildCommand: 'mvn -DskipTests install',
      testCommand: 'mvn test',
      port: DEFAULT_PORTS.maven,
    }
  }
  return { kind: 'java', framework: 'maven', devCommand: 'mvn spring-boot:run', buildCommand: 'mvn -DskipTests package', testCommand: 'mvn test', port: DEFAULT_PORTS.maven }
}
/**
 * Java 项目的端口通常写在 application.yml / application.properties 里，
 * 而且百家百样（server.port、server:\n  port:）。启动日志里不会打出 `localhost:端口`，
 * 只能从配置里读，否则界面永远停在「启动中」。
 */
async function javaPortOf(dir) {
  const bases = [
    join(dir, 'src/main/resources'),
    join(dir, 'src/main/resources/config'),
    dir,
  ]
  const candidates = []
  for (const base of bases) {
    // 带 profile 的优先：application-dev.yml 里的端口才是真正在用的那个。
    for (const name of ['application-dev.yml', 'application-dev.yaml', 'application.yml', 'application.yaml', 'application.properties']) {
      candidates.push(join(base, name))
    }
  }
  for (const file of candidates) {
    const text = await readTextSafe(file)
    if (!text) continue
    const yaml = text.match(/^\s*port:\s*(\d{2,5})\s*$/m)
    if (yaml) return Number(yaml[1])
    const props = text.match(/^\s*server\.port\s*=\s*(\d{2,5})\s*$/m)
    if (props) return Number(props[1])
  }
  return 0
}

/** 往上找 .venv / venv：monorepo 常把虚拟环境放在上层，命令却要在子目录里跑。 */
async function venvPythonOf(dir) {
  const candidates = process.platform === 'win32' ? ['Scripts/python.exe', 'python.exe'] : ['bin/python', 'bin/python3']
  let current = dir
  for (let depth = 0; depth < 3; depth += 1) {
    for (const venv of ['.venv', 'venv']) {
      for (const rel of candidates) {
        const target = join(current, venv, rel)
        const info = await stat(target).catch(() => null)
        if (info && info.isFile()) return target
      }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return ''
}

/** 某个可执行文件在不在 PATH 上（Windows 还会试 .cmd/.exe）。 */
async function resolveOnPath(name) {
  const exts = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : ['']
  const dirs = String(process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      const info = await stat(candidate).catch(() => null)
      if (info && info.isFile()) return candidate
    }
  }
  return ''
}

/** 开发端口可能写在 .env 里（VITE_APP_PORT 等），先读成表再解析配置里的表达式。 */
const PORT_ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local']

async function readPortEnv(dir) {
  const env = new Map()
  for (const name of PORT_ENV_FILES) {
    const text = await readTextSafe(join(dir, name))
    if (!text) continue
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const at = line.indexOf('=')
      if (at <= 0) continue
      const key = line.slice(0, at).trim()
      let value = line.slice(at + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      env.set(key, value)
    }
  }
  return env
}

function validPort(value) {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0
}

/** 把 `9300`、`Number(env.VITE_APP_PORT)`、`process.env.PORT` 统一解析成端口。 */
function portFromExpression(expression, env) {
  const text = String(expression || '').trim()
  const literal = /^['"]?(\d{2,5})['"]?$/.exec(text)
  if (literal) return validPort(literal[1])
  // vite 的 loadEnv 把 .env 里的值注入给配置函数，这里按同一份文件解析，
  // 否则 `port: Number(env.VITE_APP_PORT)` 会被当成“没有端口”，回退到默认 5173。
  const key = /(?:process\.env|import\.meta\.env|\benv)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(text)
  if (key) return validPort(env.get(key[1]) ?? process.env[key[1]] ?? '')
  return 0
}

/** 截出 server/devServer 的配置块：配置里可能还有 preview.port，不能取第一个 port。 */
function serverBlockOf(text) {
  const at = /(?:^|[\s,{])(?:server|devServer)\s*:\s*\{/.exec(text)
  if (!at) return ''
  const start = text.indexOf('{', at.index)
  let depth = 0
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(at.index, index + 1)
    }
  }
  return text.slice(at.index)
}

/**
 * 配置里写端口时以配置为准。端口可能来自字面量、.env（VITE_APP_PORT）、
 * manifest.json 或 npm 脚本的 --port；解析不出来时返回 0，交给启动日志认领，
 * 不再回退到默认端口去误报“端口被占用”。
 */
export async function portHint(dir, framework) {
  const files = [
    'vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs', 'vite.config.mts',
    'next.config.js', 'next.config.mjs', 'quasar.config.ts', 'vue.config.js', 'vue.config.ts',
  ]
  const env = await readPortEnv(dir)
  let unresolved = false
  for (const name of files) {
    const text = await readFile(join(dir, name), 'utf8').catch(() => '')
    if (!text) continue
    const block = serverBlockOf(text) || text
    const match = /(?:^|[,\s{])port\s*:\s*([^,\n}]+)/.exec(block)
    if (match) {
      const port = portFromExpression(match[1], env)
      if (port) return port
      // 配置里确实写了 port，但值依赖运行时（没有对应 .env）：别猜默认端口。
      unresolved = true
    }
  }

  const manifest = await readFile(join(dir, 'manifest.json'), 'utf8').catch(() => '')
  if (manifest) {
    const block = /"?devServer"?\s*:\s*\{[\s\S]{0,600}?"port"\s*:\s*(\d{2,5})/.exec(manifest)
    if (block) return validPort(block[1])
    if (/"port"\s*:/.test(manifest)) return 0
  }

  const pkgText = await readFile(join(dir, 'package.json'), 'utf8').catch(() => '')
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText)
      for (const script of Object.values(pkg.scripts || {})) {
        const match = /(?:--port|-p)\s*[= ]?\s*(\d{2,5})/.exec(String(script))
        if (match) return validPort(match[1])
      }
    } catch {
      // package.json 坏了就按无端口处理，不要影响启动。
    }
  }

  return unresolved ? 0 : DEFAULT_PORTS[framework] || 0
}

/**
 * HBuilderX 直接管理的 uni-app 工程：有 manifest.json/pages.json/App.vue，
 * 但没有 CLI 依赖和 dev:h5 脚本。它能被识别成 app 工程，却没有可用的命令行启动方式；
 * 面板给「配置启动命令」而不是假装能自动跑。
 */
async function isHbuilderxProject(dir, pkg) {
  if (!(await exists(join(dir, 'manifest.json')))) return false
  if (!(await exists(join(dir, 'pages.json')))) return false
  if (!(await exists(join(dir, 'App.vue')))) return false
  const deps = {
    ...((pkg && pkg.dependencies) || {}),
    ...((pkg && pkg.devDependencies) || {}),
  }
  return !deps['@dcloudio/uni-app'] && !deps['@dcloudio/vite-plugin-uni']
}

/**
 * 探测一个目录：它是什么框架、怎么起、大概什么端口、git 在哪。
 * 任何一步读不到都只是少一条信息，不抛错 —— 探测失败也要能打开文件夹。
 */
export async function detectAt(dir) {
  const pkg = await readJsonSafe(join(dir, 'package.json'))
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}
  // 先按 packageManager 字段/最新锁文件选，再验证它真的能执行；声明了坏 shim 时回退 npm。
  const selection = await resolvePackageManager(dir, pkg)
  const manager = selection.manager
  const framework = frameworkOf(pkg)
  let script = ''
  for (const key of ['dev', 'start', 'serve', 'preview']) {
    if (typeof scripts[key] === 'string' && scripts[key].trim()) {
      script = key
      break
    }
  }
  const devCommand = script ? `${manager} run ${script}` : ''
  // build/test 只在项目自己声明了脚本时才算数：有 dev 脚本的 node 项目不需要先 build。
  const pkgBuild = pkg && typeof scripts.build === 'string' && scripts.build.trim() && !devCommand ? `${manager} run build` : ''
  const pkgTest = pkg && typeof scripts.test === 'string' && scripts.test.trim() ? `${manager} test` : ''
  const port = await portHint(dir, framework)
  const git = await gitInfo(dir)
  // 缺 node_modules 就跑不起来：vite/next 会直接报 “找不到模块”。
  // 面板据此提示“正在安装依赖”，而不是让用户自己猜。
  const needsInstall = Boolean(pkg) && !(await exists(join(dir, 'node_modules')))
  const installCommand = pkg ? `${manager} install` : ''

  // 总是问一遍别的生态：uni-app 既是 package.json 项目又有自己的脚本命名（dev:h5），
  // 只看 package.json 会把它当成普通 vite 项目，构建命令也拿不到。
  // ecosystemOf 内部已经保证「有 dev 脚本的普通 node 项目」直接早返回，不会多余读盘。
  const eco = await ecosystemOf(dir, pkg, scripts, manager)
  const finalFramework = eco && eco.framework === 'uniapp' ? 'uniapp' : framework || (eco ? eco.framework : '')
  let finalCommand =
    eco && eco.framework === 'uniapp' ? eco.devCommand || devCommand : devCommand || (eco ? eco.devCommand : '')
  const finalPort = port || (eco ? eco.port : 0)
  const testCommand = (eco && eco.testCommand) || pkgTest || ''
  const hbuilderx = !finalCommand && (await isHbuilderxProject(dir, pkg))

  // 版本只做“声明值”展示：Node 优先 package.json engines，Java 只在探测成 Java 项目时读 pom/gradle。
  // 读不到就留空，卡片不显示，避免把本机运行时版本误标成项目要求。
  let nodeVersion = nodeVersionOf(pkg)
  if (!nodeVersion) {
    nodeVersion = nodeVersionOf(null, await readTextSafe(join(dir, '.nvmrc')), await readTextSafe(join(dir, '.node-version')))
  }
  let javaVersion = ''
  if (eco && eco.kind === 'java') {
    const pom = await readTextSafe(join(dir, 'pom.xml'))
    const gradle = [await readTextSafe(join(dir, 'build.gradle')), await readTextSafe(join(dir, 'build.gradle.kts'))].join('\n')
    javaVersion = javaVersionOf(pom, gradle)
  }

  // 微信小程序：manifest.json 里有 mp-weixin，且没有 H5 启动方式。
  // 这种项目没有浏览器可预览的 dev server，不能给它拼 Web/H5 预览；
  // 能做的只有构建 mp-weixin，再把产物交给微信开发者工具。
  const manifest = await readJsonLoose(join(dir, 'manifest.json'))
  const hasMpWeixin = Boolean(manifest && manifest['mp-weixin'])
  const hasH5Dev =
    ['dev:h5', 'dev:app'].some((key) => typeof scripts[key] === 'string' && scripts[key].trim()) ||
    (typeof scripts.dev === 'string' && !/mp-weixin/i.test(scripts.dev) && /(h5|vite|web)/i.test(scripts.dev))
  const miniprogram = Boolean(hasMpWeixin && (hbuilderx || !hasH5Dev))
  if (miniprogram) finalCommand = ''

  const mpBuild =
    typeof scripts['build:mp-weixin'] === 'string' && scripts['build:mp-weixin'].trim()
      ? `${manager} run build:mp-weixin`
      : ''
  const buildCommand = miniprogram ? mpBuild : (eco && eco.buildCommand) || pkgBuild || ''
  // eco 认出了「能跑什么」就用它的类型；普通 node 项目 eco 会是 node 分支，同样准确。
  const kind = miniprogram
    ? 'miniprogram'
    : hbuilderx
      ? 'app'
      : eco && eco.kind
        ? eco.kind
        : finalCommand
          ? finalFramework === 'electron'
            ? 'app'
            : 'web'
          : pkg
            ? 'node'
            : 'other'

  return {
    name: (pkg && typeof pkg.name === 'string' && pkg.name.trim()) || baseName(dir),
    folderName: baseName(dir),
    packageName: (pkg && str(pkg.name)) || '',
    // kind 是给人看的「这是什么项目」：web / app / python / java / go / node / other。
    kind,
    framework: miniprogram ? 'mp-weixin' : hbuilderx ? 'hbuilderx' : finalFramework,
    // 项目声明版本，空串表示没有声明；卡片据此决定是否显示版本标签。
    nodeVersion: nodeVersion || null,
    javaVersion: javaVersion || null,
    manager,
    // 锁文件/packageManager 声明的管理器，以及因为本机不可执行而回退的标记。
    managerRequested: selection.requested,
    managerFallback: selection.fallback,
    script,
    devCommand: finalCommand,
    // 构建/测试：devCommand 里已经隐含构建的项目（vite/next/spring-boot:run）默认留空。
    buildCommand,
    buildFirst: Boolean(eco && eco.buildFirst),
    testCommand,
    port: miniprogram ? 0 : finalPort,
    // 多服务工程的完整服务清单与基础设施；普通项目为空数组，界面据此切换卡片形态。
    services: (eco && eco.services) || [],
    infra: (eco && eco.infra) || [],
    composeFile: (eco && eco.composeFile) || '',
    // 有没有可执行的启动命令：面板据此决定给不给「启动」按钮。
    runnable: Boolean(finalCommand),
    // HBuilderX 工程没有命令行启动方式，但仍然是可识别的 app 项目。
    hbuilderx,
    // 微信小程序没有浏览器预览，界面据此隐藏 Web/H5 与预览窗口。
    miniprogram,
    // 依赖与安装命令：node 项目缺 node_modules 时先装再启动。
    needsInstall: hbuilderx ? false : needsInstall,
    // 发布所需的地址/命令里能从仓库推出来的那几项。
    installCommand: hbuilderx ? '' : installCommand,
    scripts: Object.keys(scripts),
    git,
  }
}

/**
 * 探测一个工作区：自身信息 + 一层子项目。
 *
 * 之所以要子项目：用户常常把一个装着多个项目的父文件夹拖进来，这时父目录本身
 * 可能没有 package.json，真正能启动的是里面那几个子文件夹。这里只读一层，
 * 避免为了「发现项目」去扫整棵硬盘。
 */
export async function detectWorkspace(target) {
  const info = await stat(target).catch(() => null)
  if (!info || !info.isDirectory()) throw new Error('不是文件夹，或者路径不存在')
  const self = await detectAt(target)
  const children = []
  const entries = await readdir(target, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
    const childPath = join(target, entry.name)
    const hasManifest = (await exists(join(childPath, 'package.json'))) || (await exists(join(childPath, '.git')))
    if (!hasManifest) continue
    const child = await detectAt(childPath)
    children.push({
      path: childPath,
      name: child.name,
      folderName: child.folderName,
      kind: child.kind,
      framework: child.framework,
      nodeVersion: child.nodeVersion,
      javaVersion: child.javaVersion,
      devCommand: child.devCommand,
      port: child.port,
      runnable: child.runnable,
      branch: child.git.branch,
      remote: child.git.remote,
    })
    if (children.length >= 30) break
  }
  return { path: target, ...self, children }
}

/**
 * 找出一个文件夹里「能启动 / 已识别」的子文件夹。
 *
 * 为项目总览提供已识别的子项目。
 * 这里只往下看两层（`dy/ai-company/web` 这种够用），跳过 node_modules 之类的依赖目录，
 * 上限 40 条：这不是项目管理器，是给当前工作区做的一次小普查。
 *
 * HBuilderX 工程单独标出来：它不是“能自动跑”，但也不是普通目录，
 * 面板据此给「配置启动命令」，而不是什么都不显示。
 */
export async function collectProjects(target, depth) {
  const found = []
  const walk = async (dir, left) => {
    if (found.length >= 40 || left < 0) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const children = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name))
      .map((entry) => join(dir, entry.name))
      .slice(0, 40)
    // 同一层的探测互相独立，最多并发 4 个；递归仍按原顺序进行，结果稳定。
    const infos = await mapLimit(children, 4, (childPath) => detectAt(childPath))
    for (let index = 0; index < children.length; index += 1) {
      if (found.length >= 40) return
      const childPath = children[index]
      const info = infos[index]
      if (info.runnable || info.hbuilderx || info.miniprogram) {
        found.push({
          path: childPath,
          name: info.name,
          folderName: info.folderName,
          kind: info.kind,
          framework: info.framework,
          nodeVersion: info.nodeVersion,
          javaVersion: info.javaVersion,
          devCommand: info.devCommand,
          buildCommand: info.buildCommand,
          testCommand: info.testCommand,
          port: info.port,
          runnable: info.runnable,
          hbuilderx: info.hbuilderx,
          miniprogram: info.miniprogram,
          manager: info.manager,
          managerFallback: info.managerFallback,
          services: info.services || [],
          infra: info.infra || [],
        })
        continue
      }
      if (left > 0) await walk(childPath, left - 1)
    }
  }
  await walk(target, Math.max(0, depth - 1))
  return found
}
