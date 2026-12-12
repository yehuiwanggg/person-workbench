# dsh-remote-gateway

手机 App 的本地 HTTP 网关（M2 最小版）。它把 App 的会话请求转给
`dsh-remote-bridge`，并替浏览器补齐 CORS；桥的端口和访问 token 只从
`control.json` 读取。

## 端点

前缀 `/remote-gateway`，默认监听 `127.0.0.1:8791`（`PERSON_WORKBENCH_GATEWAY_PORT`
可覆盖）。需要真机/模拟器走局域网时设 `PERSON_WORKBENCH_GATEWAY_HOST=0.0.0.0`；
是否允许远端访问由 `gateway-access.json`（桌面端设置页「局域网访问」写入）控制。
局域网请求必须带 `Authorization: Bearer <访问令牌>`，令牌不对返回 401。
默认允许的浏览器来源是 `localhost:5173/5174` 和 `127.0.0.1:5173/5174`，可用
`PERSON_WORKBENCH_GATEWAY_ORIGINS`（逗号分隔）覆盖；开启局域网后不再限制浏览器来源，
但仍受令牌校验。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 网关版本、本机工作台名、桥可用性 |
| GET | `/workbench` | 本机工作台标识 |
| GET | `/sessions` | 桥的会话列表 |
| POST | `/sessions` | 新建空会话 |
| GET | `/sessions/:id/state` | 会话运行态 |
| GET | `/sessions/:id/timeline` | 时间线 |
| GET | `/sessions/:id/follow` | 转发桥的 SSE 快照/事件流 |
| POST | `/sessions/:id/prompt` | 发消息，透传 `Idempotency-Key` |
| POST | `/sessions/:id/cancel` | 停止当前轮 |
| GET | `/models` | 模型目录 |
| GET | `/attentions` | 待决审批/提问队列 |
| POST | `/attentions/:id/answer` | 回答提问，body `{answers}` |
| POST | `/attentions/:id/decide` | 审批决定，body `{decision:'allow'\|'reject'\|'cancel'}` |
| GET | `/questions` | 超时后仍可补答的提问 |
| POST | `/questions/:callId/answer` | 补答提问，body `{answers}` |
| POST | `/mode` | 切换桥模式 `{mode:'passthrough'|'bridge'}` |

## 边界

- 这版没有 TLS，局域网只适合可信网络临时联调；正式版必须接网关设备令牌与
  WSS/SPKI 传输层。
- 不允许把 `control.json` 的 token 返回给客户端；客户端只看到网关错误。
  `gateway-access.json` 的局域网令牌只用于网关入口，不等于桥 token。
