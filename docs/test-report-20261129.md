# person-workbench 测试执行报告

- 日期：2026-11-29
- 版本：`7c85394 feat: extend project memory with candidate editing, semantic search and auto-write`
- 测试类型：首轮全量执行（自动化 + 核心人工链路 + 关键性能基线）
- 对应用例：[full-test-cases.md](<D:/project/person-workbench/docs/full-test-cases.md>)
- 测试目录：`D:\pw-e2e-20261129`
- 证据目录：`D:\pw-e2e-20261129\evidence`

## 1. 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows，主机分辨率 2560×1440；应用窗口约 1424×861 |
| Node | v22.23.2 |
| Electron | 43（项目依赖） |
| DSH 运行时 | Node 24.21；引擎端口 3180 |
| Git | 本机 Git，临时仓库 `pw-e2e` 身份 |
| 构建 | main 186.63 kB / preload 10.21 kB / renderer JS 1,380.01 kB / CSS 103.10 kB |
| 测试项目 | `D:\pw-e2e-20261129\demo-app`（执行后已删除） |

## 2. 结果概览

| 结果 | 数量 | 说明 |
| --- | --- | --- |
| 通过 | 7 | 自动化、文件创建、服务启动与停止、Git 提交、DSH 对话、手工记忆 |
| 部分通过 | 12 | 安装/启动、原生目录选择、文件编辑、Git 远程/截图、性能首轮基线等 |
| 未执行 | 21 | 需要干净 Windows 用户、原生 UI 人工操作、2 小时 soak 或更高风险场景 |
| 阻塞缺陷 | 0 | 本轮未发现阻断主链路的问题 |

> 这是首轮执行，不等于 40 个用例全部验收完成。未执行的用例需要按文档继续跑，尤其是干净安装、首次登录、原生“打开文件夹”和 2 小时 soak。

## 3. 自动化基线（REG-01）

命令：

```powershell
npm run check
npm run doctor
```

结果：**通过**

- `npm run check`：115 tests、115 pass、0 fail；typecheck、build 全过。
- `npm run doctor`：Node、Electron、DSH、插件链接、profile、引擎记录全部 `[ok]`。
- 插件：`node --check index.js`、`test/find.mjs`、`test/smoke.mjs` 全部通过。
- 日志：`D:\pw-e2e-20261129\evidence\check.log`、`doctor.log`、`plugin-nodecheck.log`。

## 4. 已执行用例结果

| 用例 | 结果 | 实际结果与证据 |
| --- | --- | --- |
| INS-01 环境检查 | 通过 | Node v22.23.2、npm 可用；Git 临时仓库初始化/提交/推送成功，说明 Windows Git 链路可用 |
| INS-02 干净安装/构建/启动 | 部分通过 | `npm run check`、`npm run doctor` 通过；**未执行干净 `npm ci`**，沿用现有 node_modules |
| INS-03 首次登录 | 未执行 | 使用已有 DSH 登录态，没有清空 profile；不应为了测试破坏真实登录 |
| INS-04 单实例/VBS | 部分通过 | 通过 `启动.vbs` 完成一次 warm start；未重复双击验证第二实例，未做最小化恢复 |
| PRJ-01 新建目录并选中 | 部分通过 | 资源管理器创建 `demo-app`；应用根目录切到该目录，文件树/发布/渲染层跟随；**原生文件夹选择器未自动化**，通过应用根状态完成同等选择 |
| PRJ-02 工作区切换 | 未执行 | 未在测试中来回切换两个项目并重启验证 |
| DEV-01 新建文件/文件夹 | 通过 | 应用 UI 创建 `package.json`、`src`；文件真实落盘，文件树显示 `package.json`/`src`。`server.js` 经菜单创建在根目录（菜单未区分选中目录，记录为交互观察） |
| DEV-02 预览/高亮/编辑保存 | 部分通过 | `server.js` 预览、行号、语法高亮正常；编辑保存后磁盘从 213 B 变为 220 B，内容包含 `E2E EDITED`；未执行未保存切换/外部冲突 |
| DEV-03 启动服务/预览/停止 | 通过 | `npm run dev` 启动，日志显示 `listening on http://127.0.0.1:4310`；iframe `src=http://127.0.0.1:4310/`；停止后 4310 释放。另发现：服务不打印端口时应用无法自动识别预览地址，补日志后正常 |
| DEV-04 H5 | 未执行 | 未切换 H5/设备尺寸 |
| DEV-05 端口占用 | 未执行 | 未占用 4310 制造启动失败 |
| GIT-01 初始化/检测/remote | 部分通过 | `git init` + 本地 bare remote 经 shell 配置；应用识别 `origin`、`master`、未跟踪文件；未测试 UI 非法地址校验 |
| GIT-02 暂存/提交/历史 | 通过 | Git UI `git-all` 暂存 4 个文件，diff 可见；提交 `b999458 feat: e2e demo app`；工作区干净，历史显示 HEAD -> master |
| GIT-03 amend | 未执行 | 未做 amend/刷新保持选中 |
| GIT-04 推送/拉取 | 部分通过 | UI 推送成功，`origin/master` 与本地同为 `b999458`；未测试拉取和鉴权失败 |
| GIT-05 冲突合并 | 未执行 | 未制造真实冲突 |
| DSH-01 对话/发送/完成 | 通过 | 发送「只回复：E2E OK」，3 秒完成，回复为 `E2E OK` |
| DSH-02 过程面板 | 未执行 | 未展开工具/改动卡片 |
| MEM-01 手工记忆 | 通过 | 记忆页添加 1 条笔记 + 主题，搜索 `pnpm` 命中；删除后项目记忆 0、列表回到空态 |
| MEM-02 候选审核 | 未执行 | 本轮未重新提炼/编辑候选 |
| MEM-03 语义搜索/注入 | 未执行 | 本轮未构造 5 条以上记忆 |
| MEM-04 自动提炼/写入 | 未执行 | 功能已由上一轮真机验证和单测覆盖，本轮未重复跑 |
| SCR-01 截图 | 部分通过 | `Alt+Shift+A` 能拉起截图覆盖层（CDP 出现 `?shot=1` target），通过 API 关闭；未执行标注/复制/保存 |
| SCR-02 右键/双击 | 未执行 | 未在本轮重复验证 |
| UI-01 设置/快捷键 | 未执行 | 未打开设置修改快捷键 |
| UI-02 分栏持久化 | 未执行 | 未拖拽/重启验证 |
| UI-03 三 tab 恢复 | 未执行 | 未切设计/记忆后刷新 |
| SYS-01 系统状态/VBS | 部分通过 | 通过 `启动.vbs` 启动成功；系统状态详情未展开 |
| EDGE-01 路径安全 | 未执行 | 未做越界/`.git`/二进制文件 |
| EDGE-02 断网/恢复 | 未执行 | 未断开模型/网络 |
| REG-01 自动化 | 通过 | 115 tests、doctor、插件检查全过 |

## 5. 性能基线结果

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| PERF-01 冷/热启动 | 部分通过 | 通过 `启动.vbs` warm start 到 DSH 3180 可连接：**16.06 s**（包含每次 `npm start` 的构建）；冷启动/3 次中位数未做 |
| PERF-02 首屏卡顿 | 部分通过 | 切记忆/设计/开发、打开设置各动作均完成；`PerformanceObserver('longtask')` 未记录到 >50 ms 的 long task；打开项目本身未在观测窗口内单独计时 |
| PERF-03 大文件 | 部分通过 | 4000 行 / 118.9 KB 预览 **161 ms**；4000 行 / 488.3 KB 预览 **229 ms**；可滚动，无崩溃；未测编辑/保存 |
| PERF-04 长会话 | 未执行 | 需要 100+ 轮/400 条时间线，本轮未构造 |
| PERF-05 万级文件树 | 未执行 | 未生成 1 万文件 |
| PERF-06 大 diff/历史 | 未执行 | 仅小而全新的仓库提交 |
| PERF-07 500 条记忆 | 通过 | 500 active + 10 候选 / 50 主题；热身后 200.05fps、p95 5.1ms、0 帧 >22ms（RTX 5060 独显 / 200Hz）；集显与窄屏未测 |
| PERF-08 截图冷/热 | 部分通过 | 快捷键成功拉起覆盖层，关闭成功；未测缓存帧/新帧耗时和多显示器 |
| PERF-09 soak | 未执行 | 2 小时 soak 不在本轮时间范围 |

### 5.1 后续原生抓屏 helper 验证（2026-11-29）

- 单屏 2560×1440：helper 抓屏约 **248ms**，首帧显示 **22ms**（不含用户按键分发）；窗口枚举结果晚约 **376ms** 再更新高亮。
- 移除 helper 后回退 `desktopCapturer`：抓屏约 **853ms**，缓存帧先显示，功能未中断。
- 抓到的 overlay 截图包含当前桌面和 Person Workbench，不是黑帧。
- 未验证：混合 DPI 多显示器、受保护内容、HDR。

## 6. 发现与判断

### 6.1 观察项

1. **服务端口识别依赖输出**：测试 Node 服务最初没有打印监听地址时，状态可显示 running，但预览 iframe 未出现；补 `listening on http://127.0.0.1:4310` 后正常。建议在“启动失败/无 URL”时给用户明确提示，而不是只显示运行中。
2. **文件菜单的“新建文件”默认落在根目录**：选中 `src` 后从顶部 `⋯` 新建文件仍创建在根目录；这不一定是缺陷，但应在测试报告中记录，后续可确认是否要跟随选中目录。
3. **VBS 启动耗时包含构建**：warm start 16.06 s 中约 2 s 是 Vite 构建；性能基线应拆成“进程启动”和“应用可交互”，否则会把构建时间算进启动体验。
4. **截图 Esc 未在自动发送按键中关闭**：通过 API 能关闭覆盖层；本次没有证明 Esc 本身失效，标记为自动化未覆盖，不作为产品缺陷。

### 6.2 阻塞缺陷

本轮 **0 个阻塞缺陷**。未执行项不能视为通过。

## 7. 清理状态

- `D:\pw-e2e-20261129\demo-app`：已删除。
- `D:\pw-e2e-20261129\demo-remote.git`：已删除。
- 测试项目记忆文件：已删除。
- 测试截图/发送脚本：已清理。
- 应用已切回 `D:\project`，开发 tab，干净 DSH 会话。
- 证据日志保留在 `D:\pw-e2e-20261129\evidence`，供本轮报告核对。

## 8. 下一轮建议

1. 在全新 Windows 用户/干净 profile 跑 INS-01～INS-03，不破坏现有登录态。
2. 用原生目录选择器人工跑 PRJ-01/PRJ-02，记录选择器实际交互。
3. 补 DEV-02 未保存/外部冲突、DEV-05 端口占用。
4. 补 MEM-02/03/04、SCR-01/02、UI-01～03、EDGE-01/02。
5. 安排 2 小时 PERF-09 soak；先用同机基线记录，再设回归阈值。
6. 服务无端口日志时增加“未识别到预览地址”的可见提示（需产品确认后再改代码）。

## 9. 增量复测（2026-11-29 17:10，审计第 1–3 项后）

第 3、4 节的数字保持 11:48 首轮快照，不重跑、不改写；以下是之后代码的增量证据。

- 代码：`b71f476`（Host 白名单、打开历史会话切 tab、插件/原生测试并入 check）。
- `npm run check`：125 tests / 125 pass / 0 fail；typecheck 0；build main 192.89 kB / preload 10.48 kB / renderer JS 1,396.33 kB / CSS 108.29 kB。
- `npm run test:native`：Windows 实抓 320×240，返回 `pngBytes: 6827`。
- 新增自动化：`host-guard.test.mjs`（放行 `127.0.0.1`/`localhost`/`::1`，拒绝外部域名、仿冒前缀、端口不符、缺 Host，以及 `ALLOW_REMOTE=1` 旁路）、`find.mjs`、`port-claim.test.mjs`、`session-status.test.mjs` 已进入 `npm run check`。
- 未执行：会话中心跨工作台真机点击、UI-03、第 4 节其余人工用例；Host 校验只在本机测试服务器上验证，运行中的 3180 引擎仍是旧插件代码，需重启 DSH 后才生效。
- 结论：自动化门禁从 115 增到 125，本轮修复有单测/协议冒烟覆盖；会话切 tab 的 GUI 链路仍按第 8 节待补。

## 10. 审计第 5 项安全收尾（2026-11-29 17:22）

- 代码（本轮未提交前）：渲染层 CSP、`settings.json` 原子写、`devwb:openPath` 限工作区、删除未使用的 `env:open-path`。
- `npm run check`：127 tests / 127 pass / 0 fail；typecheck 0；test:native 返回 `pngBytes: 6827`；build main 193.38 kB / preload 10.42 kB / renderer JS 1,396.36 kB / CSS 108.29 kB。
- 新增 `test/open-path.test.ts` 2 条：工作区内普通文件放行；工作区外、`..`、目录、不存在、相对路径、空根目录均拒绝。
- CSP：构建产物为生产策略；Electron 直接加载 `out/renderer/index.html`，标题和脚本执行正常，无 CSP 拦截日志。探针没有 preload，页面 DOM 未渲染，属于协议级验证，不是完整界面回归。
- `settings.json`：改为临时文件 + rename；未做崩溃/断电注入测试。
- 当时未解决（已在第 11 节修复）：`npm audit --omit=dev` 仍 75 个（74 moderate、1 high，DSH 传递依赖）；ESLint/CI 未引入；便携版 native helper 按用户要求排除。

## 11. 依赖漏洞修复（2026-11-29 17:40）

- 根因：`@deepseek-ai/dsh@0.2.2-rc.5` 发布的依赖树自带 `undici@8.11.2`、`@modelcontextprotocol/client@2.2.0`、`fflate@0.8.2`；`dsh-dev-workbench` 插件不在依赖树中，不是插件开发造成的。
- 修复：`package.json` 增加 `overrides`（DSH 子树 `undici` 8.12.2、`fflate` 0.8.3；`@modelcontextprotocol/client` 2.3.0），未升级 DSH。
- 验证：`npm audit --omit=dev` 0 漏洞；`npm run check` 127/127、test:native pngBytes 6827、build 体积不变；`npm run doctor` 通过；隔离 DSH 引擎页面 200；应用内重启真实引擎（pid 19228）后页面 200、插件 `/state` 200、`/sessions` 70 条、伪造 Host 返回 403。
- 已验证：最小 stdio MCP probe 完成真实握手（initialize / tools/list / tools/call，返回 `tools=[echo]`、`echo:hello`），确认 `@modelcontextprotocol/client` 2.3.0 的协议链路可用。
- 未验证：真实第三方 MCP 服务端、HTTP+OAuth 传输；DSH 升级后 override 的兼容性。

## 12. 记忆星图（2026-11-29 17:56）

- 新增 `src/renderer/src/memory-graph.ts`（纯函数固定投影）与 `MemoryGraph3D.tsx`（懒加载 `three@0.187.0`），`MemoryPane` 增加「列表 / 星图」切换。
- `test/memory-graph.test.ts` 10 条：空图、同主题成团且坐标稳定、时间高度、同时间铺开、supersedes 边、候选前缀/空心、删除排除与历史透明度、>20 主题合并、每节点≤4 边、状态字段稳定。
- `npm run check`：137 tests / 137 pass / 0 fail；typecheck 0；test:native 返回 `pngBytes: 6827`；build main 193.38 kB / preload 10.42 kB / renderer JS 1,421.22 kB / CSS 113.53 kB；three chunk 1,707.21 kB 只在星图懒加载。
- 真机：CDP 重载主窗口，临时在 `D:\project` 造 9 条记忆（构建/发布/测试三主题 + 1 条无主题），星图 canvas 968×418、footer 9/9、4 个簇标签；悬停出「进度…」标签，点击出详情卡（决策/主题/正文/日期/证据/修订），「编辑」切回列表并定位；临时记忆已软删除，项目记忆回到 0。
- 修复：首版 `running` 初始 true 使 `start()` 直接返回、rAF 未启动（画布全黑）；主题改为等角铺开、相机距离 `extent×1.7`、节点半径 0.07–0.17。
- 未验证：WebGL2 不可用回退、390 窄屏、真实候选数据、长时间运行；500 条压测见第 13 节。
- 截图：`.shots/memory-graph-4.png`、`.shots/memory-graph-detail.png`。

## 13. 记忆星图 500 节点压测与视觉修复（2026-11-29 18:15）

- 造数：`D:\project` 临时 500 条 active + 10 条候选、50 主题、跨 120 天；原文件备份为同目录 `.fps-backup`，测后恢复（11 条均为软删除、active 0）。
- 首轮：冷启 187.95fps（2 帧 >33ms，max 545ms），10 秒热身后 **199.56fps**、p50 5.0 / p95 5.1 / p99 5.2 / max 10.1ms、0 帧 >22ms；布局 `buildMemoryGraph` 为 510 节点 / 542 边 / 20 簇，平均 1.02ms / p95 1.65ms / max 1.97ms。
- 缺陷：310 个合并主题节点叠成白色光柱；20 个簇标签在顶部互相重叠。
- 修复：>40 成员簇按原始 topic 分子环铺开；合并簇 >60 不画 topic 骨干线，并跳过触及它的 evidence/supersedes 线；>80 节点簇降低 size/alpha；标签贪心避让。
- 复测：10 秒 **200.05fps**、p50 5.0 / p95 5.1 / p99 5.2 / max 5.2ms、0 帧 >22ms；16 个标签可见 / 4 个隐藏且无重叠；「其他」约 200px 云团、无连线。截图 `.shots/memory-graph-500-fixed.png`。
- 环境：1440×900、canvas 968×418、DPR 1、ANGLE D3D11、RTX 5060 Laptop（独显）、约 200Hz。未测集显、390 窄屏和长时间 soak。
- 回归：`test/memory-graph.test.ts` 11 条；`npm run check` 138 tests、typecheck、test:native 320×240、build main 193.38 / preload 10.42 / renderer 1,422.50 / CSS 113.53 kB。

## 14. 记忆星图加高、聚焦与自动滚动（2026-11-29 21:06）

- `styles.css`：`.memory-graph-shell` 420→560px（窄屏 360→420），簇标签可点击/可聚焦。
- `MemoryGraph3D.tsx`：新增 `focusCluster(key)` 与 520ms ease-out 相机/目标插值；簇标签 click/Enter/Space、双击节点触发聚焦，双击空白或「重置视角」复位。
- `MemoryPane.tsx`：进入星图自动把 `.memory-body` 只补画布底部超出的距离，240ms/900ms 各一次；不依赖异步 `graph`，避免数据到达时取消滚动。
- 真机（1424×861）：scrollTop 0→141、画布 bottom 861；点「验收甲」后标签 214→279、另一簇隐藏，双击空白恢复 214/297；canvas 968×558。
- `npm run check`：138 tests / 138 pass / 0 fail；typecheck 0；test:native 320×240 `pngBytes: 12424`；build main 193.38 kB / preload 10.42 kB / renderer JS 1,425.46 kB / CSS 114.08 kB。
- 未验证：390 窄屏聚焦、WebGL2 回退、触控板手势。
- 截图：`.shots/memory-graph-tall.png`、`.shots/memory-graph-focus.png`。
## 15. 开发工作台日志跟随与无预览项目（2026-11-29 23:35）

- 问题：启动后日志停在顶部，不显示最新输出；没有预览地址的项目启动后仍被切到「预览」，只看到空白。
- 日志：`DevWorkbenchPane.tsx` 用 `logsStickRef` + `onScroll` 记录是否在底部（24px 容差），新日志到达时仅在底部自动 `scrollTop=scrollHeight`；切项目/切回日志页重置跟随。
- 预览：新增 `previewKnownFor(path)`，只认 `server.url`、`detected.port`、可运行目标 `port`；未知时先停在日志页，Host 报出 URL 后自动切预览；手动点「日志」取消自动切换。
- 真机：`pw-log-test` 启动后保持在日志页，3549/4433 字符时距底部 0；手动滚到顶部后新日志继续增长、`scrollTop` 保持 0；回到底部恢复跟随。`pw-preview-test` 启动时日志页，打印 `http://localhost:4602/` 后自动切预览；启动中点「日志」不再跳。`tradeBeacon/frontend` 已知 5173，打开/启动直接进预览。
- 回归：`npm run check` 138/138、typecheck 0、test:native 320×240 `pngBytes 12761`、build main 193.38 kB / preload 10.42 kB / renderer 1,427.68 kB / CSS 114.08 kB。
- 已清理临时项目/workspace/tab/脚本；截图 `.shots/startup-preview-autoswitch.png`。
- 未验证：日志始终不打印 URL 的项目、`detected.port` 误判、最小化窗口下的滚动事件。

## 16. 左栏目录树与端口探测（2026-11-30 11:30）

- 问题：左栏目录树少了部分顶层目录（用户以为应用没出现在左侧）；Web/H5 项目改了端口文件后，启动仍提示旧端口被占用。
- 目录树根因：`readTree` 的 400 节点预算被前面的子目录提前消耗，后面的顶层目录整块消失。`D:\project` 实际 17 个目录，修复前 `/tree` 只返回 14 个（缺 `water_app`、`water_service`、`yongnian-app-frontend-new`）。
- 目录树修复：顶层固定先取 40 条，子目录按剩余顶层目录均分预算；超过 40 条时最后一行带 `more`。
- 端口根因：`portHint` 只匹配字面量 `port: 5173`；`yurun-zc-admin` 的配置是 `port: Number(env.VITE_APP_PORT)`，于是回退默认 5173，用户改 `.env.development` 不生效。
- 端口修复：读取 `.env*`，解析数字/`Number(env.X)`/`process.env.X`；优先 `server`/`devServer` 块；补充 `manifest.json` 和 npm 脚本 `--port`；解析不到时返回 0，交给启动日志认领，不猜默认端口。
- 自动化：新增 `plugins/dsh-dev-workbench/test/tree-port.test.mjs` 6 条（顶层完整性、超 40 条 more、env 表达式、server 优先、无法解析返回 0、脚本/manifest 端口）。
- 真实链路：重启 DSH 后 `/tree?path=D:\project` 返回 17 条；临时项目 `.env` 端口 5188→5189 后 `/inspect` 立即返回 5189；`yurun-zc-admin` 解析出 5173。
- 回归：`npm run check` 144/144、typecheck 0、test:native 320×240 `pngBytes 6748`、build main 190.78 kB / preload 10.72 kB / renderer 1,428.22 kB / CSS 114.22 kB。
- 未验证：端口写在自定义 JS/远程配置里的项目；40 条以上的顶层目录在界面上的“…”展示。

## 17. 左栏目录树兄弟项被截断（2026-11-30 14:20）

- 问题：用户在工作台创建 `测试.txt` 后，左栏 `dy` 下只看到 `ai-company`、`docs`，`scripts`、`测试.txt`、docx/pdf、`README.md` 都不显示。
- 根因：第 16 节的修复只保证顶层目录不被挤掉；`readTree.walk` 在目录内部仍是“边展开子目录边扣预算”，`ai-company`/`docs` 先消耗完 `dy` 的 20 个名额，后面的同级文件与目录整块消失。
- 修复：`walk` 改成两阶段——先列出本层所有直接子项并各扣一个名额，再把剩余预算按目录均分展开子项；兄弟项优先于孙辈。
- 自动化：`tree-port.test.mjs` 新增第 7 条（21 个顶层目录 + `dy` 下两个 12 文件的大目录 + `scripts`/`测试.txt`/`文档`/`README.md`），断言 `dy` 的所有直接子项都存在。
- 真实链路：重启 DSH 后 `/tree?path=D:\project&depth=3` 的 `dy` 子项完整；运行中的左栏点刷新并展开 `dy`，7 个直接子项全部可见（截图 `.shots/tree-fixed.png`）。
- 回归：`npm run check` 158/158、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 205.11 kB / preload 11.52 kB / renderer 1,432.60 kB / CSS 114.22 kB。
- 仍未验证：树在外部编辑保存后自动增量刷新（`tree-watch` 接线完成、单测通过，但需重启 Electron 主进程才能真实跑通）。

## 18. 运行日志着色与单目录刷新保留孙辈（2026-11-30 14:40）

- 需求：运行日志里错误显示红色、警告和成功有区分。
- 实现：`src/shared/log-line.ts` 按行分类（error/warn/success），堆栈行 `at ...`、`... N more`、`Caused by:` 单独判为 error；`DevWorkbenchPane` 逐行渲染 `<span className="log-line log-error">` 等，`styles.css` 用 `#b42318`/`#9a6700`/`#1a7f4b`；不使用 HTML 注入。
- 真机：临时项目输出 `WARN deprecated option`、`[ERROR] Failed to bind`、两行栈帧、`BUILD SUCCESS`、`VITE v8.2.0 ready in 583 ms`。结果 WARN 黄、ERROR+栈帧红、BUILD SUCCESS/VITE ready 绿，普通日志保持正文色；截图 `.shots/log-colors.png`。
- 同时修复：`depth=1` 的目录刷新条目没有 `children`，合并时被误判为空目录并清掉孙辈，监听事件后目录看起来被清空。`mergeTreeEntries` 改为缺省 children 保留旧子项，只有显式空数组才清空；新增第 10 条 tree-merge 测试。真机在展开的 `dy` 下外部新建/删除 `实时测试.txt`，约 1 秒内出现/消失。
- 自动化：新增 `test/log-line.test.ts` 4 条，加入 `npm run check`。
- 回归：`npm run check` 163/163、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 205.11 kB / preload 11.52 kB / renderer 1,433.62 kB / CSS 114.36 kB。
- 未验证：Maven/Vite 自带 ANSI 颜色没有保留（入口仍 stripAnsi），只按纯文本关键词着色；颜色规则是启发式，可能漏标或把含“失败”字样的普通提示标红。

## 19. 独立预览窗口（2026-11-30 15:06）

- 需求：原 iframe 预览没有独立调试目标，DevTools 看不了 console/断点，H5 只是 CSS 缩放手机框。
- 实现：新增 `src/shared/preview.ts` 与 `src/main/preview-window.ts`；预览改为独立 BrowserWindow，无 preload、`sandbox`/`contextIsolation` 开启、只加载回环 http(s)，站外链接交系统浏览器；F12 / Ctrl+Shift+I 打开独立 DevTools；H5 通过 `webContents.enableDeviceEmulation` 设真实逻辑视口、DPR 和触摸。渲染层删除 iframe 与 H5 手机框，改为预览启动卡片；IPC 为 `preview:*`，状态走 `preview:state`。
- 稳定性：修复 Electron 43 在未启用模拟的窗口上调用 `disableDeviceEmulation()` 导致主进程退出的问题（`emulationOn` 标志）；URL 跟随只在窗口仍显示上一版项目地址时生效，避免劫持手动打开的调试页；`close()` 同步返回 `open:false`。
- 真机：H5 `393×852 / DPR 3`、Web `1280×860 / DPR 1`；H5↔Web 连续切换 3 轮不崩；DevTools 出现独立 target；关闭后窗口 target 消失、状态 `open:false`。
- 回归：`npm run check` 167/167、typecheck 0、test:native 320×240 `pngBytes 7984`、build main 214.21 kB / preload 12.29 kB / renderer 1,433.33 kB / CSS 115.65 kB。
- 未验证：390 窄屏、设备旋转、多预览窗口；外部浏览器入口只做了代码路径，未点真实链接。

## 20. 文件树深层按需展开（2026-11-30 15:30）

- 问题：用户反馈 `water_service → yshop-admin` 之后继续点 `src` 不展开。实测初始树到第 3 层，`src` 的 `children` 是 `[]`，前端 `toggleDir` 见 `children !== undefined` 就认为已加载，只翻箭头不发请求。
- 根因：`readTree.walk` 在深度边界返回 `[]` 并赋给节点，把“还没读”写成了“读了但为空”。
- 修复：后端只在 `left > 2` 时递归并赋 `children`，边界留 `undefined`；前端 `toggleDir(entry)` 展开时若 `children === undefined`，请求 `/tree?path=…&depth=1` 并用 `replaceTreeDir` 合入，`loadingDirsRef` 防同一目录重复请求，失败给提示。
- 自动化：`tree-port.test.mjs` 新增“深度边界目录不带空 children，展开时可以继续补读”；`npm run check` 168/168、typecheck 0、test:native 320×240 `pngBytes 7967`、build main 214.21 kB / preload 12.29 kB / renderer 1,433.99 kB / CSS 115.65 kB。
- 真机：`water_service → yshop-admin → src → main → java → co → yixiang` 逐层展开，最终打开 `AppRun.java`，路径与 2,546 字符正文正常显示；截图 `.shots/tree-deep-expand.png`。
- 未验证：键盘展开、单层超过 40 项时“更多”的完整交互；每层首次展开多一次 IPC 延迟。

## 21. 目录树项目启动图标与多文件预览 tab（2026-11-30 16:45）

- 需求：不再用「+ 新应用」下拉找项目；在目录树识别到的项目行尾直接显示启动图标，右键可运行/停止/配置；文件预览支持多 tab 与右键关闭其他。
- 识别：新增 HBuilderX 工程判定（manifest.json + pages.json + App.vue 且无 @dcloudio 依赖），`detectAt` 返回 `hbuilderx` 且 `runnable=false`；`collectProjects` 同时收集可运行与 HBuilderX 工程，`/scan` 返回 `projects` 供树行补图标。
- 树行：灰 ▶ 未启动、绿 ■ 运行中、琥珀 ◌ 启动中；HBuilderX 灰 ▶ 打开启动配置。右键任意目录可配置启动命令，已识别项目可启动/停止。移除「+ 新应用」。
- 多 tab：`FileTab[] + activeFilePath`，每 tab 独立 preview/loading/error/seq 与编辑草稿；脏点、关闭确认、关闭其他/关闭右侧/全部关闭；根目录切换清空。
- 启动配置：启动命令与端口经 `/workspace add+update` 持久化；端口只作启动提示，不修改项目脚本。
- 自动化：`tree-port.test.mjs` 新增 HBuilderX 用例；`npm run check` 169/169、typecheck 0、test:native 320×240 `pngBytes 8040`、build main 214.21 kB / preload 12.29 kB / renderer 1,450.15 kB / CSS 116.53 kB。
- 真机：`D:\project` 17 个顶层；`water_app` 打开「启动配置 · yshopmall_uni」；futures-lab/person-workbench/water_service/yongnian-app-frontend-new 显示启动图标；临时 `pw-icon-test` 保存命令后图标启动/停止通过；README.md 与 dy\测试.txt 双 tab、脏点与关闭其他验证。截图 `.shots/tree-run-icons.png`。
- 未验证/限制：HBuilderX 不自动生成 H5 启动命令；每层仍最多 40 项；文件 tab 不跨重启保留；端口配置不改变脚本实际监听端口。

## 22. 微信小程序识别与包管理器回退（2026-11-30 17:16）

- 需求：water_app 这类微信小程序不能当 Web/H5 预览；双锁文件项目不能固定选 pnpm，坏掉的包管理器 shim 要能回退。
- 包管理器：`choosePackageManager(pkg, locks)` 先 `packageManager`，再锁文件 mtime 最新者，兜底 npm；`resolvePackageManager` 对非 npm 执行 `--version`（4s），失败回退 npm；`detectAt`、`ecosystemOf`、`publishHints` 统一用最终 manager。
- 小程序：`readJsonLoose` 容忍 manifest.json 注释/尾逗号；含 `mp-weixin` 且无可用 H5 dev 脚本 → `kind='miniprogram'`、`framework='mp-weixin'`、`runnable=false`、`miniprogram=true`；`collectProjects` 收录并随 `/scan.projects` 返回。
- 前端：树行 `▣`；点击小程序设 activePath、开实例 tab，有构建命令直接构建，否则开「构建配置」（只有构建命令）；工具栏隐藏预览/Web/H5/热更新/启动，只留「构建小程序」；显示 `微信小程序 · mp-weixin`、构建命令与产物提示；树右键「构建小程序 / 配置构建命令…」。
- 自动化：`tree-port.test.mjs` 12/12（packageManager 优先、最新锁、空锁兜底、不可执行回退、带注释 manifest 的小程序识别）；`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 17158`、build main 214.21 kB / preload 12.29 kB / renderer 1,454.87 kB / CSS 116.65 kB。
- 真机：`/inspect?path=D:\project\water_app` 返回 `kind=miniprogram/framework=mp-weixin/runnable=false`；树行 `▣`，工具栏只剩「构建小程序」禁用态（无构建命令），tabs 只有日志。
- 端到端：临时 `D:\project\pw-mini-test`（带注释 manifest、无 build 脚本）点 `▣` 打开「构建配置 · pw-mini-test」，保存 `node build.mjs` 后按钮启用；点击后 job success，output 含 `mini build ok`，产物 `unpackage/dist/build/mp-weixin/app.json` 生成；测试后临时项目与 workspace 记录已删除。
- 未验证/限制：未自动发现/打开微信开发者工具；390 窄屏未复测；`--version` 不校验版本兼容；小程序构建仍会先跑 `npm install`（autoInstall 默认开）。

## 23. 预览改为主窗口内嵌 webview（2026-11-30 17:48）

- 需求：独立预览窗口不美观、挡住工作台，改回主窗口内嵌小浏览器，同时保留 DevTools 与 H5 设备视口。
- 主进程：`will-attach-webview` 只对 `person-workbench-preview` partition 放行回环 http(s)；`did-attach-webview` 的 `will-navigate` 只允许回环，站外 http(s) 交给系统浏览器；新增 `preview:set-embedded-device`，校验 guest 属于当前窗口，调用 `enableDeviceEmulation`，并只在真正开过模拟时 disable（Electron 43 未开过模拟时 disable 会退出主进程）。
- 渲染层：删除独立窗口 launcher 与自动打开；`EmbeddedPreview` 用 `<webview>` 嵌在预览面板，`dom-ready` 后取 `getWebContentsId()`；H5 按设备逻辑尺寸渲染，外层 ResizeObserver 缩放；工具条提供刷新预览、DevTools、浏览器。
- 自动化：`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 7476`、build main 216.77 kB / preload 12.43 kB / renderer 1,455.70 kB / CSS 117.88 kB。
- 真机：tradeBeacon frontend（localhost:5173）Web 预览 576×609；切 H5 后 guest `innerWidth=393 / innerHeight=852 / DPR=3`；Web↔H5 连续 3 轮无崩溃；DevTools 出现独立 `devtools://` target；截图 `.shots/embedded-preview-final.png`、`.shots/embedded-h5.png`。
- 未验证/限制：390 窄屏、旋转、触屏手势未复测；DevTools 仍是独立窗口；旧 `preview-window.ts` 仍保留但 UI 不再调用。

## 24. 内嵌预览只显示顶部 150px 修复（2026-11-30 18:38）

- 现象：内嵌预览元素本身 576×609，但 guest 页面 `innerHeight` 只有 150，页面只显示顶部。
- 根因一：`.dev-preview-webview { display:block }` 覆盖了 webview shadow DOM 的 `:host { display:flex }`，内部 iframe 的 `flex:1 1 auto` 没有高度来源，退回默认 150px。
- 根因二：首次挂载时预览区还没量到尺寸，guest 按 150px 创建；之后只改 CSS 高度，guest 视口不跟随。
- 修复：`EmbeddedPreview` 接收 `width/height` 并内联到 `<webview style>`；Web 模式等 `previewStage` 量到非零尺寸后再挂载，H5 传设备逻辑宽高；CSS 改回 `display:flex`。
- 验证：1440×900 下 webview 576×609、guest `innerHeight=609`；窗口缩到 1280×820 后 webview 576×529、guest `innerHeight=529`；H5 仍 393×852/DPR 3；截图 `.shots/preview-height-fixed.png`。
- 回归：`npm run check` 172/172、typecheck 0、test:native 320×240 `pngBytes 13710`、build main 216.77 kB / preload 12.43 kB / renderer 1,456.30 kB / CSS 118.14 kB。
- 未验证/限制：窗口最小化或被遮挡时 ResizeObserver/rAF 暂停，预览尺寸要等窗口重新可见后才更新。

## 25. 审计 P0：插件拆分、探测缓存并发与预览死路径清理（2026-11-30 19:15）

- 结构：插件拆成 `index.js`（路由/服务/活动）+ `lib/shared.js`（通用工具、`mapLimit`、`stripAnsi`）+ `lib/detect.js`（包管理器/框架/端口/小程序识别）+ `lib/tree.js`（目录树/文件搜索）；`index.js` 从约 5,200 行 / 230 KB 降到约 4,045 行 / 179 KB，旧导入路径通过 re-export 保持兼容。
- 性能：`managerRuns` 加模块级缓存（成功 5 分钟、失败 30 秒）；`collectProjects` 与 `Workbench.snapshot()` 最多 4 路并发且保序。实测 `/state` 冷 40ms / 热 8ms、`/scan` 冷 204ms / 热 184ms、`/tree` 14ms；审计前分别为 440/67ms、218/222ms、9ms。
- 预览：删除独立 BrowserWindow 管理器与 open/close/reload/devtools/setDevice/getState/onState，只保留内嵌 webview 的 `set-embedded-device` 与 `external`；删除 `test/preview.test.ts`。
- 回归修复：拆分漏搬 `stripAnsi`/`ANSI_PATTERN`，项目第一条日志触发 `ReferenceError` 并杀死 DSH 宿主；已放回 `lib/shared.js` 并新增 `test/shared.test.mjs`（2 条）。前台 DSH + 应用引擎均实测启动 `tradeBeacon/frontend`，服务 running、日志 34 行、宿主存活，停止后 5173 释放。
- 自动化：`npm run check` 170/170、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 207.97 kB / preload 11.74 kB / renderer 1,456.30 kB / CSS 118.14 kB。
- 未做：P1 拆 `DevWorkbenchPane`/样式/共享类型；P2 ESLint/CI/测试文件自动发现；`readTree` 仍为同步预算模型。

## 26. 审计 P1（第一批）：渲染层辅助模块、TreeRow、EmbeddedPreview 与样式拆分（2026-11-30 19:35）

- 结构：`DevWorkbenchPane.tsx` 3,349→2,953 行；抽出 `src/renderer/src/lib/dev-workbench-ui.ts`（存储键、路径/会话/格式化辅助、`FileTab` 等 UI 类型）、`src/renderer/src/components/TreeRow.tsx`、`src/renderer/src/components/EmbeddedPreview.tsx`；配置弹窗仍在面板内。
- 样式：`styles.css` 按原顺序拆成 `styles/base.css`（597 行）、`styles/workbench.css`（871 行）、`styles/app.css`（3,249 行），入口只剩三条 `@import`；构建后 CSS 118.13 kB，与拆分前同量级。
- 自动化：`npm run check` 170/170、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 207.97 kB / preload 11.74 kB / renderer 1,456.46 kB / CSS 118.13 kB。
- 真机：重载 9334 主窗口后 17 个顶层目录正常；点 `dy` 行数 17→24；启动 `tradeBeacon/frontend` 后内嵌 webview 正常显示首页；H5 guest `innerWidth=393 / innerHeight=852 / DPR=3`，DevTools 可用。
- 限制：面板仍有约 3 千行；App/顶栏、配置弹窗、会话中心未拆；`app.css` 仍约 3.2 千行；本轮没有新增自动化用例（纯结构重排）。

## 27. 审计 P2（第一批）：测试发现、ESLint、CI 与错误日志（2026-11-30 19:45）

- 测试发现：新增 `scripts/run-tests.mjs`，自动扫描 `test/*.test.ts|*.test.mjs` 与 `plugins/dsh-dev-workbench/test/*.test.mjs` + `find.mjs`；`npm test` 不再硬编码文件列表，当前 31 个文件 / 171 tests。
- 门禁：新增 `eslint.config.mjs`（ESLint 9 + typescript-eslint + react-hooks）与 `npm run lint`、`npm run ci`；`npm run ci` 退出码 0，lint 0 errors / 0 warnings、typecheck 0、171/171 tests、test:native 320×240 `pngBytes 7476`、build main 208.33 kB / preload 11.74 kB / renderer 1,456.46 kB / CSS 118.13 kB。
- CI：`.github/workflows/ci.yml` 在 windows-latest/Node 22 上跑 `npm ci`、lint、typecheck、test、build；显式不跑 `test:native`（runner 无交互桌面）。
- 缺陷：lint 抓到 P0 拆分漏搬的三个运行时错误——`publishHints` 未导入、`eventText`/`cleanSummary` 无定义、`FILE_PREVIEW_BYTES` 未导入；修复后重启 DSH 实测 `/sessions` 77 条会话、14 条非空摘要，`publishHints` 与 `FILE_PREVIEW_BYTES=524288` 运行正常。
- 错误日志：新增 `src/main/log.ts` 的 `logMainError(scope, error)`，接到 settings 读取与活动读写兜底 catch；只记录 scope 与堆栈，不写参数/凭据。
- 未验证：GitHub Actions 尚未真实触发；`test:native` 仍只能本地跑；P1 剩余面板拆分未继续。

## 28. 审计 P1（第二批）：配置弹窗与顶栏组件化（2026-11-30 19:55）

- 结构：新增 `components/ProjectConfigDialog.tsx`（表单渲染，保存/校验仍由面板负责）与 `components/TopBar.tsx`（展示状态 + 动作回调）；`App.tsx` 1,218→1,127 行，`DevWorkbenchPane.tsx` 2,953→2,762 行。
- 验证：`npm run ci` 退出码 0（lint 0、typecheck 0、171/171 tests、test:native 320×240 `pngBytes 7511`、build renderer 1,457.14 kB）；重载后顶栏按钮、会话/新建会话、目录树 17 行正常；`water_app` 构建配置弹窗只有「构建命令」，Esc 关闭；截图 `.shots/p1b-topbar.png`。
- 未验证：390 窄屏、窗口切换后的顶栏布局；配置弹窗的保存失败分支本轮未重测。

## 29. 审计 P1（第三批）：文件预览区组件化（2026-11-30 20:10）

- 结构：新增 `components/FileTabs.tsx`（应用预览 tab、文件 tab、脏点、右键菜单、关闭）与 `components/FilePreview.tsx`（文件头、加载/错误、编辑器、高亮、图片、不可预览）；面板保留读取、保存、脏确认调度。`DevWorkbenchPane.tsx` 2,762→2,637 行。
- 验证：`npm run ci` 退出码 0（lint 0、typecheck 0、171/171 tests、test:native 320×240 `pngBytes 7511`、build main 208.33 kB / preload 11.74 kB / renderer 1,457.02 kB / CSS 118.13 kB）。
- 真机：`dy` 展开后打开 `测试.txt`，tab、文件头（名称/相对路径/0 B/编辑/默认程序打开）、编辑器、脏点、保存可用、取消退出、右键四项菜单、关闭后 tab 数 0 均正常。
- 未验证：图片/二进制/4000 行大文件路径、保存冲突分支、多 tab 脏文件关闭确认。

## 30. 审计 P1（第四批）：发布/服务器面板组件化（2026-11-30 20:36）

- 结构：新增 `components/PublishPanel.tsx`（发布/服务器 tab、Git、发布目标、构建/跳过构建、上次部署）；`DevWorkbenchPane.tsx` 2,636→2,580 行，删除原 `createPortal` 发布区块与 `SshPanel` 导入。
- 验证：typecheck、lint 0、build renderer 1,456.82 kB；真机 `water_app` 发布区显示「发布 / water_app / Git / 未配置发布目标 / 构建 / 跳过构建」，服务器 tab 显示「还没有服务器」，切回发布正常，无 console 异常。
- 未验证：SSH 连接/上传、部署目标真实执行、发布区窄屏布局。

## 31. 审计 P1（第五批）：文件/树右键菜单合并（2026-11-30 20:44）

- 结构：新增 `components/ContextMenu.tsx`，导出 `FileTabMenu` 与 `FileContextMenu`；面板把两段菜单 JSX 换成 `actions` 回传，`DevWorkbenchPane.tsx` 2,580→2,437 行。
- 验证：`npm run ci` 退出码 0（lint 0、typecheck 0、171/171 tests、test:native `pngBytes 7511`、build renderer 1,455.98 kB）。
- 真机：目录右键 8 项（新建文件/新建文件夹/配置启动命令/重命名/删除/资源管理器/复制路径/刷新），tab 右键 4 项，「全部关闭」后 tab 数 0，无 console 异常。
- 未验证：菜单里的启动/停止、构建小程序、重命名/删除真实执行；菜单在窄屏下的定位。

## 32. 审计 P1（第六批）：预览状态收敛到 hook（2026-11-30 20:55）

- 新增 `src/renderer/src/hooks/useWorkbenchPreview.ts`：`previewModes/deviceModes`（localStorage）、`previewGuestId/previewError/previewStage`、`previewWebviewRef/previewStageRef`、`previewMode/h5Device/h5PreviewScale/h5Frame*`、设备模拟 effect、ResizeObserver、`refreshPreview/openPreviewDevtools`。
- `DevWorkbenchPane.tsx` 2,437→2,349 行；删除旧 state/effect/callback 与 8 个 import。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build main 208.33 kB / preload 11.74 kB / renderer 1,456.71 kB / CSS 118.13 kB。
- 真机：`tradeBeacon/frontend` 运行中，选中 tab 后内嵌 webview 出现；H5 guest `innerWidth=393 / innerHeight=852 / DPR=3`；切回 Web 正常；停止服务后 5173 释放。
- 未验证：390 窄屏、非默认机型切换、窗口缩放后 H5 缩放重算。

## 33. 审计 P1（第七批）：目录树收敛到 hook（2026-11-30 21:03）

- 新增 `src/renderer/src/hooks/useWorkbenchTree.ts`：tree/treeError/expanded/selected、loadingDirsRef、watchTree 订阅、refreshTree（merge）、refreshTreeDirs（串行 per-dir）、loadDir（单层）、resetTree。
- `DevWorkbenchPane.tsx` 2,349→2,290 行；`toggleDir` 留在面板做展开 + `loadDir` + `/inspect` 项目探测。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,457.57 kB。
- 真机：`dy` 展开出 ai-company/docs/scripts/测试.txt/README.md；外部新建 `dy\实时测试2.txt` 约 1.8s 内出现在树中，删除后消失。
- 未验证：深层目录连续展开、监听大量文件变化时的防抖/合并压力。

## 34. 审计 P1（第八批）：文件 tab 收敛到 hook（2026-11-30 21:12）

- 新增 `src/renderer/src/hooks/useWorkbenchFiles.ts`：fileTabs/activeFilePath/tabMenu、派生预览字段、discardFileEdit、previewFile（seq）、closeFileTab(s)、openExternalFile、start/cancel/save。
- `DevWorkbenchPane.tsx` 2,290→2,064 行；Ctrl+S、rootRequest 拦截、tab 展示保留在面板。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,458.87 kB。
- 真机：`dy → 测试.txt` 打开 tab，编辑出 textarea；输入后点「退出编辑」弹「文件有未保存的修改，确定放弃吗？」，确认后关闭编辑态。
- 未重测：保存成功、磁盘版本冲突覆盖、批量关闭确认。

## 35. 审计 P1（第九批）：日志流收敛到 hook（2026-11-30 21:18）

- 新增 `src/renderer/src/hooks/useWorkbenchLogs.ts`：logsByPath、logsRef、logsStickRef、onLogsScroll、resetFollow、refreshLogs、clearLogs；保留 /logs generation+cursor 增量、100ms 合并、停止后保留最后一份。
- `DevWorkbenchPane.tsx` 2,064→1,988 行；SSE connected/logs 改调 refreshLogs。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,459.46 kB。
- 真机：启动 tradeBeacon/frontend，日志页 33 行、Vite ready 文案正常；点「清空」后清空；停止服务后日志保留。
- 未验证：超过一屏的跟随/翻页、长时间运行日志量增长。

## 36. 审计 P1（第十批）：状态刷新收敛到 hook（2026-11-30 21:24）

- 新增 `src/renderer/src/hooks/useWorkbenchState.ts`：snapshot/scan、refreshState、scheduleStateRefresh（120ms）、/events 订阅（state/server/builds/jobs/deploys；logs/connected 走 refreshLogsRef）。
- `DevWorkbenchPane.tsx` 1,988→1,948 行；根目录加载与启停动作暂留面板。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,459.96 kB。
- 真机：重载后 17 个顶层目录、4 个项目图标；外部启动 tradeBeacon/frontend 后 tab 显示「运行中」，停止后恢复。
- 未验证：高并发状态事件下的合并行为、SSE 断线重连补拉。

## 37. 审计 P1（第十一批）：项目派生视图收敛到 hook（2026-11-30 21:34）

- 新增 `src/renderer/src/hooks/useWorkbenchProjects.ts`：rootProject/activeProject/targetOptions/activeTarget/server/serverForPath/projectByPath/projectForPath/serverStatusForPath/activeEntry/isMiniprogram/activeBuildCommand/targets/running/starting。
- `DevWorkbenchPane.tsx` 1,948→1,877 行；启停/构建/部署/配置保存动作仍在面板。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,460.60 kB。
- 真机：重载后 17 个顶层目录、5 个项目图标；外部启动 tradeBeacon/frontend 后 tab 显示「运行中」。
- 未验证：项目动作（启动/停止/构建/部署/配置保存）在下一批 hook 后需重测。

## 38. 审计 P1（第十二批）：项目动作收敛到 hook（2026-11-30 21:42）

- 新增 `src/renderer/src/hooks/useWorkbenchActions.ts`：busy、projectConfig/projectSaving、runAction、startTarget/stopProject、buildProjectAt/buildProject、deployProject、openProjectConfig、launchProject、saveProjectConfig。
- `DevWorkbenchPane.tsx` 1,877→1,751 行；root/activePath/openPaths 选择、Ctrl+S、JSX 仍在面板。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,461.83 kB。
- 真机：点「启动」→ tab「运行中」+ 预览出现；点「停止」→「未运行」、预览消失、5173 释放；water_app 图标打开「构建配置」弹窗，Esc 关闭。
- 未验证：保存配置、构建、部署成功路径。

## 39. 审计 P1（第十三批）：工作区选择收敛到 hook（2026-11-30 21:52）

- 新增 `src/renderer/src/hooks/useWorkbenchWorkspace.ts`：root/recentRoots/activePath/openPaths、TABS_KEY/ACTIVE_KEY 持久化、openPathsRef、addTab/closeTab。
- `DevWorkbenchPane.tsx` 1,751→1,716 行；根目录加载与 rootRequest 拦截仍在面板。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.44 kB。
- 真机：重载恢复上次 active tab、17 个顶层目录；切到 tradeBeacon/frontend 后刷新仍保持该 tab。
- 未验证：切换根目录后的默认 active tab 选择、rootRequest 跨项目切换。

## 40. 审计 P1（第十四批）：预览/日志正文组件化（2026-11-30 21:58）

- 新增 `src/renderer/src/components/WorkbenchPreviewBody.tsx`：H5 手机框/Web 预览、guest 尺寸、带色日志、空态与小程序提示。
- `DevWorkbenchPane.tsx` 1,716→1,670 行；webview 生命周期仍在 `useWorkbenchPreview`。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.62 kB。
- 真机：启动 tradeBeacon/frontend 后预览出现；切「日志」看到 33 行；停止正常。
- 未验证：H5 切换、预览错误态、日志空态。

## 41. 审计 P1（第十五批）：文件搜索收敛到 hook（2026-11-30 22:02）

- 新增 `src/renderer/src/hooks/useWorkbenchSearch.ts`：query/results/searching、220ms 防抖、根目录/端口变化取消。
- `DevWorkbenchPane.tsx` 1,670→1,639 行（Measure-Object 计数）。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,462.84 kB。
- 真机：搜索 `README` 返回 40 条 `.tree-result`。
- 未验证：无结果/搜索失败的提示路径。

## 42. 审计 P1（第十六批）：工作台顶栏组件化（2026-11-30 22:08）

- 新增 `src/renderer/src/components/WorkbenchHead.tsx`：标题、工作区下拉、打开文件夹/刷新/环境按钮；切根确认留在面板 `changeRoot`。
- `DevWorkbenchPane.tsx` 1,639→1,616 行。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.20 kB。
- 真机：10 个工作区选项、17 个目录，环境弹窗可打开。
- 未验证：环境弹窗 Esc/遮罩关闭。

## 43. 审计 P1（第十七批）：左栏组件化（2026-11-30 22:13）

- 新增 `src/renderer/src/components/WorkbenchSidebar.tsx`：搜索框/搜索结果/目录树容器/⋯ 菜单入口/发布 slot；菜单与读取动作仍由面板提供。
- `DevWorkbenchPane.tsx` 1,616→1,577 行。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.69 kB。
- 真机：17 个顶层目录、dy 展开出测试.txt、发布区与搜索框正常。
- 未验证：右键/⋯ 菜单项点击、发布面板内部交互。

## 44. 审计 P1（第十八批）：合并过细组件（2026-11-30 22:12）

- 撤回 `WorkbenchHead` 与 `FileTabs`，标记并回面板；`WorkbenchPreviewBody` 保留（约 110 行）。
- 组件文件 11→9：ContextMenu/EmbeddedPreview/FilePreview/ProjectConfigDialog/PublishPanel/TopBar/TreeRow/WorkbenchPreviewBody/WorkbenchSidebar。
- `DevWorkbenchPane.tsx` 1,577→1,636 行（行数回升，文件数/中转 props 减少）。
- 新约定：复用两处以上或单文件超过约 120 行才拆；同一屏区域不按 50 行切。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build renderer 1,463.21 kB。
- 真机：顶栏 10 个工作区、17 个目录、测试.txt 打开出 tab。
- 未验证：文件 tab 右键菜单、关闭脏 tab（本轮未点）。

## 45. 审计 P1（第十九批）：CSS 拆分与插件 HTTP 层（2026-11-30 22:24）

- `app.css` 3,249 行拆成 preview/env/ssh/settings/session/memory/preview-launcher 七个片段，`app.css` 只留按原顺序的 `@import`。
- 插件新增 `lib/http.js`（sendJson/sendError/readBody/isLoopback/isAllowedHost/readJsonBody），`index.js` 3,822→3,742 行。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0、build CSS 118.14 kB；插件 tree-port/host-guard/session-status/reliability/memory/find 全过；重启 DSH 后 /state、/tree 200。
- 真机：17 个目录、会话中心 720×201、记忆页可进入。
- 未完成：`handleRequest` 路由与会话/记忆 helper 仍在 index；下一步整体移到 `lib/api.js` 再按路由拆。

## 46. 审计 P1（第二十批）：插件记忆 API 下沉（2026-11-30 22:32）

- 新增 `lib/memory-api.js`（446 行）：记忆常量/语义/注入/候选/纯函数；`index.js` 3,742→3,323 行。
- `clip`、`TEXT_PREVIEW` 移到 `lib/shared.js`；修复拆分后缺失的 `str`/`clip`/`isAbsolute` 导入。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 tree-port/host-guard/session-status/reliability/memory(18)/find 全过。
- 重启 DSH：`/state` 200、`/sessions` 200、`/memory/trace` 200。
- 未完成：`handleRequest` 路由 switch 仍在 index，约 800 行；下一步整体移到 `lib/router.js` 再按路由拆。

## 47. 审计 P1（第二十一批）：插件路由下沉（2026-11-30 22:40）

- 新增 `lib/router.js`（805 行）：`handleRequest` 与路由分支；9 个 index 本地 helper 通过 deps 注入。
- `index.js` 3,323→2,547 行（本轮累计 3,822→2,547）。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0；tree-port/host-guard/session-status/reliability/memory(18)/find 全过；重启 DSH 后 /state、/sessions、/tree、/scan、/memory/trace 200，/server start/stop 200。
- 未完成：router.js 仍是一个 805 行文件，下一步按 /server、/memory、/sessions、/git 分组拆 `lib/routes/*.js`。

## 48. 审计 P1（第二十二批）：路由按功能分组（2026-11-30 23:05）

- 新增 `lib/routes/server.js`（运行/构建/部署/产物/发布/通知）、`memory.js`（上下文/搜索/提炼）、`sessions.js`（建会话/切目录）、`git.js`（源码管理/远端/推送拉取）、`workspace.js`（工作区增删改与 active）。
- `lib/router.js` 从 805 行降到 576 行，只保留 HTTP 闸门、GET 只读接口、参数读取与分发。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 6 组测试全过；重启 DSH 后 /state、/sessions、/tree、/scan、/memory/trace 200；/server start/stop 200。

## 49. 审计 P1（第二十三批）：只读文件路由下沉（2026-11-30 23:15）

- 新增 `lib/routes/files.js`（122 行）：/scan、/inspect、/tree、/find、/file、/fs，按“文件/目录”功能归组，不按 GET/POST 分。
- `lib/router.js` 576→465 行；与既有 server/memory/sessions/git/workspace 路由模块并列。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0；插件 6 组测试全过；重启 DSH 后 /state、/sessions、/scan、/tree、/file、/fs、/memory/trace 全 200，/server start/stop 200。

## 50. 审计 P1（第二十四批）：index.js 后端按域拆分（2026-11-30 23:40）

- `index.js` 2,547→419 行：常量/纯函数移入 `lib/workbench/common.js`（57 个导出）；`Workbench` 的 61 个方法拆成 `lib/workbench/server.js`（14）、`events.js`（18）、`build.js`（13），以 mixin 方式 `Object.assign` 回原型。
- 方法清单与拆分前逐一比对：61/61，无缺失/多余。拆完停止后端结构重构。
- 修完漏导入后：`npm run lint` 0 problems、`npm run ci` 171/171、typecheck 0、test:native 320×240 `pngBytes 7511`、build main 208.33 kB / preload 11.74 kB / renderer 1,463.21 kB / CSS 118.14 kB。
- 重启 DSH 后实测：/state 200（17 项目 / 17 server 记录）、/sessions 200（78 条）、/tree 20,132 B、/scan 7,796 B；`/server start` 启动 tradeBeacon/frontend 后 running，/logs 5 行，`/server stop` 返回 stopped，DSH 宿主未退出（appendLog/stripAnsi 路径正常）。

## 51. 修复只读文件路由双重响应（2026-12-01 10:43）

- 现象：左侧文件树、目录选择、文件预览报 `devwb:request fetch failed`。
- 根因：`lib/routes/files.js` 的 `return sendJson(...)` 返回 `undefined`，`router.js` 的 `if (await handleFilesReadRoute(...)) return` 判假后继续走到 405 `sendError`；响应头已发出，第二次 `writeHead` 报 `ERR_HTTP_HEADERS_SENT`，gzip 中间件下连接被销毁。
- 修法：`if ((await handleFilesReadRoute(...)) || res.headersSent) return`，并加注释。
- 验证：`npm run ci` 171/171、lint 0、typecheck 0；临时 DSH 上 `/tree`、`/scan`、`/file` 带 `Accept-Encoding: gzip` 全部 200（修复前 Empty reply），identity 正常。

## 52. 扩大文件预览类型（2026-12-01 11:30）

- `.env` 家族、无点 `env`/`env.example`、常见点文件与配置扩展名加入文本预览。
- 未知扩展名改为「小于 512 KB 且不在二进制名单内则按文本试读」，主进程 NUL 检查兜底；zip/字体/媒体/可执行/PDF 等仍拒绝。
- 新增单测覆盖 `.env.development`、`dockerignore`、未知扩展名、woff2/zip/exe；`npm test` 172/172、lint 0、`npm run ci` 通过。
- 真实文件 `D:\project\yongnian-app-frontend-new\.env.development`（578 B）经验证返回 text、editable。
- 生效条件：主进程代码，需重启应用；仅刷新页面不生效。

## 53. 文件预览改为内容嗅探与面板三视图（2026-12-01 12:05）

- 需求：能否预览不再由扩展名/大小在打开前判死；主进程按内容嗅探，面板决定文本/十六进制/图片。
- 新增 `src/main/file-sniff.ts`（magic/BOM/NUL/UTF-8/GBK）、`src/main/text-index.ts`（行偏移 + 窗口解码）；`readPreview` 改为 text/image/binary，新增 `files:read-text`、`files:read-hex`。
- 渲染层：`FilePreview` 三视图；`LargeTextPreview` 虚拟列表；`HexPreview` 分页；`FileTab` 增加 `view`，小文本编辑/版本冲突路径保持原样。
- 验证数据：50MB / 437,833 行中文 txt 冷打开到首行 128ms（主进程 read 79ms），行窗口 1ms；50MB 十六进制首屏 4KB 正常；PNG 图片、NUL 二进制、`.env`、未知扩展名文本、GBK 文本均打开成功；GBK 标记为只读。
- 自动化：新增 `test/file-sniff.test.ts` 7 条、`test/text-index.test.ts` 7 条；`npm run ci` 182/182、lint 0、typecheck 0、test:native 320×240 `pngBytes 7476`、build main 216.62 kB / preload 12.00 kB / renderer 1,473.97 kB / CSS 120.47 kB。
- 未验证：真实 50MB 滚动全程内存曲线、UTF-16 大文件、超过 10MB 图片、390 窄屏。
- 截图：`.shots/preview-large-text.png`、`.shots/preview-binary-hex.png`。

## 54. 会话中心按项目分组与分页（2026-12-01 14:40）

- 需求：会话历史已有项目分类但视觉上看不出分组，全部混在一起；增加按项目分类显示和分页。
- 开发会话按 `cwd` 分组，组头显示项目名、会话数、路径，sticky；分页按项目整组切，避免同一项目被拆页；单项目超过 10 条时独占一页。
- 设计/记忆没有项目分组，按 10 条一页；搜索/归档/切工作台回第 1 页，翻页后列表滚回顶部。
- 验证：开发页 61 条 / 4 页；第 1 页 `project 40` 条，第 2 页 `demo-app`、`pw-edit-test`、`pw-files-test`、`frontend` 共 9 条；设计页 1 条不显示分页。
- `npm run ci`：189/189 tests、lint 0、typecheck 0、build renderer 1,476.79 kB。
- 截图：`.shots/session-grouped.png`。

## 55. 会话中心改为双栏树形 + 固定 10 条分页（2026-12-01 15:00）

- 需求：按工作台区分组、像 DSH 工作区一样用树形显示；同时修正上一版“单个项目 40 条独占一页”导致一页 40 行的问题。
- 左侧树：工作台节点 → 开发项目子节点（名称/会话数/路径）；设计/记忆为单节点；默认选中当前工作台和当前项目。
- 右侧列表：只显示选中项；搜索过滤同步到树计数；当前分类无命中时自动跳到第一个有结果的项目/工作台；无匹配显示空态。
- 分页：每页最多 10 条，页内按项目重新分组，组头显示项目总会话数；设计/记忆按 10 条一页。
- 拆分：`lib/session-center-model.ts`（6 条单测覆盖过滤、分组、树、选择、分页）、`lib/session-archive.ts`、`components/SessionTree.tsx`、`components/SessionList.tsx`；`SessionCenter.tsx` 只做编排。
- 真机：1440×861 弹窗 938×678、树 237px；默认项目 40 条 / 4 页、10 行/页；开发全部 61 条 / 7 页；设计 1 条无分页；搜索 `frontend` 自动切到 frontend（5 条），无结果词显示空态；翻页后列表 `scrollTop=0`；点会话后弹窗关闭。
- `npm test`：195/195；`npm run ci` 通过；lint 0、typecheck 0；build renderer 1,485.12 kB / CSS 124.89 kB。
- 截图：`.shots/session-tree-1440.png`。
