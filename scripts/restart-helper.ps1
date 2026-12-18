# Person Workbench 重启助手：延迟 → 优雅退出 → 确认进程清空 → 用「启动.vbs」重新拉起。
#
# 由 scripts/restart-app.mjs 通过 WMI 创建，父进程是 WmiPrvSE 而不是调用方，
# 因此调用它的终端/DSH 进程被杀掉也不会把它一起带走。
# 延迟是刻意设计的：调用方通常正跑在 DSH 会话里，先留出时间把这句话说完。
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [int]$DelaySeconds = 8,
  [switch]$DryRun,
  [string]$TaskName = '',
  [string]$VbsPath = ''
)

$ErrorActionPreference = 'SilentlyContinue'
$log = Join-Path $Root '.restart.log'

function Write-RestartLog([string]$message) {
  try {
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $message" | Out-File -FilePath $log -Append -Encoding utf8
  } catch {
    # 日志写不进去不能影响重启本身。
  }
}

# 只认本仓库启动的 Electron 主进程：渲染/GPU/工具子进程都带 --type=，不能算。
function Get-AppProcesses {
  $escaped = [regex]::Escape($Root)
  Get-CimInstance Win32_Process -Filter "Name='electron.exe' or Name='Person Workbench.exe'" |
    Where-Object {
      $_.CommandLine -notmatch '--type=' -and (
        ($_.CommandLine -and $_.CommandLine -match $escaped) -or
        ($_.ExecutablePath -and $_.ExecutablePath -match $escaped)
      )
    }
}

function Start-App {
  $vbs = Join-Path $Root '启动.vbs'
  if (Test-Path -LiteralPath $vbs) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$vbs`"" -WorkingDirectory $Root
    Write-RestartLog '已通过 启动.vbs 重新拉起'
    return
  }
  $cmd = Join-Path $Root '启动.cmd'
  if (Test-Path -LiteralPath $cmd) {
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$cmd`"" -WorkingDirectory $Root
    Write-RestartLog '已通过 启动.cmd 重新拉起'
    return
  }
  Write-RestartLog '缺少 启动.vbs / 启动.cmd，未能重新拉起'
}

# 先落第一行日志再做 WMI 枚举：调用方靠日志确认助手已起来，
# Get-CimInstance 首次调用可能十几秒，写晚了会被误判成启动失败。
Write-RestartLog ("重启任务开始：delay={0}s dryRun={1}" -f $DelaySeconds, [bool]$DryRun)

# 计划任务只是启动入口，这里立刻删掉，避免 23:59 再触发一次；删任务不会杀掉
# 正在运行的实例（已实测），所以可以安全地放在这一步。
if ($TaskName) {
  schtasks.exe /Delete /TN $TaskName /F 2>$null | Out-Null
  Write-RestartLog ("已删除一次性计划任务 " + $TaskName)
}
if ($VbsPath -and (Test-Path -LiteralPath $VbsPath)) {
  Remove-Item -LiteralPath $VbsPath -Force -ErrorAction SilentlyContinue
}

$procs = @(Get-AppProcesses)
Write-RestartLog ("已发现主进程 {0} 个" -f $procs.Count)

if ($DryRun) {
  foreach ($p in $procs) {
    Write-RestartLog ("  dry-run PID={0} start={1} cmd={2}" -f $p.ProcessId, $p.CreationDate, $p.CommandLine)
  }
  Write-RestartLog 'dry-run 结束，未做任何改动'
  exit 0
}

if ($DelaySeconds -gt 0) { Start-Sleep -Seconds $DelaySeconds }

$procs = @(Get-AppProcesses)
if ($procs.Count -eq 0) {
  Write-RestartLog '当前没有运行中的 Person Workbench，直接启动'
  Start-App
  exit 0
}

# 先请求优雅关闭：taskkill 不带 /F 会给主窗口发 WM_CLOSE，触发 before-quit 清理
# （停项目服务、停 DSH 引擎）。直接强杀会留下 node 引擎和端口。
foreach ($p in $procs) {
  Write-RestartLog ("请求优雅退出 PID={0}" -f $p.ProcessId)
  Start-Process -FilePath 'taskkill.exe' -ArgumentList @('/PID', "$($p.ProcessId)") -NoNewWindow -Wait
}

$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline) {
  if (@(Get-AppProcesses).Count -eq 0) { break }
  Start-Sleep -Milliseconds 400
}

$alive = @(Get-AppProcesses)
if ($alive.Count -gt 0) {
  foreach ($p in $alive) {
    Write-RestartLog ("优雅退出超时，强制结束进程树 PID={0}" -f $p.ProcessId)
    Start-Process -FilePath 'taskkill.exe' -ArgumentList @('/PID', "$($p.ProcessId)", '/T', '/F') -NoNewWindow -Wait
  }
  # 强杀跳过了应用自己的清理，按引擎记录文件补一刀，避免旧引擎占着端口继续跑。
  $record = Join-Path $env:APPDATA 'Person Workbench\dsh-engine.json'
  if (Test-Path -LiteralPath $record) {
    try {
      $enginePid = (Get-Content -LiteralPath $record -Raw | ConvertFrom-Json).pid
      if ($enginePid) {
        Stop-Process -Id ([int]$enginePid) -Force -ErrorAction SilentlyContinue
        Write-RestartLog ("清理残留 DSH 引擎 PID={0}" -f $enginePid)
      }
    } catch {
      Write-RestartLog '读取 dsh-engine.json 失败，跳过引擎清理'
    }
  }
  Start-Sleep -Seconds 2
}

Start-App
Start-Sleep -Seconds 3
Write-RestartLog ("重启流程完成，当前主进程数={0}" -f @(Get-AppProcesses).Count)
