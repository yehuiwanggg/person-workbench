# dsh-dev-workbench

`person-workbench` 的 DSH 宿主半边。工作台界面在 Electron 原生左栏，DSH 侧不再提供工作台视图、侧栏入口、停靠页签或开发态外壳。

DSH 侧只保留一个很小的浏览器 bridge：壳层切换项目/会话时，它负责把官方 DSH Web UI 切到对应会话。

## 组成

- `index.js`：Host 路由与服务/活动/发布能力，供 `person-workbench` 主进程通过 `http://127.0.0.1:<enginePort>/dsh-dev-workbench/*` 调用。
- `lib/detect.js`：包管理器选择与验证、框架/端口/小程序识别、`detectAt`/`collectProjects`。
- `lib/tree.js`：目录树读取与文件名搜索。
- `lib/shared.js`：通用工具（路径判断、JSON/文本读取、受控并发 `mapLimit`、`stripAnsi` 等）。
- `lib/client.js`：唯一保留的 DSH 浏览器代码。监听 `person-workbench:open-session`，调用 `uiWorkspace.openSession(sessionId)`；不注册任何视图、侧栏或槽位。
- `lib/*.js`：文件/Git/合并/记忆等纯 Node 辅助模块。

工作台 UI 不在这个插件里，相关说明看仓库根目录的 `README.md` 和 `docs/handoff-current.md`。

## 安装与重载

```bash
plugin_manager install_bundle .\plugins\dsh-dev-workbench
```

装好后 profile 的 `cordis.patch.yml` 会多一条 `include:dev-workbench`。改 `index.js` 后重载插件；改 `lib/client.js` 后刷新 DSH 页面。`package.json` 必须保留：

- `exports["./client"]`：让 DSH 加载最小 bridge。
- `dsh.client.immediately: true`：在壳层可能很早派发会话事件时也加载。

## 会话桥

`src/renderer/src/App.tsx` 在切换开发项目/工作台会话时：

1. 通过插件 `POST /session` 登记/复用 workspace 并拿到 `sessionId`；
2. 在 DSH webview 里派发 `person-workbench:open-session` 事件，`detail.sessionId` 为字符串；
3. `lib/client.js` 调 `uiWorkspace.openSession(sessionId)`。

`openSession` 接收普通 sessionId 字符串，不要传 `{sessionId}`，否则会被当成子 agent 地址。bridge 也补开 `window.__personWorkbenchLastSession`，避免事件早于插件 apply。

## 宿主接口

所有接口在 `/dsh-dev-workbench/*` 下，由 Host 自己注册到 `webServer`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 整份快照：projects、servers、jobs、activity、notify |
| GET | `/events` | SSE：hello / activity / mode / logs / state / server / session |
| GET | `/logs?id=&from=` | 增量日志 |
| GET | `/activity?after=` | 增量活动流 |
| GET | `/tree?path=&depth=` | 按深度读取目录树 |
| GET | `/tree?path=&limit=` | 读取单层目录按名称排序后的前 N 项，含 `hasMore` |
| GET | `/search?path=&q=` | 一次遍历查找文件名和内容，支持 `case`、`word`、`regex` |
| GET | `/find?path=&q=&limit=` | 文件名搜索 |
| GET | `/file?path=` | 只读文件预览 |
| GET | `/context?sessionId=` | 会话 → 文件夹 |
| GET | `/timeline?sessionId=&limit=` | 过程历史回放 |
| GET | `/transcript?sessionId=&limit=` | 会话 user/assistant 文本，留给集成 |
| GET | `/sessions?designPath=&memoryPath=` | 工作台会话中心：标题/项目/摘要/归档所需元数据 |
| POST | `/memory/extract` | 全局/项目记忆候选提炼；可选 `root` 做项目归属校验 |
| POST | `/memory/context` | 主进程推送全局记忆或项目记忆快照；GET 只回缓存根/全局条数 |
| GET | `/memory/trace?sessionId=` | 最近 20 条记忆注入 trace（不含正文） |
| POST | `/memory/search` | 记忆语义搜索（DSH 模型扩展查询 + 关键词排序） |
| GET | `/diff?sessionId=&seq=&index=` | 单文件逐行差异 |
| GET | `/diag` | 会话事件/能力诊断 |
| GET | `/workspaces` | DSH 工作区列表 |
| GET | `/fs?path=` | 列子目录 |
| GET | `/scan?path=` | 只探测文件夹，不保存 |
| GET | `/inspect?path=` | 探测单个文件夹 |
| POST | `/workspace` | 工作区新增/修改/删除 |
| POST | `/server` | 起停本地服务 |
| POST | `/build` | 后台构建 |
| GET | `/snapshots?id=\|path=` | 产物快照 |
| POST | `/git` | 配置 Git 远端 |
| POST | `/git/action` | Windows git push/pull |
| POST | `/git/source-control` | 提交/合并/历史等 Git 操作 |
| POST | `/session` | 为目录登记 workspace 并建会话；默认复用该目录最近的根会话，传 `reuse: false` 强制新建 |

请求只接受本机来源、JSON 写入和 256 KiB 以内 body，响应 `cache-control: no-store`。

## 访问限制

Host 路由由 DSH 的 `webServer` 注册，另有三层限制：

- 只接受本机 loopback 来源；`DSH_DEV_WORKBENCH_ALLOW_REMOTE=1` 才关闭该检查。
- `Host` 只放行 `127.0.0.1`、`localhost`、`::1`（含方括号和 IPv4 映射形式）；带端口时必须等于本次请求的 `socket.localPort`，否则 403。
- 写请求只接受 `application/json`，body 上限 256 KiB；响应不带 CORS 头。

`Host` 校验用于挡 DNS rebinding：攻击者可以把域名解析到 127.0.0.1，此时 socket 来源仍是本机，只有 `Host` 能看出请求原本指向外部域名。没有 token 的接口不要暴露到局域网。

## 状态文件

`~/.dsh/dev-workbench/state.json`，`version: 2`。只有 `path` 是必需的；运行中的服务不落盘，重启视为未启动。写盘走 tmp + rename。

## 测试

```bash
node --check index.js
node --check lib/client.js
node --check lib/detect.js
node --check lib/tree.js
node --check lib/shared.js
node test/find.mjs
node test/memory.test.mjs
node test/reliability.test.mjs
node test/session-status.test.mjs
node test/port-claim.test.mjs
node test/tree-port.test.mjs
node test/shared.test.mjs
```

`person-workbench` 根目录的 `npm run check` 会跑 typecheck、主程序测试、本目录的 host-guard/find/port-claim/session-status/memory/reliability/tree-port/shared 测试、原生抓屏冒烟和 build。

## 限制

- 只支持 Windows x64 的本地开发；远程访问默认关闭。
- 工作台 UI、文件树、预览、Git 弹窗和记忆页都在 Electron 壳里；DSH 侧不再渲染这些界面。
- DSH 侧最小 bridge 依赖官方 `uiWorkspace` 服务；DSH 升级如果改了这个服务，会话切换需要重新适配。
