# person-workbench 项目约定

- Electron + Vite + React；主进程拉起 `@deepseek-ai/dsh`，右侧 `<webview>` 嵌官方 DSH Web UI；左侧是原生工作台，经主进程 IPC 调 `dsh-dev-workbench` Host API。
- `dsh-dev-workbench` 插件源码随仓库放在 `plugins/dsh-dev-workbench`；改插件直接改这里，再重启 DSH 或重新 link。
- 不 fork DSH Web UI；需要裁剪时再局部注入，优先保持官方 UI 可升级。
- 壳保持薄：窗口、引擎生命周期、后续场景/控制台；不在壳里重写聊天。
- 左栏选中目录通过插件 `/session` 自动登记 workspace 并复用映射；右栏由插件最小 client 桥监听 `person-workbench:open-session` 后调 `uiWorkspace.openSession` 切换，不要改回 localStorage+reload；DSH 侧不要再加工作台视图/侧栏入口。
- 改 `src/renderer` 走 Vite HMR；改 `src/main`/`src/preload` 由 electron-vite 重启；DSH 引擎/插件宿主改动需重启 DSH。
- 环境解析放 `src/shared/environment.ts` 的纯函数；不要改 `process.env` 全局环境，也不要写用户全局 `.m2/settings.xml`。运行、构建、测试及 Maven 生命周期动作通过 Host `/server`、`/build`、`/maven` 的 `env` 字段注入，插件只接受允许列表里的变量。Maven 构建后的部署由用户手动执行。
- 工具链、仓库、项目覆盖都在环境设置里显式选择；Maven 项目没有独立仓库时阻止启动，不能静默落到 C 盘默认 `.m2`。
- P1 只做检测/选择/注入，不自动下载工具链；`mvnw` 目前只展示，不替换启动命令。
- Java 热更新只走 Maven + Spring Boot DevTools；编译先写 `target/.hot-reload-classes`，成功后才同步到 `target/classes`，失败时绝不能把半成品 class 写进运行目录，否则会出现服务 running 但接口 404。
- 不自己写 JVM agent，也不默认接 JRebel/HotswapAgent；热更新是 DevTools 热重启，应用状态会丢，结构变化需要完整重启。
- SSH/SFTP 密码和私钥口令必须走 `safeStorage`，不得写日志/明文文件；首次连接必须让用户确认 host key，指纹变化拒绝；上传/部署是手动动作，不做自动部署。
- Git 的「提交/推送/拉取」在源代码管理弹窗内直接执行：提交走插件 `/git/source-control {action:'commit'}`，推送/拉取走 `/git/action`；不再把提示词交给 DSH。打开弹窗前仍强检测 Git，缺失时弹安装卡。
- Git 不随应用打包；检测要兼容“装完 Git 但当前进程 PATH 未刷新”，至少查 `where git` 和常见 `Git\cmd\git.exe` 位置，不能只依赖 PATH。
- 文件树写操作只走 `files:*` IPC：名称/父目录/目标必须经 realpath 边界校验；根目录不能重命名/删除；删除只用 `shell.trashItem`（回收站），不做永久删除；运行目标目录保护在渲染层先拦。
- 交付前跑 `npm run check`、插件 `node --check index.js lib/client.js`、`test/find.mjs`、`test/memory.test.mjs`、`test/reliability.test.mjs`、`test/session-status.test.mjs`、`npm run doctor`，并真实启动确认 DSH 页面加载、左侧切项目时右侧 DSH 会话仍会切换。
- 重启桌面端走 `node scripts/restart-app.mjs --yes`（默认延迟 8 秒，先优雅退出再拉起；会中断当前会话）。只能在任务最后阶段、用户明确要求时执行，不能中途调用；`--dry-run` 只查看会结束哪些进程。
