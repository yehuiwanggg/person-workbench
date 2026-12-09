# dsh-remote-bridge

手机远程访问的宿主侧桥。当前是**最小切片原型**，不是可交付产品：

- 列会话、建空会话、读时间线；
- 读会话运行态、模型目录，发消息、停止当前轮；
- 用 `follow` SSE 推送快照与增量事件（供后续网关转 WSS）；
- 在 bridge 模式下接管审批，并按单一归属状态机等待手机/桌面之一决定；
- 在 bridge 模式下接管模型提问，支持单选/多选/自定义答案，以及 timed 提问超时后的 continued 补答。

## 为什么需要它

实测确认：DSH 的审批是 `approval/request` waterfall，桌面侧在 Agent scope 上
普通监听；网关侧如果同样普通监听，会先于桌面命中，把审批提前 settle。根级
`{ prepend: true }` 已经是必经之路，但还不够——必须由一个权威方管理“这条审批
归谁、谁已经决定、超时怎么处理”。这个插件就是这个权威方的第一版。

提问则是另一个 waterfall：`user-questions/request`。它返回的是 `{answers}`
而不是审批 outcome；timed 提问超时后会进入 DSH 的 continued 状态，需要之后用
`userQuestions.answer()` 补答。桥把两者收在同一张 attention 表里，但禁止混用
`decide` 和 `answer`。

默认模式是 `passthrough`：插件装进现有工作台时，不会改变桌面 DSH 的任何行为。
只有显式切到 `bridge`，审批/提问才进入单归属等待；审批超时 fail-closed 为
`unavailable`。

## 调试端点

只监听本机回环并校验 Host。设置 `PERSON_WORKBENCH_REMOTE_DIR` 后，启动时会在该目录
原子写入权限 0600 的 `control.json`（`{port,token,pid,version}`），所有端点（含
`/health`）都要求 `Authorization: Bearer <token>`；未设置时保持旧的本机调试模式。网关接入后
会换成设备认证 + TLS，不会直接暴露这组端点。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/remote-bridge/health` | 模式、服务可用性、待决数量 |
| GET | `/remote-bridge/sessions` | 当前可见会话（含模型选择） |
| POST | `/remote-bridge/sessions` | 新建空会话（调试/网关建会话用） |
| GET | `/remote-bridge/sessions/:id/state` | 运行态、队列、pendingInput |
| GET | `/remote-bridge/sessions/:id/timeline?maxMessages=30` | 时间线 |
| GET | `/remote-bridge/sessions/:id/follow?maxMessages=30` | SSE：snapshot + event + assistant-stream |
| POST | `/remote-bridge/sessions/:id/prompt` | `{content:[{type:'text',text}],mode:'queue'\|'steer'}`，支持 `Idempotency-Key` |
| POST | `/remote-bridge/sessions/:id/cancel` | 停止当前轮 |
| GET | `/remote-bridge/models` | Host 模型目录 |
| GET | `/remote-bridge/attentions` | 待决事项 |
| POST | `/remote-bridge/attentions/:id/decide` | `{decision:'allow'\|'reject'\|'cancel', by?}` |
| POST | `/remote-bridge/attentions/:id/answer` | `{answers:[{id,selected:[],custom?}], by?}` |
| POST | `/remote-bridge/attentions/:id/transfer` | `{to:'bridge'\|'phone'\|'desktop'}` |
| GET | `/remote-bridge/questions` | 超时后仍可补答的 continued 提问 |
| POST | `/remote-bridge/questions/:callId/answer` | 补答 `{answers:[...]}` |
| POST | `/remote-bridge/mode` | `{mode:'passthrough'\|'bridge'}` |

## 边界

- 不存储会话、审批、项目或代码；所有状态仍在 DSH 本地。
- 不接管文件树、文件预览、截屏；手机端只列项目/工作区/会话。
- 时间线暂不含图片附件、工具详情和游标缺口补拉。
- 默认不接管审批；先证明单归属状态机在真实 DSH 上成立，再接网关。
- continued 补答只在桥内存里保留 `agent` 和问题原文；DSH 重启或桥卸载后需要
  从 DSH projection 重建，不能拿这份内存当权威状态。