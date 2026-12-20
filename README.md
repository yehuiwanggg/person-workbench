# Person Workbench

<p align="center">
  <img src="docs/assets/banner.png" alt="Person Workbench" width="100%">
</p>

<p align="center">
  <a href="https://github.com/yehuiwanggg/person-workbench"><img src="https://img.shields.io/badge/GitHub-yehuiwanggg%2Fperson--workbench-181717?logo=github&logoColor=white" alt="GitHub"></a>
  <a href="https://gitee.com/yehuiwang/person-workbench"><img src="https://img.shields.io/badge/Gitee-yehuiwang%2Fperson--workbench-C71D23?logo=gitee&logoColor=white" alt="Gitee"></a>
  <img src="https://img.shields.io/badge/License-MIT-green" alt="License: MIT">
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D4" alt="Platform: Windows x64">
  <img src="https://img.shields.io/badge/Electron-43-47848F?logo=electron&logoColor=white" alt="Electron 43">
  <img src="https://img.shields.io/badge/Node-22%2B-339933?logo=node.js&logoColor=white" alt="Node 22+">
</p>

**Person Workbench** 是 Windows 桌面 AI 工作台：Electron 外壳内嵌官方 DeepSeek Harness（DSH）Web UI，左侧是原生「开发 / 设计 / 视频 / 记忆 / 资源」工作台，右侧是 DSH 对话。壳只做窗口、引擎生命周期与场景协作，不 fork DSH。

三端仓库：**person-workbench（桌面端）** · [workbench-server（手机远程控制面）](https://github.com/yehuiwanggg/workbench-server) · [workbench-app（手机客户端）](https://github.com/yehuiwanggg/workbench-app)（Gitee 镜像：[person-workbench](https://gitee.com/yehuiwang/person-workbench)）

[项目发展计划](docs/项目发展计划.md) · [当前开发交接](docs/开发交接-2026-12-07.md) · [文档导航](docs/README.md)

## 界面

![视频工作台](docs/assets/screenshots/video-workbench.png)

![开发工作台](docs/assets/screenshots/dev-workbench.png)

![设置](docs/assets/screenshots/settings.png)

## 简介

- **左侧原生工作台**：开发工作台（文件树、项目卡片、构建、运行/内嵌预览、Git、SSH 终端、环境与 Java 热更新）、设计工作台、视频工作台、记忆、资源。
- **右侧 DSH 对话**：官方 DeepSeek Harness Web UI，跟随左侧选中的项目工作区切换会话。
- **手机远程**：登录 workbench-server 控制面并注册本机工作台后，可用 workbench-app 在手机上继续会话。

技术栈：Electron 43 · React 18 · TypeScript 5 · Vite · Node 22+（DSH 引擎需 Node 24+）。

## 运行

首次安装：

```powershell
npm install
npm run dev        # 先启动一次，创建独立 DSH profile；右侧登录后退出
npm run link:dev-workbench
npm run link:remote-plugins
npm run dev        # 重启后插件才生效
npm run doctor
```

`npm run link:dev-workbench` 把仓库内的 `plugins\dsh-dev-workbench` 链进 `%APPDATA%\Person Workbench\dsh\profiles\web`；`npm run link:remote-plugins` 把 `dsh-remote-bridge` 和 `dsh-remote-gateway` 链进去（网关插件负责监听 8791，缺链接时手机端会一直显示「中继离线」而 8791 没人监听）。插件源码随仓库提交，不需要另外安装。link 之后必须重启应用。

已经 link 过时只需：

```powershell
npm run dev
```

源码方式日常启动不用开命令行：双击根目录的 `启动.vbs`，它会隐藏窗口执行 `node scripts\start-app.mjs`（先补插件链接，再由 `electron-vite preview` 构建并启动），输出写到 `launch.log`。需要看启动日志时用 `启动.cmd`。首次仍要先完成上面的 `npm install` 和右侧 DSH 登录；插件链接启动器会自动补。免安装分发见下面的「便携版」。

右侧 DSH 首次启动需要登录一次，登录态在独立 profile：

```
%APPDATA%\Person Workbench\dsh
```

左侧原生工作台通过主进程 IPC 调 `dsh-dev-workbench` 插件的 Host API，不再加载第二个 DSH webview。

右侧 DSH 只保留对话：壳在 `dom-ready` 后注入 CSS，隐藏原生侧栏、会话标题栏和 view tab 条，以及侧栏收起后左上角残留的浮层「打开侧边栏」按钮，聊天流和输入框保留。DSH 侧不再注册工作台视图/侧栏入口，插件只保留会话切换 bridge；工作台入口只在左栏。这是对官方 DOM 的轻量裁剪，DSH 升级后若选择器失效，这些导航会恢复显示，不影响聊天功能。

顶栏「DSH设置」按钮打开 DSH 原生设置（默认落在账号与余额页，可切通用设置、模型、内置插件、Agent 预设），供应商、API Key 和模型列表都由 DSH 自己管理，壳不另存一份。这个入口依赖 DSH 侧栏账号菜单和设置页的 DOM/文案，升级后可能需要适配。

## 便携版（免安装）

```powershell
npm install
npm run portable
```

产物在 `dist\person-workbench-portable\`，把整个目录压缩或复制到目标 Windows x64 机器即可，不需要目标机器装 Node、npm 或 DSH：

- 双击 `启动.vbs`（隐藏控制台）或 `启动.cmd`（保留控制台，便于看错误）。
- 启动器会清掉 `ELECTRON_RUN_AS_NODE`，避免 Electron 被当成 Node 运行。
- 首次启动会在 exe 同级创建 `data\`：`data\session` 是 Chromium 会话，`data\dsh` 是 DSH profile。整个目录移动/升级时数据一起走。
- 首次仍需要在右侧 DSH 登录一次；插件已经从 `resources\app\plugins\dsh-dev-workbench` 自动复制并登记进 `data\dsh\profiles\web`，不需要再跑 `link:dev-workbench`。
- 便携包内置 Node 24 和 DSH 生产依赖，构建机需要提前 `npm install`；运行目标机器不联网安装依赖。
- 目录约 1.6 GB（Electron + DSH 运行时 + 依赖），没有安装器、没有代码签名、没有自动更新。升级时用新产物覆盖程序文件，保留 `data\` 即可。

便携版判定只看 exe 同级的 `portable.flag`；源码方式（`npm run dev` / `npm start`）不受影响，仍使用 `%APPDATA%\Person Workbench`。

## 启动画面

启动时先盖一层全窗启动画面，按真实事件推进，不是固定时间动画：

- 窗口就绪 4% → 检查/启动本地引擎 8%–18% → 拿到本次 token 45% → 引擎就绪 60% → DSH 页面 `dom-ready` 78% → 插件 Host API 可用 94% → 准备就绪 100%。
- 百分比是壳的里程碑，阶段之间只有短缓动；引擎启动慢时停在 18% 等待，不会假装修完。
- 完成态至少展示 1.8s，再停留 0.6s、淡出 0.52s；快速启动不会一闪而过，慢启动会等真实阶段。
- 引擎/DSH 启动失败时停在错误态，显示错误和「重试」；重试会重新启动 DSH。
- 画布是等距工作台装配动画，等待引擎时有缓慢巡检光；`prefers-reduced-motion` 下直接显示静态终态。
- 应用启动本身不下载依赖：Electron/DSH 依赖在 `npm install`/`postinstall` 阶段准备；Maven 依赖是项目运行阶段由 Maven 下载。启动画面不包含“下载依赖”阶段。

`design/launch/` 是同一画面的 HTML 原型，`LaunchScreen.tsx` 是接入真实进度后的 React 实现。

构建并预览生产产物：

```powershell
npm run build
npm start
```

要求：

- 构建用 Node 22+。
- DSH 引擎需要 Node 24.22.3+（24.x 系列）或 26.13.1+。默认依次尝试 `PERSON_WORKBENCH_DSH_NODE`、`DSH_NODE`、标准 Node 安装路径、本机 DSH Desktop 自带 Node、PATH 里的 Node。
- DSH 引擎包 `@deepseek-ai/dsh@0.3.0-rc.2` 随项目安装。
- `npm install` 时可能出现 `EBADENGINE`（DSH 要求 `^24.22.3 || >=26.13.1`，而构建 Node 是 22）：只要 `npm run doctor` 找到满足要求的运行时 Node，应用可正常运行。

## 左侧开发工作台

- 工作区：默认跟随 DSH 最近工作区；可下拉切换或打开任意文件夹。
- 聊天关联：右侧聊天跟随左侧选中的工作区根目录；中间预览的运行实例（子目录）只影响启动/构建，不会把聊天工作区切到子目录。选中目录后自动登记/复用该目录的 DSH workspace，并打开上次会话（路径 → sessionId 存在 localStorage）；不需要再在 DSH 里手动建工作区。左右会话切换由插件 client 的 `uiWorkspace.openSession` 完成，不刷新页面。
- 会话中心：顶栏「会话」按「工作台 → 项目」树列出跨项目历史，右侧按当前选中项显示会话，每页最多 10 条；默认选中当前工作台和当前项目，支持搜索（树计数同步过滤）、新建和本机归档。打开历史会话会切到会话所属工作台，跨项目开发会话还会把左侧项目根目录切过去。后台跑完一轮的工作台 tab 显示完成绿点。
- **记忆**支持全局和项目两个范围。新范围默认在对话后由 DSH 模型提炼新增内容，旧范围保留原来的开关。在「更多」中可以关闭自动提炼，或关闭自动写入改为人工审核。自动提炼会把脱敏后的对话片段和相关记忆摘要发给所配置的模型，可能产生调用费用。
  - 在列表或星图详情点 1～5 星，再点同一星取消。方向键选择，回车确认。未评分保持中性。1 星立即归档并停止后续注入，可撤销或在「已归档」中恢复。已经进入会话历史的文字不会被撤回。
  - 同类评分积累后用于指导提炼。检索优先匹配当前问题，参考评分、证据、实际使用与时效。评分高不会单独触发跨项目共享。
  - 低权重且超过 60 天未使用的自动记忆和过期进度会进入归档。满足清理条件且归档满 30 天后先预演，至少 24 小时后再复查删除。手工、明确要求记住和五星记录受保护。升级前备份不随当前库自动清除。
- 文件：目录按需展开，每次最多增加 40 项，超出时可点「加载更多」。磁盘变化只刷新受影响的已加载目录。搜索同时显示文件名和内容命中，结果受限时会提示。文件支持多 tab 预览（可同时打开多个文件，tab 上显示脏点，右键关闭/关闭其他/关闭右侧/全部关闭，关闭脏文件前确认）。预览按内容识别为文本/图片/二进制，面板可切「文本 / 十六进制 / 图片」；大文本只读虚拟滚动，按行窗口读取。双击文件用系统默认程序打开。右键文件/文件夹或标题栏 `⋯` 可新建文件/文件夹、重命名、移到回收站、在资源管理器显示、复制路径。操作按选中根目录的 realpath 校验，根目录本身不能重命名/删除，越界路径拒绝；删除走回收站，不是永久删除。
- 构建和 Git：项目卡片提供构建，Maven 项目支持 Clean 和 Install。构建产物可用于手动部署。Git 弹窗支持暂存、提交、修正上次提交、推送、拉取和配置远端。打开弹窗前会检测 Git，缺失时显示安装卡。
- 运行：在项目卡片上启动、停止和配置命令。工作区有未识别的项目时，点「配置项目」选择目录并填写命令。小程序也在项目卡片上配置和构建。文件树用于浏览、打开和管理文件。每个运行实例一个 tab，可同时保留多个应用，停止后 tab 和最后日志都保留，运行中需先停止再关闭 tab。前端项目在工作台中间的内嵌预览里打开，后端项目默认停在日志；服务地址出现后自动切到预览页。启动前端口已被占用时不会进入预览：必须先看到旧监听释放，本次进程真正接管端口后才切 `running`；旧实例残留会让新进程报 `EADDRINUSE` 并保持已退出状态。
- 包管理器：优先 `package.json` 的 `packageManager`，其次 `pnpm-lock.yaml` / `yarn.lock` / `bun.lockb` / `package-lock.json` 里 mtime 最新的一个；选中的命令会先执行 `--version`，不可执行时回退 npm 并在识别结果里标记回退。这样锁文件更新后不会继续拼错命令。
- 微信小程序：`manifest.json` 含 `mp-weixin` 且没有可用 H5 dev 脚本时识别为小程序（目录行尾 `▣`）。小程序不尝试网页预览，工具栏只保留「构建小程序」；构建产物在 `unpackage/dist/build/mp-weixin`，用微信开发者工具打开。
- 预览模式：前端项目可在「Web / H5」之间切换；每个运行实例记住自己的模式。H5 支持 iPhone 15 / iPhone SE / Pixel 8 / Galaxy S24 / iPad mini 预设，按设备逻辑视口渲染，并通过 `webContents.enableDeviceEmulation` 设置真实 DPR 和触摸；画不下时只缩显示比例。设备选择按实例存在 `localStorage['person-workbench.dev-h5-devices']`。
- 预览嵌在工作台中间：用 `<webview>` 而不是 iframe，页面留在面板内，但仍有独立 DevTools 目标；「DevTools」按钮或 F12 打开调试器，console/network/sources/断点都可用，也可「浏览器」交给系统浏览器。预览只加载回环 http(s)，无 preload、`sandbox` 与 `contextIsolation` 保持开启。
- H5 的「手机访问」用主进程选出的局域网 IPv4 生成二维码和地址，可复制。预览地址是 `127.0.0.1/localhost` 时会提示启动命令需要加 `--host 0.0.0.0`。
- 布局：左侧文件树 + 中间运行预览（顶部为实例 tab）；右侧上方服务器区、下方 DSH 聊天，两者默认各占 50%。三条分隔线都可拖：文件树/预览、预览/右栏、服务器/DSH；调整后的宽度和上下比例保存在本机 `localStorage['person-workbench.layout.v1']`，刷新或下次启动恢复；双击分隔线复位单项，窗口变小时自动收回，保证中间预览至少保留约 600px 操作宽度。布局属于当前安装/当前 Windows 用户，不跟项目或 DSH 会话绑定。
- 不包含：过程面板、思考、子 agent、插件五页签、内置代码编辑器。

### 服务器（SSH/SFTP）

右侧上方的「服务器」面板提供手动 SSH/SFTP 操作。

- 服务器：保存名称、主机、端口、用户；认证默认密码，也可切私钥（可选口令）。密码和私钥口令用 Electron `safeStorage` 加密后存在用户数据目录，列表接口不返回明文。表单里的「测试连接」会在保存前用当前填写的内容做一次临时连接，不落盘；已保存过指纹的主机会真正验证凭据，首次主机则提示先保存并连接确认指纹。
- 首次连接会显示服务器 SHA256 指纹，必须点「信任并连接」；之后指纹变化会拒绝连接，不会静默接受。服务器重装/轮换 key 后，用服务器栏的「指纹」清除旧指纹，再重新确认。
- 文件：浏览远端目录、上传本地文件、新建文件夹、删除；上传是手动选择文件，带独立上传队列和进度。
- 终端：上传/新建工具条横跨上方，文件与终端在工具条下方左右并排；终端随容器调整列宽/行高，右栏较窄时仍保持并排，拖宽右栏可获得更完整的终端。
- 边界：不保存 sudo 密码，不做端口转发、远程编辑或自动部署；上传/删除都需要服务器账号本身有权限。

Git 的「提交 / 推送 / 拉取」在 Git 弹窗内直接执行：打开弹窗前先强检测系统 Git（`where git` 加常见安装路径），缺失时弹安装卡；提交走插件 `/git/source-control`，推送/拉取走 `/git/action`，不再把提示词塞进 DSH 输入框；工作台不自动提交或强推。

## 手机远程

「设置 → 手机」登录控制面账号、注册本机工作台，并管理已授权设备。控制面地址可在该页修改（退出登录后），打包时也可用 `VITE_CONTROL_PLANE_URL` 注入默认值；未配置时默认本机 `http://127.0.0.1:8790`。手机客户端见 [workbench-app](https://github.com/yehuiwanggg/workbench-app)（[Gitee](https://gitee.com/yehuiwang/workbench-app)），控制面见 [workbench-server](https://github.com/yehuiwanggg/workbench-server)（[Gitee](https://gitee.com/yehuiwang/workbench-server)）。

## 系统状态

顶栏中间显示 `CPU · 内存 · 最满磁盘` 的占用；点击打开详情：CPU 每核、内存、各磁盘可用/总量、开机时长。每 3 秒刷新，窗口隐藏时暂停；磁盘枚举用 PowerShell 并缓存 30 秒，失败时退回当前盘。只做监控，不做磁盘清理或进程列表。

## 环境管理

左栏顶部的「环境」打开环境设置，P1 负责“检测 + 选择 + 注入”，不自动下载：

- 本地仓库：默认环境里的「本地仓库」就是 Maven 的本地仓库（例如 `D:\maven-repository`），依赖写这里，不碰用户全局 `.m2`；可以直接输入或选择目录。
- 默认环境：启动时检测 PATH 与常见安装目录里的 JDK、Maven、Node、Git；可手动添加 JDK/Maven 目录。默认环境被所有项目共用。
- 当前项目：默认跟随默认环境；取消「跟随默认环境」后，可只覆盖 JDK、Maven 或本地仓库，解析顺序是项目覆盖 → 项目环境 → 默认环境。
- 运行注入：启动/测试/构建时把 `JAVA_HOME`、`MAVEN_HOME`、`NODE_HOME`、`MAVEN_OPTS=-Dmaven.repo.local=...` 和前置工具链 `bin` 的 `PATH` 交给 Host 子进程；Maven 依赖写入配置的本地仓库。
- Maven 项目在没有本地仓库路径时会阻止启动，避免依赖写进 `C:\Users\<user>\.m2\repository`。
- 项目检测：打开目录时读取 `pom.xml` / `package.json` / `mvnw` / `gradlew`，显示 Maven/Node、Java 版本、Spring Boot 版本和 wrapper；Java 版本不匹配只警告，不阻止启动。

P1 范围是 Windows 本机、只检测和选择，不做工具链下载/解压/卸载；Maven wrapper 目前只参与检测展示，启动命令仍由插件的项目探测结果决定（通常是 `mvn`）。

## Java 热更新

运行工具条上有「热更新」开关，当前只支持 Maven + Spring Boot：

- 项目需要 `spring-boot-devtools`。检测不到时点开关会提示添加，左栏直接改 `pom.xml`，添加后需要重启一次应用。
- 开关打开后监听 `src/main/java`、`src/main/resources`，保存后防抖 400ms，用项目 JDK/Maven/本地仓库执行 `mvn -q -DskipTests compile`（有 `mvnw` 用 wrapper）。
- 编译输出先写 `target/.hot-reload-classes`，成功后才同步到 `target/classes`，由 DevTools 触发重启。编译失败不会把半成品 class 写进运行目录，旧进程继续服务，不再出现“服务 running 但接口 404”。
- 状态在按钮上显示：监听中、编译中、编译成功、编译失败；失败时悬停可看最后几行错误。
- 这是 DevTools 热重启，不是 JRebel 那种类替换：重启期间应用状态会丢，改方法签名/新增 Bean 等结构变化需要等完整重启；Gradle、HotswapAgent、DCEVM 暂不支持。

真实验证：临时 Spring Boot 3.3.2 / Java 17 项目（端口 3061）改 Controller `v4 → v5` 自动生效；故意写编译错误时 `/version` 继续返回旧值，修正后恢复 `v5`。

## 已知限制

- 本地单机应用；有便携目录但没有安装器、代码签名和自动更新。主进程仍信任渲染层传入的 `gitCommit` 路径；`openPath` 已限制为当前工作区内的普通文件。
- 环境管理 P1 不做工具链下载/安装；`mvnw` 目前只展示，不会自动替换启动命令。
- 除 JDK/Maven 外，Node/Git 只做检测并注入 `NODE_HOME`/前置 PATH，不提供 per-project 选择界面；Git 不随应用打包，需要系统安装，提交/推送前会检测并给出安装入口。
- Java 热更新只覆盖 Maven + Spring Boot + DevTools，是热重启而非 JVM 类替换；Gradle、JRebel、HotswapAgent、DCEVM 未接。
- SSH/SFTP 只做手动上传和终端，不做端口转发、远程编辑、断点续传或自动部署；host key 采用首次信任（TOFU），更换服务器/重装后需要重新确认。
- 聊天联动是单向的：左栏选目录会切右侧会话；右侧手动切换不会反推左栏。
- 文件操作只支持单选：没有拖拽移动、批量选择、永久删除；运行中或已打开 tab 的目录不能删除，需先停止并关闭。
- 生产依赖的 DSH 传递漏洞已用根 `package.json` 的 `overrides` 压到 0（`undici` 8.12.2、`@modelcontextprotocol/client` 2.3.0、`@modelcontextprotocol/server` 2.3.0、`cross-spawn` 7.1.2、`tar` 8.1.9、`fflate` 0.8.3）。这些是对 DSH 依赖树的强制覆盖，DSH 升级时需重新运行 `npm audit` 和真实启动验证，失效后删除。
- 渲染层有 CSP：生产 `script-src 'self'`、`connect-src 'none'`，开发放宽到 Vite 的 inline/eval 和本地 `ws`；预览窗口只允许本机回环 http(s)。
- 系统状态只做监控，不做磁盘清理/进程列表；Windows 磁盘枚举依赖 PowerShell，卷标不显示（避免控制台编码乱码）。

## 热更新

- `src/renderer/**`：Vite HMR，改完直接生效。
- `src/main/**`、`src/preload/**`：electron-vite `--watch` 自动重建并重启 Electron。
- 主进程重启时 DSH 引擎会随之重启；登录态保存在同一个 DSH_HOME，不需要重新登录。
- 正常退出时 dev wrapper 会清理引擎，尽量不留后台进程。改 DSH 引擎自身代码时点顶部「重启 DSH」。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `PERSON_WORKBENCH_DSH_NODE` | 指定 Node 24.22.3+（24.x）或 26.13.1+ 可执行文件 |
| `PERSON_WORKBENCH_DSH_HOME` | 指定 DSH profile 目录 |
| `PERSON_WORKBENCH_DSH_CWD` | 指定引擎工作目录，默认项目根目录 |
| `PERSON_WORKBENCH_DEV_PLUGIN` | 插件源码路径，默认仓库内 `plugins\dsh-dev-workbench`；只在开发插件本身时覆盖 |
| `PERSON_WORKBENCH_DEBUG=1` | 打开 Electron CDP 9334 |

## 结构

```
src/main/index.ts          窗口、webview 安全策略、IPC
src/main/dsh-engine.ts     拉起/重启 DSH，解析带 token 的地址
src/main/dev-workbench.ts  Host API 代理、打开文件/文件夹、git 提交
src/main/file-path.ts      文件操作名称校验与根目录边界
src/main/files.ts          文件/文件夹新建、重命名、回收站、定位 IPC
src/main/environment.ts    工具链检测、环境解析、环境设置 IPC
src/main/hot-reload.ts     Spring Boot DevTools 监听/编译/class 同步
src/main/ssh.ts            SSH 连接、SFTP、终端、凭据加密
src/main/ssh-ipc.ts        SSH IPC 注册
src/main/system.ts         CPU/内存/磁盘快照
src/main/system-ipc.ts     系统状态 IPC 注册
src/main/network.ts        局域网 IPv4 检测
src/preload/index.ts       最小 contextBridge API
src/renderer/              React 壳：左原生工作台 + 右 DSH webview
src/shared/dev-workbench.ts 宿主数据契约
src/shared/environment.ts   环境模型与纯解析函数
src/shared/hot-reload.ts    DevTools 检测、pom 修改、可监听文件过滤
src/shared/ssh.ts           SSH/SFTP 数据契约
src/shared/file-ops.ts      文件树写操作 IPC 契约
src/shared/layout.ts        布局默认值、localStorage 解析与宽度 clamp
src/shared/system.ts        系统快照类型与占用计算
src/shared/h5-devices.ts    H5 设备档案、手机地址转换
src/shared/network.ts       局域网地址选择
src/renderer/src/EnvironmentDialog.tsx  环境设置弹窗
src/renderer/src/SshPanel.tsx           服务器/文件/终端面板
src/renderer/src/SystemBadge.tsx        顶栏系统状态与详情弹窗
plugins/dsh-dev-workbench/ 随仓库的开发工作台插件（Host API + 最小会话桥，不含 DSH 侧界面）
scripts/link-dev-workbench.mjs  把插件链进独立 DSH profile
scripts/build-portable.mjs     生成免安装便携目录
scripts/doctor.mjs             安装与运行时自检
test/                         自动化测试：`npm test` 自动发现 test/*.test.ts 与插件 test/*.test.mjs
scripts/run-tests.mjs         测试发现与执行入口（新增测试文件不用改脚本）
```

## 检查

```powershell
npm run lint
npm test
npm run check
npm run ci
npm run doctor
```

`npm run check` 依次跑 typecheck、单元/插件测试、原生抓屏冒烟和 build；`npm run ci` 在它前面加 ESLint，CI 工作流（`.github/workflows/ci.yml`）也走同一条命令。测试由 `scripts/run-tests.mjs` 自动发现，Host 白名单、端口认领、会话状态、文件搜索、目录树、包管理器、日志着色、记忆星图都在里面。原生抓屏只在 Windows 跑，其它平台会明确输出 `skipped`；Windows 上 helper 缺失会失败并提示 `npm run build:native`。

## 许可

[MIT License](LICENSE) © 2026 yehuiwang
