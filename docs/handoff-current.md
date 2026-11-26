# person-workbench handoff

## 当前状态（2026-11-26）

- 新建项目 `D:\project\person-workbench`。
- Electron 主进程拉起 `@deepseek-ai/dsh@0.2.2-rc.5`，解析 stdout 里的带 token 地址；右侧 `<webview>` 加载官方 DSH Web UI，保留原生聊天/登录/会话。
- 左侧已从「第二个 DSH webview + 隐藏侧栏」改为原生 React 开发工作台：
  - 工作区下拉/打开文件夹、目录树、文件名搜索；
  - Git 提交/推送/拉取/配置远端；
  - 构建、按部署目标部署、预览/日志、启动/停止/自检/清空；
  - 不包含过程、思考、子 agent、插件五页签或内置编辑器。
- 左栏通过 `src/main/dev-workbench.ts` 的 IPC 代理访问 `dsh-dev-workbench` Host API，渲染层不接触 DSH 端口/token。
- 中间分隔条保留：pointer capture + 全窗透明遮罩 + rAF 合并；默认右侧 420px，双击复位。
- 右侧仍使用独立 partition；登录态在同一个独立 DSH profile。
- 渲染层 Vite HMR；主进程/preload 由 electron-vite `--watch` 重建并重启 Electron。
- 2026-11-26 改为亮色主题：壳与原生左栏白底/浅灰侧栏，右侧官方 DSH UI 保持原样；`color-scheme: light`、BrowserWindow 背景色同步，表单/滚动条跟随亮色。截图 `.shots/light-theme-final3.png`。

## 运行

```powershell
npm install
npm run dev
```

首次启动后执行一次：

```powershell
npm run link:dev-workbench
```

把 `..\plugins\dsh-dev-workbench` 链进 `%APPDATA%\Person Workbench\dsh\profiles\web`，并写入 profile 的 dependencies/bundles；插件不在默认位置时用 `PERSON_WORKBENCH_DEV_PLUGIN`。

Node 24.9+ 默认自动找 DSH Desktop 自带运行时；其他机器设置 `PERSON_WORKBENCH_DSH_NODE`。

## 已验证

- `npm run typecheck` 通过。
- `npm test`（4 个 URL 解析用例）通过。
- `npm run build` 通过（main 15.84 kB、preload 0.89 kB、renderer 249.21 kB）。
- 真实启动 1440×900：左侧原生工作台渲染，右侧一个 DSH webview；工作区/文件树/发布/预览链路可用。截图 `.shots/native-left-final.png`。
- 真实工作区切换：默认 `default-workspace`；切到 `D:\project\person-workbench` 后目录树、Git 分支、探测到的启动命令（`npm run dev`）和预览地址都出现。
- 宿主 API 代理：`/workspaces`、`/context`、`/tree`、`/state`、`/workspace` 均经 IPC 实际返回；工作区自动登记成功。
- 运行/预览：临时 Node 项目经左栏「启动」拉起，状态变为「运行中」，内嵌 iframe 显示页面；`/stop` 后 3000 端口关闭。截图 `.shots/native-run-running2.png`；临时项目与工作区记录已清理。
- `gitCommit` IPC 在临时仓库实测成功：`test commit from ipc`，提交后 `git log` 可查；测试目录已清理。
- 左栏不再有第二个 DSH webview，DOM 中只有右侧一个 `webview`。
- 亮色主题真机截图 `.shots/light-theme-final3.png`：左侧白底、浅灰侧栏与分组头，右侧 DSH 白底；`npm run check` 仍全过。

## 已知限制

- 右侧首次使用需要登录；登录态独立，不与桌面版 DSH 共用。
- 左侧工作区暂不跟随右侧聊天会话切换；需要手动在顶部下拉/打开文件夹。
- 文件双击用系统默认程序打开，不支持内置编辑/宿主文件页签。
- Git 提交由壳直接执行，提交说明需手填；没有复用插件原来的 AI 生成提交说明。
- 发布目标读取插件已有配置；左栏暂不提供新增/编辑目标表单。
- iframe 预览受目标站点 `X-Frame-Options/CSP` 限制；前端 dev server 通常可用，后端项目看日志。
- 主进程热重启会重启 DSH 引擎（几秒），不会丢登录态。
- 未做安装包；`@deepseek-ai/dsh` 若打进 asar，spawn 需要 asarUnpack，当前只覆盖开发运行。
- 还没有场景标签、worker 控制室、审批/产物面板。

## 下一步

1. 左侧工作区与右侧 DSH 会话/工作区联动。
2. 场景 JSON + 顶栏页签。
3. 发布目标的新增/编辑表单。
4. 接 worker 的任务/审批/产物入口。