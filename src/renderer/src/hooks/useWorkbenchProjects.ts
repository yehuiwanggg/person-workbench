import { useCallback, useMemo } from 'react'
import type {
  DevProject,
  DevRunnable,
  DevScanResponse,
  DevStateSnapshot,
} from '../../../shared/dev-workbench'
import { baseName, collectRunnable, pathKey, samePath } from '../lib/dev-workbench-ui'

interface Options {
  snapshot: DevStateSnapshot | null
  scan: DevScanResponse | null
  root: string | null
  activePath: string | null
}

// 项目/服务的派生视图：树行、运行 tab、预览和动作都从这里取，
// 避免面板里重复 find 出不同的“当前项目”。
export function useWorkbenchProjects({ snapshot, scan, root, activePath }: Options) {
  const rootProject = useMemo<DevProject | null>(
    () => snapshot?.projects?.find((item) => samePath(item.path, root)) ?? null,
    [snapshot, root],
  )
  const activeProject = useMemo<DevProject | null>(
    () => snapshot?.projects?.find((item) => samePath(item.path, activePath)) ?? null,
    [snapshot, activePath],
  )
  // 根目录可能只是一个容器（例如 D:\project），真正能启动的是它的子目录。
  // 这里把根项目和 scan 找到的可运行子项目并成一组，避免“启动”只认根命令。
  const targetOptions = useMemo<DevRunnable[]>(() => {
    if (!root) return []
    const list = collectRunnable(root, rootProject ?? undefined, scan)
    if (activePath && !list.some((item) => samePath(item.path, activePath))) {
      list.push({
        path: activePath,
        name: baseName(activePath),
        devCommand: activeProject?.detected?.devCommand,
        port: activeProject?.detected?.port,
      })
    }
    return list
  }, [root, rootProject, scan, activePath, activeProject])
  const activeTarget = useMemo(
    () => targetOptions.find((item) => samePath(item.path, activePath)) ?? null,
    [targetOptions, activePath],
  )
  // 同一物理目录可能留下多条项目/服务记录（旧版扫描把 D:/x 与 D:\x 当成两个项目），
  // 先按路径找“活着的”服务，避免命中同 id 的已停止记录而误判成未运行。
  // 停止后仍要能拿到最后一份记录，所以没有活记录时再退回按 id、按路径的第一条。
  const server = useMemo(() => {
    const list = snapshot?.servers ?? []
    const byPath = activePath ? list.filter((item) => samePath(item.path, activePath)) : []
    const live = byPath.find((item) => item.status !== 'stopped' && item.status !== 'exited')
    if (live) return live
    const byId = activeProject ? list.find((item) => item.id === activeProject.id) : null
    return byId ?? byPath[0] ?? null
  }, [snapshot, activeProject, activePath])
  const serverForPath = useCallback(
    (path: string) => snapshot?.servers?.find((item) => samePath(item.path, path)) ?? null,
    [snapshot],
  )
  // 树行图标只认“已识别的项目”：项目记录（含用户覆盖的启动命令）+ /scan 的两层结果。
  // 更深目录在展开时再按需 /inspect，不在这里对每个文件夹跑完整探测。
  const projectByPath = useMemo(() => {
    const map = new Map<string, DevRunnable>()
    const add = (item: DevRunnable | null | undefined): void => {
      if (item?.path) map.set(pathKey(item.path), item)
    }
    for (const project of snapshot?.projects ?? []) {
      const detected = project.detected
      const devCommand = project.devCommand || detected?.devCommand || ''
      if (!devCommand && !detected?.hbuilderx && !detected?.miniprogram) continue
      add({
        path: project.path,
        name: project.name || baseName(project.path),
        kind: detected?.kind ?? undefined,
        devCommand,
        buildCommand: project.buildCommand || detected?.buildCommand,
        testCommand: detected?.testCommand,
        port: project.port ?? detected?.port ?? 0,
        framework: detected?.framework,
        runnable: Boolean(devCommand) && !detected?.miniprogram,
        hbuilderx: Boolean(detected?.hbuilderx),
        miniprogram: Boolean(detected?.miniprogram),
        manager: detected?.manager,
        managerFallback: detected?.managerFallback,
      })
    }
    for (const item of scan?.projects ?? []) {
      if (!map.has(pathKey(item.path))) add(item)
    }
    return map
  }, [snapshot, scan])
  const projectForPath = useCallback(
    (path: string): DevRunnable | null => projectByPath.get(pathKey(path)) ?? null,
    [projectByPath],
  )
  const serverStatusForPath = useCallback(
    (path: string): string | null => serverForPath(path)?.status ?? null,
    [serverForPath],
  )
  // 小程序没有可访问的开发服务器；从树行/扫描结果取标记，避免只依赖项目记录。
  const activeEntry = activePath ? projectForPath(activePath) : null
  const isMiniprogram = Boolean(activeEntry?.miniprogram)
  const activeBuildCommand = activeEntry?.buildCommand || activeProject?.buildCommand || ''
  // Gradle 也可能是 kind=java / framework=spring，不能只看 kind；
  // 以探测出的 Maven 命令为准，framework=maven 兜底没有构建命令的库模块。
  const isMaven =
    activeEntry?.framework === 'maven' ||
    activeProject?.detected?.framework === 'maven' ||
    /(^|[\\/\s])mvnw?(?:\.cmd)?\b/i.test(activeBuildCommand)
  const targets = activeProject?.targets ?? []
  const running = server?.status === 'running'
  const starting = server?.status === 'starting' || server?.status === 'installing'

  return {
    rootProject,
    activeProject,
    targetOptions,
    activeTarget,
    server,
    serverForPath,
    projectByPath,
    projectForPath,
    serverStatusForPath,
    activeEntry,
    isMiniprogram,
    isMaven,
    activeBuildCommand,
    targets,
    running,
    starting,
  }
}