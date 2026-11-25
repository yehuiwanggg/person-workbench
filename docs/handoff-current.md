# person-workbench handoff

## 当前状态（2026-11-25）

- 新建项目 `D:\project\person-workbench`。
- Electron 主进程拉起 `@deepseek-ai/dsh@0.2.2-rc.5`，解析 stdout 里的带 token 地址，渲染层用两个 `<webview>` 加载同一个官方 DSH Web UI：左侧「开发工作台」，右侧「DSH」聊天。
- 左侧不是重写 UI：加载官方 DSH 页面后隐藏 DSH 侧栏、点开 `dsh-dev-workbench` 插件里的「开发工作台」面板；中间分隔条可拖动，默认右侧 420px，双击复位。
- 左侧/右侧使用独立 partition，避免两边 UI 状态互相覆盖；登录态在同一个独立 DSH profile。
- 渲染层 Vite HMR；主进程/preload 由 electron-vite `--watch` 重建并重启 Electron。
- 主进程重启会带走 DSH 引擎并重新拉起；登录态保留在独立 DSH_HOME。dev wrapper 在退出时兜底清理引擎。
- 顶部只有状态、重载、DevTools、重启 DSH；没有场景/worker 面板。

## 运行

```powershell
npm install
npm run dev
npm run link:dev-workbench
```

`link:dev-workbench` 在首次启动创建 profile 后执行一次，把 `..\plugins\dsh-dev-workbench` 链进 `%APPDATA%\Person Workbench\dsh\profiles\web`，并写入 profile 的 dependencies/bundles；插件不在默认位置时用 `PERSON_WORKBENCH_DEV_PLUGIN`。

Node 24.9+ 默认自动找 DSH Desktop 自带运行时；其他机器设置 `PERSON_WORKBENCH_DSH_NODE`。

## 已验证

- `npm run typecheck`
- `npm test`（4 个 URL 解析用例）
- `npm run build`
- 真实启动：Electron 窗口加载 `http://localhost:5174`，DSH webview 加载 `http://127.0.0.1:3180/`，官方 UI 正常出现登录页；截图 `.shots/shell.png`。
- renderer HMR：改 `App.tsx` 的品牌文字后页面更新，`window.__hmrProbe` 未丢失（不是整页刷新）。
- main watch：改 `src/main/index.ts` 的窗口宽度后 electron-vite 输出 `rebuild the electron main process successfully` 并重启 Electron；DSH 引擎 PID 随主进程变化后重新拉起。
- `npm start`（electron-vite preview）加载构建产物 `file:///.../out/renderer/index.html`，DSH webview 同样加载成功。
- 关闭窗口后 dev/preview 端口释放，`dsh-engine.json` 被清理，引擎不残留。
- 分栏：1440×900 下左侧 999px 显示开发工作台三列（文件/运行与预览/过程），右侧 420px 显示 DSH 聊天/login；左侧 DSH 侧栏（含收起时的图标栏）已隐藏，插件面板正常渲染；截图 `.shots/split-final2.png`。
- 拖动分隔条：pointer capture + 全窗透明遮罩，鼠标移进任一侧 webview 也不丢指针事件；移动按 rAF 合并、宽度从拖动起点计算，避免累积漂移；pointerup/pointercancel/blur/buttons=0/lostpointercapture 都会收尾，WebView 上松手不会粘住。
- 真实鼠标验证：420→540（向左跨进左侧 webview 后松手，随后移动鼠标宽度保持 540）、540→600（向右）、双击 600→420；高频 120 步采样到 81 次宽度更新，最大更新间隔 35ms，最终宽度 540。
- `npm run check` 全过（typecheck、4 个 URL 测试、build）。
- `npm run link:dev-workbench` 幂等：已链接时只重写 profile package.json。

## 已知限制

- 首次使用需要在 webview 里登录 DSH，登录态在独立 profile；左侧工作台不需要登录，右侧聊天需要。
- 左侧通过官方 DSH DOM 选择器隐藏侧栏、点击「开发工作台」，DSH 升级后可能失效。
- 左侧与右侧是同一个引擎、两个 webview 的独立 UI 状态；会话/项目联动未接，左侧固定 default-workspace。
- 1440 宽度下工作台三列偏紧；拖动分隔条或最大化窗口改善。
- 主进程热重启会重启 DSH 引擎（几秒），不会丢登录态。
- 未做安装包；`@deepseek-ai/dsh` 若打进 asar，spawn 需要 asarUnpack，当前只覆盖开发运行。
- 还没有场景标签、worker 控制室、审批/产物面板。

## 下一步

1. 左侧工作台与右侧 DSH 的会话/工作区联动（左侧当前固定在 default-workspace）。
2. 场景 JSON + 顶栏页签。
3. 把 DSH 会话面板按场景固定（sessionId）。
4. 接 worker 的任务/审批/产物入口。