# person-workbench

Electron 桌面壳，内嵌官方 DeepSeek Harness Web UI。左侧是原生开发工作台（文件树、发布、运行/预览），右侧是 DSH 聊天；壳只做窗口、引擎生命周期和后续的场景/控制台扩展，不 fork DSH。

## 运行

```powershell
npm install
npm run dev
```

右侧 DSH 首次启动需要登录一次，登录态在独立 profile：

```
%APPDATA%\Person Workbench\dsh
```

左侧原生工作台通过主进程 IPC 调 `dsh-dev-workbench` 插件的 Host API，不再加载第二个 DSH webview。插件需要先链进 profile：

```powershell
npm run link:dev-workbench
```

默认从 `..\plugins\dsh-dev-workbench` 链接；插件在别处时用 `PERSON_WORKBENCH_DEV_PLUGIN` 指定。

构建并预览生产产物：

```powershell
npm run build
npm start
```

要求：

- 构建用 Node 22+。
- DSH 引擎需要 Node 24.9+。默认依次尝试 `PERSON_WORKBENCH_DSH_NODE`、`DSH_NODE`、本机 DSH Desktop 自带 Node、PATH 里的 Node。
- DSH 引擎包 `@deepseek-ai/dsh@0.2.2-rc.5` 随项目安装。

## 左侧开发工作台

- 工作区：默认跟随 DSH 最近工作区；可下拉切换或打开任意文件夹。
- 聊天关联：选中目录后自动登记/复用该目录的 DSH workspace，并打开上次会话（路径 → sessionId 存在 localStorage）；不需要再在 DSH 里手动建工作区。左右会话切换由插件 client 的 `uiWorkspace.openSession` 完成，不刷新页面。
- 文件：目录树按深度拉取、节点内递归展开；搜索按文件名命中；双击文件用系统默认程序打开。
- 发布：读取插件已有的 Git 信息与部署目标；支持提交、推送、拉取、配置远端、构建、按目标部署。
- 运行：工作区根目录本身不可启动时（例如 `D:\project`），用预览工具条里的目标下拉选可运行子目录；启动/停止/自检/构建/部署都作用于当前目标。前端项目在内嵌 iframe 里预览，后端项目看日志。
- 布局：左侧文件树 + 中间运行预览；右侧上方发布卡、下方 DSH 聊天，两者默认各占 50% 且可上下拖；右栏宽度也可拖。
- 不包含：过程面板、思考、子 agent、插件五页签、内置代码编辑器。

提交由主进程直接执行 `git add -A && git commit -m <说明>`，提交说明由左栏输入；推送/拉取仍走插件后端，以便复用 Windows git 凭据。

## 热更新

- `src/renderer/**`：Vite HMR，改完直接生效。
- `src/main/**`、`src/preload/**`：electron-vite `--watch` 自动重建并重启 Electron。
- 主进程重启时 DSH 引擎会随之重启；登录态保存在同一个 DSH_HOME，不需要重新登录。
- 正常退出时 dev wrapper 会清理引擎，尽量不留后台进程。改 DSH 引擎自身代码时点顶部「重启 DSH」。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `PERSON_WORKBENCH_DSH_NODE` | 指定 Node 24.9+ 可执行文件 |
| `PERSON_WORKBENCH_DSH_HOME` | 指定 DSH profile 目录 |
| `PERSON_WORKBENCH_DSH_CWD` | 指定引擎工作目录，默认项目根目录 |
| `PERSON_WORKBENCH_DEV_PLUGIN` | 开发工作台插件源码路径，默认 `..\plugins\dsh-dev-workbench` |
| `PERSON_WORKBENCH_DEBUG=1` | 打开 Electron CDP 9334 |

## 结构

```
src/main/index.ts          窗口、webview 安全策略、IPC
src/main/dsh-engine.ts     拉起/重启 DSH，解析带 token 的地址
src/main/dev-workbench.ts  Host API 代理、打开文件/文件夹、git 提交
src/preload/index.ts       最小 contextBridge API
src/renderer/              React 壳：左原生工作台 + 右 DSH webview
src/shared/dev-workbench.ts 宿主数据契约
scripts/link-dev-workbench.mjs  把插件链进独立 DSH profile
```

## 检查

```powershell
npm run typecheck
npm test
npm run build
```