# person-workbench handoff

## 当前状态（2026-11-25）

- 新建项目 `D:\project\person-workbench`。
- Electron 主进程拉起 `@deepseek-ai/dsh@0.2.2-rc.5`，解析 stdout 里的带 token 地址，渲染层用 `<webview>` 加载官方 DSH Web UI。
- 渲染层 Vite HMR；主进程/preload 由 electron-vite `--watch` 重建并重启 Electron。
- 主进程重启会带走 DSH 引擎并重新拉起；登录态保留在独立 DSH_HOME。dev wrapper 在退出时兜底清理引擎。
- 顶部只有状态、重载、DevTools、重启 DSH；没有场景/worker 面板。

## 运行

```powershell
npm install
npm run dev
```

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

## 已知限制

- 首次使用需要在 webview 里登录 DSH，登录态在独立 profile。
- 主进程热重启会重启 DSH 引擎（几秒），不会丢登录态。
- 未做安装包；`@deepseek-ai/dsh` 若打进 asar，spawn 需要 asarUnpack，当前只覆盖开发运行。
- 还没有场景标签、worker 控制室、审批/产物面板。

## 下一步

1. 场景 JSON + 顶栏页签。
2. 把 DSH 会话面板按场景固定（sessionId）。
3. 接 worker 的任务/审批/产物入口。