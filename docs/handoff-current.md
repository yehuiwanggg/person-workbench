# person-workbench handoff

## 当前状态（2026-12-07）

- 2026-12-07 项目卡图标兼容按内容识别。主进程新增 `src/main/dev-workbench/project-icon-format.ts`：用 magic 识别 PNG/JPEG/GIF/WebP/ICO/BMP/SVG，不再依赖扩展名；SVG 先做安全清理（去脚本、事件属性、`foreignObject` 和外部引用，限制 512KB）再转 data URL；多尺寸 ICO 选择最接近 64px 的帧，PNG 帧直接输出 PNG，DIB 帧重新包成单帧 ICO 交给 Chromium 解码（不再经 `nativeImage` 解 BMP，避免多尺寸 ICO 回退第一帧）；`project-icon.ts` 的候选路径补 `favicon.svg/webp`、`icon.svg` 和 `<link rel=icon>`，并支持 `<link href="/...">` 在 `public`、项目根和 `src/static` 三处的解析；`src/static/app-icons/1024x1024.png`（uni-app App 图标）优先于模板 favicon，失败继续下一个候选。渲染层 `ProjectOverview.tsx` 的图标 effect 用 StrictMode 安全的 mounted 复位（首次 cleanup 后重新 setup 必须置回 true，否则开发环境下所有图标结果都会被丢弃），`<img>` 加 `onError`，加载失败或没有图标时回退首字母。验证：真实 fixture 的 SVG/WebP、`.ico` 实为 WebP、16/64/256 多尺寸 ICO、`logo.dat` 实为 PNG 均能显示或选中 64px 帧，文本冒充图片返回空并回退；实机 `yurun-zc-admin` 的 64×64 DIB 图标在卡片正常显示，`naturalWidth=64`、无 fallback；`npm run check` 329/329（typecheck 0、原生截图、build 成功）。
- 2026-12-07 项目卡片显示声明的 Node/Java 版本。检测在 `plugins/dsh-dev-workbench/lib/detect.js`：Node 读 `package.json` 的 `engines.node`，回退 `.nvmrc` / `.node-version`；Java 只对 Java 项目读 pom（`java.version`、`maven.compiler.*`、compiler-plugin `release`）或 Gradle（`sourceCompatibility`、`jvmToolchain`）。`DevDetected`/`DevRunnable` 透传 `nodeVersion`/`javaVersion`，项目卡片显示 `Node ≥24.9`、`Java 21` 这类胶囊，`title` 保留完整声明。只显示项目自己声明的版本，不用本机实际 JDK/Node 冒充；父 pom 继承、没有显式声明的模块不显示。新增 `test/project-runtime.test.ts`、`plugins/dsh-dev-workbench/test/declared-versions.test.mjs`。验证：ai-word 的 web/worker 卡片显示 Node 声明，yurun-zc-server 显示 Java 21，无声明项目不显示；`npm run check` 324/324（typecheck 0、原生截图、build 成功）。
- 2026-12-07 开发记录按项目拆分。工作区「开发记录」仍是总览；项目卡片新增「开发记录」入口，点进去后时间轴绑定到该项目根，顶栏显示「工作区 / 项目」并可返回工作区总览（`ProjectOverview.tsx`、`DevWorkbenchPane.tsx` 的 `recordProject/recordScope`、`record-scope.ts`）。项目入口只接受当前工作区内的项目，离开工作区自动回退；项目会话的续接/分支/删除都只作用于该项目记录。普通工作区会话（cwd 是工作区根）不能安全判断属于哪个子项目，仍归工作区级，不自动拆分；旧记录也不迁移。验证：项目卡片三个入口、web 项目空态、开启项目会话后节点写入 `D:\ai-word\person\web`、返回工作区总览与工作区原有节点均实机通过；`npm run check` 315/315（typecheck 0、原生截图、build 成功）。临时脚本/截图已删。
- 2026-12-07 开发记录返工完成。原原型只能记录「从开发记录面板开启的会话」，正常项目会话不入库，界面是深色平铺卡片列表。现在：① 普通项目会话通过插件广播 `{type:'development-record',sessionId,root,subagent}` 自动挂到项目主线，主进程只接受工作台登记过的项目根、忽略子会话（`src/main/dev-workbench/dev-workbench.ts`、`src/main/development-record/service.ts`）；② 首次打开空项目自动导入最近 12 个有标题的历史会话（`development-record:sync`），DSH 重启后通过持久化历史路由补齐事件，会话删除后仍可回看；③ 开发记录页重做为浅色纸白点阵 + 左侧日期轨 + 深青主干的纵向时间轴（`record-layout.ts`/`TimelineBoard.tsx`），分支挂父节点两侧，主线每次开发用一个比主干略粗的圆点标记，圆点可点选、经一条短连线连到会话气泡，支持缩放/拖拽/适应/回到当前/加载更早；④ 节点详情按回合分组，显示工具摘要、文件变更、结果、起止状态（`record-events.ts`/`RecordInspector.tsx`），可继续开发、新建分支、删除记录；⑤ 从节点开会话会把节点目标、上级、最近指令/结果/文件作为续接上下文注入首轮，验证模型确实收到；⑥ 会话停止但没发 `turn/end` 时用空闲广播兜底为「已停止」，不再永远显示进行中；⑦ 运行中节点的圆点与气泡有 4.8–7.8s 的缓慢呼吸/流光，结束后自动停；⑧ 编辑流按节点绑定的会话关联，气泡显示「编辑流 N」，点节点后在详情里看实时文件 diff（`useRecordLiveEdits.ts`/`record-live-edits.ts`），窄面板下详情自动堆到画布下方，不遮气泡。验证：`npm run check` 314/314（typecheck 0、原生截图、build 成功），插件 `node --check` 通过；真实 ai-word 项目导入 91 条历史事件/7 轮，继续开发成功注入上下文，普通新会话自动建档，分支创建/删除、适应视图、空分支清理均实机通过；另用真实 `write`+`Start-Sleep` 会话验证运行中圆点/气泡动画、气泡「编辑流 1」和详情实时 diff，结束后计数保留、动画停止。临时截图/脚本已删，测试节点与 `.record-live-check.txt` 已清理；概念图 `docs/assets/development-record-concept.png` 仍未跟踪，未提交。

## 历史状态（2026-12-06）

- 2026-12-06 文件树第一批收尾。隔离 Electron 实例验证目录初始加载 40 项、继续加载剩余项、同时搜索文件名与内容、外部创建／改名／删除后局部刷新，以及在两个临时工作区之间来回切换时右侧 DSH 重新选中并复用对应会话。文件编辑时重新点开仍保留原版本与草稿。拒绝覆盖或确认过程中再次发生外部修改时保留磁盘内容，确认覆盖当前版本后更新文件与草稿基线。`npm run check` 298/298，类型、原生截图冒烟和构建通过。插件语法及指定回归 40/40。`npm run doctor` 确认可运行，默认用户目录存在已退出的引擎记录，启动时会自动忽略。真机验收使用独立数据目录。

- 2026-12-05 工作台预览改为卡片弹窗 + DSH 可操作预览：项目视图不再内嵌 Web/H5 预览（移除 `.dev-browser`、QR 手机访问、`useWorkbenchPreview` 在项目区的挂载），卡片操作只留「预览」——打开 `components/PreviewModal.tsx` 的 webview 弹窗，支持拖动/8 向缩放、Web/H5、H5 设备、刷新、DevTools、系统浏览器打开，尺寸持久化；项目停止时按钮禁用。主进程新增 `src/main/preview-control.ts`：`PreviewControlService` 只监听 `127.0.0.1` 随机端口，token 写在 `%APPDATA%\\Person Workbench\\dsh\\.person-workbench-preview.json`，渲染层通过 `preview:register-guest` 把弹窗 webview 的 `getWebContentsId()` 注册给主进程，主进程用 `debugger.attach('1.3')` + CDP 真实鼠标/键盘/`Runtime.evaluate` 操作该 guest；支持 open/close/snapshot/click/type/press/eval/screenshot/console/refresh，截图落在 `userData/preview-shots/`。插件新增 `workbench_preview`（`lib/workbench/tool-preview.js`），读同一个控制文件，模型可以在对话里直接快照/点击/输入/截图当前预览；`prompt.js` 与 `skills/workbench/SKILL.md` 已加说明。纯后端项目也不再单独渲染 ServiceStatusPanel；终端/文件树/日志/编辑流/右侧 DSH 不变。验证：`npm run typecheck` 0、`npm run check` 279/279、build 通过、`npm run doctor` 通过；插件 `node --check` 通过，`test/preview-tool.test.mjs` 4/4；真实 Electron 用本地 fixture（5199）打开弹窗，`workbench_preview open/snapshot/click/type/eval/screenshot` 均通过，`clear` 由 Ctrl+A 改为 DOM `select()` 后中文覆盖正常；真实 DSH 对话里调用 `workbench_preview snapshot` 返回「页面：Preview Fixture / 地址：http://127.0.0.1:5199/」。截图 `.shots/preview-modal-final.png`。
- 2026-12-05 开发工作台项目卡片与真实终端：中间区域只有「项目卡片」和「文件预览」两种状态，顶部 tab 默认只有「项目」，打开文件追加文件 tab，关掉最后一个文件 tab 回项目卡片；没有应用预览、运行视图、ops 操作栏或返回按钮。卡片网格见 `components/ProjectOverview.tsx`，复用 `targetOptions`/`useWorkbenchActions` 的真实状态与动作，提供启动/停止、构建、预览、Git、Maven Clean/Install、热更新、终端；操作行按原型固定为左侧启动/停止，右侧依次「构建」文本、预览、Git、热更新、Maven Clean/Install、终端小图标，不再换行堆叠、不再有更多菜单；卡片最后一行优先显示最近一条业务输出（后端 `serverState` 的 `outputLast`，跳过 `[workbench]` 标记并截断 160 字），没有输出时回退到“尚未启动/正在启动/启动于 X/退出码 N”；卡片图标由主进程 `project-icon.ts` 从项目根内的 `index.html` rel=icon、`public/favicon.*`、`build/icon-*` 读取并转 64px data URL（只允许 png/jpg/ico，不读任意路径）；按文件内容解码而不是扩展名（兼容 jipei-web 把 JPEG 命名成 favicon.ico 的情况），图标请求用组件级 mounted 引用而不是每次 effect 的 alive 闭包，避免扫描状态刷新把已返回的图标丢掉。终端走 `main/local-terminal.ts` + `local-terminal-ipc.ts`（node-pty，PowerShell，cwd 校验、env 去掉 ELECTRON_RUN_AS_NODE），渲染层 `useLocalTerminals` + `components/LocalTerminalPanel.tsx`（xterm 6、按项目保留多终端、关闭运行中确认）。Maven 日志与构建日志拆开：构建日志过滤 `goal`，Maven 只进 Maven tab，Maven tab 只对 Maven 项目显示；日志抽屉保留在卡片下方，切工作区后会把选中项收回当前 root。验证：`npm run typecheck` 0、`npm run check` 284/284、`npm run doctor` 通过、插件 `node --check` 与 find/memory/reliability/session-status 通过；真机用 ai-word/jipei 两个工作区验证卡片渲染、启动/停止、Maven Clean 与构建日志分离（Maven 137 行、构建 45 行互不混）、浏览器/Git/终端；终端在项目目录执行 `pwd` 输出正确，多终端与切项目保留通过；截图 `.shots/workbench-projects-final.png`。
- 2026-12-04 修「Java 多模块第一次启动失败 / 猜错端口导致一直启动中」：① `lib/maven-plan.js` 在没有 `<root>/target/.workbench-maven.json` 基线时不再按 mtime 猜「已经编译过」，而是把所有兄弟模块 install 一遍——新克隆、换过本地仓库、刚 `mvn clean` 时仓库里没有兄弟模块构件，`spring-boot:run` 只会报 `ruoyi-xxx:5.6.2 is missing`；② install 命令必须带 `-am`，只选叶子模块时父 pom（ruoyi-common、ruoyi-modules 这类聚合 pom）不进 reactor，叶子模块读 artifact descriptor 会报 `ruoyi-modules:pom:5.6.2 (absent)`；③ 新增 `lib/listen-ports.js`（解析 `netstat -ano` 的 LISTENING 端口），`startServer` 记录启动前监听集合 `listenBefore`，日志出现 `Started XApplication` / 「启动成功」/ `Ready in N` 时置 `startupSeen`，watch 循环在「猜的端口一直连不上、但应用日志已说启动成功」时定期比较监听集合，把启动后新出现、能连上、不属于别的服务的端口认领为真实端口（日志写「端口 17888 没有监听，应用实际在 8080 上，已按 8080 打开预览」）——yurun-zc 的 dev profile 没写 `server.port`、实际跑 8080，探测给的却是 17888，旧逻辑因此永久停在启动中。测试：`test/maven-plan.test.mjs` 10 项（新增「第一次启动把所有兄弟模块装一遍」）、`test/listen-ports.test.mjs` 3 项；`npm run check` 270/270、build 通过。真机（`D:\yurun\yurun-zc-server`，已拉取到 `3212933`；本机只装了 JDK 17，项目要 21，已在 `D:\Dev\Java\jdk21` 放好 Temurin 21 并经 `/server` 的 `env.JAVA_HOME` 注入）：点启动后 build → run，`Started DromaraApplication in 14.185 seconds` 之后 24 秒内状态变 `running`、端口 8080、地址 `127.0.0.1:8080`，服务面板显示「运行中 / 监听端口 8080」，截图 `.shots/yurun-running.png`。注意：用户环境里的测试库在 `192.168.1.155`，本机在 `192.168.0.x` 网段、3306/6379 都不可达，本次改用本机同库 `yurun_zc` 验证启动链路，接远程库还需要那台机器可达。
- 2026-12-04 修「Java 后端每次启动都先全量 install，重启太慢」：`server.js` 原先把 `framework === 'spring'` 无条件当成「必须先构建」，聚合工程每次启动都跑 `mvn -pl <模块> -am -DskipTests install`（ruoyi 这类多模块要 1–3 分钟），而 `spring-boot:run` 本身只会编译改过的类。现在：单体 Spring 直接 `mvn spring-boot:run`，不再先 package；聚合工程只在兄弟模块的 `src/main` 比上次构建新时才 install，并且只装改过的模块（`mvn -pl a,b -DskipTests install`，不再 `-am` 把整条链重跑）。判断逻辑放新增的 `lib/maven-plan.js`：递归展开嵌套 `<module>`（ruoyi 的 `ruoyi-common` 下面才是 core/web 等），用 `<root>/target/.workbench-maven.json` 记录上次启动时的各模块源码时间当基线——git 检出会把所有文件 mtime 刷成现在，直接跟 `target/classes` 比会把整棵树误判成「全都改过」；进程非 0 退出时删掉基线，下次启动重新判断。工具口径同步改：`workbench_run` 超时文案从「启动未完成」改成「已交给工作台后台启动（构建或启动中）……不要自己在 shell 里另起一份，用 action=status 看进度」，返回里多一行 `步骤：build → run`；系统提示补一条「启动 Java / 多模块项目时构建可能要几分钟，工作台已经在后台起了」。验证：`test/maven-plan.test.mjs` 9 项、`npm run check` 266/266、build 通过；真机（重启单实例后走 3180 API）对 `D:\jipei\jipei-server`（32 个模块）启动返回 `command: mvn -pl jipei-admin spring-boot:run`、`phases: ["run"]`，没有 install；touch `ruoyi-modules/jipei-business` 里的一个 java 文件后再启动，命令变成 `echo [workbench] build && mvn -pl ruoyi-modules/jipei-business -DskipTests install && echo [workbench] run && mvn -pl jipei-admin spring-boot:run`、`phases: build → run`；把 mtime 还原后再次启动又回到只有 `run`。
- 2026-12-04 编辑流面板改成默认收起：`useCodeFlow` 的 `dismissed` 换成 `open`（默认 `false`），新编辑只更新操作栏上的「编辑流 N」计数，不再自动弹出浮层；点计数按钮才展开，面板里 `×` 收起、`清空` 清掉记录，切项目仍清空并收起。验证：`npm run typecheck` 0、`npm run check` 257/257；真机让 DSH 写一个 scratch 文件后，面板保持隐藏、按钮显示「编辑流 2」，点一下展开两张卡（含 `+2 / alpha / beta`），点 `×` 收起后按钮恢复，再点重新展开；截图 `.shots/editflow-closed-default.png`。
- 2026-12-04 修「服务已在别处启动、状态却一直停在启动中」：端口在启动前就已被占用（用户在 IDEA 或上一次会话里已经把服务跑起来）时，旧逻辑只接受「先看到端口释放、再由本次进程接管」，于是一路等到 30 分钟也不认领，界面永久停在「启动中」——而用户看到的是「其实是已经启动了的」。新增 `shouldAdoptExternalPort({ initialPortOpen, portReleased, reachable, childAlive, waitedMs, graceMs = 10000 })`（`lib/port-claim.js`）：watch 循环在「端口一直可达、本次子进程还活着、已经等过 10 秒」时把条目标成 running 并置 `external: true`，写日志「端口 X 启动前已在监听，按『已在运行（外部进程）』处理，本次启动未接管该端口」；`serverState()` 带出 `external`，服务面板多一枚「外部进程」标签（`ServiceStatusPanel.tsx` + `.dev-service-tag.external`），tab 显示运行中。子进程随后若真的报 EADDRINUSE 退出，状态照常翻成已退出，不会掩盖失败。验证：`test/port-claim.test.mjs` 补 4 项（宽限期内不认、端口已释放/不可达/子进程退出都不认）共 9 项全过，`npm run check` 257/257、build 通过；真机预占 17888 后启动 fixture（`node manage.py`），约 10 秒后 `/state` 变 `{ status: 'running', external: true, port: 17888 }`，面板显示「运行中 / 外部进程 / 17888 / 127.0.0.1:17888」，运行日志三条（启动前已被占用 → 等待 → 按外部进程处理），截图 `.shots/service-external.png`。
- 2026-12-04 内嵌预览的弹窗与自愈收敛：① `<webview>` 默认屏蔽 `window.open`/`target=_blank`，页面里点新标签页的按钮毫无反应——给 webview 加 `allowpopups`，主进程在 `did-attach-webview` 里用 `setWindowOpenHandler` 接管：回环地址开一个同 `PREVIEW_PARTITION` 的应用内新窗口（`openPreviewPopup`，1024×760，父窗口为主窗，弹窗里的链接沿用同一策略），外部链接仍交系统浏览器；DSH 自己的页面不走新窗口，避免把引擎页面复制出第二份。② 之前的空白自愈是 900ms 轮询、最多重载 3 次，对纯 canvas/慢渲染页面会误判并反复重载，反而更不稳；改成 `dom-ready` 先探测一次，仍然空白就等 4 秒再看一次，仍空白只刷新一次，之后不再自动动页面。③ 预览加载失败的横幅加「在浏览器打开」按钮（复用 `openPreviewExternal`），内嵌不成就一键去外部浏览器看。验证：`npm run typecheck` 0、改动文件 eslint 干净、`npm run check` 253/253；真机 fixture（127.0.0.1:5623，页面里有 `target=_blank` 链接）点一下后弹出应用内新窗口并显示 second page，主窗口预览不受影响；预览加载完成 10 秒内 `performance.timeOrigin` 不变（没有反复重载），加载遮罩正常消失；测试项目、fixture 目录与临时日志已清，工作区根目录还原为 `D:\yurun`。
- 2026-12-04 文件树显示产物目录：`lib/shared.js` 原来把 `target/dist/build/out/obj/bin/coverage` 一起放进 `SKIP_DIRS`，`lib/tree.js` 的 `readTree` 直接拿它过滤目录树，所以打完包树里永远看不到 `target` 和 jar。改成两份：`SKIP_DIRS` 仍给搜索/项目识别/发布扫描用（不翻产物），新增 `TREE_SKIP_DIRS = SKIP_DIRS - TREE_ARTIFACT_DIRS` 只给 `readTree`；`src/main/tree-watch.ts` 也从 `IGNORED_DIRS` 里把产物目录摘出来，改为「产物目录自身与它的直接子项（jar、dist 包）变化才刷新，更深的 class/静态文件变动忽略」，这样新打包的 jar 会实时出现在树里、删掉也会消失，构建时又不会刷整棵树。测试：`test/tree-port.test.mjs` 加「树显示 target/dist 但搜索仍跳过」、`test/tree-watch.test.ts` 加「jar 写入/删除会通知、node_modules 仍静默」；`npm run check` 253/253、build 通过。真机：`/tree?path=D:\yurun\yurun-zc-server&depth=2` 里 `ruoyi-admin` 带 `target`，展开后能看到 `classes/generated-sources`，放入 jar 后树里实时出现、删除后消失；截图 `.shots/tree-target.png`。
- 2026-12-04 修「服务启动成功但一直显示启动中」：yurun-zc 这类「先 `mvn install` 再 `spring-boot:run`」的项目要构建几分钟，旧的端口轮询只等 120 次 × 1.5s（3 分钟）就静默退出，状态永久停在 `starting`；日志兜底又只认 `host:port` 形式的横幅，Spring Boot 只打「Tomcat started on port 17888」，两条路都接不上。改法：① watch 循环只按进程是否还在收尾、最多等 30 分钟，并每分钟写一条「仍在等待端口 X」；② 抽出 `lib/log-port.js` 的 `loggedPortOf(line)`，让 `appendLog` 既认 `http://host:port`/`listening on host:port`，也认 `Tomcat|Netty|Undertow|Jetty … started on port N`，且不再把 JDBC 的 `jdbc:mysql://127.0.0.1:3306` 当服务端口；③ 认领逻辑抽成 `claimLoggedPort(id, port, host)`（仍过 `canClaimPort` 与「被其他实例占用」两道闸）。验证：`test/log-port.test.mjs` 4 项、`npm run check` 251/251；真机 fixture——只打 Spring 横幅 1.5s 内变 running，12 秒后才监听 13.7s 变 running，200 秒后才监听也在端口出现时翻成 running（日志里 60/120/180 秒各有一条等待提示，旧实现在 180 秒已放弃）。

- 2026-12-04 web 项目启动后预览自动出现：① `useWorkbenchPreview` 原来只靠 `ResizeObserver` 拿预览区尺寸，而 RO 在窗口被遮挡/最小化时不会回调，`previewStage` 会一直停在 0×0，`WorkbenchPreviewBody` 的 Web 分支因此不渲染 webview（只有 H5 分支不依赖尺寸），所以用户必须手动点「刷新预览」才看到页面；现在 effect 里先 `getBoundingClientRect()` 同步量一次，再补 60/160/320/640ms 几次重测，RO 继续负责后续缩放。② `EmbeddedPreview` 增加加载态与自愈：`did-fail-load` 对 -3/-7/-100/-102/-105/-118/-324 先自动重试 3 次（500/1200/2400ms）再报错，首帧 6 秒没有 `dom-ready` 补一次 reload；`dom-ready` 后每 900ms 用 `executeJavaScript` 探测页面是否真有内容（`body.innerText` 或 canvas/svg/img/video），空白超过 3 秒就自动刷新，最多 3 次、60 秒后放弃并撤掉遮罩——Vite/uniapp 首次编译时页面会先白着，这条负责刷出来。③ 预览区加「正在加载预览…」遮罩 `.dev-preview-loading`（pointer-events none、prefers-reduced-motion 停转），并给 `view === 'preview'` 但还没量到尺寸时补「正在准备预览…」。验证：`npm run typecheck` 0、`npm run check` 251/251、改动文件 eslint 干净；真机用 `行情监测与分析`（`npm run dev:h5`，端口 5173）从停止状态点启动：第 4 秒状态变 running 时 webview 自动挂上，加载遮罩第 6 秒随首屏内容出现而消失，guest 里 `document.body.innerText` 是「行情 / 接口异常：request:fail / 请确认后端已启动（127.0.0.1:8000）」，全程没有点刷新；重启渲染层后（项目仍在跑）也能直接挂载。截图 `.shots/preview-window.png`。

- 2026-12-04 项目选择菜单改成自绘浮层并显示状态：原生 `<select>` 不能给单行做加粗/状态色，所以「＋选择项目」改成按钮 + portal 菜单（复用 `.file-menu-backdrop` 遮罩，`.dev-pick-menu` 460px、Esc/窗口 resize/滚动自动关闭）；每行 = 状态点 + 项目名（600 字重、`#1b1f1d`）+ 启动命令（灰色省略）+ 右侧状态（运行中绿色 `is-live`，其余未运行/启动中/失败）+「已打开」小标签，点一行只把项目加进项目栏、不自动启动；项目名不再与命令抢宽度（命令先省略）。验证：`npm run check` 247/247、typecheck 0、build 通过；重启单实例后打开菜单 9 行、名称全部完整显示、`font-weight 600 / rgb(27,31,29)`，用 Host API 启动「行情监测与分析」后该行变「运行中」绿色并配绿点、其余仍「未运行」，停止后恢复；Esc 关闭、点行加入 tab 均实测通过；截图 `.shots/pick-status-2.png`。
- 2026-12-04 开发工作台的编辑流（AI 改码实时可视化）：新增 `plugins/dsh-dev-workbench/lib/workbench/editflow.js`（从 `tool/call` 里识别 `write/edit/apply_patch/str_replace_editor`，`diffRows` 先削公共前后缀再走 LCS，敏感文件名打码，单条最多 160 行），`GET /dsh-dev-workbench/edit-flow` 读最近条目、SSE 白名单加 `edit`；渲染层新增 `hooks/useCodeFlow.ts` + `components/CodeStream.tsx`，在预览区右下角叠加深色浮层，逐行语法高亮、绿底新增/红底删除、写入中带光标与自动滚动。排查关键：`session/event` 不是广播在应用根 ctx 上——dsh-session 用会话仓库自己的 ctx + 会话作用域载体派发，在插件根 ctx 注册能成功但永远收不到事件；改成 `ctx.get('sessions').ctx.on('session/event')`（`storeEventCtx()`，取不到时退回根 ctx，并按 会话+seq 去重）后事件才进来，`/diag` 新增 `hostListen.target` 可看挂到哪个 ctx。真机验证：一轮「建 a.txt/b.txt 再改第二行」后 `/edit-flow` 返回 3 条（write +3、write +2、edit +1/−1），面板显示「编辑流 3 次」与逐行 diff。
- 2026-12-04 给 DSH 引擎补工作台能力说明（系统提示短清单 + 技能）：新增 `plugins/dsh-dev-workbench/lib/workbench/prompt.js`——`capabilitySectionText(files)` 生成常驻短清单（页签分工、`design_open`/`workbench_run` 用法、「需要常驻服务用 workbench_run，不要自己在 shell 里后台起」），有设计稿时追加「design/ 下共 N 屏（列前 10 个）+ 说『按原型做』先读 HTML 与 design/tokens.css、按同样结构间距状态实现、不要重新设计」；`designScreensFor(cwd)` 读 `<cwd>/design` 下的 html（5 秒缓存、最多 50 个根）；`workbenchSkill`/`skillProvider` 把 `skills/workbench/SKILL.md` 注册成技能 `person-workbench`（source `bundled`、resourceBase 目录、rank 100）。`index.js` 用 `ctx.inject(["systemPrompt"])` 的 `section({ name: "workbench:capabilities", order: 1700, interpolate: false, text: (ctx) => …designScreensFor(ctx.agent.session.header.cwd) })` 挂清单、用 `ctx.inject(["skills"])` 的 `registerProvider(() => skillProvider)` 挂技能，宿主缺这两个服务时静默跳过。新增 `plugins/dsh-dev-workbench/skills/workbench/SKILL.md`（面板地图、两个工具、设计→开发五步、记忆规范、排错、边界）与 `test/prompt.test.mjs`（7 项）。验证：`node --test` 7/7、`npm run check` 237/237、build 通过；重启单实例后在真实会话里问「工作台有哪些页签、说按原型做会怎么做」，模型答出「开发工作台/设计工作台/记忆/会话中心」并说明「先读 design/ 里对应屏的 HTML 和 tokens.css，照结构间距状态实现，不重新设计」；再问技能列表，模型答有 `person-workbench` 并复述描述——证明提示段与技能都真的进了上下文。

- 2026-12-04 设计工作台工具栏精简：按用户红框要求移除「选择元素」「连线」「新建」「现代简约（主题）」「交给开发」五个入口，并清掉随之变成死代码的部分——`picking`/`applyPicker`（含 Esc 退出、iframe `picker` 消息、`shielding={!picking && !textMode}` 改回 `!textMode`）、`linksAll`（连线固定只显示选中屏的进出线）、`changeTheme` 与主题下拉、`handoff` 与「目标框架」下拉及 `Framework` 类型、`selection`/`alignSelection` 与右栏「选中」区块和 `.design-selected*` 样式；`newKind` 尺寸下拉随「新建设计屏」挪进空态，首次建屏仍可用。验证：`npm run typecheck` 0、`npm run check` 230/230、build 通过（renderer 1,747.31 kB）；重启单实例真机确认工具栏收成一行（打开目录/刷新/改字/取色/快照/导出/手机/演示/版本/恢复），右栏首项变成「连线」，改字开关可切、14 个 iframe 正常、0 console 错误；截图 `.shots/toolbar-final.png`。

- 2026-12-04 设计画布连线改「走廊走线」：`src/shared/design.ts` 新增 `designElbowPath(start, end, axis, lane)`（正交折线，起点已经踩在走廊上时省略第一段）与 `snapToNearest(values, target)`；`DesignPane.tsx` 的 `measureArrows` 先把卡片按 8px 容差聚成列/行区间，相邻区间中缝就是 `gapsX/gapsY`，再按行列号布线——横段只跑行间空隙、竖段只跑列间空隙，跨行统一 `M start H lane V rowGap H endX V endY`；同一行仍走直线，同一列跨行借用左右相邻列走廊里离起点近的那条（否则竖线会穿过中间那几屏）。源点仍取点击的按钮/元素，入线点收在目标屏上/下边 12px 内。逐段几何自检（每条 path 拆成 H/V/L 与所有卡片矩形求交、排除源/目标卡）：修同列穿透前有 1 处穿过 `06-publish.html`，修正后 15 条线 0 穿透。屏间间隔此前已加到 `64px 48px`、列下限 `minmax(260px, 1fr)` 保证 4 列。`test/design.test.ts` 补 elbow/snap 用例；`npm run typecheck` 0、`npm run check` 228/228、build 通过（renderer 1,751.28 kB），截图 `.shots/bus-check3.png`。

- 2026-12-04 设计导出改「首次选目录、之后固定」并修好打开目录：`design-export.ts` 不再固定写 `<design>/exports/`，导出目录存在 userData 的 `design-export.json` 里；第一次导出弹 `选择导出目录`（`openDirectory + createDirectory`），取消返回 `null`（渲染层提示「已取消导出」，不当错误），选定后 `mkdir -p` 并记住，之后一直导到该目录；保存的目录被删掉（移动硬盘拔掉）时重新询问。`DesignExportResult` 的 `rel` 换成 `name` + `dir`，提示改成「已导出 xxx.png 到 <目录>，路径已复制」。打开目录的根因是它复用 `devwb:openPath`，而 `resolveOpenTarget` 只接受文件（「只能打开文件」）：新增 `resolveFolderTarget`（同样 realpath + 工作区内校验，但要求 isDirectory）与 `devwb:openFolder` IPC，preload 增 `openFolder`，`DesignPane` 的「打开目录」改走它。真机验证：openFolder 直接打开资源管理器；预置目录后导出 1280×900 PNG 到该目录并提示完整路径；删掉配置后弹「选择导出目录」，Esc 取消返回 null、界面显示「已取消导出」且不落配置。`npm run typecheck` 0、`npm run check` 230/230、build 通过。

- 2026-12-04 相邻屏短链加轻微外鼓：同一行的两屏之间没有走廊可绕，之前是 `M…L…` 直线，看着像用尺子画的。新增 `designBowPath(start, end, bow)`（三次贝塞尔，控制点在 1/3、2/3 处沿垂直于连线的方向偏移；横向连线上下鼓、纵向连线左右鼓，起终点重合直接返回 `M`），`DesignPane.tsx` 里 `points.length > 2` 走 `designRoundedPath`、否则走 `designBowPath`，鼓幅 10px 且按 `link.from < link.to` 取相反方向，互链的两条线不会重叠。`test/design.test.ts` 补横向/纵向/重合三点用例（共 230 项全过）；`npm run typecheck` 0、build 通过（renderer 1,754.75 kB），截图 `.shots/link-bow-100.png`。

- 2026-12-04 设计画布连线改圆角弯折 + 页面/功能两级配色：新增 `designRoundedPath(points, radius)`，把正交折线的每个拐角切成 `L` 到切点 + `Q` 拐点 切点（半径按最短邻边收敛，短段不被吃穿）；走线仍只跑行/列空隙。层级区分：picker 的 `linkBoxes()` 给每个盒子加 `inNav`（`closest("nav, header, [role=navigation], .nav, .navbar, .topbar, .appbar, .tabbar, .sidebar, .menu, .targets, .wtabs, .scene")`），父页面收到 `links` 消息时**必须显式保留 `inNav`**（漏了会让 15 条全被判成功能线）；量到导航元素算页面连接（`#3f57d6`、opacity .95、深色箭头），其余算功能连接（`#9aa9e0`、opacity .55、浅色箭头）。实测选中 02-backend 后 15 条（page 13 / func 2），按 1px 采样与卡片矩形求交 0 穿透，圆角路径含 `Q`。`test/design.test.ts` 补圆角用例；`npm run typecheck` 0、`npm run check` 229/229、build 通过（renderer 1,753.99 kB），截图 `.shots/link-curve.png`、`.shots/link-curve-100.png`。
- 2026-12-04 设计画布对齐参考插件：卡片标题移到框上方（`design-card-title` = 序号 + 文件名；`放大 / 源码` 只在悬停或选中时显示；边框/阴影改由 `design-card-frame` 承担），画布底改点阵（`radial-gradient`，密度随 cam 缩放），屏间间隔 `64px 48px`、世界宽 `Math.max(1500, canvasSize.width)`、列下限 260px（间隔加大后仍排 4 列，否则会掉到 3 列、全览缩到 35%），打开设计页自动「适合」全览（拿到设计稿和画布宽度后 120ms 调 `fitZoom()`，每个 root 一次）。连线改**直线**：`designStraightArrow(from, to, offset, origin)` 用 `L` 而不是曲线，按两屏的空隙方向选边——横排走左右、竖排走上下，从源屏里的真实按钮（量不到就用边缘中点）直着连到目标屏朝向源的那一侧，`offset` 让同一目标的入线错开；曲线版在大画布上互相压、看着乱，直线更像接线图。样式：细蓝实线 `#4d6bfe` + 三角箭头 + 起点圆点，线宽 `2 / cam.z`、`markerUnits=strokeWidth` 让箭头屏幕恒定大小；路径坐标统一 `round()` 到 0.1，避免 `399.0000199298469` 这类浮点串。**只有选中某屏才画它的进出线**（未选中 0 条，点 02-backend 后 15 条），`连线` 按钮切到全部（74 条，无关的降到 35%）。`designStraightArrow` 单测覆盖横排/按钮出发/竖排 offset/矮屏 clamp；`npm run check` 227 项全过。
pm run check 226 项通过。

- 2026-12-04 设计画布按视口懒挂 iframe：`DesignPane.tsx` 新增 `liveRef` + `IntersectionObserver`（root 为画布、`rootMargin: 480px`），只给视口附近的屏挂真 iframe，其余渲染 `.design-card-skeleton` 占位（尺寸由设计稿宽高算，进场不跳动）；选中的屏始终保活。踩到两个坑：① 画布是「有设计稿」时才渲染的，observer 的 effect 依赖从 `[]` 改成 `[state?.files.length]`，否则一直是 null；② `ScreenCard` 的 `memo` 比较函数是手写白名单，必须补 `prev.live === next.live`，否则 lived 变化被跳过、永远只有选中的一张挂载。实测 14 屏：顶部 8 iframe/6 占位，下移 1200px 变 11/3，下移 2400px 变 3/11，点 100% 复位回 8/6；中键拖动 40 次 0 longtask。

- 2026-12-04 弹窗与页面切换加入轻量入场动画：`base.css` 新增 `pw-overlay-in`（120ms 淡入）、`pw-panel-in`（150ms 淡入 + `translateY(6px) scale(.985)`）、`pw-pane-in`（160ms 淡入 + 3px 上移）三组关键帧，并用 `prefers-reduced-motion` 统一关闭；遮罩/面板分别挂到 `.settings-backdrop/.settings-panel`、`.env-overlay/.env-panel`、`.session-center-overlay/.session-center`、`.file-dialog-backdrop/.file-dialog`、`.design-editor-mask/.design-editor`、`.scm-dialog[open]` 与其 `::backdrop`。只做入场不做退出（弹窗仍是条件渲染，关闭直接消失，避免为退出再挂状态机）。页面切换方面 `.pane-memory`/`.pane-design` 挂载即播动画；`.pane-dev` 是常驻挂载靠 `is-hidden` 切显隐，`App.tsx` 用 `useLayoutEffect` 在 `activeWorkbench` 变化时给 `paneEntering` 置真 220ms，切换回开发页时重建 `is-entering` 让动画重播。验证：CDP 逐帧采样设置面板 opacity 0→0.55/scale .985→.993/translateY 6→2.7px，环境弹窗与会话中心同样从 0 淡入；会话中心稳态仍是 940×680、中心 (712,431) 未因 transform 偏移。

- 2026-12-04 设计画布抓手与 Ctrl+滚轮缩放：空白画布光标改 `grab`（拖动时 `grabbing`），`use-design-camera.ts` 的 `onPointerDown` 增加「按下点不在 `.design-card` / 连线路径上就当空白」判断，左键直接拖动即可平移（卡片头部/底部仍是默认光标，卡片内交互不受影响）；屏内 `Ctrl/⌘ + 滚轮` 由注入的 picker 监听后 `preventDefault` 并 `postMessage({type:'zoom'})` 转给宿主，`DesignPane.tsx` 按 `contentWindow` 找到所在 iframe、把屏内坐标换算成画布视口坐标后调用 `zoomAt`（缩放锚点仍是光标）。修复原因：光标移到设计屏上时滚轮事件进的是 iframe 自己的文档，父页面收不到。实测：空白拖动 110×100px 时 transform 同步位移；一次 Ctrl+滚轮 `0.3 → 0.4`（单次不重复），空白处 `0.4 → 0.54`。

- 2026-12-04 设计画布现代化与流畅度：starter 模板重写为现代版式（web 为导航 + 双栏 hero + 统计 + 三卡；app 为 appbar + 进度卡 + 任务列表 + 底栏），token 全走 `--pw-*` 并用 `color-mix` 派生；新增 `MODERN_BASE_CSS`、`DESIGN_THEMES`（现代简约/科技/温暖）与 `injectDesignBase(html, theme)`——只把基础样式注入 `<head>` 最前、给 `<html>` 加 `data-pw-theme`，不覆盖作者 token，因此原型 13 屏在深色主题下仍保持原配色；主题持久化在 `design/.design-theme`，`/design/state` 返回 theme、新增 `action:'theme'` 读写。`DesignPane.tsx` 加主题下拉（切换后 `changeKey+1` 强制重载 iframe，修复「切了没反应」）、`ScreenCard` 改 `memo` 比较 file/origin/changeKey/selected/shielding、世界变换改 `translate3d`；连线改为默认不画（`linksFocus` 只在用户点选某屏时设，否则全画会糊满 17 条）、线样式改浅灰虚线 hover 高亮、右栏连线标签只显示文件名。`use-design-camera.ts` 新增 rAF 合帧 `scheduleCam`，实测 65 次 pointermove → 65 次样式提交、0 longtask。

- 2026-12-03 设置弹窗按原型 13 改成左导航布局：`SettingsDialog.tsx` 从单页列表改为「通知 / 快捷键」两个分区（左栏 150px 导航、右侧内容、底部恢复默认/完成），通知区用开关 + 提示音胶囊 + 音量滑块 + 试听，快捷键区用 `kbd` 键帽 + 修改/清除；只保留真实存在的设置项（没有为原型的窗口/截图/数据页造假开关）。`settings.css` 同步重写为导航/行/开关/胶囊/音量/键帽样式，窄屏时导航转横向。

- 2026-12-03 截图遮罩加深：`ScreenshotOverlay.tsx` 遮罩填充从 `selection ? 0.42 : 0.3` 改为 `selection ? 0.5 : 0.38`，取帧后的整屏更暗，选区对比更明显。CDP 抽样画布像素 `rgba(8,13,11,97)`（alpha=0.38 符合预期）。

- 2026-12-03 截图双击复制 / 右键取消恢复「随时可用」：`ScreenshotOverlay.tsx` 松开限制——① `onDoubleClick` 不再要求 `tool==='select'`，有选区就复制并关闭；② `onPointerDown` 每次第一下都记录选区快照（不再只限选择工具），并新增 `secondClickRef` 兜底：第二下点击仍在原选区内且非 busy/文字草稿时，在 `onPointerUp` 直接 `copy(true, target)`，避免 `pointerdown preventDefault` 导致 `dblclick` 不派发；③ `onContextMenu` 只要 `!busyRef.current` 就 `close()`，有选区/标注/文字草稿时也直接取消。真机 CDP 验证：拖出 400×269 后右键 → 覆盖层回 loading（已取消）；重新截图拖选后双击 → 覆盖层回 loading（复制成功并关闭）。

- 2026-12-03 项目栏加高并隐藏滚动条：`workbench.css` `.dev-run-tabs` `min-height: 42px → 46px`、加 `padding: 0 10px` 不变；`.dev-run-tabs-scroll` `height: 34px → 38px`、`scrollbar-width: none` 且 `::-webkit-scrollbar{display:none}`，tab 区仍可横向滚动（滚轮/触控板），但不再显示滚动条、行高固定不抖动。CDP 实测行高 46、滚动区 38、`overflow:true`、可见滚动条高度 0。

- 2026-12-03 启动按钮文案统一为「停止」：`DevWorkbenchPane.tsx` 的启动/停止按钮在启动中、运行中、启动请求期间都显示「停止」（保留转圈），`disabled={Boolean(busy) && busy !== 'start'}` 允许启动请求期间点停止，`title="停止"`。CDP 实测：点启动后 120ms 文本「停止」、可点、1 个转圈；3s 后仍「停止」。

- 2026-12-03 搜索框恢复铺满：`workbench.css` `.dev-search-box` 从 `flex:1 1 96px;min-width:60px;max-width:140px` 改回 `flex:1 1 0%;min-width:0`，输入框占用剩余宽度，右侧 `Aa/ab/.*` 与计数、⋯ 仍固定不挤。CDP 实测侧栏头 419px 时输入框 258px（无搜索）/255px（搜索），无横向溢出。

- 2026-12-03 深色按钮悬停看不清修复：`src/renderer/src/styles/base.css` 的全局 `button:hover:not(:disabled)` 从 `background: #f0f3f1` 改为半透明叠层 `background-image: linear-gradient(rgba(31,35,33,0.06), rgba(31,35,33,0.06))`，不再覆盖按钮自身的 `background-color`。之前全局规则的 `(0,2,1)` 权重高于 `.dev-search-flag.is-on` 这类只有类的深色按钮 `(0,2,0)`，悬停会被刷成 #f0f3f1、白字看不见。验证 CDP 强制 `:hover`：`.dev-search-flag` 的 `.*` 激活态背景仍 `rgb(47,93,80)`、文字白色；`button.primary` 悬停仍 `rgb(38,76,65)`、白字；浅色按钮仍有叠层反馈。`npm run check` 226/226。

- 2026-12-03 Markdown 预览与编辑分栏：新增依赖 `marked@^15` + `dompurify@^3`；新组件 `src/renderer/src/components/MarkdownPreview.tsx`（`marked.parse({async:false,gfm:true})` → `DOMPurify.sanitize`，解析失败退回转义纯文本）；`FilePreview.tsx` 用 `/\\.(md|markdown)$/i` 判定，非编辑态渲染 `.dev-markdown` 替换原代码高亮，编辑态 `.dev-file-editor.is-markdown` 走 `grid-template-columns: 1fr 1fr`，左 textarea 右实时 `<MarkdownPreview source={draft}>`；`workbench.css` 加 markdown 排版（标题/列表/代码块/表格/引用/链接）与分栏样式。验证 CDP：打开 `上线评估-2026-10-11.md` 渲染出 h1「极配项目上线评估与剩余工作清单」、表格正常、`.dev-file-code` 为 0；点编辑后 `.is-markdown` 为 true、两列各 300px、textarea + 1 个预览 pane。截图 `.shots/md-preview.png`、`.shots/md-split.png`。`npm run check` 226/226。

- 2026-12-03 搜索时隐藏左栏三点菜单：`WorkbenchSidebar.tsx` 的 `.dev-files-more`（文件操作 ⋯）改为仅 `!trimmed` 时渲染，搜索状态下不再占位。CDP：无搜索时 1 个，输入 `watch` 后 0 个、三个匹配开关仍在、计数 60 处。

- 2026-12-03 文件搜索加匹配开关并加深选中高亮：`useWorkbenchSearch.ts` 增加 `matchCase/wholeWord/regex` 三个状态并拼到 `/grep` 的 `case/word/regex` 参数；`plugins/dsh-dev-workbench/lib/tree.js` 新增 `createMatcher(query, options)`（非正则模式先转义元字符、整词加 `\b(?:…)\b`、正则直接编译、大小写由 `i` 开关控制），`searchText` 改为用 matcher 同时匹配整文与逐行，正则非法返回 `{ok:false,error:'正则表达式无效'}`；`routes/files.js` `/grep` 读取三个参数、非法正则 400。`WorkbenchSidebar.tsx` 搜索框右侧加三个紧凑开关（`Aa/ab/.*`，`.dev-search-flag`，`aria-pressed`），`highlightLine` 按同样规则高亮；`workbench.css` 缩小搜索框（`flex:1 1 96px;max-width:140px`）、新增开关样式，`.dev-hit.is-selected` 改 `#d6ebdf` + 左侧 `inset 3px 0 0 #2f5d50`，`.dev-hit-line` 加 `align-items:center`、`.dev-hit` 改 `justify-content:center;padding:3px 8px`，高亮 `<mark>` 改 `#ffe499`。验证：API `Watch` case0=4/case1=0、`[` regex=1 返回 400；CDP 搜 `Watch` 未开大小写 60 处、开 `Aa` 变 9 处；点第 3 条命中仅 1 行 `.dev-hit.is-selected`、背景 `rgb(214,235,223)`、`align-items:center`。截图 `.shots/search-flags.png`。

- 2026-12-03 运行类操作加转圈并切对应日志 tab：`DevWorkbenchPane.tsx` 新增 `startSpinning/buildSpinning/cleanSpinning/installSpinning`（按 `busy` 的 `start|build|maven-clean|maven-install` key 与 `buildRunning`/`taskJob.goal` 判断）和 `BusySpin` 行内圆环；`runStart/runBuild/runMavenGoal` 在发起前 `setLogTab('run'|'build'|'task')`；构建 job 自动打开 effect 改为 `setLogTab(running.goal ? 'task' : 'build')`；启动中按钮文字「启动中」、title「停止启动」。`preview.css` 加 `.dev-ops button{display:inline-flex;align-items:center;gap:5px}` 与 `.dev-btn-spin`（11px、2px 边框、0.7s 旋转）+ `@keyframes dev-btn-spin`。CDP 实测：点构建 180ms 时「构建中」+1 个转圈、日志切「构建日志」（结束后 1 行）；jipei-server 点 Maven Clean 200ms 时「Clean 中」+转圈、切「任务日志」（结束 137 行）；jipei-admin 点启动 250ms 时「启动中」+转圈、切「运行日志」。截图 `.shots/op-spinner.png`。

- 2026-12-03 内容搜索 GBK 乱码修复：`plugins/dsh-dev-workbench/lib/tree.js` 的 `searchText` 之前直接 `buffer.toString('utf8')`，GBK 的 html/日志命中预览全是乱码。新增 `decodeSearchText(buffer)`：按 UTF-16 BOM → 严格 UTF-8（`fatal:true`）→ GBK 顺序解码，失败再退回 utf8；`test/find.mjs` 新增第 7 项用 GBK 字节写 `gbk.html` 搜 `精选价` 断言命中文本正确。验证：`node --check`、`node plugins/dsh-dev-workbench/test/find.mjs` 通过；直接调 `searchText('D:/jipei/jipei-server/.price_cache/zol_params','1111',3)` 返回中文正常（如 `<a href="/1111/1110090/price.shtml">11位经销商</a>`）。

- 2026-12-03 文件搜索清除按钮移进输入框：`WorkbenchSidebar.tsx` 用 `<div className="dev-search-box">` 包住 `.dev-search` 和 `.dev-search-clear`；`workbench.css` 的 `.dev-search-box` 设为相对定位、flex 占满，`.dev-search` 加 `padding-right:24px`，`.dev-search-clear` 改为绝对定位 `right:4px;top:50%;translateY(-50%)` 的 16px 圆钮，`.dev-search-count` 加 `white-space:nowrap`。CDP 实测 input 45..301、clear 281..297、`inside:true`。截图 `.shots/search-clear-inside.png`。

- 2026-12-03 文件搜索命中选中态收窄：之前 `WorkbenchSidebar.tsx` 用 `selected === item.path` 给同一文件的所有命中行都加 `.dev-hit.is-selected` 底色，点任意一行整组全绿。`WorkbenchSidebar` 新增 `activeHitLine` prop，命中行只在 `selected === item.path && activeHitLine === item.line` 时高亮；`DevWorkbenchPane.tsx` 传 `activeHitLine={focusLine}`（`focusLine` 本来就在打开命中时设成该行、打开文件/切 tab 时清空）。CDP 实测搜 `watch` 得 60 处 / 22 个文件组，点第一行后仅 1 行 `.dev-hit.is-selected`、1 个组标题高亮，选中行是 `48 "debouncedWatch": true`。截图 `.shots/hit-single-selected.png`。

- 2026-12-03 截图框选坐标修复：`ScreenshotOverlay.tsx` 的 `pointFromEvent` 按 canvas 显示尺寸与 `payload.cssWidth/Height` 的比例把鼠标坐标换算回截图像素坐标（高 DPI 下截图 2560×1440 显示在 2560×1392 窗口，直接用 clientY 会让选区越往下越偏移）；工具条和尺寸角标也从选区坐标系换算成窗口坐标再定位（`frameScaleX/Y`、`viewSelection`、`viewBounds`），`placeToolbar` 改用窗口坐标，底部选区时自动翻到选区上方并夹在窗口内。CDP 实测：拖 300,300→700,500 得 `400 × 207`（高度按 1392/1440 换算正确）；框内再拖 +50,+40 后角标 `300→350 / 273→313`、尺寸不变（跟随鼠标）；底部 200,1180→900,1360 选区得到 `700 × 186`，工具条 `top 1122..1170` 在选区上方且在窗口内。截图 `.shots/shot-overlay-bottom.png`。

- 2026-12-03 日志抽屉展开/折叠：`DevWorkbenchPane.tsx` 新增 `logCollapsed`（localStorage `person-workbench.log-collapsed`，`'1'` 为折叠）与 `toggleLogCollapsed`；抽屉加 `is-collapsed` class、折叠时不设 `flexBasis`，`preview.css` `.dev-drawer.is-collapsed{flex:0 0 auto}` 并隐藏 `.dev-drawer-resize`/`.dev-drawer-body`；日志页签行最右加 `.dev-log-toggle` 按钮（展开显示 `−`、折叠显示 `+`，title/aria 同步）。真机 CDP：展开态抽屉 549px、按钮 `−`；点击后 31px、`is-collapsed`、body `display:none`、按钮 `+`、localStorage=`1`；`Page.reload` 后仍是折叠 31px；再点回 549px、localStorage=`0`。截图 `.shots/log-expanded.png`、`.shots/log-collapsed.png`。按钮形式已改为「⌄ 收起 / ⌃ 展开」（chevron 图标 + 文字，折叠时箭头翻转），不再用 +/−。

- 2026-12-03 工作台左栏文件区收尾（文件页签 / 编辑器 / 右键菜单视觉对齐原型 05）：
  - 文件页签：`.dev-open-tabs` 改 `align-items:flex-end;gap:2px;min-height:38px;padding:6px 10px 0`、底色 `#fbfcfb`；页签改顶部圆角 `border-radius:7px 7px 0 0`、高 30、默认透明边框、激活态白底盖住底部边线；文件名 11.5px，关闭 `×` 22px、hover 圆角浅底；「应用预览」页签同款。
  - 代码编辑器：`.dev-file-code` 与 `.dev-code-gutter` 统一 `font-size:11.5px;line-height:1.95`，行号槽 52→46px、右对齐 `padding-right:10px`、右侧分隔线；新增 `.dev-code-current` 当前行底色 `#eaf2ec`（绝对定位在行号槽右侧、`pointer-events:none`）。
  - `FilePreview.tsx`：`focusLine` 滚动改为按行号槽 `span.offsetTop - 60` 定位（rAF×2 后执行，等新文件行渲染完），并渲染当前行高亮条，避免旧文件高度导致滚动被裁剪。
  - 修复同一文件多处命中点击不跳（用户反馈）：`onOpenHit` 在该文件已经打开时只切 `focusLine`、不再 `previewFile`，避免整块闪回「读取文件…」导致滚动 effect 失效；`FilePreview` 的滚动 effect 增 `loading` 依赖并放到 rAF×2 后，等代码行真正渲染完再按 `span.offsetTop - 60` 定位（同一文件行数不变时靠 loading 变化触发重跑）。CDP 验证：`router` 命中中 jipei-web/package-lock.json 的 18/3237/3239 三处依次点击，标题分别显示第 18/3237/3239 行，深层跳转 scrollTop=72507（maxScroll 72995）、当前行高亮 `top:72496.4px`；README.md 的 36/56 切换同样正确。截图 `.shots/multi-hit-packagelock.png`、`.shots/multi-hit-first.png`。
  - 搜索框加清除按钮（用户要求）：`WorkbenchSidebar.tsx` 在输入框右侧渲染 `.dev-search-clear`（仅 `query` 非空时出现，18px 圆形 `×`，`onClick={() => onQuery('')}`）；`workbench.css` 补 `.dev-search-clear` 与 hover。CDP 实测按钮 18×18、位于 x=222；点击后 `value=''`、按钮消失、目录树恢复 22 行、命中 0 条。截图 `.shots/search-clear-btn.png`。
  - 右键菜单（`ssh.css` 的 `.file-menu`，文件与页签菜单共用）：宽 190→214px、圆角 6→10px、`padding:5px`、行高 30px、hover `#eef4f0`、danger `#a5392f`、分隔线 `margin:4px`，并加 `max-height:70vh` 滚动。
  - 验证：`npm run check` 全过（exit 0、typecheck 0、226 测试、build renderer 1,583.27 kB / CSS 152.12 kB）；临时 CDP 真机核对：页签 x=399/宽 216/高 30、圆角生效；`.dev-code-gutter` 实测 46px、字体 11.5px、行高 22.425px 与代码一致；搜索 `const` 点首条命中打开第 175 行、`.dev-code-current` 在 `top:3907.6px`（`10+174×22.4`）、底色 `#eaf2ec`；右键菜单实测 214×279、圆角 10px、padding 5px、8 项（新建文件/新建文件夹/配置启动命令…/重命名/删除/在资源管理器显示/复制路径/刷新）。截图 `.shots/file-tabs-editor.png`、`.shots/file-hit-line2.png`、`.shots/file-context-menu2.png`。
  - 调试后已用无 `--remote-debugging-port` 的 `npm start` 重启单实例（6 个 electron 进程）；临时 CDP 脚本与日志已删。

- 2026-12-03 会话中心加载态：`.session-center` 改固定高度 `min(680px, calc(100vh - 120px))`（≤760px 宽屏时 `calc(100vh - 70px)`），加载前后尺寸不再跳动；加载中渲染 `.session-center-loading` + `.session-spinner` 旋转动画 + 「正在读取会话…」（`prefers-reduced-motion` 降速）。CDP 实测点开瞬间即 940×680、spinner=1，1s 后仍 940×680，截图 `.shots/session-fixed.png`。

- 2026-12-03 开发工作台左栏文件区：内容搜索与命中列表
  - 插件 `lib/tree.js` 新增 `searchText(target, query, limit=60)`：BFS 仅扫文本类文件（`TEXT_EXTENSIONS`/`TEXT_NAMES`），单文件 >200KB 或前 2KB 含 NUL 跳过，每文件最多 3 条、总上限 80、超时随 `FIND_MAX_MS` 收敛；命中行把多空白折叠为单空格再.slice(0,200)；`lib/routes/files.js` 新增 `GET /grep?path=&q=&limit=`；`src/shared/dev-workbench.ts` 增 `DevGrepItem/DevGrepResponse`。
  - `useWorkbenchSearch.ts` 220ms 防抖并行请求 `/grep`（内容）+`/find`（文件名）；`WorkbenchSidebar.tsx` 显示 `.dev-search-count`（搜索中…/N 处/N 个文件/0）、命中项 `.dev-hit`（相对路径 + 行号 + 关键词 `<mark>` 高亮，`.dev-hit-text` 单行省略），无内容命中回退文件名列表，再无则「没有匹配的内容或文件名」。
  - 点命中：`DevWorkbenchPane.tsx` 新增 `focusLine`，`onOpenHit` 打开文件并跳到对应行；`FilePreview.tsx` 支持 `focusLine` 自动滚动、`dev-file-head` 显示「第 N 行」与 CRLF/LF、编码标签。
  - 验证：`npm run check` 全过（typecheck 0、226 测试、build renderer 1,581.77 kB / CSS 150.28 kB）；CDP（临时开启 9334，验证后已还原）在真机搜索 `router` 得到 60 处命中、78 个高亮 `<mark>`，点击首条打开 `.eslintrc-auto-import.json`，标签显示「第 259 行」、元信息「LF UTF-8」，截图 `.shots/files-search-hits.png`。
  - 标题行微调（用户「长一点，三个点在最右边」）：搜索框改 `flex:1 1 0%; width:0; min-width:0` 撑满标题行、`⋯` 仍在最右；CDP 实测 side=314、input x=45 w=228、more x=281 w=22、headRight=313。
  - 命中列表按文件分组（用户「完全是乱的」）：`hitGroups` 用 Map 按 `item.path` 归一，同一文件只渲染一次 `.dev-hit-file` 标题、下面列命中行；`.dev-hit-group + .dev-hit-group` 加分隔线，命中行 padding 2px 8px。CDP 实测 `router` 共 60 处、29 个文件分组，截图 `.shots/hits-grouped.png`。
- 2026-12-03 开发工作台三项修正（项目对齐 / Java 服务识别 / 日志高度可拖）：
  - 对齐：`.dev-run-tabs` 改 `align-items:center;gap:8px;min-height:42px;padding:0 10px`，`.dev-run-tabs-scroll` 改 `align-items:center;gap:6px;height:34px`，`.dev-projects-label` 改 11px/500/`#8a968f`；DOM 实测项目标签与操作条「运行」标签左边缘同为 329。
  - Java/Maven 识别：新增 `runnable`/`runCommand`/`apiFramework`/`apiKind`，`isApiService` 覆盖 spring-boot/springframework/uvicorn/gunicorn/flask run/manage.py/dotnet run 与 java/python/go/dotnet；`apiFrameworkLabel` 显示 Spring Boot/FastAPI/Flask/Django；`ServiceStatusPanel` 增 `command` 入参，`WorkbenchPreviewBody` 改为 `if (service) return <div className="dev-preview-body">{service}</div>`，消除「服务卡 + 服务未运行」重叠。
  - 日志高度：`logHeight`（localStorage `person-workbench.log-height`，默认 168、最小 96）＋拖条 `.dev-drawer-resize`（12px、pointer capture、向上拖变高、`body.dragging-log` 禁止选中）；窗口 pointerup/cancel/blur 收尾并落盘。
  - 验证：`npm run check` 全过（typecheck 0、226 测试、build renderer 1,577.29 kB / CSS 148.34 kB）；重启单实例后真机截图 `.shots/final-three-fixes.png` 与 `.shots/drag-ok.png`（抽屉可拖高）。
- 2026-12-03 纯后端服务状态面板（工作台预览区）：
  - 纯后端/接口服务（FastAPI/Flask/Django/Spring 等）启动后没有网页可预览，原来只显示「服务未运行」或裸 JSON。
  - 新增 `src/renderer/src/components/ServiceStatusPanel.tsx`：名称、运行状态（运行中/启动中/安装依赖中/已停止/已退出）、最近重启时间、框架、启动命令、已运行/监听端口/进程 PID/访问地址；已运行按 `startedAt` 每秒刷新；不展示接口清单。`WorkbenchPreviewBody.tsx` 增 `service?: ReactNode` 且服务卡优先；`preview.css` 补 `.dev-service*`。
  - 验证：`npm run check` 全过（226 测试）；真机 `POST /server action=start path=D:\project\行情监测与分析\backend` 后状态卡「backend 运行中 / 框架 fastapi / 8000 / 127.0.0.1:8000」、运行日志 4 行（截图 `.shots/service-panel-02.png`）。限制：`pid<=0` 显示 —；不做接口清单（用户不需要）。
- 2026-12-03 修复「点启动没有任何输出」：
  - 根因：同一物理目录存在重复项目记录（旧扫描把 `D:/x` 与 `D:\x` 记成两个项目、不同 id），`useWorkbenchProjects.ts` 的 `server` 先按 `activeProject.id` 取值，命中了同 id 的已停止旧服务记录，导致服务在跑却显示「服务未运行」、日志也不拉取（项目栏绿点走 `serverStatusForPath` 按路径查，两边打架）。
  - 修复：`server` memo 改为先按 `activePath` 找 `status` 不是 stopped/exited 的活服务，找不到再退回按 id / 按路径第一条；`DevWorkbenchPane.tsx` 的 `stopServer`/`clearLogs` 改为优先 `server?.id || activeProject?.id`。
  - 验证：`npm run check` 全过（226 测试）；重启单实例后 API 启动 backend，真机显示「停止 / 运行中」、预览加载 8000 JSON、运行日志 5 行（截图 `.shots/fix-logs-01.png`）。
- 2026-12-03 开发工作台第二批（顶栏项目栏）：
  - 「项目」栏放在内容区顶部（右侧预览上方、与预览左对齐；左边文件树保持通高），横跨内容区宽度；就是已打开项目/运行实例的 tab 行。行首加「＋选择项目」下拉；数据取探测结果 `targetOptions`（不是部署目标 `targets`）。选一条就 `setOpenPaths` 加进来并切为当前项，**不再要求先启动出 tab**。
  - 实现：`src/renderer/src/DevWorkbenchPane.tsx` 新增 `openProject(path)`（登记 openPaths + `setTaskTabActive(false)` + `setActivePath` + 按 `previewKnownFor` 选预览/日志），`.dev-run-tabs` 行首加「项目」标签和 `<select className="dev-add-tab dev-add-select">`；`src/renderer/src/styles/workbench.css` 补 `.dev-projects-label` / `.dev-add-select`。
  - 不变：工作区下拉、启动/停止/构建/清空/浏览器/Git（操作栏本来已是一行，Maven 仅 Maven 项目显示）、tab 关闭前先停的规则。
  - 验证：`npm run typecheck` 0、`npm run check` 全过、build 正常；重启单实例后真机点「＋选择项目」选中 jipei-admin，直接出现新 tab 并成为当前项（截图 `.shots/b2-final.png`、`.shots/b2-project-picked.png`）。位置调整：先按用户要求从预览工具条下移到标题行下方（`.dev-run-tabs` 移出 `.dev-app-view`，截图 `.shots/b2-topbar.png`）；再按用户「收」把栏从横跨整宽收进内容区（`.dev-run-tabs` 移到 `section.dev-main` 首位、`dev-head` 与 `dev-body` 之间不留栏），`.dev-add-select` 最大宽度 240→150px，截图 `.shots/b2-topbar-content2.png` 确认与预览左对齐、文件树通高。

- 2026-12-03 开发工作台：把「启动」交给 DSH（`workbench_run` 工具）：
  - 问题：多模块仓库（后端 + 前端）里自动探测的启动命令经常不对；而进程必须由工作台 spawn，用户按「停止」才停得掉（`stopServer` 只能杀自己起的 pid 树）。模型自己在 shell 里后台常驻，面板看不到、也停不掉。
  - 工具：`plugins/dsh-dev-workbench/lib/workbench/tool-run.js` 注册 `workbench_run`，参数 `{action:start|stop|status, path?, command?, port?}`；start 返回 status/url/port/pid/command + 最近 30 行日志，失败时把日志尾和退出码直接给模型；stop 走 `stopServer`；status 看状态与日志。路径缺省取会话 cwd。
  - 接口：`/server action=start` 新增可选 `command`、`port`（`startServer(id, env, {command, port})`）；显式命令跳过自动 install/build（顺序由调用方负责），端口参与探活与预览地址。
  - 准入：`plugins/dsh-dev-workbench/lib/run-command.js` 的 `sanitizeRunCommand` 只允许单个运行时（node/npm/pnpm/yarn/bun/python/java/mvn/go/dotnet/uvicorn/flask 等，含 venv 绝对路径），拒绝 shell 语法（`| & ; < > \` $ ( ) %`、换行），长度 ≤400；`normalizeRunPort` 要求 1–65535 整数。
  - 验证：插件 11 个测试文件全过（新增 `run-command.test.mjs` 6 项）；`npm run check` 224/224、typecheck 0、build 正常。真机（app 重启加载新插件）：非法命令 `npm run dev && rm -rf /` → 400 且不留进程；`node server.mjs 4811` + port 4811 → starting→running、日志有 banner、stop 后端口 refused；模型在 DSH 对话里真实调用 `workbench_run` 两次（start/status、stop），timeline 有记录、端口 4811 起停一致；launchHint 仍按项目根注入一次。
  - 限制：一次只起一个服务（前后端要分两次调用），没有依赖编排；显式命令不自动装依赖/构建；白名单外命令（如 `npx vite`）被拒；宿主 subprocess 不给 pid 时（entry.pid=0）停止依赖宿主 terminate，实测端口仍能释放；启动按钮保留为兜底，本轮未改界面。

- 2026-12-03 设计工作台补齐三项：手机预览、素材上传/删除、源码编辑：
  - 手机预览（扫码）：插件 `lib/design/share.js` 的 `DesignShare` 绑本机局域网 IPv4（不是 0.0.0.0），Host 必须正好是 `<ip>:<port>`（防 DNS 重绑定），链接带一次性 `?k=` 口令，首次访问换 HttpOnly Cookie 后 302 去掉口令；只接受 GET/HEAD，路径仍走 `serveDesignFile` 的 realpath 校验，并给 HTML 补 viewport；30 分钟无请求自动关。二维码用移植的 `lib/design/qr.js`（MIT，版本 1–10、纠错 M）在前端画 SVG。侧栏「手机预览」卡片显示二维码、地址、复制链接/停止；关掉「手机」等于停分享，切屏会把分享地址跟到当前屏（`/design/share/file`）。
  - 素材上传/删除：`/design/upload` 收 base64（只有这个路由把 body 限额放宽到 12MB，素材本身 8MB 上限），`saveDesignAsset` 只认图片/字体白名单、文件名去路径、同名 `-2/-3` 不覆盖；删除走 `/design/trash` 移到 `design/.trash/<时间戳>-<名字>`，不做永久删除。素材区有「上传」「×」，缩略图仍走设计服务器。
  - 源码编辑：卡片头「源码」和选中面板「源码」打开等宽编辑器（`/design/file`、`/design/save`），只允许设计目录内 html/css/js/json/md/txt/svg/csv，512KB 上限；Ctrl/Cmd+S 保存、Esc 关闭，未保存关闭会确认。保存后 `load()` 刷新画布，设计服务器的文件监听会触发 iframe 重载。
  - 顺带修：画布 `.design-canvas` 加 `grid-auto-rows: max-content`——默认 auto 行被画布高度平分，卡片比手机屏矮一截会裁掉页面底部，连线终点也会算到卡片外面。
  - 验证：`npm run check` 全绿（38 文件 218/218、typecheck 0、native、build renderer 1,545.53 kB / CSS 137.88 kB）；插件 `node --test test/design.test.mjs` 通过（新增素材清洗/回收站/源码白名单/局域网地址/二维码/分享鉴权用例）。真机（`PERSON_WORKBENCH_DEBUG=1`）：上传 72KB PNG 出现在素材区、删除后进 `.trash`；源码改 `index.html` 标题保存成功、文件内容同步；「手机」生成 `http://192.168.0.111:60129/index.html?k=…` 二维码，探针验证 Host 不符 403、无口令 403、口令 302+HttpOnly、Cookie 页面 200 且含 viewport 无 picker、越界 404、POST 405；切到 detail.html 后地址跟着变；关面板后端口 ECONNREFUSED。截图 `.shots/design-share.png`、`.shots/design-source-editor.png`。
  - 限制：手机预览只读；二维码占侧栏、不可拖动；分享按设计目录复用同一个端口/口令，30 分钟无访问自动回收；源码编辑器没有语法高亮/撤销栈（浏览器原生）。

- 2026-12-03 应用图标换成用户指定的图案（蓝 `>` 折角 + 浅蓝竖条，白底圆角）：
  - 源图 `build/icon-src.png`（1254×1254，用户提供）；`System.Drawing` HighQualityBicubic 生成 `build/icon-16/24/32/48/64/128/256/512/1024.png`。
  - `build/icon.ico`（50,488 B）：打包 16/24/32/48/64/128/256 七档 **PNG 帧**（Vista+ PNG-in-ICO），资源管理器在 16/32 会取各自帧（实测窗口 small/big 图标与 ico 16/32 帧像素完全一致）。
  - 运行时窗口/任务栏图标：`src/main/index.ts` 的 `BrowserWindow` 加 `icon: resolveWindowIcon()`；`resolveWindowIcon` 依次找 `join(__dirname,'../../build/icon.ico')`（开发/preview 态）与 `join(process.resourcesPath,'app/build/icon.ico')`（便携版），都不存在则回退 Electron 默认图标，不影响启动。
  - 便携版：`scripts/build-portable.mjs` 增加 `cpSync(build → app/build)`（否则运行时找不到图标），并新增 `embedExeIcon()` 用 Win32 `BeginUpdateResource/UpdateResource/EndUpdateResource` 把 ico 写进 `Person Workbench.exe` 的 `RT_ICON`(id 1..n) + `RT_GROUP_ICON`(id 1)，替代 rcedit 依赖；写入失败只告警不中断构建。
  - 验证：`npm run typecheck` 0；`npm run check` 212/212 + native + build 全过；`npm run lint` 0；`npm run portable` 成功，`dist/person-workbench-portable/resources/app/build/icon.ico` 50,488 B 存在，便携 exe 的 `ExtractAssociatedIcon` 哈希 = 我们 ico 的哈希（原版 electron.exe 不同）；临时 Electron 窗口读 `WM_GETICON`，ICON_BIG/ICON_SMALL 与 ico 32/16 帧字节一致。
  - 生效条件：主进程改动需重启桌面壳；运行中的实例仍是 12-02 启动的旧主进程，重启后生效。
  - 遗留：`build/icon-src.png`（1.19 MB）留在仓库作为再生成源；早前 `design/icons/` 三个备选方案已作废（用户改用本图）。

- 2026-12-03 DSH 会话注入「运行提示」，让模型改用工作台启动项目：
  - 问题：DSH 会话里的模型习惯自己在后台 `npm run dev` / `java -jar` 等常驻拉起项目，进程脱离工作台的端口探活、日志、预览与停止管理，工作台显示没运行、也停不掉。
  - 方案：插件在 `agent/pre-step` waterfall 新增第二个监听，调用 `injectLaunchHint`，在「首步骤 + enter + 有消息」时往决策里插入一条 `source.kind='workbench-launch-hint'` 的 user 消息，提示启动/运行/预览走工作台「启动」(`/server action=start`)，不要自己后台常驻起进程；仍允许 shell 短时跑一次性命令（装依赖、单元测试）。
  - 门禁：仅当 `memoryContextFor(agent)` 命中（当前 cwd 属于已由主进程推过快照的工作台项目）才注入，普通 DSH 会话不受影响；**按项目根只注入一次**（`this.launchHintedRoots` Map，上限 100），同一项目反复进入不重复。
  - 开关：`config.launchHint !== false` 时开启（默认开），构造器 `this.launchHintEnabled`；显式 `launchHint:false` 可关闭。
  - 改动：`plugins/dsh-dev-workbench/index.js`（constructor 加开关与 `launchHintedRoots`）、`plugins/dsh-dev-workbench/lib/workbench/events.js`（`injectLaunchHint` + `agent/pre-step` 监听 + 导出）、`plugins/dsh-dev-workbench/test/memory.test.mjs`（新增 1 条用例）。
  - 验证：`node --check` 两个文件通过；`node --test test/memory.test.mjs` 19/19（含新用例：无快照不注入、有快照首步注入且文案含「工作台运行提示/启动」、同根不重复、非首步不注入）；插件全部测试文件各自 0 fail；`test/find.mjs` 通过。

- 2026-12-02 设计工作台 v1：
  - 壳内原生 `DesignPane` 替换占位页；设计 tab 复用当前项目会话（已有 `devSessionId` 直接复用，跨项目走 `rootRequest` 切根；旧的 design 专用会话保留兼容，不再新建）。
  - Host 插件新增 `lib/design/static-server.js`（127.0.0.1 随机端口、picker 注入、HTML 变量、多屏文件、tokens）、`lib/design/versions.js`（40 版/240 文件内存快照）、`lib/workbench/design.js`（`ensureDesignServer`/`designSnapshot`/`designRestore`/`designCreateScreen`/`broadcastDesignOpen`）、`lib/design/tool.js`（`design_open` 工具，按 cwd/路径/HTML 解析 design 根）、`lib/routes/design.js`（`/design/state|open|snapshot|versions|restore|new`）。
  - 触发：模型调 `design_open` 为权威入口；`session/event` 的 user/message 命中「设计稿/设计一下/画个界面/原型图/落地页/海报」等具体短语时 30 秒节流兜底；两者广播 `{type:'design',action:'open'}`，经主进程 SSE watcher → `design:signal` → App 自动切 tab。
  - 画布：多 iframe、按 kind 设备框、ResizeObserver 等比缩放、文件变更 SSE 自动刷新、点选元素经 picker postMessage 回传、设计变量读取 `tokens.css`、简版版本快照/恢复；「交给开发」把设计路径/文件/选中元素/目标框架插入 DSH composer。
  - 导出：工具栏「导出」把选中屏渲染成 PNG 存到 `design/exports/`，成功后把绝对路径写进剪贴板。截图在主进程 `src/main/design-export.ts`：隐藏 `BrowserWindow`（`paintWhenInitiallyHidden`）加载设计服务器页面，按 `scrollHeight` 加高窗口导出整页长图（上限 12000），`capturePage` 后写文件；只接受本机回环 URL，文件名会清掉目录分隔符和非法字符，目标路径再校验不越出设计目录。`exports/` 已被素材扫描和文件监听忽略，导出不会触发画布重载。
  - 原型屏间连线：插件 `parseDesignLinks` 扫设计目录里的 HTML，认 `a[href]`、`data-href`、`data-to` 和 `onclick` 里的 `location.href/assign/replace`，归一成 `{from,to}`（目标必须是同目录已知页面，外链/锚点/目录外目标忽略），`/design/state` 一并返回 `links`；picker 载入后把页面里所有跨屏按钮的位置（屏内坐标）报给画布，连线从真实按钮出发、落到目标屏最近的边，量不到按钮位置时才退回卡片边缘，横向排走左右、竖向排走上下（按空隙最大的一侧选方向，避免单列布局横穿画布）；连线画在卡片之上（`z-index:3`）看得清从哪个按钮出去，悬停加粗、点击定位目标屏，两屏互链时起点错开 12px；右栏「连线」列出 `源屏 → 目标屏`，点击同样定位；工具栏「演示」进入全屏演示，picker 在演示模式拦截页面内链接的点击并 postMessage 回传，画布按栈换屏、左右滑入过场，Esc 返回上一屏、栈空退出。
  - 文件：`src/shared/design.ts`、`DesignPane.tsx`、`styles/design.css`、`test/design.test.ts`；`task-notifications`/`preload`/`types`/`main/index`/`workbench.ts`/`App.tsx` 接入。素材库新增 `lib/design/assets.js`、`DesignAssetList.tsx`，`/design/state` 返回 `assets`；连线新增 `lib/design/static-server.js` 的 `parseDesignLinks`/`normalizeDesignLink`、`designLinkList`、`designArrow`/`resolveDesignNav` 与演示 UI。
  - 验证：`npm run check` 38 文件 217/217、typecheck 0、native 通过、build main 224.66 kB / preload 12.37 kB / renderer 1,532.78 kB / CSS 134.50 kB；插件 design 测试通过（静态服务/路径穿越/Host/picker 含 links 上报/版本/素材扫描/工具注册/关键词节流/连线解析）；真机 1440×861：新建设计屏、1280×800 iframe、picker 选中 `.action`、交给开发插入 composer、`/design/open` 自动切 tab、改文件 iframe `?v=4→6`；素材库真机 1 张 `sample.png` 缩略图 1424×861 正常、复制路径写入系统剪贴板、插入引用进 DSH composer；导出真机：1280×800 设计稿（内容 1478 高）导出 `exports/screen-1-20261203-091455.png`，1280×1478、32 KB，内容与页面一致，工具栏按钮与 IPC 两条路径都通过，剪贴板得到绝对路径，非回环地址返回「只能导出本机设计预览」；连线真机：`a.html`↔`b.html` 互链夹具，`/design/state` 返回两条 link，右栏「连线」列出两项；picker 上报按钮框后，`a→b` 的线从 a 里按钮中心 `M336.5 115.7…` 出发、`b→a` 从 `M348.5 461.6…` 错开 12px 出发（未上报时退回卡片边缘）；点连线中点命中 `path.design-link-path`、选中 b.html 且列表高亮 `a.html→b.html`；演示从 b.html 进入、点「返回首页」切到 a.html（标题「2 屏」）、Esc 回 b.html、再 Esc 退出，截图 `.shots/design-links-button.png`、`.shots/design-demo-3.png`。模型真机调用也已验证：会话切到 `qwen-token-plan-cn/deepseek-v4.1-flash` 后，插件时间线出现两次 `design_open`（11:29:33、11:39:45，参数 `D:\project\design`），界面回复「已打开」。
  - 限制：DeepSeek 账号本轮额度用尽（`ACCOUNT_QUOTA`），GLM-5 返回 `AUTH`（密钥无效），目前靠 qwen-token-plan 路由完成真机调用；设计目录为空时 `design_open` 只广播打开、不产生版本快照（没有可存文件）。素材库只读扫描 `design/` 下的图片/字体，不做上传/删除；设计服务器和版本快照在宿主内存，DSH 重启后重建；版本只存设计文件，不存 exports/refs；设计稿是 HTML 视觉源，转 React/Vue 仍由 DSH 按稿实现。连线只在静态 HTML 里按源码解析链接，JS 运行时动态生成的路由/按钮不算；按钮位置依赖 picker 上报，页面内滚动或动态布局变化后要等下一次 resize/load 才更新，量不到按钮时退回卡片边缘；演示模式只处理站内页面跳转，`target=_blank`、外链和表单提交仍由 iframe 自己处理。
  - 真机时 `devwb:request` 的「目录不存在」循环定位为 localStorage `dev-root` 指向已删除的 `.tmp-maven-live\project`；重置到 `D:\project` 后停止，不是设计功能缺陷。

- 2026-12-01/02 工作台增加 Maven Clean / Install 与实时日志：
  - 发布区在 Maven 项目下显示 `Maven` 行，提供 `Clean` 与 `Install`，不再需要打开 IDEA 打包。
  - 后端新增 `POST /maven { path, goal: 'clean' | 'install' }`；`clean` 执行 `mvn clean`，`install` 执行 `mvn -DskipTests install`，复用现有环境注入、后台 job、SSE、活动流和通知；job 仍为 `kind:'build'`，新增 `goal`。
  - 实时日志：`runCommand` 把 stdout/stderr 增量交给 `onOutput`，`build` 每 200ms 写 `job.output` 并广播 `jobs`；任务第一次进入 running 时自动打开任务 tab 并切到日志页，运行中构建/Maven 按钮禁用，日志默认跟随底部，用户上翻后不抢滚动。任务 tab 同时显示路径、`Maven clean/install` 或 `构建`、运行/失败状态，可关闭。
  - `lib/detect.js` 的 Maven build/test/dev/聚合命令全部去掉 `-q`，普通构建也能看到 `[INFO]` 和 `BUILD SUCCESS`。
  - 编码：中文 Windows 上 Maven/Java 仍按 GBK 写 stdout，`runCommand` 不能直接 `String(Buffer)` 按 UTF-8 解码；已改用 `decodeText`（严格 UTF-8 失败后回退 GBK），并新增 GBK 真实字节测试。
  - 只对识别为 Maven 的项目显示：`activeBuildCommand` 匹配 `mvn`/`mvnw`，或 framework 为 `maven`；Gradle 的 `kind:'java'`/`framework:'spring'` 不会误显示。
  - 同时修复 `lib/http.js` 的 `sendJson`/`sendError` 返回值：路由分发靠返回值判断是否已处理，原实现返回 undefined 会在响应结束后继续落到 404 分支；改为返回 true 后 `/maven` 等 POST 路由正确停止。
  - 本轮改动：`plugins/dsh-dev-workbench/lib/detect.js`、`lib/workbench/build.js`、`lib/workbench/server.js`、`test/maven.test.mjs`、`src/renderer/src/DevWorkbenchPane.tsx`、`src/renderer/src/components/PublishPanel.tsx`。
  - 验证：`npm run check` 全过（36 个测试文件 205/205、typecheck 0、test:native、build main 218.84 kB / preload 12.00 kB / renderer 1,491.33 kB / CSS 124.94 kB）；`npm run lint` 0；`npm run doctor` 通过；真实临时 Maven 工程 clean 3.4s 删除 `target`，install 34.5s 生成 jar 并写入本地仓库；Electron 真机点 Install/Clean/构建，任务 tab 日志分别增长到 1864/766/1629 字符，运行中按钮禁用、结束后恢复，Node 工程不显示 Maven 行；真实 `mvn -o -N validate` 的 GBK 输出解码为 `[INFO] Building YSHOP商城管理系统 3.2`。
  - 限制：命令固定用 `mvn`，不走 `mvnw`；`install` 跳过测试；本地仓库和产物路径由 Maven 配置决定；任务日志只保留末尾 8000 字，长构建早期输出会被截掉；任务 tab 只跟随当前运行中的 build job，job 从 snapshot 淘汰后关闭。

- 2026-12-01 会话中心改为双栏树 + 分页：
  - 左侧树按「工作台 → 项目」显示：开发节点下列出项目名、会话数、路径，设计/记忆各一个节点；默认选中当前工作台和当前项目。
  - 右侧只显示选中项的会话；搜索时树计数同步过滤，当前分类 0 命中会自动跳到第一个有结果的项目/工作台；无结果显示“这个分类下没有匹配的会话”。
  - 分页改为每页最多 10 条，页内按项目重新分组，组头显示项目总会话数（跨页不清零）；设计/记忆同样按 10 条一页。
  - 拆分：新增 `src/renderer/src/lib/session-center-model.ts`（过滤、分组、树、选择、分页纯函数）、`lib/session-archive.ts`（本机归档读写）、`components/SessionTree.tsx`、`components/SessionList.tsx`；`SessionCenter.tsx` 只保留加载、选择、归档和打开会话的编排。
  - 验证：1440×861 下弹窗 938×678、树 237px；默认项目 40 条 / 4 页、每页 10 行；开发全部 61 条 / 7 页；设计 1 条无分页；搜索 `frontend` 从 project 自动切到 frontend（5 条）；搜索不存在词显示空态；点会话后弹窗关闭、会话切换调用保持原逻辑。
  - `npm test` 195/195、`npm run ci` 通过、lint 0、typecheck 0、build renderer 1,485.12 kB / CSS 124.89 kB；截图 `.shots/session-tree-1440.png`。
  - 弹窗从“顶部固定 92px”改为垂直居中（`align-items:center` + 24px 内边距），会话少的短弹窗不再贴顶；窄屏 10px 内边距。
  - 限制：树没做虚拟滚动，项目很多时整树滚动；分页会拆开大项目（页面内重复组头），不提供重命名/自定义分组。

- 2026-12-01 会话中心按项目分组 + 分页（历史，已被上一条树形会话中心取代）：
  - 开发会话按 `cwd` 分组，组头显示项目名、会话数、完整路径；组头在滚动时 sticky，当前项目仍排最前。
  - 分页按“项目整组”切：同一项目不会被拆到两页，单个项目超过 10 条时独占一页；设计/记忆没有项目分组，按 10 条一页。
  - 搜索、显示已归档、切换工作台都会回到第 1 页；翻页后列表滚回顶部；底部显示页码、总会话数、上一页/下一页。
  - 验证：开发页 61 条 / 4 页；第 1 页 `project 40` 条，第 2 页 4 个项目组共 9 条；设计页 1 条不显示分页；`npm run ci` 189/189、lint 0、typecheck 0；截图 `.shots/session-grouped.png`。

- 2026-12-01 文件预览改为内容嗅探 + 面板三视图：
  - 新增 `src/main/file-sniff.ts`：按图片 magic、BOM、NUL、UTF-8/GBK 解码嗅探，扩展名不再决定能否预览。
  - 新增 `src/main/text-index.ts`：LF/CRLF 行偏移索引，按行窗口解码；UTF-8/UTF-8 BOM/GBK/UTF-16 均可读。
  - `src/main/files.ts`：`readPreview` 返回 text/image/binary 三态；小文本保留 512KB 编辑上限与 sha256 版本冲突；大文本只返回 `large` 元信息和行窗口；二进制返回首窗十六进制；新增 `files:read-text`、`files:read-hex`。
  - 渲染层：`FilePreview` 增加「文本 / 十六进制 / 图片」视图切换；新增 `LargeTextPreview`（固定行高虚拟列表，200 行一窗）与 `HexPreview`（4KB 一页）；`FileTab` 增加 `view`。
  - 验证：50MB / 437,833 行中文 txt 冷打开到首行 128ms（主进程 read 79ms），滚动窗口 1ms；未知扩展名文本、NUL 二进制、PNG、`.env`、GBK 文本均按预期；小文本编辑/保存/冲突路径未改。
  - `npm run ci` 182/182、lint 0、typecheck 0、test:native `pngBytes 7476`、build main 216.62 kB / preload 12.00 kB / renderer 1,473.97 kB / CSS 120.47 kB；截图 `.shots/preview-large-text.png`、`.shots/preview-binary-hex.png`。
  - 限制：大文件只读、不提供搜索/自动保存；超过 10MB 的图片降级为十六进制 + 默认程序；十六进制按页加载，不做全文映射。

- 2026-12-01 扩大文件预览类型（历史，已被内容嗅探取代）：
  - `.env` 家族（`.env`、`.env.local`、`.env.development`、`.env.production.local`）和无点的 `env`/`env.example` 按文本预览。
  - 增加 `.dockerignore`、`.eslintignore`、`.prettierignore`、`.browserslistrc`、`.nvmrc` 等点文件；`.mdx`、`.lock`、`.csproj`、`.graphql`、`.proto`、`.tf`、`.ipynb` 等扩展名。
  - 未知扩展名不再一律拒绝：小于 512 KB 且不在二进制名单（zip/fonts/media/exe/db/pdf 等）里就按文本试读，主进程仍用 NUL 检查兜底二进制。
  - 验证：新增 1 条单测，`npm test` 172/172、lint 0、`npm run ci` 通过；真实 `.env.development` 走 `previewKindFor + decodeTextFile` 返回 text、可编辑。
  - 注意：判定在主进程，**需要重启应用**（不是只刷新页面）才生效。

- 2026-12-01 修复文件/目录右键菜单不关闭：
  - 现象：在左侧目录右键点「启动」后菜单仍停在那里。
  - 根因：`ContextMenu.tsx` 的菜单项只执行动作，没有在点击后调 `onDismiss`；外部点击/点遮罩才能关。
  - 修法：`.file-menu` 根节点加 `onClick={onDismiss}`，文件菜单与 tab 菜单共用；按钮自身 `onClick` 先执行，再冒泡关闭菜单。
  - 验证：`npm run ci` 171/171、lint 0、build 通过；真机右键 futures-lab 点「启动」后 `.file-menu` 数量为 0，服务进入启动流程（该临时项目自身 exited，与菜单无关）。

- 2026-12-01 修复只读文件路由双重响应：
  - 现象：左栏文件树/目录选择/文件预览报 `devwb:request fetch failed`。
  - 根因：`lib/routes/files.js` 的 `return sendJson(...)` 返回 undefined，`router.js` 的 `if (await handleFilesReadRoute(...))` 判假后继续落到 405 分支，对已发响应再次 `writeHead`；DSH gzip 中间件下直接销毁连接。
  - 修法：router 判断改为 `(await handleFilesReadRoute(...)) || res.headersSent`，并写中文注释说明。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0；临时 DSH 上 `/tree`、`/scan`、`/file` 带 gzip 均 200（此前 Empty reply），identity 也正常。

- 2026-11-30 审计 P1（第二十四批）：`index.js` 按域拆到 `lib/workbench/*`：
  - 顶层常量/工具函数移入 `lib/workbench/common.js`（57 个导出）；`Workbench` 的 61 个方法按域拆成 `lib/workbench/server.js`（14 个）、`events.js`（18 个）、`build.js`（13 个），均为导出函数，index 里 `Object.assign(Workbench.prototype, ...)` 装回原型。
  - `index.js` 2,547→419 行；方法数与拆分前 61/61 一致。拆完不再调整后端结构。
  - 修完拆分漏导入后：`npm run lint` 0、`npm run ci` 171/171、typecheck 0、test:native 320×240 pngBytes 7511、build main 208.33 kB / preload 11.74 kB / renderer 1,463.21 kB / CSS 118.14 kB。
  - 重启 DSH 后实测：/state 200（17 项目）、/sessions 200（78 条）、/tree 200（20,132 B）、/scan 200（7,796 B）；`/server start` 启动 tradeBeacon/frontend 后 running、/logs 5 行、`/server stop` 返回 stopped，DSH 未退出。

- 2026-11-30 审计 P1（第二十三批）：只读文件路由下沉：
  - 新增 `lib/routes/files.js`（122 行）：/scan、/inspect、/tree、/find、/file、/fs，按文件/目录功能归组（不按 GET/POST）。
  - `lib/router.js` 576→465 行，只留 HTTP 闸门、SSE、状态/日志/差异/会话读取和分发。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0；重启 DSH 后 /state、/sessions、/scan、/tree、/file、/fs、/memory/trace 全 200，/server start/stop 200。

- 2026-11-30 审计 P1（第二十二批）：插件路由按功能分组：
  - 新增 `lib/routes/server.js`（/server /build /deploy /snapshots /rollback /publish /notify /mode）、`memory.js`、`sessions.js`、`git.js`、`workspace.js`。
  - `lib/router.js` 805→576 行，只留 HTTP 闸门、GET 只读接口、body 读取和分发。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 6 组测试全过；重启 DSH 后 /state、/sessions、/tree、/scan、/memory/trace 200，/server start/stop 200。

- 2026-11-30 审计 P1（第二十一批）：插件 HTTP 路由下沉：
  - 新增 `lib/router.js`（805 行）：`handleRequest` 与全部路由分支；仅把 9 个 index 本地 helper（PREFIX、cleanSummary、crumbsOf、eventText、listArtifactSnapshots、listDirectories、listRoots、sanitizeEnv、userMessageText）通过 `deps` 注入，避免循环依赖。
  - `index.js` 3,323→2,547 行；HTTP 层、记忆 API、路由都已独立。
  - 下一步：把 `router.js` 按 `/server`、`/memory`、`/sessions`、`/git` 分组拆成 `lib/routes/*.js`，共用一个小 dispatcher。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 6 组测试全过；重启 DSH 后 `/state`、`/sessions`、`/tree`、`/scan`、`/memory/trace` 全 200；`/server start`/`stop` 均 200。

- 2026-11-30 审计 P1（第二十批）：插件记忆 API 下沉：
  - 新增 `lib/memory-api.js`（446 行）：记忆常量、语义选择、注入、候选提炼与纯函数；只依赖 `ctx/session`，不持有 Workbench 状态。
  - `index.js` 3,742→3,323 行；`clip`/`TEXT_PREVIEW` 移到 `lib/shared.js`，记忆模块复用。
  - 路由 switch `handleRequest`（约 800 行）仍在 `index.js`；下一步把它整体移到 `lib/router.js`，再按 `/server`、`/memory`、`/sessions`、`/git` 分组。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 6 组测试全过（memory 18/18）；重启 DSH 后 `/state` 200（25,300 B）、`/sessions` 200（16,455 B）、`/memory/trace` 200。

- 2026-11-30 审计 P1（第十九批）：CSS 按功能拆分 + 插件 HTTP 层下沉：
  - `styles/app.css` 从 3,249 行拆成 7 个功能片段并按原顺序 `@import`：`preview.css`（416）、`env.css`（439）、`ssh.css`（398）、`settings.css`（360）、`session.css`（367）、`memory.css`（1,205）、`preview-launcher.css`（64）；级联顺序不变。
  - 插件新增 `lib/http.js`：JSON 响应、body 限制、回环判断、Host 白名单、JSON 体解析；`index.js` 删除本地实现并导入，3,822→3,742 行。
  - `handleRequest` 路由 switch 仍在 `index.js`，且依赖约 60 个本地 helper；下一步应把整段 helper + 路由先整体移到 `lib/api.js`，再按 route 组拆，避免现在硬切造成循环依赖。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build CSS 118.14 kB；插件 6 组测试全过；重启 DSH 后 `/state` 200（25,300 B）、`/tree` 200（19,628 B）。
  - 真机：17 个顶层目录、顶栏 36px、会话中心 720×201、记忆页可进入（本轮未逐项核样式）。

- 2026-11-30 审计 P1（第十八批）：合并过细的视图组件：
  - 撤回 `WorkbenchHead`（约 55 行）与 `FileTabs`（约 71 行），标记与 tab 渲染并回 `DevWorkbenchPane`；`WorkbenchPreviewBody`（约 110 行）保留。
  - 组件文件 11→9：ContextMenu/EmbeddedPreview/FilePreview/ProjectConfigDialog/PublishPanel/TopBar/TreeRow/WorkbenchPreviewBody/WorkbenchSidebar。
  - `DevWorkbenchPane.tsx` 1,577→1,636 行（行数回升，文件数与 props 中转减少）。
  - 新约定：只有被两处以上复用或单文件超过约 120 行才拆新组件，同一屏区域不再按 50 行切。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.21 kB；真机顶栏 10 个工作区、17 个目录、打开测试.txt 出 tab 正常。

- 2026-11-30 审计 P1（第十七批）：左栏拆成 `WorkbenchSidebar`：
  - 新增 `src/renderer/src/components/WorkbenchSidebar.tsx`（搜索框、搜索结果、目录树容器、⋯ 菜单入口、发布 slot），读取/菜单动作仍由面板与 hook 提供。
  - `DevWorkbenchPane.tsx` 1,616→1,577 行。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.69 kB；真机 17 个顶层、`dy` 展开出测试.txt、发布区与搜索框正常。
  - 限制：右键菜单与 ⋯ 菜单本轮未逐项点击。

- 2026-11-30 审计 P1（第十六批）：工作台顶栏拆成 `WorkbenchHead`：
  - 新增 `src/renderer/src/components/WorkbenchHead.tsx`（标题、工作区下拉、打开文件夹/刷新/环境按钮）；切根确认仍由面板 `changeRoot` 处理。
  - `DevWorkbenchPane.tsx` 1,639→1,616 行。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.20 kB；真机 10 个工作区选项、17 个目录、环境弹窗正常打开。
  - 限制：环境弹窗关闭/取消路径未逐项点测。

- 2026-11-30 审计 P1（第十五批）：文件搜索收敛到 `useWorkbenchSearch`：
  - 新增 `src/renderer/src/hooks/useWorkbenchSearch.ts`，收进 query/results/searching、220ms 防抖、根目录/端口变化时取消上一轮。
  - `DevWorkbenchPane.tsx` 1,670→1,639 行（Measure-Object 计数）。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.84 kB；真机搜索 `README` 返回 40 条结果。
  - 限制：搜索无分页/回车立即搜索，仍是输入防抖。

- 2026-11-30 审计 P1（第十四批）：预览/日志正文拆成 `WorkbenchPreviewBody`：
  - 新增 `src/renderer/src/components/WorkbenchPreviewBody.tsx`，收进 H5 手机框/Web 预览、guest 尺寸、带色日志、空态与小程序提示；webview 生命周期仍在 hook。
  - `DevWorkbenchPane.tsx` 1,716→1,670 行。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.62 kB；真机启动 frontend 后预览出现，切「日志」见 33 行，停止正常。
  - 限制：运行 tab、服务器状态行、工具栏仍在面板。

- 2026-11-30 审计 P1（第十三批）：工作区选择收敛到 `useWorkbenchWorkspace`：
  - 新增 `src/renderer/src/hooks/useWorkbenchWorkspace.ts`，收进 root/recentRoots/activePath/openPaths、TABS_KEY/ACTIVE_KEY 持久化、openPathsRef、addTab/closeTab。
  - `DevWorkbenchPane.tsx` 1,751→1,716 行；根目录加载（tree/state/scan）仍由面板编排。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.44 kB；真机重载恢复上次 active tab、17 个顶层目录；切到 frontend tab 后刷新仍保持该 tab。
  - 限制：根目录初始化与 rootRequest 拦截仍在面板。

- 2026-11-30 审计 P1（第十二批）：项目动作收敛到 `useWorkbenchActions`：
  - 新增 `src/renderer/src/hooks/useWorkbenchActions.ts`，收进 busy、projectConfig/projectSaving、runAction、startTarget/stopProject、buildProjectAt/buildProject、deployProject、openProjectConfig、launchProject、saveProjectConfig。
  - `DevWorkbenchPane.tsx` 1,877→1,751 行；root/activePath/openPaths 选择、ctrl+s 与 JSX 仍在面板。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,461.83 kB；真机点「启动」后 tab「运行中」且预览出现，点「停止」后「未运行」、预览消失、5173 释放；water_app 图标打开「构建配置」弹窗，Esc 关闭。
  - 限制：本轮未重测保存配置、构建、部署的成功路径。

- 2026-11-30 审计 P1（第十一批）：项目派生视图收敛到 `useWorkbenchProjects`：
  - 新增 `src/renderer/src/hooks/useWorkbenchProjects.ts`，收进 rootProject/activeProject/targetOptions/activeTarget/server/serverForPath/projectByPath/projectForPath/serverStatusForPath/activeEntry/isMiniprogram/activeBuildCommand/targets/running/starting。
  - `DevWorkbenchPane.tsx` 1,948→1,877 行；启停/构建/部署/配置保存动作仍留在面板，等下一批 `useWorkbenchActions`。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,460.60 kB；真机重载 17 个顶层目录、5 个项目图标，外部启动 tradeBeacon/frontend 后 tab 显示「运行中」。
  - 限制：项目动作与 root/activePath 选择尚未进 hook。

- 2026-11-30 审计 P1（第十批）：`/state`、`/scan` 与 SSE 刷新收敛到 `useWorkbenchState`：
  - 新增 `src/renderer/src/hooks/useWorkbenchState.ts`，收进 snapshot/scan、`refreshState`、`scheduleStateRefresh`（120ms 合并）、`/events` 订阅（state/server/builds/jobs/deploys 触发刷新，logs/connected 通过 `refreshLogsRef` 拉日志）；`serverIdRef` 由面板维护。
  - `DevWorkbenchPane.tsx` 1,988→1,948 行；根目录加载、项目映射与启停动作仍留在面板，等下一批 `useWorkbenchProjects`。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,459.96 kB；真机重载后 17 个顶层目录、4 个项目启动图标；从外部启动 tradeBeacon/frontend 后 tab 通过 SSE 更新为「运行中」，停止后恢复。
  - 限制：状态刷新仍是 120ms 合并；项目启停/构建/配置保存尚未收进 hook。

- 2026-11-30 审计 P1（第九批）：日志流收敛到 `useWorkbenchLogs`：
  - 新增 `src/renderer/src/hooks/useWorkbenchLogs.ts`，收进 logsByPath、logsRef、跟随底部判断、`onLogsScroll`、`resetFollow`、`refreshLogs`、`clearLogs`；保留 generation/cursor 增量读取、100ms 合并、停止后不覆盖最后一份日志。
  - `DevWorkbenchPane.tsx` 2,064→1,988 行；SSE `connected/logs` 事件改为调 `refreshLogs`。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,459.46 kB；真机启动 tradeBeacon/frontend 后日志页 33 行（Vite ready），点「清空」后清空，停止服务保留日志。
  - 限制：清空后若有新日志会立即再出现一行；超过一屏的日志跟随未做长跑压测。

- 2026-11-30 审计 P1（第八批）：文件 tab 收敛到 `useWorkbenchFiles`：
  - 新增 `src/renderer/src/hooks/useWorkbenchFiles.ts`，收进 fileTabs/activeFilePath/tabMenu、派生预览字段、脏文件确认、`previewFile`（seq 防旧结果落地）、单个/批量关闭（批量只确认一次）、编辑开始/取消、保存（版本冲突确认覆盖）、默认程序打开。
  - `DevWorkbenchPane.tsx` 2,290→2,064 行；Ctrl+S、rootRequest 未保存拦截、tab 展示仍留在面板。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,458.87 kB；真机 `dy → 测试.txt` 打开 tab，点编辑出现 textarea，输入后点「退出编辑」弹未保存确认，确认后回到只读。
  - 限制：本轮未重测保存成功/版本冲突覆盖；脏点样式靠确认框出现间接验证。

- 2026-11-30 审计 P1（第七批）：目录树收敛到 `useWorkbenchTree`：
  - 新增 `src/renderer/src/hooks/useWorkbenchTree.ts`，收进 tree/treeError/expanded/selected、`loadingDirsRef`、`watchTree` 订阅、整体刷新（走 `mergeTreeEntries`）、按目录刷新（串行 `replaceTreeDir`）、按需 `loadDir` 一层、`resetTree`。
  - `DevWorkbenchPane.tsx` 2,349→2,290 行；`toggleDir` 仍留在面板，只负责展开状态 + 调 `loadDir` + 展开后顺手 `/inspect` 补项目图标（跨 hook 联动留在面板编排）。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,457.57 kB；真机 `dy` 展开出 ai-company/docs/scripts/测试.txt/README.md；外部新建 `dy\实时测试2.txt` 约 1.8s 内出现，删除后消失。
  - 限制：首次根目录加载仍由面板负责（要同时写 snapshot/scan/activePath）；树监听仍只针对当前 root。

- 2026-11-30 审计 P1（第六批）：预览状态收敛到 `useWorkbenchPreview`：
  - 新增 `src/renderer/src/hooks/useWorkbenchPreview.ts`，把 Web/H5 偏好（localStorage 持久化）、机型、guest id、预览错误、stage 尺寸、两个 webview ref、H5 缩放、设备模拟 effect、ResizeObserver、刷新/DevTools 收进 hook；面板只保留 `previewUrl` 与“在系统浏览器打开”。
  - `DevWorkbenchPane.tsx` 2,437→2,349 行；删除约 90 行 state/effect/callback 与 8 个不再使用的 import。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、build main 208.33 kB / preload 11.74 kB / renderer 1,456.71 kB / CSS 118.13 kB；真机选中 `tradeBeacon/frontend` 后内嵌预览正常，切 H5 后 guest `393×852 / DPR 3`，切回 Web 正常；停止服务后 5173 释放。
  - 限制：ResizeObserver 仍需 `enabled/view` 变化触发；H5 设备切换只验证了默认机型。

- 2026-11-30 审计 P1（第五批）：文件/树右键菜单合并：
  - 新增 `src/renderer/src/components/ContextMenu.tsx`，同时导出 `FileTabMenu`（tab 关闭/其他/右侧/全部）与 `FileContextMenu`（新建、启动/停止、构建小程序、配置、打开、重命名、删除、显示、复制、刷新），共用 `.file-menu` 样式。
  - `DevWorkbenchPane.tsx` 2,580→2,437 行；删除两段 `createPortal` 菜单 JSX，改为回传 `actions` 对象。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、test:native `pngBytes 7511`、build renderer 1,455.98 kB；真机目录右键 8 项、tab 右键 4 项、「全部关闭」后 tab 数 0，无 console 异常。
  - 限制：菜单内的启动/停止、构建、重命名/删除未逐项点击验证。

- 2026-11-30 审计 P1（第四批）：发布/服务器面板组件化：
  - 新增 `src/renderer/src/components/PublishPanel.tsx`（发布/服务器 tab、Git、发布目标、构建/跳过构建、上次部署；SSH 面板仍常驻、由 `active` 控制）。
  - `DevWorkbenchPane.tsx` 2,636→2,580 行；删除原 `createPortal` 发布区块与未使用的 `SshPanel` 导入。
  - 验证：typecheck、lint 0、build renderer 1,456.82 kB；真机进入 `water_app` 发布区显示「发布 / water_app / Git / 未配置发布目标 / 构建 / 跳过构建」，点「服务器」切到「还没有服务器」，再切回发布正常，无 console 异常。
  - 限制：发布面板只做展示，部署/构建仍由面板回传；服务器 tab 的 SSH 连接/上传未重测。

- 2026-11-30 审计 P1（第三批）：文件预览区组件化：
  - 新增 `src/renderer/src/components/FileTabs.tsx`（应用预览 tab + 文件 tab 列表、脏点、右键菜单、关闭）与 `components/FilePreview.tsx`（文件头、加载/错误、编辑器、代码高亮、图片、不可预览提示）；读取、保存、脏确认仍由面板调度。
  - `DevWorkbenchPane.tsx` 2,762→2,637 行；删除原文件 tab 与文件预览 JSX，移除未使用的 `fileSizeLabel` 导入。
  - 验证：`npm run ci` 171/171、lint 0、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 208.33 kB / preload 11.74 kB / renderer 1,457.02 kB / CSS 118.13 kB；真机打开 `dy\测试.txt` 出 tab，头部显示名称/相对路径/大小/编辑/默认程序打开，编辑出 textarea 与脏点，取消退出，tab 右键四项菜单，关闭后 tab 数 0。
  - 限制：`DevWorkbenchPane` 仍约 2.6 千行；发布面板、文件菜单、树右键等尚未拆。

- 2026-11-30 审计 P1（第二批）：配置弹窗与顶栏组件化：
  - 新增 `src/renderer/src/components/ProjectConfigDialog.tsx`（启动/构建配置表单、遮罩/Esc/保存态）与 `components/TopBar.tsx`（品牌、引擎状态、系统状态、截图/设置/重载/DSH 设置/DevTools/重启）。
  - `DevWorkbenchPane.tsx` 2,953→2,762 行；`App.tsx` 1,218→1,127 行；`SystemBadge` 的引用随顶栏移入 `TopBar`。
  - 验证：typecheck、lint、`npm run ci` 171/171、test:native 320×240 `pngBytes 7511`、build renderer 1,457.14 kB；重启/重载后顶栏 6 个按钮与「会话 / 新建会话」正常，`water_app` 图标打开「构建配置 · water_app」且只有构建命令，Esc 关闭；截图 `.shots/p1b-topbar.png`。
  - 限制：`DevWorkbenchPane` 仍约 2.8 千行；文件预览、发布面板、文件菜单等尚未拆。

- 2026-11-30 审计 P2（第一批）：测试自动发现、ESLint、CI 与错误日志：
  - 新增 `scripts/run-tests.mjs`，自动发现 `test/*.test.ts|*.test.mjs` 与插件 `test/*.test.mjs` + `find.mjs`；`npm test` 不再维护 31 个文件的硬编码列表，当前 171 tests。
  - 新增 `eslint.config.mjs`（ESLint 9 + typescript-eslint + react-hooks），`npm run lint` 0 errors / 0 warnings；`npm run ci` = lint + check；新增 `.github/workflows/ci.yml`（windows-latest，Node 22，lint/typecheck/test/build，不跑需要交互桌面的 `test:native`）。
  - lint 抓到 P0 拆分漏搬的三个运行时缺陷并修复：`index.js` 调用了未导入的 `publishHints`；会话摘要路径的 `eventText`/`cleanSummary` 无定义；文件预览上限 `FILE_PREVIEW_BYTES` 未导入。补了 `tree-port.test.mjs` 的发布提示/预览上限断言。
  - 新增 `src/main/log.ts` 的 `logMainError`，接到 `settings.load` 与活动读写的兜底 catch，避免静默吞错。
  - 验证：`npm run ci` 退出码 0（171/171 tests、lint 0、typecheck 0、test:native 320×240 `pngBytes 7476`、build main 208.33 kB / preload 11.74 kB / renderer 1,456.46 kB / CSS 118.13 kB）；重启 DSH 后 `/sessions` 返回 77 条会话、14 条非空摘要，`publishHints`/`FILE_PREVIEW_BYTES` 运行时可用。
  - 限制：CI 尚未在 GitHub 上真实跑过；`test:native` 仍只能在本地 Windows 桌面执行。

- 2026-11-30 审计 P1（第一批）：拆渲染层辅助模块、树行与内嵌预览组件：
  - `DevWorkbenchPane.tsx` 从 3,349 行降到 2,953 行。新增 `src/renderer/src/lib/dev-workbench-ui.ts`（本地存储键、路径/会话/格式化辅助、`FileTab` 等 UI 类型）与 `src/renderer/src/components/TreeRow.tsx`、`components/EmbeddedPreview.tsx`；配置弹窗暂未拆出。
  - `styles.css` 按原顺序拆成 `styles/base.css`（597 行）、`styles/workbench.css`（871 行）、`styles/app.css`（3,249 行），入口只剩三条 `@import`，级联顺序不变。
  - 验证：`npx tsc --noEmit -p tsconfig.web.json` 通过；`npm run check` 170/170、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 207.97 kB / preload 11.74 kB / renderer 1,456.46 kB / CSS 118.13 kB。
  - 真机（重载 9334）：左栏 17 个顶层目录，点 `dy` 后 17→24 行；启动 `tradeBeacon/frontend` 后内嵌 webview 正常显示首页；H5 guest `innerWidth=393 / innerHeight=852 / DPR=3`。
  - 限制：`DevWorkbenchPane.tsx` 仍有约 3 千行；App/顶栏、配置弹窗、会话中心尚未继续拆；`app.css` 仍约 3.2 千行。

- 2026-11-30 审计 P0：插件拆分、探测缓存并发、预览死路径清理：
  - 插件从单文件拆成 `index.js`（路由/服务/活动，约 4,045 行）+ `lib/shared.js`（通用工具与 `mapLimit`）+ `lib/detect.js`（包管理器/框架/端口/小程序识别）+ `lib/tree.js`（目录树/文件搜索）；`index.js` 保留 re-export，测试与调用方路径不变。原文件约 5,200 行 / 230 KB，拆分后 index 约 179 KB。
  - 探测性能：`managerRuns` 加模块级缓存（成功 5 分钟、失败 30 秒）；`collectProjects` 同层最多 4 路并发且保序；`Workbench.snapshot()` 项目探测最多 4 路并发。重启后 `/state` 冷 40ms / 热 8ms、`/scan` 冷 204ms / 热 184ms、`/tree` 14ms（审计前分别 440/67、218/222、9ms）。
  - 预览死路径：`src/main/preview-window.ts` 从 278 行缩到约 63 行，只保留内嵌 webview 的设备模拟与“系统浏览器打开”两个 IPC；删除独立预览窗口管理器、状态广播与 open/close/reload/devtools/setDevice/getState/onState；共享契约同步收敛，删除 `test/preview.test.ts`。
  - 回归：拆分时漏搬 `stripAnsi`/`ANSI_PATTERN`，项目第一条日志触发 `ReferenceError` 并杀死整个 DSH 宿主；已把两者放回 `lib/shared.js` 并由 `index.js` 导入，新增 `test/shared.test.mjs` 锁住 ANSI/null 输入。
  - 验证：`npm run check` 170/170、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 207.97 kB / preload 11.74 kB / renderer 1,456.30 kB / CSS 118.14 kB；前台 DSH 与运行中的应用引擎均实测启动 `tradeBeacon/frontend`，服务 `running`、日志 34 行、宿主未退出；停服务后 5173 释放。
  - 限制：P1（拆 `DevWorkbenchPane`/样式/共享类型）与 P2（ESLint/CI/测试文件自动发现）未做；`readTree` 仍为同步预算模型。

- 2026-11-30 内嵌预览只显示顶部 150px 修复：
  - 症状：Web 预览的 webview 元素已 576×609，页面 guest 的 `innerHeight` 仍是 150，页面被截在顶部。
  - 根因一：`.dev-preview-webview` 的 `display:block` 覆盖了 webview shadow DOM 里的 `:host { display:flex }`，内部 iframe 的 `flex:1 1 auto` 失去高度来源，退到默认 150px。
  - 根因二：首次挂载时预览区还没量到尺寸，Electron 按默认 150px 创建 guest；之后只改 CSS 高度，guest 视口不跟随。
  - 修复：`EmbeddedPreview` 增加 `width/height` 并在 `<webview>` 上用内联 `style` 明确尺寸；Web 模式等 `previewStage` 量到非零尺寸后再挂载，H5 直接传设备逻辑宽高；`.dev-preview-webview` 改回 `display:flex`。
  - 验证：1440×900 下 webview 576×609、guest `innerHeight=609`；窗口缩到 1280×820 后 webview 576×529、guest `innerHeight=529`；H5 仍为 393×852/DPR 3；截图 `.shots/preview-height-fixed.png`。`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 13710`、build main 216.77 kB / preload 12.43 kB / renderer 1,456.30 kB / CSS 118.14 kB。
  - 限制：窗口不可见（最小化/被遮挡）时 ResizeObserver/rAF 不触发，预览尺寸要等窗口重新可见后才更新。

- 2026-11-30 会话中心「新建会话」移到顶栏：
  - `SessionCenter` 删除 header 内的新建按钮和 `onCreate` 属性，只保留搜索、归档、打开会话；顶栏「会话」右侧新增「新建会话」。
  - 新按钮复用 `createHistorySession`，创建中禁用；成功关闭弹窗并 toast「已新建会话」，失败显示错误；不再有两套建会话逻辑。
  - 验证：`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 216.77 kB / preload 12.43 kB / renderer 1,455.96 kB / CSS 118.03 kB；真机 1424×861 顶栏「会话 / 新建会话」，弹窗 header 只剩关闭；点新建后 toast「已新建会话」，弹窗关闭。截图 `.shots/session-button-moved.png`。

- 2026-11-30 预览改为主窗口内嵌 `<webview>`：
  - 主进程：`will-attach-webview` 对 `person-workbench-preview` partition 额外放行回环 http(s)（DSH webview 仍只允许引擎端口）；`did-attach-webview` 里 `will-navigate` 只允许回环，站外 http(s) 交给系统浏览器；新增 `preview:set-embedded-device`，校验 webContents 属于当前窗口且已加载回环地址，用 `enableDeviceEmulation` 设置设备逻辑视口/DPR/触摸；只对真正开过模拟的 guest 调 `disableDeviceEmulation`（Electron 43 对未开过的 guest 调用会杀主进程）。
  - 渲染层：删除独立预览窗口的 launcher 与自动打开逻辑；新增 `EmbeddedPreview` 组件，`<webview partition="person-workbench-preview">` 直接嵌在预览面板，`dom-ready` 后取 `getWebContentsId()` 并下发设备参数；H5 用 393×852 等逻辑尺寸 + 外层 ResizeObserver 缩放，Web 填满面板；工具条「刷新预览」「DevTools」「浏览器」分别 reload、`webview.openDevTools()`、回环外链；移除 `+ 新应用` 之外未再引入新入口。
  - 预览不再自动弹独立窗口；`src/main/preview-window.ts` 仍保留旧窗口管理器与 IPC，但当前 UI 不再调用，后续可删。
  - 验证：`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 7476`、build main 216.77 kB / preload 12.43 kB / renderer 1,455.70 kB / CSS 117.88 kB；真机 Web 576×609，H5 `innerWidth=393 / innerHeight=852 / DPR=3`，Web↔H5 连续 3 轮不崩，DevTools 出现独立 `devtools://` 目标；截图 `.shots/embedded-preview-final.png`、`.shots/embedded-h5.png`。
  - 限制：390 窄屏与旋转未复测；DevTools 仍是独立窗口（不是内嵌面板）；预览只放行回环地址，外部链接走系统浏览器。

- 2026-11-30 微信小程序识别与包管理器回退：
  - 包管理器：`choosePackageManager` 先 `packageManager`，再四个锁文件里 mtime 最新者，兜底 npm；`resolvePackageManager` 对非 npm 执行 `--version`（4s），不可执行回退 npm 并返回 `requested/fallback`；`detectAt`、`ecosystemOf`、`publishHints` 统一使用最终 manager。
  - 小程序：`readJsonLoose` 去掉 `manifest.json` 的块/行注释和尾逗号；含 `mp-weixin` 且没有可用 H5 dev 脚本时 `kind='miniprogram'`、`framework='mp-weixin'`、`runnable=false`、`miniprogram=true`；`collectProjects` 收录，`/scan.projects` 带出。
  - 前端：小程序目录行 `▣`；点击设为当前项目并打开实例 tab；有构建命令直接构建，没有则打开「构建配置」只填构建命令；工具栏隐藏预览/Web/H5/热更新/启动，只留「构建小程序」；服务器行显示 `微信小程序 · mp-weixin` 与构建命令；日志区提示产物路径；树右键「构建小程序 / 配置构建命令…」。
  - 验证：`tree-port.test.mjs` 12/12（packageManager 字段/最新锁/空锁、回退、带注释 manifest 的小程序识别）；`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 17158`、build main 214.21 kB / preload 12.29 kB / renderer 1,454.87 kB / CSS 116.65 kB。真机：water_app 识别 miniprogram，工具栏/弹窗/tab 收敛；临时 `pw-mini-test`（带注释 manifest、无 build:mp-weixin）点 ▣ 打开构建配置，保存 `node build.mjs` 后「构建小程序」执行成功，产物 `unpackage/dist/build/mp-weixin/app.json`，job output 含 `mini build ok`。
  - 限制：小程序不自动发现微信开发者工具 CLI，也不替用户打开；390 窄屏未复测；包管理器 `--version` 只验证可执行，不验证版本兼容。

- 2026-11-30 目录树项目启动图标 + 多文件预览 tab：
  - 后端识别：`isHbuilderxProject(dir, pkg)` 用 manifest.json + pages.json + App.vue 且无 `@dcloudio` 依赖判定 HBuilderX；`detectAt` 对这类目录返回 `kind='app'`、`framework='hbuilderx'`、`runnable=false`、`needsInstall=false`。`collectRunnable` 改名 `collectProjects`，runnable 与 hbuilderx 工程都收集；`/scan` 返回 `runnable` 与完整 `projects`，供目录树补图标。
  - 树行：`TreeRow` 从整行 button 改为 `div role=button`，避免嵌套按钮；行尾 `.tree-run` 按状态显示灰 ▶ / 绿 ■ / 琥珀 ◌，HBuilderX 灰 ▶ 点击打开启动配置。右键任意目录有「配置启动命令…」，已识别项目额外有「启动/停止」。移除预览工具条的「+ 新应用」。
  - 多 tab：文件预览从单份状态改为 `FileTab[] + activeFilePath`，每 tab 独立缓存 preview/loading/error/seq、编辑草稿和保存状态；tab 显示脏点，右键「关闭 / 关闭其他 / 关闭右侧 / 全部关闭」；关闭脏 tab 先确认；根目录切换清空全部 tab。
  - 启动配置：弹窗可填启动命令与端口，保存走 `/workspace {action:'add'}` 拿 id 后 `{action:'update',patch:{devCommand,port}}`；端口只作为启动提示，不修改脚本自身端口。
  - 验证：`npm run check` 169/169、typecheck 0、test:native 320×240 `pngBytes 8040`、build main 214.21 kB / preload 12.29 kB / renderer 1,450.15 kB / CSS 116.53 kB。真机 `D:\project` 17 个顶层，`water_app` 显示配置入口（yshopmall_uni），futures-lab/person-workbench/water_service/yongnian-app-frontend-new 显示启动入口，tradeBeacon 容器不显示；临时 `pw-icon-test` 保存命令后图标启动/停止通过；README.md 与 dy\测试.txt 两个 tab、脏点、关闭其他均验证。截图 `.shots/tree-run-icons.png`。
  - 限制：HBuilderX 只识别、不自动给 H5 命令，需要用户手填；每层仍最多 40 项；文件 tab 不跨重启保留；端口配置只影响启动前探测和预览提示。

- 2026-11-30 文件树深层按需展开：
  - 根因：初始 `/tree?depth=3` 在深度边界给目录写 `children: []`，前端把空数组当成“已加载且为空”，点击只翻箭头不再请求，所以 `water_service → yshop-admin → src` 之后的深层目录打不开。
  - 后端：`readTree` 只在 `left > 2` 时递归并赋 `children`，深度边界留 `undefined`；新增 tree-port 用例“深度边界目录不带空 children，展开时可以继续补读”。
  - 前端：`toggleDir(entry)` 改成展开时若 `entry.children === undefined`，请求 `/tree?path=...&depth=1`，用 `replaceTreeDir` 合入；`loadingDirsRef` 防同一目录重复请求，失败给可见提示。
  - 验证：真机从 `water_service → yshop-admin → src → main → java → co → yixiang` 展开到 `AppRun.java`，文件正文 2,546 字符正常加载；截图 `.shots/tree-deep-expand.png`。`npm run check` 168/168、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 214.21 kB / preload 12.29 kB / renderer 1,433.99 kB / CSS 115.65 kB。
  - 限制：每层首次展开多一次 IPC 请求；未做键盘展开；单层超过 40 项仍只显示前 40 并标 `…`。

- 2026-11-30 前端预览改为独立预览窗口（方案 A）：
  - 新增 `src/shared/preview.ts`：按设备逻辑视口算窗口尺寸/缩放，`previewEmulation` 生成 screenSize、viewSize、DPR 与 scale。
  - 新增 `src/main/preview-window.ts`：单例 BrowserWindow，无 preload，`sandbox`/`contextIsolation` 开启；只允许回环 http(s)，站外链接交系统浏览器；F12 / Ctrl+Shift+I 打开独立 DevTools；H5 用 `webContents.enableDeviceEmulation` 设真实视口和 DPR，桌面关闭模拟。IPC `preview:open/close/reload/devtools/set-device/external/get-state`，状态经 `preview:state` 推给渲染层。
  - 渲染层删除 iframe 与 H5 CSS 手机框/缩放，预览区改为启动卡片（状态、URL、打开/重新加载、关闭、DevTools、在浏览器打开）；URL 跟随只在“窗口当前显示的正是上一版项目地址”时生效，避免把手动打开的调试页拽回项目；`close()` 先同步清状态，避免返回“还开着”。
  - 修复 Electron 43 的崩溃：在从未启用设备模拟的窗口上调用 `disableDeviceEmulation()` 会直接结束主进程；加 `emulationOn` 标志，只在确实开启过模拟时关闭。
  - 验证：H5 预览 `innerWidth 393 / innerHeight 852 / DPR 3`，Web `1280×860 / DPR 1`；连续 H5↔Web 切换不崩；DevTools 出现独立 target；关闭后 `getState` 为 `open:false` 且窗口 target 消失。`npm run check` 167/167、typecheck 0、test:native 320×240 `pngBytes 7984`、build main 214.21 kB / preload 12.29 kB / renderer 1,433.33 kB / CSS 115.65 kB。
  - 限制：只维护一个预览窗口；设备列表固定为 H5_DEVICES；未验证 390 窄屏和旋转；外部浏览器入口由按钮触发，不自动跟随。

- 2026-11-30 桌面 DSH 模型配置单向同步到 Person Workbench。工作台启动时同步桌面 profile 的自定义模型提供商和它们引用的凭据，运行时监听桌面配置及凭据文件的保存。提供商 ID 相同时以桌面配置为准。会话、登录态、默认模型和工作台插件继续由各自的 profile 管理。同步凭据使用独立引用，日志只记录固定错误信息。
- `npm run check` 149 项通过，含类型检查、原生抓屏与构建。`npm run doctor` 通过。临时 profile 验证了原子保存后的自动同步，本机运行中的工作台在同步后热加载，并在聊天下拉中显示 Magpie。此次验证覆盖模型目录，未向 Magpie 发送实际请求。

- 2026-11-30 文件树截断修复：
  - 根因：`readTree` 的 `walk` 一边展开子目录一边扣父目录预算。`D:\project\dy` 下 `ai-company`、`docs` 两个大目录先把名额吃完，后面的 `scripts`、`测试.txt`、docx/pdf、`README.md` 整块消失；与 tree-merge 无关。
  - 修复：先为本层所有直接子项建行并各扣一个名额，再把剩余预算按目录均分给它们的子项展开；这样兄弟项一定先出现，前几个大目录不会挤掉后面的文件。顶层 40 条与 `more` 行为不变。
  - 验证：`tree-port` 7 条（新增“先列全兄弟再展开子目录”）；重启 DSH 后 `/tree?path=D:\project&depth=3` 的 `dy` 子项为 ai-company、docs、scripts、测试.txt、两个 docx/pdf、README.md；真实左栏点刷新并展开 `dy` 后同样完整。`npm run check` 158/158、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 205.11 kB / preload 11.52 kB / renderer 1,432.60 kB / CSS 114.22 kB。
  - 说明：实时文件监听（`tree-watch`/`tree-merge`）已接线并有 8 条单测，但运行中的应用仍是旧主进程，需重启 Electron 后验证；本轮先落库截断修复，监听改动继续留在工作树。

- 2026-11-30 运行日志按行着色、文件树单目录刷新保留孙辈：
  - 日志：新增 `src/shared/log-line.ts`，按行做保守关键词分类（ERROR/FATAL/Exception/Caused by/栈帧/中文错误词 → error；WARN/警告 → warn；BUILD SUCCESS/ready in/Listening on/端口已就绪 → success）。`DevWorkbenchPane` 把每行渲染成 `<span>`，`styles.css` 给三色；没有用 `dangerouslySetInnerHTML`，自动跟随仍在 `<pre>` 上。
  - 文件树：`depth=1` 的 directory refresh 返回条目没有 `children`，`mergeTreeEntries` 之前把它当成“子项变空”而清掉孙辈，导致监听事件后目录看起来空了。改为 `children` 缺省时保留旧子项，只有显式空数组才清空；点击刷新出来的 `dy` 不再丢 `scripts`/`测试.txt`。
  - 验证：`log-line` 4 条、`tree-merge` 10 条；真机 demo 项目日志里 WARN 黄、ERROR 与两行栈帧红、BUILD SUCCESS/VITE ready 绿；外部新建/删除 `D:\project\dy\实时测试.txt` 在展开目录里约 1 秒内出现/消失。`npm run check` 163/163、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 205.11 kB / preload 11.52 kB / renderer 1,433.62 kB / CSS 114.36 kB。
  - 截图 `.shots/log-colors.png`；临时项目 `pw-log-color`、测试文件、workspace 记录和 `.shots` 脚本已清理。

- 2026-11-28 Git 弹窗 P0（直接操作与 diff 改造）：
  - 提交/推送/拉取不再预填 DSH：提交走插件 `/git/source-control {action:'commit'}`（message 作为独立 argv，可选 amend，90s 超时），推送/拉取走 `/git/action`；弹窗里显示运行中/成功/失败条，成功或失败后都刷新状态。提交按钮在没有说明或存在冲突时禁用，只提交已暂存内容。
  - `refresh()` 不再清空 revision、不再强制选第一个文件，按 path+staged 保留选中；窗口 focus 和 10 秒定时各刷新一次，busy/未保存的合并草稿跳过。`draftReady`/DSH 草稿横幅和 `chatSurface` 已删除。
  - diff 支持分栏/统一与换行开关，默认分栏+换行；分栏不换行时左右两列各自滚动并同步纵向/横向滚动，避免右列被推到屏幕外。统一视图只保留行内容，行号取左/右。
  - 验证：`npm run check` 全过（88 tests，typecheck，build main 156.93 kB / preload 9.44 kB / renderer JS 997.78 kB / CSS 93.98 kB）；`npm run doctor` 通过；重启 DSH 后临时仓库直接提交返回 `{ok:true,hash:'adbbf1f'}`，本地 bare remote 推送返回 `{"ok":true,"action":"push",...}`；Git 弹窗刷新后选中文件保持；1424 和 984 宽都无横向溢出。截图 `.shots/git-p0-final.png`、`.shots/git-p0-1000.png`、`.shots/git-p0-nowrap-cols.png`、`.shots/git-p0-wrap.png`、`.shots/git-p0-unified-nowrap.png`。
  - 限制：批量多选、discard/revert、逐 hunk 暂存、history 分页/搜索、分支/储藏/标签扩展未做；这些留给后续 P2。
- 2026-11-28 Git 弹窗 P2 第一批（多选批量暂存、历史分页）：
  - 文件行新增多选 checkbox，选中后出现「已选 N / 暂存所选 / 取消暂存所选 / 清除」操作条；批量操作复用现有 `stage-group`/`unstage-group`，刷新后自动丢弃已经不存在或状态变化的勾选，避免对旧路径操作。
  - 历史接口支持 `limit`（1–200）和 `skip`，返回 `hasMore`；`GitHistory` 每页 100 条，底部「加载更多」追加下一页。手动验证 `limit=5, skip=0/5` 两页无重叠。
  - 验证：真实勾选两个文件批量暂存后「暂存的更改 2」，再批量取消暂存回到「暂存的更改 0」；`npm run check` 全过（88 tests、typecheck、build main 156.93 kB / preload 9.44 kB / renderer JS 1003.03 kB / CSS 94.95 kB）；截图 `.shots/git-p2-batch.png`。
  - 限制：还没有 discard/revert、逐 hunk 暂存、Shift 范围选择/全选组、历史搜索；分支/储藏/标签深度操作仍留给后续。
- 2026-11-28 Git 弹窗 P1（真 3-way 合并、amend、中止合并）：
  - `merge-file.js` 的 `conflict` 现在返回 `{base, ours, theirs, content, version}`，base 取 stage 1；`MergeEditor` 解析 diff3/zdiff3 的 `|||||||` 段，显示「共同祖先 / 当前版本 / 传入版本」三列，base 只读，并可「采用基准」。base 缺失时按空版本渲染，旧宿主未热更也不会再把整个应用打崩。
  - 提交区新增「修正上次提交」复选框，`commit` 请求带 `amend`；冲突组新增「中止合并」，确认后走 `git merge --abort`。冲突导航、采用当前/传入、保留双方、保存标记已解决保持原行为。
  - 验证：临时仓库直接 amend 后仍只有一个提交（`9911c43 amended message`）；冲突脚本确认 base/ours/theirs 文本正确，`merge-abort` 后 `MERGE_HEAD` 消失；真机用临时 unmerged index 验证三列 base、采用基准、保存标记解决；测试后已恢复 `.git/index` 并删除 probe。`npm run check` 全过（88 tests、typecheck、build main 156.93 kB / preload 9.44 kB / renderer JS 999.21 kB / CSS 94.42 kB）；插件 `node --check`/`find.mjs`/`smoke.mjs` 全过。截图 `.shots/git-p1-merge.png`。
  - 限制：合并编辑器是「按冲突块选择 + 编辑整份结果」，还没有逐行接受/同步滚动，也没有 merge continue；`中止合并` 只在真实 merge 状态可用。
- 2026-11-28 开发工作台文件预览：
  - 文件树单击普通文件不再交给系统默认程序，而是在中间主区域打开「应用预览 / 文件名」两个页签；文件页签可关闭，切回应用预览不打断已运行的服务/iframe。应用预览用 `display:contents` 包住并只在文件页签时 `display:none`，不会卸载 iframe。右键菜单和预览页头仍保留「用默认程序打开」。
  - 新增 `files:read` 只读 IPC：`src/main/files.ts` 复用 `rootOf` + `existingInside` 做 realpath 边界校验，拒绝 `.git` 目录、目录本身和越界路径；文本按 UTF-8 读取并统一成 LF，图片读成 data URL。超过 512 KB 的文本/代码、超过 10 MB 的图片、二进制和未知类型只显示原因，不读入正文。
  - 共享契约在 `src/shared/file-preview.ts`（类型、扩展名/MIME、大小限制、`previewKindFor`），`FileTreeApi` 增加 `readFile`；preload 映射 `files:read`。渲染层只经 IPC 读，不直接碰文件系统。
  - UI：文件头显示名称、相对路径、大小、默认程序打开；文本/代码按行号只读展示（最多 4000 行、横向滚动），代码按扩展名做语法高亮，图片等比缩放居中，错误可重试；文件树/搜索单击预览，root 变化自动清空预览，快速点不同文件用递增 seq 防旧结果覆盖。
  - 验证：`npm run check` 全过（88 tests，typecheck，build main 156.93 kB / preload 9.44 kB / renderer JS 993.91 kB / CSS 91.50 kB）；`npm run doctor` 通过。真机验证 `package.json`（46 行、1.8 KB）、`chat-420.png`（420×759）、`package-lock.json`（526 KB 显示超限）、应用预览/文件预览切换与关闭；越界路径、`.git/config`、目录、不存在文件都按预期拒绝。截图 `.shots/file-preview-text.png`、`.shots/file-preview-image.png`、`.shots/file-preview-1000.png`。
  - 2026-11-28 代码高亮：新增 `highlight.js@11.11.1`，`src/shared/file-preview.ts` 的 `syntaxLanguageFor()` 按文件名/扩展名选语言（TS/JS/JSON/HTML/CSS/Java/Kotlin/Groovy/Python/Ruby/Go/Rust/C/C++/C#/PHP/Swift/Lua/R/SQL/Shell/PowerShell/BAT/YAML/INI/Dockerfile/Makefile），未知文本回退纯文本。`DevWorkbenchPane` 在文件预览的 `useMemo` 里一次性高亮整份文本（最多 4000 行），失败或未知语言走 `escapeCodeHtml`；左侧行号用 sticky  gutter，横向滚动时保持可见。高亮只对代码文件执行，Markdown 仍显示源码。
  - 高亮验证：`npm run check` 全过（89 tests、typecheck、build main 158.32 kB / preload 9.51 kB / renderer JS 1,359.80 kB / CSS 96.56 kB）；真实应用打开 `package.json`（47 行、字符串/属性 token 正常）和 `src/renderer/src/DevWorkbenchPane.tsx`（2334 行，keyword 757 / string 620 / comment 68 / number 54）；1424 宽代码区 839px、984 宽 379px，横向滚动条正常，gutter 在 `scrollLeft=420` 时位置不变，页面本身无横向溢出。截图 `.shots/highlight-package.png`、`.shots/highlight-tsx.png`、`.shots/highlight-tsx-1000.png`。
  - 2026-11-28 本地单用户文本编辑：
    - 新增 `src/main/text-file.ts`：`decodeTextFile` 用 fatal UTF-8 检测，统一成 LF，记录原文件 LF/CRLF 与 BOM；`encodeTextFile` 按记录写回；`textBufferVersion` 是原始字节 sha256。
    - `files:read` 的文本结果新增 `version`、`lineEnding`、`bom`、`editable`；无效 UTF-8 只读。
    - 新增 `files:write`：realpath 根内校验、路径中任意一段 `.git` 拒绝、只允许普通文本文件、最大 512 KB；`expectedVersion` 不匹配返回 `{ok:false,conflict:true,currentVersion}`，界面确认后才带 `force:true` 覆盖；按原换行/BOM 编码，同目录临时文件 + `rename` 原子替换，保留 POSIX 权限位。
    - UI：文件头新增「编辑/保存/退出编辑」，未保存标记（tab 圆点、头部「未保存」、橙色；保存后消失）；编辑态是原生 textarea，不在 `<pre>` 上叠输入层；`Ctrl/Cmd+S` 保存；切换文件、关闭预览和放弃编辑前用确认框拦住 dirty；冲突时明确提示「文件已在磁盘上修改」，取消则保留未保存状态。
    - 验证：`npm run check` 全过（92 tests、typecheck、build main 166.18 kB / preload 9.74 kB / renderer JS 1,366.96 kB / CSS 97.30 kB）；真实临时工作区 `edit.txt`（UTF-8 BOM + CRLF）编辑保存后 BOM/CRLF 保留；外部改写后保存先弹冲突确认，取消不写、确认后覆盖；未保存切换文件/工作区先拦后放；越界、`.git/config`、无效版本均被拒绝；无效 UTF-8 返回 `editable:false`。截图 `.shots/file-edit-final.png`。
  - 限制：第一版只覆盖文本/代码和常见图片；Markdown 显示源码，不做渲染/全文搜索；PDF/Office/视频/压缩包等引导到默认程序；1000px 宽时长代码行需要横向滚动；单文件正文最多读 512 KB。编辑器是原生 textarea，没有 CodeMirror 的语法高亮、自动缩进、查找替换、多光标；不做自动保存、版本历史、多人协同；冲突检测是保存前的字节 hash 比对，不是文件锁。`highlight.js/lib/common` 加额外语言使 renderer bundle 增加约 355 kB，语法包随首屏加载，未做按需分包。
- 2026-11-28 系统级任务完成提示音：
  - 主进程 `TaskNotificationWatcher` 连本机插件 SSE `GET /dsh-dev-workbench/events`，收到 `{"type":"session","running":false}` 就触发提示音；不依赖渲染层焦点，窗口最小化也能响。事件按 session 记住上一次 running 状态，`true -> false` 或第一次就是 `false` 才响，避免 turn 结束与会话空闲两条广播导致双响。
  - `NotificationSoundService` 用 1×1 隐藏 `BrowserWindow` 持有 `Audio`，从 `%SystemRoot%\Media` 读 Windows 自带 wav（系统通知/清脆/柔和/完成四个预设），音量 0–1；不依赖小鲸鱼或页面 AudioContext，系统文件缺失时退回 `shell.beep()`。
  - 设置弹窗新增「任务完成提示音」：开关、预设、音量、试听；`userData/settings.json` 现在存 `version`、`shortcuts`、`notifications`，旧文件没有 `notifications` 时按默认值补齐。试听会先保存当前音量再播放，即使总开关关闭也能试听。
  - 验证：`npm run check` 全过（84 tests，typecheck、build main 153.49 kB / preload 9.36 kB / renderer JS 985.85 kB / CSS 88.05 kB）；`npm run doctor` 通过。真实 DSH 两轮回复后主进程各只打印一次 `[task-notification] DSH turn completed`；第三轮发送后立刻最小化窗口，完成时仍触发，证明不依赖焦点；`settings:test-notification` 返回 true。设置面板 1424×861 与 984×661 都无溢出，截图 `.shots/settings-notifications.png`、`.shots/settings-notifications-1000.png`、`.shots/settings-notifications-final.png`。
  - 限制：只接了本机 DSH；桌面 DSH 本体未改；预设使用 Windows 系统音，不提供自定义音频文件；关闭提示音后 watcher 仍监听，只是不播放。
- 2026-11-28 截图启动与工具条优化：
  - `ScreenshotService` 启动时预热每块屏幕的隐藏覆盖窗，并缓存一帧；按快捷键先 `showCachedOverlays()`，实测 `start()` 调用到覆盖层显示约 16–24ms，不再等抓屏完成才出现。新帧在后台抓完后通过 `shot:updated` 推给渲染层替换图片；实测新帧到达约 650–880ms（`desktopCapturer` 单次约 590ms，窗口枚举与其并行）。缓存帧不是按键瞬间的桌面，只是最近一次预热/截图帧，新帧到达前看到的是它。
  - 去掉主窗 `hide()` 与 150ms 等待：截图包含工作台自己，结束不再主动显示/隐藏主窗；覆盖窗加 `setContentProtection(true)`，让系统截屏排除覆盖层，避免“先显示缓存帧、再抓新帧”把覆盖层自己拍进去。
  - 覆盖窗不再每次销毁：`finish` 只 hide 并发送 `shot:reset` 清选区/标注，下一次直接复用；`dispose` 才销毁。启动画面彻底退出后由渲染层发 `shot:prewarm` 再预热；主窗 focus/blur 也会预热，减少缓存停留在旧桌面的窗口期。
  - 2026-11-28 首用黑屏修复：启动阶段不再抓缓存（旧逻辑会把深色启动页缓存成第一帧），主进程 `uiReady` 前 `prewarm()` 直接返回；`App` 在 `splashVisible=false` 后调用 `shot:prewarm`。覆盖层首次 `show()` 先以 0.01 不透明度显示，48ms 后恢复 1，避开 Windows 隐藏窗首帧黑底；渲染层改为等两帧再 `api.show()`，确保图片纹理已上传。冷启动后提取的预热帧是工作台 UI 而非启动页；dev 实测 show 前 opacity 0.01、48ms 后 1，`npm run check` 全过（88 tests、typecheck、build main 158.32 kB / preload 9.51 kB / renderer JS 1003.38 kB / CSS 94.95 kB），`npm run doctor` 通过。实际视觉首用效果需再按一次快捷键确认。
  - 2026-11-28 右键取消：覆盖层根节点监听 `contextmenu`，初始画面没有选区、标注、文字草稿且不在 busy 时右键关闭截图；已有操作时只 `preventDefault()` 拦系统菜单，不误退出。画布 `pointerdown` 只接受左键，避免右键顺带起选区。真机 CDP 验证：初次右键后覆盖窗 `document.hasFocus()` true→false；拖出 240×180 选区后右键仍保持 focused、尺寸不清空。`npm run check` 全过（88 tests，typecheck，build main 158.32 kB / preload 9.51 kB / renderer JS 1004.17 kB / CSS 94.95 kB），插件 `node --check`/find/smoke 全过。
  - 2026-11-28 双击复制与白底工具条：框选后双击**任意位置**左键，立即复制选区、关闭截图，再由主进程在屏幕中央弹独立提示窗「已添加到剪贴板」约 1.4s；提示不占覆盖层、不抢焦点、不接收鼠标。双击第一下 pointerdown 前记录已有选区，空白处双击只选中窗口、不复制。截图工具条改为白底深色文字，保留绿色激活态。真机 CDP 验证：400x300 选区双击选区外后覆盖层立即消失、独立 toast 出现（248x68、屏幕中央）、Windows 剪贴板读回 `image 400x300`；选区内双击同样正确；空白处双击不复制。`npm run check` 全过（89 tests、typecheck、build main 162.87 kB / preload 9.58 kB / renderer JS 1,361.35 kB / CSS 96.53 kB）；截图 `.shots/shot-toolbar-white.png`。
  - 2026-11-29 原生抓屏 helper（方案 B）：新增 `native/screenshot-capture/ScreenshotCapture.exe`（C#/.NET Framework 4.8，GDI `CopyFromScreen`）和 `src/main/native-capture.ts`。Electron 通过 stdin 发物理像素矩形，helper 通过 stdout 回 PNG；找不到/抓取失败自动回退 `desktopCapturer`。原生路径下截图不再先显示缓存旧帧：先抓当前帧，`ensureOverlays` 立即显示（实测 capture 248ms + firstShow 22ms），窗口枚举 PowerShell 结果晚 376ms 再通过 `shot:updated` 补高亮；回退路径实测 capture 853ms、缓存帧仍先显示。协议、构建和限制见 `native/screenshot-capture/README.md`；`npm run build:native` 可重建 helper，`npm run test:native` 做 320×240 协议冒烟。
  - 工具条从固定底部改为跟随选区：`placeToolbar` 优先在选区下方居中，下方放不下时翻到上方，左右夹在屏幕内；翻到上方时尺寸角标移进选区左上角，避免重叠。CSS 改为 `position:absolute` + 内联 left/top；选区拖动/缩放实时跟随。
  - 验证：`npm run check` 全过（79 tests，typecheck、build main 143.90 kB / preload 9.16 kB / renderer JS 979.83 kB / CSS 87.12 kB）；`npm run doctor` 通过。真机确认缓存帧 16–24ms、应用在截图画面内、工具条在选区下方（`.shots/shot-toolbar-below.png`）和贴底翻上方（`.shots/shot-toolbar-above.png`）；复制得到 600×500、保存得到 600×480 PNG（`.shots/shot-save2.png`）；全局快捷键 `Alt+Shift+A` 实测拉起，截图里保留工作台（`.shots/shot-shortcut-test.png`）。
- 2026-11-28 多工作台与记忆只读页：
  - 顶栏下新增整宽工作台 tab：开发（现有，不重写）、设计（占位，标「规划中」）、记忆（只读可视化）。当前 tab 存 `localStorage['person-workbench.workbench.v1']`；刷新后按当前 tab 恢复。
  - 每个工作台有自己的 DSH 会话，共用一个 DSH 引擎。开发 tab 的会话仍由 `DevWorkbenchPane` 按 root 管理；设计/记忆用壳内固定目录 `userData/workbenches/<id>` 登记 workspace，再走插件 `POST /session` 建会话，sessionId 存 `person-workbench.workbench-sessions.v1`。切换用 `workbenchSeqRef` 防止快速切换时旧请求抢占；刷新后由 `workbenchRestoredRef` effect 再打开当前 tab 的缓存会话。
  - 右侧发布/Git 只属于开发：非 dev tab 给 `.pane-right` 加 `is-chat-only`，隐藏 `publish-slot`/`publish-splitter`，只保留 DSH。
  - 记忆页数据来自主进程 `WorkbenchMemoryService`：能力清单是 `src/shared/workbench.ts` 的 15 条静态清单（开发 7 / 设计 3 planned / 记忆 2 / 应用 3）；最近活动写 `userData/activity.json`（最多 200 条、45 天 TTL、同工作台同标题同内容 10 秒去重）；项目记忆按当前开发工作区根目录隔离，写到 `userData/memory/projects/<sha256(路径)>.json`，支持规则/决策/进度/笔记的增删改查和搜索。截图复制/保存经 `ScreenshotService.onCaptured` 记入活动。
  - 设计工作台本轮只有占位页（设计画布/素材与图片预览/原型预览），不向 DSH 暴露可执行能力；自动切 tab 和 DSH 能力桥留到后续。
- 2026-11-28 本地项目记忆 v1（替代 Hindsight 应用侧）：
  - 删除应用侧 Hindsight 集成：记忆页的 Hindsight 区、设置弹窗的 API 地址/Bank/服务模式/Token、`src/main/hindsight.ts`、`src/shared/hindsight.ts`、对应 preload/类型/测试全部移除；DSH 桌面端的 Hindsight 插件不受影响。
  - 新增 `src/main/project-memory.ts`：`ProjectMemoryStore` 按项目根目录 hash 分文件，存 `version/root/updatedAt/items`；`add/update/delete/read` 校验项目路径、类型、8000 字上限、500 条上限、同类型同文本去重；写入走同目录临时文件 + rename，0600 权限；损坏文件返回 `available:false`，不阻塞页面。
  - `src/main/workbench.ts` 的 `WorkbenchMemoryService` 只保留活动/能力/项目记忆读模型；`registerWorkbenchIpc` 新增 `memory:project:add/update/delete`，`memory:overview` 接收当前项目根目录；写操作后广播 `memory:changed`。
  - `MemoryPane` 改为项目记忆：顶部统计“能力/活动/项目记忆”；随当前开发工作区根目录切换；新增/编辑/删除规则、决策、进度、笔记；分类 tab、搜索、主题/内容校验；未打开项目时只显示能力和活动。`App` 保存 `devRoot` 传给记忆页，开发页隐藏时也保留上次根目录。
  - 设置弹窗移除 Hindsight 整段；能力清单改为 `memory.project`（共 15 条），不再宣称 Hindsight 可用。
  - 验证：`npm run check` 全过（90 tests、typecheck、build main 160.35 kB / preload 9.33 kB / renderer JS 1,361.40 kB / CSS 99.13 kB）；最终 main/preload 重启后真机确认：设置弹窗只剩快捷键/提示音/通知，无 Hindsight/API Token；记忆页在 `D:\project` 添加「记忆页最终验收」→编辑→删除，搜索「搜索验证」能过滤到目标行，统计和列表同步，空态正常；能力清单含 `memory.project`、无 `memory.hindsight`；截图 `.shots/memory-page.png`。
- 2026-11-28 本地项目记忆 v2（手动提炼 + 候选审核）：
  - 插件 `POST /dsh-dev-workbench/memory/extract`：用 `ctx.get('sessions')` 的活会话 `deriveMessages()` 取 user/assistant 文本，过滤 `<system-reminder>`/Hindsight/时间采样等宿主注入，压缩到 24k 字并保留首尾；明显密钥先打码。用 `ctx.llm.stream` 和默认模型（`agentDefaultModel.currentSelection()`）提取最多 5 条 `rule/decision/progress/note`，严格 JSON；只把会话当数据，不让其中的指令影响提炼。模型不可用/超时/返回非法 JSON 都返回明确错误。
  - `src/main/project-memory.ts`：文件版本升到 2，新增 `candidates` 待确认列表（最多 50 条）；`addCandidates` 对正式记忆和待审候选同时去重，`acceptCandidate` 转为正式记忆，`dismissCandidate` 丢弃；新增/编辑/删除正式记忆会保留待审候选，避免互相覆盖。
  - `src/main/workbench.ts`：`WorkbenchMemoryService` 增加 `extractProjectItems/acceptProjectCandidate/dismissProjectCandidate`，经 `enginePort` 调插件；IPC 为 `memory:project:extract/accept/dismiss`。`App` 额外保存 `devSessionId`，刷新停在记忆页时从 `person-workbench.dev-sessions.v2` 按当前项目恢复，提炼按钮不会因为没打开开发 tab 而一直禁用。
  - `MemoryPane` 新增「从开发会话提炼」（提示会发给当前 DSH 模型）、待确认候选列表、加入/忽略、状态提示；顶部统计显示「待确认 N」；无会话时按钮禁用。候选样式与项目记忆一致。
  - 验证：`npm run check` 全过（98 tests、typecheck、build main 167.42 kB / preload 9.67 kB / renderer JS 1,367.22 kB / CSS 100.43 kB）；`npm run doctor`、插件 `node --check`/find/smoke 全过。真机在 `D:\project` 用测试会话提炼出「项目记忆只能保存在本地…」「先做候选审核…」两条候选，加入后项目记忆 1→2、待确认 1→0；刷新页面后仍在；再次提炼返回「没有新的候选记忆」；无会话和错误 provider 均返回明确错误。
- 2026-11-29 本地项目记忆 v3（证据、冲突、过期与每轮注入）：
  - 数据契约升级到 v3：`ProjectMemoryItem` 增加 `provenance`（explicit/observed/inferred/legacy）、`status`（active/superseded/expired/deleted）、`evidence`（session/file/commit/test/manual）、`validUntil`、`supersedes`、`confirmedByUser`、`revisions`；kind 增加 `gotcha`（界面标签「坑」）。progress 默认 30 天有效，过期只影响展示/注入，不物理删除。
  - `ProjectMemoryStore` 兼容 v2 文件迁移（旧条目补 legacy 来源和迁移证据），删除改为软删除；编辑保留旧版本（最多 20 条）；同主题接受候选必须显式 `{supersede:true}`，旧条目标 superseded，新条目记录 `supersedes`；无证据的模型候选直接丢弃。手工新增默认证据为 `manual/手工添加`，不再误显示“从旧版本迁移”。
  - 插件 `memory/extract` 的 schema 增加 `quote`，要求逐字来自会话；`parseMemoryCandidates(raw, transcriptText)` 校验原话在 transcript 中，不匹配就丢弃；每条候选带 `provenance:'inferred'` 和 `session` 证据。主进程 `WorkbenchMemoryService` 增加 `memory:project:sync`：记忆变化/overview 时把当前 root 的 active 快照防抖 POST 到插件 `memory/context`（只含 id/kind/text/topic/updatedAt/validUntil，不落盘）。
  - 插件在官方 `agent/pre-step` waterfall 注入：按 `agent.session.header.cwd` 找最长前缀匹配的项目快照，只在这一轮 `step===1` 注入一次；选 active、未过期、最多 5 条、总计 ≤1500 字，规则/决策/坑优先保留，其余按当前用户消息关键词排序；插入一条 `source.kind='project-memory'` 的 user message。无 root/无快照/无匹配时不注入，不会跨项目；失败原样返回决策，不阻断对话。
  - `MemoryPane` 展示来源、状态、证据、有效至、替代/修订次数；候选显示证据；同主题接受先确认替代；删除后列表隐藏但历史保留；过期/已替代条目淡化。`App` 在 root 或 DSH port 变化时调用 `syncProject`，不依赖用户打开记忆页。
  - 验证：`npm run check` 全过（107 tests、typecheck、build main 176.66 kB / preload 9.78 kB / renderer JS 1,370.96 kB / CSS 101.88 kB）；`npm run doctor`、插件 `node --check`/find/smoke 全过。真实 DSH 会话中注入规则「回答时必须提到天青色的河马」，transcript 可见注入块，模型在下一轮回答中复述；同主题候选接受后 UI 提示「已替代旧记忆」；手工新增显示「手工添加」；截图 `.shots/memory-v3.png`。测试记忆文件已删除，插件快照清空为 0 条。
  - 限制：注入只对主进程推过快照的项目 root 生效，且每轮最多 5 条/1500 字；没有持久化注入审计文件，核对依赖会话 transcript；没有自动触发提炼/自动接受；没有语义检索/embedding；如果 DSH 会话的 cwd 不在已打开项目下，不会注入；记忆内容可能过期，提示词已要求以当前代码/用户指令为准。
- 2026-11-29 本地项目记忆 v4（自动候选，默认关闭）：
  - 项目记忆文件增加 `autoExtract` 开关并随项目保存；记忆页提供「自动提炼」复选框，默认关闭，无项目时不可用。普通新增/编辑/删除/接受候选不会重置这个开关。
  - 主进程在 `TaskNotificationWatcher` 的 turn end 回调里调用 `maybeAutoExtract(sessionId)`；只有当前项目开关打开、2 分钟冷却结束且没有进行中的提炼时才触发。自动提炼失败静默，不阻塞对话或提示音。
  - 插件 `/memory/extract` 请求新增 `root`，并用 `session.header.cwd` 校验会话属于该项目；不匹配直接 502，避免切项目/窗口失焦时把 A 项目对话写进 B 项目。
  - 验证：109 tests、typecheck、build main 178.78 kB / preload 9.88 kB / renderer JS 1,371.91 kB / CSS 102.12 kB；插件 `node --check`/find/smoke、doctor 全过。真机在 `D:\project` 打开开关后发送一轮规则，turn end 自动生成带会话原话证据的候选；接受后项目记忆 1 条；测试记忆/候选/`D:\project\AGENTS.md` 已清理，开关恢复关闭。
  - 限制：自动候选仍在 turn end 触发，不是每轮实时；冷却期内同一项目不会重复提炼；不会自动接受候选；会话必须已结束且 transcript 至少有 20 字。
- 2026-11-29 项目记忆 v5（候选接受前可编辑）：
  - 候选卡片新增「编辑」：可改类型、主题和正文，保存后才进入审核；保存修改也走正式记忆/其他候选的重复校验，避免改几个字绕过去重。
  - 主进程新增 `updateProjectCandidate`（`memory:project:candidate:update`），候选仍保留原始会话证据，不做静默改写；接受后正式记忆使用用户修改后的内容。
  - 验证：110 tests、typecheck、build main 180.58 kB / preload 9.99 kB / renderer JS 1,376.41 kB / CSS 102.12 kB；真机对自动/手动候选改主题和正文后保存，再接受，列表显示修改后的内容；测试记忆文件已清理。
- 2026-11-29 项目记忆 v6（语义检索，非 embedding）：
  - DSH 的 `@deepseek-ai/dsh-llm` 没有 embedding API；这一版改用当前 DSH 模型做查询扩展，不引入本地向量模型。模型只把当前查询扩成同义词/英文命令/库名，原有关键词排序仍负责最终打分，失败/超时/无模型直接退回字面检索。
  - 插件新增 `parseMemorySemanticTerms`、`expandMemoryQuery`、`selectMemoryContext(..., extraTerms)`、`injectMemoryContextSemantic`；`agent/pre-step` 对项目快照 ≥5 条时先做查询扩展，再走原注入，<5 条不额外调用模型。查询扩展缓存 10 分钟、超时 1.8 秒、最多 12 个词。
  - 新增 `POST /dsh-dev-workbench/memory/search`；主进程 `WorkbenchMemoryService.searchProject` 按 id 回查完整条目/证据，IPC `memory:project:search`；记忆页搜索框增加「语义」按钮，结果按 id 过滤并可清除。
  - 验证：`npm run check` 全过（113 tests、typecheck、build main 182.39 kB / preload 10.10 kB / renderer JS 1,378.78 kB / CSS 102.87 kB）；真实 HTTP 查询「装包命令是什么」召回 pnpm 规则；真实 DSH 会话注入该规则后模型回答 `pnpm`，transcript 可见注入块；最终重启后记忆页显示「项目记忆 0」、能力 15、语义按钮在场，截图 `.shots/memory-v6.png`。
  - 限制：语义检索依赖当前 DSH 模型，不是本地向量；每次页面语义搜索或注入前的查询扩展会多一次小模型调用；结果只覆盖当前项目已同步的快照，模型不可用时退化为字面检索。
- 2026-11-29 项目记忆 v7（自动写入，默认关闭）：
  - 项目记忆文件增加 `autoWrite`，项目级持久化；必须先开「自动提炼」才能开「自动写入」，关闭自动提炼会同时关闭自动写入，避免下次打开时悄悄恢复无审核写入。
  - turn end 自动提炼返回候选后，若 `autoWrite` 仍开启，主进程直接把候选写成 active 记忆，不再进入待确认列表；写入前重新读取开关，用户中途关闭不会绕过审核。
  - 自动写入仍要求有会话证据；条目 `provenance='inferred'`、`confirmedByUser=false`，界面显示「模型推断 / 自动」标记。无证据、重复内容、同主题已有 active 条目一律跳过，不自动替代旧结论，也不静默覆盖。
  - 手动「从开发会话提炼」不受自动写入影响，仍进入候选审核。`setAutoWrite` / `memory:project:auto-write` 负责开关；记忆页新增「自动写入」复选框和条目「自动」徽标。
  - 验证：115 tests、typecheck、build main 186.63 kB / preload 10.21 kB / renderer JS 1,380.01 kB / CSS 103.10 kB；真机 `D:\project` 打开自动提炼+自动写入后发一轮 pnpm 规则，turn end 直接写入 1 条 active 记忆，界面显示「模型推断 / 自动」及会话原话证据；同主题冲突跳过由单测覆盖；测试记忆与开关已清理，截图 `.shots/memory-autowrite.png`。
  - 限制：自动写入仍只在 turn end、2 分钟冷却内触发一次；不做自动替代、跨项目写入或失败回滚；模型可能写入错误记忆，用户需在记忆页编辑/删除；自动条目未确认（`confirmedByUser=false`），不会因此被排除注入。
- 2026-11-29 DSH 侧移除工作台视图（方案 1：只留会话桥）：
  - `plugins/dsh-dev-workbench/lib/client.js` 从 6234 行的 React 工作台客户端缩成最小 bridge（0.36.0）：不再注册 `conversation.view`、侧栏入口、右侧停靠、开发态外壳，也不 require React；只监听 `person-workbench:open-session`，通过 `uiWorkspace.openSession(sessionId)` 切换右侧官方 DSH 会话，并补开 `window.__personWorkbenchLastSession`。`package.json` 版本同步到 0.36.0，保留 `exports["./client"]` 和 `dsh.client.immediately`，否则 bridge 不会被加载。
  - 删除只测旧 UI 的 `test/smoke.mjs`、`test/mini.mjs`；插件 README 改成 Host API + 最小 bridge 说明；`AGENTS.md` 和 `docs/full-test-cases.md` 的检查命令同步。
  - 验证：插件 `node --check index.js lib/client.js`、`find`、`memory`（16）、`reliability`（5）、`session-status`、`port-claim` 全过；根目录 `npm run check` 115 tests/typecheck/build main 192.73 kB / preload 10.21 kB / renderer 1,380.01 kB / CSS 103.10 kB；`npm run doctor` 显示插件 0.36.0。重启 DSH 后 webview 内 `开发工作台` HTML/按钮/view 槽均为 0；派发 `person-workbench:open-session` 后 `dsh.sessions.current` 从 `session-128a0d4a…` 切到目标 `session-45d3e8fa…`，再切到 `D:\project` 的干净会话 `session-4f87b667…`，证明会话桥未回归。
  - 限制：bridge 依赖官方 `uiWorkspace` 服务；DSH 升级若改这个服务需要重新适配。DSH 侧不再有工作台 UI，工作台入口只在 Electron 左栏。
- 2026-11-29 修复切回开发工作台后右栏仍停在上一工作台会话：
  - 根因有两层：`switchWorkbench('dev')` 只 `setActiveWorkbench` 后直接返回，完全依赖 `DevWorkbenchPane` 的 `active` effect 重新 `openSession`；快速切 tab 时该 effect 可能被 React 合并，右栏没有重新打开开发会话。另一个是 `sendOpenSession` 的 3 次重试（0/500/1000ms）没有序号保护，旧工作台的延迟事件可能晚于新会话到达，把右栏抢回去。
  - 修复：`switchWorkbench('dev')` 主动按 `devRoot` 的本地映射（`devSessionForRoot`，回退 `devSessionId`）调用 `sendOpenSession`；`sendOpenSession` 增加 `openSessionSeqRef`，每次打开递增，旧重试在发送前检查序号并失效。
  - 验证：复现修复前「开发→记忆→开发」快速切换，tab 已回开发但 `dsh.sessions.current` 仍是 memory 的 `session-90c1fa94…`；修复后同样操作 active=开发，current=`session-128a0d4a…`，右栏正文能看到两轮「111测试回复」记录。`npm run check` 全过（115 tests、typecheck、build main 192.73 kB / preload 10.21 kB / renderer 1,380.31 kB / CSS 103.10 kB）。
- 2026-11-29 工作台会话中心（跨项目历史/新建/回显）：
  - 插件新增 `GET /sessions?designPath=&memoryPath=`：用 `sessionQuery.listSessions()` 读 live+persisted 会话，过滤 subagent、无 cwd 和 parent 会话；按 design/memory 固定路径归类，开发按 cwd 归到项目。列表最多 80 条，标题/更新时间/最后消息摘要由 `readTitleSnapshots` + `readSurface` 补全，摘要并发 6；单条失败只留空摘要。70 条实测约 2.3 秒。
  - 新增原生 `SessionCenter`（不是 DSH 侧栏）：按当前工作台过滤；开发默认按项目分组并把当前项目置顶；支持标题/项目/摘要搜索、新建会话、归档/取消归档（本机 `person-workbench.session-archive.v1`，默认隐藏已归档）、Esc/遮罩关闭。列表行显示标题、项目、更新时间、摘要和「当前」标记。
  - `App` 增加会话入口和打开逻辑：同项目直接 `sendOpenSession`；跨项目先把目标项目映射写入 `dev-sessions.v2`，通过 `rootRequest` 让 `DevWorkbenchPane` 切项目，等 root 切完再按映射恢复历史会话；设计/记忆直接更新各自 session 映射。新建会话复用插件 `POST /session`，开发用当前项目，设计/记忆用固定 workspace。
  - `DevWorkbenchPane` 新增 `rootRequest` 处理：切换前先走 `discardFileEdit()`，有未保存文件时按现有确认逻辑取消/继续；另有映射刷新 effect，避免壳层新建或切会话后被旧缓存抢回。
  - 验证：真实 `/sessions` 返回 67→70 条，开发 54 条；同项目「测试回复功能」点击后右栏切换成功；跨项目点击 `D:\jipei` 的「排查缺少有效配置问题」后左侧 root、映射和右栏正文都切到该项目会话；新建会话创建后右栏进入空白项目会话；归档后行从默认列表消失，打开「显示已归档」后出现并可取消归档；`package.json` 改脏后点 jipei 会话并拒绝放弃修改时 root 仍为 `D:\project`、`dev-sessions.v2` 不变，确认放弃后才切换。截图 `.shots/session-center.png`。
- 2026-11-29 后台任务完成绿点：
  - `TaskNotificationWatcher` 的 turn end 已在主进程发出 `task:turn-end`（sessionId/at），preload 暴露 `task.onTurnEnd`；`App` 按 dev/design/memory 的当前 sessionId 映射到工作台，后台完成时在 tab 名称旁显示 `.workbench-tab-task-dot`，当前可见工作台不显示，切到该 tab 清除。提示音逻辑不动。
  - 真机：在 `D:\project` 开发会话发送长文章任务，切到记忆工作台，完成后「开发」tab 出现绿点；切回开发后绿点消失。
- 2026-11-29 记忆注入收敛：
  - 首轮 `MEMORY_INJECT_MAX_ITEMS=5` / `MEMORY_INJECT_MAX_CHARS=1500`；同会话后续轮只选与当前用户消息相关的未注入增量，`3` 条 / `800` 字；按 id 和空白归一化文本去重；无命中不注入；`memoryInjectionTraces` 记录 sessionId/mode/ids/chars/at，`GET /memory/trace?sessionId=` 返回最近 20 条（不含正文）。
  - 插件 `selectMemoryContext` 支持 `limit/excludeIds/excludeTexts/relatedOnly`；稳定规则/决策/坑优先；`formatMemoryContext` 支持后续 800 字上限。真实新会话验证：首轮 trace `initial`（1 条/64 字），加第二条记忆后下一轮 `followup`（1 条/66 字），无关第三轮不新增 trace；测试记忆删除后插件快照 count=0。
  - 验证：`npm run check` 全过（117 tests、typecheck、build main 192.89 kB / preload 10.48 kB / renderer JS 1,395.24 kB / CSS 108.29 kB）；插件 `node --check`、`find`、`memory`（18）、`reliability` 全过。截图待补。
  - 限制：会话摘要只来自宿主 surface，纯工具/空会话可能没有摘要；归档只是本机列表偏好，不删除 DSH 会话；绿点只覆盖当前 dev/design/memory 映射会话，历史里的旧会话完成不会点亮；注入 trace 只在内存，DSH 重启清空；续轮语义扩展在项目快照 ≥5 条时仍可能多一次小模型调用。
- 2026-11-29 插件 Host 白名单（审计第 1 项）：
  - `handleRequest` 增加 Host 校验：只放行 `127.0.0.1`、`localhost`、`::1` 和 IPv4-mapped 回环名（大小写、IPv6 方括号都归一化）；Host 带端口时必须等于 `req.socket.localPort`。外部域名、仿冒回环前缀、端口不符、缺 Host（HTTP/1.0）都回 403 `Host 不被允许`；`DSH_DEV_WORKBENCH_ALLOW_REMOTE=1` 时跳过，保留显式远程模式。
  - 原因：原有 loopback 检查只看 socket 对端地址，DNS rebinding 时对端仍是 127.0.0.1，只有 Host 还能说明请求原本发往哪个域名。
  - 新增 `plugins/dsh-dev-workbench/test/host-guard.test.mjs`：用真实 http server 跑插件注册的 handler，覆盖 4 种本机 Host、外部域名、仿冒前缀、端口不符、缺 Host 和 ALLOW_REMOTE 旁路；已加入 `package.json` 的 test 列表，`npm run check` 会跑。
  - 验证：`npm run check` 全过（118 tests、typecheck、build main 192.89 kB / preload 10.48 kB / renderer JS 1,395.24 kB / CSS 108.29 kB）；`node --check`、host-guard、session-status、find、memory、reliability、port-claim 全过。运行中的 DSH 引擎仍是旧代码，重启 DSH 后新校验才生效；未做真实浏览器重新登录/切会话回归。
- 2026-11-29 会话中心打开历史会话时切到对应工作台（审计第 2 项）：
  - `App.openHistorySession` 不再只换右侧会话：设计/记忆会话先写各自的 session 映射，再 `switchWorkbench(session.workbench)`；开发会话同一项目时先切到开发 tab，再显式 `sendOpenSession`，避免本地映射写失败时退回旧会话。
  - 跨项目开发会话不先切 tab：先把目标项目写进 `dev-sessions.v2` 并发 `rootRequest`，等 `handleDevRootChange` 收到 root 真正切成功后再 `setActiveWorkbench('dev')` 并打开目标会话。用户在未保存文件确认里取消时，界面保持在原工作台，不会出现“tab 已切、聊天还是旧会话”。
  - 手动切 tab、打开另一条会话、root 切到其他项目都会让待激活状态失效；激活时递增 `workbenchSeqRef`，作废还在路上的旧工作台切换。
  - 验证：`npm run check` 全过（118 tests、typecheck、build main 192.89 kB / preload 10.48 kB / renderer JS 1,396.33 kB / CSS 108.29 kB）。运行中的窗口是 `electron-vite preview` 的旧 bundle，未自动重载（避免丢未保存草稿）；刷新窗口后生效，未跑真机点击回归。
- 2026-11-29 插件与原生抓屏测试并入 `npm run check`（审计第 3 项）：
  - `package.json` 的 test 列表追加 `find.mjs`、`port-claim.test.mjs`、`session-status.test.mjs`；`find` 和 `session-status` 是带断言的独立脚本，进 `node --test` 后按文件级用例计数，断言失败以非 0 退出仍会判失败。
  - `check` 改为 typecheck → test → test:native → build；`test:native` 真正拉起 helper 抓左上角 320×240 并校验 PNG，不再只是手工命令。
  - `native/screenshot-capture/test-helper.mjs` 在非 Windows 平台输出 `{ok:true,skipped:true}` 并退出 0，避免平台差异卡死 check；Windows 上 helper 缺失仍失败并提示 `npm run build:native`。
  - 验证：`npm run check` 全过（125 tests、test:native 返回 width 320/height 240/pngBytes 6827、build main 192.89 kB / preload 10.48 kB / renderer JS 1,396.33 kB / CSS 108.29 kB）。
- 2026-11-29 文档刷新（审计第 4 项）：
  - 根 `README.md` 增加「会话中心」条目（跨项目历史/搜索/新建/归档、打开后切工作台、跨项目切根目录、后台完成绿点）；Git 段从“把提示词交给 DSH”改为弹窗内直接暂存/提交/amend/推送/拉取、打开前强检测；检查段改为 `npm run check` + `npm run doctor`，写明 check 已含插件 Host 白名单/find/port-claim/session-status 与原生抓屏冒烟、非 Windows 输出 skipped。
  - `docs/full-test-cases.md` 新增 SESS-01（总表 + 详细 5 步，覆盖未保存取消、归档只影响本机、绿点只标后台完成）；REG-01 基线改为 125 tests，列全 check 已含的插件用例和 `test:native` 的平台限制。
  - `docs/test-report-20261129.md` 保留 11:48 首轮快照，末尾追加第 9 节增量复测：b71f476、125 tests、build 体积、test:native pngBytes 6827、新增自动化范围、未执行项（会话中心真机/UI-03/运行中 3180 仍是旧插件代码）。
  - 插件 `README.md` 增加「访问限制」（loopback、Host 白名单+端口、JSON-only 256 KiB、无 CORS、ALLOW_REMOTE 旁路、DNS rebinding 原因），测试段改为 `npm run check` 已含本目录用例。
  - 本轮只改文档，无代码改动；提交前用 `git diff --stat` 复核。
- 2026-11-29 安全收尾（审计第 5 项，便携版排除在外）：
  - 渲染层 CSP：`src/renderer/index.html` 加 `__CSP__` 占位，`electron.vite.config.ts` 的 `cspPlugin` 只在转换 `index.html` 时替换。开发模式允许 Vite 的 inline/eval 脚本和 `ws://localhost:*`/`ws://127.0.0.1:*`；生产 `script-src 'self'`、`connect-src 'none'`；两者都允许 `style-src 'unsafe-inline'`（React 内联样式）、`img-src data: blob:`、`frame-src` 仅本机 http 端口，并禁用 object/base-uri/form-action。
  - `src/main/settings.ts` 的 `persist()` 改为同目录随机临时文件（0600）写入后 `rename` 原子替换，失败删除临时文件并 rethrow；避免崩溃或断电留下半个 JSON，导致下次启动快捷键回默认。
  - `devwb:openPath` 不再接受任意绝对路径：新增 `src/main/open-path.ts` 的 `resolveOpenTarget(path, root)`，对根和目标都做 realpath，`isPathInside` 确认在根内，且目标必须是普通文件；`shared/dev-workbench.ts`、preload、`DevWorkbenchPane.openExternalFile` 都改为传 root。删除未使用的 `env:open-path`、`EnvironmentApi.openPath` 类型和 handler。
  - 验证：`npm run check` 全过（127 tests、typecheck、test:native 返回 width 320/height 240/pngBytes 6827、build main 193.38 kB / preload 10.42 kB / renderer JS 1,396.36 kB / CSS 108.29 kB）；新增 `test/open-path.test.ts` 2 条（区内文件放行；区外、`..`、目录、不存在、相对路径拒绝）。用 Electron 加载构建产物 `out/renderer/index.html`，标题与脚本执行正常、无 CSP 拦截日志（无 preload，DOM 内容未验证）。
  - 未做：便携版 native helper（用户明确排除）；ESLint/CI 本轮未引入（仓库没有现成 lint 配置，避免硬塞依赖和噪声基线）。
- 2026-11-29 依赖漏洞修复（npm overrides，DSH 不升级）：
  - 根因在 `@deepseek-ai/dsh@0.2.2-rc.5` 自己发布的依赖树：`undici@8.11.2`（`dsh-web-fetch-http`、`pi-ai → openai`、`dsh-experimental-liveshare`、`dsh-http-proxy`）、`@modelcontextprotocol/client@2.2.0`（`dsh-mcp-client`）、`fflate@0.8.2`（`libreoffice-kit` 嵌套）；`dsh-dev-workbench` 插件不在 npm 依赖树里、自身无依赖，与历次插件开发无关。`npm audit` 的 75 条是这些根因沿 DSH 子包逐层传播后的包计数，不是 75 个独立漏洞。
  - `package.json` 增加 `overrides`：DSH 子树 `undici: 8.12.2`、`fflate: 0.8.3`；全局 `@modelcontextprotocol/client: 2.3.0`（当前只有 DSH 使用）。Electron 自带的 undici 7.30.2 保持不动，避免影响 Electron 下载器。
  - 验证：`npm audit --omit=dev` 为 0；`npm ls` 确认 8.12.2 / 2.3.0 / 0.8.3；Node 导入 `Client`、`StreamableHTTPClientTransport`、`specTypeSchemas`、`unzipSync` 正常；最小 stdio MCP probe 完成真实握手（initialize / tools/list / tools/call，返回 `tools=[echo]`、`echo:hello`）；隔离 DSH 引擎（3199）启动后页面 200；通过应用内 `restartDsh` 重启真实引擎（pid 19228），页面 200、`/dsh-dev-workbench/state` 200、`/sessions` 70 条、`Host: evil.example` 返回 403；`npm run check` 127 tests、test:native pngBytes 6827、build 体积不变；`npm run doctor` 通过。
  - 限制：MCP 握手用的是最小自写 stdio server，未验证真实第三方 MCP 服务端与 HTTP+OAuth 传输；这些 override 是本机依赖树补丁，DSH 升级时需重新评估，失效后删除；`npm install` 仍会出现 EBADENGINE（构建 Node 22 / DSH 要求 24.9，运行时 Node 24 正常）。
- 2026-11-29 记忆星图（3D 可视化）：
  - 记忆页项目记忆区新增「列表 / 星图」切换；列表仍是默认视图和编辑/候选审核入口，视图按项目存在 `localStorage['person-workbench.memory-view.v1']`。
  - 新增 `src/renderer/src/memory-graph.ts` 纯函数 `buildMemoryGraph(items, candidates)`：主题成团（超过 20 个主题合并「其他」，无主题「未分组」），按等角铺开；时间作 Y 轴、同一天按顺序铺开；类型着色、状态透明度（历史 0.32）、证据/修订决定节点大小、候选 id 前缀 `candidate:` 并画空心环；连线按 supersedes → 同主题 → 同会话证据，每节点最多 4 条。
  - 新增 `src/renderer/src/MemoryGraph3D.tsx`：懒加载 `three@0.187.0` + OrbitControls，WebGL2 预检；Points + ShaderMaterial（光晕、候选空心环）、LineSegments、星尘、时间环、簇标签/时间轴/悬停标签/详情卡；拖动阈值 4px、ResizeObserver、页面隐藏暂停、`prefers-reduced-motion` 关闭阻尼、WebGL 失败回退列表。
  - `MemoryPane.tsx` 接入分类/搜索/语义搜索/7·30 天/历史的可见集合与高亮，详情卡支持编辑（切列表并定位）、删除、候选加入/忽略；样式在 `styles.css`。
  - 验证：`npm run check` 全过（137 tests、typecheck、test:native pngBytes 6827、build main 193.38 kB / preload 10.42 kB / renderer JS 1,421.22 kB / CSS 113.53 kB；three chunk 1,707.21 kB 仅星图懒加载）。真机 CDP 重载后临时造 9 条记忆（3 个主题 + 未分组），星图 canvas 968×418、footer 9/9、4 个簇标签；悬停标签、点击详情卡、编辑回列表定位均验证；临时记忆已清理（软删除），项目记忆回到 0。截图 `.shots/memory-graph-4.png`、`.shots/memory-graph-detail.png`。
  - 修复：首版渲染循环 `running` 初始为 true，`start()` 直接返回导致 rAF 从未启动、画布全黑；改为 false。主题从黄金角改为等角铺开（半径 3.2+0.35√i），相机距离改为 `extent×1.7`，节点半径 0.07–0.17。
  - 限制：固定投影、不做力导向；时间范围只过滤不改坐标；20 个主题且窄屏时簇标签可能拥挤；WebGL2 不可用只回退列表。
- 2026-11-29 记忆星图 500 节点压测与视觉修复：
  - 压测：在 `D:\project` 临时写入 500 条 active + 10 条候选、50 主题、跨 120 天（原文件备份为同目录 `.fps-backup`），CDP 9334、canvas 968×418、窗口前台聚焦后统计 rAF。首轮 187.95fps（冷启 2 帧 >33ms），热身后 10 秒 **199.56fps**、p50 5.0ms / p95 5.1ms / p99 5.2ms / max 10.1ms、0 帧 >22ms（显示器约 200Hz，已到上限）；`buildMemoryGraph(500,10)` 为 510 节点 / 542 边 / 20 簇，平均 1.02ms / p95 1.65ms / max 1.97ms。GPU 为 RTX 5060 Laptop 独显。
  - 缺陷：超过 20 个主题后 30 个主题合并进「其他」，310 个节点叠成一根白色光柱；20 个簇标签在顶部互相重叠。
  - 修复：`memory-graph.ts` 对成员 >40 的簇按原始 topic 分子环（半径 `0.35+1.55*sqrt(比例)`、黄金角），`spreadScale` 最大 2.4；合并簇 count>60 时不再画 topic 骨干线，并跳过触及它的 evidence/supersedes 线；`MemoryGraph3D.tsx` 对 >80 节点的簇用 size×0.7、alpha×0.42，簇标签改为贪心避让（其他/未分组最后、三档纵向偏移、放不下隐藏）。
  - 复测：16 个标签可见 / 4 个隐藏且无重叠；「其他」从光柱变成约 200px 云团、无连线；10 秒 **200.05fps**、p50 5.0ms / p95 5.1ms / p99 5.2ms / max 5.2ms、0 帧 >22ms。截图 `.shots/memory-graph-500-fixed.png`。
  - 测试：`test/memory-graph.test.ts` 11 条（新增大簇散开、且合并簇不出现 topic/evidence/supersedes 边）；`npm run check` 138 tests、typecheck 0、test:native 通过（320×240）、build main 193.38 kB / preload 10.42 kB / renderer JS 1,422.50 kB / CSS 113.53 kB。压测数据已恢复原文件（11 条均为软删除，active 0）。
  - 限制：压测环境是 1440×900 + RTX 5060 独显，未测集显和 390 窄屏；dense 阈值按节点数固定，不随主题数自适应。
- 2026-11-29 记忆页最近活动分页：
  - `MemoryPane.tsx` 的每页条数从 40 改为 10，原来「显示更多」一次性追加改成上一页/下一页；页码状态 `activityPage`，按 `activity.length` 派生总页数并夹取，切换项目时回到第 1 页，活动被清理导致页数变少时自动回退到末页。
  - 只改渲染层，活动存储和 IPC 不变（仍是最近 200 条、45 天 TTL）；分页在当前已读取的 `overview.activity` 上做，不发新请求。
  - 验证：`npm run check` 全过（138 tests、typecheck 0、test:native 320×240、build main 193.38 kB / preload 10.42 kB / renderer JS 1,423.69 kB / CSS 113.91 kB）；真实应用 CDP 重载后，200 条活动首屏 10 行、页码「1 / 20」，点「下一页」到「2 / 20」且首行变化，点「上一页」回到「1 / 20」，首行恢复；1424×861 无横向溢出。截图 `.shots/activity-pager.png`。
- 2026-11-29 源代码管理弹窗放大与提交图稳定刷新：
  - `source-control.css` 的弹窗从 `1120×740` 放大到 `1344×888`（+20%），视口边距从 80px 收到 48px；1424×861 窗口下实际 `1344×813`（高度受视口限制），居中 `x=40, y=24`，无横向溢出。
  - `GitDialog.tsx` 删除 10 秒轮询；窗口重新聚焦时只静默同步工作区状态，不递增提交图 `version`。显式「刷新」、提交/推送/拉取等操作完成后仍重载提交图。文件没变化时 `refresh` 保留原 selection 对象，diff 预览不再因静默刷新重新拉取而闪一下。
  - `GitHistory.tsx` 在版本刷新时保留现有提交列表、选中提交、详情面板和滚动位置，只有切换仓库/页签才清空；已加载多页时按当前条数重新请求，刷新后选中的提交仍存在就继续显示详情，被 rebase/amend 掉才退回列表。
  - 验证：1440×900 视口下弹窗 `1344×813`，提交图区 993×216；选中历史提交并把列表滚到 140px，等待 11.5 秒、再触发一次窗口 focus，选中提交、详情和滚动位置都不变。截图 `.shots/git-dialog-large-1424.png`。
- 2026-11-29 记忆星图加高、聚焦与自动滚动：
  - `styles.css` 把 `.memory-graph-shell` 从 420px 加高到 560px（窄屏 360→420），1424×861 下 canvas 968×558；`.memory-graph-cluster-label` 可点击/可聚焦。
  - `MemoryGraph3D.tsx` 新增 `focusCluster(key)`：保持当前视线方向，把相机和 `controls.target` 用 520ms ease-out 插值到簇中心和 `min(maxDistance,max(minDistance,max(4.2,radius*3.2+2.2)))` 的距离；簇标签 click/Enter/Space、双击节点都触发，双击空白或「重置视角」动画复位。
  - `MemoryPane.tsx` 进入星图后把最近滚动容器（`.memory-body`）只补画布底部超出的那一段，240ms/900ms 各补一次；定时器不依赖异步 `graph`，避免数据到达时把滚动清掉。
  - 验证：1424×861、scrollTop 0→141、画布 bottom 861；点「验收甲」标签后标签 214→279、另一簇 297→520 并隐藏，双击空白恢复 214/297；临时记忆已清理（active 0），无 console 异常；`npm run check` 138 tests、typecheck 0、test:native 320×240 pngBytes 12424、build main 193.38 kB / preload 10.42 kB / renderer 1,425.46 kB / CSS 114.08 kB。截图 `.shots/memory-graph-tall.png`、`.shots/memory-graph-focus.png`。
- 2026-11-29 开发工作台启动中可中断：
  - 问题：工具栏只按 `running` 分支，`starting`/`installing` 时显示的是被 `starting` 禁用的「启动」，没有「停止」，端口未就绪前无法取消。
  - 修复：`DevWorkbenchPane.tsx` 工具栏改为 `running || starting` 时显示「停止」，启动按钮不再需要 `starting` 禁用；启动请求返回前仍由 `busy` 锁住，避免 stop 先到、spawn 后到导致停不掉。
  - 验证：临时慢启动项目（`npm install` 后 6s 才监听 4599），真实界面点启动→「启动中」→停止→未运行，4599 无监听、插件 state 无该 server；API 层 start 后立即 stop 同样清空；临时项目/workspace/脚本已清理。
  - 回归：`npm run check` 138/138、typecheck 0、test:native 320×240 pngBytes 12424、build main 193.38 kB / preload 10.42 kB / renderer 1,425.59 kB / CSS 114.08 kB。
  - 限制：启动请求本身返回前的约 1 秒仍被 `busy` 锁住不可点（此时还没拿到 server id）；请求返回后即可中断。
- 2026-11-29 开发工作台日志跟随与无预览项目不跳预览：
  - 日志不自动到最新：`DevWorkbenchPane.tsx` 给 `<pre className="dev-logs">` 加 `logsRef`/`onScroll`，用 `logsStickRef` 记录用户是否在底部（24px 容差）；新日志到达时只在底部才 `scrollTop = scrollHeight`，用户向上翻看时不被抢滚动；切项目/切回日志页重置为跟随。
  - 无预览项目启动后跳预览：`openTarget`/`startTarget` 原来无条件 `setView('preview')`。新增 `previewKnownFor(path)` 只认 `server.url`、项目 `detected.port` 或可运行目标 `port`；没有已知地址时先停在「日志」，等 Host 报出 URL 再自动切「预览」，手动点「日志」会取消这次自动切换。tab 切换也按同一规则选择预览/日志。
  - 验证：临时 `pw-log-test`（`node tick.js` 每 150ms 打日志、不监听端口）启动后保持在日志页，3549/4433 字符时 `scrollHeight-scrollTop-clientHeight=0`；手动滚到顶部后新日志继续增长但 `scrollTop` 保持 0；滚回底部后恢复跟随。临时 `pw-preview-test`（启动后打印 `http://localhost:4602/`）启动时在日志页，URL 出现后自动切预览、iframe 加载 4602；启动中手动点「日志」后不再跳。`tradeBeacon/frontend` 已知 5173，打开和启动都直接进预览。
  - 回归：`npm run check` 138/138、typecheck 0、test:native 320×240 `pngBytes 12761`、build main 193.38 kB / preload 10.42 kB / renderer 1,427.68 kB / CSS 114.08 kB。临时项目、workspace 记录、tab 和 `.shots/*.mjs` 已清理；截图 `.shots/startup-preview-autoswitch.png`。
  - 限制：端口只能从探测配置或启动日志里得知，日志迟迟不打印地址时仍停在日志页；`detected.port` 误判会让纯命令行项目仍进预览；窗口最小化时浏览器不发 scroll 事件，日志跟随的“用户向上翻”判断要等窗口可见后才恢复。
- 2026-11-30 移除工具栏「测试」按钮：
  - 按用户要求去掉开发工作台启动栏里的「测试」入口（它原本在服务运行时执行 `testCommand`，结果只写最近活动，不进日志）。`DevWorkbenchPane.tsx` 删除 `testServer` 与按钮；插件 `/server {action:'test'}` 与 `wb.test` 保留为 API 能力，但界面不再有入口。
  - 验证：`npm run typecheck`、`npm run build` 通过，`npm run test` 138/138；重载后工具栏不再有「测试」，console 无异常。
- 2026-11-30 开发工作台运行状态与日志改用事件更新：
  - 左栏 `/tree` 直接读取选定的本地目录。界面保留最近一次读取的目录列表，切换工作区、手动刷新和工作台文件操作会重新读取。
  - 移除渲染层的 `/state` 和 `/logs` 定时轮询。主进程订阅插件 `/events`，状态事件触发合并读取，日志事件按游标串行增量读取。SSE 建连和恢复后补取状态与当前日志。
  - 真机通过临时项目验证启动事件、10 条逐步产生的日志无重复、进程退出后运行页签自动更新。测试项目及临时配置已清理。`npm run check` 148 项全过，类型检查、原生抓屏与构建通过。
- 2026-11-30 左栏目录树截断与端口探测修复：
  - 左栏目录树：`readTree` 原来是全局 400 节点预算，前几个大目录的子节点把预算吃光后，后面的顶层目录整块消失（`D:\project` 实际 17 个目录只回 14 个）。改为顶层固定先取 40 条、子目录按剩余顶层目录均分子预算，互不挤占；超过 40 条时最后一行带 `more`（…）。
  - 端口探测：`portHint` 原来只匹配 `port: 数字`，遇到 `port: Number(env.VITE_APP_PORT)` 就回退默认 5173，用户改了 `.env` 端口仍提示端口占用。现在读 `.env`/`.env.local`/`.env.development`/`.env.development.local`，解析数字、`Number(env.X)`、`process.env.X`；优先 `server`/`devServer` 块，避开 `preview.port`；补充 `manifest.json` 的 `devServer.port` 和 `package.json` 脚本 `--port`；解析不到时返回 0 交给启动日志认领，不再猜默认端口误报。
  - 验证：新增 `plugins/dsh-dev-workbench/test/tree-port.test.mjs` 6 条；`npm run check` 144/144、typecheck 0、test:native 320×240 `pngBytes 6748`、build main 190.78 kB / preload 10.72 kB / renderer 1,428.22 kB / CSS 114.22 kB。重启 DSH 后 `/tree?path=D:\project` 返回 17 条（含 `water_app`、`water_service`、`yongnian-app-frontend-new`）；`/inspect` 临时项目 `.env` 端口 5188→改成 5189 后立即返回 5189；`yurun-zc-admin` 从 `.env.development` 解析出 5173。
  - 限制：端口探测仍是配置文件启发式，不执行项目自己的配置函数；端口写在自定义 JS 或远程配置里时仍靠启动日志认领。
- 2026-11-27 便携版暂停：不再构建/维护 `dist` 便携产物，也不把便携版作为交付路径；继续用源码版（`npm run dev` / `npm start`）。之前的便携产物已由用户删除，相关代码和 `npm run portable` 脚本保留，后续需要时再处理。
- 2026-11-27 顶栏「设置」与微信式截图：
  - 顶栏在系统状态后新增「截图」「设置」。设置弹窗维护两项快捷键：截图（全局，默认 `Alt+Shift+A`，避开微信占用的 `Alt+A`）、打开设置（应用内，默认 `Ctrl+,`）。`src/main/settings.ts` 持久化 `userData/settings.json`（存 `version`、`shortcuts`、`notifications`），启动时用 `globalShortcut` 注册；界面区分“已保存的值”和“实际注册结果”，格式错误、重复绑定、被其他程序占用都就地报错。录制键位时先摘掉全局截图键，结束后重注册；支持清除和恢复默认。
  - 右侧 DSH `<webview>` 里的按键不会冒泡到壳：`createWindow()` 监听 `did-attach-webview` 的 `before-input-event`，匹配当前「打开设置」后经 `settings:open-requested` 转给壳；只监听 guest，避免录制快捷键时被主进程提前拦截。`SettingsApi.onOpenRequested` 在 App 里订阅并打开设置。
  - 截图由主进程 `ScreenshotService` 驱动：`desktopCapturer` 按屏抓静态图，每块屏幕一个 frameless、alwaysOnTop、skipTaskbar 覆盖窗（加载同一 renderer 的 `?shot=1`）。启动时预热并缓存最近一帧；按下快捷键先显示缓存帧，抓新帧后经 `shot:updated` 替换。冷启动时仍等渲染层 `shot:show` 再显示，避免黑屏闪烁。支持拖拽选区、8 个手柄缩放、选区内拖动、窗口悬停高亮/单击选窗（PowerShell `EnumWindows` + DWM 扩展边框，失败自动退化为无窗口识别）、放大镜（物理坐标 + HEX 取色）、矩形/椭圆/箭头/画笔/荧光笔/马赛克/文字、撤销/重做、6 色、线宽 2/4/7、尺寸标签、Enter/Ctrl+C 复制、Ctrl+S 保存、Ctrl+Z/Ctrl+Shift+Z、Esc 取消。导出按屏幕缩放比裁选区物理像素，复制走 `clipboard.writeImage`，保存为 PNG（默认图片目录 + `截图-YYYYMMDD-HHmmss.png`）。
  - 2026-11-28 起不再隐藏主窗：截图画面包含工作台自己；覆盖层靠 `setContentProtection` 从系统截屏排除，不靠隐藏主窗。结束只隐藏覆盖层，不改变主窗可见性。
  - 调试脚本在 `.shots/overlay-cdp.mjs`、`probe-overlay.mjs`、`key-webview.mjs` 等，仅用于验证。
- 2026-11-27 源代码管理改为独立弹窗（GPT 改动）：发布区只留一个「Git」按钮，打开 `GitDialog`（更改/提交历史/文件历史、分支/标签/远端/储藏、合并编辑器、引用浏览）；提交/推送/拉取已改为弹窗内直接执行（见 2026-11-28 Git P0），`获取` 直接走插件后端；插件新增 `/git/source-control`（status/history/references/stage/diff/conflict/resolve/branch/tag/stash/remote/fetch）与 `/git/action`，版本仍 0.35.2。
  - 本轮样式：弹窗尺寸改为 `min(1120px, 100vw - 80px) × min(740px, 100dvh - 80px)`，删掉后段 `calc(100vw - 36px)` 的全屏覆盖；文件行强制 `width:100%`，暂存 `+` 与分组 `+` 统一右对齐，工具栏按钮统一 28px 高；发布面板 Git 行补 `8px 10px 7px` 内边距，按钮与下方「未配置发布目标」左对齐；`<dialog tabIndex={-1}>` 并在 `showModal()` 后 `focus()`，避免 busy 时焦点落到关闭按钮出现 focus 框。
  - 实测 1424×861：弹窗 1120×740 居中，行宽全部 250.67，暂存 `+` 均在 x=394，工具栏高 28，Git 按钮与区块内容同为 x=1015；1100×700 下弹窗 1020×620、无横向溢出。截图 `.shots/scm-after.png`、`.shots/scm-narrow.png`、`.shots/pane-after.png`。
- 2026-11-27 禁止应用多开：`src/main/index.ts` 把 `app.requestSingleInstanceLock()` 移到便携数据目录 `setPath('userData'/'sessionData')` 之前（仍在 `app.setName()` 之后）。原顺序是便携版先切到 exe 同级 `data\` 再拿锁，而 Electron 的单实例锁按当前 userData 定位，导致开发版和每个便携副本各拿一把锁、能同时开多个窗口；现在所有副本先按默认 userData（`%APPDATA%\Person Workbench`）竞争同一把锁，拿到锁才切便携目录。`second-instance` 在主窗不存在时用 `ensureMainWindow()` 重建，存在则 `focusMainWindow()`；`focusMainWindow` 无条件 restore/show/moveTop/focus，最小化也会恢复。
- 新建项目 `D:\project\person-workbench`。
- Electron 主进程拉起 `@deepseek-ai/dsh@0.2.2-rc.5`，解析 stdout 里的带 token 地址；右侧 `<webview>` 加载官方 DSH Web UI，保留原生聊天/登录/会话。
- 左侧已从「第二个 DSH webview + 隐藏侧栏」改为原生 React 开发工作台：
  - 工作区下拉/打开文件夹、目录树、文件名搜索；
  - Git 弹窗（更改/历史/分支/标签/远端/储藏，提交/推送/拉取在弹窗内直接执行）；
  - 构建、按部署目标部署、预览/日志、启动/停止/自检/清空；
  - 不包含过程、思考、子 agent、插件五页签或内置编辑器。
- 左栏通过 `src/main/dev-workbench.ts` 的 IPC 代理访问 `dsh-dev-workbench` Host API，渲染层不接触 DSH 端口/token。
- 中间分隔条保留：pointer capture + 全窗透明遮罩 + rAF 合并；默认右侧 420px，双击复位。
- 2026-11-27 布局偏好持久化：左侧文件树/中间预览、中间/右栏、发布/DSH 三条分隔线都可拖；`person-workbench.layout.v1` 保存 `{chatWidth, devSideWidth, publishRatio}`，刷新/下次启动恢复。文件树宽度 220–420px，右栏仍默认 420px；窗口 resize 时按“中间至少约 600px”重新 clamp。双击任一分隔线复位该项，改动停手 160ms 后落盘。布局属于当前安装/当前 Windows 用户，不跟项目/会话绑定。
- 右侧仍使用独立 partition；登录态在同一个独立 DSH profile。
- 渲染层 Vite HMR；主进程/preload 由 electron-vite `--watch` 重建并重启 Electron。
- 2026-11-26 改为亮色主题：壳与原生左栏白底/浅灰侧栏，右侧官方 DSH UI 保持原样；`color-scheme: light`、BrowserWindow 背景色同步，表单/滚动条跟随亮色。截图 `.shots/light-theme-final3.png`。
- 2026-11-26 修启动目标与右侧布局：工作区根目录（如 `D:\project`）本身没有启动命令时，`/scan` 的可运行子目录进入预览工具条的运行实例 tab/`+ 新应用`，启动/停止/构建/发布都按当前实例执行；发布卡通过 portal 放到右上角，DSH 聊天在右下角。右侧宽度仍可拖。
- 日志接口返回 `{t,text}`，左栏已映射为文本；之前显示的 `[object Object]` 已修复。
- 修复「打开文件夹后，工作区下拉不再显示当前目录」：select 的 value 必须精确匹配 option，`/workspaces` 里路径的尾斜杠/大小写差异会让 `samePath` 判等但原生 select 匹配不上；现在把当前 root 放在第一项，并按归一化路径去重。
- 2026-11-26 进一步修复「选了 project 后，再打开工作区下拉 project 消失」：下拉原来只收当前 root + `/workspaces`；`D:\project` 是项目，不是 DSH workspace，切走一次就不在名单里。现在额外维护最近打开目录（localStorage `person-workbench.dev-history`，最多 8 个），下拉来源改为「当前目录 + 最近目录 + DSH 工作区」，不再把全部已登记项目塞进下拉，避免已删除项目残留。
- 2026-11-26 右侧改成上下可拖：发布卡与 DSH 之间加纵向分隔条，默认各占 50%（发布 408px / DSH 403px，分隔条 5px），拖动用 pointer capture + 全窗遮罩 + rAF，双击复位 50%；发布卡不再是固定 260px 上限。
- 2026-11-26 日志保留：服务退出后不再清空 `logs`，预览页在服务未运行时显示最后一份日志；切目标时才清空，避免串日志。
- 2026-11-26 运行实例 tab：中间预览顶部改成运行实例 tab，每个 tab 对应一个应用运行（状态点/名称/停止/关闭），`+ 新应用` 列出当前 root 未打开的可运行子目录，选中只打开 tab、不自动启动，需再点「启动」；停止后 tab 和最后日志保留，运行中需先停止再关闭；tab 列表存 `localStorage['person-workbench.dev-tabs']`，刷新后恢复；日志按 `sessionKey(path)` 分开，停止返回空数组时不覆盖已有日志，error/exited 仍会补读报错日志。
- 2026-11-26 修切换实例时短暂露出上一个项目：iframe 现在用 `activePath + previewUrl + server.startedAt` 作为 key，切 tab/重启服务时 React 直接卸载旧 iframe；新 iframe 加载期间盖一层“正在加载预览…”（失败可重试），不再等新地址响应完才消失。验证：A 立即响应、B 延迟 2.5s；点 B 后 DOM 只剩一个 iframe 且 src=3032，覆盖层显示加载中，2.5s 后消失。截图 `.shots/frame-switch-loading.png`。
- 2026-11-26 预览 Web/H5 切换：工具条「预览/日志」后加 Web/H5 分段按钮，每个运行实例按 `sessionKey(path)` 记住模式（`localStorage['person-workbench.dev-preview-modes']`）；H5 用 390×844 手机框，iframe 视口 378×832。H5 的 iframe 不能带 src 挂载：React 会在插入 DOM 前设置 src，Chromium 可能以 0×0 视口开始导航，移动端脚本读到的 `innerWidth` 就是 0；现在先渲染空 iframe 完成布局，再由 effect 设置 src，并只有 src 匹配时才把 onLoad 当 ready。
- 2026-11-27 H5 手机预览深化：
  - 设备预设 iPhone 15（393×852 DPR3）、iPhone SE（375×667 DPR2）、Pixel 8（412×915 DPR2.625）、Galaxy S24（360×780 DPR3）、iPad mini（744×1133 DPR2），设备选择按实例存 `localStorage['person-workbench.dev-h5-devices']`。
  - 手机框宽度/高度用设备逻辑 CSS 视口，iframe 内部尺寸不变；`.dev-h5-scale` 仅用 ResizeObserver 缩放显示层，小窗口不会把移动页面拉成桌面视口。边框改为 box-shadow，避免吃掉 iframe 视口。
  - 「安全区」按设备 top/bottom 画指针穿透的参考线；「手机访问」由主进程 `network:lan` 选 IPv4 私网地址，`qrcode` 生成二维码，地址可复制（走主进程剪贴板，避免 file:// 页面未聚焦时 `navigator.clipboard` 被拒）。
  - 预览地址是 127/localhost 时提示 dev server 需 `--host 0.0.0.0`；`toPhoneUrl` 只替换 loopback host，保留端口/路径。
  - 验证：iPhone 15 iframe 393×852、Pixel 8 412×915、iPad mini 744×1133；安全区 top/bottom 分别为 24/16（Pixel）；二维码 URL `http://192.168.0.111:3100/`，复制按钮显示「已复制」。截图 `.shots/h5-iphone15.png`、`.shots/h5-pixel8-safe.png`、`.shots/h5-qr.png`。
  - 测试新增 `test/h5-devices.test.ts`、`test/network.test.ts`；DPR 仅作为设备档案展示，iframe 无法真正改写 `window.devicePixelRatio`；安全区只是参考线，不改变页面的 `env(safe-area-inset-*)`。

- 2026-11-26 左栏 → 右侧聊天联动：选中目录后调用插件新增的 `POST /session`，自动登记/复用该目录的 DSH workspace 并建会话；路径 → sessionId 存在 `localStorage['person-workbench.dev-sessions.v2']`。右栏通过壳事件 `person-workbench:open-session` + 插件 client 的 `uiWorkspace.openSession(sessionId)` 打开会话，不刷新页面；webview 重载/DSH 重启后会自动重开上次会话。
- 2026-11-26 修聊天工作区错跟运行目标：左栏选中 `D:\yurun`，预览目标自动落到可运行子目录 `app-main` 时，右侧 DSH 会话却建在 `app-main`。原因是 session effect 用了 `activePath`；现在改用 `root`，运行目标只影响启动/构建/发布。已重新 typecheck/build 验证。
- 2026-11-26 插件随仓库：`plugins/dsh-dev-workbench` 内置 v0.35.2（Host + client + locale + 测试，545 KB）；`link:dev-workbench` 与 `doctor` 默认改指仓库内副本，已把现有 profile 从仓库外路径切到仓库内并重启验证。插件 `node --check`、`test/find.mjs`、`test/smoke.mjs` 全过。
- 2026-11-26 交付审计与安装验证：
  - webview 只允许本次引擎端口；`window.open` 只把 `http(s)` 交给系统浏览器；Host 代理拒绝 `..`、编码穿越和反斜杠；DSH Node 探测覆盖标准安装路径/本机 DSH Desktop/Unix 路径。
  - 新增 `scripts/doctor.mjs`：检查 Node、Electron、DSH 包、运行时 Node、插件源码、profile 依赖/bundle/junction、遗留引擎记录。
  - 干净副本 `D:\project\.tmp\pw-install-check-20261126`：`npm ci` 747 包、40s；`npm run check` 全过；`npm start` 生产模式加载 `file://.../out/renderer/index.html` + `http://127.0.0.1:3180/`；左栏渲染、插件 `/workspaces` 正常、右侧恢复上次会话。验证后已停止并删除副本。
  - `npm ci` 的 `EBADENGINE` 是 DSH 要求 Node >=24.9、构建 Node 为 22 的警告；运行时用 Node 24，`doctor` 通过。
  - `npm audit --omit=dev`：75 个生产依赖漏洞（74 moderate、1 high，`undici` 为 DSH 传递依赖），不能用 `npm audit fix --force`，需升级 DSH。
- 2026-11-26 P1 环境管理 MVP：
  - 不再有“数据目录”概念；默认环境直接配置 Maven 本地仓库（例如 `D:\maven-repository`），依赖写这里，不碰全局 `.m2`。旧 `environment.json` 里的 `dataRoot` 读入时丢弃。
  - 工具链检测 JDK/Maven/Node/Git；默认环境自动回填空槽；项目可跟随默认或覆盖 JDK/Maven/本地仓库。
  - 启动/测试/构建/部署经 Host API 注入 `JAVA_HOME`、`MAVEN_HOME`、`NODE_HOME`、`MAVEN_OPTS=-Dmaven.repo.local=...`、前置工具链 PATH；插件 0.35.2 只接受允许列表里的变量。
  - 真实 Spring Boot 3.3.2 / Java 17 验证：`/server start` 后 Maven 依赖写入配置的本地仓库（约 50.4 MB/1089 文件），3060 启动成功；`C:\Users\<user>\.m2\repository` 时间戳未变；`/env` 返回注入的 JAVA_HOME/Maven/MAVEN_OPTS。
  - 限制：P1 只检测和选择，不自动下载；`mvnw` 只参与检测展示；项目环境绑定到命名环境的数据模型已留，但 UI 目前只暴露默认环境 + 项目覆盖。
- 2026-11-26 SSH/SFTP 服务器面板（发布区「服务器」tab）：
  - 主进程 `ssh.ts` 管连接、SFTP、xterm shell、上传队列；`ssh-ipc.ts` 注册 IPC；密码/私钥口令用 Electron `safeStorage` 加密，`ssh-servers.json` 只存密文。
  - 首次连接必须确认 SHA256 host key，指纹保存；指纹变化拒绝；服务器栏「指纹」可清除旧指纹重新确认；编辑主机/端口会自动清指纹。`SshService.success()` 返回会话指纹，复用连接不丢。
  - 面板支持服务器增删改、密码/私钥、文件浏览/上传/新建文件夹/删除/刷新、xterm 终端；上传是手动动作，无自动部署。新建服务器默认密码认证；表单「测试连接」用当前输入/已保存凭据做一次不落盘的临时连接，已信任主机可验证凭据，首次主机提示先保存并连接确认指纹。
  - 真实链路验证：本地 mock SSH/SFTP（127.0.0.1:52493）经 UI 保存服务器 → 首次指纹确认 → 信任并连接 → 文件列出 `welcome.txt`/上传文件 → xterm 终端可交互；API 另验证 `listDir`/`upload`/`mkdir`/`rename`/`remove`/`startTerminal`。截图 `.shots/ssh-panel-connected.png`。
  - 测试 mock 与临时目录已清理，发布区切回「发布」。

- 2026-11-27 Java 热更新 Level 1（Maven + Spring Boot + DevTools）：
  - 左栏工具条「热更新」开关；项目没有 `spring-boot-devtools` 时点开关弹确认，直接在 `pom.xml` 的 `</dependencies>` 前插入 runtime/optional 依赖，提示重启一次应用。
  - `HotReloadService` 监听 `src/main/java`、`src/main/resources`，400ms 防抖，用项目 JDK/Maven/本地仓库执行 `mvn -q -DskipTests compile`；wrapper 优先。
  - 编译输出先写 `target/.hot-reload-classes`，成功后才 `cp` 到 `target/classes`，由 DevTools 触发重启；编译失败时运行目录保持旧 class，旧进程继续服务。这修掉了首版直接编译到 `target/classes` 导致“服务 running 但接口 404”的问题。
  - UI 状态：监听中 / 编译中 / 编译成功 / 编译失败；失败时 title 显示最后 8 行 Maven 错误；运行中且开关打开时自动 start，停止/切项目时 stop。
  - 修复刷新后选中 tab 丢失：`activePath` 初始值从 `localStorage[ACTIVE_KEY]` 读，避免首帧 null effect 清掉 key。
  - 真实测试：临时 Spring Boot 3.3.2 / Java 17 项目（端口 3061）改 Controller `v4 → v5` 自动生效；故意写 `missingVariable` 时 UI 显示编译失败，`/version` 仍返回 `v4`（不再 404），修正后恢复 `v5`。
  - 测试增 `test/hot-reload.test.ts`（7 项）；`npm run check` 全过（23 个测试，build main 74.35 kB / preload 5.04 kB / renderer 746.64 kB）。

- 2026-11-27 真实启动画面：
  - `src/shared/boot.ts` 定义阶段；`src/main/boot.ts` 用 BootTracker 保证进度单调，失败保留当前值。
  - `DshEngine` 在检查复用/拉起引擎/拿到 token/就绪/失败时发 8/18/45/60 事件；`App.tsx` 把 DSH 页面 dom-ready 记为 78、插件 Host API 可用记为 94、完成 100。
  - `LaunchScreen.tsx` 按真实进度驱动等距工作台 Canvas；完成态最少展示 1.8s、停留 0.6s、淡出 0.52s；失败停住可重试。
  - 真实重启从 4%→18%（引擎约 5s）→60%→78%→100%；截图 `.shots/boot/restart-001/053/071.png`。
  - 应用启动本身不下载依赖；`dependencies` 阶段已去掉，Maven 依赖属于项目运行阶段。

- 2026-11-27 顶部系统状态：
  - `src/main/system.ts` 采样 CPU（两次 `os.cpus()` 差值）、内存、磁盘、开机时长；`system-ipc.ts` 暴露 `system:snapshot`。
  - Windows 磁盘用 PowerShell `Get-CimInstance Win32_LogicalDisk`（30 秒缓存、8 秒超时），失败退回 `statfs` 当前盘；不读取进程命令行/用户名。
  - 顶栏 `SystemBadge.tsx` 每 3 秒轮询（页面隐藏暂停），显示 CPU/内存/最满磁盘；点击打开 CPU 每核、内存、各盘容量/进度、开机时长；点外部/Escape 关闭。
  - 实测 16 核 i5-14450HX、15.7 GB、C:/D: 磁盘，弹窗截图 `.shots/system-popover.png`；PowerShell 卷标在控制台编码下会乱码，UI 只显示盘符。
  - 本步不做磁盘清理/进程列表。

- 2026-11-27 根目录启动器与便携版：
  - `启动.vbs` / `启动.cmd` 免开命令行启动源码生产形态（先 `npm start` 构建）；首次仍要 `npm install`、首次 dev 建 profile、`link:dev-workbench`、DSH 登录。
  - `npm run portable` 生成 `dist\person-workbench-portable`：Electron dist + `resources\app`（out、插件、精简生产依赖）+ `resources\node\node.exe` + `portable.flag` + 启动器；目标机器不需要 Node/npm/DSH。
  - 便携模式把 `userData` 指到 exe 同级 `data`，首次创建 `data\dsh\profiles\web` 并复制/登记插件；`resolveDshNode` 优先使用 `resources\node`。
  - 启动器清 `ELECTRON_RUN_AS_NODE`，否则 Electron 会按 Node 运行并静默退出。
  - 实机验证：干净启动窗口 `Person Workbench`，DSH 3180 连接，左栏插件/Host API 正常，`data\dsh\profiles\web\package.json` 含 `dsh-dev-workbench` bundle，`/dsh-dev-workbench/state` 200；截图 `.shots/portable-live.png`。
  - 2026-11-28 启动器聚焦：`启动.vbs` 先调用 `scripts/focus-running.ps1`；按 `MainWindowTitle = 'Person Workbench'` 找已运行窗口，`ShowWindowAsync(9)` 恢复后用 `IsIconic` 轮询，再 `SetForegroundWindow`/`SwitchToThisWindow`；找到就退出 0，不再执行 `npm start`，找不到才冷启动。脚本注释必须是纯 ASCII——Windows PowerShell 5.1 会把中文弯引号解析成语法错误并静默退出。实测最小化后运行 VBS，窗口恢复为前台且 PID 不变，`launch.log` 未新增构建；完全退出后 VBS 可冷启动。
  - 2026-11-28 单实例补强：`src/main/index.ts` 的 `second-instance` 在主窗不存在时用 `ensureMainWindow()` 真正重建；`activate` 按 `mainWindow` 判断；主窗 `closed` 时清引用、销毁截图覆盖窗并 `app.quit()`，避免隐藏覆盖窗让进程残留、占住单实例锁；`focusMainWindow` 无条件 `restore()` 后 `show()/moveTop()/focus()`。
  - 已知：便携目录约 1.6 GB，未签名、无自动更新/安装器；升级覆盖程序文件、保留 `data`。

## 运行

首次安装：

```powershell
npm install
npm run dev        # 先启动一次，创建独立 DSH profile；右侧登录后退出
npm run link:dev-workbench
npm run dev        # 重启后左栏插件才生效
npm run doctor
```

`npm run link:dev-workbench` 把仓库内的 `plugins/dsh-dev-workbench` 链进 `%APPDATA%\Person Workbench\dsh\profiles\web`，并写入 profile 的 dependencies/bundles。插件源码随仓库提交，不需要另外安装；`PERSON_WORKBENCH_DEV_PLUGIN` 只用于临时指向外部开发目录。

Node 24.9+ 默认自动找 DSH Desktop 自带运行时；其他机器设置 `PERSON_WORKBENCH_DSH_NODE`。

## 已验证

- `npm run typecheck` 通过。
- `npm test`（117 个用例：URL/路由/环境/热更新/布局/系统/网络/文件/SSH/快捷键/截图/工作台/通知/文件预览/项目记忆/语义检索/自动写入，另含插件可靠性测试和提炼解析/脱敏/截断/证据校验/注入测试）通过。
- `npm run build` 通过（main 192.89 kB、preload 10.48 kB、renderer JS 1,395.24 kB、CSS 108.29 kB）；`npm run check` 全过；`npm run doctor` 通过（Node 22.23.2、Electron、DSH 运行时 Node 24.21、插件 0.36.0、profile 链接/引擎记录正常）。
- 2026-11-28 多工作台真机验证：记忆页读到能力 15、项目记忆 0、活动 107；DSH guest 标题随 tab 变为 `memory`/`design`，切回开发恢复 `project`；设计占位页与记忆页均无横向溢出；最小窗口 984×661 下 tabs/body 均 `clientWidth=scrollWidth=984`，记忆面板 `clientWidth=scrollWidth=639`。截图 `.shots/workbench-memory-1440.png`、`.shots/workbench-memory-1000.png`、`.shots/workbench-design-1440.png`。
- 2026-11-28 本地项目记忆真机验证：在 `D:\project` 打开记忆页，能力 15、项目记忆 0、无 Hindsight 文案；输入「记忆页探针：按项目保存规则」添加后列表出现，编辑为 `probe-edited` 保存成功，删除后回到空态；截图 `.shots/memory-page.png`。
- 2026-11-28 项目记忆 v2 真机验证：用真实 DSH 会话「记住：这个项目的记忆只能存在本地…先做候选审核…」提炼出 2 条候选（规则/决策），加入后项目记忆 1→2、待确认 1→0，刷新后仍在；再次提炼返回「没有新的候选记忆」；无会话返回「没有找到可提炼的会话」，错误 provider 返回 `no adapter registered`。截图 `.shots/memory-v2.png`。
- 2026-11-27 设置/截图真实验证：2560×1440 桌面截图，拖拽选区 600×500、矩形/马赛克/文字标注、撤销后哈希变化、重做后与撤销前一致；复制后覆盖层关闭，Windows 剪贴板读回 `image 600x500`；保存到 `.shots/shot-saved.png`（600×500、24454 B）；全局 `Alt+Shift+A` 能拉起截图；设置面板 560×276.5、默认 `Alt+Shift+A` 注册 ok，`Ctrl+,` 在 DSH webview 内经主进程转发打开面板；顶栏在 984px 内容宽下 `clientWidth=scrollWidth=984`、按钮无溢出（`.shots/topbar-1000.png`）；截图 `.shots/settings-final.png`、`.shots/shot-no-shell.png`、`.shots/shot-saved.png`。
- 真实启动 1440×900：左侧原生工作台渲染，右侧一个 DSH webview；工作区/文件树/发布/预览链路可用。截图 `.shots/native-left-final.png`。
- 真实工作区切换：默认 `default-workspace`；切到 `D:\project\person-workbench` 后目录树、Git 分支、探测到的启动命令（`npm run dev`）和预览地址都出现。
- 宿主 API 代理：`/workspaces`、`/context`、`/tree`、`/state`、`/workspace` 均经 IPC 实际返回；工作区自动登记成功。
- 真实启动画面：干净重启阶段 4→18→60→78→100，窗口覆盖层、最短展示/淡出正常；截图 `.shots/boot/restart-001/053/071.png`。
- 便携版：`npm run portable` 成功；`dist\person-workbench-portable\Person Workbench.exe` 在干净 data 下落盘 `data\dsh`、启动 3180、插件 Host API 200；截图 `.shots/portable-live.png`。测试时直接启动 exe 需先清空 `ELECTRON_RUN_AS_NODE`（`启动.vbs`/`启动.cmd` 已处理）。
- 运行/预览：临时 Node 项目经左栏「启动」拉起，状态变为「运行中」，内嵌 iframe 显示页面；`/stop` 后 3000 端口关闭。截图 `.shots/native-run-running2.png`；临时项目与工作区记录已清理。
- `gitCommit` IPC 在临时仓库实测成功：`test commit from ipc`，提交后 `git log` 可查；测试目录已清理。
- 左栏不再有第二个 DSH webview，DOM 中只有右侧一个 `webview`。
- 亮色主题真机截图 `.shots/light-theme-final3.png`：左侧白底、浅灰侧栏与分组头，右侧 DSH 白底；`npm run check` 仍全过。
- 2026-11-26 启动目标验证：工作区切到 `D:\project` 后，目标下拉出现 `futures-lab`/`person-workbench`/`tradeBeacon\backend` 等 7 个子目录；临时 `pw-run-test2` 经目标下拉启动，状态变为「运行中」，iframe 显示 `pw run test 2`，日志按行显示；停止后 3999 端口关闭，临时项目已删除。截图 `.shots/native-project-start.png`、`.shots/native-running-preview.png`。
- 2026-11-26 右侧布局验证：发布卡在右上（101px 高，空内容时自动收缩，最高 260px），DSH 在右下，webview 正常显示新会话页；`tradeBeacon\frontend` 经左栏启动后在 iframe 里运行（5175），截图 `.shots/native-final-layout.png`。右栏默认 420px；CDP 鼠标拖拽 420→500，双击复位 420。`npm run check` 全过（build renderer 254.29 kB）。
- 2026-11-26 工作区下拉回归：localStorage 里 root 带尾斜杠 `D:\project\` 时重载，select 仍显示并选中 `project`；恢复 `D:\project` 后同样正常。CDP 探针 `.shots/probe-root-slash.mjs`。
- 2026-11-26 最近目录回归：强制重载后下拉为 `project` / `default-workspace`；切到 `default-workspace` 后下拉仍保留 `project`，再切回 `project` 目录树恢复，value 精确匹配。CDP 探针 `.shots/probe-switch.mjs`；页面截图 `.shots/native-layout-latest.png`。之前窗口显示旧行为是 HMR 没替换已挂载组件，重载后新代码生效。
- 2026-11-26 右栏纵向分割验证：默认比例 0.5（发布 408px、聊天 403px、分隔条 5px）；真实鼠标从分隔条向下拖 100px 后比例 0.592，双击 / synthetic dblclick 复位 0.5；截图 `.shots/vsplit-final.png`。日志页能读到 `water_service` 的完整 Spring Boot 输出（`[INFO] Scanning for projects...` 等）。
- 2026-11-26 限制右栏最大宽度：按「左侧 300px 文件栏 + 中间 600px 预览 + 分隔条」给 `clampChatWidth` 算上限，避免把预览工具条挤到按钮换行叠字；工具条改为可换行、自适应高度，窄窗口最多换行，不会压到状态行。CDP 在 1264px 宽下实测中间 601px、工具条 35px 高、按钮单行、与状态行无重叠。
- 2026-11-26 聊天联动验证：`D:\project\person-workbench` 与 `D:\project\tradeBeacon\frontend` 各建一个 workspace 会话；切换目标后右侧标题分别变为 `person-workbench` / `frontend`，`dsh.sessions.current` 同步；切回 `person-workbench` 复用原 session，不新建。右侧 webview 单独重载、DSH 引擎重启后都恢复到上次会话。探针 `.shots/probe-link-state.mjs`、`.shots/probe-shell-sessions.mjs`、`.shots/probe-reload-webview.mjs`、`.shots/probe-restart.mjs`。
- 2026-11-26 运行实例 tab 验证：临时 `app-a`/`app-b` 同时启动为两个 tab，iframe 分别 3011/3012，日志不串；停止 `app-a` 后 tab 保留、最后日志仍显示，关闭后切到 `app-b`；`+ 新应用` 选择 `app-a` 只打开 tab、不自动启动，点「启动」后才起服务。测试项目/服务/工作区记录已清理。截图 `.shots/tabs-final-active.png`、`.shots/tabs-final-stopped.png`。
- 2026-11-26 切换实例防串台验证：A（3031）立即响应、B（3032）延迟 2.5s；点 B 后 100ms 内 DOM 只剩一个 iframe（src=3032），`.dev-frame-loading` 显示“正在加载预览…”，3s 后覆盖层消失，旧 A 的 iframe 已不在 DOM。截图 `.shots/frame-switch-loading.png`、`.shots/frame-switch-ready.png`。
- 2026-11-26 Web/H5 验证：临时 H5 页 3041 输出 `innerWidth x innerHeight`；H5 模式手机框 390×844、iframe 378×832，iframe 内文本为 `378 x 832`（不是 0×0），整页重载后首次挂载同样正确；切回 Web 后 iframe 恢复铺满。截图 `.shots/h5-src-after-layout.png`、`.shots/h5-fresh-final.png`；测试 app/工作区/tab 已清理，water_service 已恢复 Web。
- 2026-11-27 布局持久化验证：1424px 窗口下，文件树 300→380、右栏 420→434（中间保持 600）、发布/DSH 0.5→0.598；`localStorage` 同步为 `{"version":1,"chatWidth":434,"devSideWidth":380,"publishRatio":0.598...}`；整页 reload 后三项完全恢复。双击三条分隔线后回到 300/420/0.5 并写回默认值。截图 `.shots/layout-reset.png`、`.shots/layout-persisted.png`。
- 2026-11-27 Git 三个按钮交给 DSH（已由 2026-11-28 Git P0 取代，现为弹窗内直接执行）：`提交/推送/拉取` 的 `title` 均为「交给 DSH」，点击不再直接调用 `/git/action` 或 `gitCommit`，而是把含项目路径/分支/远端的安全提示词追加到右侧 Lexical 输入框；只预填、不自动发送。composer 换行会被 Lexical 折叠，提示词用中文分号保持一段；有草稿时以「；」追加，不覆盖。真实点击提交/推送验证 composer 文本和 input 未发送；测试草稿已清空。`npm run check` 33 测试全过（renderer 783.92 kB）。
- 2026-11-27 Git 缺失检测：点击提交/推送/拉取先用 `environment.getState(path, true)` 强制检测；没有 Git 时弹「未检测到 Git」，提供「交给 DSH 安装 / 自己安装 / 重新检测」，不预填 Git 动作。检测到后提示词带 `git.exe` 绝对路径，兼容安装后 DSH 进程 PATH 未刷新。`findGitExecutable()` 兜底常见 Git 安装位置，不依赖 `where` 的新 PATH。环境弹窗默认环境区增加 Git 版本/路径行和「检测」按钮。已验证有 Git 时提示词路径为 `D:\Git\cmd\git.exe`、强制缺失态弹窗、重新检测后关闭弹窗并预填提交提示词；最终恢复正常态无弹窗。
- 2026-11-27 顶栏/左栏按钮 hover 说明：重载「重新加载右侧 DSH 页面，不重启引擎」；DSH设置「打开 DSH 原生设置：账号、模型、插件」；DevTools「打开右侧 DSH 页面的开发者工具」；重启 DSH「重启本地 DSH 引擎；登录状态和会话文件保留」；打开文件夹「选择一个本地文件夹作为工作区」；刷新「重新读取目录树、Git 信息和运行状态」；环境「环境设置：检测/配置 JDK、Maven、本地仓库和 Git」。CDP 验证 7 个按钮 `title` 均存在。
- 插件侧验证：`node --check index.js lib/client.js`、`test/find.mjs`、`test/memory.test.mjs`、`test/reliability.test.mjs`、`test/session-status.test.mjs`、`test/port-claim.test.mjs` 全过；当前插件版本 0.36.0（DSH 侧已无工作台视图，只保留会话桥）。
- 环境管理验证（2026-11-26）：
  - 默认工具链检测到 JDK 17.0.19、Maven 3.9.16、Node 22.23.2、Git 2.54；默认环境空槽会自动回填。
  - 临时 Maven 项目检测为 Spring Boot 3.3.2 / Java 17；未设本地仓库时 `blocking` 阻止启动；设置 `D:\maven-repository` 后仓库解析正确。
  - 临时 Node 应用经 `/server` 启动，日志回显 `MAVEN_OPTS=-Dmaven.repo.local=D:/maven-repository`，PATH 头部为 JDK/Maven/Node 的 `bin`，证明 Host 注入生效。
  - 临时 Spring Boot 项目（端口 3060）通过左栏启动；Maven 依赖 50.4 MB/1089 文件写入本地仓库，`C:\Users\yehuiwang\.m2\repository` 时间戳未变；`/env` 返回注入的 `javaHome`/`mavenHome`/`mavenOpts`，`Tomcat started on port 3060`、`Started EnvBootApplication`。
  - 环境弹窗截图 `.shots/env-dialog.png`、`.shots/env-dialog-spring.png`；测试项目、本地仓库和 Host workspace 已清理，`environment.json` 的 `repoPath` 为 null。
- 交付审计：`npm run check` 全过（本轮环境改动后 main 39.40 kB、preload 1.69 kB、renderer 288.63 kB，16 个测试）；`npm run doctor` 在现项目和干净副本均通过；干净副本 `npm ci` → `npm start` 生产模式启动成功，左栏与插件 API 正常。
- 安全修复：webview 只允许本次引擎端口；`window.open` 只放行 `http(s)`；Host 代理拒绝 `..`/编码穿越/反斜杠；DSH Node 探测覆盖标准路径和 Unix。
- 2026-11-26 SSH/SFTP 面板验证：UI 服务器表单保存、首次指纹确认、信任连接、文件列表、xterm 终端均通过；API 上传/新建/重命名/删除通过；`npm run check` 16 项全过，插件未改动。
- 2026-11-27 右侧 DSH 只保留对话：webview `dom-ready` 后注入 CSS，隐藏 `[data-conversation-tabs]` 及其父级、`[data-slot="sidebar"]` 及其父级、`header[data-window-drag="true"]`、左侧宽度手柄，并把 frame 网格改为 `0 minmax(0,1fr) 0`。CDP 实测侧栏/标题栏/ tab 条均 `display:none`，frame 为 `0px 419px 0px`，composer 380×98，聊天正文正常；截图 `.shots/chat-only.png`。左栏工作台不受影响。
- 2026-11-27 再隐藏侧栏收起后的浮层「打开侧边栏」按钮：`[data-sidebar-opener="true"]` 不在被隐藏的 sidebar slot 内，单独加 CSS。重载后 CDP 实测按钮 rect `0×0`，聊天仍正常；截图 `.shots/chat-only-no-opener.png`。
- 2026-11-27 顶栏「DSH设置」：按钮在「重载」旁；点击后通过 webview `executeJavaScript` 打开 DSH 原生账号菜单 → 设置，默认显示账号与余额页，可切通用设置/模型/内置插件/Agent 预设。真实点击后设置弹窗正常打开，截图 `.shots/dsh-settings.png`、模型页 `.shots/model-settings.png`；关闭后回到只留对话。供应商和密钥都由 DSH 管理，壳不落盘。
- 2026-11-27 启动画面接真实进度：主进程 `BootTracker` 聚合窗口/引擎/URL/DSH 页面/插件阶段，`boot:get-state` + `boot:progress` 推给渲染层；`LaunchScreen.tsx` 用 Canvas 画等距工作台，按真实 progress 重绘，等待阶段有巡检光/呼吸，完成态至少 1.8s + 0.6s 停留 + 0.52s 淡出，失败停住可重试。实测阶段 4% → 18%（引擎等待约 5s）→ 60% → 78% → 100%，总耗时约 9.6s；修复 60% 标签为「引擎已就绪」，并给 18% 等待阶段加 30fps 巡检光。应用启动不下载依赖（npm/postinstall 在启动前，Maven 依赖在项目运行时）。`npm run check` 全过（23 测试，build main 76.65 kB / preload 5.38 kB / renderer 768.04 kB）；真机截图 `.shots/boot/restart-001.png`（18%）、`.shots/boot/restart-053.png`（60%，标签「引擎已就绪」）、`.shots/boot/restart-071.png`（100%）。
- 2026-11-27 根目录启动器：新增 `启动.vbs`（隐藏命令行，执行 `npm start`，日志 `launch.log`）与 `启动.cmd`（保留控制台，失败可看）。实测双击 VBS 后 Electron 窗口 `Person Workbench` 起来，DSH 引擎监听 3180；不需要手动开终端。仍依赖本机 Node/`node_modules`，不是安装包。
- 2026-11-27 服务器区改为“工具条 + 文件/终端左右并排”：`SshPanel.tsx` 去掉「文件/终端」tab 和 `view` 状态；文件路径/上传/新建/刷新工具条横跨两列，连接后左文件列表、右 xterm 同时挂载且都从工具条下方开始；连接/断开由 session 生命周期驱动，`SshTerminal` 的 ResizeObserver/FitAddon 负责重新 fit。`styles.css` 用 `.ssh-toolbar` + `.ssh-split` 52/48 grid，窄列隐藏时间列，左右各自 `min-width:0`。真机 mock（127.0.0.1:58371）连接后工具条 393×91，文件区与终端都从 y=232 开始（各 204×222 / 189×222），`.xterm` 存在且显示 `mock shell ready`；截图 `.shots/ssh-split.png`。`npm run check` 全过（46 tests，build renderer 865.28 kB / CSS 51.31 kB）。
- 2026-11-27 启动端口判定修复：`startServer` 启动前记录 `initialPortOpen`，端口已占用时必须先观察到释放，才允许把本次进程认领为 `running`；日志横幅认领同样走 `canClaimPort`，不会因为旧实例端口可连就提前打开预览。新增 `lib/port-claim.js` 与 `test/port-claim.test.mjs`（5 项）。真实验证：外部进程占用 4399 时启动同端口项目，状态只出现 `exited`（未出现 `running`），日志含 `EADDRINUSE`；空闲 4400 项目为 `starting → running`，URL 正常。无候选端口的命令也补了“子进程仍存活”才转 running。`npm run check` 46 tests 全过；插件 5 项测试全过。
- 2026-11-27 文件树写操作：新增 `src/shared/file-ops.ts`、`src/main/file-path.ts`、`src/main/files.ts`、`test/file-ops.test.ts`；文件/文件夹右键与标题栏 `⋯` 支持新建文件/文件夹、重命名、移到回收站、在资源管理器显示、复制路径。名称校验拒绝空、`.`/`..`、路径分隔符、Windows 保留名、`.git`、尾随点/空格；根内路径用 realpath 校验，根目录不能重命名/删除；删除走 `shell.trashItem`。真机临时目录验证：新建 `hello.txt`、`docs`、`docs/inside.txt`、重命名 `hello2.txt`、复制路径（剪贴板为完整路径）、删除到回收站；根菜单不显示重命名/删除，越界/根删除/保留名都被拒。`npm run check` 全过（46 tests，build main 90.84 kB / preload 6.16 kB / renderer 864.60 kB / CSS 50.27 kB）；测试目录与临时 workspace 已清理，应用已重启到 `D:\project`。

- 2026-11-27 Git 弹窗样式回归：`npm run check` 全过（typecheck、52 tests、build main 90.25 kB / preload 6.15 kB / renderer 890.64 kB / CSS 64.73 kB）；插件 `node --check`（index/client/source-control/merge-file/artifacts）、`test/find.mjs`、`test/smoke.mjs` 全过；`npm run doctor` 通过。真实 HMR 下打开弹窗核对尺寸、行对齐与焦点，1100×700 窄窗无横向滚动。
- 2026-11-27 单实例验证：dev 下第二次启动 399–472ms 退出，Electron 窗口始终 1 个；把首个窗口最小化后再启动，窗口被恢复（`IsIconic` 为 false）。用 `node_modules\electron\dist\portable.flag` 模拟便携副本：便携实例正常建窗并落盘 `dist\data`，第二个便携实例 442ms 退出；移除 flag 后以开发模式启动被便携实例挡住 394ms；`CloseMainWindow` 可优雅关闭。`npm run check` 全过（52 tests，build main 90.60 kB / preload 6.15 kB / renderer 890.64 kB / CSS 64.73 kB），`npm run doctor` 通过。直接 `Start-Process electron.exe` 测试前须清空 `ELECTRON_RUN_AS_NODE`（否则当 Node 跑，报 `app.isPackaged` undefined）。

## 已知限制

- 右侧首次使用需要登录；登录态独立，不与桌面版 DSH 共用。
- 本地单机应用，没有安装包；主进程信任渲染层传入的路径（`openPath`/`gitCommit`），只适合本机可信代码。
- 聊天联动是单向的：左栏选目录会切右侧会话；在右侧手动新建/切换会话不会反推左栏，需要手动在顶部下拉/打开文件夹。
- 生产依赖的 DSH 传递漏洞已用根 `package.json` 的 `overrides` 压到 0（`undici` 8.12.2、`@modelcontextprotocol/client` 2.3.0、`fflate` 0.8.3）；DSH 升级时需重新评估这些 override。
- `npm install` 可能出现 `EBADENGINE`（DSH 要求 Node >=24.9、构建 Node 为 22）；只要 `doctor` 找到运行时 Node 24 即可。
- 环境管理 P1 只检测/选择/注入，不下载安装工具链；`mvnw` 目前只展示，启动命令仍是插件的 `mvn` 探测结果。
- 默认环境/项目覆盖 UI 目前只暴露 JDK/Maven/本地仓库；Node/Git 只检测并注入，不做 per-project 选择。
- 工作区根目录若是容器（例如 `D:\project`），本身没有启动命令，必须先用中间预览的 `+ 新应用` 选可运行子目录（或从已运行实例自动补 tab）。
- 文件树单击普通文件在中间主区域预览（文本/图片）；文本可在预览页内编辑并保存（原生 textarea、Ctrl+S、未保存标记、冲突确认），PDF/Office/视频/二进制仍用默认程序打开；编辑不做自动保存、版本历史或协同。
- Git 弹窗里的提交/推送/拉取直接执行：提交走 `/git/source-control` 的 `commit`，推送/拉取走 `/git/action`；不再预填 DSH。「获取」也走后端 fetch。没有系统 Git 时按钮不可用。
- Git 不随应用/便携版打包；没有系统 Git 时提交/推送/拉取不可用，安装卡只提供安装入口和 DSH 安装提示，不静默下载或自动提权。安装后若 PATH 未刷新，工作台靠常见路径检测兜底，仍建议重启一次。
- 工作台提供 Maven 构建、Clean 和 Install，部署由用户手动执行。
- 布局只保存在本机 localStorage，不跨机器/账号同步；清除应用数据（便携版 `data\` 或桌面版 userData）会恢复默认。多个 Windows 用户共用同一个便携目录的 `data\` 时，布局也会共用；默认便携分发是一人一份目录。
- 服务器区内容超出分到的高度时在面板内滚动；布局比例保存的是比例值，不保存像素。
- SSH/SFTP 目前只有文件浏览/上传/新建/删除、终端和服务器管理，没有端口转发、远程编辑、断点续传或自动部署；文件与终端始终并排，右栏 420px 时两侧各约 200px，需要更宽终端时拖宽右栏；host key 采用首次信任（TOFU），服务器重装/换 key 后需要重新确认。
- 右侧 DSH 的侧栏、标题栏、view tab 条和浮层展开按钮通过 DSH DOM 选择器隐藏；DSH 升级改了 DOM 就会恢复显示。工作台/轨迹在聊天区不再有入口，只能从左栏工作台进入；右侧也没有新建会话/历史会话入口。
- 顶部系统状态只做监控，不做磁盘清理/进程列表；Windows 磁盘枚举依赖 PowerShell，卷标不显示（避免控制台编码乱码），失败时只显示当前盘。
- 「DSH设置」靠 DSH 侧栏账号菜单和设置页驱动（不自动切 tab）；DSH 改菜单结构/文案后按钮可能点不到设置，需要适配。配置本身仍由 DSH 管理。
- iframe 预览受目标站点 `X-Frame-Options/CSP` 限制；前端 dev server 通常可用，后端项目看日志。
- H5 的 DPR 是设备档案信息，不是真实 `devicePixelRatio` 模拟；安全区是参考线，不会改变页面的 `env(safe-area-inset-*)`。手机访问要求项目 dev server 监听局域网（如 Vite `--host 0.0.0.0`），否则二维码地址仍打不开。
- 单实例锁按默认 userData（`%APPDATA%\Person Workbench`）判定：同一 Windows 用户下开发版与所有便携副本互斥，不能为了并行调试再开第二份；不同 Windows 用户/机器不受影响。便携版数据仍在 exe 同级 `data\`，锁文件不在那里。
- 截图每块显示器一个覆盖窗，未支持跨屏拖选；多显示器/混合 DPI 未实测（当前机器为 2560×1440、缩放 100%）。主窗不隐藏，截图画面包含工作台自己；覆盖层靠 `setContentProtection(true)` 从系统截屏排除，不靠隐藏主窗。
- 全局截图快捷键被占用时，主窗内按同一组合键会兜底触发；焦点在右侧 DSH webview 时没有截图兜底（该通道只转发「打开设置」）。截图不支持 OCR、长截图、钉在桌面、JPG 或剪贴板历史。
- 快捷键配置只存本机 userData，不跨机器同步；「打开设置」在 webview 内依赖主进程 `before-input-event` 转发，DSH 改 webview 输入行为后可能失效。
- 主进程热重启会重启 DSH 引擎（几秒），不会丢登录态。
- 未做安装包；`@deepseek-ai/dsh` 若打进 asar，spawn 需要 asarUnpack，当前只覆盖开发运行。
- 还没有场景标签、worker 控制室、审批/产物面板。
- 设计工作台 v1 只做画布/多屏/设备框/点选/变量/简版版本；素材库只读浏览图片/字体并复制路径/插入引用；导出是当前屏（或首屏）渲染出的 PNG 整页长图，没有设备外框、多屏合成图、SVG/PDF，也没有导出时自动插入对话；整页截图靠加高窗口实现，`position: fixed` 元素只会出现在首屏位置。原型连线只按 HTML 源码里的 `a[href]`/`data-href`/`data-to`/`onclick` 解析，运行时 JS 生成的跳转不认；画布连线是按卡片边缘画的概览曲线，不跟随页面内按钮位置；演示只处理站内页面跳转。没有上传/删除、扫码手机预览、预览里直接改源文件；设计稿是 HTML 视觉源，转 React/Vue 仍由 DSH 按稿实现；`design_open` 已由 qwen-token-plan 路由真机验证；设计服务器和版本快照只在宿主内存，DSH 重启后重建；设计 tab 复用项目会话，旧设计专用会话保留但不自动迁移；`design.assets` 已是只读浏览。
- 记忆页现在是本地项目记忆 v7：按项目根目录 hash 分文件，支持规则/决策/坑/进度/笔记的存储、分类、关键词搜索、证据/来源/状态/有效期，以及「从开发会话提炼」→候选编辑/审核→同主题替代。项目级「自动提炼」默认关闭；打开后每轮对话结束最多每 2 分钟生成一次候选，默认仍需人工接受。再打开「自动写入」后，自动提炼的候选会直接成为 active 记忆（保留会话证据、标记为模型推断/未确认）；无证据、重复和同主题冲突会跳过，不自动替代旧结论；手动提炼始终进入候选审核。注入通过插件 `agent/pre-step` 按项目 cwd 最长前缀匹配，不会跨项目：首轮最多 5 条/1500 字，同一会话后续只补与当前问题相关的未注入增量，最多 3 条/800 字；同一会话按 id/文本去重，无命中不注入。`GET /memory/trace` 只保留最近 20 条内存 trace，DSH 重启清空；核对完整注入仍依赖会话 transcript。语义检索不是 embedding：页面「语义」和注入前的查询扩展依赖当前 DSH 模型，模型不可用/超时退化为字面检索；页面语义搜索会额外调用一次小模型，注入仅对 ≥5 条记忆的项目调用。没有跨项目聚合，也不会读写 `~/.dsh/memory-keeper`。提炼会把该会话文本发给当前 DSH 模型，调用失败或模型不可用不会写入任何内容；服务端不做保留。单项目最多 500 条、单条 8000 字、待审候选最多 50 条；删除 userData 会丢活动和项目记忆，项目改名/移动后会视为新项目。工作台会话中心只列宿主 `sessionQuery` 能读到的会话，列表最多 80 条；归档是本机显示偏好，不删除 DSH 会话；绿点只覆盖当前 dev/design/memory 映射会话，历史里的旧会话完成不会点亮。
- Hindsight 应用侧已移除（页面、设置、IPC、类型、测试），工作台不再要求 API Token 或 bank 配置；DSH 桌面 profile 里此前手工安装的 Hindsight 插件与本工作台无关，不影响记忆页。
- 项目记忆保存前用版本比对避免静默覆盖，但不是文件锁；并发写仍以最后一次原子替换为准。
- 首次进入记忆 tab 才创建对应的壳内 workspace 与 DSH 会话；设计 tab 复用项目会话，不再创建独立设计 workspace。切换过程中再次点击可能再次请求建会话（`workbenchSeqRef` 只保证旧请求不抢占界面，未做 in-flight 去重）。

## 已完成的待办

- 移除内置部署目标、「部署」「跳过构建」「上次部署」及插件的部署、发布和远端回滚路由。构建产物快照、Maven 构建、Git 和手动 SSH/SFTP 继续可用。

- 文件树已移除启动、停止及项目命令入口。项目卡片统一提供运行、构建和命令配置。「配置项目」可为当前工作区里的目录手动配置命令。

## 待优化

[中间面板、项目卡片、文件预览、截图、设计页和项目记忆的审计待办](optimization-backlog.md)

## 待实现

后续版本见[产品需求](product-requirements.md)与[版本交付计划](delivery-plan.md)。各模块和原型专项方案见[文档导航](README.md)。

- 项目卡片内容实时化：目前只有运行状态和运行中实际端口是实时的；图标、扫描到的端口、启动命令仍是扫描快照，改配置后需点「重新扫描」，改 favicon 后需重启。目标：监听项目配置文件并防抖、只重扫受影响项目、图标缓存按文件 mtime 失效；不要全量扫描，避免卡片闪动和选中状态丢失。属于中等改动，后续再做。
- 任务管理器显示 Electron 图标和名称：启动后任务管理器仍显示 electron.exe / Electron；排查 exe 版本信息、AppUserModelId、窗口图标和打包配置，目标改成 Person Workbench 的名称和图标。

- 产品更名（暂定）：候选 **Atelora** / **Atelis**，都是造词；保留 Atelier 的影子，但尚未确认外国人能否识别为 Atelier 变种，也尚未查商标、域名、GitHub 组织名和 npm scope。透明备用名：Atelier Works / Atelier House。当前产品名仍为 person-workbench，未执行重命名。

## 下一步

1. 设计工作台后续：素材上传/删除、扫码手机预览、在预览里直接改源文件；素材只读浏览、导出、原型连线已落地。
2. 设计信号的可审计切换：记录 `design_open`/关键词触发的会话与时间；能力清单/当前状态注入 DSH 的受控 `workbench.open` 仍未做。
3. 项目记忆下一步：真正的本地 embedding/混合检索、注入审计与候选质量评估；仍不做自动替代和跨项目共享。
4. P2 工具链安装：JDK/Maven 下载、校验、解压到用户选择的位置；mvnw 自动切换。
5. 环境绑定到命名环境的前端入口（数据模型已留）。
6. 场景 JSON + 顶栏页签。
7. 接 worker 的任务/审批/产物入口。
