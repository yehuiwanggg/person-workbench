# dsh-remote-gateway

手机 App 的本地 HTTP 网关（M2 最小版）。它把 App 的会话请求转给
`dsh-remote-bridge`，并替浏览器补齐 CORS；桥的端口和访问 token 只从
`control.json` 读取。

## 端点

前缀 `/remote-gateway`，默认监听 `127.0.0.1:8791`（`PERSON_WORKBENCH_GATEWAY_PORT`
可覆盖），只接受本机回环连接。默认允许的浏览器来源是
`localhost:5173/5174` 和 `127.0.0.1:5173/5174`，可用
`PERSON_WORKBENCH_GATEWAY_ORIGINS`（逗号分隔）覆盖。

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

## 边界

- 这版没有设备认证和 TLS，只做本机开发联调；真机远程必须等后续网关的
  设备令牌与传输层。
- 不允许把 `control.json` 的 token 返回给客户端；客户端只看到网关错误。
