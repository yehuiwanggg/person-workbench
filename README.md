# person-workbench

Electron 桌面壳，内嵌官方 DeepSeek Harness Web UI。左侧是既有的开发工作台插件，右侧是 DSH 聊天；壳只做窗口、引擎生命周期和后续的场景/控制台扩展，不 fork DSH。

## 运行

```powershell
npm install
npm run dev
```

左侧开发工作台来自 `dsh-dev-workbench` 插件。首次启动会创建独立的 DSH profile，然后执行一次：

```powershell
npm run link:dev-workbench
```

重启应用后生效。默认从 `..\plugins\dsh-dev-workbench` 链接；插件在别处时用 `PERSON_WORKBENCH_DEV_PLUGIN` 指定。

左侧不是重新实现的 UI：壳加载同一个 DSH 页面，隐藏 DSH 侧栏并点开插件里的「开发工作台」面板。它依赖官方 DSH DOM，DSH 升级后选择器可能需要跟着改；左侧与右侧的会话/项目联动暂未接。

构建并预览生产产物：

```powershell
npm run build
npm start
```

要求：

- 构建用 Node 22+。
- DSH 引擎需要 Node 24.9+。默认依次尝试 `PERSON_WORKBENCH_DSH_NODE`、`DSH_NODE`、本机 DSH Desktop 自带 Node、PATH 里的 Node。
- DSH 引擎包 `@deepseek-ai/dsh@0.2.2-rc.5` 随项目安装。

首次启动会打开官方 DSH 登录页；登录态保存在独立的 DSH_HOME，不与桌面版 DSH 共用：

```
%APPDATA%\Person Workbench\dsh
```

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
src/main/index.ts       窗口、webview 安全策略、IPC
src/main/dsh-engine.ts  拉起/重启 DSH，解析带 token 的地址
src/preload/index.ts    最小 contextBridge API
src/renderer/           React 壳：左「开发工作台」+ 右「DSH」两个 webview
scripts/link-dev-workbench.mjs  把插件链进独立 DSH profile
```

## 检查

```powershell
npm run typecheck
npm test
npm run build
```