// Workbench build methods: split from index.js, installed onto Workbench.prototype.
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { baseName, clip, gitInfo, str } from '../shared.js'
import { mavenRepoOf, refreshBuildStamp } from '../maven-plan.js'
import { artifactSummary, saveArtifactSnapshot, hostOf, lastLines, JOB_RING } from './common.js'

// 构建日志可能很长，界面只保留最后一段；保留开头会看不到真正的失败点。
function tailOutput(text, limit = 8000) {
  const value = String(text == null ? '' : text)
  return value.length > limit ? `…${value.slice(-limit)}` : value
}

export async function buildPlan(project, resolved) {
    const detected = resolved.detected || {}
    const installCommand = project.installCommand || detected.installCommand || ''
    const buildCommand = project.buildCommand || detected.buildCommand || ''
    const steps = []
    if (project.autoInstall !== false && detected.needsInstall && installCommand) {
      steps.push({ phase: 'install', command: installCommand })
    }
    if (buildCommand) steps.push({ phase: 'build', command: buildCommand })
    return steps
  }

  export function mavenPlan(goal) {
    // Maven 生命周期动作单独走，不拼项目里的 install/build 命令：
    // 用户要的是和 IDEA 里点 Clean / Install 一样的结果，命令必须可预期。
    if (goal === 'clean') return [{ phase: 'maven-clean', command: 'mvn clean' }]
    if (goal === 'install') return [{ phase: 'maven-install', command: 'mvn -DskipTests install' }]
    throw new Error('Maven 目标只支持 clean 或 install')
  }

  /**
   * 真正跑一次构建，等它结束并返回结果（内部方法，调用方决定要不要记一条记录）。
   *
   * 各步用 `&&` 串成一条命令：只有一个进程，中途失败自然截断，
   * 日志顺序和真实执行顺序一致，也不会在插件重载后留下孤儿。
   */
export async function performBuild(project, resolved, extraEnv = {}, options = {}) {
    const steps = options.goal ? mavenPlan(options.goal) : await this.buildPlan(project, resolved)
    if (!steps.length) {
      throw new Error('这个文件夹里没有构建步骤：既不缺依赖，也没有识别到构建命令')
    }
    const chain = steps.map((step) => `echo [workbench] ${step.phase} && ${step.command}`).join(' && ')
    const spec = await this.argvOf(chain, resolved.shell, project.path)
    const startedAt = Date.now()
    const result = await this.runCommand(spec.argv, project.path, 'build', spec.input, {
      env: extraEnv,
      onOutput: options.onOutput,
    })
    const artifacts = await artifactSummary(project.path).catch(() => [])
    // 为成功的构建保存本地产物快照，存快照失败不影响构建结果
    let snapshot = null
    if (result.ok && artifacts.length) {
      snapshot = await saveArtifactSnapshot(project.path, artifacts).catch(() => null)
    }
    return {
      ...result,
      snapshot,
      command: chain,
      phases: steps.map((step) => step.phase),
      duration: Date.now() - startedAt,
      artifacts,
    }
  }

  /**
   * 后台构建，立刻返回记录。
   *
   * 构建动辄几十秒到几分钟，HTTP 必须马上回；结果靠 SSE 的 `jobs` 消息推给界面。
   */
export async function build(id, extraEnv = {}, options = {}) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    // 同项目的 build / Maven clean / install 必须串行：两个进程同时写 target 会互相覆盖，
    // 出现“构建成功但产物是上一次的”这种很难查的问题。先同步占锁，再 await 解析环境。
    const locks = this.buildLocks instanceof Set ? this.buildLocks : (this.buildLocks = new Set())
    if (locks.has(project.path)) {
      throw new Error('这个项目已有构建任务在进行，请等它结束再试')
    }
    locks.add(project.path)
    const goal = options.goal === 'clean' || options.goal === 'install' ? options.goal : ''
    let resolved
    try {
      resolved = await this.resolveProject(project)
    } catch (error) {
      locks.delete(project.path)
      throw error
    }
    // Maven 构建/清理与服务的启动、运行互斥：同时跑会争用 target 与本地仓库，
    // Windows 上 mvn clean 还会因为 jar/class 被运行中的 JVM 占用而删不掉。
    const framework = resolved && resolved.detected ? resolved.detected.framework : ''
    const isMavenBuild = Boolean(goal) || framework === 'maven' || framework === 'spring'
    const startingServices = this.serviceOps instanceof Map && this.serviceOps.has(project.id)
    const activeServices = typeof this.hasActiveServiceRuns === 'function' && this.hasActiveServiceRuns(project.id)
    if (isMavenBuild && (startingServices || activeServices)) {
      locks.delete(project.path)
      throw new Error('这个项目有服务正在运行或启动，请先停止全部服务再执行 Maven 任务')
    }
    const label = goal === 'clean' ? 'Maven clean' : goal === 'install' ? 'Maven install' : '构建'
    const job = {
      id: `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      projectId: id,
      path: project.path,
      name: project.name || baseName(project.path),
      kind: 'build',
      status: 'running',
      phase: goal ? `maven-${goal}` : 'build',
      startedAt: Date.now(),
      finishedAt: 0,
      duration: 0,
      exitCode: null,
      command: '',
      phases: [],
      artifacts: [],
      output: '',
    }
    // goal 只影响记录展示和实际命令；kind 仍保持 build，复用发布区「上次构建」和现有 job 流。
    if (goal) job.goal = goal
    this.jobs.unshift(job)
    if (this.jobs.length > JOB_RING) this.jobs.length = JOB_RING
    this.broadcast({ type: 'jobs', jobs: this.jobs })
    this.pushActivity({ kind: 'process', projectId: id, title: `开始${label}：${job.name}`, detail: '' })

    // 子进程的 stdout/stderr 是流式到达的；这里节流写回 job.output 并广播 jobs，
    // 让界面能在构建过程中看到日志，而不是等进程结束后才一次性出现。
    let liveOutput = ''
    let liveTimer = null
    let closed = false
    const flushLive = () => {
      liveTimer = null
      if (closed) return
      job.output = tailOutput(liveOutput)
      this.broadcast({ type: 'jobs', jobs: this.jobs })
    }
    const onOutput = (chunk) => {
      if (closed) return
      liveOutput += String(chunk == null ? '' : chunk)
      // 只留最近一段，避免长时间构建把内存和广播体积撑大。
      if (liveOutput.length > 200000) liveOutput = liveOutput.slice(-160000)
      if (liveTimer === null) liveTimer = setTimeout(flushLive, 200)
    }

    void (async () => {
      try {
        const result = await this.performBuild(project, resolved, extraEnv, { goal, onOutput })
        job.command = result.command
        job.phases = result.phases
        job.exitCode = result.code
        job.duration = result.duration
        job.artifacts = result.artifacts
        // 构建记录关联本地产物快照
        job.snapshot = result.snapshot || null
        job.output = tailOutput(liveOutput || result.output)
        // 手动 install 已经把所有模块装进本地仓库，刷新基线，避免下次启动重复安装。
        if (goal === 'install' && result.ok) {
          await refreshBuildStamp(project.path, { repo: mavenRepoOf(extraEnv) }).catch(() => {})
        }
        job.status = result.ok ? 'success' : 'failure'
      } catch (error) {
        const message = String(error && error.message ? error.message : error)
        job.status = 'failure'
        job.output = tailOutput(liveOutput ? `${liveOutput}\n${message}` : message)
      } finally {
        closed = true
        if (liveTimer !== null) {
          clearTimeout(liveTimer)
          liveTimer = null
        }
        job.finishedAt = Date.now()
        if (!job.duration) job.duration = job.finishedAt - job.startedAt
        job.phase = 'done'
        // 不再用 liveOutput 覆盖 job.output：catch 已经把异常拼进输出，
        // 这里覆盖会让构建失败的异常详情消失。
        locks.delete(project.path)
        this.broadcast({ type: 'jobs', jobs: this.jobs })
        const seconds = Math.max(1, Math.round(job.duration / 1000))
        const failed = job.status !== 'success'
        this.pushActivity({
          kind: failed ? 'error' : 'result',
          projectId: id,
          title: `${label}${failed ? '失败' : '完成'}：${job.name}（${seconds}s）`,
          detail: job.artifacts.length
            ? job.artifacts.map((item) => `${item.name} ${item.files} 个文件`).join('，')
            : lastLines(job.output, 6),
        })
        await this.notifyIfEnabled(
          `**${job.name}** ${label}${failed ? '失败' : '完成'}（${seconds}s）\n> ${lastLines(job.output, 6) || '无输出'}`,
        ).catch(() => {})
      }
    })()

    return job
  }

  /**
   * Maven 生命周期动作：clean / install。
   *
   * 只接受目录里确实有 pom.xml 的工程，避免用户在 Node 项目上点按钮后
   * 得到一句难懂的 mvn 报错；具体执行仍复用 build 的后台 job、SSE 和通知。
   */
export async function maven(id, goal, extraEnv = {}) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    if (goal !== 'clean' && goal !== 'install') {
      throw new Error('Maven 目标只支持 clean 或 install')
    }
    const pom = await stat(resolve(project.path, 'pom.xml')).catch(() => null)
    if (!pom || !pom.isFile()) {
      throw new Error('这个目录不是 Maven 项目：没有找到 pom.xml')
    }
    return this.build(id, extraEnv, { goal })
  }

  /**
   * 手动配置 Git 远端。
   *
   * 为什么允许 init：用户点「配置 Git 地址」本身就是「我要在这个文件夹用 Git」的明确意图；
   * 只存一个地址、不建仓库的话，提交/推送仍然不可用，入口就变成了假动作。
   * 地址只接受常见远端协议，避免把任意字符串写进 .git/config。
   */
export async function configureGitRemote(dir, remote) {
    const target = resolve(str(dir))
    const info = await stat(target).catch(() => null)
    if (!info || !info.isDirectory()) throw new Error('不是一个文件夹')
    const value = str(remote).trim()
    if (!value) throw new Error('Git 地址不能为空')
    if (value.length > 500 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Git 地址格式不对')
    if (!/^(https?:\/\/|ssh:\/\/|git:\/\/|git@[^:\s]+:)/i.test(value)) {
      throw new Error('只支持 https、ssh 或 git 地址')
    }
    const before = await gitInfo(target)
    if (!before.isRepo) {
      const init = await this.runCommand(['git', 'init'], target, 'git init')
      if (!init.ok) throw new Error(lastLines(init.output, 4) || 'git init 失败')
    }
    const name = before.remoteName || 'origin'
    // 已有同名远端就改地址，没有才新增；直接 add 一个已存在的 origin 会失败。
    const probe = await this.runCommand(['git', 'remote', 'get-url', name], target, 'git remote')
    const argv = probe.ok
      ? ['git', 'remote', 'set-url', name, value]
      : ['git', 'remote', 'add', name, value]
    const result = await this.runCommand(argv, target, 'git remote')
    if (!result.ok) throw new Error(lastLines(result.output, 4) || '配置 Git 地址失败')
    return gitInfo(target)
  }

  /**
   * 直接在后端跑 push / pull。
   *
   * 为什么不再交给 AI：AI 的 shell 可能选中 WSL，而 WSL 里的 git 读不到
   * Windows 凭据管理器里的 Gitee 登录信息，又没有 TTY，最后既不弹窗也不成功。
   * 这里跑的是 Windows 的 git，GCM 能取到凭据（必要时也能弹自己的登录窗口），
   * 失败时输出会原样回到界面，不再让人对着「深度求索中」等下去。
   */
export async function gitAction(id, action) {
    if (action !== 'push' && action !== 'pull') throw new Error('未知的 Git 操作')
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    const info = await gitInfo(project.path)
    if (!info.isRepo) throw new Error('这个文件夹不是 git 仓库')
    if (!info.remote) throw new Error('这个仓库还没有配置远端')
    // HEAD 指向 commit 哈希时是分离头指针，没有可推送/拉取的分支名。
    if (!info.branch || /^[0-9a-f]{7,40}$/i.test(info.branch)) throw new Error('当前不在分支上，先切回一个分支')
    const remoteName = info.remoteName || 'origin'
    const branch = info.branch
    const argv =
      action === 'push'
        ? ['git', 'push', '-u', remoteName, branch]
        : ['git', 'pull', '--ff-only', remoteName, branch]
    const run = await this.runCommand(argv, project.path, `git ${action}`, null, {
      env: { GIT_TERMINAL_PROMPT: '0' },
      // push/pull 需要等网络和凭据，但也不能无限等；3 分钟足够一次普通推送。
      timeoutMs: 180000,
    })
    if (!run.ok) {
      const output = String(run.output || '')
      if (/could not read Username|Authentication failed|terminal prompts disabled|Permission denied|Access denied/i.test(output)) {
        throw new Error(
          'Git 鉴权失败：Windows 凭据管理器里还没有这个远端的登录信息。请先在终端里执行一次 git fetch，完成 Gitee 登录后再回来重试。',
        )
      }
      throw new Error(lastLines(output, 6) || `git ${action} 失败`)
    }
    const detail =
      action === 'push' ? `已推送到 ${remoteName}/${branch}` : `已更新到 ${remoteName}/${branch}`
    this.pushActivity({
      kind: 'note',
      projectId: project.id,
      title: action === 'push' ? `已推送：${project.name}` : `已拉取：${project.name}`,
      detail,
    })
    this.broadcast({ type: 'state' })
    return { ok: true, action, detail, branch, remote: info.remote }
  }

export async function notifyIfEnabled(text) {
    if (!this.state.notify.enabled) return { skipped: true }
    const webhook = this.state.notify.webhook
    if (!webhook) return { skipped: true }
    return this.sendWecom(webhook, text)
  }

export async function sendWecom(webhook, text) {
    if (!webhook) throw new Error('还没有配置微信机器人 webhook')
    let response
    try {
      response = await fetch(webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: clip(text, 3800) } }),
      })
    } catch (error) {
      // fetch 的原始错误只有 "fetch failed"，对用户没有任何指向性；这里补上
      // 目标主机和常见原因，否则用户只看到一句查不动的报错。
      const reason = error && error.message ? error.message : String(error)
      throw new Error(`连不上微信机器人（${hostOf(webhook) || 'webhook'}）：${reason}。请确认地址正确、本机能访问外网/代理`)
    }
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`微信机器人返回 HTTP ${response.status}`)
    if (payload && typeof payload.errcode === 'number' && payload.errcode !== 0) {
      throw new Error(`微信机器人拒绝：${payload.errcode} ${payload.errmsg || ''}`.trim())
    }
    return { ok: true }
  }

  // ------------------------------------------------------------ 生命周期


export const buildMethods = { buildPlan, mavenPlan, performBuild, build, maven, configureGitRemote, gitAction, notifyIfEnabled, sendWecom }
