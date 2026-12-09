# M0 前置验证探针

临时验证脚本，不属于产品插件。目的只有两条：

1. 插件的根级 `approval/request` 监听器加 `{ prepend: true }`，能否先于 Agent scope 上的审批监听器拿到请求；
2. 插件进程能否直接调用 `ctx.get('sessionController')` 和 `ctx.get('agents')`。

## 运行

先复制一份临时 profile（不碰用户真实 `~/.dsh`）：

```powershell
$probeHome = 'D:\project\person-workbench\test\remote-bridge-probe\.dsh-home'
New-Item -ItemType Directory -Force (Join-Path $probeHome 'profiles\web') | Out-Null
Copy-Item (Join-Path $env:USERPROFILE '.dsh\profiles\web\package.json') (Join-Path $probeHome 'profiles\web\package.json') -Force
Copy-Item (Join-Path $env:USERPROFILE '.dsh\profiles\web\cordis.yml') (Join-Path $probeHome 'profiles\web\cordis.yml') -Force
```

再启动：

```powershell
$env:DSH_HOME = $probeHome
node node_modules/@deepseek-ai/dsh/lib/bin.js web `
  --patch 'D:\project\person-workbench\test\remote-bridge-probe\cordis.patch.yml' `
  --no-open --port 0
```

把输出里的 URL 端口记下，然后：

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:<port>/remote-bridge-probe/status' | ConvertTo-Json -Depth 10
Invoke-RestMethod -Uri 'http://127.0.0.1:<port>/remote-bridge-probe/run' -Method Post | ConvertTo-Json -Depth 10
```

## 观察结果

`/remote-bridge-probe/status`：

```json
{
  "ok": true,
  "services": {
    "approval": true,
    "approvalMethods": ["request"],
    "sessionController": true,
    "sessionControllerMethods": ["list", "create", "resolveAgent"],
    "agents": true,
    "typertGateway": true,
    "hasLiveClient": false
  },
  "approval": { "seen": 0, "intercepted": 0, "last": null }
}
```

`/remote-bridge-probe/run`（桌面监听器使用普通注册，模拟真实 UI 的转发源）：

```json
{
  "ok": true,
  "diagnostics": {
    "created": { "sessionId": "session-...", "agentPreset": "standard" },
    "listCount": 2,
    "waterfall": { "outcome": "allowed-once", "desktopCalls": [] },
    "pass": true
  }
}
```

## 结论

- `approval`、`sessionController`、`agents`、`typertGateway` 在真实 DSH web 宿主里都存在；插件可以本地 `create` / `list` 会话；纯 HTTP 探针没有 UI 客户端时 `hasLiveClient()` 为 `false`。
- 根级 `{ prepend: true }` 监听器先执行并截断，Agent scope 的普通监听器没有被调用。
- 真实桌面审批转发源 `dsh-api-remotes` 注册 `approval/request` 时**没有** `prepend`（`node_modules/@deepseek-ai/dsh-api-remotes/lib/index.js:177`），因此桥的 prepend 监听器会先拿到审批，桌面不会先弹出卡片。

## 注意

- 这个探针没有走 `ApprovalService.request()` 的完整审计链路，也没有模拟真实 UI 卡片；它验证的是事件分发的先后顺序。
- 探针创建的会话留在临时 `DSH_HOME` 里，不碰用户真实会话。
- `.dsh-home/`、`dsh-web.log` 是本地运行产物，不提交。