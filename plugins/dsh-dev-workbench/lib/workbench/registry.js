import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/**
 * 工作台项目登记与会话上下文解析。
 *
 * 每个工作台自己登记项目（root + name + 可选关联）。模型每轮看到的「当前工作台 /
 * 当前项目」都从真实会话 cwd 和这份登记推出，不再默认最近打开的开发项目。
 */

export function normalizePath(value) {
  return String(value || '').trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function isWithin(root, child) {
  const a = normalizePath(root)
  const b = normalizePath(child)
  if (!a || !b) return false
  return b === a || b.startsWith(`${a}/`)
}

function baseName(value) {
  return String(value || '').split(/[\\/]/).filter(Boolean).pop() || ''
}

function list(value) {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object' && typeof item.root === 'string') : []
}

export function readRegistry(wb) {
  const registry = wb && wb.workbenchRegistry && typeof wb.workbenchRegistry === 'object' ? wb.workbenchRegistry : {}
  return {
    dev: list(registry.dev),
    design: list(registry.design),
    video: list(registry.video),
    videoWorkspaces: Array.isArray(registry.videoWorkspaces) ? registry.videoWorkspaces.filter((item) => typeof item === 'string') : [],
  }
}

/** 读取设计项目 AGENTS.md 里由工作台维护的默认开发项目区块。 */
export function readDesignLink(designRoot) {
  try {
    const text = readFileSync(join(designRoot, 'AGENTS.md'), 'utf8')
    const from = text.indexOf('<!-- person-workbench:design-link:start -->')
    const to = text.indexOf('<!-- person-workbench:design-link:end -->')
    if (from < 0 || to < from) return null
    const block = text.slice(from, to)
    const match = block.match(/^default-dev:\s*(.+)$/im)
    if (!match) return null
    const devRoot = match[1].trim()
    const name = block.match(/^dev-name:\s*(.+)$/im)?.[1]?.trim() || baseName(devRoot)
    return devRoot ? { devRoot, name } : null
  } catch {
    return null
  }
}

/** 根据会话 cwd 和项目登记解析当前工作台上下文。 */
export function resolveWorkbenchContext(cwd, registryInput) {
  const raw = String(cwd || '').trim()
  if (!raw) return null
  const abs = resolve(raw)
  const registry = registryInput || {}
  const designs = list(registry.design).slice().sort((a, b) => b.root.length - a.root.length)
  const design = designs.find((item) => isWithin(item.root, abs))
  if (design) {
    const link = readDesignLink(design.root) || (design.linkedDevRoot ? { devRoot: design.linkedDevRoot, name: baseName(design.linkedDevRoot) } : null)
    return {
      workbench: 'design',
      projectRoot: design.root,
      name: design.name || baseName(design.root),
      linkedDevRoot: link?.devRoot || null,
      linkedDevName: link?.name || null,
      cwd: abs,
    }
  }
  const videos = list(registry.video).slice().sort((a, b) => b.root.length - a.root.length)
  const video = videos.find((item) => isWithin(item.root, abs))
  if (video) {
    return {
      workbench: 'video',
      projectRoot: video.root,
      name: video.name || baseName(video.root),
      workspaceRoot: video.workspaceRoot || video.root,
      cwd: abs,
    }
  }
  const workspaces = Array.isArray(registry.videoWorkspaces) ? registry.videoWorkspaces : []
  const workspace = workspaces.find((root) => isWithin(root, abs))
  if (workspace) {
    return {
      workbench: 'video',
      projectRoot: abs,
      name: baseName(abs) || '视频',
      workspaceRoot: workspace,
      cwd: abs,
    }
  }
  const devs = list(registry.dev).slice().sort((a, b) => b.root.length - a.root.length)
  const dev = devs.find((item) => isWithin(item.root, abs))
  if (dev) {
    return { workbench: 'dev', projectRoot: dev.root, name: dev.name || baseName(dev.root), cwd: abs }
  }
  // 没有登记时只按目录形态做保守判断；不把最近开发项目当作归属。
  const normalized = normalizePath(abs)
  if (/(^|\/)workbenches\/memory$/.test(normalized)) {
    return { workbench: 'memory', projectRoot: abs, name: '记忆', cwd: abs }
  }
  if (/(^|\/)design$/.test(normalized)) {
    const parent = dirname(abs)
    return {
      workbench: 'design',
      projectRoot: abs,
      name: `${baseName(parent) || '项目'} · 设计`,
      linkedDevRoot: parent,
      linkedDevName: baseName(parent),
      cwd: abs,
    }
  }
  const videoMatch = abs.match(/^(.*[\\/]video)[\\/]projects[\\/][^\\/]+$/i)
  if (videoMatch) {
    return {
      workbench: 'video',
      projectRoot: abs,
      name: baseName(abs).replace(/-/g, ' '),
      workspaceRoot: videoMatch[1],
      cwd: abs,
    }
  }
  if (/(^|\/)video$/i.test(abs)) {
    return { workbench: 'video', projectRoot: abs, name: baseName(dirname(abs)) || '视频', workspaceRoot: abs, cwd: abs }
  }
  return { workbench: 'dev', projectRoot: abs, name: baseName(abs), cwd: abs }
}

function hasHtml(dir) {
  try {
    return readdirSync(dir).some((name) => /\.html?$/i.test(name))
  } catch {
    return false
  }
}

function looksLikeDevProject(dir) {
  return ['package.json', 'pom.xml', 'build.gradle', '.git', 'pyproject.toml', 'Cargo.toml'].some((name) => (
    existsSync(join(dir, name))
  ))
}

/**
 * 解析 design_open 的目标目录：
 * - 已登记设计项目的会话 cwd 就是设计根，直接使用；
 * - 开发项目根或普通目录默认取其 design/ 子目录（兼容旧布局）；
 * - 明确传入的 HTML 文件取其所在目录。
 */
export function resolveDesignRoot(input, cwd, registry) {
  const raw = typeof input === 'string' ? input.trim() : ''
  const registryDesigns = list(registry && registry.design)
  if (!raw) {
    const context = resolveWorkbenchContext(cwd, registry)
    if (context && context.workbench === 'design') return resolve(context.projectRoot)
    const abs = resolve(cwd || '.')
    if (basename(abs).toLowerCase() === 'design') return abs
    return join(abs, 'design')
  }
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd || '.', raw)
  if (/\.html?$/i.test(abs)) return dirname(abs)
  const registered = registryDesigns.find((item) => normalizePath(item.root) === normalizePath(abs))
  if (registered) return resolve(registered.root)
  if (basename(abs).toLowerCase() === 'design') return abs
  try {
    if (existsSync(abs) && statSync(abs).isDirectory() && hasHtml(abs) && !looksLikeDevProject(abs)) return abs
  } catch {
    // 无法判断时退回项目根下的 design/。
  }
  return join(abs, 'design')
}

/**
 * 解析 video_open / video_status 的目标目录：
 * - 已登记视频项目或视频工作区直接使用，不再追加 video/；
 * - 独立视频项目目录（含 project.json）直接使用；
 * - 开发项目根默认取 <root>/video（兼容旧布局）。
 */
export function resolveVideoRoot(input, cwd, registry) {
  const raw = typeof input === 'string' ? input.trim() : ''
  const videoProjects = list(registry && registry.video)
  const videoWorkspaces = Array.isArray(registry && registry.videoWorkspaces) ? registry.videoWorkspaces : []
  if (!raw) {
    const context = resolveWorkbenchContext(cwd, registry)
    if (context && context.workbench === 'video') return resolve(context.projectRoot)
    const abs = resolve(cwd || '.')
    if (basename(abs).toLowerCase() === 'video') return abs
    return join(abs, 'video')
  }
  let abs = isAbsolute(raw) ? resolve(raw) : resolve(cwd || '.', raw)
  if (/\.(json|mp4|png|jpe?g|webm|wav)$/i.test(abs)) abs = dirname(abs)
  const registered = videoProjects.find((item) => normalizePath(item.root) === normalizePath(abs))
  if (registered) return resolve(registered.root)
  const workspace = videoWorkspaces.find((root) => normalizePath(root) === normalizePath(abs))
  if (workspace) return resolve(workspace)
  try {
    if (existsSync(join(abs, 'project.json'))) return abs
  } catch {
    // ignore
  }
  if (/(^|\/)video$/i.test(abs) || /(^|\/)video[\\/]projects[\\/][^\\/]+$/i.test(abs)) return abs
  return join(abs, 'video')
}

/** 给系统提示用的当前会话上下文说明。 */
export function sessionContextLines(cwd, registry) {
  const context = resolveWorkbenchContext(cwd, registry)
  if (!context) return []
  if (context.workbench === 'design') {
    return [
      '【当前工作对象】',
      `- 工作台：设计；当前设计项目：${context.name}；设计目录：${context.projectRoot}`,
      `- 关联开发项目：${context.linkedDevRoot ? `${context.linkedDevName}（${context.linkedDevRoot}）` : '无（独立设计）'}`,
      '- 本次设计以当前设计项目为准；未明确要求交接或实现时，不改其他开发项目。设计完成后可导出交付，或在用户明确指定时交给关联开发项目实现。',
    ]
  }
  if (context.workbench === 'video') {
    return [
      '【当前工作对象】',
      `- 工作台：视频；当前视频项目：${context.name}；项目目录：${context.projectRoot}`,
      '- 视频工作台独立管理自己的项目与会话，不依赖任何开发项目。生成和导出由用户在视频工作台内确认执行。',
    ]
  }
  if (context.workbench === 'memory') {
    return [
      '【当前工作对象】',
      '- 工作台：记忆管理。全局记忆与项目记忆由模型按内容判断范围，项目事实不得写入其他项目。',
    ]
  }
  const linkedDesigns = list(registry && registry.design).filter((item) => {
    if (item.linkedDevRoot) return normalizePath(item.linkedDevRoot) === normalizePath(context.projectRoot)
    return normalizePath(dirname(item.root)) === normalizePath(context.projectRoot) && /(^|\/)design$/i.test(item.root)
  })
  const lines = [
    '【当前工作对象】',
    `- 工作台：开发；当前开发项目：${context.name}；项目目录：${context.projectRoot}`,
    `- 可关联设计项目：${linkedDesigns.length ? linkedDesigns.map((item) => `${item.name || baseName(item.root)}（${item.root}）`).join('、') : '无'}`,
  ]
  if (linkedDesigns.length) {
    lines.push('- 用户说「按原型做 / 按设计稿实现」时先读关联设计目录里的 HTML 与 tokens.css，再在当前开发项目内实现；用户只说「设计一个原型」且归属不清时，先确认是为当前项目设计还是独立设计。')
  }
  return lines
}

export function videoRootFromWithRegistry(inputPath, cwd = process.cwd(), registry = null) {
  return resolveVideoRoot(inputPath, cwd, registry)
}
