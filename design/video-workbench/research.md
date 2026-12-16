# 视频制作工作台 / AI 视频生成工作流 · 业界调研

> 调研日期：2026-12-15 · 面向 `person-workbench` 桌面工作台新增「视频制作工作台」的立项与方案设计
> 调研方式：直接抓取厂商官网、开发者文档与产品页（共 40+ URL），辅以搜索引擎摘要。
> 说明：本次调研环境 `web_search` 工具不可用（HTTP 402），因此**以官方页面/文档直抓为主**；抓取失败的站点不做臆测，在文中以 ✗ 标注，二手信息以 ◐ 标注。价格、模型名称与可用性在 2025–2026 年变动极快（例如 Sora 消费级产品已于 2026 年下线、可灵/即梦一年内多次换代），落地前须以官方最新文档为准。

**来源标记**：✅ 官方页面/文档直抓 · ◐ 搜索摘要或公开二手资料（未逐页核实）· ✗ 本次抓取失败

---

## 0. 一页结论（TL;DR）

1. **行业主线已从「单次文生视频」转向「工作流 → 批量镜头 → 时间线成片」**。代表形态有四类：① **节点画布工作流**（Runway Workflows、ComfyUI、可灵画布、Flora/Krea/OpenArt 类）；② **模板/脚本驱动的一键成片**（剪映、Pictory、InVideo、Fliki）；③ **文本驱动的剪辑台**（Descript、剪映「智能剪口播」）；④ **分镜先行 + 时间线**（LTX Studio、可灵/即梦分镜、剪映时间线）。成熟产品几乎都是**混合形态**，没有一家把纯节点画布当作唯一主界面。
2. **「分镜/镜头清单」是视频生产的核心对象，不是节点也不是时间线**。行业产品都把「脚本 → 分镜表（镜号/景别/运镜/画面/台词/时长）→ 逐镜生成 → 挑选 Take → 时间线合成」作为主线；节点画布和模板服务于**复用与批量**，时间线服务于**精修与交付**。
3. **Runway Workflows 给出了最清晰的「可编排工作流」工程范式**：节点图（input / model / LLM / utility 四类节点，强类型连线）→ 发布为私有端点（带版本）→ `POST /v1/workflows/{id}` 提交 → 轮询 → 逐节点错误与总成本回传；**不支持条件分支/循环**，靠 LLM 节点做动态决策；配套 **Model Routers**（按请求选模型、按所选模型计费、响应回传实际模型与成本）、**Characters**（角色/声音一致性）与 **Recipes**（成品级模板）。
4. **成本必须做成一等公民**。头部平台全部采用「按秒 × 分辨率 × 音频 × 模型」的积分/点数计费，并出现**草稿模式**（Runway `draft:true` 先低价出低清，再按 `draftTaskId` 高清增强、分别计费）、**单次调用返回实际成本**、**提交前估算**（Comfy Router `estimate_credits`、即梦/可灵按秒报价）三种做法。视频成本是「扇出型」的：12 镜 × 5 秒 × 重试 2 次，很容易从 ¥10 变 ¥100，**预算上限与逐镜成本预估是工作台刚需**。
5. **模型层高度碎片化且高波动**：Runway 一个 API 就聚合了 Kling 4.x、Seedance 2.5/2.5 Flash、Veo 3.1、Wan3、HappyWan、Hailuo 3、Aleph 2.0、Gen-4.5 等十余家模型；即梦/可灵/海螺/剪映各自多模型混排；Adobe Firefly 走「自有模型 + 合作模型（Google/OpenAI/ElevenLabs/Luma/Runway）」。**结论：不要把业务绑死在任何单一模型上**，工作台应做「Provider 适配层 + 模型能力矩阵 + 路由策略」，并把模型/价格做成可更新的目录。
6. **一致性靠「结构化资产 + 引用」而非单次提示词**：角色卡（参考图/音色/多视角）、风格卡、场景卡、首尾帧、参考图/参考视频、固定种子与提示词模板、镜头 ID 贯穿；可灵/即梦已把「50 个参考」「首尾帧」「多视角」「动作捕捉」做成产品能力，Runway 用 Characters + Model Routers 解决。
7. **对 person-workbench 的推荐形态：混合式「分镜表为主 + 时间线成片 + 轻量工作流图（可复用模板）」**。左侧原生工作台承担结构化编辑、素材库、任务队列、成本台账、时间线与导出；右侧 DSH Agent 承担脚本/分镜/提示词/参数建议、批量编排与失败诊断。**Agent 负责「想与调度」，工作台负责「看、改、管、出」**；MVP 不做自由节点画布，不做完整 NLE，先打通「一句话 → 分镜 → 逐镜生成 → 预览 → 导出 MP4」的闭环。
8. **与现有仓库边界需协调**：`docs/项目发展计划.md` 明确「独立模型接入不列为本轮交付项」，而视频工作台天然需要视频模型接入。建议将视频模型接入限定为**工作台作用域内的「视频供应商」扩展**（密钥走 `safeStorage`，能力经 Host API 暴露），复用 DSH 的模型/会话与项目体系，而不是另起一套通用模型路由平台。
9. **值得借鉴的 5 个产品做法**：Runway Workflows（节点图→发布→API + 成本/错误回传）、可灵画布 + MCP/CLI（Agent 共创 + 节点灵活编辑 + 批量出片）、剪映（AI 工具嵌进专业时间线：智能剪口播、智能镜头分割、多时间线）、Descript（文本即时间线、Underlord 协编辑、一键重生成）、即梦工作室（按场景的 Agent 模板 + 多模型按秒计费透明化）。**Pictory 的「脚本/文章 → 成片」与 Shotstack 的「JSON 单一事实源 + 可视化 Studio + 渲染 API」** 也直接对应我们的数据模型与渲染分层。

---

## 1. 调研范围与方法

### 1.1 覆盖产品（18 个代表）

| 类别 | 产品 |
| --- | --- |
| 一体化 AI 视频创作平台 | 可灵 Kling、即梦（Seedance）、海螺 Hailuo、Runway、Adobe Firefly、Sora、Google Veo / Flow |
| 剪辑/后期工具 | 剪映 CapCut、Descript |
| 模板/脚本驱动成片 | Pictory、InVideo AI、Fliki、LTX Studio |
| 数字人/口播 | HeyGen |
| 画布/多模型聚合 | ComfyUI、Flora、Krea、OpenArt、Freepik、Higgsfield |
| 开源模型 | Wan2.x、HunyuanVideo、CogVideoX、LTX-Video、Hailuo H3（开源） |

> 实际深入抓取并作为强论据的是：**Runway（开发者文档+定价）、可灵、即梦、剪映、Descript、Pictory、Adobe Firefly、海螺 H3、ComfyUI（文档+Router）、Remotion、Shotstack、Dify、n8n、MoviePy、FFmpeg**。其余产品以官网/搜索摘要做定位级对照，不参与细节结论。

### 1.2 本次抓取受限清单

- ✗ 抓取失败或正文被截断：`krea.ai`、`openart.ai`、`fliki.ai`、`freepik.com`（403）、`higgsfield.ai`（截断）、`flora.ai`、`ltx.studio`/`ltx.io`、`heygen.com`、`invideo.io`、`lumalabs.ai`、`flow.google.com`、`canva.com`（403）、`platform.minimax.cn`（307 无 Location）、`volcengine.com`（跨域重定向）、`platform.openai.com`（403）、`ai.google.dev`。
- ◐ 通过 Bing 摘要/二手资料补充：可灵 3.0/O1/30 秒、海螺 H3 开源信息、Coze（扣子）更名与产品形态、LTX Studio/InVideo/HeyGen 的公开描述。
- 因此：**涉及 Runway、ComfyUI、Remotion、Shotstack、Dify、可灵、即梦、剪映、Descript、Pictory、Adobe Firefly、海螺 H3 的结论有一手依据**；其余产品仅用于类型学对照。

---

## 2. 代表产品对比表

> 「工作流编辑形态」列是本次调研的核心维度。定价列仅记录抓取到的口径（2026-12-15），不代表完整价格表。

| 产品 | 定位 | 从想法到成片的流程 | 工作流/编辑形态 | 多模型与一致性 | 成本与版本 | 可借鉴 / 痛点 | 来源 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Runway** | 专业创作者 + API 平台 | 文本/图片 → 生成（Gen-4.5/Aleph 等）→ 角色/声音 → 时间线精修 → 导出；Workflows 可把整条链路发布成 API | **节点画布 DAG**（Workflows）+ 时间线 + Recipes 模板；节点图发布为私有端点，版本化；无分支/循环，靠 LLM 节点决策 | 单一平台聚合 10+ 家模型；**Model Routers** 按请求选模型；**Characters** 自定义角色/声音；首尾帧/参考图 | 按秒 × 模型 × 分辨率 × 音频 × 专业格式，credits（$0.01/credit）；响应回传成本；**draft 草稿模式**低价试错 | 借鉴：工作流即 API、成本/错误回传、草稿→高清、模型路由；痛点：节点图学习成本高，Workflow 内不能写复杂控制流 | ✅ `docs.dev.runwayml.com` |
| **可灵 Kling** | 国内头部 AI 视频平台 | 想法 → 画布与 Agent 写剧本/生成图片/视频/分镜 → 多次后处理与剪辑 → 导出；行业模板（广告/影视/电商等） | **画布**（一站式创作 + Agent 共创 + **节点灵活编辑**）+ 视频/图片生成工作台 + 行业案例模板；**MCP / CLI** 让 Agent 调度、批量生成、多版本并行 | Kling 4.5 Preview（运动/运镜/对手戏情绪）、Image 4.0（8K/文字/成套组图）；3.0 系列多模型；数字人、音色、对口型等 | 会员积分制 + 按秒/按条；支持一次生成多版本测试、批量生产、并行任务 | 借鉴：Agent 共创与节点编辑并存、MCP/CLI 批量、画布即项目；痛点：能力多、入口多，新手易迷失；批量排队与成本控制依赖套餐 | ✅ `klingai.com`、`kling.ai`；◐ 3.0/O1/30s |
| **即梦（Seedance）** | 字节系一站式 AI 创作 | 智能画布/短剧·营销·动效**工作室**（Agent 对话 + 模板/风格）→ 剧本/分镜 → 图片/视频生成 → 智能编辑/片段编辑 → 即梦成片 → 导出 | **工作室模板 + 对话式 Agent**；智能画布（自由编排/局部重绘/扩图）；分镜与片段编辑；3D 导演台、多视角、动作捕捉、重打光、720° 全景、反推提示词、Clay 渲染插件 | Seedance 2.5（50 个参考、视频编辑、超长生成）、Seedance 2.0 Fast/Mini、Seedream 5.5、HappyWan、Kling 4.5、Pixverse V7 等**多模型同台**；参考图/首尾帧/视频参考 | 会员积分 + 无限生成（部分模型）+ 按秒促销价（如 Seedance 2.5 720P 带参考视频 ¥0.42/秒、2.5 Flash ¥0.13/秒）；年费折算低至 ¥0.16/秒 | 借鉴：按场景分工作室（降低起点门槛）、多模型统一积分与按秒价、视频编辑/超长生成；痛点：积分换算复杂、促销价时效强、模型名多 | ✅ `jimeng.jianying.com` |
| **海螺 Hailuo / MiniMax** | 视频生成 + 开源生态 | 文/图/首尾帧 → 生成；H3 支持多模态参考；海螺 Agent 做对话式创作；开源模型可本地部署 | 生成工作台 + Agent；**H3 开源**（HuggingFace/GitHub/ModelScope）+ 社区「导演台」工作流；官方 Prompt Skill | H3：15 秒、2K、24fps，多模态参考（图/视频/音频），社区可 8–12GB 显存运行 | 平台按积分/会员；开源模型自托管成本；社区工作流复用 | 借鉴：官方 Prompt Skill + 社区工作流生态；痛点：本地部署门槛、显存与时长限制 | ✅ `hailuoai.com/h3-open`；◐ 摘要 |
| **剪映 CapCut** | 全民剪辑 + AI 成片 | 拍摄/素材 → AI 成片/营销成片 → 智能剪口播/解说粗剪 → 时间线精修（关键帧/蒙版/调色/转场）→ 字幕/配音/音乐 → 导出 | **时间线为主**，AI 能力以工具/模板嵌入：AI 生成与专业剪辑、智能剪口播（对着文本剪）、智能解说粗剪、智能镜头分割、智能搜索素材、多时间线（≤50）、多机位（4/9） | 数字人、文本朗读/音色克隆、AI 音乐、智能字幕；模板与素材库；**Skill 广场 + MCP 插件 + 开放平台** | 免费+会员；模板/素材/数字人按权益；硬件加速降低本地成本 | 借鉴：AI 工具嵌入专业时间线、文本驱动剪辑、镜头分割、多时间线、MCP/Skill 生态；痛点：AI 生成与手动时间线是两套体验，长项目素材管理重 | ✅ `capcut.cn` |
| **Descript** | 文本驱动的音视频编辑 | 录制/导入 → 转写 → **像改文档一样剪视频**（删词即剪、去口癖、去重录、眼神校正、Studio Sound）→ Underlord AI 协编辑 → 字幕/配音/数字人 → 导出/发布 | **文本即时间线** + Underlord 对话式编辑 + 模板/Clip；支持屏幕录制、多轨、AI Avatar、AI Speech、Regenerate、API + MCP | 自有 AI 能力 + 多语音；模板与品牌；团队协作（Rooms/评论/审批） | 订阅分档；AI 功能按额度；企业版 | 借鉴：文本驱动编辑极适合口播/教程、Underlord 协编辑、Regenerate 单段重做、API+MCP；痛点：不适合复杂视觉大片/多机位叙事 | ✅ `descript.com` |
| **Pictory** | 脚本/文章一键成片 | 脚本/博客/PPT/长视频 → AI 提取要点 → 匹配素材/模板 → 配音+字幕+配乐 → 成片；支持长转短、自动剪辑 | **模板 + 步骤向导** + **Agentic AI video workflow**（对话式代理流程）；品牌套件 | 多模型/素材库（含 Nova Canvas 等）；AI 配音多语言；自动字幕 | 订阅 + 分钟数/额度；团队版 | 借鉴：脚本→成片闭环、模板与品牌套件、Agentic workflow；痛点：镜头可控性弱、素材匹配同质化 | ✅ `pictory.ai` |
| **Adobe Firefly** | 商用安全的创意 AI 套件 | 文生图/视频、图生视频 → 生成语音/音乐/音效 → 视频翻译（20+ 语言）→ 在 Firefly/Adobe 生态内精修 | 单一应用内多工具 + 自有模型/合作模型切换；面向企业的工作流与品牌安全 | **自有商用安全模型 + 合作模型**（Google、OpenAI、ElevenLabs、Luma AI、Runway 等）；不拿用户内容训练（官方口径） | 订阅 + 生成额度（credits）；企业授权 | 借鉴：多模型同台、商用安全与版权叙事、视频翻译/音频一体化；痛点：视频生成能力依赖合作方，工作流编排弱 | ✅ `adobe.com/products/firefly.html` |
| **Sora（OpenAI）** | 消费级 AI 视频（2025-09 上线 Sora 2） | 文本/图片 → 音画同步视频（对话+音效）→ 社交化 Remix/客串 | 消费级 App + API（Sora 2 模型）；工作流编排弱 | Sora 2 同步对白/音效；角色客串 | 订阅 + API 按秒；**波动极大** | 借鉴：音画同步与社交传播；**风险**：官网提示 2026-04-26 起 Sora 消费级产品不再可用（页面截断），Runway/Comfy Router 模型目录中已无 Sora，说明模型层可能快速下架 | ✅ `openai.com/index/sora-2/`；✗ 平台文档 |
| **Google Veo / Flow** | 模型 + 影片创作工具 | Veo 3.1 文/图生视频（含音频）→ Flow 内镜头编排/素材管理 → 导出 | Flow 面向「镜头 + 场景」的创作工作台（◐ 摘要）；Veo 走 Gemini API/Vertex | Veo 3.1 / Fast（原生音频）；通过第三方聚合平台也可调用 | 按秒：Runway 转售 Veo 3.1 含音频 $0.40/s、无音频 $0.20/s；Fast $0.15/$0.10 | 借鉴：原生音频、Flow 的镜头/场景组织；痛点：官方文档本次未能直抓，区域与入口限制多 | ✅ Runway 定价页；◐ Flow |
| **LTX Studio** | 分镜先行的 AI 影视制作 | 故事大纲 → 分镜/角色/场景 → 生成镜头 → 时间线 → 导出 | **分镜 + 时间线**；角色一致性、镜头控制、团队协作（◐ 公开资料） | 自研 LTX-Video 系列 + 多模型；角色/场景一致性 | 订阅 + 额度 | 借鉴：分镜作为第一公民、故事板视图；痛点：官网本次未能直抓 | ◐ |
| **HeyGen** | 数字人口播/企业视频 | 脚本 → 选数字人/音色 → 生成口播 → 模板/字幕/翻译 → 导出 | 模板 + 脚本表单 + 数字人/音色库 + 批量 API；AI Studio（◐） | 数字人形象/声音克隆、多语言翻译；企业品牌套件 | 订阅 + 分钟/额度；API 按秒/分钟 | 借鉴：脚本表单 + 资产库、批量 API、多语言；痛点：仅适合口播场景 | ◐ |
| **InVideo AI** | 提示词生成整片 | 输入主题/提示词 → 生成脚本 → 自动配素材/配音/字幕 → 对话式修改 → 导出 | **对话式 Agent + 脚本/分镜表单**；模板；◐ | 多模型/素材库；AI 配音 | 订阅 + 生成额度 | 借鉴：对话式改片、一键成片；痛点：镜头不可控、同质化 | ◐ |
| **Fliki** | 文本转视频/配音 | 文本/博客/PPT → AI 脚本 → TTS 配音 + 素材/模板 → 导出 | 模板 + 文本编辑器 + 音色库；◐ | 多语言 TTS、素材库、数字人 | 订阅 + 分钟数 | 借鉴：文本/博客转视频与配音；痛点：画面可控性弱 | ◐ |
| **Canva Magic Studio** | 设计平台 + AI 视频 | 模板/画布 → Magic Media（文生图/视频）→ 拖拽编辑 → 导出 | 模板 + 图层画布；Magic Switch/Resize；◐ | 多模型；品牌套件；团队协作 | 订阅（Pro/Teams） | 借鉴：模板/品牌套件、跨尺寸适配；痛点：视频时间线能力弱 | ◐ |
| **ComfyUI** | 开源节点式生成引擎 | 加载工作流 → 填参数/素材 → 排队执行 → 查看/保存输出 → 修改节点重跑 | **节点画布 DAG** + **workflow JSON**（Save 格式/API 格式）；子图、节点组、模板、自定义节点；队列/历史 | 社区节点接入几乎所有开源模型与付费 API 节点；LoRA/ControlNet/IP-Adapter 等一致性工具；Router 统一 API 聚合商业模型 | 本地免费（自备 GPU）；API 节点按 credits；Router 按模型计费 + 估算 | 借鉴：workflow JSON 可版本化/可分享/可程序化提交、API 格式、排队与历史；痛点：学习曲线陡、节点生态碎片化、桌面单机队列、错误定位难 | ✅ `docs.comfy.org`、`router.comfy.org` |
| **Flora** | 节点式 AI 创意画布 | 节点组合文本/图像/视频模型 → 迭代 → 导出（◐） | **无限画布 + 节点**（◐） | 多模型聚合（◐） | 订阅 + credits（◐） | 借鉴：画布式灵感与版本迭代；官网未抓取，不作强论据 | ◐ |
| **Krea / OpenArt / Freepik / Higgsfield** | 多模型 AI 创作/画布 | 实时生成、图/视频、编辑、增强、模板（◐） | 画布/模板/工作台混合；Higgsfield 偏「AI 原生创意套件」；OpenArt 偏工作流/模板（◐） | 多模型聚合；风格/角色一致性工具（◐） | 订阅 + credits（◐） | 借鉴：实时预览、模板与社区工作流；官网未抓取，仅作类型学参考 | ◐/✗ |

---

## 3. 端到端流程拆解：从想法到成片

综合各家产品，成熟链路可以归纳为 7 个阶段（也是工作台信息架构的天然骨架）：

```
① 想法/简报 → ② 脚本/大纲 → ③ 分镜/镜头表 → ④ 资产准备（角色/场景/参考/首尾帧）
     → ⑤ 生成队列（逐镜生成/Take 挑选/重试）→ ⑥ 时间线合成（剪辑/配音/字幕/音乐/转场）
     → ⑦ 导出与分发（比例/分辨率/编码/平台版本）
```

### 3.1 各阶段业界做法

| 阶段 | 业界做法 | 代表产品 | 关键设计点 |
| --- | --- | --- | --- |
| ① 想法/简报 | 自然语言提示、模板/工作室选择、行业案例、上传参考素材 | 即梦工作室、可灵画布、Pictory、InVideo、剪映模板 | 用**场景模板**替代空白页（产品种草/口播/短剧/教程/营销），降低起点门槛 |
| ② 脚本/大纲 | LLM 生成分镜表；文本编辑器可改；支持长文/博客/PPT 转脚本 | 即梦、可灵、Pictory、InVideo、Fliki、Descript | 脚本是**结构化数据**（段落/镜头/旁白/时长）而非纯文本，便于下游绑定 |
| ③ 分镜/镜头表 | 镜号、景别、运镜、画面描述、台词/旁白、时长、参考图、模型、状态 | 即梦分镜、可灵画布、LTX Studio、Runway Recipes、剪映分镜 | 一镜一行、可批量选中改参数/批量生成；**镜头 ID 贯穿素材/任务/时间线** |
| ④ 资产准备 | 角色卡（多视角/参考图/音色）、风格卡、场景卡、首尾帧、参考视频、LoRA/ControlNet | 可灵/即梦（50 参考、多视角、动作捕捉）、Runway Characters、ComfyUI、Hailuo H3 | 一致性 = 资产 + 引用 + 提示词模板 + 种子；**资产库要可搜索、可复用、带来源** |
| ⑤ 生成队列 | 提交异步任务、排队/并发、轮询或 webhook、逐镜状态、失败重试、Take 版本管理、草稿模式 | Runway（draft→enhance）、ComfyUI 队列、可灵 MCP 批量、即梦批量 | 队列是**一等 UI**：排队/运行/失败/完成/成本；支持取消、重试、只重跑失败镜、断点续跑 |
| ⑥ 时间线合成 | 视频轨/配音轨/字幕轨/音乐轨；裁剪、转场、对齐、响度；文本驱动剪辑 | 剪映、Descript、Shotstack Studio、Remotion Studio | 时间线只负责**精修与合成**；生成结果以 Take 形式进入素材箱，不直接改原镜 |
| ⑦ 导出/分发 | 多比例（16:9/9:16/1:1）、多分辨率、编码/码率、字幕烧录、平台版本 | 剪映、Runway（ProRes/PNG 序列/HDR/4K）、Canva Magic Switch | 导出是**确定性渲染**（FFmpeg/Remotion），需可复现、可批量、有进度与失败恢复 |

### 3.2 两条典型路径

- **脚本/模板驱动（轻量、快）**：Pictory / InVideo / Fliki / 剪映「AI 成片」/ 即梦工作室。用户给主题或文章 → AI 出脚本 → 自动配素材/配音/字幕 → 少量对话式修改 → 导出。优点是 5–10 分钟出片；缺点是镜头可控性弱、同质化。
- **分镜/工作流驱动（专业、可控）**：Runway Workflows / 可灵画布 / ComfyUI / LTX Studio。用户或 Agent 先搭流程与分镜 → 逐镜生成、挑 Take、重试 → 时间线精修 → 导出。优点是可控、可复用、可批量；缺点是学习成本与成本管理压力大。

**对本项目的含义**：person-workbench 的目标用户是「个人开发者/创作者」，需要的是**前者的一键体验 + 后者的可控与复用**。因此主界面不应是纯节点画布，而应是**分镜表（默认）→ 时间线（成片）→ 工作流图（复用/批量）** 的三视图。

---

## 4. 工作流编辑范式对比

### 4.1 五种范式

| 范式 | 代表 | 用户操作 | 优点 | 缺点 | 适合场景 |
| --- | --- | --- | --- | --- | --- |
| **步骤表单/向导** | InVideo、Pictory、HeyGen、Fliki、即梦工作室 | 填主题/风格/时长 → 下一步 → 生成 | 零学习成本、出片快、易做模板 | 灵活性差、难以表达分支与复用 | 新手、标准化口播/营销片 |
| **节点画布 DAG** | Runway Workflows、ComfyUI、可灵画布、Flora/Krea | 拖节点、连线、填参数、运行、看每节点输出 | 可视化依赖、可复用、可发布/分享、多模型编排 | 学习曲线陡、镜头级批量编辑不便、复杂控制流（分支/循环）难表达 | 高级用户、团队工作流、API 化 |
| **时间线（NLE）** | 剪映、Descript、Shotstack Studio、Remotion Studio | 轨道上剪/拖/裁/叠/加字幕音频 | 精确控制成片、所见即所得 | 不擅长「生成」与批量扇出 | 精修、交付、口播/教程 |
| **分镜/镜头表** | LTX Studio、即梦分镜、可灵画布、Runway Recipes | 表格/卡片编辑每镜参数、批量生成、挑选 Take | 最贴合视频生产、批量高效、成本可见 | 需要配套素材/时间线才完整 | 视频生产主界面（推荐） |
| **对话/Agent** | Descript Underlord、InVideo、可灵画布、即梦工作室、剪映 AI 助手 | 说需求 → Agent 改脚本/分镜/参数/重跑 | 低门槛、适合探索与返工 | 不可预测、难以精确控制、需要确认与回滚 | 冷启动、脚本/提示词、故障诊断 |

### 4.2 Runway Workflows：最值得研究的工程范式（✅ 官方文档）

- **节点类型**：`input`（文本/图片/视频/音频输入）、`model`（调用具体生成模型，如 Kling、Seedance、Veo、Aleph、GPT Image）、`LLM`（处理文本/JSON/决策）、`utility`（抽帧、拼接、加音频、解析 JSON 等）。
- **强类型连线**：text / image / video / audio，端口类型不匹配不能连。
- **发布与版本**：画布搭好后发布为**私有端点**，得到 workflow ID 与版本；外部用 `POST /v1/workflows/{id}` 提交输入，轮询运行状态。
- **错误与成本**：逐节点错误定位；运行结果回传成本（credits）。
- **控制流**：**不支持条件分支与循环**；需要动态行为时用 LLM 节点产出结构化 JSON，再驱动后续节点（相当于「LLM 做路由」）。
- **配套**：**Recipes**（产品广告、产品替换、多镜头视频、广告本地化等成品模板）、**Model Routers**（同一节点按请求选择不同模型，按实际所选模型计费并在响应元数据中报告模型与成本）、**Characters**（自定义角色/声音）。
- **启示**：① 工作流应是**可发布、可版本化、可被 API/Agent 调用**的资产；② 视频工作流不需要通用编程式分支/循环，**LLM 节点 + 结构化参数**已能覆盖大多数动态决策；③ 成本与逐节点错误必须回传；④ 模板（Recipes）是工作流的产品化形态。

### 4.3 ComfyUI：开源工作流的事实标准（✅ 官方文档）

- **两种 JSON**：Save 格式（带节点位置/颜色/分组/标题，用于前端重开）与 **API 格式**（`{nodeId: {inputs, class_type, _meta: {title}}}`，连线为 `[nodeId, outputIndex]`，去掉布局信息，用于程序化提交）。**API 格式是工作台与执行引擎之间最干净的契约**。
- **服务端路由**：`/prompt` 提交、`/history` 取结果、`/view` 取文件、`/upload/image` 上传、`/queue` 查看队列、`/interrupt` 中断、`/object_info` 查节点定义；WebSocket 推送执行进度。
- **可版本化/可分享**：workflow JSON 即文件，可入库、可 diff、可模板化；子图（subgraph）、节点组、模板库。
- **代价**：自定义节点生态碎片化、节点参数不稳定、单机队列、错误信息不友好；对非技术用户不友好。
- **启示**：即使我们不做节点画布，也值得把「**工作流定义 = 版本化 JSON**」作为底层数据模型，未来可导入/导出 ComfyUI API 格式或 Runway Workflows 风格 JSON。

### 4.4 时间线：不是工作流的替代，而是下游

- 剪映：AI 工具（智能剪口播、智能镜头分割、智能解说粗剪、AI 音乐、数字人、音色克隆）全部**嵌进时间线**；多时间线（≤50）、多机位（4/9）、关键帧/蒙版/调色。启示：**AI 结果要能直接落到时间线**，而不是另开一个孤立的「成片」页。
- Descript：**文本即时间线**，删字即剪、去口癖、去重录、眼神校正、Studio Sound、Underlord 协编辑、Regenerate 单段重做。启示：口播/教程类内容可以用「文稿驱动」作为时间线的另一种视图；「单段再生成」是比「整片重跑」更符合成本直觉的交互。
- Shotstack：**JSON 编辑规范 + Studio 可视化时间线 + Edit API 渲染**三件套，支持模板合并字段、Ingest API、Webhook、MCP/CLI。启示：**同一份 JSON 既能被 UI 编辑，也能被 API 渲染**，是「工作台 + Agent + 本地渲染」最合适的架构。

### 4.5 分支、循环、重试、批量

- **分支**：业界普遍不在工作流层做 if/else，而是让 LLM 输出结构化决策（Runway Workflows 用 LLM 节点；Dify/Coze 有分支节点但偏对话应用）。视频场景的分支需求主要是「失败降级」「按预算换模型」「按镜头类型选模型」——用**路由策略**表达比画分支线更简单。
- **循环**：视频的「循环」几乎总是**对镜头列表扇出（map）**：12 镜 × 每镜生成 N 个 Take。Runway 用批量提交/Recipes，可灵用 MCP/CLI 批量，ComfyUI 用队列。启示：**用「镜头列表 + 批量提交」代替循环节点**。
- **重试**：逐镜独立重试、指数退避、只重跑失败镜；Runway 逐节点错误、ComfyUI 队列；失败不丢已成功结果。
- **批量**：多版本测试（可灵「一次生成多版本测试风格」）、草稿模式（Runway draft→enhance）、批量参数扫描（ComfyUI）。

### 4.6 常见 UX 模式清单

1. **模板/工作室优先**：空白页给场景模板与示例（即梦、剪映、Pictory、可灵行业案例）。
2. **分镜表 + 批量操作**：多选镜头、批量改模型/参数/提示词、批量生成、批量重试。
3. **草稿 → 高清**：先低价低清跑通 12 镜，再逐镜高清增强（Runway draft）。
4. **单镜重生成**：保留历史 Take，横向对比，选一个进时间线（Descript Regenerate、可灵多版本）。
5. **成本前置**：提交前显示「预计耗时 + 预计费用」，运行中显示已花费，超预算暂停（Runway cost、Comfy Router estimate、即梦/可灵按秒）。
6. **任务中心**：队列/运行/失败/完成，可取消、重试、查看日志与错误原因。
7. **对话 + 结构化编辑双栏**：右边聊，左边改（Descript Underlord、可灵画布、即梦工作室）。
8. **文本驱动剪辑**：文稿/字幕与时间线联动（Descript、剪映智能剪口播）。
9. **素材库与资产卡**：角色/风格/场景作为可复用资产，带来源、版本、标签（可灵/即梦角色、Runway Characters）。
10. **发布为 API/模板**：工作流复用给团队或外部调用（Runway Workflows、ComfyUI JSON、Shotstack 模板、可灵 MCP）。

### 4.7 用户痛点（按出现频率）

| 痛点 | 表现 | 业界缓解 |
| --- | --- | --- |
| 排队慢/高峰限流 | 生成要等数分钟到数十分钟；高峰期失败 | 多供应商/多模型路由、草稿模式、异步队列 + 通知、错峰批处理 |
| 一致性差 | 角色换脸、风格漂移、场景不连戏 | 角色卡/多视角/参考图/首尾帧/种子/提示词模板、Characters、LoRA/ControlNet |
| 镜头不可控 | 运镜乱、主体变形、多镜头叙事断裂 | 分镜拆分到单镜、首尾帧、参考视频、运动笔刷/运镜控制（可灵/即梦）、逐镜重试 |
| 工作流不可复用 | 每次从零写提示词；换项目重搭 | Recipes/模板、workflow JSON、发布为 API、模板市场 |
| 成本不透明 | 积分换算复杂、不知道一条片子多少钱 | 提交前估算、逐镜成本、实际成本回传、预算上限、草稿模式 |
| 素材管理混乱 | 生成图/视频散落、命名混乱、找不到版本 | 资产库 + 镜头 ID 绑定 + Take 版本 + 标签/来源 |
| 部分失败 | 12 镜成功 10 镜，重跑全量浪费钱 | 逐镜状态机、只重跑失败、幂等键、断点续跑 |
| 音画/字幕对不齐 | 配音时长与镜头不匹配、字幕烧录麻烦 | 时间线轨对齐、TTS 时长回填、字幕轨与 ASS/SRT 渲染 |
| 模型/价格波动 | 模型下架、改名、涨价（如 Sora） | Provider 适配层、模型能力矩阵、价格目录可热更新、降级模型 |
| 导出规格繁琐 | 多平台比例/码率/字幕版本 | 导出预设、批量导出、模板化渲染（FFmpeg/Remotion/Shotstack 思路） |

---

## 5. 一致性与可控性方案

| 手段 | 说明 | 代表 |
| --- | --- | --- |
| 角色卡（Character） | 角色多视角图、面部参考、服装/配饰、音色、描述词；在镜头中引用 `characterId` | Runway Characters、可灵/即梦角色、Hailuo H3 多模态参考 |
| 风格卡（Style） | 风格参考图 + 风格描述 + 负向词 + 固定模型/参数 | 即梦风格模板、剪映模板、Runway Recipes |
| 场景/道具卡 | 场景参考图、光照、时间、机位；保证多镜头连戏 | LTX Studio、可灵画布、即梦 |
| 首尾帧 | 指定起始帧与结束帧，控制镜头过渡与动作 | 可灵、即梦、海螺、Runway 多数模型、ComfyUI（Wan/Hunyuan 等） |
| 参考图/参考视频 | 主体参考、风格参考、视频参考（动作/运镜/编辑） | Seedance 2.5（50 参考 + 视频编辑）、Kling、Veo、Hailuo H3 |
| 提示词模板 + 变量 | 分镜字段（景别/运镜/光线/情绪）拼装提示词，保持结构一致 | 即梦/可灵 Prompt Skill、ComfyUI 工作流、Runway Recipes |
| 种子与参数锁定 | 固定 seed、步数、CFG、模型版本；重跑可复现 | ComfyUI、Runway（部分模型）、开源模型 |
| Take/版本 | 每次生成保留为 Take，带参数快照、成本、评分；可对比、可回滚 | 可灵多版本、Descript、剪映版本 |
| 后期一致性 | 统一调色 LUT、字幕样式、配音音色、响度标准 | 剪映、Descript、Adobe |

**对本项目的建议**：在数据模型中显式建立 `Character` / `Style` / `Scene` 资产实体与 `shot.characterRefs[]`，把「提示词拼装」做成确定性的模板函数（可在 UI 预览最终提示词），并把种子/模型版本/参数快照写入每个 Take。**这比在 Agent 对话里反复描述角色更可靠，也便于模板复用。**

---

## 6. 生成队列、任务编排与成本设计

### 6.1 队列与任务状态机

推荐状态：`draft → queued → running → succeeded / failed / canceled`，外层镜头聚合状态：`待生成 / 生成中 / 待挑选 / 已选定 / 需重试`。

必备能力：
- **幂等提交**：客户端生成 `idempotencyKey`（镜头 ID + 参数哈希 + 版本），重复点击/重连不重复扣费（Comfy Router、Runway、Stripe 式做法）。
- **并发与限流**：按供应商限制并发（如 2–4 并发），队列按优先级/项目排序；避免触发 429。
- **超时与重试**：有限重试（指数退避 + 抖动），区分可重试（5xx/超时/限流）与不可重试（内容审核/参数错误/余额不足）；只重跑失败镜。
- **部分成功**：逐镜独立结果，不因一镜失败阻塞整片；「跳过此镜」/「换模型重试」。
- **断点续跑与重启恢复**：任务与结果落盘（本地 JSON/SQLite），应用重启后恢复排队/对账运行中任务（视频任务 10 分钟级，必须能恢复）。
- **进度与通知**：长任务进度（提交/排队/生成中/下载中/后处理），系统通知与手机远程查看（契合项目 P1/P2 规划）。
- **取消**：取消排队任务；运行中任务尽力取消（若供应商不支持则标记为「丢弃结果」）。

### 6.2 成本模型

- **计价维度**：模型 × 时长（秒）× 分辨率（480p/720p/1080p/2K/4K）× 音频（有/无）× 参考输入（图/视频/音频） × 专业格式（ProRes/HDR） × 批量/草稿折扣。
- **估算公式**：`单镜预估 = Σ(节点成本) = 生成秒数 × 每秒单价 × 倍率 + 输入视频/参考费 + 后处理费`；整片 = Σ 镜头 × 预期重试系数（建议默认 1.3–1.5）。
- **三重成本可见**：提交前预估（逐镜 + 整片 + 耗时）、运行中已花费、完成后实际成本（以供应商回传为准，记录到台账）。
- **预算护栏**：项目预算上限、单次提交上限、超限二次确认、失败重试上限；「草稿模式」先低清跑通再高清增强。
- **耗时估算**：按模型基准（如 5 秒 720p 约 1–3 分钟）+ 并发数 + 排队系数；UI 显示「预计 6 分 20 秒」这类具体值，并随实际运行修正。

### 6.3 定价参考（2026-12-15 抓取，✅ Runway 官方定价页）

Runway 以 credits 计价（$0.01/credit），按秒计费；下表为其转售/聚合模型的部分单价（credits/秒），可作为「多模型成本矩阵」的量级参照：

| 模型 | 480p | 720p | 1080p | 2K | 4K | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| Seedance 2.5 | 20 | 30 | 68 | — | 110 | 输入视频另计（10/15/34/57）；5 秒 4K = 550 credits ≈ $5.50 |
| Seedance 2.5 Flash | 13 | 20 | — | — | — | 低价档 |
| Kling 4.5 | 6.6（draft） | — | 24.6 | — | — | draft 低价试错 |
| Kling 4.0 | — | 15.7（促销 12.56） | 23.5 | — | — | |
| Kling 3.0 | — | 9（无音频）/13（有音频） | 12 / 17（Pro） | — | — | 标准/Pro 两档 |
| Hailuo 3 | — | 10（768p） | — | 15（2K） | — | 参考图/关键帧 +2/张 |
| Veo 3.1 | — | — | — | — | — | 有音频 40，无音频 20 |
| Veo 3.1 Fast | — | — | — | — | — | 有音频 15，无音频 10 |
| Wan3 / HappyWan | 5 | 10 | 20 | — | — | |
| Gen-4.5 / Gen-4 Turbo | — | — | 12 / 5 | — | — | |
| Aleph 2.0 | — | — | 28 | — | — | 视频编辑/参考 |
| 专业格式 | ProRes / PNG 序列 +5 cr/s；HDR +20 cr/s | | | | | |

即梦（✅ 官网促销价）：Seedance 2.5 720P 带参考视频 ¥0.42/秒、2.5 Flash 720P ¥0.13/秒、Seedance Audio 1.5 ¥1.57/分钟（参考视频输入）或 ¥0.31/分钟、HappyWan 720P ¥0.22/秒、Kling 4.5 1080P 5.6 折、Pixverse V7 720P 7.5 折；年费折算低至 ¥0.16/秒。

> 注意：价格随时变动，且不同平台「秒」的口径（含音频/不含音频、是否含输入视频、是否有最低时长）不同。工作台应把价格做成**可配置目录**（模型/版本/单价/货币/生效时间/来源 URL），而不是硬编码。

---

## 7. AI 视频模型 API 现状（2025–2026）

### 7.1 能力维度

- **输入形态**：文生视频（T2V）、图生视频（I2V）、首尾帧、参考图（主体/风格）、参考视频（动作/运镜/编辑）、多模态参考（图+视频+音频）、视频编辑/延长（extend）、对口型/数字人、视频翻译。
- **输出规格**：时长 5s/10s 为主流，向 15s–30s 及「超长生成」演进（Seedance 2.5 超长生成、Hailuo H3 15s、Kling 3.0 30s ◐）；分辨率 480p→720p→1080p→2K/4K；比例 16:9 / 9:16 / 1:1 / 4:3 / 21:9；帧率 24/30fps；音频（原生同步对白/音效：Veo 3.1、Sora 2、Seedance 2.5、Kling 3.0 有声版、Hailuo H3）。
- **异步模式**：提交返回 task/job id → 轮询或 webhook → 取结果 URL（通常 24h 保留，如 Comfy Router）；超时 10 分钟级；需重试/幂等。
- **内容审核**：提示词与生成结果双重审核，失败通常不可重试，需要明确错误码与用户提示。

### 7.2 代表性模型/平台对照

| 模型/平台 | 输入 | 时长/规格 | 音频 | 定价口径 | 来源/备注 |
| --- | --- | --- | --- | --- | --- |
| **Runway 聚合**（Gen-4.5、Aleph 2.0、Kling 4.x、Seedance 2.5、Veo 3.1、Wan3、Hailuo 3 等） | 文/图/首尾帧/参考/视频编辑 | 5–10s；480p–4K；含 ProRes/HDR | 部分模型支持 | credits/秒，按模型×分辨率×音频；响应回传成本 | ✅ `docs.dev.runwayml.com` |
| **可灵 Kling** | 文/图/首尾帧/参考/视频编辑/多模态 | 5/10s 为主；1080p；3.0 系列 ◐ 30s | 3.0 有声版；数字人/对口型 | 积分/按秒；4.5 1080P 促销 5.6 折（即梦口径） | ✅ `klingai.com`；◐ 版本 |
| **即梦 Seedance 2.5 / 2.5 Flash** | 文/图/首尾帧/最多 50 参考/视频编辑/超长 | 720p–4K | 原生音频（Seedance Audio 1.5） | ¥0.42/s（2.5 720P 参考视频）、¥0.13/s（2.5 Flash 720P） | ✅ `jimeng.jianying.com` |
| **海螺 Hailuo H3** | 文/图/首尾帧/多模态参考（9 图/3 视频/3 音频 ◐） | 15s、2K、24fps | 支持 | 平台积分；开源可自托管（8–12GB 显存 ◐） | ✅ `hailuoai.com/h3-open` |
| **Google Veo 3.1 / Fast** | 文/图/首尾帧/参考 | 5–8s ◐；720p/1080p | 原生音频 | $0.40/s（含音频）、$0.20/s；Fast $0.15/$0.10（Runway 转售） | ✅ Runway 定价；✗ Google 文档 |
| **Sora 2（OpenAI）** | 文/图 | 5–10s ◐ | 同步对白/音效 | 订阅/API | ✅ `openai.com/index/sora-2/`；**消费级产品 2026-04-26 起下线（页面提示）**，API 可用性存疑 |
| **开源：Wan2.x / HunyuanVideo / CogVideoX / LTX-Video** | 文/图/首尾帧（视模型） | 5s 左右；480p–720p+；显存 8–24GB+ | 一般无 | 自托管（GPU 成本） | ◐ 项目 README；本地 ComfyUI 集成 |
| **Comfy Router（聚合 API）** | 统一 API + content roles；支持 omni 参考/编辑/延长 | 按模型；duration/ratio/resolution | 按模型 | 按模型 credits；`estimate_credits` 预估；24h 结果保留 | ✅ `router.comfy.org` |

### 7.3 接入侧的关键结论

1. **能力矩阵比「模型列表」更重要**：同一模型对不同输入（首尾帧/参考/音频/编辑）支持不一，必须在 Provider 层声明能力（`supportsFirstLastFrame`、`supportsReferenceImages`、`supportsAudio`、`maxDuration`、`allowedRatios`、`resolutions`、`pricing`），UI 据此禁用/提示，而不是让用户提交后报错。
2. **统一任务抽象**：`submit → poll/webhook → fetch asset → normalize`；错误分类（限流/审核/参数/余额/服务异常）决定是否重试。
3. **结果持久化**：供应商 URL 有有效期（常见 24h），必须下载到本地项目素材库并记录来源、哈希、参数快照。
4. **模型目录热更新**：模型名/价格/下线状态变化快（Sora 是最极端的例子），应允许从本地配置或远端目录更新，并保留「历史版本可复现」。
5. **合规**：国内模型需注意内容审核与备案；商用素材授权、肖像/声音克隆授权、AI 生成内容标识（水印/元数据）需在工作台提示与记录。

---

## 8. 技术参考：可复用的开源方案

| 方案 | 定位 | 可复用点 | 注意点 |
| --- | --- | --- | --- |
| **ComfyUI** | 节点式生成引擎 | workflow JSON（API 格式）作为工作流契约；`/prompt`、`/history`、`/view`、`/upload/image`、WebSocket 进度；自定义节点生态；本地模型（Wan/Hunyuan/LTX/Hailuo H3） | 单机队列、自定义节点依赖重、参数易变；适合作为「本地执行器」而非主 UI |
| **FFmpeg** | 音视频处理事实标准 | 拼接、裁剪、转场、叠加、字幕（ASS/SRT）、混音、响度、转码、硬件编码；`filter_complex` 可表达完整合成 | 需要处理构建/许可（LGPL/GPL）、Windows 路径与字体、进度解析；建议随应用分发或像 Git 一样检测+引导 |
| **Remotion** | React 组件化视频渲染 | 用 React 写片头/字幕/数据驱动模板；Player/Studio 预览；参数化渲染；Lambda/SSR；Agent Skills；OpenTimelineIO 导入 | 需 Node 与浏览器渲染环境；公司许可需按官网确认；更适合「模板化/数据驱动」成片，不适合重剪辑 |
| **Shotstack** | 云端视频编辑/渲染 API | **JSON 编辑规范 + Studio 可视化时间线 + Edit API 渲染**；模板合并字段；Ingest API；Webhook；MCP/CLI；n8n/Make/Zapier | 云服务、按渲染分钟计费；其架构（JSON 单一事实源 + UI + 渲染器）可本地化借鉴 |
| **MoviePy** | Python 脚本化剪辑 | 快速原型、拼接/字幕/音频合成；Python 生态 | 大视频性能与内存一般，维护节奏慢；适合脚本验证而非桌面生产 |
| **n8n** | 工作流自动化 | 节点/触发器/重试/错误工作流/队列模式/凭证管理；workflow JSON 可导出 | 偏集成自动化，非视频专用；可借鉴「错误分支 + 队列模式 + 凭证」 |
| **Dify** | LLM 应用/工作流平台 | workflow/chatflow、DSL 导入导出、日志、标注、MCP、市场 | 偏文本/Agent 应用；其「DSL + 日志 + 版本」思路可借鉴 |
| **Coze（扣子）** | Bot/工作流平台 | 插件、工作流、知识库、多 Agent、多渠道发布（◐ 已更名/调整） | 国内生态；闭源；可借鉴「插件 + 工作流」产品化 |
| **MCP / Agent Skills** | Agent 工具编排 | Runway Agent Skills + MCP、ComfyUI MCP、Descript API+MCP、Shotstack MCP、可灵 MCP/CLI、剪映 MCP：把「生成/查询/取消/估算」暴露为工具，Agent 通过工具驱动工作流 | 需要鉴权、幂等、预算护栏、人工确认；工具描述要稳定、可发现 |
| **OpenTimelineIO** | 时间线交换格式 | Remotion 等支持导入；未来可与剪映/达芬奇交换 | 生态仍在发展；可作为导出格式选项 |

### 8.1 推荐的本地技术栈（供参考）

- **UI**：React + 现有设计系统（`design/dev-workbench-prototype/tokens.css` 体系）；分镜表用虚拟列表；时间线用 Canvas/DOM 混合（先做轻量轨，不追求专业 NLE 的 50 轨）；工作流图用 React Flow（若做节点视图）。
- **状态/数据**：项目目录内 JSON（`project.json`、`shots/*.json`、`workflow.json`、`tasks.json`、`costs.json`）+ 资产目录；大文件与 SQLite 可选；所有写入带 `revision` 乐观锁。
- **执行**：主进程/插件宿主 Node 进程负责队列与 FFmpeg；渲染任务用子进程 + 进度解析；Electron `powerSaveBlocker` 防止休眠；崩溃后可恢复。
- **渲染**：MVP 用 FFmpeg（拼接 + 字幕 + 音频混音 + 转码）；模板化片头/数据驱动成片可后续接 Remotion；不建议 MVP 引入 Shotstack 云渲染（隐私/成本/离线）。
- **Agent 集成**：通过 DSH Host API/插件工具暴露 `video.*` 工具（见 §9.4）；右侧 DSH 会话负责对话与编排，左侧工作台负责结构化数据与可视化。

---

## 9. 对 person-workbench 的启示

### 9.1 现有约束与可复用资产

- **架构**：Electron + Vite + React；主进程拉起 `@deepseek-ai/dsh`；右侧 `<webview>` 嵌官方 DSH Web UI；左侧原生工作台经主进程 IPC 调 `dsh-dev-workbench` Host API（`plugins/dsh-dev-workbench`）。壳保持薄，不 fork DSH UI。
- **已有先例**：设计工作台（`design/dev-workbench-prototype/10-design.html`、`docs/设计/AI原型工作台设计-2026-12-07.md`）已经验证「左侧原生工作台 + 独立 HTML 原型 + 右侧 DSH 会话」的模式；`design/video-workbench-prototype/` 已出现 `01-workflow.html`、`02-storyboard.html`（2026-12-15 观察到的并行原型，含工作流画布、分镜、成片、素材、模板与任务视图，以及运行预估「12 镜 · 6 分 20 秒 · ¥43.20」），与本文方向一致。
- **项目/工作区**：左栏目录通过插件 `/session` 登记 workspace 并复用映射；视频项目应直接落在一个工作区目录（如 `<project>/video/`），复用文件树、预览、终端、Git 与项目记忆，不另建项目体系。
- **安全存储**：SSH/密钥走 `safeStorage`；视频供应商 API Key 必须同样走 `safeStorage`，不落明文、不进日志。
- **既有边界**：`docs/项目发展计划.md` 明确「独立模型接入不列为本轮交付项」；「桌面保管源码、运行工具并执行 AI 任务；手机负责发起、查看、回答和验收」。视频工作台是桌面端新场景，**模型接入应作为工作台作用域的「视频供应商」能力**，而不是通用模型路由平台；手机端可复用 P1/P2 的任务/事件/验收通道查看进度与成片。

### 9.2 产品形态建议：混合式三视图

**推荐：分镜表为主 + 时间线成片 + 轻量工作流图（可复用模板）**，而不是纯节点画布或纯时间线。

| 视图 | 角色 | 核心交互 | MVP 取舍 |
| --- | --- | --- | --- |
| **① 分镜 / 镜头表**（默认主界面） | 视频生产的「单一事实源」 | 一行一镜：镜号、时长、景别、运镜、画面提示词、旁白、参考图/首尾帧、角色、模型、状态、成本、Take；多选批量改参数/生成/重试；右侧抽屉编辑单镜与最终提示词 | **必做** |
| **② 时间线 / 成片** | 精修与合成 | 视频轨（Take）、配音轨、字幕轨、音乐轨；裁剪/对齐/转场/音量；预览；导出 | MVP 做「轻量时间线」：按镜头顺序自动拼接 + 配音 + 字幕 + 音乐，支持替换 Take、调时长/顺序、裁切；不做多轨特效 |
| **③ 工作流图**（编排/复用） | 可复用模板与批量扇出 | 节点：输入 → 脚本 → 分镜 → 画面/配音/音乐（扇出）→ 合成；节点显示模型、状态、成本；运行整图或单节点；保存为模板 | MVP 先做「**步骤条/只读流程图 + 模板**」，P2 再升级为可连线画布 |
| **④ 任务与成本中心** | 队列与台账 | 排队/运行/失败/完成；逐镜进度；重试/取消；预估 vs 实际成本 | **必做** |
| **⑤ 素材/资产库** | 角色/风格/场景/生成结果 | 标签、来源、镜头绑定、Take 版本、搜索、复用 | **必做（轻量）** |

**为什么不是纯节点画布**：① 目标用户（个人开发者/创作者）要的是成片效率，节点画布学习成本高；② 视频的批量单位是「镜头」而不是「节点」，表格/卡片更高效；③ 节点画布在参数多、提示词长时排版与可读性差；④ 但节点图在「复用、多模型路由、批量扇出、向他人解释流程」上有独特价值，因此保留为**工作流视图/模板**，并在数据层用版本化 JSON 表达。

**为什么不是纯时间线**：时间线擅长精修，不擅长生成、批量与成本控制；生成任务需要独立的镜头表与队列。

### 9.3 工作流如何被编辑（建议的渐进路线）

1. **M0/M1：步骤条 + 表单**：固定流水线「主题 → 脚本 → 分镜 → 画面 → 配音 → 合成」，每步可编辑参数、可重跑、可跳过；对应即梦工作室/Pictory 的「模板 + 表单」。
2. **M2：模板化工作流 JSON**：把流水线固化为 `workflow.json`（节点/边/参数/模型策略/预算），支持另存为模板、导入导出、按项目覆盖参数；对应 Runway Recipes + ComfyUI workflow JSON。
3. **M3：可视化节点画布**：在 JSON 之上提供 React Flow 画布（编辑连线、增删节点、单节点运行、查看输出）；支持「扇出到镜头列表」「按镜头类型路由模型」「失败降级」；不做通用 if/else/loop，用路由策略与镜头列表表达。
4. **分支/循环**：用「路由规则」（如 `if 镜头类型=特写 → 模型 A；预算不足 → 降级 B`）与「批量扇出」表达；高级用户可用 LLM 节点输出 JSON 决策（Runway 范式）。
5. **重试/批量**：逐镜状态机、幂等键、只重跑失败、草稿→高清、多 Take 对比。

### 9.4 与 DSH Agent 的分工

| 职责 | DSH Agent（右侧对话） | 视频工作台（左侧原生） |
| --- | --- | --- |
| 冷启动 | 问清主题/受众/时长/风格/预算；给 2–3 个创意方向与分镜草案 | 展示模板/表单，接收草案并写入项目文件 |
| 脚本/分镜 | 生成/改写分镜表（结构化 JSON）、提示词、旁白、字幕文案 | 分镜表编辑、批量修改、校验字段、绑定资产 |
| 参数与模型 | 建议模型/参数/时长/比例；解释成本与耗时 | 能力矩阵校验、禁用不支持的组合、显示预估 |
| 执行 | 调用 `video.runWorkflow` / `video.submitShots`（需预算确认） | 队列、进度、失败重试、成本台账、取消 |
| 一致性 | 建议角色卡/风格卡/参考图；检查跨镜一致性 | 资产库、角色/风格引用、Take 版本对比 |
| 成片 | 建议剪辑顺序、配音/音乐/字幕方案；诊断问题 | 时间线、预览、导出 |
| 失败处理 | 读错误日志，提出降级/改写提示词/换模型 | 展示错误、允许重试/跳过/换模型 |
| 项目管理 | 复用 DSH 会话、项目记忆、任务/事件 | 项目文件、素材、导出产物、版本 |

**原则**：
- **单一事实源在左侧项目文件**，Agent 通过**类型化工具**读写（带 `revision` 校验），不直接改 UI 状态或自由编辑 HTML。
- **花费需人工确认**：Agent 发起批量生成前，工作台弹出/展示预估（镜头数、时长、预计费用、耗时），用户确认后执行；支持「自动通过」阈值设置。
- **对话出方案、左侧确认落盘**：避免「聊了半天没写进项目」；每次 Agent 写入都显示 diff/变更摘要，可撤销。
- **右侧不重复造聊天**：沿用官方 DSH Web UI 与 `person-workbench:open-session` 桥；视频工作台只通过插件工具/事件与 DSH 交互。
- **工具清单建议**（插件 Host API 暴露）：`video.getProject`、`video.updateProject`、`video.upsertShots`、`video.getAssets`、`video.submitShots`、`video.retryJobs`、`video.cancelJobs`、`video.estimateCost`、`video.getJobs`、`video.renderTimeline`、`video.export`、`video.saveTemplate`、`video.listTemplates`。

### 9.5 数据模型（建议最小集）

```
Project(video)
 ├─ meta: title, ratio, targetDuration, style, budgetLimit, currency
 ├─ workflowRef: templateId + version + params（workflow.json）
 ├─ characters[]: id, name, refImages[], voiceId, description, promptSnippet
 ├─ styles[] / scenes[]: id, refImages[], promptSnippet
 ├─ shots[]: id, index, durationSec, shotSize, cameraMove, prompt, negativePrompt,
 │           narration, subtitle, characterRefs[], styleRefs[], sceneRefs[],
 │           firstFrameAssetId?, lastFrameAssetId?, model, params, status, selectedTakeId?
 ├─ takes[]: id, shotId, assetId, provider, model, paramsSnapshot, seed, cost, durationMs, createdAt, rating?
 ├─ jobs[]: id, shotId, takeId?, provider, idempotencyKey, status, progress, errorCode, errorMessage, costEstimate, costActual, startedAt, finishedAt
 ├─ timeline: tracks[{type: video|audio|subtitle|music, clips[{assetId|takeId, start, duration, ...}]}]
 ├─ assets[]: id, kind(image|video|audio|subtitle), path, hash, source, tags[], createdAt
 └─ exports[]: id, path, preset, status, createdAt
```

- **落盘位置**：`<workspace>/video/project.json`（或按项目根目录约定），资产在 `<workspace>/video/assets/`，导出在 `<workspace>/video/exports/`；大文件不入 Git，可在 `.gitignore` 建议中排除。
- **版本与撤销**：每次写入带 `revision` 与操作日志（谁改的：用户/Agent）；关键操作可回滚。
- **可复现**：Take 保存参数快照 + 模型版本 + 提示词全文 + 种子；导出记录所用 Take 与时间线版本。

### 9.6 多模型接入与「独立模型接入」边界的协调

- **Provider 适配层**：`VideoProvider` 接口（`capabilities`、`estimateCost`、`submit`、`poll`、`cancel`、`fetchResult`、`mapError`），先接 1–2 家（建议：**可灵或即梦**，国内可直连、按秒计价清晰；或 **Runway** 聚合 API，一个 Key 覆盖多模型但需外网与美元计费；本地 **ComfyUI** 作为可选执行器）。
- **模型能力矩阵**：模型/版本/输入能力/时长/比例/分辨率/音频/价格/来源 URL/生效时间；UI 据此过滤与提示；支持「降级模型」配置。
- **密钥**：`safeStorage` 加密存储，按 Provider 分条；不写日志、不回显；导出/分享项目时剥离密钥。
- **路由策略**：默认模型、按镜头类型、按预算、按质量档（草稿/标准/高清）；路由结果记录到 Take，便于复现与对账。
- **边界**：不建设通用 LLM 模型路由（继续由 DSH 提供）；视频供应商配置属于视频工作台设置页的「供应商与密钥」，作为工作台扩展而非平台级模型中心。若后续要支持团队共享/计费，再抽象到控制面（P4）。

### 9.7 MVP 范围与分阶段路线

| 阶段 | 目标 | 范围 | 不做 | 验收标准 |
| --- | --- | --- | --- | --- |
| **M0 原型验证**（1–2 周） | 验证三视图与闭环 | 工作流/分镜/时间线原型（已有 `design/video-workbench-prototype/` 可迭代）；单 Provider 打通 1 镜生成；成本预估展示 | 不做队列持久化、不做多模型、不做配音字幕 | 用真实 API 生成 1 条 5s 视频并落到素材库；UI 走通「主题→分镜→生成→预览」 |
| **M1 可用闭环**（3–5 周） | 「一句话到 MP4」 | 项目文件与数据模型；脚本/分镜（Agent + 表格编辑）；逐镜生成 + 队列（并发/重试/取消/持久化）；Take 版本；轻量时间线（拼接/顺序/时长/替换 Take）；TTS 配音 + 字幕（SRT/ASS）+ 背景音乐；FFmpeg 导出；成本台账；模板（产品种草/口播/教程） | 不做自由节点画布、不做多轨特效、不做角色多视角、不做团队协作、不做手机端 | 12 镜 45 秒成片可完整导出；中途失败可只重跑失败镜；预估与实际成本误差 < 20%；应用重启任务可恢复 |
| **M2 可控与复用**（4–6 周） | 一致性与多模型 | 角色卡/风格卡/场景卡；首尾帧/参考图；草稿→高清；多 Provider + 能力矩阵 + 路由策略；工作流 JSON 模板导入导出；分镜批量参数扫描；失败降级；导出预设（16:9/9:16/1:1、720p/1080p） | 不做通用 if/else 工作流引擎；不做本地模型训练 | 同一角色跨 5 镜外观一致（人工评分）；换模型/换比例可批量重跑；模板跨项目复用 |
| **M3 画布与生态**（6–8 周） | 高级编排与扩展 | 节点画布（React Flow）编辑工作流 JSON、单节点运行、扇出；分支用路由规则；MCP/插件工具开放给 DSH/外部；可选 ComfyUI 本地执行器；素材库语义搜索；多语言配音/翻译；批量导出 | 不做完整 NLE、不做多机位、不做自建模型托管 | 用户可搭一条含「按镜头类型选模型 + 失败降级」的工作流并保存为模板；外部 Agent 可经工具驱动完整流程 |
| **M4 协作与远程** | 对齐 P1–P4 | 手机查看进度/成片/成本、审批花费；团队模板与项目共享；审计与预算；离线任务 | — | 手机端可验收成片与花费；团队项目隔离 |

> 关键取舍：**M1 必须打通真实 Provider + FFmpeg 导出 + 成本台账**（这三件事决定「是不是能用」）；**画布、角色多视角、多模型路由放 M2/M3**（决定「好不好用、能不能复用」）。

### 9.8 关键风险与应对

| 风险 | 说明 | 应对 |
| --- | --- | --- |
| **模型 API 高波动** | 模型下架/改名/涨价（Sora 消费级下线是极端案例）；国内外网络与支付差异 | Provider 适配层 + 模型目录热更新 + 至少 2 家可切换；保留「手动导入素材」兜底；文档记录可用性日期 |
| **成本失控** | 扇出 × 重试 × 4K/长时长；用户对按秒计价无直觉 | 提交前预估 + 预算上限 + 超限确认 + 草稿模式 + 实际成本回传；默认 720p/5s；限制单次批量 |
| **一致性不达预期** | 角色/风格漂移导致反复重生成，成本与挫败感双高 | 资产卡 + 首尾帧/参考图 + 提示词模板 + 固定种子 + Take 对比；UI 明确「一致性是概率性的」，提供快速换参考/换模型 |
| **长任务与离线** | 生成 10 分钟级；应用关闭/断网/休眠 | 任务持久化 + 幂等 + 重启对账；`powerSaveBlocker`；下载重试；供应商 URL 24h 过期前落盘 |
| **与 DSH 分工不清** | Agent 与手动编辑互相覆盖；聊天结果不落盘 | 左侧为单一事实源；Agent 走类型化工具 + revision 校验 + 变更摘要/撤销；花费需确认；右侧不重造聊天 |
| **范围膨胀** | 容易做成「剪映 + ComfyUI + Runway」大杂烩 | 严格按 M1 闭环验收；节点画布/多轨/团队后置；MVP 只支持「顺序拼接 + 配音 + 字幕 + 音乐」 |
| **媒体文件体积与管理** | 视频/图片资产迅速膨胀；项目目录污染 | 资产库 + 哈希去重 + 清理策略（未选中 Take 可归档）+ 导出目录约定；Git 忽略媒体 |
| **渲染与导出稳定性** | 字体/编码/字幕/音画同步/Windows 路径 | FFmpeg 封装固定参数与测试样例；字体随包或系统回退；导出前校验；失败可重试 |
| **合规与安全** | 内容审核、版权、肖像/声音克隆、AI 标识、密钥泄漏 | 密钥 `safeStorage`；审核错误明确提示；生成内容元数据/水印选项；授权提示；日志脱敏 |
| **许可** | FFmpeg 构建许可、Remotion 商业许可、字体/音乐版权 | 记录依赖许可；Remotion 仅在确认许可后引入；内置素材标明授权 |
| **平台性能** | Electron 渲染进程承载大列表/时间线/视频预览 | 虚拟列表、缩略图缓存、预览转码、重活放主进程/子进程 |

### 9.9 验收指标（建议）

- **效率**：从输入主题到可预览成片的中位耗时；从修改分镜到重跑完成的时间。
- **质量**：单镜首次可用率（进入时间线的 Take 比例）、平均重生成次数、跨镜角色一致率（人工抽检）。
- **成本**：单分钟成片成本、预估 vs 实际偏差、超预算拦截次数。
- **可靠性**：任务成功率、失败重试成功率、重启恢复成功率、导出成功率。
- **复用**：模板使用率、跨项目复用次数、工作流 JSON 导入导出成功率。
- **体验**：Agent 写入被撤销率、用户手动接管率、首屏到首次生成点击路径长度。

---

## 10. 值得借鉴的 5 个产品做法（排序）

1. **Runway Workflows + Model Routers + Recipes**：工作流 = 可发布/可版本化的节点图；模型路由按请求选模型并回传实际成本；Recipes 把工作流变成成品模板。→ 我们的 `workflow.json` + 模板库 + 成本回传。
2. **可灵「画布 + Agent 共创 + 节点灵活编辑 + MCP/CLI 批量」**：同一个项目里既有对话共创，又有节点级灵活编辑，还能让 Agent 批量调度多版本。→ 右侧 DSH 对话 + 左侧工作流/分镜 + 批量工具。
3. **剪映：AI 工具嵌入专业时间线**（智能剪口播、智能镜头分割、智能解说粗剪、多时间线、多机位、音色克隆、Skill/MCP 生态）。→ 时间线是最终交付面，AI 结果必须能一键落到时间线；先做「镜头顺序 + 配音 + 字幕 + 音乐」的轻量时间线。
4. **Descript：文本驱动编辑 + Underlord 协编辑 + 单段 Regenerate**。→ 口播/教程场景的「文稿视图」与「单镜/单段重生成」；比整片重跑更省成本、更符合直觉。
5. **即梦「工作室」与按秒透明定价 + 草稿/多模型同台**：按场景（短剧/营销/动效）给模板与 Agent，积分与按秒价并存，多模型同台按需选。→ 我们的模板中心 + 模型能力矩阵 + 预估/台账。

**补充借鉴**：Pictory 的「脚本/文章 → 成片」向导（M1 模板）、Shotstack 的「JSON 单一事实源 + Studio + 渲染 API」（架构分层）、ComfyUI 的「API 格式 JSON + 队列/历史」（本地执行器与导入导出）、Hailuo H3 的「官方 Prompt Skill + 开源模型 + 社区导演台工作流」（Prompt 模板与本地模型）。

---

## 11. 参考链接

> 抓取日期：2026-12-15。标 ✗ 的链接本次未能成功抓取，仅作入口参考。

### 产品与官方文档
- Runway 开发者文档（Workflows、Models、Pricing、Characters、Agent Skills）：https://docs.dev.runwayml.com/ ；https://docs.dev.runwayml.com/guides/workflows/ ；https://docs.dev.runwayml.com/guides/pricing/ ；https://docs.dev.runwayml.com/guides/models/ ；https://docs.dev.runwayml.com/guides/characters/ ；https://docs.dev.runwayml.com/guides/agent-skills/
- Runway Agent Skills（GitHub）：https://github.com/runwayml/agent-skills
- 可灵 Kling：https://www.klingai.com/ ；https://kling.ai/ ；开发者平台入口：https://app.klingai.com/
- 即梦（Seedance）：https://jimeng.jianying.com/
- 海螺 Hailuo / H3 开源生态：https://hailuoai.com/ ；https://hailuoai.com/h3-open
- 剪映：https://www.capcut.cn/ ；Skill/MCP 广场：https://www.capcut.cn/skills ；MCP 插件页：https://www.capcut.cn/skills?page=mcp
- Descript：https://www.descript.com/ ；Underlord：https://www.descript.com/underlord ；定价：https://www.descript.com/pricing
- Pictory：https://pictory.ai/ ；Agentic AI video workflow：https://pictory.ai/agentic-ai-video-workflow ；定价：https://pictory.ai/pricing
- Adobe Firefly：https://www.adobe.com/products/firefly.html ；合作模型：https://www.adobe.com/products/firefly/partner-models.html
- Sora（OpenAI）：https://openai.com/index/sora-2/ ；平台文档（✗ 403）：https://platform.openai.com/docs/guides/video-generation
- Google Veo / Flow（✗ 本次未能直抓）：https://ai.google.dev/gemini-api/docs/video ；https://flow.google.com/
- LTX Studio（✗）：https://ltx.studio/ ；LTX-Video（开源）：https://github.com/Lightricks/LTX-Video
- HeyGen（✗）：https://www.heygen.com/ ；InVideo（✗）：https://invideo.io/ ；Fliki（✗）：https://fliki.ai/
- Krea（✗）：https://www.krea.ai/ ；Flora（✗）：https://www.flora.ai/ ；OpenArt（✗）：https://openart.ai/ ；Freepik（✗ 403）：https://www.freepik.com/ai/video-generator ；Higgsfield（✗ 截断）：https://higgsfield.ai/ ；Pika（✗）：https://pika.art/ ；Luma（✗）：https://lumalabs.ai/ ；Canva Magic Studio（✗ 403）：https://www.canva.com/magic-studio/

### 开源与技术参考
- ComfyUI：https://github.com/comfyanonymous/ComfyUI ；文档：https://docs.comfy.org/ ；API 格式/工作流 JSON：https://docs.comfy.org/development/api-development/workflow-api-format ；服务端路由：https://docs.comfy.org/development/comfyui-server/comms_routes ；Agent 工具：https://docs.comfy.org/development/agent-tools/overview
- Comfy Router（统一模型 API）：https://router.comfy.org/quickstart ；错误：https://router.comfy.org/errors ；MCP：https://router.comfy.org/mcp
- FFmpeg：https://ffmpeg.org/ ；滤镜文档：https://trac.ffmpeg.org/wiki/FilteringGuide
- Remotion：https://www.remotion.dev/docs/ ；Agent Skills：https://www.remotion.dev/docs/agent-skills ；Player：https://www.remotion.dev/docs/player ；Lambda：https://www.remotion.dev/docs/lambda ；Studio：https://www.remotion.dev/docs/studio ；Editor Starter：https://www.remotion.dev/docs/editor-starter ；Timeline：https://www.remotion.dev/docs/timeline ；OpenTimelineIO：https://www.remotion.dev/docs/opentimelineio ；许可：https://www.remotion.dev/license
- Shotstack：https://shotstack.io/docs/ ；Studio：https://shotstack.io/docs/guide/studio/ ；Studio SDK：https://shotstack.io/docs/guide/studio-sdk/ ；Ingest：https://shotstack.io/docs/guide/ingest/ ；MCP：https://shotstack.io/docs/guide/mcp/ ；CLI：https://shotstack.io/docs/guide/cli/ ；Director：https://shotstack.io/docs/guide/director/
- MoviePy：https://zulko.github.io/moviepy/ ；https://github.com/Zulko/moviepy
- n8n 文档：https://docs.n8n.io/
- Dify 文档：https://docs.dify.ai/ ；工作流：https://docs.dify.ai/en/guides/workflow/ ；DSL：https://docs.dify.ai/en/guides/workflow/dsl ；MCP：https://docs.dify.ai/en/guides/workflow/mcp
- Coze（扣子）：https://www.coze.cn/ ；国际版：https://www.coze.com/
- MCP 协议：https://modelcontextprotocol.io/
- 开源模型：Wan2.2：https://github.com/Wan-Video/Wan2.2 ；HunyuanVideo：https://github.com/Tencent-Hunyuan/HunyuanVideo ；CogVideoX：https://github.com/THUDM/CogVideo ；LTX-Video：https://github.com/Lightricks/LTX-Video ；Hailuo H3：https://hailuoai.com/h3-open

### 本仓库相关文件
- 项目发展计划：`docs/项目发展计划.md`
- 功能设计：`docs/设计/功能设计-2026-12-07.md`；架构约束：`docs/设计/架构约束-2026-12-07.md`；AI 原型工作台设计：`docs/设计/AI原型工作台设计-2026-12-07.md`
- 设计工作台先例：`design/dev-workbench-prototype/10-design.html`
- 视频工作台原型（并行产物，2026-12-15 观察）：`design/video-workbench-prototype/01-workflow.html`、`design/video-workbench-prototype/02-storyboard.html`

---

## 12. 待补充 / 后续核实

1. **一手抓取缺失**：Krea、Flora、OpenArt、Freepik、Higgsfield、LTX Studio、HeyGen、InVideo、Fliki、Luma、Pika、Canva、Google Flow/Veo 官方文档、OpenAI Sora API 文档——建议后续在可访问网络环境下补抓，尤其是 LTX Studio（分镜先行）与 Krea/Flora（节点画布）的交互细节。
2. **价格与模型目录**：可灵/即梦/海螺官方开发者定价页（本次仅抓到官网促销口径与 Runway 转售口径），以及各模型对首尾帧/参考图/音频/时长的精确支持矩阵。
3. **可灵 3.0/O1/30s、Hailuo H3 开源许可与显存实测、Sora 2 API 是否仍可用**：需以官方公告核实。
4. **剪映 Skill/MCP 与可灵 MCP/CLI 的工具清单**：若要对齐 Agent 工具设计，值得逐条抓取。
5. **FFmpeg 许可与 Windows 分发方案、Remotion 商业许可**：进入实现前需确认。
