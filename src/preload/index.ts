import { contextBridge, ipcRenderer } from 'electron'
import type { BootProgress } from '../shared/boot'
import type { DshState, PersonWorkbenchApi } from '../shared/types'
import type {
  DefaultEnvironmentPatch,
  EnvironmentState,
  ProjectEnvironmentPatch,
  ProjectInspection,
  ResolvedEnvironment,
  Toolchain,
  ToolchainKind,
} from '../shared/environment'
import type {
  SshConnectResult,
  SshEntry,
  SshServer,
  SshServerInput,
  SshTestResult,
  SshUploadProgress,
  SshUploadResult,
} from '../shared/ssh'
import type { HotReloadAddResult, HotReloadInspection, HotReloadStatus } from '../shared/hot-reload'
import type {
  FilePreviewResult,
  FileWriteResult,
  HexWindowResult,
  TextWindowResult,
} from '../shared/file-preview'
import type { SystemSnapshot } from '../shared/system'
import type { NetworkApi } from '../shared/network'
import type {
  EmbeddedPreviewDevice,
  PreviewBackgroundRun,
  PreviewGuestInput,
  PreviewOpenRequest,
  PreviewOpenResult,
  PreviewSessionEnded,
} from '../shared/preview'
import type { DevWorkbenchEvent, TreeChangeEvent } from '../shared/dev-workbench'
import type { LocalTerminalCreateInput, LocalTerminalSession } from '../shared/terminal'
import type {
  VideoComfyDiscovery,
  VideoEvent,
  VideoMutationResult,
  VideoProviderTestResult,
  VideoProjectSummary,
  VideoPipelineResult,
  VideoPublishResult,
  VideoAssetReport,
  VideoVoiceOption,
  VideoSignal,
  VideoShareState,
  VideoWorkbenchState,
} from '../shared/video'
import type { DesignExportRequest, DesignExportResult, DesignSignal } from '../shared/design'
import type {
  ChatAppearanceSettings,
  NotificationSettings,
  SettingsState,
  StartupSettings,
} from '../shared/settings'
import type { MobileRemoteApi, MobileRemoteDevice, MobileRemoteState } from '../shared/mobile-remote'
import type { RemoteGatewayApi, RemoteGatewayState } from '../shared/remote-gateway'
import type { ShotActionReply, ShotOverlayPayload, ShotWindow } from '../shared/screenshot'
import type { TaskTurnEndEvent } from '../shared/task'
import type {
  ResourceConnectionInput,
  ResourceDatabase,
  ResourceDatabaseOverview,
  ResourceColumnInfo,
  ResourceTableData,
  ResourceTableInfo,
  ResourceTables,
  ResourcesApi,
  ResourcesSnapshot,
  ResourceSaveResult,
  ResourceTestResult,
} from '../shared/resources'
import type { RedisKeyList, RedisKeyValue } from '../shared/redis'
import type {
  ActivityInput,
  GlobalMemoryCandidateUpdateInput,
  GlobalMemoryInput,
  GlobalMemoryUpdateInput,
  MemoryOverview,
  ProjectMemoryAcceptOptions,
  ProjectMemoryCandidateUpdateInput,
  ProjectMemoryInput,
  ProjectMemoryItem,
  ProjectMemoryUpdateInput,
} from '../shared/workbench'

const api: PersonWorkbenchApi = {
  boot: {
    getState: () => ipcRenderer.invoke('boot:get-state') as Promise<BootProgress>,
    onProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: BootProgress): void => {
        callback(progress)
      }
      ipcRenderer.on('boot:progress', listener)
      return () => ipcRenderer.removeListener('boot:progress', listener)
    },
  },
  getDshState: () => ipcRenderer.invoke('dsh:get-state') as Promise<DshState>,
  restartDsh: () => ipcRenderer.invoke('dsh:restart') as Promise<DshState>,
  onDshState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: DshState): void => {
      callback(state)
    }
    ipcRenderer.on('dsh:state', listener)
    return () => {
      ipcRenderer.removeListener('dsh:state', listener)
    }
  },
  developmentRecord: {
    list: (root, before) => ipcRenderer.invoke('development-record:list', root, before),
    detail: (root, id) => ipcRenderer.invoke('development-record:detail', root, id),
    open: (root, placement, anchor) => ipcRenderer.invoke('development-record:open', root, placement, anchor),
    sync: (root, limit) => ipcRenderer.invoke('development-record:sync', root, limit),
    remove: (root, node) => ipcRenderer.invoke('development-record:remove', root, node),
    setRoots: (roots) => ipcRenderer.invoke('development-record:set-roots', roots),
    onChanged: (callback) => {
      const listener = (_event: unknown, root: string): void => callback(root)
      ipcRenderer.on('development-record:changed', listener)
      return () => ipcRenderer.removeListener('development-record:changed', listener)
    },
  },
  video: {
    openProject: (root) => ipcRenderer.invoke('video:open', root) as Promise<VideoWorkbenchState>,
    generateStoryboard: (input) =>
      ipcRenderer.invoke('video:generate-storyboard', input) as Promise<VideoMutationResult>,
    updateProject: (input) =>
      ipcRenderer.invoke('video:update-project', input) as Promise<VideoMutationResult>,
    updateShots: (input) =>
      ipcRenderer.invoke('video:update-shots', input) as Promise<VideoMutationResult>,
    generateShots: (input) =>
      ipcRenderer.invoke('video:generate-shots', input) as Promise<VideoMutationResult>,
    generateSubtitles: (input) =>
      ipcRenderer.invoke('video:generate-subtitles', input) as Promise<VideoMutationResult>,
    generateVoice: (input) =>
      ipcRenderer.invoke('video:generate-voice', input) as Promise<VideoMutationResult>,
    generateMusic: (input) =>
      ipcRenderer.invoke('video:generate-music', input) as Promise<VideoMutationResult>,
    deleteExport: (input) =>
      ipcRenderer.invoke('video:delete-export', input) as Promise<VideoMutationResult>,
    revealExport: (input) =>
      ipcRenderer.invoke('video:reveal-export', input) as Promise<void>,
    revealExportPath: (input) =>
      ipcRenderer.invoke('video:reveal-export-path', input) as Promise<void>,
    setCurrentExport: (input) =>
      ipcRenderer.invoke('video:set-current-export', input) as Promise<VideoMutationResult>,
    reorderShots: (input) =>
      ipcRenderer.invoke('video:reorder-shots', input) as Promise<VideoMutationResult>,
    listProjects: (input) =>
      ipcRenderer.invoke('video:list-projects', input) as Promise<VideoProjectSummary[]>,
    createProject: (input) =>
      ipcRenderer.invoke('video:create-project', input) as Promise<{ root: string; state: VideoWorkbenchState }>,
    deleteProject: (input) =>
      ipcRenderer.invoke('video:delete-project', input) as Promise<VideoProjectSummary[]>,
    renameProject: (input) =>
      ipcRenderer.invoke('video:rename-project', input) as Promise<VideoMutationResult>,
    startShare: (input) =>
      ipcRenderer.invoke('video:start-share', input) as Promise<VideoShareState>,
    stopShare: () =>
      ipcRenderer.invoke('video:stop-share') as Promise<VideoShareState>,
    cancelExport: () =>
      ipcRenderer.invoke('video:cancel-export') as Promise<{ cancelled: boolean }>,
    inspectAssets: (input) =>
      ipcRenderer.invoke('video:inspect-assets', input) as Promise<VideoAssetReport>,
    listVoices: () =>
      ipcRenderer.invoke('video:list-voices') as Promise<VideoVoiceOption[]>,
    clearVoice: (input) =>
      ipcRenderer.invoke('video:clear-voice', input) as Promise<VideoMutationResult>,
    fitShotsToVoice: (input) =>
      ipcRenderer.invoke('video:fit-shots-to-voice', input) as Promise<VideoMutationResult>,
    packageExport: (input) =>
      ipcRenderer.invoke('video:package-export', input) as Promise<VideoPublishResult>,
    runPipeline: (input) =>
      ipcRenderer.invoke('video:run-pipeline', input) as Promise<VideoPipelineResult>,
    cancelPipeline: () =>
      ipcRenderer.invoke('video:cancel-pipeline') as Promise<{ cancelled: boolean }>,
    cancelTask: (input) =>
      ipcRenderer.invoke('video:cancel-task', input) as Promise<VideoMutationResult>,
    retryTask: (input) =>
      ipcRenderer.invoke('video:retry-task', input) as Promise<VideoMutationResult>,
    exportVideo: (input) =>
      ipcRenderer.invoke('video:export', input) as Promise<VideoMutationResult & { path: string }>,
    applyTemplate: (input) =>
      ipcRenderer.invoke('video:apply-template', input) as Promise<VideoMutationResult>,
    saveProvider: (input) =>
      ipcRenderer.invoke('video:save-provider', input) as Promise<VideoMutationResult>,
    testProvider: (input) =>
      ipcRenderer.invoke('video:test-provider', input) as Promise<VideoProviderTestResult>,
    saveSettings: (input) =>
      ipcRenderer.invoke('video:save-settings', input) as Promise<VideoMutationResult>,
    chooseExportDir: (input) =>
      ipcRenderer.invoke('video:choose-export-dir', input) as Promise<string | null>,
    openExportDir: (input) =>
      ipcRenderer.invoke('video:open-export-dir', input) as Promise<void>,
    discoverComfyUI: (input) =>
      ipcRenderer.invoke('video:discover-comfyui', input) as Promise<VideoComfyDiscovery>,
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: VideoEvent): void => {
        callback(payload)
      }
      ipcRenderer.on('video:event', listener)
      return () => ipcRenderer.removeListener('video:event', listener)
    },
    onSignal: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: VideoSignal): void => {
        callback(payload)
      }
      ipcRenderer.on('video:signal', listener)
      return () => ipcRenderer.removeListener('video:signal', listener)
    },
  },
  devWorkbench: {
    request: <T = unknown>(path: string, method?: 'GET' | 'POST', body?: unknown, searchId?: string) =>
      ipcRenderer.invoke('devwb:request', { path, method, body, searchId }) as Promise<T>,
    cancelSearch: (searchId: string) => ipcRenderer.send('devwb:cancel-search', searchId),
    openPath: (path: string, root: string) =>
      ipcRenderer.invoke('devwb:openPath', { path, root }) as Promise<void>,
    openFolder: (path: string, root: string) =>
      ipcRenderer.invoke('devwb:openFolder', { path, root }) as Promise<void>,
    pickFolder: () => ipcRenderer.invoke('devwb:pickFolder') as Promise<string | null>,
    projectIcon: (path: string) =>
      ipcRenderer.invoke('devwb:projectIcon', { path }) as Promise<string | null>,
    onEvent: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: DevWorkbenchEvent): void => {
        callback(payload)
      }
      ipcRenderer.on('devwb:event', listener)
      void ipcRenderer.invoke('devwb:events:subscribe')
      return () => {
        ipcRenderer.removeListener('devwb:event', listener)
        void ipcRenderer.invoke('devwb:events:unsubscribe')
      }
    },
    watchTree: (root) => {
      ipcRenderer.send('devwb:tree-watch', { root })
    },
    onTreeChange: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: TreeChangeEvent): void => {
        callback(payload)
      }
      ipcRenderer.on('devwb:tree-changed', listener)
      return () => {
        ipcRenderer.removeListener('devwb:tree-changed', listener)
      }
    },
  },
  files: {
    createFile: (root: string, parent: string, name: string) =>
      ipcRenderer.invoke('files:create', { root, parent, name }) as Promise<string>,
    createFolder: (root: string, parent: string, name: string) =>
      ipcRenderer.invoke('files:mkdir', { root, parent, name }) as Promise<string>,
    rename: (root: string, path: string, name: string) =>
      ipcRenderer.invoke('files:rename', { root, path, name }) as Promise<string>,
    trash: (root: string, path: string) =>
      ipcRenderer.invoke('files:trash', { root, path }) as Promise<void>,
    reveal: (root: string, path: string) =>
      ipcRenderer.invoke('files:reveal', { root, path }) as Promise<void>,
    readFile: (root: string, path: string) =>
      ipcRenderer.invoke('files:read', { root, path }) as Promise<FilePreviewResult>,
    readTextWindow: (root: string, path: string, start: number, count: number) =>
      ipcRenderer.invoke('files:read-text', { root, path, start, count }) as Promise<TextWindowResult>,
    readHexWindow: (root: string, path: string, offset: number, length: number) =>
      ipcRenderer.invoke('files:read-hex', { root, path, offset, length }) as Promise<HexWindowResult>,
    writeFile: (root: string, path: string, text: string, expectedVersion: string, force = false) =>
      ipcRenderer.invoke('files:write', { root, path, text, expectedVersion, force }) as Promise<FileWriteResult>,
  },
  environment: {
    getState: (projectPath?: string | null, force?: boolean) =>
      ipcRenderer.invoke('env:get-state', projectPath ?? null, force === true) as Promise<EnvironmentState>,
    resolve: (projectPath: string) =>
      ipcRenderer.invoke('env:resolve', projectPath) as Promise<ResolvedEnvironment>,
    inspect: (projectPath: string) =>
      ipcRenderer.invoke('env:inspect', projectPath) as Promise<ProjectInspection>,
    setDefault: (patch: DefaultEnvironmentPatch, projectPath?: string | null) =>
      ipcRenderer.invoke('env:set-default', patch, projectPath ?? null) as Promise<EnvironmentState>,
    setProject: (projectPath: string, patch: ProjectEnvironmentPatch) =>
      ipcRenderer.invoke('env:set-project', projectPath, patch) as Promise<EnvironmentState>,
    pickToolchain: (kind: ToolchainKind) =>
      ipcRenderer.invoke('env:pick-toolchain', kind) as Promise<Toolchain | null>,
    pickFolder: (title?: string) =>
      ipcRenderer.invoke('env:pick-folder', title ?? '选择目录') as Promise<string | null>,
  },
  hotReload: {
    inspect: (path: string) =>
      ipcRenderer.invoke('hot:inspect', path) as Promise<HotReloadInspection>,
    start: (path: string) => ipcRenderer.invoke('hot:start', path) as Promise<HotReloadStatus>,
    stop: (path: string) => ipcRenderer.invoke('hot:stop', path) as Promise<void>,
    addDevtools: (path: string) =>
      ipcRenderer.invoke('hot:add-devtools', path) as Promise<HotReloadAddResult>,
    onStatus: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: HotReloadStatus): void => {
        callback(status)
      }
      ipcRenderer.on('hot:status', listener)
      return () => ipcRenderer.removeListener('hot:status', listener)
    },
  },
  system: {
    snapshot: () => ipcRenderer.invoke('system:snapshot') as Promise<SystemSnapshot>,
  },
  network: {
    lanAddress: () => ipcRenderer.invoke('network:lan') as Promise<string | null>,
  } satisfies NetworkApi,
  resources: {
    list: () => ipcRenderer.invoke('resources:list') as Promise<ResourcesSnapshot>,
    save: (input: ResourceConnectionInput) =>
      ipcRenderer.invoke('resources:save', input) as Promise<ResourceSaveResult>,
    test: (input: ResourceConnectionInput) =>
      ipcRenderer.invoke('resources:test', input) as Promise<ResourceTestResult>,
    remove: (id: string) => ipcRenderer.invoke('resources:remove', id) as Promise<ResourcesSnapshot>,
    start: (id: string, database?: string | null) =>
      ipcRenderer.invoke('resources:start', id, database) as Promise<ResourcesSnapshot>,
    stop: (id: string, database?: string | null) =>
      ipcRenderer.invoke('resources:stop', id, database) as Promise<ResourcesSnapshot>,
    databases: (id: string) =>
      ipcRenderer.invoke('resources:databases', id) as Promise<ResourceDatabase[]>,
    redisKeys: (id: string, database: string | null, pattern: string, cursor: string) =>
      ipcRenderer.invoke('resources:redis-keys', id, database, pattern, cursor) as Promise<RedisKeyList>,
    redisKey: (id: string, database: string | null, key: string) =>
      ipcRenderer.invoke('resources:redis-key', id, database, key) as Promise<RedisKeyValue>,
    redisDbSize: (id: string, database: string | null) =>
      ipcRenderer.invoke('resources:redis-dbsize', id, database) as Promise<number>,
    redisDeleteKey: (id: string, database: string | null, key: string) =>
      ipcRenderer.invoke('resources:redis-delete-key', id, database, key) as Promise<number>,
    pickSqliteFile: () => ipcRenderer.invoke('resources:pick-file') as Promise<string | null>,
    openExternal: (url: string) => ipcRenderer.invoke('resources:open-external', url) as Promise<void>,
    overview: (id: string, database: string | null) =>
      ipcRenderer.invoke('resources:overview', id, database) as Promise<ResourceDatabaseOverview>,
    tables: (id: string, database: string | null) =>
      ipcRenderer.invoke('resources:tables', id, database) as Promise<ResourceTables>,
    table: (id: string, database: string | null, name: string) =>
      ipcRenderer.invoke('resources:table', id, database, name) as Promise<ResourceTableInfo>,
    tableData: (id: string, database: string | null, name: string, page: number) =>
      ipcRenderer.invoke('resources:table-data', id, database, name, page) as Promise<ResourceTableData>,
    tableColumns: (id: string, database: string | null, name: string) =>
      ipcRenderer.invoke('resources:table-columns', id, database, name) as Promise<
        ResourceColumnInfo[]
      >,
    query: (id: string, database: string | null, sql: string) =>
      ipcRenderer.invoke('resources:query', id, database, sql) as Promise<ResourceTableData>,
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: ResourcesSnapshot): void => {
        callback(snapshot)
      }
      ipcRenderer.on('resources:changed', listener)
      return () => ipcRenderer.removeListener('resources:changed', listener)
    },
  } satisfies ResourcesApi,
  preview: {
    external: (url: string) => ipcRenderer.invoke('preview:external', url) as Promise<void>,
    setEmbeddedDevice: (webContentsId: number, device: EmbeddedPreviewDevice | null) =>
      ipcRenderer.invoke('preview:set-embedded-device', webContentsId, device) as Promise<void>,
    registerGuest: (input: PreviewGuestInput) =>
      ipcRenderer.invoke('preview:register-guest', input) as Promise<void>,
    unregisterGuest: (webContentsId: number) =>
      ipcRenderer.invoke('preview:unregister-guest', webContentsId) as Promise<void>,
    openResult: (requestId: string, result: PreviewOpenResult) =>
      ipcRenderer.invoke('preview:open-result', requestId, result) as Promise<void>,
    onOpenRequest: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, request: PreviewOpenRequest): void => {
        callback(request)
      }
      ipcRenderer.on('preview:open-request', listener)
      return () => ipcRenderer.removeListener('preview:open-request', listener)
    },
    onCloseRequest: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, request: { path?: string }): void => {
        callback(request)
      }
      ipcRenderer.on('preview:close-request', listener)
      return () => ipcRenderer.removeListener('preview:close-request', listener)
    },
    onVerifying: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        request: { path: string; sessionId: string },
      ): void => {
        callback(request)
      }
      ipcRenderer.on('preview:session-start', listener)
      return () => ipcRenderer.removeListener('preview:session-start', listener)
    },
    onSessionEnded: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, event: PreviewSessionEnded): void => {
        callback(event)
      }
      ipcRenderer.on('preview:session-ended', listener)
      return () => ipcRenderer.removeListener('preview:session-ended', listener)
    },
    backgrounds: () => ipcRenderer.invoke('preview:backgrounds') as Promise<PreviewBackgroundRun[]>,
    closeBackground: (id: number) =>
      ipcRenderer.invoke('preview:close-background', id) as Promise<void>,
    onBackgrounds: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        event: { runs: PreviewBackgroundRun[] },
      ): void => {
        callback(event.runs)
      }
      ipcRenderer.on('preview:backgrounds', listener)
      return () => ipcRenderer.removeListener('preview:backgrounds', listener)
    },
  },
  clipboard: {
    writeText: (text: string) => ipcRenderer.invoke('clipboard:write', text) as Promise<void>,
    readText: () => ipcRenderer.invoke('clipboard:read') as Promise<string>,
  },
  settings: {
    getState: () => ipcRenderer.invoke('settings:get') as Promise<SettingsState>,
    setShortcut: (action, accelerator) =>
      ipcRenderer.invoke('settings:set-shortcut', action, accelerator) as Promise<SettingsState>,
    resetShortcuts: () => ipcRenderer.invoke('settings:reset-shortcuts') as Promise<SettingsState>,
    setNotifications: (settings: NotificationSettings) =>
      ipcRenderer.invoke('settings:set-notifications', settings) as Promise<SettingsState>,
    setChat: (settings: ChatAppearanceSettings) =>
      ipcRenderer.invoke('settings:set-chat', settings) as Promise<SettingsState>,
    setStartup: (settings: StartupSettings) =>
      ipcRenderer.invoke('settings:set-startup', settings) as Promise<SettingsState>,
    testNotification: () => ipcRenderer.invoke('settings:test-notification') as Promise<boolean>,
    setCaptureMode: (active: boolean) =>
      ipcRenderer.invoke('settings:set-capture-mode', active) as Promise<SettingsState>,
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: SettingsState): void => {
        callback(state)
      }
      ipcRenderer.on('settings:changed', listener)
      return () => ipcRenderer.removeListener('settings:changed', listener)
    },
    onOpenRequested: (callback) => {
      const listener = (): void => callback()
      ipcRenderer.on('settings:open-requested', listener)
      return () => ipcRenderer.removeListener('settings:open-requested', listener)
    },
  },
  mobileRemote: {
    getState: () => ipcRenderer.invoke('mobile-remote:state') as Promise<MobileRemoteState>,
    setServerUrl: (url: string) =>
      ipcRenderer.invoke('mobile-remote:set-server-url', url) as Promise<MobileRemoteState>,
    register: (input) =>
      ipcRenderer.invoke('mobile-remote:register', input) as Promise<MobileRemoteState>,
    login: (input) => ipcRenderer.invoke('mobile-remote:login', input) as Promise<MobileRemoteState>,
    logout: () => ipcRenderer.invoke('mobile-remote:logout') as Promise<MobileRemoteState>,
    registerWorkbench: (name: string) =>
      ipcRenderer.invoke('mobile-remote:register-workbench', name) as Promise<MobileRemoteState>,
    removeWorkbench: () => ipcRenderer.invoke('mobile-remote:remove-workbench') as Promise<MobileRemoteState>,
    listDevices: () =>
      ipcRenderer.invoke('mobile-remote:list-devices') as Promise<MobileRemoteDevice[]>,
    revokeDevice: (deviceId: string) =>
      ipcRenderer.invoke('mobile-remote:revoke-device', deviceId) as Promise<MobileRemoteDevice[]>,
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, state: MobileRemoteState): void => {
        callback(state)
      }
      ipcRenderer.on('mobile-remote:state', listener)
      return () => ipcRenderer.removeListener('mobile-remote:state', listener)
    },
  } satisfies MobileRemoteApi,
  remoteGateway: {
    getState: () => ipcRenderer.invoke('remote-gateway:get-state') as Promise<RemoteGatewayState>,
    setLanEnabled: (enabled: boolean) =>
      ipcRenderer.invoke('remote-gateway:set-lan-enabled', enabled) as Promise<RemoteGatewayState>,
    rotateToken: () =>
      ipcRenderer.invoke('remote-gateway:rotate-token') as Promise<RemoteGatewayState>,
    setPublicUrl: (url: string) =>
      ipcRenderer.invoke('remote-gateway:set-public-url', url) as Promise<RemoteGatewayState>,
  } satisfies RemoteGatewayApi,
  screenshot: {
    prewarm: () => ipcRenderer.invoke('shot:prewarm') as Promise<void>,
    start: () => ipcRenderer.invoke('shot:start') as Promise<ShotActionReply>,
    getOverlay: () => ipcRenderer.invoke('shot:ready') as Promise<ShotOverlayPayload | null>,
    show: (frameId: number) => ipcRenderer.invoke('shot:show', frameId) as Promise<void>,
    copy: (dataUrl: string) => ipcRenderer.invoke('shot:copy', dataUrl) as Promise<ShotActionReply>,
    save: (dataUrl: string) => ipcRenderer.invoke('shot:save', dataUrl) as Promise<ShotActionReply>,
    close: () => ipcRenderer.invoke('shot:close') as Promise<void>,
    notifyCopied: () => ipcRenderer.invoke('shot:notify-copied') as Promise<void>,
    onUpdated: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: ShotOverlayPayload): void => {
        callback(payload)
      }
      ipcRenderer.on('shot:updated', listener)
      return () => ipcRenderer.removeListener('shot:updated', listener)
    },
    onWindows: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, frameId: number, windows: ShotWindow[]): void => {
        callback(frameId, windows)
      }
      ipcRenderer.on('shot:windows', listener)
      return () => ipcRenderer.removeListener('shot:windows', listener)
    },
    onReset: (callback) => {
      const listener = (): void => callback()
      ipcRenderer.on('shot:reset', listener)
      return () => ipcRenderer.removeListener('shot:reset', listener)
    },
  },
  task: {
    onTurnEnd: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: TaskTurnEndEvent): void => {
        callback(payload)
      }
      ipcRenderer.on('task:turn-end', listener)
      return () => ipcRenderer.removeListener('task:turn-end', listener)
    },
  },
  design: {
    onSignal: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: DesignSignal): void => {
        callback(payload)
      }
      ipcRenderer.on('design:signal', listener)
      return () => ipcRenderer.removeListener('design:signal', listener)
    },
    exportImage: (request: DesignExportRequest) =>
      ipcRenderer.invoke('design:export-image', request) as Promise<DesignExportResult | null>,
  },
  workbench: {
    ensureWorkspace: (id: 'design' | 'memory' | 'video') =>
      ipcRenderer.invoke('workbench:ensure-workspace', id) as Promise<string>,
    createDesignProject: (name: string) =>
      ipcRenderer.invoke('workbench:create-design-project', name) as Promise<string>,
    resolveDesignRoot: (picked: string) =>
      ipcRenderer.invoke('workbench:resolve-design-root', picked) as Promise<string>,
    writeDesignLink: (input) =>
      ipcRenderer.invoke('workbench:write-design-link', input) as Promise<void>,
  },
  memory: {
    overview: (root: string | null) =>
      ipcRenderer.invoke('memory:overview', root) as Promise<MemoryOverview>,
    rate: (root, id, rating) => ipcRenderer.invoke('memory:rate', root, id, rating),
    restore: (root, id) => ipcRenderer.invoke('memory:restore', root, id),
    syncProject: (root: string) =>
      ipcRenderer.invoke('memory:project:sync', root) as Promise<void>,
    registerProjectRoots: (roots: string[]) =>
      ipcRenderer.invoke('memory:project:register-roots', roots) as Promise<void>,
    addProjectItem: (input: ProjectMemoryInput) =>
      ipcRenderer.invoke('memory:project:add', input) as Promise<MemoryOverview>,
    updateProjectItem: (input: ProjectMemoryUpdateInput) =>
      ipcRenderer.invoke('memory:project:update', input) as Promise<MemoryOverview>,
    deleteProjectItem: (root: string, id: string) =>
      ipcRenderer.invoke('memory:project:delete', root, id) as Promise<MemoryOverview>,
    extractProjectItems: (root: string, sessionId?: string | null) =>
      ipcRenderer.invoke('memory:project:extract', root, sessionId ?? null) as Promise<MemoryOverview>,
    searchProject: (root: string, query: string) =>
      ipcRenderer.invoke('memory:project:search', root, query) as Promise<ProjectMemoryItem[]>,
    setAutoExtract: (root: string, enabled: boolean) =>
      ipcRenderer.invoke('memory:project:auto', root, enabled) as Promise<MemoryOverview>,
    setAutoWrite: (root: string, enabled: boolean) =>
      ipcRenderer.invoke('memory:project:auto-write', root, enabled) as Promise<MemoryOverview>,
    updateProjectCandidate: (input: ProjectMemoryCandidateUpdateInput) =>
      ipcRenderer.invoke('memory:project:candidate:update', input) as Promise<MemoryOverview>,
    acceptProjectCandidate: (root: string, id: string, options?: ProjectMemoryAcceptOptions) =>
      ipcRenderer.invoke('memory:project:accept', root, id, options ?? {}) as Promise<MemoryOverview>,
    dismissProjectCandidate: (root: string, id: string) =>
      ipcRenderer.invoke('memory:project:dismiss', root, id) as Promise<MemoryOverview>,
    addGlobalItem: (input: GlobalMemoryInput) =>
      ipcRenderer.invoke('memory:global:add', input) as Promise<MemoryOverview>,
    updateGlobalItem: (input: GlobalMemoryUpdateInput) =>
      ipcRenderer.invoke('memory:global:update', input) as Promise<MemoryOverview>,
    deleteGlobalItem: (id: string) =>
      ipcRenderer.invoke('memory:global:delete', id) as Promise<MemoryOverview>,
    extractGlobalItems: (sessionId?: string | null) =>
      ipcRenderer.invoke('memory:global:extract', sessionId ?? null) as Promise<MemoryOverview>,
    searchGlobal: (query: string) =>
      ipcRenderer.invoke('memory:global:search', query) as Promise<ProjectMemoryItem[]>,
    setGlobalAutoExtract: (enabled: boolean) =>
      ipcRenderer.invoke('memory:global:auto', enabled) as Promise<MemoryOverview>,
    setGlobalAutoWrite: (enabled: boolean) =>
      ipcRenderer.invoke('memory:global:auto-write', enabled) as Promise<MemoryOverview>,
    updateGlobalCandidate: (input: GlobalMemoryCandidateUpdateInput) =>
      ipcRenderer.invoke('memory:global:candidate:update', input) as Promise<MemoryOverview>,
    acceptGlobalCandidate: (id: string, options?: ProjectMemoryAcceptOptions) =>
      ipcRenderer.invoke('memory:global:candidate:accept', id, options ?? {}) as Promise<MemoryOverview>,
    dismissGlobalCandidate: (id: string) =>
      ipcRenderer.invoke('memory:global:candidate:dismiss', id) as Promise<MemoryOverview>,
    record: (input: ActivityInput) => ipcRenderer.invoke('memory:record', input) as Promise<void>,
    onChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, overview: MemoryOverview): void => {
        callback(overview)
      }
      ipcRenderer.on('memory:changed', listener)
      return () => ipcRenderer.removeListener('memory:changed', listener)
    },
  },
  ssh: {
    listServers: () => ipcRenderer.invoke('ssh:list-servers') as Promise<SshServer[]>,
    saveServer: (input: SshServerInput) => ipcRenderer.invoke('ssh:save-server', input) as Promise<SshServer>,
    testServer: (input: SshServerInput) =>
      ipcRenderer.invoke('ssh:test-server', input) as Promise<SshTestResult>,
    deleteServer: (id: string) => ipcRenderer.invoke('ssh:delete-server', id) as Promise<void>,
    resetHostKey: (id: string) => ipcRenderer.invoke('ssh:reset-host-key', id) as Promise<SshServer>,
    pickKey: () => ipcRenderer.invoke('ssh:pick-key') as Promise<string | null>,
    connect: (serverId: string, confirmedFingerprint?: string) =>
      ipcRenderer.invoke('ssh:connect', serverId, confirmedFingerprint) as Promise<SshConnectResult>,
    disconnect: (sessionId: string) => ipcRenderer.invoke('ssh:disconnect', sessionId) as Promise<void>,
    startTerminal: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('ssh:terminal-start', sessionId, cols, rows) as Promise<void>,
    terminalInput: (sessionId: string, data: string) => ipcRenderer.send('ssh:terminal-input', sessionId, data),
    terminalResize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.send('ssh:terminal-resize', sessionId, cols, rows),
    closeTerminal: (sessionId: string) => ipcRenderer.send('ssh:terminal-close', sessionId),
    onTerminalData: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { sessionId: string; data: string }): void => {
        callback(payload)
      }
      ipcRenderer.on('ssh:terminal-data', listener)
      return () => ipcRenderer.removeListener('ssh:terminal-data', listener)
    },
    onTerminalClosed: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { sessionId: string; reason?: string },
      ): void => {
        callback(payload)
      }
      ipcRenderer.on('ssh:terminal-closed', listener)
      return () => ipcRenderer.removeListener('ssh:terminal-closed', listener)
    },
    onSessionClosed: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: { sessionId: string }): void => {
        callback(payload)
      }
      ipcRenderer.on('ssh:session-closed', listener)
      return () => ipcRenderer.removeListener('ssh:session-closed', listener)
    },
    listDir: (sessionId: string, path: string) =>
      ipcRenderer.invoke('ssh:sftp-list', sessionId, path) as Promise<SshEntry[]>,
    mkdir: (sessionId: string, path: string) => ipcRenderer.invoke('ssh:sftp-mkdir', sessionId, path) as Promise<void>,
    remove: (sessionId: string, path: string, dir: boolean) =>
      ipcRenderer.invoke('ssh:sftp-remove', sessionId, path, dir) as Promise<void>,
    rename: (sessionId: string, from: string, to: string) =>
      ipcRenderer.invoke('ssh:sftp-rename', sessionId, from, to) as Promise<void>,
    pickFiles: () => ipcRenderer.invoke('ssh:pick-files') as Promise<string[]>,
    upload: (sessionId: string, localPaths: string[], remoteDir: string, overwrite?: boolean) =>
      ipcRenderer.invoke('ssh:sftp-upload', sessionId, localPaths, remoteDir, overwrite === true) as Promise<SshUploadResult>,
    onUploadProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: SshUploadProgress): void => {
        callback(payload)
      }
      ipcRenderer.on('ssh:upload-progress', listener)
      return () => ipcRenderer.removeListener('ssh:upload-progress', listener)
    },
  },
  localTerminal: {
    create: (input: LocalTerminalCreateInput) =>
      ipcRenderer.invoke('local-terminal:create', input) as Promise<LocalTerminalSession>,
    write: (id: string, data: string) => ipcRenderer.send('local-terminal:write', { id, data }),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.send('local-terminal:resize', { id, cols, rows }),
    close: (id: string) => ipcRenderer.send('local-terminal:close', { id }),
    onData: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { id: string; data: string },
      ): void => {
        callback(payload)
      }
      ipcRenderer.on('terminal:data', listener)
      return () => ipcRenderer.removeListener('terminal:data', listener)
    },
    onExit: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: { id: string; exitCode: number; signal?: number },
      ): void => {
        callback(payload)
      }
      ipcRenderer.on('terminal:exit', listener)
      return () => ipcRenderer.removeListener('terminal:exit', listener)
    },
  },
}

contextBridge.exposeInMainWorld('personWorkbench', api)
