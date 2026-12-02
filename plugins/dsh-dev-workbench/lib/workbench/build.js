// Workbench build methods: split from index.js, installed onto Workbench.prototype.
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { publishHints } from '../detect.js'
import { baseName, clip, gitInfo, str } from '../shared.js'
import { artifactSummary, newProjectId, num, delay, httpJson, jenkinsAuth, jenkinsCrumb, absoluteUrl, mergeTarget, saveArtifactSnapshot, listArtifactSnapshots, restoreArtifactSnapshot, publishLabel, hostOf, lastLines, JENKINS_QUEUE_TRIES, JENKINS_BUILD_TRIES, BUILD_RING, JOB_RING, DEPLOY_RING } from './common.js'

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
    // 只有成功的构建才有值得回滚的产物；存快照失败不影响构建本身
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
    const goal = options.goal === 'clean' || options.goal === 'install' ? options.goal : ''
    const resolved = await this.resolveProject(project)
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
        // 快照 id 也记进构建记录：界面靠它显示「这份产物能回滚」
        job.snapshot = result.snapshot || null
        job.output = tailOutput(liveOutput || result.output)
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
        job.output = tailOutput(liveOutput || job.output)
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

  /** 解析部署目标：spec 命中目标 id 就用目标参数，否则按旧的四通道名走。 */
export function resolveTarget(project, spec) {
    const key = str(spec)
    const targets = Array.isArray(project.targets) ? project.targets : []
    const target = targets.find((item) => item.id === key)
    if (!target) return { target: { id: '', name: '', env: '', type: key }, project }
    return { target, project: mergeTarget(project, target) }
  }

  /**
   * 一键部署：先构建（可跳过），构建成功才执行发布目标。
   *
   * 这里必须串行——部署的输入就是构建产物，构建失败还去部署只会把半成品推出去，
   * 出问题更难查。所以失败时立即停下，并把构建日志留在记录里。
   */
export async function deploy(id, target, options, extraEnv = {}) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    const resolved = await this.resolveProject(project)
    // target 可以是目标 id，也可以是旧的四通道名（老数据没有 targets）
    const chosen = this.resolveTarget(project, target)
    const record = {
      id: `dep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      projectId: id,
      path: project.path,
      name: project.name || baseName(project.path),
      target: chosen.target.type,
      targetId: chosen.target.id,
      targetName: chosen.target.name,
      env: chosen.target.env,
      status: 'running',
      phase: 'build',
      startedAt: Date.now(),
      finishedAt: 0,
      duration: 0,
      detail: '准备中',
      output: '',
    }
    this.deploys.unshift(record)
    if (this.deploys.length > DEPLOY_RING) this.deploys.length = DEPLOY_RING
    this.broadcast({ type: 'deploys', deploys: this.deploys })
    this.pushActivity({ kind: 'publish', projectId: id, title: `开始部署：${record.name}`, detail: publishLabel(chosen.target.type) })

    void (async () => {
      try {
        const steps = options && options.skipBuild ? [] : await this.buildPlan(project, resolved)
        if (steps.length) {
          record.phase = 'build'
          this.broadcast({ type: 'deploys', deploys: this.deploys })
          const built = await this.performBuild(project, resolved, extraEnv)
          record.output = clip(built.output, 6000)
          if (!built.ok) {
            record.status = 'failure'
            record.detail = `构建失败（退出码 ${built.code === null ? '?' : built.code}）`
            return
          }
        }
        record.phase = 'deploy'
        this.broadcast({ type: 'deploys', deploys: this.deploys })
        const result = await this.runPublish(chosen.project, chosen.target.type)
        record.status = result.ok ? 'success' : 'failure'
        record.detail = result.detail || lastLines(result.output || '', 4) || ''
        record.output = clip(`${record.output}\n${result.output || ''}`, 8000)
      } catch (error) {
        record.status = 'failure'
        record.detail = String(error && error.message ? error.message : error)
      } finally {
        record.finishedAt = Date.now()
        record.duration = record.finishedAt - record.startedAt
        record.phase = 'done'
        this.broadcast({ type: 'deploys', deploys: this.deploys })
        const seconds = Math.max(1, Math.round(record.duration / 1000))
        this.pushActivity({
          kind: record.status === 'success' ? 'publish' : 'error',
          projectId: id,
          title: `${record.status === 'success' ? '部署完成' : '部署失败'}：${publishLabel(chosen.target.type)}（${seconds}s）`,
          detail: record.detail,
        })
        await this.notifyIfEnabled(
          `**${record.name}** ${record.status === 'success' ? '部署完成' : '部署失败'}（${publishLabel(chosen.target.type)}，${seconds}s）\n> ${record.detail || '无输出'}`,
        ).catch(() => {})
      }
    })()

    return record
  }

  /**
   * 回滚 = 把上一份产物快照盖回项目，再跳过构建直接部署。
   * 不做源码版本回退：源码要不要退是人的决定，插件只保证「已经推出去的东西」能退回来。
   */
export async function rollback(id, options) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    const list = await listArtifactSnapshots(project.path)
    if (!list.length) throw new Error('还没有产物快照：先跑一次构建再回滚')
    const wanted = str(options && options.snapshotId)
    const snapshot = wanted ? list.find((item) => item.id === wanted) : list[1] || list[0]
    if (!snapshot) throw new Error('这个快照已经不在了')
    await restoreArtifactSnapshot(project.path, snapshot)
    this.pushActivity({
      kind: 'publish',
      projectId: id,
      title: '回滚产物：' + snapshot.id,
      detail: snapshot.files + ' 个文件，' + Math.max(1, Math.round(snapshot.bytes / 1024)) + ' KB',
    })
    const fallback = Array.isArray(project.targets) && project.targets.length ? project.targets[0].id : 'wsl-deploy'
    const record = await this.deploy(id, str(options && options.target) || fallback, { skipBuild: true })
    record.rollbackOf = snapshot.id
    record.detail = '已回滚到 ' + snapshot.id + ' · ' + (record.detail || '')
    return record
  }

export async function publish(id, target) {
    const project = this.project(id)
    if (!project) throw new Error('项目不存在')
    if (!project.path) throw new Error('这个项目还没有填项目目录')

    const startedAt = Date.now()
    this.pushActivity({ kind: 'publish', projectId: id, title: `开始发布：${publishLabel(target)}`, detail: project.name })

    let result
    try {
      result = await this.runPublish(project, target)
    } catch (error) {
      const message = error && error.message ? error.message : String(error)
      this.pushActivity({ kind: 'error', projectId: id, title: `发布失败：${publishLabel(target)}`, detail: message })
      await this.notifyIfEnabled(`**${project.name}** 发布失败（${publishLabel(target)}）\n> ${message}`).catch(() => {})
      throw error
    }

    const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
    this.pushActivity({
      kind: 'publish',
      projectId: id,
      title: `${result.ok ? '发布完成' : '发布失败'}：${publishLabel(target)}`,
      detail: result.detail || result.output || '',
    })
    await this.notifyIfEnabled(
      `**${project.name}** ${result.ok ? '发布完成' : '发布失败'}（${publishLabel(target)}，${seconds}s）\n> ${
        result.detail || '无输出'
      }`,
    ).catch(() => {})
    return result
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

export async function runPublish(project, target) {
    if (target === 'git-push') {
      // 远端和分支直接来自仓库本身：用户自己 clone 的目录本来就带着这些，
      // 再让他在界面上填一遍既是重复劳动，也容易和仓库真实状态不一致。
      const git = await gitInfo(project.path)
      if (!git.isRepo) throw new Error('这个文件夹不是 git 仓库，没有可推送的远端')
      const remoteName = git.remoteName || 'origin'
      const branch = git.branch || 'main'
      const argv = ['git', 'push', remoteName, branch]
      const run = await this.runCommand(argv, project.path, 'git push')
      const where = git.remote ? `${remoteName}（${git.remote}）` : remoteName
      return { ...run, detail: run.ok ? `已推送到 ${where}/${branch}` : lastLines(run.output, 6) }
    }

    if (target === 'jenkins') {
      // 任务名常常能从 Jenkinsfile 推出来，地址也可能来自 JENKINS_URL；手填的值优先。
      const hints = await publishHints(project.path)
      const jenkinsUrl = project.jenkinsUrl || hints.jenkinsUrl
      const jenkinsJob = project.jenkinsJob || hints.jenkinsJob
      if (!jenkinsUrl || !jenkinsJob) throw new Error('还没有配置 Jenkins 地址或任务名')
      const base = jenkinsUrl.replace(/\/+$/, '')
      const jobPath = jenkinsJob
        .split('/')
        .filter(Boolean)
        .map((segment) => `job/${encodeURIComponent(segment)}`)
        .join('/')
      // 自签证书是内网 Jenkins 的常态，只对这一类请求关校验，不动进程级 TLS 设置。
      const insecure = project.jenkinsInsecure === true
      const crumb = await jenkinsCrumb(base, project, insecure)
      const response = await httpJson(`${base}/${jobPath}/build?delay=0sec`, {
        method: 'POST',
        headers: { accept: 'application/json', ...jenkinsAuth(project), ...crumb },
        insecure,
      })
      if (response.status === 403 && !Object.keys(crumb).length) {
        throw new Error('Jenkins 返回 403：CSRF 校验没通过，或者用户名 / API Token 不对')
      }
      if (![200, 201, 302].includes(response.status)) {
        throw new Error(`Jenkins 拒绝了构建请求（HTTP ${response.status}）`)
      }
      // Location 指向队列项，后续靠它换到构建号；拿不到就只说明「已接受」。
      const queueUrl =
        absoluteUrl(response.headers.location, base) || absoluteUrl(response.json && response.json.queueUrl, base)
      const entry = this.trackJenkins(project, base, jobPath, insecure, queueUrl)
      return {
        ok: true,
        accepted: true,
        buildId: entry.id,
        code: response.status,
        detail: queueUrl
          ? `Jenkins 已接受构建请求（HTTP ${response.status}），正在跟构建结果`
          : `Jenkins 已接受构建请求（HTTP ${response.status}），没拿到队列地址，看不到结果`,
      }
    }

    if (target === 'wsl-deploy') {
      const deployCommand = project.deployCommand || (await publishHints(project.path)).deployCommand
      if (!deployCommand) throw new Error('还没有配置部署命令')
      const spec = await this.argvOf(deployCommand, 'wsl', project.path)
      const run = await this.runCommand(spec.argv, project.path, 'wsl deploy', spec.input)
      return { ...run, detail: run.ok ? 'WSL 部署脚本执行完成' : lastLines(run.output, 6) }
    }

    if (target === 'ssh-deploy') {
      if (!project.sshHost) throw new Error('还没有配置远程服务器地址')
      const command = project.sshCommand || (await publishHints(project.path)).deployCommand
      if (!command) throw new Error('还没有配置远端要执行的命令')
      const port = project.sshPort || 22
      const remote = project.sshUser ? `${project.sshUser}@${project.sshHost}` : project.sshHost
      // BatchMode：没有可用密钥就立刻失败，而不是在插件里等一个永远打不出来的密码提示。
      const argv = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-p', String(port)]
      if (project.sshKeyPath) argv.push('-i', project.sshKeyPath)
      argv.push(remote, command)
      const run = await this.runCommand(argv, project.path, 'ssh deploy')
      const tail = lastLines(run.output, 6)
      return {
        ...run,
        detail: run.ok
          ? `远程命令执行完成（退出码 ${run.code}）${tail ? `：${tail}` : ''}`
          : tail || `远程命令失败（退出码 ${run.code}）`,
      }
    }

    if (target === 'hbuilder') {
      const hbuilderCommand = project.hbuilderCommand || (await publishHints(project.path)).hbuilderCommand
      if (!hbuilderCommand) throw new Error('还没有配置 HBuilderX 打包命令')
      const spec = await this.argvOf(hbuilderCommand, project.shell === 'wsl' ? 'wsl' : 'cmd', project.path)
      const run = await this.runCommand(spec.argv, project.path, 'hbuilder pack', spec.input)
      return { ...run, detail: run.ok ? 'HBuilderX 打包命令执行完成' : lastLines(run.output, 6) }
    }

    throw new Error(`不认识的发布目标：${target}`)
  }

  /**
   * 跟一次 Jenkins 构建：队列项 → 构建号 → 结果。
   *
   * 为什么放后台跑：CI 常常要几分钟，HTTP 请求不能一直挂着（前端会以为卡死）。
   * 这里立刻返回条目，结果通过 builds 广播出去，发布行会自己更新。
   */
export function trackJenkins(project, base, jobPath, insecure, queueUrl) {
    const entry = {
      id: newProjectId(),
      projectId: project.id,
      path: project.path,
      name: project.name || baseName(project.path),
      status: 'queued',
      startedAt: Date.now(),
      queueUrl,
      detail: '排队中',
    }
    this.builds.unshift(entry)
    if (this.builds.length > BUILD_RING) this.builds.length = BUILD_RING
    this.broadcast({ type: 'builds', builds: this.builds })
    void (async () => {
      try {
        let build = null
        if (queueUrl) {
          for (let i = 0; i < JENKINS_QUEUE_TRIES && !build; i += 1) {
            const response = await httpJson(`${queueUrl}/api/json?tree=executable[number,url],cancelled,why`, {
              headers: { accept: 'application/json', ...jenkinsAuth(project) },
              insecure,
            })
            const item = response.json || {}
            if (item.cancelled) {
              entry.status = 'cancelled'
              entry.detail = item.why || '排队被取消'
              break
            }
            if (item.executable && item.executable.number) {
              build = item.executable
              break
            }
            await delay(1500)
          }
        }
        if (entry.status === 'cancelled') {
          // 队列里就被取消了，不用再等构建
        } else if (!build) {
          entry.status = 'unknown'
          entry.detail = queueUrl ? '等了两分钟还没轮上构建，先不等了' : '没有队列信息，看不到构建结果'
        } else {
          entry.status = 'building'
          entry.buildNumber = build.number
          entry.url = build.url || `${base}/${jobPath}/${build.number}/`
          entry.detail = `构建中 #${build.number}`
          this.broadcast({ type: 'builds', builds: this.builds })
          for (let i = 0; i < JENKINS_BUILD_TRIES; i += 1) {
            const response = await httpJson(
              `${base}/${jobPath}/${build.number}/api/json?tree=result,building,duration`,
              { headers: { accept: 'application/json', ...jenkinsAuth(project) }, insecure },
            )
            const info = response.json || {}
            if (info.building === false) {
              const result = String(info.result || 'UNKNOWN')
              entry.result = result
              // 只有 SUCCESS 算成功；UNSTABLE 是有失败用例但产物可用，也按失败提示但不误导成「没跑完」。
              entry.status = result === 'SUCCESS' ? 'success' : 'failure'
              entry.duration = num(info.duration, 0)
              entry.detail = `${result}${entry.duration ? ` · ${Math.round(entry.duration / 1000)}s` : ''}`
              break
            }
            await delay(3000)
          }
          if (entry.status === 'building') {
            entry.status = 'unknown'
            entry.detail = '构建还没结束，不再等了'
          }
        }
      } catch (error) {
        entry.status = 'unknown'
        entry.detail = error && error.message ? error.message : String(error)
      }
      entry.finishedAt = Date.now()
      this.broadcast({ type: 'builds', builds: this.builds })
      this.pushActivity({
        kind: entry.status === 'success' ? 'result' : 'error',
        projectId: project.id,
        title: `Jenkins ${entry.name}：${entry.detail}`,
        detail: entry.url || '',
      })
      const summary = `**${entry.name}** Jenkins ${entry.status === 'success' ? '构建成功' : '构建结束'}（${entry.detail}）`
      await this.notifyIfEnabled(summary).catch(() => {})
    })()
    return entry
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


export const buildMethods = { buildPlan, mavenPlan, performBuild, build, maven, resolveTarget, deploy, rollback, publish, configureGitRemote, gitAction, runPublish, trackJenkins, notifyIfEnabled, sendWecom }
