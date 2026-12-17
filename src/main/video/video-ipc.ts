import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type {
  VideoAspect,
  VideoComfyDiscovery,
  VideoMutationResult,
  VideoProjectPatch,
  VideoProviderId,
  VideoProviderSaveInput,
  VideoProviderTestResult,
  VideoShotPatch,
  VideoWorkbenchState,
} from '../../shared/video'
import { isVideoPublishPlatformId } from '../../shared/publish'
import { assertMainWindowSender } from '../ipc-trust'
import type { VideoService } from './video-service'

type WindowProvider = () => BrowserWindow | null

function ensureRoot(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少项目目录')
  return value
}

/**
 * 视频工作台 IPC。所有通道都校验主窗来源；DSH 页面跑在 webview 里，
 * 不能借 preload 读写项目文件、密钥或调用 FFmpeg。
 */
export function registerVideoIpc(service: VideoService, getWindow: WindowProvider): () => void {
  const handle = <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      assertMainWindowSender(event.sender, getWindow)
      return handler(event, ...args)
    })
  }

  handle<VideoWorkbenchState>('video:open', (_event, rawRoot) => service.openProject(ensureRoot(rawRoot)))

  handle<VideoMutationResult>('video:generate-storyboard', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const root = ensureRoot(input.root)
    const topic = typeof input.topic === 'string' ? input.topic : undefined
    const style = typeof input.style === 'string' ? input.style : undefined
    const duration = typeof input.duration === 'number' ? input.duration : undefined
    const aspect = input.aspect === '16:9' || input.aspect === '9:16' || input.aspect === '1:1'
      ? input.aspect as VideoAspect
      : undefined
    return service.generateStoryboard({ root, topic, style, duration, aspect })
  })

  handle<VideoMutationResult>('video:update-project', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; patch?: unknown }
    const patch = (input.patch && typeof input.patch === 'object' ? input.patch : {}) as VideoProjectPatch
    return service.updateProject({ root: ensureRoot(input.root), patch })
  })

  handle<VideoMutationResult>('video:update-shots', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; patches?: unknown }
    const patches = Array.isArray(input.patches)
      ? input.patches
        .filter((item): item is { id: string; patch: VideoShotPatch } => Boolean(item) && typeof item === 'object')
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id : '',
          patch: (item.patch && typeof item.patch === 'object' ? item.patch : {}) as VideoShotPatch,
        }))
        .filter((item) => item.id.length > 0)
      : []
    return service.updateShots({ root: ensureRoot(input.root), patches })
  })

  handle<VideoMutationResult>('video:generate-shots', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; shotIds?: unknown }
    const shotIds = Array.isArray(input.shotIds)
      ? input.shotIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined
    return service.generateShots({ root: ensureRoot(input.root), shotIds })
  })

  handle<VideoMutationResult>('video:cancel-task', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; taskId?: unknown }
    return service.cancelTask({ root: ensureRoot(input.root), taskId: String(input.taskId ?? '') })
  })

  handle<VideoMutationResult>('video:generate-subtitles', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown }
    return service.generateSubtitles({ root: ensureRoot(input.root) })
  })

  handle<VideoMutationResult>('video:generate-voice', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; shotIds?: unknown }
    const shotIds = Array.isArray(input.shotIds)
      ? input.shotIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined
    return service.generateVoice({ root: ensureRoot(input.root), shotIds })
  })

  handle<VideoMutationResult>('video:generate-music', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; mood?: unknown }
    return service.generateMusic({
      root: ensureRoot(input.root),
      mood: typeof input.mood === 'string' ? input.mood : undefined,
    })
  })

  handle<VideoMutationResult>('video:delete-export', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; file?: unknown }
    return service.deleteExport({ root: ensureRoot(input.root), file: String(input.file ?? '') })
  })

  handle<void>('video:reveal-export-path', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; path?: unknown }
    return service.revealExportPath({ root: ensureRoot(input.root), path: String(input.path ?? '') })
  })

  handle<void>('video:reveal-export', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; file?: unknown }
    return service.revealExport({ root: ensureRoot(input.root), file: String(input.file ?? '') })
  })

  handle<VideoMutationResult>('video:set-current-export', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; file?: unknown }
    return service.setCurrentExport({ root: ensureRoot(input.root), file: String(input.file ?? '') })
  })

  handle<VideoMutationResult>('video:reorder-shots', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; shotIds?: unknown }
    const shotIds = Array.isArray(input.shotIds)
      ? input.shotIds.filter((item): item is string => typeof item === 'string')
      : []
    return service.reorderShots({ root: ensureRoot(input.root), shotIds })
  })

  handle('video:list-projects', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { workspaceRoot?: unknown }
    return service.listProjects({ workspaceRoot: ensureRoot(input.workspaceRoot) })
  })

  handle('video:create-project', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { workspaceRoot?: unknown; name?: unknown }
    return service.createProject({
      workspaceRoot: ensureRoot(input.workspaceRoot),
      name: typeof input.name === 'string' ? input.name : '',
    })
  })

  handle('video:delete-project', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { workspaceRoot?: unknown; root?: unknown }
    return service.deleteProject({
      workspaceRoot: ensureRoot(input.workspaceRoot),
      root: ensureRoot(input.root),
    })
  })

  handle<VideoMutationResult>('video:rename-project', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; name?: unknown }
    return service.renameProject({
      root: ensureRoot(input.root),
      name: typeof input.name === 'string' ? input.name : '',
    })
  })

  handle('video:start-share', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; file?: unknown }
    return service.startShare({ root: ensureRoot(input.root), file: String(input.file ?? '') })
  })

  handle('video:stop-share', () => service.stopShare())

  handle<{ cancelled: boolean }>('video:cancel-export', () => service.cancelExport())

  handle('video:inspect-assets', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown }
    return service.inspectAssets({ root: ensureRoot(input.root) })
  })

  handle('video:clear-voice', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown }
    return service.clearVoice({ root: ensureRoot(input.root) })
  })

  handle('video:list-voices', () => service.listVoices())

  handle<VideoMutationResult>('video:fit-shots-to-voice', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; shotIds?: unknown }
    const shotIds = Array.isArray(input.shotIds)
      ? input.shotIds.filter((item): item is string => typeof item === 'string')
      : []
    return service.fitShotsToVoice({ root: ensureRoot(input.root), shotIds })
  })

  handle('video:run-pipeline', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as {
      root?: unknown
      fileName?: unknown
      includeStoryboard?: unknown
    }
    return service.runPipeline({
      root: ensureRoot(input.root),
      ...(typeof input.fileName === 'string' ? { fileName: input.fileName } : {}),
      ...(typeof input.includeStoryboard === 'boolean' ? { includeStoryboard: input.includeStoryboard } : {}),
    })
  })

  handle('video:cancel-pipeline', () => service.cancelPipeline())

  handle('video:package-export', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; file?: unknown; platform?: unknown }
    const platform = isVideoPublishPlatformId(input.platform) ? input.platform : 'douyin'
    return service.packageExport({
      root: ensureRoot(input.root),
      file: String(input.file ?? ''),
      platform,
    })
  })

  handle<VideoMutationResult>('video:retry-task', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; taskId?: unknown }
    return service.retryTask({ root: ensureRoot(input.root), taskId: String(input.taskId ?? '') })
  })

  handle<VideoMutationResult & { path: string }>('video:export', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; fileName?: unknown }
    return service.exportVideo({
      root: ensureRoot(input.root),
      fileName: typeof input.fileName === 'string' ? input.fileName : undefined,
    })
  })

  handle<VideoMutationResult>('video:apply-template', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; templateId?: unknown }
    return service.applyTemplate({ root: ensureRoot(input.root), templateId: String(input.templateId ?? '') })
  })

  handle<VideoMutationResult>('video:save-provider', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as VideoProviderSaveInput
    return service.saveProvider({ ...input, root: ensureRoot(input.root) })
  })

  handle<VideoProviderTestResult>('video:test-provider', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; id?: unknown }
    return service.testProvider({
      root: ensureRoot(input.root),
      id: String(input.id ?? '') as VideoProviderId,
    })
  })

  handle<VideoMutationResult>('video:save-settings', (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as {
      root?: unknown
      ffmpegPath?: unknown
      monthlyBudget?: unknown
    }
    return service.saveSettings({
      root: ensureRoot(input.root),
      ffmpegPath: typeof input.ffmpegPath === 'string' ? input.ffmpegPath : undefined,
      monthlyBudget: typeof input.monthlyBudget === 'number' ? input.monthlyBudget : undefined,
    })
  })

  handle<VideoComfyDiscovery>('video:discover-comfyui', () => service.discoverComfyUI())

  handle<string | null>('video:choose-export-dir', async (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { root?: unknown; current?: unknown }
    const root = typeof input.root === 'string' ? input.root : ''
    const current = typeof input.current === 'string' ? input.current : ''
    const defaultPath = current || (root ? join(root, 'exports') : undefined)
    const win = getWindow()
    const options = {
      title: '选择视频导出目录',
      defaultPath,
      buttonLabel: '选择此目录',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  handle<void>('video:open-export-dir', async (_event, raw) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as { path?: unknown }
    const target = typeof input.path === 'string' ? input.path.trim() : ''
    if (!target) throw new Error('缺少要打开的目录')
    const error = await shell.openPath(target)
    if (error) throw new Error(`无法打开目录：${error}`)
  })

  return () => {
    const channels = [
      'video:open',
      'video:generate-storyboard',
      'video:update-project',
      'video:update-shots',
      'video:generate-shots',
      'video:cancel-task',
      'video:retry-task',
      'video:export',
      'video:apply-template',
      'video:save-provider',
      'video:test-provider',
      'video:save-settings',
      'video:discover-comfyui',
      'video:choose-export-dir',
      'video:open-export-dir',
    ]
    channels.forEach((channel) => ipcMain.removeHandler(channel))
  }
}
