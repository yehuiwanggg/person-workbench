# 工作台插件化与热插拔设计

- 日期：2026-12-01
- 状态：方案（未实施）
- 范围：person-workbench Electron 壳内的“工作台”页签，以及新增工作台的加载方式
- 结论：可以做，但建议分两阶段：先做“可插拔模块”（P0），再按需做“运行时热插拔”（P1）。不建议现在做第三方插件市场或完整沙箱。

## 1. 背景

当前顶部有三个工作台页签：

| 工作台 | ID | 状态 | 实现 |
| --- | --- | --- | --- |
| 开发 | `dev` | ready | `DevWorkbenchPane`，原生 React，深度依赖主进程 IPC 和 DSH Host API |
| 设计 | `design` | planned | `DesignPane`，21 行占位页 |
| 记忆 | `memory` | ready | `MemoryPane`，原生 React，数据来自主进程 `WorkbenchMemoryService` |

下一步计划是把设计工作台真正做出来（`docs/handoff-current.md` 的“下一步”第 1 项）。问题是：新增工作台能不能做成插件热插拔的形式，避免每加一个工作台都改核心代码、重新构建。

本文只讨论壳内工作台的插件化。DSH 侧的 Host 插件（`dsh-dev-workbench`）保持不变：它继续提供项目、服务、构建、发布、Git、项目记忆等 Host API，以及会话切换 bridge。

## 2. 现状与卡点

### 2.1 工作台是编译期固定的

- `WorkbenchId` 是封闭联合类型：`'dev' | 'design' | 'memory'`（`src/shared/workbench.ts:8`）。
- `WORKBENCHES` 是静态数组，tab 顺序、标签、描述都写死（`src/shared/workbench.ts:23-45`）。
- `isWorkbenchId` / `parseWorkbenchId` 是白名单（`src/shared/workbench.ts:49-59`）。
- `WorkbenchApi.ensureWorkspace` 只接受 `'design' | 'memory'`（`src/shared/workbench.ts:363-366`），主进程实现也是同样的封闭判断（`src/main/workbench.ts:334-340`）。
- 记忆页的能力清单 `APP_CAPABILITIES` 是静态数组（`src/shared/workbench.ts:90-196`）。
- 会话中心直接 `WORKBENCHES.map(...)` 生成树（`src/renderer/src/lib/session-center-model.ts:93-106`）。

### 2.2 App 静态 import 面板

- `DesignPane`、`DevWorkbenchPane`、`MemoryPane`、`SessionCenter` 都是编译期 import（`src/renderer/src/App.tsx:29-35`）。
- tab 由 `WORKBENCHES.map` 生成（`src/renderer/src/App.tsx:1017-1054`）。
- 面板按 `activeWorkbench` 条件渲染（`src/renderer/src/App.tsx:1056-1075`）。
- 当前工作台和会话映射存在 localStorage：`person-workbench.workbench.v1`、`person-workbench.workbench-sessions.v1`（`src/renderer/src/App.tsx:51-89`）。`WorkbenchSessions` 也只有 `design` / `memory` 两个键。
- 没有 registry、slot、loader、mount/unmount 生命周期，也没有插件清单。

### 2.3 preload / main 是固定 API 面

- 渲染层通过 `contextBridge.exposeInMainWorld('personWorkbench', api)` 拿到固定对象（`src/preload/index.ts:46-323`）。
- 主进程注册的 IPC 也是固定的，覆盖 boot、DSH、devWorkbench、files、environment、hotReload、system、network、preview、clipboard、settings、screenshot、task、workbench、memory、ssh（`src/main/index.ts:145-249`）。
- 类型定义在 `src/shared/types.ts:42-60`。
- 运行时新增插件方法，必须先有一个通用 bridge；否则每加一个插件都要同时改 preload、main、types 三处，插件化反而更重。

### 2.4 生产环境不允许任意运行时脚本

- 生产 CSP 是 `script-src 'self'`、`connect-src 'none'`（`electron.vite.config.ts:16-23`）。
- 渲染进程开启 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`（`src/main/index.ts:357-363`）。
- 从用户目录直接 `import()` 一个插件文件，在打包后的 `file://` 页面里不可靠；要么注册自定义协议并放 CSP，要么用 iframe 隔离。
- 开发态的 Vite HMR 只覆盖 `src/renderer` 源码，不等于插件安装/卸载。

### 2.5 DSH 插件只覆盖 Host，不覆盖左栏

- `dsh-dev-workbench` 是 Cordis 插件，`apply` 里注册 `/dsh-dev-workbench` 的 webServer 路由（`plugins/dsh-dev-workbench/index.js:362-394`）。
- client 半边只剩会话切换 bridge（`plugins/dsh-dev-workbench/lib/client.js:1-87`），不再注册工作台视图。
- DSH 0.2.2-rc.5 的 `dsh-base` 带 `dsh-hmr`（`root: []`），`dsh-web-app` 常驻 `dsh-client-hmr`；前者只默认处理 profile 配置变化，后者要等 rebuild watcher 写 bundle 才工作。当前仓库改 `dsh-dev-workbench` 源码仍以重启 DSH 为主。
- 更重要的是：这些 HMR 作用于 DSH 页面里的 client 插件，不是 Electron 左栏。

### 2.6 现状结论

现在新增第 4 个工作台，实际要改：

1. `WorkbenchId` / `WORKBENCHES` / `isWorkbenchId` / `parseWorkbenchId`
2. `WorkbenchSessions` 和 localStorage 恢复
3. `App.tsx` 的 import、tab、渲染
4. 会话中心分组
5. `ensureWorkspace` 的封闭判断
6. 可能还有 preload / main / types
7. 重新构建

这不是插件热插拔，只是“把代码拆成独立文件”。

## 3. 目标与非目标

### 目标

- 新增一个工作台时，只加一个目录或插件包，不改 `App.tsx` 的核心分支。
- 工作台可以启用/停用，停用后 tab 消失，但会话和本地数据不丢。
- 工作台失败时不拖垮整个应用；可以单独重试。
- 插件只能通过宿主提供的能力访问文件、DSH 和本地存储，不直接碰 `ipcRenderer`。
- 开发工作台保持现状，不被插件化重构影响。

### 非目标

- 不做第三方插件市场、签名、计费、远程分发。
- 不把信任边界外的任意代码直接加载进主渲染层。
- 不重写 DSH 的插件系统，也不把工作台 UI 搬回 DSH 页面。
- 不追求“热替换不丢状态”；React 组件状态重置是可接受的。
- 不把 SSH、Git、终端、截图等全部能力开放给插件。

## 4. 方案对比

| 方案 | 形态 | 能否运行时安装/卸载 | 隔离性 | 工作量 | 适用 |
| --- | --- | --- | --- | --- | --- |
| A. 静态 registry | 工作台目录 + manifest，`import.meta.glob` 自动发现 | 否；加目录后开发态 HMR，生产需重建 | 无，和主应用同源 | 小 | 先落地设计工作台 |
| B. 壳内运行时插件 | manifest + ESM bundle，自定义协议加载 | 是；可启停、可换版本 | 无硬隔离，插件是可信代码 | 中到大 | 长期扩展、可信插件 |
| C. DSH client plugin | 工作台 UI 做成 DSH 页面插件，复用 slots/HMR | 是 | 由 DSH 页面边界决定 | 中 | 纯 Web UI，但会改变现有架构 |
| D. Host 托管页面 + iframe | 插件 UI 由 Host 插件托管成页面，壳用 iframe 嵌 | 是；iframe 重载即可 | 较好，跨源隔离 | 中 | 第三方插件、需要隔离的 Web UI |

建议：

- **现在做 A**，把契约和目录先定下来，设计工作台按插件形状实现，但不引入运行时加载。
- **需要真正热插拔时做 B**；如果同时要隔离，做 D，而不是把第三方代码直接 import 进主渲染层。
- **C 不作为主路线**：它会把工作台 UI 放回 DSH webview，和现在“左栏原生工作台、DSH 侧不再注册工作台视图”的约定冲突，也拿不到壳的 files/ssh/git 原生能力。

## 5. 目标架构

```
┌──────────────────────── Electron Renderer ────────────────────────┐
│  WorkbenchRegistry                                                │
│    ├─ built-in manifests（dev/design/memory）                     │
│    └─ external manifests（P1，可选）                              │
│                                                                   │
│  WorkbenchHost                                                    │
│    ├─ 生成 tab / 当前工作台 / 布局                                 │
│    ├─ mount(container, hostApi) / activate / deactivate / dispose  │
│    ├─ 每个插件一个错误边界                                         │
│    └─ 会话映射、localStorage、能力清单                             │
│                                                                   │
│  Plugin UI（React 或纯 DOM）                                       │
│    └─ 只通过 hostApi 访问宿主                                      │
└───────────────────────────────┬───────────────────────────────────┘
                                │ P1: pluginHost.invoke
┌───────────────────────────────▼───────────────────────────────────┐
│  preload：固定 API + 通用 pluginHost bridge                        │
└───────────────────────────────┬───────────────────────────────────┘
                                │ IPC
┌───────────────────────────────▼───────────────────────────────────┐
│  main：plugin-host                                                │
│    ├─ 校验 pluginId / capability / 路由 / 根目录                   │
│    ├─ dsh.request → 现有 /devwb:request 代理                       │
│    ├─ storage → userData/plugin-state/<id>.json                    │
│    └─ 不把 ssh/git/terminal 默认暴露给插件                         │
└───────────────────────────────┬───────────────────────────────────┘
                                │ HTTP /dsh-dev-workbench
┌───────────────────────────────▼───────────────────────────────────┐
│  dsh-dev-workbench Host 插件（不变）                                │
└───────────────────────────────────────────────────────────────────┘
```

### 5.1 分层职责

- **WorkbenchRegistry**：知道有哪些工作台、顺序、标签、状态、入口、能力；是 tab、会话中心、能力清单的唯一数据源。
- **WorkbenchHost**：负责加载、挂载、激活、停用、卸载、错误边界、布局、持久化；不关心插件内部实现。
- **WorkbenchPlugin**：只负责自己的 UI 和交互；通过 `host` 访问外部能力。
- **Capability Bridge**：preload 只暴露一个通用 `pluginHost.invoke`，主进程做校验；不暴露 `ipcRenderer`。
- **DSH Host 插件**：继续做项目/服务/构建/Git/记忆等 Host API；工作台插件通过 `host.request` 调它，不直接连端口。

## 6. 插件契约

### 6.1 Manifest

```ts
export interface WorkbenchManifest {
  /** 稳定 ID，内置保留 dev/design/memory；外部插件必须匹配 /^[a-z][a-z0-9-]{1,31}$/ */
  id: string
  label: string
  title: string
  description: string
  version: string
  /** 宿主契约版本，当前为 1；不兼容时拒绝加载 */
  apiVersion: 1
  status: 'ready' | 'planned'
  /** 入口文件，相对插件目录；P0 内置插件可省略 */
  entry?: string
  /** true：切走时保留 DOM，只隐藏；false/省略：切走时卸载 */
  keepAlive?: boolean
  /** true：需要壳内 workspace（userData/workbenches/<id>） */
  workspace?: boolean
  /** 初始顺序，数字越小越靠前；同值按 id 排序 */
  order?: number
  capabilities: WorkbenchCapability[]
  /** 内置插件标记；外部插件不可设置 */
  builtIn?: boolean
}

export type WorkbenchCapability =
  | 'dsh.request'
  | 'files.read'
  | 'files.write'
  | 'storage'
  | 'ui.toast'
  | 'ui.openExternal'
  | 'events'
```

约定：

- `id` 是持久化键，发布后不能改；改名视为新工作台。
- `apiVersion` 不匹配时只隐藏插件并给出提示，不阻塞应用启动。
- `status: 'planned'` 只用于占位；真实可用的工作台必须是 `ready`。
- `capabilities` 是声明，不是授权；主进程仍要按实际请求校验。
- 外部插件不允许声明 `builtIn`。

### 6.2 模块与生命周期

```ts
export interface WorkbenchModule {
  manifest: WorkbenchManifest
  mount(container: HTMLElement, host: WorkbenchHost): WorkbenchInstance | Promise<WorkbenchInstance>
}

export interface WorkbenchInstance {
  activate?(): void
  deactivate?(): void
  dispose(): void | Promise<void>
}

export interface WorkbenchHost {
  readonly pluginId: string
  request<T = unknown>(path: string, method?: 'GET' | 'POST', body?: unknown): Promise<T>
  storage: {
    get<T = unknown>(key: string): Promise<T | null>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
  }
  ui: {
    toast(message: string): void
    openExternal(url: string): Promise<void>
  }
  onEvent(callback: (event: unknown) => void): () => void
}
```

生命周期规则：

1. 应用启动时读取 registry，只加载已启用的插件。
2. 第一次切到某工作台时 `mount`；之后按 `keepAlive` 决定隐藏还是卸载。
3. `activate` 在 tab 变为当前时调用；`deactivate` 在切走时调用。
4. 停用/卸载/热替换时调用 `dispose`，宿主移除容器、样式和事件监听。
5. 每个插件包一层错误边界；`mount` 失败或渲染抛错时显示“工作台加载失败 + 重试”，不影响其他 tab。
6. `dispose` 必须幂等；宿主在页面卸载时兜底调用。
7. 插件自己创建的定时器、全局事件、SSE、WebSocket 必须在 `dispose` 里清理。
8. 插件不得直接操作其他工作台的 DOM，也不得假设自己独占 `document.body`。

### 6.3 React 与样式

- 内置插件可以用 React，和主应用一起编译；宿主提供同一份 React，避免双 React 导致 hooks 报错。
- 外部插件优先使用 DOM 契约：`mount(container, host)` 自己决定用 React、Vue 还是原生 DOM。
- 如果外部插件坚持用 React，必须把 `react` / `react-dom` 标为 external，由宿主注入；否则会出现 “Invalid hook call”。
- 插件样式必须带命名空间，例如根节点 `data-pw-plugin="design"`，所有选择器以它开头；宿主在 `dispose` 时移除对应的 `<style>`。
- 不允许插件改全局 CSS 变量、`body` 样式或宿主布局。

### 6.4 能力与主进程校验

| 能力 | 允许做什么 | 主进程校验 |
| --- | --- | --- |
| `dsh.request` | 调 `/dsh-dev-workbench` 下的 GET/POST | 固定前缀、只允许本机端口、沿用 `isSafeHostRoute` |
| `files.read` | 读当前工作区或插件 workspace 内的文件 | realpath 根边界、文件大小上限、二进制拒绝 |
| `files.write` | 写当前工作区或插件 workspace 内的文件 | 同上，加版本冲突/原子写 |
| `storage` | 插件自己的键值存储 | 命名空间 `plugin-state/<id>.json`，0600，单文件上限 1 MB |
| `ui.toast` | 显示宿主 toast | 只接受纯文本，长度上限 |
| `ui.openExternal` | 打开系统浏览器 | 只允许 http(s) |
| `events` | 订阅宿主事件 | 只转发白名单事件 |

初始不开放：`ssh`、`git`、`terminal`、`settings`、`screenshot`、`clipboard.write`。确有需要时再加能力，并在设置页显示授权说明。

### 6.5 ID 与数据迁移

- `WorkbenchId` 从联合类型改为 `string`；内置 ID 仍保留 `dev` / `design` / `memory`。
- 新增 `BuiltinWorkbenchId` 类型，供主进程和内置清单使用；外部插件只校验格式和唯一性。
- `WORKBENCHES` 从静态数组改为 `buildWorkbenchRegistry()` 的结果；内置清单 + 外部 manifest 合并，按 `order` 排序。
- `person-workbench.workbench.v1`：未知 ID 回退到 `dev`，不删除原值；下次插件恢复时还能命中。
- `person-workbench.workbench-sessions.v1`：保留未知 key；只清理格式非法或长度异常的条目。
- 会话中心树改为从 registry 生成；`dev` 仍按项目分组，其他工作台不分组。
- `ensureWorkspace(id)` 改为接受 `string`，只对 `workspace: true` 的插件创建 `userData/workbenches/<id>`；ID 必须匹配白名单或已安装 manifest。
- `APP_CAPABILITIES` 保留内置能力；插件可以在 manifest 里声明 `capabilities` 用于记忆页展示，但不要把它当成运行时授权。

## 7. 加载方式

### 7.1 P0：静态 registry（建议先做）

目录：

```
src/renderer/src/workbenches/
  registry.ts          # 合并内置 manifest + 外部 manifest
  host.ts              # mount/dispose/错误边界/能力包装
  types.ts             # 渲染层专用类型
  design/
    manifest.ts
    index.tsx
    styles.css
  memory/
    manifest.ts
    index.tsx
  dev/
    manifest.ts        # 指向现有 DevWorkbenchPane，不搬迁实现
```

实现：

- 用 `import.meta.glob('./workbenches/*/manifest.ts', { eager: true })` 收集 manifest。
- 用 `import.meta.glob('./workbenches/*/index.tsx')` 懒加载组件；Vite 会按目录自动 code split。
- 内置 `dev` 仍在 registry 里，但 `builtIn: true`，实现仍指向 `DevWorkbenchPane`。
- 新增工作台 = 加一个目录 + manifest + 组件；`App.tsx` 不再改。
- 开发态 Vite HMR 能热更新组件；生产仍要重新构建，但不需要改核心分支。
- 这不是运行时安装，只是“可插拔模块”。

P0 的验收标准：

- 加一个空工作台目录后，tab 自动出现，无需改 `App.tsx`。
- 删除目录后，tab 自动消失；已有会话映射不崩。
- `dev` / `design` / `memory` 行为与现在一致。
- 会话中心树、能力清单、`ensureWorkspace` 都从 registry 取数据。

### 7.2 P1：运行时加载（可选）

插件包：

```
plugins/workbenches/<id>/
  manifest.json
  client.js
  style.css
```

主进程：

1. 启动前 `protocol.registerSchemesAsPrivileged([{ scheme: 'pw-plugin', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])`。
2. `app.whenReady()` 后 `protocol.handle('pw-plugin', ...)`，从 `userData/plugins/workbenches/<id>`（或内置 `plugins/workbenches`）读文件。
3. 路径校验：拒绝 `..`、绝对路径、符号链接逃逸；只允许 `manifest.json`、`client.js`、`style.css`、`assets/`。
4. MIME 只允许 `text/javascript`、`text/css`、图片；其他 404。
5. 渲染层 `import('pw-plugin://<id>/client.js?rev=<mtime>')`；宿主缓存模块。
6. 卸载时 `dispose`、移除 DOM/style、清掉模块引用；ESM 本身不能真正从内存卸载，接受少量泄漏，必要时重载窗口。
7. 设置页提供“启用/停用/重新加载”；停用只隐藏，不删数据。
8. 安装/卸载包时校验 manifest、`apiVersion`、`hostVersion`、ID 唯一性；Windows 文件锁导致删不掉时标记“重启后删除”。

CSP 需要相应调整（只在 P1 做）：

```
script-src 'self' pw-plugin:
style-src 'self' 'unsafe-inline' pw-plugin:
img-src 'self' data: blob: pw-plugin:
font-src 'self' data: pw-plugin:
```

仍然不要加 `'unsafe-eval'`，也不要允许远程 `http(s)` 脚本。

开发态：

- 内置插件走 Vite `import.meta.glob`。
- 外部插件可以用 Vite `server.fs.allow` 指向 `plugins/workbenches`，或由独立构建脚本产出 `client.js` 后走 `pw-plugin://`。
- 不建议让外部插件直接 import `src/renderer` 内部模块；只通过 `host`。

### 7.3 D 方案：Host 托管页面 + iframe（需要隔离时）

如果以后要接第三方插件，推荐：

- 插件 UI 由 DSH Host 插件（或独立本地服务）托管成一个页面，例如 `/dsh-dev-workbench/workbenches/design/index.html`。
- 壳里用 `<iframe sandbox="allow-scripts allow-forms">` 加载；不给 `allow-same-origin`，让它拿不到父页面的 `window.personWorkbench`。
- 插件通过 `postMessage` 请求宿主能力；父页面校验 `event.origin`、消息类型、参数，再转成 IPC。
- 优点：天然隔离、CSS/JS 不污染宿主、iframe 重载即可热更新。
- 代价：多一层消息协议；文件对话框、键盘快捷键、主题、剪贴板都要桥接；性能比原生 DOM 略差；插件页面自己的 CSP/鉴权要单独设计。

## 8. 安全边界

### 8.1 同源插件不是安全边界

如果插件代码直接 import 进主渲染层，它和宿主同源，能拿到 `window.personWorkbench`。即使新增了 `pluginHost.invoke`，也不能阻止恶意插件直接调用已有的 files/ssh/git API。因此：

- **内置/可信插件**：可以用同源加载，能力白名单是“组织约束”，不是硬安全边界。
- **第三方/不可信插件**：必须用 iframe（无 `allow-same-origin`）或独立 BrowserView/session，父页面做能力代理；不能直接 import 进主渲染层。
- 如果暂时不做第三方，P1 可以只支持“可信插件目录”，不要宣传为安全沙箱。

### 8.2 其他约束

- 不把 `ipcRenderer`、`contextBridge` 或主进程模块暴露给插件。
- `host.request` 只允许 `/dsh-dev-workbench` 前缀和本机端口，沿用 `isSafeHostRoute`（`src/shared/dev-workbench-route.ts:8-27`）。
- 文件能力必须走 realpath 根边界；不允许插件自己指定任意根目录。
- 插件存储只放 `userData/plugin-state/<id>.json`，0600，原子写；不写项目目录。
- 插件不能读系统凭据、SSH 私钥、DSH token；这些仍由主进程独占。
- 插件安装包不自动执行 `postinstall`；需要用户明确批准。
- 日志里不打印插件传入的敏感参数；错误信息截断。

## 9. 目录与改动清单

### 新增

| 文件 | 作用 |
| --- | --- |
| `src/shared/workbench-plugin.ts` | Manifest、Capability、内置 ID、校验纯函数 |
| `src/renderer/src/workbenches/types.ts` | 渲染层契约类型 |
| `src/renderer/src/workbenches/registry.ts` | 合并内置/外部 manifest，生成 tab 和会话树 |
| `src/renderer/src/workbenches/host.ts` | mount/dispose/错误边界/能力包装 |
| `src/renderer/src/workbenches/design/manifest.ts` | 设计工作台 manifest |
| `src/renderer/src/workbenches/design/index.tsx` | 设计工作台 UI（替代 `DesignPane`） |
| `src/renderer/src/workbenches/memory/manifest.ts` | 记忆工作台 manifest |
| `src/renderer/src/workbenches/memory/index.tsx` | 记忆工作台包装（复用 `MemoryPane`） |
| `src/main/plugin-host.ts` | P1：外部插件协议、安装/启停、能力桥 |
| `scripts/build-workbench-plugins.mjs` | P1：外部插件构建脚本 |

### 修改

| 文件 | 改动 |
| --- | --- |
| `src/shared/workbench.ts` | `WorkbenchId` 放宽为 string；保留内置 ID；`WORKBENCHES` 改为内置清单；`ensureWorkspace` 类型放宽 |
| `src/main/workbench.ts` | `ensureWorkspace(id: string)` 按 manifest/白名单校验，路径仍固定 `userData/workbenches/<id>` |
| `src/renderer/src/App.tsx` | 移除静态 pane import；tab 和渲染从 registry 取；localStorage 迁移；未知 ID 回退 |
| `src/renderer/src/lib/session-center-model.ts` | 树从 registry 生成，不再直接 import `WORKBENCHES` |
| `src/preload/index.ts` | P1：增加 `pluginHost.invoke`；P0 不改 |
| `src/main/index.ts` | P1：注册 plugin-host IPC / protocol；P0 不改 |
| `electron.vite.config.ts` | P1：CSP 放行 `pw-plugin:`；P0 不改 |
| `package.json` | P1：增加插件构建/校验脚本 |

### 不动的部分

- `DevWorkbenchPane` 的实现和布局。
- `dsh-dev-workbench` 的 Host API 路由和业务逻辑。
- 右侧 DSH webview、会话切换 bridge。
- 截图、SSH、环境、热更新等既有服务。

## 10. 迁移阶段

### P0：契约 + 静态 registry（建议本轮做）

1. 新增 `src/shared/workbench-plugin.ts`：manifest 类型、ID 校验、能力枚举、内置 ID。
2. 新增 `workbenches/registry.ts`：合并内置 manifest，生成有序工作台列表。
3. 把 `DesignPane` 改成 `workbenches/design` 的插件形状（先保持占位 UI 也行）。
4. `App.tsx` 改为从 registry 取 tab/组件；保留 `dev` 的实现不动。
5. 会话中心、`ensureWorkspace`、`APP_CAPABILITIES` 改为 registry/内置清单驱动。
6. 加迁移测试：未知 ID、缺 manifest、重复 ID、停用插件、会话保留。

验收：新增/删除一个工作台目录，不改 `App.tsx`，应用能正常启动和切换。

### P1：运行时加载（按需）

1. `plugin-host.ts`：manifest 读取、版本校验、启停、存储。
2. `pw-plugin://` 协议 + CSP。
3. preload 通用 bridge + main 能力校验。
4. 外部插件构建脚本；`plugins/workbenches/<id>` 目录约定。
5. 设置页“插件/工作台”列表：启用、停用、重新加载、卸载。
6. 热替换：dispose → 重新 import → mount；失败回退到错误卡片。

验收：不重启应用，启用/停用一个外部工作台，tab 出现/消失；插件抛错不拖垮应用；生产构建 CSP 仍禁止 `unsafe-eval` 和远程脚本。

### P2：第三方隔离（只有确实需要时）

1. iframe 沙箱 + postMessage 协议。
2. 安装包校验、版本/ABI 检查、能力授权提示。
3. 插件签名/来源信任（可选）。
4. 插件市场/远程分发（不建议当前阶段做）。

## 11. 测试与验收

### 单元测试

- manifest 校验：缺字段、非法 ID、重复 ID、错误 `apiVersion`、未知 capability。
- registry 合并/排序/停用过滤。
- `parseWorkbenchId` 对未知 ID 的回退。
- `isSafeHostRoute` 对插件的路由校验（复用现有测试）。
- 存储路径：`plugin-state/<id>.json`，拒绝 `..`、绝对路径、非法 ID。
- 文件能力：根边界、符号链接、大小上限。
- localStorage 迁移：旧值 `design`/`memory` 保留，未知值回退。

### 集成测试

- 内置三个工作台仍能切换；`dev` 布局/会话不回归。
- 加一个测试插件目录，tab 自动出现；删除后消失。
- 停用插件后 tab 隐藏，重新启用后会话恢复。
- 插件 `mount` 抛错 → 错误卡片；其他 tab 正常。
- 插件 `dispose` 后定时器/监听器不再触发。
- 会话中心树按 registry 显示，不出现已停用插件。
- `ensureWorkspace` 只给 `workspace: true` 的插件建目录。

### 端到端

- 设计工作台：打开 → 画布/素材占位 → 切走 → 切回，状态符合 `keepAlive`。
- 打包后：CSP 不报错，插件脚本能加载；非允许路径 404。
- 真实重启：禁用插件后重启，tab 仍隐藏；重新启用后恢复。

### 命令

- `npm run ci`
- `npm run typecheck`
- `npm run lint`
- `npm run build`
- 插件相关：`node --check`、`test/*.test.mjs`、`test/find.mjs`

## 12. 风险与未决问题

### 风险

- **安全**：同源插件能拿到全部 preload API；能力白名单不是硬边界。第三方必须 iframe。
- **React 双实例**：外部插件打包 React 会导致 hooks 报错；必须 external + 宿主注入，或改用 DOM 契约。
- **ESM 无法真正卸载**：热替换只能卸载 UI 和副作用，模块代码留在内存；频繁替换可能累积。
- **样式污染**：插件 CSS 必须命名空间化；否则会破坏宿主布局。
- **状态丢失**：热替换/切走卸载会丢 React 状态；用户需要接受，或插件自己持久化。
- **动态 ID 的连锁改动**：会话中心、能力清单、localStorage、workspace 都要改成数据驱动。
- **版本兼容**：插件 `apiVersion` 与宿主不匹配时必须拒绝加载，不能“先跑跑看”。
- **Windows 文件锁**：卸载/替换时 `client.js` 可能被占用，需要延迟删除。
- **性能**：所有插件都打进主 bundle 会变大；P0 用动态 import 按需加载，P1 用独立 bundle。
- **DSH 升级**：壳内插件宿主与 DSH 无关，升级风险较低；但 Host API 变化仍会影响插件。
- **测试成本**：插件生命周期、错误边界、权限拒绝、CSP 都需要真实构建验证，不能只跑单测。

### 未决问题

1. 是否允许第三方插件？如果不允许，P1 可以只做“可信目录 + 启停”，不做安装 UI 和沙箱。
2. 设计工作台的 UI 是原生 React，还是 iframe/Web 页面？原生体验好，iframe 隔离好。
3. 开发工作台是否永远内置，不参与插件化？建议是。
4. 初始能力集合是否只限 `dsh.request` / `files` / `storage` / `ui`？SSH/Git/terminal 是否永远不开放？
5. 工作台是否必须和 DSH 会话/workspace 一对一绑定？停用插件后会话是保留还是归档？
6. 插件停用后，`APP_CAPABILITIES` 里对应的能力是否还展示？建议隐藏，避免“看起来可用”。
7. 是否需要“工作台市场”或远程安装？当前阶段不建议。

## 13. 建议

1. **先做 P0，不先做运行时加载。** 设计工作台按插件形状落地，目录、manifest、host 契约先定；这一步风险低，能立刻减少 `App.tsx` 的硬编码。
2. **P0 不要改 `DevWorkbenchPane`。** 它 1700+ 行，和原生 API 深耦合，先作为内置插件保留，等契约稳定后再评估。
3. **P1 只在出现第 4、第 5 个工作台或外部扩展需求时做。** 运行时加载、协议、CSP、能力桥、启停 UI 是真正的工作量，不是“把文件挪个目录”。
4. **第三方插件从第一天就按 iframe 设计。** 同源 import 只适合可信代码，不要把它包装成安全沙箱。
5. **“热插拔”是基础设施，不是功能目标。** 如果只是要做设计工作台，P0 就够了；不要为了插件先造一套平台。

粗略工作量（不含设计工作台本身的画布/素材功能）：

- P0：小时级到 1 天，主要是契约、registry、迁移和测试。
- P1：数天级，主要是协议、CSP、能力桥、启停和真实构建验证。
- P2：周级，主要是 iframe 协议、安装/授权/签名。

## 14. 代码索引

| 主题 | 位置 |
| --- | --- |
| 工作台 ID / 清单 / 能力 | `src/shared/workbench.ts:8`、`:23-45`、`:49-59`、`:90-196`、`:363-366` |
| App tab / 渲染 / 存储 | `src/renderer/src/App.tsx:29-35`、`:51-89`、`:1017-1054`、`:1056-1075` |
| 会话中心树 | `src/renderer/src/lib/session-center-model.ts:93-106` |
| preload API | `src/preload/index.ts:46-323` |
| main IPC | `src/main/index.ts:145-249` |
| 沙箱 / webview 限制 | `src/main/index.ts:357-363`、`:421-438` |
| CSP | `electron.vite.config.ts:16-23` |
| 工作台路由校验 | `src/shared/dev-workbench-route.ts:8-27` |
| 壳内 workspace | `src/main/workbench.ts:334-340` |
| DSH Host 插件入口 | `plugins/dsh-dev-workbench/index.js:362-394` |
| DSH client bridge | `plugins/dsh-dev-workbench/lib/client.js:1-87` |
| 设计工作台占位 | `src/renderer/src/DesignPane.tsx:1-21` |
| 设计工作台后续 | `docs/handoff-current.md:675`、`:683` |