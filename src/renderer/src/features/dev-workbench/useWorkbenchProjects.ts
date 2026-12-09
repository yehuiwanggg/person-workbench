import { useCallback, useMemo } from 'react'
import type {
  DevProject,
  DevRunnable,
  DevScanResponse,
  DevServer,
  DevStateSnapshot,
} from '../../../../shared/dev-workbench'
import { baseName, isPathUnder, pathKey, samePath, tabClosable } from './dev-workbench-ui'

interface Options {
  snapshot: DevStateSnapshot | null
  scan: DevScanResponse | null
  root: string | null
  activePath: string | null
}

// 项目/服务的派生视图：项目卡片、运行 tab、预览和动作都从这里取，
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
  // 路径→服务的索引一次建好：项目卡片每次渲染都会调 serverForPath，
  // 原来每条路径都 filter 一遍整份 servers，服务多了会变成 O(卡片×服务)。
  const serversByPath = useMemo(() => {
    const map = new Map<string, DevServer[]>()
    for (const item of snapshot?.servers ?? []) {
      if (!item.path) continue
      const key = pathKey(item.path)
      const list = map.get(key)
      if (list) list.push(item)
      else map.set(key, [item])
    }
    return map
  }, [snapshot?.servers])
  const serverForPath = useCallback((path: string) => {
    const servers = serversByPath.get(pathKey(path)) ?? []
    return servers.find((item) => !tabClosable(item.status)) ?? servers[0] ?? null
  }, [serversByPath])
  // 项目记录包含用户覆盖的命令和端口，优先于扫描结果。
  const projectByPath = useMemo(() => {
    const map = new Map<string, DevRunnable>()
    const add = (item: DevRunnable | null | undefined): void => {
      if (item?.path) map.set(pathKey(item.path), item)
    }
    for (const project of snapshot?.projects ?? []) {
      const detected = project.detected
      const devCommand = project.devCommand || detected?.devCommand || ''
      const buildCommand = project.buildCommand || detected?.buildCommand
      if (!devCommand && !buildCommand && !detected?.testCommand && !detected?.hbuilderx && !detected?.miniprogram) continue
      add({
        path: project.path,
        name: project.name || baseName(project.path),
        kind: detected?.kind ?? undefined,
        devCommand,
        buildCommand,
        testCommand: detected?.testCommand,
        port: project.port ?? detected?.port ?? 0,
        framework: detected?.framework,
        nodeVersion: detected?.nodeVersion,
        javaVersion: detected?.javaVersion,
        runnable: Boolean(devCommand) && !detected?.miniprogram,
        hbuilderx: Boolean(detected?.hbuilderx),
        miniprogram: Boolean(detected?.miniprogram),
        manager: detected?.manager,
        managerFallback: detected?.managerFallback,
        services: detected?.services,
        infra: detected?.infra,
      })
    }
    for (const item of scan?.projects ?? scan?.runnable ?? []) {
      if (!map.has(pathKey(item.path))) add(item)
    }
    for (const server of snapshot?.servers ?? []) {
      if (server.path && !tabClosable(server.status) && !map.has(pathKey(server.path))) {
        add({ path: server.path, name: baseName(server.path) })
      }
    }
    return map
  }, [snapshot, scan])
  const projectForPath = useCallback(
    (path: string): DevRunnable | null => projectByPath.get(pathKey(path)) ?? null,
    [projectByPath],
  )
  const targetOptions = useMemo<DevRunnable[]>(() => {
    if (!root) return []
    const items = [...projectByPath.values()].filter((item) => isPathUnder(item.path, root))
    if (!items.length) items.push({ path: root, name: baseName(root) })
    if (activePath && isPathUnder(activePath, root) && !items.some((item) => samePath(item.path, activePath))) {
      items.push({ path: activePath, name: baseName(activePath) })
    }
    return items
  }, [root, activePath, projectByPath])
  const activeTarget = targetOptions.find((item) => samePath(item.path, activePath)) ?? null
  // 小程序没有可访问的开发服务器。
  const activeEntry = activePath ? projectForPath(activePath) : null
  const isMiniprogram = Boolean(activeEntry?.miniprogram)
  const activeBuildCommand = activeEntry?.buildCommand || activeProject?.buildCommand || ''
  // Gradle 也可能是 kind=java / framework=spring，不能只看 kind；
  // 以探测出的 Maven 命令为准，framework=maven 兜底没有构建命令的库模块。
  const isMaven =
    activeEntry?.framework === 'maven' ||
    activeProject?.detected?.framework === 'maven' ||
    /(^|[\\/\s])mvnw?(?:\.cmd)?\b/i.test(activeBuildCommand)
  const running = server?.status === 'running'
  const starting = server?.status === 'starting' || server?.status === 'installing'

  return {
    rootProject,
    activeProject,
    targetOptions,
    activeTarget,
    server,
    serverForPath,
    projectForPath,
    activeEntry,
    isMiniprogram,
    isMaven,
    activeBuildCommand,
    running,
    starting,
  }
}
