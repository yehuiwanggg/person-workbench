// Workbench server methods: split from index.js, installed onto Workbench.prototype.
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { clip, readTextSafe, samePath, spawnOnce, str, stripAnsi, TEXT_PREVIEW } from '../shared.js'
import { canClaimPort, shouldAdoptExternalPort } from '../port-claim.js'
import { loggedPortOf } from '../log-port.js'
import { clearBuildStamp, mavenRepoOf, parseModules, planSpringInstall, readBuildStamp, runModuleOf, writeBuildStamp } from '../maven-plan.js'
import { normalizeRunPort, sanitizeRunCommand } from '../run-command.js'
import { decodeText, probeAnyHost, probePort, previewUrlOf, urlForPort, splitCommand, shellArgv, LOG_RING, GRACE_MS, COMMAND_TIMEOUT_MS } from './common.js'
import { listeningPorts } from '../listen-ports.js'

// 卡片上只显示“最后一行业务输出”。工作台自己写的 [workbench] 提示紧跟进程退出后，
// 如果直接取最后一条，会把真正的报错盖掉；Windows 的报错又经常拆成两行，
// 只取最后一行会得到“operable program or batch file.”这种没用的尾巴。
// 因此在最后几十行里优先找报错行，没有报错才回退到真正的最后一行。
const OUTPUT_ERROR_RE = /error|failed|failure|exception|cannot|not recognized|command not found|no such file|unable to|无法|失败|错误|拒绝|不存在|不是内部或外部命令/i

function lastOutputLine(entry) {
  if (!entry || !Array.isArray(entry.logs)) return null
  let fallback = null
  let scanned = 0
  for (let i = entry.logs.length - 1; i >= 0 && scanned < 30; i--) {
    const text = stripAnsi(String(entry.logs[i]?.text || '')).replace(/\r/g, '').trim()
    if (!text || text.startsWith('[workbench]')) continue
    if (!fallback) fallback = text
    if (OUTPUT_ERROR_RE.test(text)) return clip(text, 160)
    scanned++
  }
  return fallback ? clip(fallback, 160) : null
}

export function serverState(id) {
    const entry = this.servers.get(id)
    const project = this.project(id)
    // 多服务项目：把 `<id>::<service>` 的运行记录聚合回来，界面只看 project id。
    const aggregate = typeof this.serviceAggregateOf === 'function' ? this.serviceAggregateOf(id) : null
    if (!entry) {
      const url = project ? previewUrlOf(project) : ''
      const detected = (project && project.detected) || {}
      // path 必须带上：界面按路径把服务状态挂回项目卡片（serverForPath），
      // 聚合状态没有独立 entry，缺 path 就会被当成“孤儿服务”丢掉。
      const base = {
        id,
        path: project ? project.path : '',
        status: 'stopped',
        url,
        port: project ? project.port : 0,
        startedAt: 0,
        pid: 0,
        command: '',
        kind: detected.kind || '',
        framework: detected.framework || '',
        outputLast: null,
      }
      return aggregate ? { ...base, ...aggregate } : base
    }
    const base = {
      id,
      path: project ? project.path : '',
      status: entry.status,
      // 命令与端口都带上：面板要显示“现在跑的到底是哪条命令”，
      // 尤其在用户只打开文件夹、命令来自自动识别时。
      command: entry.command || '',
      phases: entry.phases || [],
      kind: entry.kind || '',
      framework: entry.framework || '',
      url: entry.url || (project ? previewUrlOf(project) : ''),
      port: entry.port || (project ? project.port : 0),
      startedAt: entry.startedAt,
      pid: entry.pid || 0,
      exit: entry.exit || null,
      // 自检用：认领过几次端口（面板不显示，排查“状态卡在启动中”时看这个）。
      claims: entry.claims || 0,
      // 端口在本次启动前就已被人监听、且一直没释放：服务其实是别人（多半是用户自己
      // 在 IDEA 或上一次会话里）跑起来的。面板据此标注，避免把「外部进程」说成本次启动。
      external: Boolean(entry.external),
      // 卡片最后一行显示最近一条业务输出；完整日志仍走 /logs。
      outputLast: lastOutputLine(entry),
    }
    return aggregate ? { ...base, ...aggregate } : base
  }

export function listServers() {
    return this.projects().map((project) => this.serverState(project.id))
  }

  /**
   * 按文件夹路径拿记录，没有就安静地建一条。
   *
   * 面板改成「一个文件夹就是一个项目」之后，用户点的是树里的文件夹，
   * 手上并没有记录 id；记录只在启动/设置时才需要存在，所以按需补，
   * 不把「新建项目」当成一个要先做的事。
   */
export async function ensureProject(rawPath) {
    const target = resolve(str(rawPath).trim())
    if (!target) throw new Error('缺少文件夹路径')
    const existing = this.state.projects.find((item) => samePath(item.path, target))
    if (existing) return existing
    return this.addWorkspace(target)
  }

  /** 运行配置里的环境变量：一行一个 KEY=VALUE，空行与 # 注释忽略。 */
export function envOf(project) {
    const extra = {}
    const lines = String(project.envText || '').split(/\r?\n/)
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const at = line.indexOf('=')
      if (at <= 0) continue
      const key = line.slice(0, at).trim()
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
      extra[key] = line.slice(at + 1).trim()
    }
    return extra
  }

export async function startServer(id, extraEnv = {}, options = {}) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    const existing = this.servers.get(id)
    if (existing && (existing.status === 'starting' || existing.status === 'running' || existing.status === 'installing')) {
      return this.serverState(id)
    }
    if (!project.path) throw new Error('这个工作区还没有目录')
    if (this.buildLocks instanceof Set && this.buildLocks.has(project.path)) {
      throw new Error('这个项目正在构建或执行 Maven 任务，请等它结束再启动服务')
    }
    const resolved = await this.resolveProject(project)
    // 命令/端口可以由调用方（模型工具、HTTP 接口）显式给：多模块仓库里探测经常猜不准，
    // 但命令仍必须过白名单——spawn 出来的是工作台进程，不能借它执行任意 shell。
    const override = options && typeof options === 'object' ? options : {}
    const overrideCommand = sanitizeRunCommand(override.command)
    const overridePort = normalizeRunPort(override.port)
    // 多服务工程：项目级「启动」= 全部启动。单个模块的 spring-boot:run 只是整体的一部分，
    // 拉起 auth 却去打开 8080 会把用户引到错误的地方；显式命令仍按调用方的命令跑。
    const detectedServices = (resolved.detected && resolved.detected.services) || []
    if (!overrideCommand && detectedServices.length > 1) {
      return this.startAllServices(id, extraEnv)
    }
    const command = overrideCommand || resolved.devCommand
    if (!command) {
      // 没有 package.json 或没有 dev/start 脚本时，探测给不出命令；
      // 这是「用户选了一个普通文件夹」，不是错误，所以在设置里填一条即可。
      throw new Error('这个文件夹里没找到可用的启动命令，可以在「设置 › 高级」里手动填一条')
    }

    // 启动前先看端口有没有被别的实例占着。旧实现只看「端口能连上」，
    // 于是另一个地方已经跑着的项目会被误认成本次启动成功，先打开预览、
    // 随后新进程才报 EADDRINUSE。这里记录基线，下面只接受「启动后新出现」的监听。
    const wantedPort = overridePort || resolved.port || 0
    const portOpenBefore = wantedPort ? await probeAnyHost(wantedPort) : false
    // 启动前的监听端口快照：猜的端口可能被 profile/命令行覆盖（yurun-zc 猜 17888、实际 8080），
    // 真端口只能靠「启动后新出现的监听」发现。
    const listenBefore = await listeningPorts()

    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') {
      throw new Error('宿主没有提供 subprocess 服务，无法启动本地服务')
    }

    // 依赖没装就先装：node 项目没 node_modules 时直接启动只会得到一句
    // “Cannot find module”，用户很难判断是依赖问题还是命令问题。
    //
    // 这里把安装和启动拼成同一条 shell 命令（install && run），而不是开两个进程：
    // npm 在 Windows 上会派生孙进程，单独那个安装进程的 done 有时迟迟不结算，
    // 界面就会永远停在「安装依赖」。串成一条命令后，安装失败也自然停在这里。
    const detected = resolved.detected || {}
    const installCommand = project.installCommand || detected.installCommand || ''
    // 显式命令由调用方负责依赖/构建顺序；工作台再插一条 install 会改变它给出的语义，
    // 也会把「启动失败」变成「先装十分钟依赖」。
    const needsInstall = !overrideCommand && project.autoInstall !== false && detected.needsInstall && installCommand
    const buildCommand = project.buildCommand || detected.buildCommand || ''

    // 三步按顺序拼成一条 shell 命令，而不是开三个进程：
    //   · 只有一个进程，宿主 reload 时不会留下孤儿安装进程；
    //   · 任何一步失败，`&&` 会立刻截断，界面看到的就是“卡在哪一步 + 那一步的报错”。
    // 阶段名用 ASCII 输出，避免 cmd 的代码页把中文 echo 成乱码。
    // 开发态默认不先构建：vite / uni-app 这类 dev 服务自己会边编译边服务，
    // 每次启动都多跑一次 build 只会让「点运行 → 能用」变慢。
    // 例外：用户显式填了构建命令；或项目本身要求先构建（没有 dev 脚本、只能 build + start）。
    //
    // Spring 单独处理：`mvn spring-boot:run` 自己会编译改过的类，单体工程不需要先 package；
    // 聚合工程也不用每次都 `-am install`，只有在兄弟模块的 src/main 比 target/classes 新时，
    // 才把改过的模块装进本地仓库——否则启动模块会拿到仓库里的旧 jar。
    let needsBuild =
      !overrideCommand &&
      Boolean(buildCommand) &&
      (Boolean(project.buildCommand) || detected.buildFirst === true)
    let buildPlanCommand = buildCommand
    // 基线：启动时把各模块当前源码时间写到 <root>/target/.workbench-maven.json，
    // 下次启动只把比它新的模块视为需要重装（git 检出会刷新所有文件的 mtime）。
    let mavenRoot = ''
    let mavenStamp = null
    const mavenRepo = mavenRepoOf(extraEnv)
    if (!overrideCommand && !project.buildCommand && detected.framework === 'spring') {
      if (!runModuleOf(command)) {
        needsBuild = false
      } else {
        const pom = await readTextSafe(resolve(project.path, 'pom.xml'))
        const plan = await planSpringInstall({
          root: project.path,
          command,
          modules: parseModules(pom),
          stamp: await readBuildStamp(project.path, { repo: mavenRepo }),
        })
        needsBuild = plan.needed
        if (plan.needed) buildPlanCommand = plan.command
        mavenRoot = project.path
        mavenStamp = plan.stamp
      }
    }
    const steps = []
    if (needsInstall) steps.push({ key: 'install', command: installCommand })
    if (needsBuild) steps.push({ key: 'build', command: buildPlanCommand })
    steps.push({ key: 'run', command })
    const runCommand = steps.length > 1 ? steps.map((step) => `echo [workbench] ${step.key} && ${step.command}`).join(' && ') : command

    const spec = await this.argvOf(runCommand, resolved.shell, project.path)
    const argv = spec.argv
    let handle
    try {
      handle = subprocess.spawn({
        argv,
        cwd: project.path,
        env: { ...process.env, ...this.envOf(project), ...extraEnv },
        // wsl 的启动命令是从 stdin 喂给 bash 的（见 argvOf），所以这里要带上 input。
        stdio: { stdin: spec.input ? { data: spec.input } : 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: GRACE_MS,
      })
    } catch (error) {
      throw new Error(`启动失败：${error && error.message ? error.message : String(error)}`)
    }

    /** @type {{handle: any, status: string, url: string, port: number, startedAt: number, pid: number, logs: Array<{t: number, text: string}>, exit: object|null}} */
    const entry = {
      handle,
      path: project.path,
      status: 'starting',
      url: project.previewUrl || (wantedPort ? `http://127.0.0.1:${wantedPort}/` : ''),
      port: wantedPort,
      // 日志里的端口只作参考：堆栈、报错、依赖输出的 URL 里都可能出现别的端口号。
      // 记下本次启动认定的端口，认领时对不上就不采信（不然面板会显示一个没人监听的端口）。
      portHint: wantedPort,
      // 启动前该端口是否已被占用；已被占用时只能等旧监听消失后再接受，
      // 不能把「别人正在跑」当成「本次启动成功」。
      initialPortOpen: portOpenBefore,
      portReleased: false,
      // 启动前的监听集合 + 日志里是否已经出现「启动成功」标记，供端口发现用。
      listenBefore,
      startupSeen: false,
      startedAt: Date.now(),
      pid: handle.pid || 0,
      logs: [],
      logSequence: 0,
      logGeneration: randomUUID(),
      exit: null,
      command: runCommand,
      // Maven 聚合工程的构建基线：启动时写到 <root>/target/.workbench-maven.json。
      mavenRoot,
      mavenStamp,
      // 这次启动会依次做哪几步：面板据此显示「安装 → 构建 → 启动」。
      phases: steps.map((step) => step.key),
      // 类型决定「运行与预览」给网页还是给终端：web/app 是前端，其余按后端处理。
      kind: (resolved.detected && resolved.detected.kind) || '',
      // 框架名也带上：同样是 web，express/django/fastapi 这类只提供接口，
      // 面板据此给终端而不是网页预览。
      framework: (resolved.detected && resolved.detected.framework) || '',
    }
    this.servers.set(id, entry)
    // 先把「当前源码状态」记成构建基线：build/install 跑完这一轮就算对齐了。
    // 进程异常退出时下面会清掉它，下次启动重新判断，避免把半个成功当成已构建。
    if (mavenRoot && mavenStamp) void writeBuildStamp(mavenRoot, mavenStamp, { repo: mavenRepo })

    // 端口不能靠猜：日志正则只能认 banner，java 干脆不打地址，配置里写的还可能被
    // profile / 命令行覆盖；而经 cmd 包一层的命令，pid 是 cmd 的、查不到孙进程。
    // 这里按「能不能连上」判断：端口真的在收连接，才算起来了。
    {
      const entryRef = entry
      const wanted = wantedPort
      const watch = async () => {
        if (!wanted) {
          // 没有候选端口（CLI、批处理）就只看进程自己：还活着就算 running。
          await new Promise((resolve) => {
            setTimeout(resolve, 3000)
          })
          if (this.servers.get(id) === entryRef && entryRef.handle && entryRef.status === 'starting') {
            entryRef.status = 'running'
            this.broadcast({ type: 'server', server: this.serverState(id) })
          }
          return
        }
        // 构建耗时不可控：Maven 多模块 install、首次 npm ci 都可能超过 3 分钟。
        // 原来 120 次 ×1.5s 会在端口出现之前静默放弃，界面就永远停在「启动中」——
        // yurun-zc 这种「先 mvn install 再 spring-boot:run」的项目正好踩到。
        // 现在只按进程还在不在收尾，最多等 30 分钟，并每分钟写一条等待提示。
        const maxAttempts = 1200
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          if (attempt > 0 && attempt % 40 === 0 && this.servers.get(id) === entryRef && entryRef.status === 'starting') {
            this.appendLog(id, `\n[workbench] 仍在等待端口 ${wanted}（构建或启动较慢，已等待 ${Math.round(attempt * 1.5)} 秒）\n`)
          }
          // 已经被日志横幅认领成 running 就别再抢 init 里猜的端口（uni-app 这类真实端口
          // 常常和 package.json/vite 配置里写的不是同一个）。
          if (this.servers.get(id) !== entryRef || entryRef.status === 'exited' || entryRef.status === 'running') return
          const reachable = await probeAnyHost(wanted)
          // 启动前端口已经被占用：在观察到它先释放之前，绝不把旧监听当成本次启动成功。
          // 常见场景就是用户在别处已经启动了同一个项目；新进程随后会报 EADDRINUSE 退出。
          if (portOpenBefore && !entryRef.portReleased) {
            if (!reachable) {
              entryRef.portReleased = true
              continue
            }
            if (!entryRef.portWaitLogged) {
              entryRef.portWaitLogged = true
              this.appendLog(id, `\n[workbench] 端口 ${wanted} 在启动前已被占用，等待本次进程接管或退出\n`)
            }
            // 端口一直由外部进程占着、本次子进程也还活着：等够宽限期就如实标成
            // 「已在运行（外部进程）」。旧逻辑在这里无限等待，界面会永久停在启动中，
            // 而用户看到的恰恰是「其实是已经启动了的」。
            if (
              shouldAdoptExternalPort({
                initialPortOpen: entryRef.initialPortOpen,
                portReleased: entryRef.portReleased,
                reachable,
                childAlive: Boolean(entryRef.handle),
                waitedMs: Date.now() - entryRef.startedAt,
              })
            ) {
              entryRef.external = true
              entryRef.port = wanted
              entryRef.url = await urlForPort(wanted, entryRef.url)
              entryRef.status = 'running'
                this.appendLog(
                id,
                `\n[workbench] 端口 ${wanted} 启动前已在监听，按「已在运行（外部进程）」处理，本次启动未接管该端口\n`,
              )
              this.broadcast({ type: 'server', server: this.serverState(id) })
              return
            }
            await new Promise((resolve) => {
              setTimeout(resolve, 1500)
            })
            continue
          }
          if (reachable) {
            // 端口能连上不代表是我们的进程：上一次残留的实例也在这个端口上。
            // handle 置空 / 状态已 exited 说明本次进程已经退出，不能再翻成运行中。
            const claimable = canClaimPort({
              initialPortOpen: entryRef.initialPortOpen,
              portReleased: entryRef.portReleased,
              portHint: entryRef.portHint,
              port: wanted,
              childAlive: Boolean(entryRef.handle),
              status: entryRef.status,
            })
            if (!claimable) return
            // 另一个工作台服务已经占着这个端口时也不算数（两个 vite 都想要 5173：
            // 后起的那一个其实自动换到 5174，等它的日志横幅来认领）。
            const takenByOther = Array.from(this.servers.entries()).some(
              ([otherId, other]) =>
                otherId !== id &&
                other.port === wanted &&
                (other.status === 'running' || other.status === 'starting' || other.status === 'installing'),
            )
            if (takenByOther) {
              await new Promise((resolve) => {
                setTimeout(resolve, 1500)
              })
              continue
            }
            entryRef.port = wanted
            entryRef.url = await urlForPort(wanted, entryRef.url)
            if (entryRef.status === 'starting' || entryRef.status === 'installing') entryRef.status = 'running'
            this.appendLog(id, `\n[workbench] 端口 ${wanted} 已就绪\n`)
            this.broadcast({ type: 'server', server: this.serverState(id) })
            return
          }
          // 猜的端口一直没人监听、但日志已经说「Started」：多半是 server.port 被
          // profile/命令行/启动参数覆盖了（yurun-zc 猜 17888、实际监听 8080）。
          // 这里按「启动后新出现的监听端口」认领一次，否则界面会永久停在启动中。
          if (entryRef.startupSeen && listenBefore && attempt % 3 === 0) {
            const claimed = await this.claimDiscoveredPort(id, entryRef, listenBefore)
            if (claimed) return
          }
          await new Promise((resolve) => {
            setTimeout(resolve, 1500)
          })
        }
      }
      void watch()
    }

    const capture = (chunk) => this.appendLog(id, chunk)
    if (handle.stdout && typeof handle.stdout.on === 'function') handle.stdout.on('data', capture)
    if (handle.stderr && typeof handle.stderr.on === 'function') handle.stderr.on('data', capture)


    const done = handle.done
    if (done && typeof done.then === 'function') {
      done
        .then((outcome) => {
          // 进程自己退出后**保留**条目：退出码和日志是用户唯一能自诊断的线索
          // （最常见的是命令写错、node 不在 PATH、端口被占用）。
          // 之前这里直接 delete，面板会退回“未启动”且日志为空，
          // 表现成“点了启动什么都没发生”，用户无从排查。
          if (this.servers.get(id) !== entry) return // 已被 stopServer 接管，不再改状态
          const code = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
          entry.exit = { at: Date.now(), code, signal: (outcome && outcome.signal) || null }
          // 构建或启动报错退出：这条基线不可信，删掉让下次启动重新判断要不要 install。
          if (code !== 0 && entry.mavenRoot) void clearBuildStamp(entry.mavenRoot)
          entry.status = 'exited'
          entry.handle = null
          this.appendLog(id, `\n[workbench] 进程已结束${code === null ? '' : `（退出码 ${code}）`}\n`)
          this.broadcast({ type: 'server', id, status: 'exited', exit: entry.exit })
          this.pushActivity({
            kind: code === 0 ? 'process' : 'process',
            title: `「${project.name}」的开发服务已退出`,
            detail: code === null ? '进程被终止' : `退出码 ${code}`,
            projectId: id,
          })
        })
        .catch((error) => {
          if (this.servers.get(id) !== entry) return
          entry.status = 'exited'
          entry.handle = null
          this.appendLog(id, `\n[workbench] 进程异常：${error && error.message ? error.message : String(error)}\n`)
          this.broadcast({ type: 'server', id, status: 'exited' })
        })
    }

    this.broadcast({ type: 'server', id, status: entry.status, url: entry.url })
    this.pushActivity({
      kind: 'process',
      title: `启动「${project.name}」`,
      detail: command,
      projectId: id,
    })
    return this.serverState(id)
  }

export async function stopServer(id) {
    // 多服务工程：项目级「停止」要收掉所有子服务，而不是只摘掉一条不存在的记录。
    if (typeof this.hasServiceRuns === 'function' && this.hasServiceRuns(id)) {
      await this.stopAllServices(id)
      return true
    }
    const entry = this.servers.get(id)
    if (!entry) return true
    // 先摘掉映射再终止：状态转换只允许发生一次，重复点击不会两次 terminate。
    this.servers.delete(id)
    // 已经自己退出的条目没有进程可终止（handle 为 null）：只清掉记录。
    const handle = entry.handle
    if (handle) {
      // Windows 上命令被 cmd.exe 包了一层：如果先 terminate 父进程，孙进程会被
      // 重新挂到孤儿链上，`taskkill /T` 就找不到它们。必须先按 pid 杀整棵树，
      // 并等 taskkill 真正结束；否则工作台退出时这条命令可能还没跑完就被带走。
      const pid = entry.pid || (handle && handle.pid) || 0
      let treeKilled = false
      if (process.platform === 'win32' && pid) {
        const killer = spawnOnce(['taskkill', '/PID', String(pid), '/T', '/F'])
        if (killer) {
          treeKilled = await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), 5000)
            killer.once('exit', (code) => {
              clearTimeout(timer)
              resolve(code === 0)
            })
            killer.once('error', () => {
              clearTimeout(timer)
              resolve(false)
            })
          })
        }
      }
      // taskkill 成功时句柄通常已被一起收掉；再 terminate 一次只是兜底。
      // taskkill 失败（权限、进程已退出）时不能让主句柄继续留着。
      if (!treeKilled) {
        try {
          handle.terminate()
        } catch {
          /* 已经退出的进程 terminate 会抛，忽略即可 */
        }
      }
      const exit = handle.waitForExit ? handle.waitForExit() : Promise.resolve(true)
      await Promise.race([
        exit.catch(() => true),
        new Promise((resolve) => setTimeout(resolve, 8000)),
      ])
    }
    const project = this.project(id)
    this.broadcast({ type: 'server', id, status: 'stopped' })
    this.pushActivity({
      kind: 'process',
      title: `停止「${project ? project.name : id}」`,
      projectId: id,
    })
    return true
  }

  /**
   * 清空一个服务的控制台输出。
   *
   * 只清历史行，不动进程：日志是旁路信息，用户嫌吵时随手清一次，
   * 不该顺带把还在跑的服务停掉。清完广播一次 logs，
   * 界面那边会立刻重新拉（不用等 1.8 秒轮询）。
   */
export async function clearLogs(id) {
    const entry = this.servers.get(id)
    if (!entry) {
      // 多服务项目的条目标在 `<projectId>::<serviceKey>` 下，项目级清日志要一起清。
      if (typeof this.hasServiceRuns === 'function' && this.hasServiceRuns(id)) {
        for (const [key, serviceEntry] of this.servers) {
          if (!key.startsWith(`${id}::`)) continue
          serviceEntry.logGeneration = randomUUID()
          serviceEntry.logs.length = 0
          this.broadcast({ type: 'logs', id: key })
        }
      }
      return true
    }
    entry.logGeneration = randomUUID()
    entry.logs.length = 0
    this.broadcast({ type: 'logs', id })
    return true
  }

export async function stopAll() {
    // 退出应用时要先让后台的「全部启动」循环停下，否则它可能在收掉已有进程后
    // 继续把下一个服务拉起来，留下孤儿进程。
    if (this.serviceOps instanceof Map) {
      for (const op of this.serviceOps.values()) op.cancelled = true
    }
    const ids = [...this.servers.keys()]
    await Promise.all(ids.map((id) => this.stopServer(id).catch(() => true)))
}

export function appendLog(id, chunk) {
    const entry = this.servers.get(id)
    if (!entry) return
    const text = decodeText(chunk)
    if (!text) return
    const lines = stripAnsi(text).split(/\r?\n/)
    for (const line of lines) {
      if (!line) continue
      entry.logSequence++
      entry.logs.push({ t: Date.now(), text: line.length > 2000 ? line.slice(0, 2000) : line })
      // 「应用已经起来了」的标记：Spring 的 Started XApplication / 前端 Ready in / 中文启动成功。
      // 只作为端口发现的闸门——光有日志不算 running，还得真探测到端口。
      if (!entry.startupSeen && /Started\s+\S*Application|启动成功|Ready in \d|Listening on/i.test(line)) {
        entry.startupSeen = true
      }
      const claim = loggedPortOf(line)
      if (claim) this.claimLoggedPort(id, claim.port, claim.host)
    }
    if (entry.logs.length > LOG_RING) entry.logs.splice(0, entry.logs.length - LOG_RING)
    this.scheduleLogFlush(id)
  }

/**
 * 用日志里声称的端口去“认领”本次启动。
 *
 * 两种来源：vite/next 的 `Local: http://127.0.0.1:5173`，和 Spring Boot 的
 * `Tomcat started on port 17888`。横幅只是声称，必须再连一次端口、
 * 并确认这个监听不是启动前就存在的旧实例（canClaimPort）才改成 running。
 */
export function claimLoggedPort(id, port, host) {
    const entry = this.servers.get(id)
    if (!entry) return
    if (!(port > 0 && port < 65536)) return
    entry.claims = (entry.claims || 0) + 1
    void (async () => {
      const reachable =
        (await probePort(port, host === '0.0.0.0' ? '127.0.0.1' : host)) ||
        (await probePort(port, '127.0.0.1')) ||
        (await probePort(port, 'localhost'))
      if (!reachable) return
      if (this.servers.get(id) !== entry) return
      const claimable = canClaimPort({
        initialPortOpen: entry.initialPortOpen,
        portReleased: entry.portReleased,
        portHint: entry.portHint,
        port,
        childAlive: entry.handle !== null,
        status: entry.status,
      })
      if (!claimable) return
      // 别人已经在这个端口上跑着（两个 vite 都默认 5173），横幅可能来自依赖或旧输出，
      // 认领了就会把“端口就绪”和“服务是谁的”搞混。
      const ownedByOther = Array.from(this.servers.entries()).some(
        ([otherId, other]) =>
          otherId !== id &&
          other.port === port &&
          (other.status === 'running' || other.status === 'starting' || other.status === 'installing'),
      )
      if (ownedByOther) return
      // 启动前就存在的端口，不能因为日志里出现过就认领；必须等旧监听先释放。
      // vite 自动换端口时会写一个新端口，不受这条影响（canClaimPort 已覆盖）。
      entry.port = port
      // 用横幅里的主机：dev server 只监听 ::1 时写 127.0.0.1 会连不上（vite 默认如此）。
      entry.url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/`
      if (entry.status === 'starting' || entry.status === 'installing') {
        entry.status = 'running'
        this.broadcast({ type: 'server', id, status: 'running', url: entry.url })
      }
    })()
}

/**
 * 从「启动后新出现的监听端口」里认领真实端口。
 *
 * 为什么需要：`server.port` 可能被 profile、命令行参数或环境变量覆盖，
 * 探测到的端口经常不等于真端口（yurun-zc 探测 17888，实际监听 8080）。
 * 宿主的 subprocess 不返回 pid，拿不到进程树，所以比较启动前后的监听集合：
 * 只认「启动前没有、启动后出现、能连上、不属于别的服务」的端口。
 */
export function claimDiscoveredPort(id, entry, before) {
  return (async () => {
    if (!before || !(before instanceof Set)) return false
    const current = await listeningPorts()
    if (!current) return false
    const candidates = Array.from(current)
      .filter((port) => !before.has(port) && port !== entry.portHint && port >= 1024)
      .sort((a, b) => a - b)
    for (const port of candidates) {
      if (this.servers.get(id) !== entry || entry.status !== 'starting') return false
      if (!(await probeAnyHost(port))) continue
      const ownedByOther = Array.from(this.servers.entries()).some(
        ([otherId, other]) =>
          otherId !== id &&
          other.port === port &&
          (other.status === 'running' || other.status === 'starting' || other.status === 'installing'),
      )
      if (ownedByOther) continue
      entry.port = port
      entry.url = await urlForPort(port, entry.url)
      entry.status = 'running'
      // 这个端口不是启动前占用的，不需要 external 标记；但记下来源，便于排查。
      entry.discovered = true
      this.appendLog(id, `\n[workbench] 端口 ${entry.portHint || '?'} 没有监听，应用实际在 ${port} 上，已按 ${port} 打开预览\n`)
      this.broadcast({ type: 'server', server: this.serverState(id) })
      return true
    }
    return false
  })()
}

export function scheduleLogFlush(id) {
    if (this.logTimers.has(id)) return
    const timer = setTimeout(() => {
      this.logTimers.delete(id)
      this.broadcast({ type: 'logs', id })
    }, 300)
    this.logTimers.set(id, timer)
  }

export function readLogs(id, from, generation, cursor) {
    const entry = this.servers.get(id)
    const logs = entry ? entry.logs : []
    const end = entry?.logSequence ?? 0
    if (entry && generation === entry.logGeneration && cursor !== null && Number.isSafeInteger(Number(cursor)) && Number(cursor) >= end - logs.length && Number(cursor) <= end) {
      return { lines: logs.slice(Number(cursor) - end + logs.length), cursor: end, generation, delta: true, total: logs.length, status: entry.status }
    }
    const start = Number.isFinite(Number(from)) ? Math.max(0, Math.min(Number(from), logs.length)) : 0
    return { lines: logs.slice(start), cursor: end, generation: entry?.logGeneration, total: logs.length, status: entry ? entry.status : 'stopped' }
  }

  // ------------------------------------------------------------ 活动流

export async function argvOf(command, shell, cwd) {
    const text = String(command || '').trim()
    if (!text) return { argv: [] }
    // wsl.exe 在 Windows 命令行里会把 $VAR 当成 Windows 环境变量展开成空，
    // 用户的部署脚本里只要写个 $target 就会静默变成空串。改成把脚本从 stdin 交给 bash，
    // 命令行里只出现可执行文件名，脚本内容原样到达 Linux。
    if (process.platform === 'win32' && shell === 'wsl') {
      return { argv: ['wsl.exe', '--cd', cwd, '--', 'bash', '-l'], input: text }
    }
    const direct = process.platform === 'win32' && shell !== 'powershell'
    if (direct) {
      const parts = splitCommand(text)
      const head = parts[0] || ''
      // 带 shell 元字符（管道、重定向、&&）的命令不能拆，交给 cmd。
      if (parts.length > 1 && !/[|&<>;$`\n]/.test(text) && /\.exe$/i.test(head)) {
        const info = await stat(head).catch(() => null)
        if (info && info.isFile()) return { argv: parts }
      }
    }
    return { argv: shellArgv(command, shell, cwd) }
  }

export async function runCommand(argv, cwd, label, input, options = {}) {
    const subprocess = this.ctx.get('subprocess')
    if (!subprocess || typeof subprocess.spawn !== 'function') {
      throw new Error('宿主没有提供 subprocess 服务')
    }
    const spawnOptions = {
      argv,
      cwd,
      stdio: { stdin: input ? { data: input } : 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: GRACE_MS,
    }
    // Git 需要显式关掉终端账号提示：管道里没有 TTY，关了才能快速失败并回一句
    // 「去登录」，而不是一直等到超时。凭据由 Windows GCM 负责，仍可弹自己的登录窗。
    if (options.env) spawnOptions.env = { ...process.env, ...options.env }
    const handle = subprocess.spawn(spawnOptions)
    let output = ''
    const onOutput = typeof options.onOutput === 'function' ? options.onOutput : null
    const collect = (chunk) => {
      // Maven / Java 在 Windows 上多数仍按 GBK 写 stdout，直接 String(Buffer)
      // 会按 UTF-8 解出乱码；统一走 decodeText，和服务日志保持同一套判断。
      const text = decodeText(chunk)
      output += text
      if (output.length > 200000) output = output.slice(-160000)
      // 构建任务用它把增量日志写回 job；普通命令不传回调，行为保持不变。
      if (onOutput) {
        try {
          onOutput(text)
        } catch {
          // 日志回调不能影响命令本身的退出码和结果。
        }
      }
    }
    if (handle.stdout && typeof handle.stdout.on === 'function') handle.stdout.on('data', collect)
    if (handle.stderr && typeof handle.stderr.on === 'function') handle.stderr.on('data', collect)

    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ exitCode: -1, signal: 'timeout' }),
        options.timeoutMs || COMMAND_TIMEOUT_MS,
      )
    })
    let outcome
    try {
      outcome = await Promise.race([handle.done, timeout])
    } finally {
      clearTimeout(timer)
    }
    if (outcome && outcome.signal === 'timeout') {
      try {
        handle.terminate()
      } catch {
        /* ignore */
      }
    }
    const code = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
    return { ok: code === 0, code, output: clip(output, 4000), label }
  }

  /**
   * 跑一次测试命令。
   *
   * 测试不常驻，所以不进 servers 表（那会让「运行与预览」多出一个其实是跑完就退的页签）。
   * 这里同步等着出结果，把输出写进活动流：测试要么几十秒，要么本来就该让人等着看结论。
   */
export async function test(id, extraEnv = {}) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    const resolved = await this.resolveProject(project)
    const command = project.testCommand || (resolved.detected && resolved.detected.testCommand) || ''
    if (!command) throw new Error('这个文件夹里没找到测试命令，可以在运行配置里填一条')
    this.pushActivity({ kind: 'note', projectId: id, title: `运行测试：${project.name}`, detail: command })
    const spec = await this.argvOf(command, resolved.shell, project.path)
    const result = await this.runCommand(spec.argv, project.path, 'test', spec.input, {
      env: extraEnv,
    })
    this.pushActivity({
      kind: result.ok ? 'note' : 'error',
      projectId: id,
      title: result.ok ? `测试通过：${project.name}` : `测试失败（退出码 ${result.code}）：${project.name}`,
      detail: clip(String(result.output || '').split(/\r?\n/).slice(-12).join('\n'), TEXT_PREVIEW),
    })
    this.broadcast({ type: 'state' })
    return result
  }

  /**
   * 这个工程“构建一次”要做哪几步。
   *
   * 和启动链共用同一套判断：缺依赖先装，有构建命令再构建。
   * 只构建不启动时，这两步就是全部——不需要端口，也不需要常驻进程。
   */

export const serverMethods = { serverState, listServers, ensureProject, envOf, startServer, stopServer, clearLogs, stopAll, appendLog, claimLoggedPort, claimDiscoveredPort, scheduleLogFlush, readLogs, argvOf, runCommand, test }
