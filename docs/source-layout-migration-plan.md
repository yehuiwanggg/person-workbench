# 源码目录归类与迁移清单

## 目标与范围

按功能归拢同一进程内的实现，同时保留 Electron 主进程、预加载层、渲染层和 DSH 插件的边界。第一轮只移动源文件并更新导入、样式引用和测试路径。等目录稳定后，再单独评估应用壳和开发工作台的状态归属。

盘点以提交 `25b9327` 和当时的工作区为基准。下表记录首轮迁移的目录归属，文件列沿用迁移前的文件名。已有 SFTP 修复随 SSH 模块迁移，相关测试仍位于 `test/ssh.test.ts`。

## 功能归属

界面目标路径以 `src/renderer/src/` 为起点，主进程目标路径以 `src/main/` 为起点。

| 功能 | 主进程目标与现有文件 | 界面目标与现有文件 | 核对事项 |
| --- | --- | --- | --- |
| SSH / SFTP | `ssh/` 收纳 `ssh.ts`、`ssh-ipc.ts`、`sftp-upload.ts` | `features/ssh/` 收纳 `SshPanel.tsx`、`ssh.css` | `PublishPanel` 引用 SSH 面板。保留 IPC 名称、首次指纹确认、指纹变更拒绝、`safeStorage` 和原子覆盖行为。 |
| 本地终端 | `terminal/` 收纳 `local-terminal.ts`、`local-terminal-ipc.ts` | `features/terminal/` 收纳 `LocalTerminalPanel.tsx`、`useLocalTerminals.ts` | 本地 PTY 与 SSH 终端各自归属。`useLocalTerminals` 当前引用开发工作台的路径工具，首轮沿用现有依赖。 |
| 文件树、搜索与文件编辑 | `files/` 收纳 `files.ts`、`file-path.ts`、`file-sniff.ts`、`text-file.ts`、`text-index.ts`、`tree-watch.ts` | `features/dev-workbench/files/` 收纳 `TreeRow`、`ContextMenu`、`FilePreview`、`HexPreview`、`LargeTextPreview`、`MarkdownPreview`、`useWorkbenchFiles`、`useWorkbenchTree`、`useWorkbenchSearch` | 文件树写入走 `files:*` IPC。保留真实路径校验、工作区根目录保护和回收站行为。插件仍承担目录查询。 |
| Git | 沿用开发工作台 Host 适配 | `features/git/` 收纳 `GitDialog`、`GitHistory`、`GitLibrary`、`MergeEditor`、`source-control.css` | 提交走 `/git/source-control`，推送和拉取走 `/git/action`。保留打开弹窗前的 Git 检测。 |
| 设计工作台 | `design/` 收纳 `design-export.ts` | `features/design/` 收纳 `DesignPane`、`DesignAssetList`、`DesignFocusView`、`DesignShareCard`、`DesignSourceEditor`、`DesignZoomBar`、`use-design-camera.ts`、`design.css` | 分享、原型服务和素材处理继续由插件承载。 |
| 会话中心与项目记忆 | `workbench/` 收纳 `workbench.ts`、`project-memory.ts` | `features/sessions/` 收纳 `SessionCenter`、`SessionList`、`SessionTree`、`session-archive.ts`、`session-center-model.ts`、`session.css`。 `features/memory/` 收纳 `MemoryPane`、`MemoryGraph3D`、`memory-graph.ts`、`memory.css` | `WorkbenchMemoryService` 还负责工作台活动和项目关联，首轮整体迁移。保留星图动态加载、存储路径和现有数据格式。 |
| 网页预览 | `preview/` 收纳 `preview-window.ts`、`preview-control.ts` | `features/preview/` 收纳 `EmbeddedPreview`、`PreviewModal`、`WorkbenchPreviewBody`、`useWorkbenchPreview` 与 `preview*.css` | 验证 webview 独立分区、回环地址校验、弹窗导航和设备模拟。文件预览归文件模块。 |
| 环境与 Java 热更新 | `environment/` 收纳主进程 `environment.ts`。 `hot-reload/` 收纳 `hot-reload.ts`、`hot-reload-ipc.ts` | `features/environment/` 收纳 `EnvironmentDialog`、`env.css` | 纯函数保留在 `src/shared/environment.ts`。保留 Maven 隔离仓库要求、Host 环境变量注入以及临时编译目录。 |
| 开发工作台与 DSH | `dev-workbench/` 收纳 `dev-workbench.ts`、`dev-workbench-request.ts`、`open-path.ts`、`project-icon.ts`。 `dsh/` 收纳 `dsh-engine.ts`、`dsh-model-sync.ts` | `features/dev-workbench/` 收纳 `DevWorkbenchPane`、`WorkbenchSidebar`、`ProjectOverview`、`ProjectConfigDialog`、`ServiceStatusPanel`、`PublishPanel`、`CodeStream`、对应的运行和项目 hooks、`dev-workbench-ui.ts` | Host 请求适配与 DSH 生命周期各自归属。`dev-workbench-ui.ts` 有多个调用方，首次搬迁时保留现有导出。 |
| 设置、截图、通知与系统信息 | `settings/` 收纳 `settings.ts`。 `screenshot/` 收纳 `screenshot.ts`、`native-capture.ts`、`window-list.ts`。 `notifications/` 收纳 `notifications.ts`、`task-notifications.ts`。 `system/` 收纳 `system.ts`、`system-ipc.ts` | `features/settings/` 收纳 `SettingsDialog`、`settings.css`。 `features/screenshot/` 收纳 `ScreenshotOverlay`、`screenshot.css`。 `SystemBadge` 留在应用壳 | 验证截图覆盖窗、原生 helper 与便携版资源路径。 `network.ts` 首轮留在主进程根目录，后续按实际调用方归属。 |

## 入口、共享代码与样式

- 保留 `src/main/index.ts`、`src/preload/index.ts`、`src/renderer/index.html`、渲染入口 `main.tsx` 和 `App.tsx` 的位置。启动进度、日志、启动屏、顶栏与全局声明先留在应用壳。构建入口见 [electron.vite.config.ts](../electron.vite.config.ts)。
- 跨进程契约与现有共享纯函数继续放在 `src/shared/`。单文件的类型留在使用处。功能内部有多个调用者时，再在功能目录下集中公用类型。保留 `PersonWorkbenchApi` 和现有预加载桥接 API。
- 保留 [全局样式入口](../src/renderer/src/styles.css) 的加载顺序。专属 CSS 移动后更新原导入点。开发工作台的全局样式待界面归类完成后再核对选择器归属。
- 保留根 `test/` 与插件 `test/` 的组织方式，随迁移更新导入路径。扫描构建、便携版脚本、动态导入和运行时相对路径的引用。
- 插件首轮保留现有目录。后续如需整理，单独检查 Host HTTP 路由、事件载荷和 `person-workbench:open-session` 客户端桥。

## 迁移顺序

- [x] **SSH 试点。** 归类主进程实现、IPC、面板和样式，并更新测试导入。
- [x] **独立功能目录。** 归类本地终端、Git、设计、会话、记忆、设置和截图。
- [x] **开发工作台内部。** 归类文件、预览、环境、热更新、运行与发布相关文件。
- [x] **独立整理应用装配。** 第二至第七批按职责拆分布局、任务日志、会话、发布和目录加载，并分别验收。

## 验收清单

- 开工记录 `git status` 和全仓 lint 基线。上次审计发现全仓 lint 已有错误，每批对照基线检查新增问题。
- 每批跑类型检查、受影响的测试和构建。核对 IPC 名称、Host 路由、工作区会话映射、存储键和环境变量约定。涉及 CSS 的批次检查相应界面。
- 交付时运行 `npm run check`、`npm run doctor`。分别对插件 `index.js`、`lib/client.js` 执行 `node --check`，运行插件 `test/find.mjs`、`test/memory.test.mjs`、`test/reliability.test.mjs`、`test/session-status.test.mjs`。
- 启动 Electron，确认右侧 DSH 正常加载。切换两个已登记项目再切回，确认右侧分别加载对应的会话历史。记录每批实际验收结果与尚未覆盖的运行路径。

### 首轮验收记录

- `npm run check` 通过，包含 288 项测试、原生截图测试和构建。插件入口语法检查通过，四个指定插件测试文件共 26 项通过。
- Windows 上启动迁移后的构建，验证 `person-workbench → ai-word → person-workbench` 时右侧 DSH 会话正确切换。
- 全仓 lint 与迁移前基线一致，仍有 43 个错误和 7 个警告。`npm run doctor` 在启动前提示一条已退出的旧引擎记录，随后实际启动正常。
- 本轮未连接真实 SFTP 服务器、执行生产部署或构建便携安装产物。

### 第二批验收记录

- 应用壳的对话宽度、发布区比例、分隔条事件与布局持久化归入 `useShellLayout`。开发工作台的日志高度、折叠状态与拖动归入 `useLogDrawer`。终端入口通过日志抽屉提供的操作自动展开抽屉。
- `npm run check` 通过，288 项测试全部通过。插件语法检查与四个指定测试文件通过，本批四个 React 文件的 lint 通过。
- Windows 真机验证两条壳层分隔条可拖动，日志抽屉可拖动、折叠和展开。两项目来回切换时，DSH 会话加载正确。
- 会话路由、工作区选择、任务日志和发布流程仍由原有模块协调。后续职责拆分应分别验收。

### 第三批验收记录

- `useBuildLogs` 负责按当前项目筛选普通构建和 Maven 任务，并在新任务首次出现时切到对应日志页签。所选 Maven 任务只在本项目内生效。
- `useWorkbenchLogs` 负责拉取并缓存服务运行日志。`useLogFollow` 负责当前日志的滚动跟随，用户向上翻阅时暂停跟随。
- `npm run check` 通过，290 项测试全部通过，新增两项日志归属回归测试。插件语法、指定插件测试和本批文件 lint 均通过。
- Windows 真机验证运行与构建日志页签、DSH 加载和双向项目切换。Maven 任务归属通过自动测试验证，本批未在真实 Maven 项目中执行任务。

### 第四批验收记录

- `useWorkspaceSelection` 负责工作区下拉、文件夹选择、外部切换请求和未保存文件确认。`useWorkspaceSession` 负责开发工作台激活时的会话复用与自动关联。目录注册、树加载和扫描仍由开发面板编排。
- 应用壳与开发面板共用原有 v2 项目会话映射。快速切回同一工作区时复用尚未完成的关联请求。异步自动关联完成时重新核对用户已选的会话。
- `npm run check` 通过，292 项测试全部通过。新增测试覆盖快速切回时的请求复用、不同引擎端口隔离与失败重试。指定插件测试及本批文件 lint 通过。
- Windows 真机验证应用启动、工作区列表，以及 `person-workbench → ai-word → person-workbench` 时既有 DSH 会话正确恢复。本批未在界面故意制造网络竞态或未保存草稿。

### 第五批验收记录

- `useBuildActions` 集中处理普通构建与 Maven 命令，`useProjectDeployment` 管理跳过构建、当前项目的上次部署与部署请求。启动、停止、项目配置留在 `useProjectRunActions`。
- `useWorkbenchActionRunner` 统一管理请求期间的忙碌状态、结果通知与状态刷新。构建、Maven 和部署沿用原 Host 路由及环境解析。部署由服务器区的按钮触发。
- `npm run check` 通过，292 项测试全部通过。指定插件检查、本批文件 lint 和差异空白检查通过。
- Windows 真机验证应用启动、服务器区显示和双向项目切换时的 DSH 会话恢复。本批未从界面执行 Maven 或远端部署。

### 第六批验收记录

- `useWorkbenchSessions` 负责工作台切换、历史会话跳转、新建会话、设计信号与会话完成提示。 `App.tsx` 负责界面装配、webview 生命周期和会话事件发送。
- 迁移前后的协调逻辑逐段比对一致。继续沿用项目会话映射、工作台偏好和 `person-workbench:open-session` 事件。
- `npm run check` 通过，292 项测试全部通过。指定插件检查、本批文件 lint 和差异空白检查通过。
- Windows 真机验证从会话中心打开另一个项目的既有会话，左侧目录与右侧历史同步切换。验证开发与设计工作台复用当前项目会话，并恢复原工作区。本批未新建会话，未复测记忆工作台。

### 第七批与整体验收记录

- `useWorkspaceLoading` 负责恢复工作区、登记目录、加载文件树与扫描项目，也处理手动刷新和深层目录探测。工作区切换后丢弃旧目录的异步结果。运行目标恢复继续优先保留有效的当前目标和已打开的标签。
- `npm run check` 通过，共 294 项测试，新增两项运行目标恢复测试。指定插件测试 26 项和入口语法检查均通过。本批文件 lint 通过。全仓 lint 仍是迁移前的 43 个错误和 7 个警告。
- 使用独立 Electron 数据目录和临时 DSH 实例，真机验证首次加载、目录刷新、重新扫描、文件夹选择和双向切换。文件树、项目卡与 DSH 中的目录标记对应当前目录。验收后关闭独立实例并清理测试数据。
- 当前范围的目录归类和主要职责拆分已完成。远端部署、真实 SFTP 和便携版打包仍未纳入本轮真机验收。
