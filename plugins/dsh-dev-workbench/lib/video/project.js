import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/**
 * 视频工作台的模型侧只读视图。
 *
 * 视频工作台的数据文件（project.json / storyboard.json / tasks.json）本来就在
 * `<项目>/video/` 里，插件和主进程读的是同一份磁盘文件，所以模型完全可以不经过
 * IPC 直接读状态——只有「让界面切过去」需要广播信号。
 * 写操作仍然只有一个入口：用户在工作台里点，或模型给出建议由用户确认。
 */

const VIDEO_DIR = 'video'

/**
 * 这个目录本身是不是一个视频工作区。
 *
 * 两种布局都算：`<项目>/video`（单项目），以及
 * `<项目>/video/projects/<id>`（多项目里某一条片子）。
 * 多项目下会话 cwd 就是片子目录，不能再往下拼一层 video。
 */
export function isVideoWorkspaceDir(dir) {
  if (typeof dir !== 'string' || !dir) return false
  const normalized = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  if (/(^|\/)video$/i.test(normalized)) return true
  return /(^|\/)video\/projects\/[^/]+$/i.test(normalized)
}

/**
 * 由任意路径推出视频工作区（`<项目>/video`）。
 * 传入项目根、video 目录或其中的文件都能收敛到同一个目录。
 */
export function videoRootFrom(inputPath, cwd = process.cwd()) {
  const raw = typeof inputPath === 'string' ? inputPath.trim() : ''
  const abs = raw ? (isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)) : resolve(cwd)
  // 指向 video 目录里的具体文件时，取它所在目录。
  const asDir = /\.(json|mp4|png|jpe?g|webm|wav)$/i.test(abs) ? dirname(abs) : abs
  // 独立视频项目目录直接含 project.json，不再向下拼 video/。
  if (existsSync(join(asDir, 'project.json'))) return asDir
  if (isVideoWorkspaceDir(asDir)) return asDir
  return join(asDir, VIDEO_DIR)
}

function readJson(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function numberOr(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * 读视频工作区状态。
 * @returns `{ root, exists, project, shots, tasks }`；目录不存在时 exists=false。
 */
export function readVideoState(videoRoot) {
  const root = videoRoot
  const project = readJson(join(root, 'project.json'))
  const storyboard = readJson(join(root, 'storyboard.json'))
  const tasksFile = readJson(join(root, 'tasks.json'))
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : []
  const tasks = Array.isArray(tasksFile?.tasks) ? tasksFile.tasks : []
  return {
    root,
    exists: Boolean(project || storyboard || tasksFile),
    project: project && typeof project === 'object' ? project : null,
    shots,
    tasks,
  }
}

const STATUS_LABEL = {
  idle: '待生成',
  queued: '排队中',
  running: '生成中',
  done: '已完成',
  error: '失败',
}

/**
 * 把状态压成给模型看的短文本。
 * 只给结论和关键数字，具体提示词让模型按需再读 storyboard.json。
 */
export function videoSummaryText(state) {
  const { root, project, shots, tasks } = state
  if (!project && !shots.length) {
    return `视频工作区还没有内容：${root}。先在工作台里生成分镜，或在「视频」页创建项目。`
  }
  const lines = []
  const name = typeof project?.name === 'string' && project.name ? project.name : basename(dirname(root))
  const aspect = typeof project?.aspect === 'string' ? project.aspect : '16:9'
  const resolution = typeof project?.resolution === 'string' ? project.resolution : ''
  const duration = numberOr(project?.targetDuration, 0)
  lines.push(`视频工作区：${root}`)
  lines.push(`项目「${name}」· ${aspect}${resolution ? ` ${resolution}` : ''} · 目标 ${duration}s · 工作流 ${project?.workflowName ?? '自由创作'}`)

  if (!shots.length) {
    lines.push('分镜：还没有生成。')
  } else {
    const counts = new Map()
    for (const shot of shots) {
      const key = typeof shot?.status === 'string' ? shot.status : 'idle'
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const parts = [...counts.entries()].map(([key, count]) => `${STATUS_LABEL[key] ?? key} ${count}`)
    lines.push(`分镜：${shots.length} 镜（${parts.join(' · ')}）`)
    const totalSec = shots.reduce((sum, shot) => sum + numberOr(shot?.durationSec, 0), 0)
    if (totalSec > 0) lines.push(`分镜总时长：${totalSec.toFixed(1)}s`)
    const voiced = shots.filter((shot) => typeof shot?.voiceFile === 'string' && shot.voiceFile).length
    const subtitled = shots.filter((shot) => String(shot?.subtitle ?? shot?.narration ?? '').trim()).length
    if (voiced || subtitled) lines.push(`配音 ${voiced} 镜 · 字幕文案 ${subtitled} 镜`)
  }

  const active = tasks.filter((task) => task?.status === 'queued' || task?.status === 'running')
  const failed = tasks.filter((task) => task?.status === 'error')
  if (active.length) {
    const running = active.filter((task) => task.status === 'running').length
    lines.push(`任务：${running} 个生成中、${active.length - running} 个排队`)
  }
  if (failed.length) {
    const firstReason = failed.find((task) => typeof task?.error === 'string' && task.error)?.error
    lines.push(`失败任务：${failed.length} 个${firstReason ? `（例如：${String(firstReason).slice(0, 80)}）` : ''}`)
  }
  if (typeof project?.exportFile === 'string' && project.exportFile) {
    // 只记文件名，文件可能被手工挪走/删掉；模型读状态时不能跟着说假话。
    const exportDir = typeof project.exportDir === 'string' && project.exportDir.trim()
      ? project.exportDir.trim()
      : join(root, 'exports')
    const exportPath = join(exportDir, project.exportFile)
    lines.push(existsSync(exportPath)
      ? `最近导出：${project.exportFile}`
      : `上次导出的 ${project.exportFile} 已经不在导出目录（${exportDir}），可能需要重新导出`)
    // 导出之后又改过分镜：成片不是最新内容，模型别拿旧成片当结论。
    const exportedAt = numberOr(project.exportedAt, 0)
    if (exportedAt > 0 && shots.some((shot) => shot?.status === 'done' && numberOr(shot?.updatedAt, 0) > exportedAt)) {
      lines.push('注意：导出之后分镜又改过，这条成片不是最新内容。')
    }
  }
  return lines.join('\n')
}
