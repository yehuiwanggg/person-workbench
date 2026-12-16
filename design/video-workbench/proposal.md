# 视频制作工作台 · 方案与原型

> 日期：2026-12-15 · 状态：方案 / 原型（未进入实现）
> 配套材料：`design/video-workbench/research.md`（业界调研，约 68KB）、`design/video-workbench/architecture-notes.md`（本仓库架构与集成点，528 行）、`design/video-workbench-prototype/`（可点击原型，4 屏）
> 原型预览：用浏览器打开 `design/video-workbench-prototype/01-workflow.html`，按底栏链接或顶部标签在 01–04 屏之间切换。

---

## 0. 一页结论

1. **行业主线是「工作流 → 批量镜头 → 时间线成片」，成熟产品都是混合形态**：节点画布（Runway Workflows、ComfyUI、可灵画布、Flora/Krea）、模板/脚本一键成片（剪映、Pictory、InVideo、Fliki）、文本驱动剪辑（Descript、剪映智能剪口播）、分镜先行 + 时间线（LTX Studio、即梦/可灵分镜）并存；**没有一家把纯节点画布当唯一主界面**。
2. **「分镜 / 镜头表」才是视频生产的核心对象**，不是节点，也不是时间线。主线固定为：脚本 → 分镜表（镜号/景别/运镜/画面/台词/时长/参考图/模型/状态）→ 逐镜生成 → 挑 Take → 时间线合成。
3. **推荐形态**：左侧原生工作台做「**分镜表为主 + 轻量时间线成片 + 轻量工作流图（可复用模板）**」，右侧 DSH Agent 负责脚本、分镜、提示词、参数建议、批量编排与故障诊断。**Agent 负责「想与调度」，工作台负责「看、改、管、出」**。
4. **MVP 不做自由节点画布、不做完整 NLE**：先打通「一句话 → 分镜 → 逐镜生成 → 预览 → 导出 MP4」的闭环；基础本地/云模型接入先做，自由画布、角色一致性、复杂多模型路由后置。
5. **成本是一等公民**：按秒 × 分辨率 × 模型计费，12 镜 × 5 秒 × 重试 2 次很容易从 ¥10 变 ¥100；提交前预估、预算上限、草稿→高清、实际成本回传必须从第一天就有。
6. **模型层同时接入本地与云端**（ComfyUI/Ollama 本地执行器 + 可灵/即梦/豆包等云模型），不能绑死单一模型或单一来源：做 Provider 适配层 + 模型能力矩阵 + 路由策略；默认「本地优先、云端降级」，云模型按量计费、提交前提示素材上传。
7. **架构边界**：执行引擎放**主进程持久化任务队列**（与 UI/DSH 生命周期解耦，支持取消/重试/重启恢复）；DSH Agent 只通过插件 `video_*` 类型化工具读写项目文件并提交任务，不直接调第三方 API、不碰密钥、不跑 ffmpeg；密钥走 `safeStorage`；FFmpeg 负责本地导出。
8. **关键取舍**：M1 必须打通「本地/云双来源 Provider + FFmpeg 导出 + 成本台账」（决定能不能用）；画布、角色多视角、复杂多模型路由放 M2/M3（决定好不好用、能不能复用）。

---

## 1. 别人是怎么做的

> 完整产品对比（18 个产品）、价格表、模型 API 对照、参考链接见 `research.md`；本节只保留对方案有直接影响的结论。

### 1.1 四种主流形态

| 形态 | 代表 | 强项 | 弱项 | 对我们的意义 |
| --- | --- | --- | --- | --- |
| 节点画布工作流 | Runway Workflows、ComfyUI、可灵画布 | 复用、批量扇出、多模型路由、可解释 | 学习成本高，长提示词/多参数在画布上难读 | 保留为「工作流/模板」视图，数据层用版本化 JSON 表达 |
| 模板/脚本一键成片 | 剪映、Pictory、InVideo、Fliki | 冷启动快，适合营销/口播/图文 | 精修弱，模板同质化 | 模板中心 + 表单式步骤条 |
| 文本驱动剪辑 | Descript、剪映智能剪口播 | 改字即改片，单段重生成省钱 | 依赖口播/文稿场景 | 口播模板的「文稿视图 + 单镜重生成」 |
| 分镜先行 + 时间线 | LTX Studio、即梦/可灵分镜、剪映时间线 | 生成与精修分工清晰，交付面完整 | 需要好的分镜编辑与队列 | **我们的主形态** |

### 1.2 值得直接借鉴的工程范式

- **Runway Workflows**：节点图（input / model / LLM / utility，强类型连线）→ 发布为带版本的私有端点 → `POST /v1/workflows/{id}` 提交 → 轮询 → **逐节点错误 + 总成本回传**；不支持 if/else/循环，靠 LLM 节点做决策；配套 **Model Routers**（按请求选模型、按实际模型计费并回传成本）、**Characters**（角色/声音一致性）、**Recipes**（成品模板）。
- **ComfyUI**：API 格式 JSON（`{nodeId:{inputs,class_type}}`）是工作流契约的事实标准，可作导入导出与本地执行器格式；队列/历史模型成熟。
- **可灵**：「画布 + Agent 共创 + 节点灵活编辑 + MCP/CLI 批量」——和我们「左侧工作台 + 右侧 DSH」最接近的竞品形态。
- **剪映**：AI 能力必须能**一键落到时间线**（智能剪口播、镜头分割、多时间线）；时间线是最终交付面。
- **Descript**：文本即时间线；单段 Regenerate 比整片重跑更省成本、更符合直觉。
- **即梦**：按场景的工作室模板 + 多模型同台 + 按秒透明定价。
- **Shotstack**：「JSON 单一事实源 + Studio + 渲染 API」的分层，对应我们「项目 JSON → 时间线 JSON → FFmpeg 渲染」。
- **Pictory**：脚本/文章 → 成片向导，对应 M1 的模板化流程。

### 1.3 成本、队列与一致性（最容易踩坑的三件事）

- **成本**：按秒 × 分辨率 × 音频 × 模型计费；行业做法包括**提交前估算**（Comfy Router `estimate_credits`）、**草稿模式**（Runway `draft:true` 低清试错，再用 `draftTaskId` 高清增强，分别计费）、**实际成本回传**。示例口径：Seedance 2.5 4K 5s ≈ 550 credits（≈$5.50）；Veo 3.1 含音频 $0.40/s、无音频 $0.20/s（Runway 转售口径，2026-12-15）。
- **队列**：异步提交 / 轮询 / webhook；幂等键；有限重试 + **只重跑失败镜**；部分成功不阻塞整片；断点续跑与重启对账；结果 24h 内落盘（供应商 URL 会过期）；逐镜成本台账。所谓「循环」本质是镜头列表扇出（map），「分支」用路由规则或 LLM 决策，而不是画分支线。
- **一致性**：靠结构化资产 + 引用——角色卡（多视角/参考图/音色）、风格卡、场景卡、首尾帧、参考图/参考视频、固定种子、提示词模板、镜头 ID 贯穿、Take 版本。一致性是概率性的，UI 要提供快速换参考/换模型/对比 Take，而不是承诺 100% 一致。

---

## 2. 我们做什么：产品方案

### 2.1 形态：混合式三视图 + 两个中心

| 视图 | 角色 | 核心交互 | MVP 取舍 |
| --- | --- | --- | --- |
| **① 工作流**（编排/复用） | 可复用模板与批量扇出 | 节点图：主题与脚本 → 剧本拆解 → 分镜设计 → 画面/配音/音乐/字幕（扇出）→ 合成剪辑 → 成片导出；点节点看属性、模型、成本；运行整图或单节点；另存为模板 | **M1 先做只读流程图 + 属性面板 + 模板**；M3 再升级为可连线画布 |
| **② 分镜 / 镜头表**（默认主界面） | 视频生产的**单一事实源** | 镜头卡：镜号、时长、景别、运镜、提示词、旁白、参考图、模型、状态、成本、Take；筛选/排序；多选批量改参数、生成、重试；右侧抽屉改单镜与最终提示词 | **必做** |
| **③ 成片 / 时间线** | 精修与合成 | 视频轨（Take）+ 配音 + 字幕 + 音乐 + 音效；播放器预览；顺序/时长/替换 Take；导出前检查（缺素材、超时长、静音、未生成镜头） | **必做「轻量时间线」**：按镜头顺序自动拼接 + 配音 + 字幕 + 音乐，支持替换 Take、调顺序/时长/裁切；不做多轨特效 |
| **④ 模板与任务** | 队列与台账 | 运行统计（次数/成功率/平均耗时/花费）；模板库（产品种草/口播讲解/故事短片/图文成片/音乐卡点/直播切片）；最近任务（排队/运行/失败/完成，重试/取消/看日志）；本月用量与预算 | **必做** |
| **⑤ 素材库** | 角色/风格/场景/生成结果 | 标签、来源、镜头绑定、Take 版本、搜索、复用 | 必做（轻量） |

**为什么不是纯节点画布**：目标用户要的是成片效率；视频批量单位是「镜头」不是「节点」，表格/卡片更高效；参数多、提示词长时画布可读性差。**为什么不是纯时间线**：时间线擅长精修，不擅长生成、批量与成本控制。

### 2.2 工作流如何被编辑（渐进路线）

1. **M1：步骤条 + 表单**：固定流水线「主题 → 脚本 → 分镜 → 画面 → 配音 → 合成」，每步可编辑参数、可重跑、可跳过。
2. **M2：模板化工作流 JSON**：`workflow.json`（节点/边/参数/模型策略/预算），另存为模板、导入导出、按项目覆盖参数。
3. **M3：可视化节点画布**：在 JSON 之上提供画布（编辑连线、增删节点、单节点运行、看输出）；支持「扇出到镜头列表」「按镜头类型路由模型」「失败降级」；不做通用 if/else/loop，用路由策略与镜头列表表达。

### 2.3 与 DSH Agent 的分工

| 职责 | DSH Agent（右侧对话） | 视频工作台（左侧原生） |
| --- | --- | --- |
| 冷启动 | 问清主题/受众/时长/风格/预算，给 2–3 个创意方向与分镜草案 | 展示模板/表单，接收草案并写入项目文件 |
| 脚本/分镜 | 生成/改写分镜表（结构化 JSON）、提示词、旁白、字幕文案 | 分镜表编辑、批量修改、校验字段、绑定资产 |
| 参数与模型 | 建议模型/参数/时长/比例，解释成本与耗时 | 能力矩阵校验、禁用不支持的组合、显示预估 |
| 执行 | 调 `video_generate` / `video_render`（需预算确认） | 队列、进度、失败重试、成本台账、取消 |
| 一致性 | 建议角色卡/风格卡/参考图，检查跨镜一致性 | 资产库、角色/风格引用、Take 版本对比 |
| 成片 | 建议剪辑顺序、配音/音乐/字幕方案，诊断问题 | 时间线、预览、导出 |
| 失败处理 | 读错误日志，提出降级/改写提示词/换模型 | 展示错误，允许重试/跳过/换模型 |

**原则**：
- **单一事实源在左侧项目文件**（`<project>/video/`），Agent 通过**类型化工具**读写（带 `revision` 校验），不直接改 UI 状态或自由编辑 HTML。
- **花费需人工确认**：Agent 发起批量生成前，工作台展示预估（镜头数、时长、预计费用、耗时），用户确认后执行；支持「自动通过」阈值。
- **对话出方案、左侧确认落盘**：每次 Agent 写入显示 diff/变更摘要，可撤销。
- **右侧不重复造聊天**：沿用官方 DSH Web UI 与 `person-workbench:open-session` 桥；视频工作台只通过插件工具/事件与 DSH 交互，不 fork DSH。
- **工具清单建议**：`video_project_state`、`video_workflow_save`、`video_storyboard_save`、`video_generate`、`video_task_status`、`video_retry_jobs`、`video_cancel_jobs`、`video_estimate_cost`、`video_render`、`video_export`、`video_save_template`、`video_list_templates`、`video_open`。

### 2.4 原型说明（`design/video-workbench-prototype/`）

原型沿用开发工作台的暖绿灰设计变量（`tokens.css`：`--primary:#2f5d50`、`--accent:#c8763f`、`--bg:#f4f6f3` 等），新增深色播放器变量与本地/云模型来源标记；示例项目为「山野咖啡 · 45 秒品牌短片」，16:9 / 45s / 12 镜 / 工作流「产品种草 v2」，**五屏**均可点击（顶部和底栏可互相跳转）：

| 文件 | 屏 | 看什么 |
| --- | --- | --- |
| `01-workflow.html` | 工作流编辑 | 9 节点画布（主题与脚本/剧本拆解/分镜设计/画面生成/配音/音乐/字幕/合成剪辑/成片导出）+ 选中节点属性（模型路由/分辨率/时长/种子/成本占比/模型来源）+ 运行条（12 镜已分镜、预计 6 分 20 秒 · ¥40.40 = 画面 ¥30.80（本地 1 · 云 11）+ 配音 ¥3.60 + 音乐 ¥6.00）+ 右侧 DSH 对话（「把第 3 镜改成雨天窗边」「#07–#09 切本地」建议）；节点属性里可在本地/云模型间切换并实时改成本 |
| `02-storyboard.html` | 分镜板 | 状态筛选 + 模型来源筛选（全部/本地/云）+ 6 张镜头卡（含本地 Wan 2.2 的 #05、生成中 62%、失败态）+ 右侧镜头详情（可切本地/云模型、提示词、旁白、参考、重新生成/本地重生成/复制）+ DSH 重试 #06 与合并镜头建议 |
| `03-timeline.html` | 成片与导出 | 500×281 播放器 + 5 轨时间线（画面 12 镜 + 片尾 / 配音 / 字幕 / 音乐 / 音效）+ 播放头 + 导出检查（含「本地 1 · 云 11」来源和「云素材已下载到本地」提示）+ 导出 MP4 按钮 |
| `04-templates.html` | 模板与任务 | 4 个统计卡（本月运行 18 次 / 成功率 94% / 平均 4 分 10 秒 / 本月云费用 ¥126.40） + 6 个模板（可绑定模型路由）+ 另存为模板条 + 右侧最近运行（标出云/本地来源，含失败任务「从断点重试」）+ 本月用量分解 + DSH 建议切本地配音重试 |
| `05-models.html` | 模型与供应商 | 本地模型（ComfyUI / Ollama：在线状态、设备与队列、接入弹窗）+ 云模型（可灵 / 豆包语音已连接、即梦待配置，支持 API Key 弹窗）+ 当前项目模型分配（按任务选本地/云）+ 路由策略（本地优先、失败降级、上传前确认、预算）+ 供应商详情与连接测试 |

交互：顶部「快速查找 / Ctrl+K」可跨屏定位镜头、节点、模型或直接打开接入弹窗，右上「收起 DSH」可让工作区独占宽度；点击工作流节点切换属性并在本地/云模型间切换成本；分镜卡可按状态/来源筛选、切分镜板/列表视图、点缩略图看大图（←/→ 切换）、勾选多镜批量改模型、在详情里直接编辑提示词并自动同步卡片；时间线点击视频片段联动当前片段详情；模型与供应商页可切供应商详情、切默认路由策略、打开接入本地/云模型弹窗并测试连接（含即梦未配置 → 已配置状态）；底部可切换到开发/设计/记忆工作台原型与五屏互跳。设计约束：一屏一个焦点，暖绿灰底 + 深色播放器，字号 4 档，间距 4/8 倍数，状态用 `is-*`，图标为内联 SVG。

---

## 3. 技术方案

> 详细到文件/行号与改动清单见 `architecture-notes.md` §2–§8；这里给出决策与骨架。

### 3.1 总体架构

```
渲染层（React）            主进程（Electron）                        DSH 插件 / Agent
VideoWorkbenchPane  ──IPC──▶ VideoService（项目/工作流/分镜/素材）  ◀──HTTP/工具──  video_* 工具
  工作流/分镜/时间线/模板       TaskQueue（SQLite 持久化，并发/重试/取消/恢复）   skills/video/SKILL.md
  队列/成本/预览               Provider 适配层（本地 ComfyUI/Ollama · 云 可灵/即梦/豆包 · Mock）   prompt 能力清单
                              FFmpeg 渲染子进程（导出/抽帧/字幕/混音）
                              secrets.ts（safeStorage）
```

- **新 tab 走「会话绑定」模式**：与设计工作台同构——`src/shared/workbench.ts` 的 `WorkbenchId`/`WORKBENCHES`/`ensureWorkspace` 加 `video`；`App.tsx` 渲染 `<VideoWorkbenchPane onHandoff={handoffToChat}/>`；`useWorkbenchSessions.ts` 的 `switchWorkbench` 加 `video` 分支；右侧 DSH 仍通过 `person-workbench:open-session` 切会话。
- **数据放 `<project>/video/`**（与 `design/` 同构，Agent 可直接读写、可进 Git 版本化）；全局配置与任务队列放 `userData/video/`。
- **主进程是唯一写者**：渲染层与 Agent 都经主进程写 JSON；`version` 乐观锁 + 原子写（临时文件 + rename）；冲突返回可读错误。
- **不新增通用模型中心**：本地执行器与云模型统一放在视频工作台「模型与供应商」设置页（原型 `05-models.html`），作为工作台扩展；LLM 对话仍由 DSH 提供，视频节点的本地文本模型经 Ollama 路由。密钥走 `safeStorage`（`credentials.json`，0600 原子写），只主进程解密，渲染层只拿 `hasKey`。

### 3.2 数据模型（最小集）

```jsonc
// <project>/video/project.json
{ "version": 1, "id": "prj_xxx", "name": "山野咖啡 · 45 秒品牌短片", "aspect": "16:9",
  "resolution": "1920x1080", "fps": 30, "targetDuration": 45, "style": "...",
  "budgetLimit": 300, "routePolicy": "local-first", "fallbackOnFailure": true, "requireUploadConfirm": true,
  "defaultProvider": "keling", "workflowRef": "wf_xxx", "createdAt": 0, "updatedAt": 0 }

// <project>/video/models.json：按任务类型的模型分配（可在工作流/分镜里覆盖）
// { assignments: { script: "ollama/DeepSeek-R1-14B", image: "route:local-first", voice: "doubao/voice-2.0", music: "cloud/library-ai" } }

// workflows/<id>.json：nodes[{id,type,title,prompt,provider,model,params,status,outputAssetId}], edges[{from,to}], version
// storyboards/<id>.json：shots[{id,index,title,script,prompt,negativePrompt,durationSec,shotSize,cameraMove,
//   narration,subtitle,characterRefs[],styleRefs[],imageAssetId,videoAssetId,voiceAssetId,
//   model,params,status,selectedTakeId}]
// takes：{id, shotId, assetId, provider, model, paramsSnapshot, seed, cost, durationMs, createdAt}
// timeline/<id>.json：tracks[{type: video|audio|text|music, clips[{assetId|takeId, start, end, trimIn, trimOut, transition, text, volume}]}]
// assets/index.json：{id, kind, rel, width, height, durationMs, size, hash, source, tags[], createdAt}
// exports：{id, path, preset, status, createdAt}
```

全局 `userData/video/`：`providers.json`（非密配置：`kind: local|cloud`、endpoint、models、concurrency、pricing 等）、`credentials.json`（safeStorage 密文）、`tasks.db`（SQLite 队列：`id, projectRoot, shotId, kind, provider, inputJson, status, progress, attempts, remoteTaskId, outputAssetId, error, costEstimate, costActual, timestamps`）、`renders.json`、`settings.json`、`cache/`、`logs/`、`exports/`。

### 3.3 任务队列与 Provider 抽象

- **队列行为**：入队去重键 `(projectRoot, workflowId, shotId, inputHash)`；并发按 Provider 配置（默认 2），渲染任务串行；`submit → 轮询/回调（超时、指数退避+抖动、最多重试 2–3 次、幂等键）→ 下载产物到 assets/ → ffprobe 元数据 → 更新 Asset/Task → 推送 `video:event` 到渲染层`。
- **取消**：`AbortController` + Provider `cancel()`（若支持）+ 终止 FFmpeg 进程树；已下载产物保留为「部分」。
- **恢复**：启动时加载未完成任务；`running` 且超时转 `queued` 重试或标 `interrupted` 并提示；保存 `remoteTaskId` 以支持重启后继续轮询。
- **错误**：统一 `{code, message, retryable, detail?}`；日志脱敏；UI 展示原因 + 重试按钮。
- **Provider 接口与双来源**：Provider 分**本地执行器**（ComfyUI / Ollama，走本机或局域网，不产生 API 费用、占用显存/算力）与**云模型**（可灵 / 即梦 / 豆包等，按量计费、API Key 走 `safeStorage`），两类都实现 `capabilities`、`estimateCost`、`submit`、`poll`、`cancel`、`fetchResult`、`mapError`。先接 Mock（离线演示/测试）+ 本地 ComfyUI/Ollama + 1 家真实云 Provider（建议可灵或即梦，国内可达性好）。
- **路由策略**：默认「本地优先、云端降级」；本地连续失败或超时会自动切云并先提示素材上传；也可按任务类型或单镜覆盖（如脚本走本地 Ollama、画面混合、配音走云豆包）；提交前展示来源、预估成本与预算影响。
- **模型能力矩阵**：模型/版本/输入能力/时长/比例/分辨率/音频/价格/来源 URL/生效时间；UI 据此过滤与提示；支持降级模型；模型目录可更新。

### 3.4 渲染导出（FFmpeg）

- **MVP 主方案**：主进程子进程调用 FFmpeg，`-progress pipe:1` 解析进度，`-nostdin`，参数数组避免引号问题。
- **流水线**：校验 timeline + assets → 视频轨按 clip `-ss/-t` 截取、统一分辨率/fps/像素格式（`scale`+`pad`/`crop`+`fps`+`format=yuv420p`）→ 需要时 `xfade` → `concat` → 音频 `amix`/`loudnorm`（无音轨补静音）→ 字幕 `drawtext`/`ass`（Windows 中文字体 `Microsoft YaHei`，转义冒号/引号，中文路径用 ASCII 临时目录规避）→ 封面抽帧 → `libx264 -preset medium -crf 20 -movflags +faststart` → 硬件编码探测失败回退软编。
- **产物**：`<project>/video/renders/<name>-<timestamp>.mp4`，登记 RenderJob + Asset + 封面，发事件 + 通知；失败保留 stderr 末尾 20 行脱敏给 UI。
- **预览**：`<video>` + 本地 HTTP 媒体服务（参考设计静态服务器随机端口）或自定义协议；`electron.vite.config.ts` 的 CSP 需加 `media-src 'self' blob: http://127.0.0.1:*`。
- **分发**：仓库与 PATH 均无 ffmpeg，需内置或检测 + 用户指定；若内置，`scripts/build-portable.mjs` stage `resources/ffmpeg`（体积 +80–150MB，优先 LGPL 构建），`npm run doctor` 检测。
- **Remotion**：仅作 P1 可选模板渲染器（体积 200MB+、许可需确认），不是唯一路径；Shotstack 等云端渲染只作可选 Provider。

### 3.5 与现有代码的接入点（最小改动）

- **新增**：`src/shared/video.ts`；`src/main/video/{video-service,video-ipc,task-queue,secrets,providers/*,render/ffmpeg,control-server(可选)}.ts`；`src/renderer/src/features/video/*`（`VideoWorkbenchPane.tsx`、`video.css`、components/hooks/api）；`plugins/dsh-dev-workbench/lib/routes/video.js`、`lib/video/tool.js`、`skills/video/SKILL.md`；`test/video-*.test.mjs`。
- **修改**：`src/shared/workbench.ts`、`src/shared/types.ts`、`src/preload/index.ts`、`src/main/index.ts`、`App.tsx`、`useWorkbenchSessions.ts`、`electron.vite.config.ts`、插件 `router.js` / `index.js` / `prompt.js`（以及若内置 ffmpeg 的 `build-portable.mjs`）。
- **复用不重造**：`files:*` 路径边界、`devwb:request` 代理与 SSE、`person-workbench:open-session`、`handoffToChat`、`safeStorage`、`NotificationSoundService`、`node:sqlite`、`WorkbenchTreeWatcher`、`PreviewControlService` 控制口模式、`EnvironmentService`、`/workspace`、`WorkbenchMemoryService`。
- **手机端**：MVP 不暴露；P1 加只读概览 + 成片预览/分享（复用现有设备令牌与工作台 ID 校验，1–2 人日）。

---

## 4. 分期路线与验收

| 阶段 | 目标 | 范围 | 不做 | 验收标准 |
| --- | --- | --- | --- | --- |
| **M0 原型验证**（1–2 周） | 验证三视图与闭环 | 原型迭代（已有 5 屏）；本地 ComfyUI/Ollama 与 1 家云 Provider 各打通 1 镜生成；成本预估展示 | 队列持久化、复杂路由、配音字幕 | 真实本地/云端各生成 1 条 5s 视频并落到素材库；UI 走通「主题→分镜→生成→预览」 |
| **M1 可用闭环**（3–5 周） | 「一句话到 MP4」 | 项目文件与数据模型；脚本/分镜（Agent + 表格编辑）；逐镜生成 + 队列（并发/重试/取消/持久化）；本地/云 Provider 设置页（ComfyUI/Ollama + 1 家云）；本地优先/云端降级路由与上传确认；Take 版本；轻量时间线；TTS 配音 + 字幕（SRT/ASS）+ 背景音乐；FFmpeg 导出；成本台账；3 个模板（产品种草/口播/教程） | 自由节点画布、多轨特效、角色多视角、团队协作、手机端 | 12 镜 45 秒成片完整导出；中途失败只重跑失败镜；预估与实际成本误差 < 20%；应用重启任务可恢复 |
| **M2 可控与复用**（4–6 周） | 一致性与多模型 | 角色卡/风格卡/场景卡；首尾帧/参考图；草稿→高清；多云端 Provider + 能力矩阵 + 按镜头类型/预算的高级路由；工作流 JSON 模板导入导出；批量参数扫描；失败降级；导出预设 | 通用 if/else 引擎、本地训练 | 同一角色跨 5 镜外观一致（人工评分）；换模型/换比例可批量重跑；模板跨项目复用 |
| **M3 画布与生态**（6–8 周） | 高级编排与扩展 | 节点画布编辑工作流 JSON、单节点运行、扇出；路由规则；MCP/插件工具开放；ComfyUI 工作流导入与自定义本地模型；素材语义搜索；多语言配音 | 完整 NLE、多机位、自建模型托管 | 可搭「按镜头类型选模型 + 失败降级」的工作流并另存模板；外部 Agent 可经工具驱动完整流程 |
| **M4 协作与远程** | 对齐 P1–P4 | 手机查看进度/成片/成本、审批花费；团队模板与共享；审计与预算 | — | 手机端可验收成片与花费 |

**验收指标（建议）**：效率（主题→可预览成片中位耗时）；质量（单镜首次可用率、平均重生成次数、跨镜一致率）；成本（单分钟成片成本、预估偏差、超预算拦截次数）；可靠性（任务成功率、重试成功率、重启恢复率、导出成功率）；复用（模板使用率、跨项目复用）；体验（Agent 写入撤销率、手动接管率）。

---

## 5. 风险与应对

| 风险 | 应对 |
| --- | --- |
| 模型 API 高波动（下架/改名/涨价） | Provider 适配层 + 模型目录热更新 + 至少 2 家可切换；保留手动导入素材兜底；文档记录可用性日期 |
| 成本失控 | 提交前预估 + 预算上限 + 超限确认 + 草稿模式 + 实际成本回传；默认 720p/5s；限制单次批量 |
| 一致性不达预期 | 资产卡 + 首尾帧/参考图 + 提示词模板 + 固定种子 + Take 对比；UI 明示一致性是概率性的 |
| 长任务与离线 | 队列持久化 + 幂等 + 重启对账；`powerSaveBlocker`；下载重试；供应商 URL 过期前落盘 |
| 与 DSH 分工不清 | 左侧单一事实源；Agent 类型化工具 + revision 校验 + 变更摘要/撤销；花费需确认 |
| 范围膨胀 | 严格按 M1 闭环验收；画布/多轨/团队后置 |
| 媒体体积与 Git | 资产哈希去重、软删除与清理策略、`.gitignore` 排除大文件 |
| 渲染与导出稳定性 | 固定 FFmpeg 参数与测试样例；字体回退；导出前校验；失败可重试 |
| 合规与安全 | 密钥 `safeStorage`；内容审核错误明确提示；生成内容标识选项；日志脱敏；记录 FFmpeg/Remotion/字体许可 |
| ffmpeg 引入 | `fetch:ffmpeg` + `build-portable` stage；优先 LGPL 构建；`doctor` 检测；缺失时引导用户指定路径 |
| 并发写冲突 | 主进程单写者 + JSON `version` 乐观锁 + 原子写；Agent 经控制口/工具写 |
| 不 fork DSH 的升级风险 | 只用公开契约；`ctx.inject` 可选依赖降级；插件测试与真实启动回归 |

---

## 6. 待确认（需要你拍板）

1. **本地执行器与首个云 Provider**：本地优先是否作为默认路由？先接哪家云（可灵 / 即梦 / Runway / 豆包）？账号与计费由谁提供？
2. **视频项目目录**：默认放代码项目下 `video/`（与 `design/` 同构），还是独立目录/独立工作区？成片是否进 Git（建议大文件忽略）？
3. **ffmpeg 分发**：便携版内置（+~100MB，需许可合规）还是要求用户自装/首次下载？
4. **MVP 是否含配音与字幕**：TTS 用哪家（与视频 Provider 同账号或独立）？
5. **手机端优先级**：P1 只读概览是否纳入本次迭代？
6. **云端上传的隐私边界**：是否允许素材上传到云厂商？哪些镜头或项目必须仅本地？
7. **发布节奏**：随 v1.1.0 发版，还是独立实验开关（默认隐藏）？
8. **目标用户与首要场景**：个人创作（本地素材 + 第三方 API）还是团队/商业交付（模板化、批量、云端渲染）？决定 P0 是否需要 Remotion/Shotstack。

---

## 7. 材料索引

- 业界调研（18 产品、价格、模型 API、参考链接）：`design/video-workbench/research.md`
- 仓库架构与集成点（文件/行号/改动清单/待确认）：`design/video-workbench/architecture-notes.md`
- 可点击原型（4 屏 + tokens/样式/脚本）：`design/video-workbench-prototype/`
- 原型截图：`design/video-workbench-prototype/.shots/`（`01-workflow.png`、`02-storyboard.png`、`03-timeline.png`、`04-templates.png`）
- 现有先例：设计工作台 `design/dev-workbench-prototype/`、`docs/设计/AI原型工作台设计-2026-12-07.md`
