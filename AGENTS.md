# person-workbench 项目约定

- Electron + Vite + React；主进程拉起 `@deepseek-ai/dsh`，右侧 `<webview>` 嵌官方 DSH Web UI；左侧是原生工作台，经主进程 IPC 调 `dsh-dev-workbench` Host API。
- `dsh-dev-workbench` 插件源码随仓库放在 `plugins/dsh-dev-workbench`；改插件直接改这里，再重启 DSH 或重新 link。
- 不 fork DSH Web UI；需要裁剪时再局部注入，优先保持官方 UI 可升级。
- 壳保持薄：窗口、引擎生命周期、后续场景/控制台；不在壳里重写聊天。
- 左栏选中目录通过插件 `/session` 自动登记 workspace 并复用映射；右栏由插件 client 的 `uiWorkspace.openSession` 切换，不要改回 localStorage+reload。
- 改 `src/renderer` 走 Vite HMR；改 `src/main`/`src/preload` 由 electron-vite 重启；DSH 引擎/插件宿主改动需重启 DSH。
- 交付前跑 `npm run check`，并真实启动确认 DSH 页面加载。