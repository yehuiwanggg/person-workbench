# 视频制作工作台 · 架构调研与集成设计

> 交付文件：`design/video-workbench/architecture-notes.md`（只读源码调研，未修改任何源码）。
> 调研基准：`person-workbench` v1.0.0（2026-12-15 定版，`docs/开发交接-2026-12-07.md:7-13`）；原型蓝本：`design/video-workbench-prototype/`（`01-workflow.html` 工作流编辑、`02-storyboard.html` 分镜板、`03-timeline.html` 成片与导出、`04-templates.html` 模板与任务，以及 `tokens.css`/`studio.css`/`proto.js`）。

---

## 0. 结论速览（TL;DR）

1. **新工作台接入点**：左侧标签是**静态注册**（`src/shared/workbench.ts:8,23` + `src/renderer/src/App.tsx:556-644`），不是动态路由。新增 `video` 只需改 `WorkbenchId`/`WORKBENCHES`、`useWorkbenchSessions.switchWorkbench`（`src/renderer/src/shell/useWorkbenchSessions.ts:156`）、`App.tsx` 的 tab 与 pane 渲染，外加一个 feature 目录 `src/renderer/src/features/video/`。设计/记忆/资源三个现有工作台分别给出了「绑定项目目录 + 独立静态服务 + 版本快照」「userData 项目/全局存储 + 候选抽取 + 注入 DSH」「独立层 + 连接列表 + 子进程托管 + safeStorage」三种模板。
2. **能力承载分工**：**主进程**管密钥、外部 API、长任务队列、FFmpeg 子进程、文件写与窗口/通知；**插件 `plugins/dsh-dev-workbench`** 管 Host API 路由、DSH 工具、系统提示段与技能（Agent 面）；**渲染层**只做 UI 与调用 preload，经 `devwb:request` 代理访问插件，经 `person-workbench:open-session` 桥切 DSH 会话。
3. **视频工作流引擎建议**：**主进程持久化任务队列（`VideoTaskQueue`）+ 统一 Provider 抽象**为主，DSH Agent 作为创意/编排层（通过工具读写工作流/分镜、提交生成、查询任务、触发导出），ComfyUI 等本地能力作为 Provider 实现。理由：生成/渲染分钟级、需断点/取消/重试/进度，不能绑定 DSH 会话生命周期，也不能把密钥交给 Agent 或渲染层。
4. **渲染导出建议**：MVP 用 **FFmpeg 直出**（项目当前无 ffmpeg，需引入：内置 `resources/ffmpeg` 或检测系统 + 用户指定，参考 `resources/sql-studio` 与 Git 检测模式）；P1 可选 Remotion 做模板化动效，不把 Remotion 作为唯一导出路径；Shotstack 仅作可选云端 Provider。
5. **密钥与设置**：LLM Provider 与 API Key 归 DSH 自己（`~/.dsh/profiles/desktop` → `DshModelSync` 同步到 `userData/dsh/profiles/web`，`src/main/dsh/dsh-model-sync.ts:54-109`），壳设置弹窗只有通知/视图/快捷键/手机 4 个 tab（`src/renderer/src/features/settings/SettingsDialog.tsx:26`），**没有**第三方 API Key 设置页。视频生成 API 密钥应新增独立存储：`userData/video/credentials.json`（safeStorage 加密，参考 `mobile-remote/store.ts:33-34,163-166`），只主进程解密，渲染层只拿 `hasKey`/掩码。
6. **手机 App**：`workbench-app` 只有会话/项目/工作台绑定/我的 4 个 tab（`src/types/navigation.ts:2`），无左侧工作台映射；**MVP 不暴露视频工作台**，P1 可只读暴露「任务状态 + 成片预览/分享」（网关加只读路由 + App 一个页面，约 1–2 人日）。
7. **MVP 范围**：单机可用闭环 = 视频 tab + 工作流/分镜/时间线三屏 + 素材导入 + 1 个真实视频 Provider（可灵/即梦二选一）+ Mock Provider + 任务队列 + FFmpeg 导出 + 最小 Agent 工具集 + prompt/skill + 空/加载/错误三态。

---

## 1. 现状总览

| 层 | 位置 | 职责 |
|---|---|---|
| 桌面壳主进程 | `src/main/`（`index.ts` 695 行；20 个子目录：`design/dev-workbench/development-record/dsh/environment/files/hot-reload/mobile-remote/notifications/preview/remote-gateway/remote-tunnel/resources/screenshot/settings/ssh/system/terminal/workbench`） | 窗口、DSH 引擎生命周期、所有 IPC、子进程/PTY、safeStorage、预览、SSH、资源、记忆、手机远程 |
| preload | `src/preload/index.ts`（558 行） | `contextBridge.exposeInMainWorld('personWorkbench', api)`（`:558`），按域暴露 `PersonWorkbenchApi`（`src/shared/types.ts:55-79`） |
| 渲染层 | `src/renderer/src/`（`App.tsx` 754 行；`features/` 13 个目录；`shell/` 2 个 hook；`styles/` 6 个 css） | 左侧原生工作台 + 右侧 `<webview>` 嵌官方 DSH Web UI |
| DSH 插件 | `plugins/dsh-dev-workbench`（`index.js` 467 行，`lib/`、`skills/`） | Host API `/dsh-dev-workbench/*`、工具 `design_open`/`workbench_run`/`workbench_preview`、systemPrompt 段、skills、最小 client 会话桥 |
| 共享类型/纯函数 | `src/shared/`（33 个文件） | IPC 类型、`environment.ts` 纯函数、`layout.ts`、`workbench.ts` 等 |
| 手机端 | 独立仓库 `D:\project\workbench-app`（uni-app） | 会话/项目/工作台绑定/我的；经控制面 relay → 桌面 `dsh-remote-gateway` |
| 原型 | `design/video-workbench-prototype/`（4 屏 + `tokens.css`/`studio.css`/`proto.js`） | 视频工作台 UI 蓝本，暖绿灰设计变量与现有工作台同源 |

关键约定（`AGENTS.md`）：不 fork DSH Web UI；壳保持薄；左栏选中目录通过插件 `/session` 自动登记 workspace；DSH 侧不再加工作台视图/侧栏；`src/renderer` 走 Vite HMR，`src/main`/`src/preload` 由 electron-vite 重启，DSH 引擎/插件改动需重启 DSH；工具链/仓库/项目覆盖显式选择；SSH/SFTP 密码与私钥口令走 safeStorage；文件树写操作只走 `files:*` IPC。

---

## 2. 问题 1：左侧工作台导航/标签注册与切换

### 2.1 注册与切换机制（真实实现）

| 关注点 | 位置 | 说明 |
|---|---|---|
| 工作台 ID 与定义 | `src/shared/workbench.ts:8` `WorkbenchId = 'dev' \| 'design' \| 'memory'`；`:23` `WORKBENCHES`（`WorkbenchDefinition[]`）；`:47` `DEFAULT_WORKBENCH = 'dev'`；`:49` `isWorkbenchId`；`:382-385` `WorkbenchApi.ensureWorkspace(id: 'design' \| 'memory')` | 无路由库；标签由静态数组渲染 |
| 标签按钮 | `src/renderer/src/App.tsx:556-583` | `WORKBENCHES.map` 渲染 `workbench-tab`（`:561-574`，`aria-selected`、`is-active`、切换中 `workbench-tab-dot`）；「资源」是单独按钮 `resourcesOpen`（`:580-583`） |
| 独立层「资源」 | `src/renderer/src/App.tsx:110-111`（注释明确：资源页不依赖 DSH，单独一层页面状态，不塞进 `WORKBENCHES` 避免影响会话路由）；`:614` `{resourcesOpen ? <ResourcesPage /> : null}`；`:618` 资源页打开时隐藏开发 pane | 不参与会话路由，右侧保持当前 DSH 会话 |
| 面板渲染 | `App.tsx:620-644`：`DevWorkbenchPane` 始终挂载（`active` 控制）；`:633` `activeWorkbench === 'memory'` → `<MemoryPane projectRoot={devRoot} sessionId={devSessionId}/>`；`:636-644` `design` → `<DesignPane active onHandoff={handoffToChat}/>`；`:646` 右栏 `pane-right`（`is-chat-only` 非 dev 时） | 记忆/设计按需挂载；开发工作台保留滚动/文件标签状态 |
| 切换逻辑 | `src/renderer/src/shell/useWorkbenchSessions.ts:156-239` `switchWorkbench(id)` | dev：切项目目录/复用会话；design/memory：`ensureDesignSession`（`:98-134`，向插件 `POST /session {path}`，复用项目会话）或 `window.personWorkbench.workbench.ensureWorkspace(id)`（`:217`，返回 `userData/workbenches/<id>`）→ `POST /session {path}`（`:219`）→ `sendOpenSession` |
| 会话打开桥 | `App.tsx:187-219` `sendOpenSession`：`webview.executeJavaScript` 写入 `window.__personWorkbenchLastSession` 并 `dispatchEvent(new CustomEvent('person-workbench:open-session',{detail:{sessionId}}))`；webview 未 ready 时挂起重试（`:196-210`） | 与 `plugins/dsh-dev-workbench/lib/client.js:69` 对应 |
| 持久化 | `useWorkbenchSessions.ts:18` `WORKBENCH_STORAGE_KEY='person-workbench.workbench.v1'`；`:19` `WORKBENCH_SESSIONS_KEY='person-workbench.workbench-sessions.v1'`；`:445` 写当前工作台；`:310-330` `openHistorySession`；`:401-441` `createHistorySession`（顶栏新建会话共用） | 纯 localStorage，无服务端 |
| 布局持久化 | `src/renderer/src/shell/useShellLayout.ts:24`；`src/shared/layout.ts:8-9` `LAYOUT_STORAGE_KEY='person-workbench.layout.v1'`；`:11-21` 宽度/比例约束 | `chatWidth`/`devSideWidth`/`publishRatio` |
| 任务红点 | `useWorkbenchSessions.ts:343,367` `taskDots`（订阅 `task:turn-end`） | 按工作台标未读 |
| 设计信号 | `useWorkbenchSessions.ts:374` `window.personWorkbench.design.onSignal(...)`：Agent 调 `design_open` 后壳自动切到设计 tab | 视频工作台可复用同模式 |
| 文件/代码拆分 | `src/renderer/src/features/*`（`design/` 10 文件、`dev-workbench/` 31 文件、`memory/` 4、`resources/` 16、`settings/` 5、`preview/` 8、`sessions/` 5、`git/` 5、`ssh/`、`terminal/`、`development-record/` 9、`environment/`、`screenshot/`） | 业务按 feature 目录组织 |

### 2.2 三个工作台模板

**设计工作台（最接近视频工作台：项目内数据 + 画布 + 版本 + 导出）**
- 入口：`src/renderer/src/features/design/DesignPane.tsx`（1429 行，`export function DesignPane` `:166`）。
- 数据绑定：项目根 `design/` 目录；`DesignPane` 调 `window.personWorkbench.design.*`（`src/preload/index.ts:400`），主进程 `src/main/design/`（`design-export.ts` 等）代理到插件 `/dsh-dev-workbench/design/*`。
- Host API：`plugins/dsh-dev-workbench/lib/routes/design.js:25-167`（`state` `:37`、`theme` `:61`、`open` `:71`、`snapshot` `:77`、`versions` `:83`、`restore` `:88`、`new` `:98`、`upload` `:106`、`trash` `:112`、`file` `:120`、`save` `:133`、`share` `:139`、`share/file` `:155`）；方法实现在 `lib/workbench/design.js`（`ensureDesignServer`/`designSnapshot`/`designVersionList` 等）。
- 静态服务：`lib/design/static-server.js` 独立随机端口（`DESIGN_KINDS`/`DESIGN_SIZES`/`DesignServer`/`injectPicker`/`readDesignVariables`/`DESIGN_THEMES=['minimal','tech','warm']`）；插件广播 SSE `{type:'design', action:'open', root, origin, reason:'tool', kind}`（`lib/design/tool.js:90-98`）。
- 导出：主进程 `src/main/design/design-export.ts:96-148` 用**隐藏 `BrowserWindow`** 打开设计页截图 PNG（`MAX_WIDTH=4096`、`MAX_PAGE_HEIGHT=12000`，`:12-13`；导出目录存 userData prefs，`:54,66`），IPC `design:export-image`（`src/main/index.ts:276`）。
- 类型：`src/shared/design.ts:3-29` `DesignKind`/`DesignTheme`/`DESIGN_KIND_SIZES`；`:32-65` `DesignFile`/`DesignVersion`/`DesignVariable`/`DesignAsset`；`:68` `DesignState`。
- 可复用点：项目目录绑定、`/design/*` 路由组织方式、SSE 信号切 tab、版本快照、隐藏窗/子进程导出、`onHandoff` 把选中内容送进聊天框（`App.tsx:518-539`）。

**记忆工作台（userData 存储 + 项目/全局两域 + Agent 注入）**
- 入口：`src/renderer/src/features/memory/MemoryPane.tsx`（1674 行，`export function MemoryPane`）；三栏：项目/全局列表+搜索+新增、时间线（记忆卡/候选确认/自动抽取开关/分页导出）、详情编辑；`MemoryGraph3D.tsx`（three）。
- 主进程：`src/main/workbench/workbench.ts:49` `WorkbenchMemoryService`；`:24-29` `ACTIVITY_VERSION=1`/`MAX_ACTIVITY=200`/`ACTIVITY_TTL_MS=45 天`；`:80-85` `activity.json`、`memory/projects`、`memory`（全局）；`:102` `getOverview`、`:122` `syncProjectContext`；`src/main/workbench/project-memory.ts` `ProjectMemoryStore`；`:92` `migrateToGlobal`。
- 独立工作区：`WorkbenchApi.ensureWorkspace(id)`（`src/shared/workbench.ts:384`）→ `userData/workbenches/<id>`；IPC `workbench:ensure-workspace`（`src/preload/index.ts:411`）。
- IPC：`memory:*`（`src/preload/index.ts:415-468`；`memory:overview`/`memory:project:*`/`memory:global:*`/`memory:record` + `memory:changed` 事件）。
- 注入 DSH：`plugins/dsh-dev-workbench/lib/routes/memory.js`（`/memory/context` `:8`、`/memory/search` `:13`、`/memory/extract` `:26`）；插件 `events.js`/`memory-api.js` 在每轮注入相关记忆（`selectMemoryContext`/`formatMemoryContext`）；主进程 turn-end 后 `maybeAutoExtract` 节流抽取（`main/index.ts:342-366`）。
- 可复用点：userData 目录布局、候选/确认流、项目↔全局作用域、自动抽取与 DSH 注入模式、`node:sqlite` 或 JSON 存储。

**资源页（独立层 + 列表/多视图 + 子进程 + safeStorage）**
- 入口：`src/renderer/src/features/resources/ResourcesPage.tsx:26`（335 行）；`resources-page` 左 `ConnectionTree` + 右 `DatabaseWorkspace`（sql-studio webview / Redis 浏览器 / 空态 `res-empty` `:200`）；`ConnectionDialog`/`TablePane`/`QueryPane`/`useResources.ts`。
- 主进程：`src/main/resources/sql-studio.ts:282` `SqlStudioManager`；`:294-295` `userData/resources/connections.json`；`:405-414` 密码 `safeStorage` 加解密；`:119-134` 查找 `resources/sql-studio/<platform>/sql-studio(.exe)`（缺失提示 `npm run fetch:sql-studio`）；`:1066-1142` `registerResourcesIpc` 注册 `resources:*` 全部通道；Redis 走 `ioredis`（`package.json`）。
- 类型：`src/shared/resources.ts`（`ResourceConnection`、`ResourcesApi`）；`src/shared/redis.ts`。
- 可复用点：连接/配置列表 + 右侧多视图布局、子进程启停/日志/探活、safeStorage 加密字段、`resources:*` 通道命名、独立层不占会话路由（视频工作台若只做工具页可照此；需要 Agent 协作则走 tab 模式）。

### 2.3 样式系统 / 设计变量 / 组件库

- **无独立组件库/Storybook**；基础组件散落在 feature 内（如 `features/preview/EmbeddedPreview.tsx`、`features/design/DesignZoomBar.tsx`、`features/settings/*`），通用按钮/表单在 `src/renderer/src/styles/base.css` 定义（`:1` `:root` 颜色/字体；按钮 `height:28px`/`border-radius:6px`/hover 半透明叠层约定 `:28-40`）。
- **全局变量**：`styles/base.css:1`（`color-scheme: light`、`#f6f7f6`/`#1f2321`）；各 feature 自带 css 局部变量（如 `features/git/source-control.css:2` `--line/--ink/--muted/--accent`）；布局类在 `styles/app.css`、`styles/workbench.css`、`styles/overview.css`、`styles/resources*.css`。
- **视频原型变量**：`design/video-workbench-prototype/tokens.css` 已定义完整一套（暖绿灰）：`--bg #f4f6f3`、`--surface #ffffff`、`--surface-2/3/4`、`--text #1c211e`、`--muted #66726b`、`--line #dfe5df`、`--primary #2f5d50`、`--primary-hover #275045`、`--primary-weak #e6efe9`、`--accent #c8763f`、`--ok #3c7a5b`、`--warn #a9761a`、`--err #b4453a`、深色播放器 `--ink #121714`/`--ink-2`/`--ink-3`/`--on-ink`/`--on-ink-muted`/`--on-ink-line`、圆角 `--r-sm/md/lg/pill`、阴影 `--sh-1/2`、字号 `--fs-11..24`、间距 `--s-1..8`（4 的倍数）、骨架 `--topbar-h:50px`/`--right-w:340px`/`--inspector-w:276px`。
- **建议**：把 `tokens.css` 复制为 `src/renderer/src/features/video/video.css` 顶部并限定到 `.video-workbench { ... }` 作用域（避免全局 `:root` 覆盖）；沿用 `is-*` 状态类、禁止内联 style（原型 `DesignPane` 有少量动态宽高内联，新代码尽量走 CSS 变量）；支持 `prefers-reduced-motion`。

### 2.4 新工作台标签的两种接法（推荐 A）

- **A. 会话绑定 tab（推荐，视频工作台需要 Agent 协作）**：`WorkbenchId` 加 `'video'`；`WORKBENCHES` 追加条目；`switchWorkbench` 加 `video` 分支：复用当前项目会话（`ensureDesignSession` 同款 `POST /session {path}`）或独立工作区 `ensureWorkspace('video')`；`App.tsx` 在 `:636-644` 加 `<VideoWorkbenchPane projectRoot={devRoot} sessionId={devSessionId} active={activeWorkbench==='video'} onHandoff={handoffToChat}/>`；`handoffToChat` 用于「把选中镜头/提示词交给 Agent」。
- **B. 独立层（`resourcesOpen` 模式，`App.tsx:110-111,614`）**：不进入 `WORKBENCHES`，不影响会话路由；适合纯工具型视频页，但拿不到当前项目/会话上下文，需要单独选项目。若选 B，可在 `WORKBENCHES` 仍加 `video` 作为「入口按钮」但复用 `resourcesOpen` 式状态；不推荐与现有 tab 状态机混用两套。

---

## 3. 问题 2：主进程与 preload 能力

### 3.1 域 → IPC → 服务文件 → 存储（可直接复用）

| 域 | IPC 通道（`src/preload/index.ts` 行） | 主进程/服务 | 存储/说明 |
|---|---|---|---|
| 启动/DSH | `boot:get-state`、`boot:progress`、`dsh:get-state`、`dsh:restart`、`dsh:state`（`:75-108`） | `src/main/boot.ts`、`src/main/dsh/dsh-engine.ts`（410 行） | `userData/dsh-engine.json`；DSH home=`userData/dsh`（便携 `data/dsh`） |
| 开发工作台代理 | `devwb:request`、`devwb:events:subscribe/unsubscribe`、`devwb:event`、`devwb:tree-watch`、`devwb:tree-changed`、`devwb:cancel-search`、`devwb:openPath/openFolder/pickFolder/projectIcon`（`:109-143`） | `src/main/dev-workbench/dev-workbench.ts:192` `registerDevWorkbenchIpc`；`:244` `devwb:request` 仅 GET/POST，`:260-267` 120s 超时 + `http://127.0.0.1:<port>/dsh-dev-workbench<route>`；`:293-319` 打开路径/目录/选目录/图标；SSE 事件转发 `:137` | 插件 `state.json`；`WorkbenchTreeWatcher`（`src/main/files/tree-watch.ts`） |
| 文件树/读写 | `files:create/mkdir/rename/trash/reveal/read/read-text/read-hex/write`（`:144-200`） | `src/main/files/files.ts:451` `registerFilesIpc`；`:80` `assertTrustedSender`；`:95-107` `rootOf` 取插件 `/state` 的 `projects[].path`；`:117` `existingInside` realpath 边界；`:165-187` 重命名/`shell.trashItem`；`:404-434` `writePreview` 临时文件+rename+`expectedVersion` 乐观锁（`:425`） | 只允许已登记项目根；根目录不能改名/删除；`.git` 保护（`:160`） |
| 环境/工具链 | `env:get-state/resolve/inspect/set-default/set-project/pick-toolchain/pick-folder`（`:164-180`） | `src/main/environment/environment.ts:239` `EnvironmentService`；`:512` `registerEnvironmentIpc`；`src/shared/environment.ts:6` `ToolchainKind='jdk'\|'maven'\|'node'\|'git'`；`:54-100` `EnvironmentProfile`/`ResolvedEnvironment`（含 `repoPath`）；`:9` `dshTempEnvironment`；`:28` `sanitizeGitEnvironment` | `userData/environment.json`（`SETTINGS_FILE`）；`env` 字段注入插件 `/server`、`/build`、`/maven`；Maven 无仓库时阻止启动（`:104` 注释） |
| 热更新 | `hot:inspect/start/stop/add-devtools/status` | `src/main/hot-reload/hot-reload.ts:63` `HotReloadService`（`:86-96` 仅 Spring Boot Maven；`:105` `addDevtools`；`:136` `start`） | 只走 DevTools 热重启；`target/.hot-reload-classes` |
| 终端 | `local-terminal:create/write/resize/close` + `terminal:data`/`terminal:exit`（`:528-555`） | `src/main/terminal/local-terminal.ts:4` `node-pty`；`:24-33` `shellSpec`（Windows PowerShell）；`:55` `LocalTerminalService`；`:35-46` 清理 `ELECTRON_RUN_AS_NODE`/`NODE_OPTIONS` | 用户交互 shell，不解析项目脚本 |
| 资源/sql-studio | `resources:list/save/test/remove/start/stop/databases/redis-*/pick-file/open-external/overview/tables/table/table-data/table-columns/query` + `resources:changed`（`:201-245`） | `src/main/resources/sql-studio.ts:282,1066` | `userData/resources/connections.json`；密码 safeStorage；sql-studio 二进制 `resources/sql-studio` |
| 预览 | `preview:external/set-embedded-device/register-guest/unregister-guest/open-result/backgrounds/close-background` + 事件 `preview:*`（`:246-304`） | `src/main/preview/preview-control.ts:30` `CONTROL_FILE='.person-workbench-preview.json'`、`:202` `PreviewManager`（CDP 操作 webview）、`:796` `PreviewControlService`（127.0.0.1 控制口 + `:826` token）；`preview-window.ts:13` `registerPreviewIpc` | `userData/preview-shots`；`workbench_preview` 工具读控制文件（`tool-preview.js:11,151-156`） |
| 设置/通知 | `settings:get/set-shortcut/reset-shortcuts/set-notifications/set-chat/test-notification/set-capture-mode/changed/open-requested`（`:305-329`）；`task:turn-end`（`:391`） | `src/main/settings/settings.ts` `SettingsService`；`src/main/notifications/notifications.ts:19` `NotificationSoundService`（`:138` `registerNotificationIpc`）；`main/index.ts:342-366` `TaskNotificationWatcher` 订阅 DSH SSE，turn end 发 `task:turn-end`、提示音、`workbenchService.maybeAutoExtract`、`design:signal` | `userData/settings.json`；`SOUND_FILES` 系统 wav |
| 设计 | `design:export-image`、`design:signal`（`:400-410`） | `src/main/design/design-export.ts:96-148`；`main/index.ts:276` | 导出目录 userData prefs；隐藏 BrowserWindow |
| 记忆/工作台 | `workbench:ensure-workspace`（`:411-414`）；`memory:*`（`:415-468`） | `src/main/workbench/workbench.ts:49,280` | `userData/memory`、`memory/projects`、`activity.json`、`workbenches/<id>` |
| SSH/SFTP | `ssh:list-servers/save-server/test-server/delete-server/reset-host-key/pick-key/connect/disconnect/terminal-*/sftp-*/pick-files/sftp-upload` + `upload-progress`（`:469-527`） | `src/main/ssh/ssh.ts:98` `SshService`（`:107` `ssh-servers.json`；`:272-297` host key 首次确认/指纹校验；`:670-676` safeStorage）；`ssh-ipc.ts` | 密码/私钥口令 safeStorage；上传手动动作 |
| 手机远程 | `mobile-remote:state/set-server-url/register/login/logout/register-workbench/remove-workbench/list-devices/revoke-device`；`remote-gateway:get-state/set-lan-enabled/rotate-token/set-public-url`（`:330-390`） | `src/main/mobile-remote/*`（`store.ts:51` `MobileRemoteStore`，`:57` `mobile-remote.json`，`:163-166` secrets 整体 safeStorage）；`src/main/remote-gateway/*` | 控制面默认地址 `DEFAULT_CONTROL_PLANE_URL` |
| 截图/剪贴板 | `shot:prewarm/start/ready/show/copy/save/close/notify-copied` + `shot:updated/windows/reset`；`clipboard:write/read` | `src/main/screenshot/screenshot.ts`（`ScreenshotService`，`main/index.ts:286-300`）；`main/index.ts:371-377` | 原生截图辅助进程 `native/screenshot-capture` |

补充：`src/main/development-record/store.ts:2,23-48` 使用 **`node:sqlite` `DatabaseSync`**（Electron 内置 Node 已支持），建表 `development_nodes`/`development_bindings`/`development_events`；`src/main/index.ts:177-188` 单实例锁、便携 `userData` 切换；`:515-528` `isAppNavigation` 主窗导航白名单；`:530-695` `createWindow`（`contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:true`）；`:666-685` `will-attach-webview` 强制最小权限，仅允许 DSH 引擎端口或 `PREVIEW_PARTITION` 回环地址；`electron.vite.config.ts:9-28` CSP（`img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*`、`frame-src` 回环；**无 `media-src`**，视频播放需补）。

### 3.2 IPC 命名与类型约定

- 命名：`<域>:<动作>`（kebab-case，如 `files:read-text`、`resources:redis-dbsize`、`devwb:tree-watch`、`ssh:sftp-upload`、`memory:project:add`、`local-terminal:create`）；事件通道同样带前缀（`devwb:event`、`preview:open-request`、`memory:changed`、`task:turn-end`、`design:signal`、`resources:changed`）。
- 方向：`invoke/handle` 用于请求-响应；`send/on` 用于高频/事件（终端输入、树监听、取消搜索）；事件订阅在 preload 返回退订函数（`ipcRenderer.on` + `removeListener`）。
- 类型：`src/shared/types.ts:55-79` `PersonWorkbenchApi` 汇总各域 API；每个域类型在 `src/shared/<domain>.ts`（`workbench.ts`、`design.ts`、`resources.ts`、`ssh.ts`、`environment.ts`、`settings.ts`、`mobile-remote.ts`、`remote-gateway.ts`、`preview.ts`、`terminal.ts`、`screenshot.ts`、`task.ts`、`hot-reload.ts`、`file-ops.ts`、`file-preview.ts`、`dev-workbench.ts`、`development-record.ts` 等）；主进程 handler 参数多写 `unknown` 并在 handler 内校验（如 `files.ts:95,142`）。
- 信任边界：`src/main/ipc-trust.ts` 与 `files.ts:80` `assertTrustedSender` 校验调用来自应用自己的页面；插件路由 `lib/router.js:30` 只答本机 loopback（`DSH_DEV_WORKBENCH_ALLOW_REMOTE=1` 例外）、`:36` 校验 Host；`lib/http.js` 限制 JSON body（`MAX_BODY_BYTES=256*1024`；设计上传 12MB、保存 2MB 单独放宽）。

### 3.3 新增一组 IPC 的步骤（以 `video:*` 为例）

1. **共享类型**：新增 `src/shared/video.ts`（领域类型 + `VideoApi`），并在 `src/shared/types.ts:55-79` 的 `PersonWorkbenchApi` 加 `video: VideoApi`。
2. **主进程服务**：`src/main/video/video-service.ts`（CRUD + 队列 + providers），`src/main/video/video-ipc.ts` 导出 `registerVideoIpc(service, getWindow)`；每个 handler 先校验 sender（参考 `files.ts:80` / `src/main/ipc-trust.ts`），参数按 `unknown` 解析校验；事件用 `webContents.send('video:event', payload)`（参考 `dev-workbench.ts:137`、`main/index.ts` 的 broadcast）。
3. **装配**：`src/main/index.ts` 在 `app.whenReady()`（`:211-410`）中 `new VideoService(app.getPath('userData'), ...)` + `registerVideoIpc(...)`，并在 `cleanupBeforeQuit`（`:148-169`）停队列/子进程；若需便携版额外资源，在 `preparePortableProfile`（`:63-130`）或 `scripts/build-portable.mjs` 增加。
4. **preload**：`src/preload/index.ts` 加 `video` 域（`invoke` + `on` 退订），保持 `<域>:<动作>` 命名。
5. **渲染层封装**：`src/renderer/src/features/video/api.ts` 包一层 `window.personWorkbench.video`，组件不直接摸 `window`。
6. **测试**：`test/video-*.test.mjs`（纯函数/队列状态机/provider mock/路径边界），接入 `scripts/run-tests.mjs`；跑 `npm run check`、`npm run doctor`、`node --check`（插件）。
7. **权限/安全**：密钥不出主进程；文件写走 realpath 边界 + 允许根（若复用 `files:*` 则无需新写接口；视频产物写项目 `video/` 时在主进程内校验项目根）；外部 URL 只允许白名单/用户配置的 provider baseUrl，禁止任意 SSRF（禁止 `file://`、内网地址除非用户显式选择本地模型）。
8. **文档/约定**：更新 `docs/开发交接-2026-12-07.md`、`AGENTS.md`（若新增硬约束）。

---

## 4. 问题 3：DSH 集成

### 4.1 左侧打开/切换 DSH 会话、创建会话、发送消息

- **切换**：`App.tsx:187-219` `sendOpenSession(sessionId)` → webview `executeJavaScript` 派发 `person-workbench:open-session`（并写 `window.__personWorkbenchLastSession` 兜底）→ `plugins/dsh-dev-workbench/lib/client.js:69` 监听 → `:59` `uiWorkspace.openSession(sessionId)`（**必须传字符串**，传 `{sessionId}` 会被当成 SubagentAddress，`:57-58` 注释）；`client.js:77-79` 在 apply 晚于事件时 500ms 补开；`client.js:34-36` 通过 `ctx.inject(['uiWorkspace'])` 获取服务，`:45-50` 回退 `ctx.get('uiWorkspace')`。
- **创建/复用会话**：`POST /dsh-dev-workbench/session {path, reuse?}`（`lib/routes/sessions.js:9-80`）：校验绝对路径目录 → `ctx.get('sessionController')`/`ctx.get('workspaceRegistry')` → `resolveByPath` 或 `create` → 默认 `reuse !== false` 时从 `sessions.list({})` 选同 `cwd`、非子代理、未归档的最近会话（`:51-73`）→ 否则 `sessions.create({ workspaceId })`（`:77`）。`POST /select`（`:89`）切当前会话 cwd。壳侧 `useWorkbenchSessions.ts:98-134,156-239,401-441` 调它并 `sendOpenSession`。
- **预设/模型/权限**：壳不改 DSH 预设；`openDshSettings()`（`App.tsx:358-397`）在 DSH webview 内查找并点击设置入口（`[role="dialog"][data-shortcut-modal="settings"]` 或文案匹配「通用设置/General」），找不到则向 DSH 发快捷键/事件（`settings:open-requested` 由主进程 `did-attach-webview` 转发，`main/index.ts:618-664`）。手机网关暴露 `/permission-presets`、`/sessions/:id/permission`、`/sessions/:id/model`（`plugins/dsh-remote-gateway/lib/router.js:433-457`），桌面侧未直接用。
- **发送消息**：官方 Web UI 输入框是唯一入口；壳用 `handoffToChat(text)`（`App.tsx:518-539`）向 Lexical 编辑器的 `[contenteditable]` 插入文本（`execCommand('insertText')`/剪贴板兜底），**不自动发送**，由用户确认。程序化发送仅出现在手机网关 `/sessions/:id/prompt`（`dsh-remote-gateway/lib/router.js:407`），桌面侧无 token 直连路径，不建议绕开 Web UI。

### 4.2 `plugins/dsh-dev-workbench` Host API 路由清单

统一前缀 `/dsh-dev-workbench`（`lib/workbench/common.js` `PREFIX`；`index.js:406-425` 注册 `webServer.register({kind:'prefix', path:PREFIX, handler})`）；分发在 `lib/router.js`（`:5-11` import 7 个 handler；`:23` 去前缀；`:30-36` loopback+Host 校验；`:45` files 优先；`:46` `GET /events` SSE；`:59` `GET /state`；其余在 `:61-579` 与各路由文件）。

| 分组 | 路由（方法） | 位置 | 说明 |
|---|---|---|---|
| 系统/只读状态 | `GET /state`、`GET /events`(SSE)、`GET /diag`、`GET /workspaces`、`GET /sessions`、`GET /context`、`GET /diff`、`GET /timeline`、`GET /user-messages`、`GET /transcript`、`GET /logs`、`GET /activity`、`GET /edit-flow`、`GET /snapshots`、`GET /development-record/{events,history,sessions}` | `router.js:46-579` | 壳 `devwb:request` 代理主要走这些；`/events` 推送活动/服务/设计/记忆等事件 |
| 会话 | `POST /session`、`POST /select` | `routes/sessions.js:9,89` | 见 4.1 |
| 工作区 | `POST /workspace {action:add\|update\|delete}`、`POST /project`（旧别名）、`POST /active` | `routes/workspace.js:6,19,32` | 项目注册表增删改/当前项目 |
| 运行/构建 | `POST /server {action:stopAll\|start\|stop\|test\|clear}`、`POST /service {action:start\|stop\|startAll\|stopAll\|infra}`、`POST /build`、`POST /maven {goal:clean\|install}`、`POST /snapshots`、`POST /notify`、`POST /mode` | `routes/server.js:9,21,29,36,46,50,85` | 进程由插件 `workbench/server.js` 托管（端口探活、日志、8s watchdog `index.js:143-169`）；`env` 字段按允许列表注入 |
| 设计 | `POST /design/{state,theme,open,snapshot,versions,restore,new,upload,trash,file,save,share,share/file}` | `routes/design.js:37-155` | 见 2.2 |
| Git | `POST /git/source-control`、`/git`（配置远端）、`/git/action`（push/pull） | `routes/git.js:8,9,16` | 直接执行，不经 DSH；提交/推送/拉取在 `GitDialog` |
| 只读文件 | `/scan`、`/inspect`、`/tree`、`/find`、`/grep`、`/search`、`/file`、`/fs` | `routes/files.js:14,30,38,61-63,93,134` | 只读；写走主进程 `files:*` |
| 记忆 | `/memory/context`、`/memory/search`、`/memory/extract` | `routes/memory.js:8,13,26` | 插件只中转，不落盘 |
| 工具（非 HTTP） | `design_open`、`workbench_run`、`workbench_preview` | `lib/design/tool.js:46-106`、`lib/workbench/tool-run.js:77-182`、`lib/workbench/tool-preview.js:151-326` | 注册在 `index.js:429-438` 的 `ctx.inject(['tools'])` |
| 提示/技能 | `WORKBENCH_SECTION_NAME='workbench:capabilities'`、`WORKBENCH_SECTION_ORDER=1700`、`capabilitySectionText`、`skillProvider` | `lib/workbench/prompt.js:13-15,60-102`；`index.js:443-466` | 常驻短清单 + `skills/workbench/SKILL.md` 完整说明书 |
| client 桥 | `person-workbench:open-session` 事件 → `uiWorkspace.openSession` | `lib/client.js:12-88`（`VERSION='0.36.0'` `:18`） | 仅会话切换，无 UI |

### 4.3 扩展方式（新增视频能力）

1. **Host API 路由**：新增 `plugins/dsh-dev-workbench/lib/routes/video.js` 导出 `handleVideoRoute({route, body, res, wb})`（模式同 `routes/design.js:25-35`：`if (!route.startsWith('/video/')) return false`）；在 `lib/router.js:5-11` import，并在 `:45` 之后（或 `:59` 之前）分发；**不新增 webServer prefix**（沿用回环+Host 校验，壳用同一个 `devwb:request` 代理）。
2. **工具**：新增 `plugins/dsh-dev-workbench/lib/video/tool.js` 导出 `registerVideoTool(ctx, wb)`（模式同 `registerDesignTool`），在 `index.js:429-438` 的 `ctx.inject(['tools'])` 中注册并 `inner.effect(() => disposer, ...)`；工具内部只做参数校验 + 调 `wb` 方法/写项目文件，不直接碰 Electron。
3. **提示与技能**：在 `lib/workbench/prompt.js:60-73` 的 `capabilitySectionText` 增加视频工作台一行（工具名、数据目录约定、何时调用），或新增独立 section（如 `video:capabilities`，order 1710）；在 `plugins/dsh-dev-workbench/skills/` 新增 `video/SKILL.md`（或扩展 `skills/workbench/SKILL.md`），通过 `skills.registerProvider` 暴露。
4. **信号**：`wb.broadcast({ type:'video', action:'open', projectRoot, workflowId, ... })`（参考 `design/tool.js:90-98`），壳订阅 `devwb:event` 后切到 `video` tab 并打开对应工作流/分镜；`design:signal` 已有同类实现（`useWorkbenchSessions.ts:374`）。
5. **与主进程协作（关键）**：插件运行在 DSH 进程，主进程运行在 Electron。壳→插件已有 `devwb:request`；插件/Agent→主进程推荐两种通道：
   - **文件交换（首选，简单可恢复）**：Agent/工具写 `<project>/video/workflows|storyboards/*.json` 与 `video/tasks/requests/*.json`；主进程 `VideoService` 用 `fs.watch`（参考 `WorkbenchTreeWatcher`）监听并入队，任务状态写回 `userData/video/tasks.json`（或项目 `.video/tasks.json`）供插件读快照返回给 Agent。
   - **loopback 控制口（需要同步查询时）**：主进程起 127.0.0.1 随机端口 + token 写 `.person-workbench-video.json`（模式同 `preview-control.ts:30,826` 与 `tool-preview.js:15-61`）；插件读控制文件调用 `POST /video/...`。
   - 不推荐把长任务放插件进程：DSH 重启/插件重载会中断任务与子进程。

### 4.4 能力边界：插件 vs 主进程 vs 渲染层

| 能力 | 放哪 | 理由 |
|---|---|---|
| 工作流/分镜/时间线 UI、拖拽、画布、播放器 | 渲染层 `features/video` | 交互与状态；不碰密钥/子进程 |
| 项目/工作流/分镜/素材/任务 CRUD 与持久化 | 主进程 `VideoService` | 单一写者，避免 Agent 与 UI 并发写冲突；路径边界与事务 |
| 外部视频 API 调用、轮询、下载产物 | 主进程 `providers/*` + 任务队列 | 密钥不出主进程；长任务需断点/重试/取消/限流 |
| FFmpeg 探测/转码/拼接/导出 | 主进程 `render/ffmpeg.ts` | 子进程与进度；便携版路径解析 |
| safeStorage 密钥、Provider 配置 | 主进程 `secrets.ts` | 唯一可信边界；渲染层只拿 `hasKey` |
| DSH 工具、系统提示、技能、Host API 路由、SSE 信号 | 插件 `dsh-dev-workbench` | 只有插件能拿到 `ctx.tools`/`systemPrompt`/`skills`/`sessionController`；Agent 的权威入口 |
| 会话切换、handoff 输入、任务红点 | 渲染层 + `client.js` 桥 | 现有唯一桥；不 fork DSH UI |
| 导出完成通知/提示音 | 主进程 `NotificationSoundService` + `TaskNotificationWatcher` 扩展 | 已有基础设施 |
| 手机只读概览（P1） | `dsh-remote-gateway` + App | 走现有网关/控制面链路 |

### 4.5 「不 fork DSH Web UI」下让 Agent 参与视频工作流

五个面，全部在官方 UI 之外：
1. **工具面**：`video_*` 工具（建议最小集）：
   - `video_project_state`（读当前项目视频目录/工作流/分镜/任务摘要）
   - `video_workflow_save`（写/改工作流 JSON，带版本号）
   - `video_storyboard_save`（写/改分镜：镜头文案、提示词、时长、引用素材）
   - `video_generate`（按镜头/步骤提交生成任务：provider/kind/prompt/refs/params）
   - `video_task_status`（查任务状态/进度/错误/产物路径）
   - `video_render`（提交时间线导出，返回 jobId；不阻塞等待，提示用 `video_task_status`）
   - `video_open`（打开视频工作台并定位到项目/分镜，广播 SSE 信号）
2. **提示面**：`capabilitySectionText` 短清单 + `skills/video/SKILL.md` 详细约定（数据目录、字段、何时用哪个工具、长任务要轮询、导出后告诉用户路径、不要自己 shell 跑 ffmpeg）。
3. **信号面**：`video_open`/任务完成 → SSE `{type:'video'}` → 壳切 tab/弹提示；完成事件也可写进 DSH 会话任务通知（复用 `TaskNotificationWatcher` 模式，turn-end 之外增加 `video:task-done`）。
4. **输入面**：分镜/镜头卡片「让 Agent 优化」→ `handoffToChat` 把结构化上下文（项目、工作流、镜头 JSON、目标）插入聊天框，用户确认发送；避免自动发送造成误操作。
5. **产物面**：Agent 写 `video/` 下 JSON 与引用素材，工作台文件监听/重新扫描刷新；成片由主进程渲染并登记为 Asset，Agent 只读路径。DSH 官方 UI 始终只承担聊天、会话、模型/权限设置。

---

## 5. 问题 4：模型 / 密钥 / 设置

### 5.1 LLM Provider 与 API Key 现状

- **配置位置**：桌面 DSH `~/.dsh/profiles/desktop/cordis.patch.yml`（`llm-pi-ai` adapter 的 `providers`）+ `.credentials.yaml`；`DshModelSync`（`src/main/dsh/dsh-model-sync.ts:8-11,54-109`）把 desktop 的 providers/credentials 同步到 `userData/dsh/profiles/web`：PATCH=`cordis.patch.yml`、CREDENTIALS=`.credentials.yaml`、密钥引用前缀 `PW_DESKTOP_MODEL_`（`:11`），`withFileLock` + `writeFileAtomic`（`:77,87-103`），`mode:0o600`（`:95,103,105`），并监听源目录 rename 事件（`:118,140`）。
- **壳的设置弹窗**：`src/renderer/src/features/settings/SettingsDialog.tsx:26` `type SettingsTab = 'notice' | 'view' | 'keys' | 'mobile'`；导航 `:256-285`（通知、视图、快捷键 keys、手机）；`mobile` tab 渲染 `RemoteGatewaySection`/`MobileRemoteSection`（`:469-470`）；**没有 LLM Provider / API Key 表单**。LLM 模型/密钥由 DSH 自己管理，壳只 `openDshSettings()`（`App.tsx:358-397`）打开 DSH 原生设置入口。
- **safeStorage 用法**（主进程 3 处，插件无）：`src/main/resources/sql-studio.ts:405-414`（`isEncryptionAvailable()` → `encryptString(password).toString('base64')` 落 `passwordCipher`；`decryptString(Buffer.from(cipher,'base64'))`）；`src/main/ssh/ssh.ts:670-676`（不可用时抛「当前系统不支持安全存储，不能保存密码」）；`src/main/mobile-remote/store.ts:33-34,85-96,163-166`（账号令牌/工作台私钥/密钥整体 `secrets` base64 落盘，读失败回空）。
- **资源页（sql-studio）**：`SqlStudioManager`（`userData/resources/connections.json`，`sql-studio.ts:295`）管理连接；密码 safeStorage；sql-studio 子进程启动/停止/日志/探活（`:523-629`）；Redis 直接 ioredis；`resources:*` IPC（`:1066-1142`）；`resources:changed` 推送快照。

### 5.2 第三方视频生成 API / 本地模型的密钥与配置建议

- **落盘位置**：
  - `userData/video/providers.json`：非密配置（`id`、`kind`、`label`、`baseUrl`、`model`、`enabled`、默认参数、额度/并发上限、`updatedAt`），不含密钥。
  - `userData/video/credentials.json`：`{ version: 1, secrets: '<base64(safeStorage.encryptString(JSON.stringify({ [providerId]: { apiKey?, secretKey?, token? } })))>' }`（或按 provider 分字段存密文）；写 0600、原子替换；读失败/不可用返回空并在 UI 标「未配置」。参考 `MobileRemoteStore`（`store.ts:33-34,163-166`）与 `SqlStudioManager`。
  - 可选环境变量兜底（只读）：`KELING_ACCESS_KEY`/`KELING_SECRET_KEY`、`JIMENG_ACCESS_KEY`/`JIMENG_SECRET_KEY`、`RUNWAY_API_KEY`、`COMFYUI_URL` 等；便携版用户可通过启动脚本/系统环境设置，不写入仓库。
- **访问边界**：只在主进程 `VideoProviderService` 内解密并调用；渲染层通过 `video:providers:list` 只拿 `{id, kind, label, baseUrl, model, enabled, hasKey}`；保存密钥走 `video:providers:set-key`（入参不落日志、不回显）；测试连接 `video:providers:test` 在主进程执行；错误信息脱敏（不打印 Authorization/密钥）。
- **UI 位置**：MVP 放**视频工作台内「服务商/设置」抽屉或弹窗**（`ProviderDialog`，与创作上下文同屏，不污染公共设置弹窗）；P1 再在 `SettingsDialog` 增加只读「视频服务」状态 tab（或新增 `video` tab 复用同一组件）。本地模型（ComfyUI/Ollama）：只存 `baseUrl` + 可选 token（同样 safeStorage）；模型/工作流文件路径与 ComfyUI 安装目录属于工具链配置，可扩展 `EnvironmentService` 的 `ToolchainKind`（`src/shared/environment.ts:6`）或由视频服务自管 `userData/video/local.json`；默认不自动下载。
- **不放进哪**：项目目录/仓库（防提交泄露）、`~/.dsh`（DSH 凭据只归 LLM）、记忆/活动/日志、`state.json`。

---

## 6. 问题 5：工具链与运行环境

### 6.1 版本与运行时

| 项 | 值 | 位置 |
|---|---|---|
| Electron | `43.4.0` | `package.json` devDependencies |
| 构建 | electron-vite `2.3.0`、Vite `5.4.21`、React `18.3.1`、TS `5.9.3`、`@vitejs/plugin-react 4.3.4` | `package.json`；`electron.vite.config.ts`（main/preload/renderer 入口；renderer 固定 `127.0.0.1:5173` strictPort；CSP 插件 `:9-28`） |
| 应用版本 | `1.0.0`（`private:true`，`main: ./out/main/index.js`） | `package.json` |
| Node | `engines.node >=22`；DSH 引擎要求 **Node ≥24.9**（`dsh-engine.ts` `resolveDshNode`：env `PERSON_WORKBENCH_DSH_NODE`/`NODE`/`DSH_NODE`、`resources/node/node.exe`、常见安装路径、`where node`）；便携版复制 `resources/node/node.exe` | `src/main/dsh/dsh-engine.ts`；`scripts/build-portable.mjs:104-113,179-181` |
| DSH | `@deepseek-ai/dsh 0.2.2-rc.5`、`@deepseek-ai/dsh-atomic-write 0.2.2-rc.5`；端口 3180 起尝试 20 个，45s 启动超时 | `package.json`；`dsh-engine.ts` |
| 关键依赖 | `node-pty 1.2.0-beta.15`、`ssh2`、`ioredis 6.1.1`、`@xterm/xterm`、`three`、`yaml`、`ws`、`qrcode`、`dompurify`、`marked`、`highlight.js` | `package.json` |
| 原生/资源 | `native/screenshot-capture`（PowerShell 构建）、`resources/sql-studio` | `package.json` scripts、`scripts/build-portable.mjs:151-156` |

### 6.2 ffmpeg

- **现状**：仓库、`package.json`、`resources/`（仅 `sql-studio`）均无 ffmpeg/ffprobe/Remotion/Shotstack/ComfyUI/可灵/即梦/Runway 引用；本机 PATH 也没有 `ffmpeg`（实测 `Get-Command ffmpeg` 无结果）。
- **引入建议**（三选一，推荐 ③）：
  1. **内置**：`scripts/fetch-ffmpeg.mjs` 下载静态构建到 `resources/ffmpeg/<platform>/{ffmpeg,ffprobe}`（仿 `scripts/fetch-sql-studio.mjs` 与 `resources/sql-studio`），`build-portable.mjs` 增加 stage；体积约 +80–150MB；需注意 LGPL/GPL 许可与分发合规（用 LGPL 构建或仅通过独立进程调用，随包附许可文本）。
  2. **系统检测**：仿 Git 检测（`src/main/environment/environment.ts:96-102`：`where git` + 常见安装路径）检测 `ffmpeg`/`ffprobe`；缺失时在视频工作台显示安装引导并允许用户指定路径（存 `userData/video/settings.json`）。
  3. **混合**：优先用户指定/内置 → 回退 PATH；`npm run doctor` 增加 ffmpeg/ffprobe 检测；`VideoRenderService` 启动时 `probeFfmpeg()` 缓存路径与版本，缺失时禁用导出并给明确原因（不要静默失败）。
- **调用方式**：`child_process.spawn`（不经 shell，参数数组防注入；Windows 路径用 `execFile`/spawn 直传，参考 `environment.ts:44` 注释）；进度从 `-progress pipe:1` 解析；取消用 kill 进程树；日志落 `userData/video/logs/<jobId>.log`（脱敏）。

### 6.3 本地文件存储位置

| 数据 | 路径 | 来源 |
|---|---|---|
| userData（开发态） | `%APPDATA%/person-workbench`（`app.getPath('userData')`） | Electron 默认 |
| userData（便携版） | `<exeDir>/data`（存在 `portable.flag` 时 `app.setPath('userData', portableData)`；`sessionData=<data>/session`） | `src/main/index.ts:39-43,185-187` |
| DSH home | `userData/dsh`（或 `PERSON_WORKBENCH_DSH_HOME`；便携 `data/dsh`） | `dsh-engine.ts`；`main/index.ts:63-130` |
| 记忆 | `userData/memory/global.json`、`userData/memory/projects/`、`userData/activity.json` | `workbench.ts:80-85`；交接文档 `:11` |
| 工作台独立目录 | `userData/workbenches/<id>`（design/memory） | `WorkbenchApi.ensureWorkspace` |
| 设置 | `userData/settings.json` | `src/main/settings/settings.ts` |
| 资源连接 | `userData/resources/connections.json` | `sql-studio.ts:295` |
| SSH | `userData/ssh-servers.json`（密码/口令加密字段） | `ssh.ts:107` |
| 手机远程 | `userData/mobile-remote.json`（`secrets` 加密） | `mobile-remote/store.ts:57` |
| 预览截图 | `userData/preview-shots` | `main/index.ts:382-392` |
| 开发记录 | `userData/development-record`（SQLite，`node:sqlite`） | `development-record/store.ts:2,23-48` |
| 项目注册表 | 插件 `stateFile()`（插件数据目录 `state.json`） | `plugins/dsh-dev-workbench/index.js:68,171-191` |
| 项目内约定 | 设计：`<project>/design/`（`tokens.css` + HTML 屏）；**视频建议**：`<project>/video/` | 现有 `prompt.js:25-57`；本设计 |

### 6.4 便携版打包边界与更新策略

- **`scripts/build-portable.mjs` 流程**：输出 `dist/person-workbench-portable`（`:7`）；复制 Electron dist → 改名 `Person Workbench.exe`（`:120-124`）+ 写 PE 图标（`:126-131`）；app 复制到 `resources/app`（`out/`、`build/`、`plugins/*`、`package.json` 裁剪，`:141-177`）；复制 `resources/sql-studio`（`:151-156`，缺失仅告警）；复制 `resources/node/node.exe`（`:179-181`）；写 `portable.flag`（`:183`）与 `.vbs`/`.cmd` 启动器（`:186-191`，清 `ELECTRON_RUN_AS_NODE`）。
- **视频工作台涉及**：`plugins/dsh-dev-workbench` 已整体复制，插件新路由/工具无需改打包脚本（但需 `preparePortableProfile` 在便携首次启动时把更新后的插件复制到 DSH profile，`main/index.ts:63-130` 已覆盖三插件）；新增 ffmpeg 需在 `build-portable.mjs` 增加 stage 与体积统计（`:195-212`）；若新增 `resources/video` 模板/示例素材同理。
- **自动更新/版本**：桌面仓库无 `electron-updater`/自动更新逻辑；版本 `1.0.0`，交接文档明确「发布以仓库 tag 和本地构建为准，本次不重新打包安装包」（`docs/开发交接-2026-12-07.md:7-9`）；手机 App 有 `services/app-update.ts`（APK/WGT 更新）。**建议**：视频工作台随 v1.1.0 发版，更新说明写入交接文档；自动更新不在 MVP 范围（如需另立 P0 生产加固项：electron-updater + 签名 + 更新源）。

---

## 7. 问题 6：手机远程（App）映射

### 7.1 现状

- **App 端**（`D:\project\workbench-app`，uni-app）：4 个 tab `sessions`/`projects`/`workbenches`/`profile`（`src/types/navigation.ts:2`）；视图 `src/views/{SessionsView,ProjectsView,WorkbenchesView,ProfileView}.vue`；`src/pages/shell/index.vue`（tab 容器）、`src/pages/session/index.vue`（会话详情 + `useSession{Attention,Execution,Follow,Menus,Queue}`）、`src/pages/login/index.vue`；通信 `src/api/gateway.ts`（绑定后请求打 `relayGatewayUrl`，Bearer `deviceToken`，`workbench_mismatch` 校验）、`gateway-follow.ts`（SSE follow）、`api/workbenches.ts`（控制面 `/cp/v1/workbenches`）、`services/workbench-connection.ts`/`bindings.ts`（多工作台绑定、令牌隔离、切换）、`components/WorkbenchSwitcher.vue`、`ChatComposer.vue`（附件）、`services/attachment-picker.ts`、`services/app-update.ts`。**没有任何开发/设计/记忆/资源工作台界面**。
- **桌面网关**：`plugins/dsh-remote-gateway/lib/router.js`（`PREFIX='/remote-gateway'` `:9`）：`POST /device-session`、`GET /health`、`GET /workbench`、`GET/POST /sessions`、`/sessions/:id/{rename,attachments,state,tasks,images/:id,changes/:seq,subagents,todos,queue/:id,timeline,follow,prompt,cancel,stop,permission,model}`、`/models`、`/permission-presets`、`/attentions*`、`/questions*`、`POST /mode`（`:246-494`）。旧插件 `plugins/dsh-remote-bridge`（`/remote-bridge`，路由见 `lib/router.js:144-407`）保留。控制面在独立仓库 `D:\project\workbench-server`（relay/websocket 分片转发，`docs/开发交接-2026-12-07.md:22-26`）。
- **手机链路**：App → 控制面（HTTPS/WS）→ 桌面 `dsh-remote-gateway` → DSH 会话；网关校验设备令牌、按工作台 ID 路由（交接 `:22-24`）。

### 7.2 视频工作台是否需要同步暴露

- **MVP：不暴露**。理由：手机端核心价值是「随时看会话/发指令/收文件」；视频编辑（工作流节点、分镜板、时间线）强依赖大屏与精确拖拽，移植成本高；且需同时改三仓（桌面网关路由、控制面透传/鉴权、App 页面与构建发布）。
- **P1 轻量方案（推荐，约 1–2 人日桌面 + 2–3 人日 App）**：
  1. **只读概览**：`dsh-remote-gateway` 新增 `GET /remote-gateway/video/overview`（项目/工作流/任务/最近成片）与 `GET /remote-gateway/video/renders/:id`（成片文件，带鉴权/范围校验），数据由主进程经控制文件/项目文件提供（插件侧读快照）。
  2. **通知与预览**：导出完成写一条 DSH 会话/任务事件（复用 `TaskNotificationWatcher` 思路），App 在会话时间线看到「视频已导出」+ 封面/附件；或 App 新增「创作」只读 tab 展示成片列表与播放器。
  3. **指令**：手机只通过现有聊天发指令（Agent 调 `video_*` 工具），不做手机端编辑。
- **完整编辑**：≥1 周且体验受限，不建议纳入路线图；若未来要做，优先「分镜文案/提示词编辑 + 任务队列查看」而非时间线。

---

## 8. 问题 7：视频工作台集成方案

### 8.1 模块/目录布局（新增 vs 复用）

```
src/shared/video.ts                         [新增] 领域类型 + VideoApi
src/shared/types.ts:55-79                   [修改] PersonWorkbenchApi 加 video
src/main/video/
  video-service.ts                          [新增] 项目/工作流/分镜/素材/任务 CRUD、文件监听、路径边界
  video-ipc.ts                              [新增] registerVideoIpc（video:* 通道 + sender 校验 + 事件）
  task-queue.ts                             [新增] 持久化队列：并发/重试/取消/进度/恢复（node:sqlite 或 JSON）
  providers/
    types.ts                                [新增] VideoProvider 接口（submit/poll/cancel/normalize）
    keling.ts / jimeng.ts / runway.ts       [新增] 第三方适配（HTTP 轮询/签名/下载）
    comfyui.ts                              [新增，P1] 本地 ComfyUI（/prompt /history /view）
    mock.ts                                 [新增] 端到端测试与无 Key 演示
  render/
    ffmpeg.ts                               [新增] probeFfmpeg/probeMedia/transcode/concat/xfade/subtitle/mux/cover
    remotion.ts                             [新增，P1] 模板化渲染（可选）
  secrets.ts                                [新增] safeStorage 加解密（providers 密钥）
  control-server.ts                         [新增] 可选 loopback 控制口（供插件/Agent 查任务，模式同 preview-control.ts）
src/main/index.ts:211-410                   [修改] 实例化 VideoService + registerVideoIpc + cleanupBeforeQuit 释放
src/preload/index.ts:74                     [修改] 加 video 域（invoke + on 退订）
src/renderer/src/features/video/
  VideoWorkbenchPane.tsx                    [新增] 顶层：项目/工作流/分镜/时间线/任务（对齐原型 4 屏）
  api.ts / use-video-projects.ts / use-video-tasks.ts / use-video-player.ts
  components/ WorkflowCanvas.tsx, NodeInspector.tsx, StoryboardGrid.tsx, ShotCard.tsx,
              TimelinePanel.tsx, PreviewPlayer.tsx, TaskQueuePanel.tsx, ProviderDialog.tsx,
              AssetPicker.tsx, ExportDialog.tsx, EmptyState.tsx, VideoSkeleton.tsx
  video.css                                 [新增] 迁移 design/video-workbench-prototype/tokens.css（.video-workbench 作用域）
src/renderer/src/App.tsx:556-644             [修改] tab + <VideoWorkbenchPane ... onHandoff={handoffToChat}/>
src/renderer/src/shell/useWorkbenchSessions.ts:156-239 [修改] switchWorkbench 加 video 分支
src/shared/workbench.ts:8,23,382-385         [修改] WorkbenchId/WORKBENCHES/ensureWorkspace
plugins/dsh-dev-workbench/lib/routes/video.js [新增] /video/* Host API（Agent/壳代理/手机只读）
plugins/dsh-dev-workbench/lib/video/tool.js   [新增] video_* 工具注册
plugins/dsh-dev-workbench/lib/router.js:5-11,45 [修改] 挂载 handleVideoRoute
plugins/dsh-dev-workbench/index.js:429-466    [修改] 注册工具/prompt/技能（或独立 video prompt）
plugins/dsh-dev-workbench/lib/workbench/prompt.js:60-73 [修改] 能力清单加视频工作台
plugins/dsh-dev-workbench/skills/video/SKILL.md [新增] Agent 视频工作流说明书
electron.vite.config.ts:14-27                [修改] CSP 增 media-src 'self' blob: http://127.0.0.1:*（播放本地/本地服务视频）
scripts/build-portable.mjs:151-183            [修改，若内置 ffmpeg] stage resources/ffmpeg
package.json                                 [修改，可选] fetch:ffmpeg / doctor 检测
test/video-*.test.mjs                        [新增] 队列状态机/provider mock/ffmpeg 参数/路径边界
```

**复用现有能力（不重造）**：`files:*`（项目/素材文件读取、导入落盘校验；或 `video:import` 内部复用 realpath/允许根逻辑）、`devwb:request` 代理与 SSE、`person-workbench:open-session` 桥、`handoffToChat`、`design-export.ts` 导出目录 prefs 模式、`safeStorage` 模式、`NotificationSoundService`/`TaskNotificationWatcher`、`node:sqlite`（`development-record/store.ts` 先例）、`WorkbenchTreeWatcher`、`PreviewControlService` 控制口模式、`EnvironmentService`（工具链/环境变量注入，可扩展 ffmpeg/ComfyUI 路径）、`/workspace` 项目注册表、`WorkbenchMemoryService`（视频项目决策可写项目记忆）。

### 8.2 数据模型与存储

**项目内（`<project>/video/`，便于 Agent 读写 + Git 版本化 + 与 `design/` 同构）**

```jsonc
// project.json
{ "version": 1, "id": "prj_xxx", "name": "新品短片", "aspect": "9:16", "resolution": "1080x1920",
  "fps": 30, "defaultProvider": "keling", "createdAt": 0, "updatedAt": 0 }

// workflows/<id>.json
{ "id": "wf_xxx", "projectId": "prj_xxx", "name": "主流程", "version": 3, "updatedAt": 0,
  "nodes": [
    { "id": "n1", "type": "text",  "title": "脚本", "prompt": "...", "params": {} },
    { "id": "n2", "type": "image", "provider": "keling", "model": "...", "prompt": "{{n1.text}}",
      "params": { "aspect": "9:16", "count": 2 }, "status": "idle", "outputAssetId": null },
    { "id": "n3", "type": "video", "provider": "keling", "params": { "duration": 5, "mode": "i2v" } },
    { "id": "n4", "type": "compose", "timelineId": "tl_xxx" }
  ],
  "edges": [{ "from": "n1", "to": "n2" }, { "from": "n2", "to": "n3" }] }

// storyboards/<id>.json
{ "id": "sb_xxx", "workflowId": "wf_xxx", "title": "30s 竖屏", "style": "...", "aspect": "9:16",
  "shots": [
    { "id": "sh_001", "index": 1, "title": "开场", "script": "……", "prompt": "……",
      "negativePrompt": "", "durationSec": 5, "imageAssetId": null, "videoAssetId": null,
      "voiceAssetId": null, "status": "draft", "notes": "" }
  ] }

// timeline/<id>.json（渲染输入）
{ "id": "tl_xxx", "storyboardId": "sb_xxx", "tracks": [
    { "type": "video", "clips": [{ "assetId": "ast_xxx", "start": 0, "end": 5, "trimIn": 0, "trimOut": 5, "transition": "fade" }] },
    { "type": "audio", "clips": [{ "assetId": "ast_yyy", "start": 0, "end": 30, "volume": 0.8 }] },
    { "type": "text",  "clips": [{ "text": "标题", "start": 0, "end": 3, "style": "title" }] }
  ] }

// assets/index.json（或扫目录生成）
{ "assets": [{ "id": "ast_xxx", "kind": "image|video|audio|font", "rel": "assets/images/001.png",
  "width": 1080, "height": 1920, "durationMs": 5000, "size": 123456, "mime": "image/png",
  "hash": "sha256:...", "source": "upload|generated|imported", "createdAt": 0 }] }
```

**全局（`userData/video/`）**

| 文件 | 内容 |
|---|---|
| `providers.json` | Provider 非密配置（kind/label/baseUrl/model/enabled/并发/默认参数） |
| `credentials.json` | safeStorage 加密后的密钥 blob（0600，原子写） |
| `tasks.db`（`node:sqlite`）或 `tasks.json` | 生成/渲染任务：`id, projectRoot, workflowId, shotId, kind(image/video/tts/render), provider, inputJson, status(queued/running/succeeded/failed/canceled), progress, attempts, remoteTaskId, outputAssetId, error, createdAt, startedAt, finishedAt`；启动时把 `running` 恢复为 `queued` 或标记 `interrupted` |
| `renders.json` | 渲染任务与输出路径/时长/封面/大小 |
| `settings.json` | ffmpeg 路径、默认导出目录、并发数、日志级别 |
| `cache/`、`logs/`、`exports/` | 下载缓存、任务日志、默认导出 |

**存储原则**：JSON 用于人类/Agent 可读数据（原子写：临时文件 + rename，参考 `plugins/.../index.js:181-191`；写入带 `version` 乐观锁，冲突时拒绝并提示）；SQLite 用于任务队列与高频状态（`node:sqlite` 已有先例）；大文件只存路径/哈希；删除走软删除（移到 `.trash/` 或系统回收站，遵循项目约定），提供清理策略；视频项目与素材默认在项目目录，用户可关闭「项目内存储」改存 `userData/video/projects/<id>`。

### 8.3 工作流执行引擎选型

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **主进程持久化任务队列（推荐）** | 与 UI/DSH 生命周期解耦；可取消/重试/断点恢复/限流；密钥与子进程在可信边界；进度事件直达渲染层；复用通知/日志/控制口模式 | 需自己实现队列/恢复/并发 | **主引擎** |
| DSH Agent 驱动 | 零额外调度，模型可自适应 | 会话结束/DSH 重启任务丢失；模型轮询浪费 token；密钥不能给 Agent；用户切会话即中断；不可靠 | 只做**编排/创意层**（写工作流/分镜、提交任务、查状态） |
| 外部 CLI（ComfyUI/ffmpeg 直接） | 实现简单 | 无统一状态/取消/重试；Windows 路径/引号问题；与 UI 脱节 | 作为 Provider 实现（主进程调用），不是引擎 |
| 插件内任务队列 | 靠近 DSH 工具 | 插件随 DSH 重启/卸载中断；插件进程无 Electron safeStorage/窗口 | 不采用（只做路由/工具/提示） |

**队列行为**：
- 入队：`POST video:task:create`（或写 `video/tasks/requests/*.json` 由 `fs.watch` 拾取）；去重键 `(projectRoot, workflowId, nodeId, inputHash)`；并发上限按 provider 配置（默认 2），渲染任务串行（避免 FFmpeg 抢 CPU）。
- 执行：`provider.submit()` → 轮询/回调（超时、指数退避+抖动、最大重试 2–3 次，幂等键）→ 下载产物到 `assets/` → `ffprobe` 元数据 → 更新 Asset 与任务 → `video:event {type:'task'}`。
- 取消：`AbortController` + provider `cancel()`（若支持）+ 终止 FFmpeg 进程树；保留已下载产物为「部分」。
- 恢复：启动时加载未完成任务，`running` 且超时的转 `queued` 重试或标 `interrupted` 并提示。
- 错误：统一 `{code, message, retryable, detail?}`；日志脱敏；UI 展示原因 + 重试按钮。
- 外部任务（可灵/即梦异步）：保存 `remoteTaskId`，进程重启后仍可恢复轮询（在 provider 支持查询的前提下）；否则标记需重提交。

**与 Agent 的接口**：Agent 工具 → 插件 `/video/*` →（文件/控制口）→ 主进程队列；Agent 不直接调用第三方 API、不接触密钥、不在 shell 里跑 ffmpeg。

### 8.4 渲染导出方案

| 方案 | 适用 | 成本/风险 | 结论 |
|---|---|---|---|
| **FFmpeg（主进程子进程）** | 素材拼接、裁切、转场（xfade）、音轨混音、字幕（drawtext/ass）、封面抽帧、编码（libx264/aac） | 需引入二进制（体积/许可/路径）；参数复杂但可控；离线、快 | **MVP 主方案** |
| Remotion | React 模板化片头/字幕/数据动效、与设计稿复用 | 需 Node + Chromium 渲染栈（体积 200MB+）；字体/编码/版本兼容；渲染慢；与 Electron 内置 Node 版本需验证 | **P1 可选**，作为模板渲染器，不是唯一路径 |
| Shotstack / 云端渲染 | 免本地算力、模板丰富 | 需密钥/联网/计费；国内访问与数据合规不确定；成片外传 | 仅作可选云端 Provider，不进核心 |

**FFmpeg 导出流水线（MVP）**：
1. 输入：`timeline/<id>.json` + `assets/index.json`；校验素材存在/时长/分辨率/帧率；缺素材明确报错并定位镜头。
2. 视频轨：每个 clip 用 `-ss/-t` 截取 → 统一分辨率/fps/像素格式（`scale`+`pad`/`crop`+`fps`+`format=yuv420p`）→ 需要时 `xfade` 转场 → `concat`。
3. 音频轨：素材音 + 可选 TTS/音乐；`amix`/`loudnorm`；无音轨时补静音（避免容器不一致）。
4. 字幕：`drawtext`（需字体文件路径，Windows 中文字体 `Microsoft YaHei`）或生成 `.ass` 用 `subtitles` 滤镜；转义冒号/引号；中文路径用相对/临时目录规避。
5. 封面：`-ss 0.5 -frames:v 1` 抽帧 PNG。
6. 输出：`<project>/video/renders/<name>-<timestamp>.mp4`（或用户导出目录）；默认 `libx264 -preset medium -crf 20 -movflags +faststart`，竖屏 1080×1920/30fps；可选硬件编码（`h264_nvenc`/`h264_qsv`/`h264_amf`）探测失败回退软编。
7. 进度：`-progress pipe:1` 解析 `out_time_ms` 对比总时长；取消 kill 进程树；失败保留 stderr 末尾 20 行脱敏给 UI。
8. 产物：登记 `RenderJob` + Asset + 封面；发 `video:event`；系统通知/提示音；更新项目 `project.json` 最近成片。
9. 预览：`<video>` 播放本地成片/素材；本地 HTTP 媒体服务（参考设计静态服务器随机端口 + CSP `media-src`）或自定义协议，避免 `file://` 权限与 CSP 问题。

### 8.5 MVP 范围与分期

**P0（MVP，约 1–2 周）**
- 标签与壳：`video` tab、会话绑定、切 tab 保留状态、`handoffToChat`；三态（空/加载/错误）与危险操作确认。
- 界面（对齐原型 4 屏，先 3 屏）：项目/工作流列表与编辑（节点/连线或表单式步骤）、分镜板（镜头卡：文案/提示词/时长/参考图/状态）、时间线/预览/导出、任务队列面板。
- 存储：`<project>/video/` JSON + `userData/video/{providers,tasks.db,settings}.json`；原子写 + 版本锁；软删除。
- Provider：`ProviderDialog`（safeStorage 密钥、测试连接）；**Mock Provider**（离线演示/测试）+ **1 个真实视频 Provider**（可灵或即梦，按可得性二选一）；图片/视频/音频素材本地导入（`video:import` 复用 files 校验思路，复制进 `assets/`）。
- 任务队列：并发 1–2、取消、重试 2 次、进度、重启恢复（至少不丢任务记录）。
- 导出：FFmpeg 拼接（图片/视频片段 + 音轨 + 可选字幕 + 封面）；ffmpeg 探测与缺失引导；`video:render:*`。
- Agent：`video_project_state`、`video_workflow_save`、`video_storyboard_save`、`video_generate`、`video_task_status`、`video_render`、`video_open`；prompt 一行 + `skills/video/SKILL.md`；SSE `video:open` 切 tab；完成事件通知。
- 验证：单测（队列/provider mock/ffmpeg 参数/路径边界/JSON 版本锁）；`npm run check`、插件 `node --check`、`npm run doctor`、真实启动切换 tab 与 DSH 会话；一条真实生成→导出闭环。

**P1（2–4 周）**
- 多 Provider（Runway/即梦/可灵另一家/ComfyUI 本地/Ollama）；镜头级重生成与变体；TTS/配音/字幕自动生成；转场/滤镜/模板库（04-templates）；导出预设（9:16/16:9/1:1/4:5）；版本历史与撤销；素材库搜索/标签；任务通知中心与导出历史；Remotion 模板渲染可选；手机只读概览 + 成片预览/分享；`SettingsDialog` 视频服务状态 tab；`npm run doctor` 检测 ffmpeg/ComfyUI。

**P2**
- 云端渲染（Shotstack 等）、手机轻编辑（分镜文案/提示词 + 任务查看）、团队/多工作台同步、自动更新、素材版权/内容审核提示、导出到发布平台（不自动部署，遵守「上传/部署是手动动作」约定）。

**明确不做（MVP）**：fork DSH Web UI；手机端完整编辑；自动发布/部署；多人实时协作；在 Agent 会话里直接跑 ffmpeg/调第三方 API；把密钥写进项目/日志/记忆。

### 8.6 风险与约束

| 风险/约束 | 说明 | 缓解 |
|---|---|---|
| ffmpeg 引入 | 仓库/环境均无；便携版体积 +80–150MB；LGPL/GPL 合规；Windows 中文路径/空格/编码兼容 | `fetch:ffmpeg` 脚本 + `build-portable` stage；优先 LGPL 构建；独立进程调用；`-progress`/`-nostdin`；参数数组；导出路径用 ASCII 临时目录规避滤镜转义 |
| 第三方视频 API | 长耗时（分钟级）、限流、计费、内容审核、接口变更、密钥泄露 | Provider 抽象 + 统一错误码/重试上限/幂等键；密钥只主进程 safeStorage；日志脱敏；UI 显示额度/计费提示；Mock 兜底测试 |
| 任务可靠性 | DSH 重启/关窗/断电导致任务丢失或悬挂 | 队列落盘 SQLite；启动恢复；`running` 超时转 `queued`/`interrupted`；取消/重试/超时；单写者（主进程） |
| 并发写冲突 | Agent 写工作流 JSON 与 UI/主进程同时写 | 主进程为唯一写者；Agent 工具经插件→控制口/文件请求；JSON `version` 乐观锁；原子替换；冲突返回可读错误 |
| 不 fork DSH 的升级风险 | `@deepseek-ai/dsh 0.2.2-rc.5` 的 tools 注册、`systemPrompt.section`、`uiWorkspace.openSession`、SSE 事件可能随版本变 | 只用公开契约；`ctx.inject` 可选依赖（拿不到降级，参考 `index.js:404-466`）；插件测试与真实启动回归；不修改 DSH 包 |
| 新 tab 状态兼容 | `WorkbenchId` 扩展后旧 localStorage 值、`WORKBENCH_SESSIONS_KEY` 结构 | `isWorkbenchId` 兜底（`workbench.ts:49`）；会话映射按 id 存，缺省回退当前项目会话；不迁移旧数据 |
| 工作区语义 | 视频项目可能是独立目录而非代码项目；`/session` 需要 workspace 登记 | 复用当前项目会话（默认）或 `ensureWorkspace('video')` 独立目录；UI 明确当前绑定项目；切换项目时保存/恢复视频项目 |
| 存储膨胀 | 素材/成片 GB 级；`userData` 与项目目录混放 | 项目内 `video/assets` + `userData/video/cache` 分离；导出前检查磁盘；清理策略/软删除；不把大文件写 JSON/记忆/SQLite |
| 视频播放/CSP | `electron.vite.config.ts` 无 `media-src`；`file://` 受沙箱限制；webview 权限 | 增加 `media-src 'self' blob: http://127.0.0.1:*`；本地 HTTP 媒体服务或自定义协议；预览用 `<video>` + 封面懒加载 |
| 手机远程 | 网关/控制面/App 三仓联动；鉴权/多工作台隔离；带宽 | MVP 不暴露；P1 只读概览 + 成片文件，复用现有设备令牌与工作台 ID 校验 |
| 交付验证 | 现有约定要求 `npm run check`、插件语法检查、指定测试、`npm run doctor`、真实启动 | 新代码补单测并纳入 `scripts/run-tests.mjs`；每阶段跑完整清单；真实启动验证 tab 切换 + DSH 会话保持 + 生成/导出闭环 |
| 原型一致性 | 现有原型 `design/video-workbench-prototype/` 已定 tokens/4 屏；实现偏离会造成返工 | 以原型 tokens 为唯一变量源；组件按原型结构命名；先实现 01/02/03 三屏，04 模板放 P1 |

### 8.7 最小改动清单（MVP，按文件）

**修改（10 个）**
1. `src/shared/workbench.ts:8,23,47-49,382-385`：`WorkbenchId` 加 `'video'`、`WORKBENCHES` 追加、`ensureWorkspace` 联合类型加 `'video'`。
2. `src/shared/types.ts:55-79`：`PersonWorkbenchApi` 加 `video: VideoApi`。
3. `src/preload/index.ts:74`：加 `video` 域（invoke/on）。
4. `src/main/index.ts:211-410,148-169`：实例化 `VideoService`、`registerVideoIpc`、退出清理；`preparePortableProfile` 如需。
5. `src/renderer/src/App.tsx:556-644`：tab 与 `<VideoWorkbenchPane .../>`（`handoffToChat` 传入）。
6. `src/renderer/src/shell/useWorkbenchSessions.ts:156-239`：`switchWorkbench` 加 `video` 分支。
7. `electron.vite.config.ts:14-27`：CSP 加 `media-src`。
8. `plugins/dsh-dev-workbench/lib/router.js:5-11,45`：挂 `handleVideoRoute`。
9. `plugins/dsh-dev-workbench/index.js:429-466`：注册视频工具/prompt/技能。
10. `plugins/dsh-dev-workbench/lib/workbench/prompt.js:60-73`：能力清单加视频工作台。
11. `scripts/build-portable.mjs:151-183`（若内置 ffmpeg）：stage `resources/ffmpeg`。
12. `docs/开发交接-2026-12-07.md` / `AGENTS.md`：记录新约定（可选但推荐）。

**新增**
- `src/shared/video.ts`
- `src/main/video/{video-service.ts,video-ipc.ts,task-queue.ts,secrets.ts,providers/*,render/ffmpeg.ts,control-server.ts(可选)}`
- `src/renderer/src/features/video/*`（`VideoWorkbenchPane.tsx`、`video.css`、components、hooks、api）
- `plugins/dsh-dev-workbench/lib/routes/video.js`、`lib/video/tool.js`、`skills/video/SKILL.md`
- `test/video-*.test.mjs`、`scripts/fetch-ffmpeg.mjs`（可选）
- 本文件 `design/video-workbench/architecture-notes.md`

**不新增/复用**：`files:*`（素材导入与校验可复用其边界逻辑）、`devwb:request` 代理与 SSE、`person-workbench:open-session`、`handoffToChat`、`safeStorage`、`NotificationSoundService`、`node:sqlite`、`WorkbenchTreeWatcher`、`PreviewControlService` 控制口模式、`EnvironmentService`、`/workspace`、`WorkbenchMemoryService`。

---

## 9. 关键文件/行号索引

| 主题 | 位置 |
|---|---|
| 工作台定义/切换 | `src/shared/workbench.ts:8,23,47,49,382-385`；`src/renderer/src/shell/useWorkbenchSessions.ts:18-19,68,98-134,156-239,310-441,445`；`src/renderer/src/App.tsx:89,110-111,187-219,556-644` |
| 布局持久化 | `src/renderer/src/shell/useShellLayout.ts:24`；`src/shared/layout.ts:8-21` |
| 设计工作台 | `src/renderer/src/features/design/DesignPane.tsx:166`；`src/shared/design.ts:3-68`；`plugins/dsh-dev-workbench/lib/routes/design.js:25-155`；`lib/design/tool.js:46-106`；`src/main/design/design-export.ts:96-148` |
| 记忆工作台 | `src/renderer/src/features/memory/MemoryPane.tsx`；`src/main/workbench/workbench.ts:24-29,49,80-85,102,122`；`plugins/dsh-dev-workbench/lib/routes/memory.js:8,13,26`；`docs/开发交接-2026-12-07.md:11` |
| 资源页 | `src/renderer/src/features/resources/ResourcesPage.tsx:26`；`src/main/resources/sql-studio.ts:282-295,405-414,1066-1142` |
| 设置/密钥 | `src/renderer/src/features/settings/SettingsDialog.tsx:26,256-285,469-470`；`src/main/ssh/ssh.ts:670-676`；`src/main/mobile-remote/store.ts:33-34,57,163-166` |
| DSH 引擎/模型同步 | `src/main/dsh/dsh-engine.ts`；`src/main/dsh/dsh-model-sync.ts:8-11,54-109`；`src/main/index.ts:177-188,211-410` |
| 插件入口/路由/工具/提示 | `plugins/dsh-dev-workbench/index.js:52,143-169,181-191,392,396-466`；`lib/router.js:5-11,23,30-36,45-46,59`；`lib/routes/sessions.js:9-80,89`；`lib/routes/server.js:9-110`；`lib/routes/git.js:8-22`；`lib/routes/workspace.js:6-32`；`lib/routes/files.js:14-134`；`lib/workbench/tool-run.js:77-110`；`lib/workbench/tool-preview.js:11-12,151-156`；`lib/workbench/prompt.js:13-15,60-102`；`lib/client.js:12-88` |
| 主进程代理/文件/预览/SSH | `src/main/dev-workbench/dev-workbench.ts:192,210-232,244-267,293-319`；`src/main/files/files.ts:80,95-107,117,160-187,404-434,451`；`src/main/preview/preview-control.ts:30,202,796,826`；`src/main/preview/preview-window.ts:13-42`；`src/main/ssh/ssh.ts:98,107,272-297,670-676`；`src/main/ssh/ssh-ipc.ts:11-88` |
| 环境/终端/热更新/通知/记录 | `src/main/environment/environment.ts:96-102,239,512`；`src/shared/environment.ts:6,9,28,54-104`；`src/main/terminal/local-terminal.ts:4,24-33,55`；`src/main/hot-reload/hot-reload.ts:63,86-96,105,136`；`src/main/notifications/notifications.ts:19,138`；`src/main/development-record/store.ts:2,23-48` |
| 打包/CSP/依赖 | `scripts/build-portable.mjs:7,104-113,120-131,141-183`；`electron.vite.config.ts:9-28,36-79`；`package.json` |
| 手机端 | `D:\project\workbench-app\src\types\navigation.ts:2`；`src/api/gateway.ts`；`src/services/workbench-connection.ts`；`plugins/dsh-remote-gateway/lib/router.js:9,246-494`；`plugins/dsh-remote-bridge/lib/router.js:144-407` |
| 视频原型 | `design/video-workbench-prototype/{tokens.css,studio.css,proto.js,01-workflow.html,02-storyboard.html,03-timeline.html,04-templates.html}` |

---

## 10. 待确认事项（需与需求方对齐）

1. **目标用户与首要场景**：个人创作（本地素材 + 第三方 API）还是团队/商业交付（模板化、批量、云端渲染）？决定 P0 是否需要 Remotion/Shotstack。
2. **首个真实视频 Provider**：可灵 / 即梦 / Runway 的账号与计费由谁提供？是否接受 MVP 先 Mock + 一家真实（建议可灵或即梦，国内网络可达性更好）。
3. **视频项目目录**：默认在代码项目下 `video/`（与 `design/` 同构，Agent 可直接读写）还是独立目录/独立工作区？是否要求所有成片进 Git（大文件建议 `.gitignore`）。
4. **ffmpeg 分发策略**：便携版内置（+~100MB，需许可合规）还是要求用户自装/首次下载？影响 `build-portable.mjs` 与 `npm run doctor`。
5. **手机端优先级**：P1 只读概览是否纳入本次迭代？决定是否同时改 `dsh-remote-gateway` 与 `workbench-app`。
6. **音频/TTS 与字幕**：MVP 是否包含配音/字幕，还是 P1？若包含，TTS 用哪家（与视频 Provider 同账号或独立）。
7. **是否允许云端渲染**：成片素材外传的合规/隐私要求（Shotstack 等）。
8. **版本与发布**：视频工作台随 v1.1.0 发版还是独立实验开关（默认隐藏）？是否需要自动更新（当前无）。
