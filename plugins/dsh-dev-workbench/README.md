# dsh-dev-workbench

给 DeepSeek Harness 加一块个人开发工作台：跟着当前会话所在的文件夹走，起本地服务、内置浏览器预览、
看目录里哪些文件在变、点开文件只读看内容，推代码 / 触发 Jenkins / 跑 WSL 部署 / 调 HBuilderX 打包，
并在关键节点发微信通知。

入口在侧栏左下角（Settings 旁边，`sidebar.footer.action`），点一下把工作台开在右侧栏，
中间照常聊天；也可以在会话视图栏里点「工作台」整块看。

## 核心概念：一个文件夹就是一个项目

没有「新建项目、填一堆配置」这一步，也没有「选中哪个项目」这一步：**工作区就是你当前这个会话所在的文件夹**，
面板直接显示它的文件树；需要覆盖值或发布参数时，才给这个文件夹补一条记录。其余信息全部现读现用：

| 自动识别 | 来源 |
| --- | --- |
| 名字 | `package.json` 的 `name`，没有就用文件夹名 |
| 框架 | `next` / `nuxt` / `@sveltejs/kit` / `astro` / `@remix-run/dev` / `@angular/core` / `react-scripts` / `@vue/cli-service` / `vite` / `electron` / `express` / `koa` / `fastify` |
| 启动命令 | `scripts` 里按 `dev` → `start` → `serve` → `preview` 取第一条，按锁文件拼 `npm/pnpm/yarn/bun run <脚本>` |
| 端口 | `vite.config.*` / `next.config.*` 里的 `port: N`，否则按框架默认（vite 5173、astro 4321、next 3000、angular 4200…） |
| 仓库 | 向上最多 8 层找 `.git`（含 worktree/submodule 的 `gitdir:` 指针），读 `origin` 远端与当前分支 |
| 类型 | uni-app / Flutter / Django / Flask / Python / Maven / Gradle / Go / Node / 网页，决定列表里那个类型标签 |
| 能不能启动 | 探测到启动命令就给「启动」按钮：`python main.py`、`mvn spring-boot:run`、`flutter run`、`npm run dev` 等 |
| 缺依赖 | node 项目没有 `node_modules` 时，启动命令自动变成 `<包管理器> install && <启动命令>`（设置里可关、可改成自己的安装命令） |

自动识别每次读取 `/state` 都重算，不落盘：文件夹内容变了，面板下一次刷新就跟着变。
用户在设置页填的任何值都是**覆盖值**，优先级高于自动识别；留空即跟随识别结果。

运行配置（都是可选的覆盖值）：

- **启动命令**：留空用识别结果；填了就按这条跑。
- **安装命令**：留空用 `<包管理器> install`；没有依赖的项目可以填 `echo skip` 之类。
- **缺依赖先自动安装**：默认开启。开启时若 `node_modules` 不存在，启动命令会拼成 `安装命令 && 启动命令`，安装输出与启动输出在同一条日志里。
- **环境变量**：一行一个 `KEY=VALUE`，注入启动进程（`#` 开头是注释）。

## 安装

```bash
# 在 person-workbench 仓库根目录执行
plugin_manager install_bundle  .\plugins\dsh-dev-workbench
```

装好后在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里会多一条
`include:dev-workbench`（patch id `dev-workbench`）。宿主半边改完用
`set_plugin target=include:dev-workbench enabled=false` 再 `enabled=true` 重载；
只改客户端（`lib/client.js`）刷新页面即可。

## 怎么开、怎么关

0.6 起**没有「模式」这个概念**：工作台就是一个可以随时开合的面板，对话始终在中间。

1. 左下角「工作台」开关（`sidebar.footer.action`，图标常显）：开着显示「收起工作台」，关着显示「打开工作台」。
   打开时把中间面板让回对话——右边工作台、中间聊天，并排干活。
2. 会话标题栏的「收起工作台」（工作台打开时才出现的那条顶栏最右）。
3. 对话视图栏的「工作台」标签（它在的时候就是工作台；点「Chat」回到对话）。

外壳（顶栏工具条、底部状态条）跟着工作台开合走：工作台关着时一条都不渲染。

## 三种形态：对话视图 + 右侧停靠 + 整页

### 1. 对话视图「工作台」

会话视图栏（Chat / 轨迹 / 相册 那一排）里多一个**「工作台」**标签，注册在
`conversation.view`（list 槽，`replaceRisk: none`，一次显示一个）。点它，中间的对话区
换成工作台整块视图；点「Chat」就回到原对话，**同一个会话、同一个输入框，不切换、不丢上下文**。

### 2. 右侧停靠（左下角开关打开的那个）

工作台停靠在右侧栏（`sidebar.right.pane.tab`），中间对话原样保留。工作台打开期间，
窗口的上面和下面各多一条：

- **会话标题栏右端**（`conversation.session.header.utilities`）：当前工作区胶囊
  （点它打开工作台，显示 `名称 :端口` + 状态点）、启动/停止、预览、收起工作台。
- **输入框下方**（`conversation.composer.dock`）：工作区数、运行中服务数、改动文件数、子 agent 数。

对话本身属于宿主（`sidebar.chat.conversation` 是被内置聊天占用的单实例槽），插件无法把
对话搬进自绘页面，所以"开发时也能看着对话"是通过上面三处**追加**实现的：不改宿主布局，也不遮挡控件。

### 3. 整页

如果宿主的右侧栏服务（`sidebarRightTabs` / `sidebarRight`）不可用，会自动退回
**整页工作台**（侧栏里那个图标），功能一致，只是没有并排的对话。

**工作区不用你填**：工作台跟随当前会话所在的文件夹（宿主 `/context` 三级回落：
工作区注册表 → 会话目录 → 当前活动目录）。没登记过的文件夹会自动接入一次，静默完成。

全屏形态没有顶部工具条：**文件框就是当前会话目录下的一棵树**（能启动的文件夹在行尾直接给「启动 / 停止」，按探测结果出现）；**标题就是项目切换**，点开是「工作区根 + 最近 10 个文件夹」，选中即把会话目录切过去；**运行与预览**按运行中的服务分页签，页签名带上一层目录（`water_service/frontend`、`ai-company/web`），同名的 web 不再混淆；**发布块只列配好的目标**，一个都没配时收成一条「还没有部署目标 · 设置」。

## 工作台里有什么：可拖拽的自由排布

**全屏形态（对话视图「工作台」/ 整页）是一块画布**，框不在流式列表里，而是各有自己的位置和大小：

| 框 | 作用 |
| --- | --- |
| 文件 | 当前会话目录的树：**默认全收起**，文件夹带 📂 与「▸/▾」，点一下才向宿主拉那一层（可以一直往下点，每层一次请求）；标题下是一条**文件名搜索**，输入即在项目根下按名字查（不跟选中的子目录收窄），`↑`/`↓` 选、回车打开、`Esc` 清空；能启动的文件夹在行尾给「启动 / 停止」（类型由宿主探测：web/app/python/java/go/node）；文件带类型图标（代码/样式/配置/文档/图片/脚本/数据）；被 AI 动过的文件带底色、圆点与 `+增/-删`；**点文件直接交给宿主的「文件」页签打开**（图片、PDF、视频、音频、Word/PPT 都能看能改），宿主没装那套插件时给一条提示 |
| 发布 | 顶部一行是 Git：只有检测到仓库才画提交 / 推送 / 拉取更新（没远端只留提交）；任何状态都能点「配置 Git 地址」（有远端时显示「改 Git 地址」）手填远端，没仓库会先 `git init` 再写 `origin`。点了提交会把一句明确的指令投给当前会话，由 AI 读 diff、写提交信息；推送/拉取由插件后端直接跑 Windows 的 git（能读 GCM 凭据，避免 AI 拐去 WSL 后卡在鉴权）；同一时间只允许一个 Git 动作，进行中四个按钮（含改地址）全部锁住并压暗，防连点；下面是要宿主直接执行的行 —— 一行一个动作，**只列已经配好的目标**，只显示「环境 · 类型 · 上次结果」，**完整命令挂在行的悬停提示里**（配了多环境目标就按目标渲染），点「执行」是**先构建再发布**（勾「跳过构建」可只发布），构建状态与上次部署结果显示在这一块顶部；一个目标都没配时只剩一条「还没有部署目标 · 设置」；Jenkins 任务名、部署命令、打包命令能从仓库推出来时自动预填（`Jenkinsfile` / `Dockerfile` / compose / uni-app 的 `build:app`），手填值优先 |
| 运行与预览 | 跑着几个服务就有几个页签（名字取相对工作区根的最后两段，同名的 web/frontend 用上层目录区分，悬停看完整路径）：**前端项目（web/app）给「浏览器」页签**，iframe 预览 + 新窗口打开；**后端项目（python/java/go/node 常驻进程）只给「终端」页签**，顶部显示当前命令、下面是 stdout/stderr 实时尾巴；工具栏收成图标（构建 / 测试 / 启停 / 清空），页签前有状态点；启动或装依赖时改成转圈 + 状态字（启动中 / 安装依赖），终端和浏览器上方也会显示同样的进度 |
| 过程 | 思考 / 工具调用 / 用户消息 / 每轮改动 / 子 agent 按时间并成一条流（历史从会话日志回放，实时取自宿主 `session/event`，不依赖聊天界面），自动滚到最新；顶部按「全部 / 思考 / 工具 / 改动」过滤；「全部」时按用户消息分轮，后续过程缩进在轮内；连续思考折成一行（点开看每一条，**每一条默认只露第一行，点开才整段换行**），只保留最近 80 条；回复正文只留在对话视图，不再混进过程流。**每轮结束的改动不再单开一块，而是在流里落一张「已编辑 N 个文件」卡片**：默认列前 4 个文件，超过 4 个可展开看完整列表；点文件行拿宿主 `workspaceChanges.diff` 的逐行差异，`+` 绿 / `-` 红；二进制与超大文件只提示。卡片只认 `workspace/changes` 汇总，工具调用（包括只读工具）不再被算成改动 |
| 子 agent 编排 | 从活动流里反推的启动/结束事件，分「运行中 / 已结束」两组 |
| 设置 | 不在画布上占位：**文件框标题栏和发布块各有一个「设置」**，打开右侧抽屉，**配置的是当前选中的那个文件夹**（子目录也行，没记录时保存会补一条），抽屉标题写着目录；里面是自动识别结果（只读）+ 运行配置（名字 / 启动命令 / 安装命令 / 端口 / 预览地址 / 自动装依赖 / 环境变量）+ 高级与发布 + 微信通知；**一个还没登记过的新文件夹也能配置**，第一次保存会顺手补一条记录；会话还没有目录时，空状态里同样有这个入口（先选文件夹再填） |

怎么布置：

- **拖标题栏**移动；**拖四边或四角**缩放，位置按 0.5% 吸附。缩放时相邻框联动：拖中间的框向左右/上下放大，贴着的框会同时缩小让位；拖小则邻框回填，松手不会留下空洞或互相压住。最小限制为画布 **12% 宽 × 8% 高**，邻框到下限就停住，不会把卡片压没。
- 位置和大小都是**百分比**，由 CSS 参与计算，所以画布多宽多高就铺多满，不依赖任何尺寸测量。
  默认按三列铺满：**左列 19.6%（文件 58% → 发布 41.1%）、中列 59.4%（运行与预览占满整列）、
  右列 19.2%（过程 75.9% → 子 agent 编排 23.2%）**。
- 布局按工作区路径记在 `localStorage` 的 `dsh-dev-workbench:tiles:v6:<路径>`，刷新、重启都还在。
- 右上角「重置布局」回到默认三列。
- 拖动中会在预览 iframe 上盖一层透明遮罩，否则指针一进 iframe 就收不到 `pointermove`，框会卡住。

**聊天在哪**：插件不重画聊天记录、也不去打开任何会话面板。「工作台」视图里只有工作台，想看对话就切回左上角的「对话」标签，页面底部的输入框一直在。

> 早期版本用像素布局（先量容器再算位置），容器在视图切换/侧栏开合时会变，量早一次就永久错位——
> 表现为「框只占左边一截、下面大片留白」。0.8.0 起全部改成百分比，这个问题从根上没了。

**右侧停靠形态（左下角开关打开的那个）不排布**：栏宽只有 360–460px，三列放不下，
所以停靠版保持单列竖排（文件 → 发布 → 运行与预览），设置同样从标题栏的「设置」抽屉进，
要看整块画布就点会话视图栏的「工作台」。

记录（覆盖项/发布参数）可以保存或移出，移出只删记录、不动磁盘文件；启动方式可选 cmd / powershell / wsl，默认 cmd。

## 宿主侧接口

所有接口都在 `/dsh-dev-workbench/*` 前缀下，由插件自己注册到 `webServer`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 整份快照：mode、projects（含 `detected`）、servers、builds（最近的 Jenkins 构建）、jobs（本机构建）、deploys（部署记录）、activity、notify |
| GET | `/events` | SSE 推送：hello / activity / mode / logs / state / server / session |
| GET | `/logs?id=&from=` | 增量日志（`from` 是已读行数），返回 `{lines:[{t,text}], total, status}` |
| GET | `/activity?after=` | 增量活动流（`after` 是 seq） |
| GET | `/tree?path=&depth=` | 文件区用：`path` 下最多四层目录树（跳过 `node_modules`、`.git` 等），`depth` 默认 2 |
| GET | `/find?path=&q=&limit=` | 文件名搜索：在 `path` 下按名字匹配（不区分大小写，全名 > 前缀 > 包含），跳过 `node_modules`、`.git` 等，广度优先最多 12 层 / 6000 个目录 / 40000 个文件 / 1.5 秒，`limit` 默认 40、最多 80；返回 `{ok, items:[{path,name,rel}], scanned, dirs, truncated, ms}` |
| GET | `/file?path=` | **只读**预览一个文件：只允许工作区目录内（越界 403）、超 512KiB 回 `tooLarge`、含 NUL 判二进制；否则回文本 |
| GET | `/context?sessionId=` | 会话 → 文件夹：工作区注册表 → 会话目录 → 当前活动目录，回 `{directory, source}` |
| GET | `/timeline?sessionId=&limit=` | 过程历史回放：读 `session.snapshotEvents()`，把 `user/message`、`assistant/message` 的推理、`tool/call`、`tool/result` 错误、`workspace/changes` 映射成与实时流同形状的条目（带 `srcSeq` 与 `at`）；从后往前扫到够 `limit` 条就停（默认 200，最多 400）；客户端的 `/timeline` 与 `/activity` 按 `srcSeq` 去重合并 |
| GET | `/user-messages?sessionId=&limit=` | 旧接口，界面已改用 `/timeline`：读 `session.snapshotEvents()` 里的 `user/message`，过滤时间采样与 system-reminder 等宿主内部提示，按文本去重，返回最近 `limit` 条（默认 8）；留给自定义集成 |
| GET | `/transcript?sessionId=&limit=` | 对话记录（界面不再使用，留给自定义集成）：`ctx.sessions.get()` → `session.deriveMessages()`，只投影 user/assistant 的正文与工具名；`sessionId` 省略时用最近有动静的会话。不返回工具输出正文（常常几千字） |
| POST | `/memory/extract` | 项目记忆提炼：body `{sessionId?, existing?, root?}`；读取会话 user/assistant 文本（过滤宿主注入、脱敏、截断到 24k 字），用 `ctx.llm.stream` 和当前默认模型生成最多 5 条 `rule/decision/gotcha/progress/note` 候选，每条带 `quote` 和会话证据；quote 必须逐字出现在 transcript，否则丢弃。传 `root` 时校验会话 cwd 在该项目内，防止自动提炼串项目。只返回候选，不写文件。模型错误/超时/非法 JSON 返回 502 |
| POST | `/memory/context` | Electron 主进程推送的项目记忆快照：body `{root, items}`；插件只按会话 cwd 最长前缀匹配后注入，不落盘。GET 同路径只返回缓存根/条数，便于诊断 |
| POST | `/memory/search` | 项目记忆语义搜索：body `{root, query}`；用当前 DSH 模型扩展查询词后与关键词评分合并，返回选中的 `ids`。模型不可用/超时/无快照时退回字面检索；不返回记忆全文，主进程按 id 回查 |
| GET | `/diff?sessionId=&seq=&index=` | 改动文件的逐行差异：转调宿主 `workspaceChanges.diff`，`index` 是 `summary.files` 下标（活动流里已带）；十秒超时，失败回 `{ok:false, error}` |
| GET | `/diag` | 诊断口：列出收到的会话事件类型、会话日志里的事件类型、最近的 `workspace/changes` 序号与宿主能力。客户端时间线突然少了某类条目时先看这里 |
| GET | `/workspaces` | 宿主已登记的 DSH 工作区列表（`{id, path, title, sessions}`） |
| GET | `/fs?path=` | 列子目录；`path` 为空时从用户主目录开始。同时回 `roots`（Windows 盘符 / POSIX `/`）、`home`、`crumbs`（从根到当前的面包屑），目录选择器靠这三样跨盘跳转 |
| GET | `/scan?path=` | 只探测不保存，返回 `{ok, detected}`，供选目录时预览 |
| GET | `/inspect?path=` | 只探测单个文件夹（不建记录），发布/设置块用它显示选中目录自己的仓库与命令 |
| POST | `/workspace` | `{action:'add', path, patch?}` / `{action:'update', id, patch}` / `{action:'delete', id}` |
| POST | `/project` | `/workspace` 的旧别名（无 id 走 add，有 id 走 update，delete 照旧） |
| POST | `/mode` | `{mode:'normal'|'dev'}` |
| POST | `/active` | `{id}` 设为当前工作区 |
| POST | `/server` | `{action:'start'|'stop', id}` 起停本地服务 |
| POST | `/notify` | `{webhook?, enabled?, text?}` 配置或试发 |
| POST | `/build` | `{id\|path}`：后台跑 `install（缺依赖时） && build`，立刻回一条 job；结果看 `/state` 的 `jobs` 与 SSE 的 `jobs` |
| POST | `/deploy` | `{id\|path, target, skipBuild}`：先构建再执行发布目标，构建失败就停；`target` 可以是部署目标 id，也可以是 `jenkins`/`ssh-deploy`/`wsl-deploy`/`hbuilder`；记录在 `deploys` |
| GET | `/snapshots?id=\|path=` | 这个文件夹的产物快照（最多 3 份，含文件数与体积） |
| POST | `/rollback` | `{id\|path, snapshotId?, target?}`：把一份产物快照盖回项目，再跳过构建部署一次；记录在 `deploys`（带 `rollbackOf`） |
| POST | `/git` | `{path, remote}`：手动配置 Git 远端；没仓库先 `git init`，已有同名远端 `set-url`，否则 `remote add`；只接受 http(s) / ssh / git 地址 |
| POST | `/git/action` | `{path, action:'push'|'pull'}`：由后端执行 Windows git（`push -u` / `pull --ff-only`），鉴权走 Windows GCM，失败时回具体输出 |
| POST | `/publish` | `{id, target:'jenkins'|'ssh-deploy'|'wsl-deploy'|'hbuilder'}`（Git 的提交走会话里的 AI，push/pull 走 `/git/action`） |
| POST | `/session` | `{path}`：为目录自动登记/复用 DSH workspace 并建一个会话，回 `{sessionId,workspaceId,cwd}`；person-workbench 左栏用它让右侧聊天跟随选中目录，用户不必在 DSH 里手动建工作区 |

### 请求策略（插件自己负责，webServer 不代管）

- 只答本机来源：`req.socket.remoteAddress` 必须是 `127.0.0.1` / `::1`；
  确实需要远程访问时设环境变量 `DSH_DEV_WORKBENCH_ALLOW_REMOTE=1`。
- 写入只收 `content-type: application/json`（跨站表单式请求带不了这个头）。
- 请求体上限 256 KiB，响应一律 `cache-control: no-store`。

之所以这么严：`/server` 能起任意命令、`/fs` 能列目录、`/publish` 能推代码，
任何一条放开都等于把本机执行权交出去。

## 状态文件

`~/.dsh/dev-workbench/state.json`（可用 `DSH_HOME` 改根目录），`version: 2`：

```json
{
  "version": 2,
  "mode": "normal",
  "activeProjectId": "",
  "notify": { "webhook": "", "enabled": true },
  "projects": [
    { "id": "...", "path": "D:/work/shop", "name": "", "shell": "cmd",
      "devCommand": "", "port": 0, "previewUrl": "",
      "jenkinsUrl": "", "jenkinsJob": "", "jenkinsUser": "", "jenkinsToken": "", "jenkinsInsecure": false,
  "sshHost": "", "sshUser": "", "sshPort": 0, "sshKeyPath": "", "sshCommand": "",
      "deployCommand": "", "hbuilderCommand": "",
      "createdAt": "...", "updatedAt": "..." }
  ]
}
```

只有 `path` 是必需的；`name` / `devCommand` / `port` / `previewUrl` 为空表示「用自动识别的」。
探测结果不进这个文件。写盘走 tmp + rename，进程重启后模式与工作区仍在；
运行中的服务不落盘，重启即视为未启动。

## 采集口径（AI 实时）

| 活动类型 | 来源 |
| --- | --- |
| 思考 / 回复 | `session/event` 的 assistant 消息（reasoning 与 text 分块抽取） |
| 工具 / 文件 | `session/event` 的 tool 调用与结果；`workspace/changes` + `workspaceChanges.summary()` 取改动文件 |
| 子 agent | `subagent/start`、`subagent/end` |
| 编排 | `workflow/start`、`workflow/phase`、`workflow/end` |
| 进程 | 本地服务起停、退出（含退出码）、每次发布 |
| 会话 | `api-session/status` |

## 开发说明

插件分两半：`index.js` 是宿主（路由、探测、子进程、活动流），`lib/client.js` 是浏览器侧
（纯 JS bundle，`window.__ModuleLoader__.load` 协议，只能 `require('react')`）。

```bash
node --check index.js && node --check lib/client.js   # 语法
node test/find.mjs                                     # 文件名搜索（真实临时目录，匹配/排序/跳目录/上限）
node test/smoke.mjs                                    # 客户端渲染冒烟（迷你 React + 假 fetch）
```

`test/smoke.mjs` 不依赖浏览器：它把真实的 `lib/client.js` 装进 `test/mini.mjs` 的迷你 React，
断言可拖拽排布（七个框同时在场、百分比几何、拖动改位置、重置布局）、设置块默认收起后展开的覆盖项、
文件名搜索（防抖请求、结果行、回车打开、Esc 清空）、文件树按需一层层加载（点文件夹才发 `/tree`）、能启动的文件夹带按钮、右侧栏停靠页（标签页类型注册、
打开工作台时中间面板回到对话、点开关会 `openTab`）这几条路径的渲染与请求体。
改客户端后先跑它，再看页面。

## 已知边界- 产物目录除了项目根下的 `dist/build/out/target` 等，也会看一层子目录（`frontend/dist`、`web/build`、`backend/target`），快照按相对路径保存与还原。
- WSL 通道的脚本是从 stdin 交给 `bash -l` 的，所以脚本里可以正常写 `$VAR`；不要把脚本整个塞进 `bash -c "…"`，`wsl.exe` 会先把 `$VAR` 当 Windows 环境变量展开成空。


- 预览用的是 iframe：目标站点发 `X-Frame-Options: DENY`（部分 dev server 的 HMR 守护页）会白屏，
  界面上给提示并提供「新窗口打开」。
- 端口优先用探测结果；运行中的进程还会从日志里认领 `localhost:PORT` / `127.0.0.1:PORT`。
- 文件预览交给宿主：宿主那边能看什么，这里就能看什么；宿主没有「文件」页签时本插件只给提示，不自己渲染文件内容。
- 能启动的文件夹由宿主 `/scan` 一次普查得出（最多 40 条、下探两层，跳过 `node_modules` 等目录）；没被框进来就自己填一条启动命令。
- Jenkins 触发后会自己在后台跟结果（队列项 → 构建号 → `result`，最多等 10 分钟），结果通过 `/state` 的 `builds` 与 SSE 的 `builds` 消息推给界面；远程实例需要本机能访问它的 HTTP(S)，自签证书要在「高级与发布」里勾「忽略证书校验」。
- 远程部署（SSH）用本机 `ssh` 客户端，`BatchMode=yes`：没配好密钥会立刻失败并原样显示 ssh 的报错，不做密码交互。
- 微信通知走企业微信群机器人 webhook；未配置或关闭时不发，失败信息会写进活动流与设置页。
- 语言跟随 `locale`，切换语言后需要刷新页面才完全生效（插槽 label 的 thunk 会重取）。

## 构建与部署

- **构建是独立动作**：`POST /build` 只跑 `install（缺依赖时） && build`，不启动服务、不占端口。运行与预览工具栏有「构建」按钮，状态就在旁边（`✔ 12s · dist`），失败显示退出码。
- **一键部署**：发布块每行「执行」= 先构建、再执行该目标；构建失败就停下，不把半成品推出去。产物已经好了可以勾「跳过构建」。
- **多环境目标**：在「设置 › 高级与发布 › 部署目标」里给同一个项目加多套目标（`env` + 类型 + 命令）。配了目标，发布块就按 `env · 名字` 一行一个；没配就还是原来那四个通道。目标里留空的字段回落到项目级配置，所以只需写差异部分。
- **产物快照 + 回滚**：每次构建成功都会把 `dist/build/out/target/...` 复制一份（每项目最多 3 份，存在 `~/.dsh/dev-workbench/artifacts`）。发布块出现「产物快照 … 回滚」，点它会先把**上一份**快照盖回项目，再跳过构建部署一次 —— 回的是已经推出去的那份产物，不是源码版本（源码要不要退由你决定）。
- **记录**：本机构建进 `jobs`，部署进 `deploys`（状态、耗时、detail、输出尾部）；两者都靠 SSE 推送，HTTP 立刻返回。
- 构建命令来自探测（`npm run build` / `mvn … install` / `cargo build` 等），也可以在「运行配置」里手填。

## 运行配置（构建 / 测试 / 环境变量）

每个工作区可以有自己的运行配置，设置块里填，留空就用识别出来的值：

| 字段 | 说明 |
| --- | --- |
| 启动命令 | 覆盖识别出来的启动命令 |
| 构建命令 | 启动前先跑这一步，失败就不启动 |
| 安装命令 | 缺依赖时跑，默认 `<包管理器> install` |
| 自动安装 | 关掉后缺依赖直接报错，不自动跑安装 |
| 测试命令 | 「测试」按钮跑它，结果写进活动流 |
| 环境变量 | 每行一个 `KEY=VALUE`，只对这一条命令生效 |

启动时是一串 `&&` 连起来的命令：安装 →（需要时）构建 → 启动，面板上的阶段 chip 会标出当前走到哪一步，
日志里也能看到 `[workbench] install/build/run` 分界线。

构建这一步不是每次都有：`.vite` / uni-app 这类 dev 服务自己会边编译边服务，默认不先构建；
Maven 聚合工程（要先 `install` 依赖模块）和只有 build+start 的项目才会先构建，用户在设置里显式填了构建命令也照填的来。

## 运行与预览怎么切

- 每个运行中的服务一个页签，页签名就是文件夹名。
- 每个服务各自记住自己的地址和视图；切页签就是切服务，地址栏、iframe、日志一起跟着换。
- 最近两个前端的 iframe 会保留着（当前 + 上一个），切回去是热的，不用重新加载。
- 地址栏回车或点「刷新」才会重新加载；只打字不会一直跳转。
- 前端（web / app）给「浏览器」，后端（python / java / go 接口类）给「终端」。

## 选中文件夹 = 换会话目录

在文件树里点一个文件夹，除了展开，还会把**这个会话的工作目录**切到它：

- 之后在对话里说「把这个项目的某个功能改一下」，文件工具和 `@` 引用都落在这个目录上，不需要再重复路径。
- 文件树的根仍然是会话最初的工作区，选中只是高亮 + 换目录，不会把上一级顶掉。
- 需要回到上层时，点树里的上层文件夹即可（每次点击都是一次切换）。
