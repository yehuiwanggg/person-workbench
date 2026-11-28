import { execFile } from 'node:child_process'

export interface TopWindowRect {
  title: string
  x: number
  y: number
  width: number
  height: number
}

interface RawWindow {
  title?: unknown
  x?: unknown
  y?: unknown
  width?: unknown
  height?: unknown
}

const POWERSHELL_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PwWin {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$list = New-Object System.Collections.ArrayList
$exclude = __EXCLUDE_PID__
$cb = [PwWin+EnumProc]{
  param($h, $l)
  if (-not [PwWin]::IsWindowVisible($h)) { return $true }
  if ([PwWin]::IsIconic($h)) { return $true }
  $sb = New-Object System.Text.StringBuilder 512
  [void][PwWin]::GetWindowText($h, $sb, 512)
  $title = $sb.ToString().Trim()
  if (-not $title) { return $true }
  $cls = New-Object System.Text.StringBuilder 256
  [void][PwWin]::GetClassName($h, $cls, 256)
  $class = $cls.ToString()
  if (@('Shell_TrayWnd','Shell_SecondaryTrayWnd','Progman','WorkerW','Windows.UI.Core.CoreWindow') -contains $class) { return $true }
  $ex = [PwWin]::GetWindowLong($h, -20)
  if (($ex -band 0x80) -ne 0) { return $true }
  $pidValue = 0
  [void][PwWin]::GetWindowThreadProcessId($h, [ref]$pidValue)
  if ($pidValue -eq $exclude) { return $true }
  $r = New-Object 'PwWin+RECT'
  $size = [System.Runtime.InteropServices.Marshal]::SizeOf($r)
  $dwm = [PwWin]::DwmGetWindowAttribute($h, 9, [ref]$r, $size)
  if ($dwm -ne 0) { [void][PwWin]::GetWindowRect($h, [ref]$r) }
  $w = $r.Right - $r.Left
  $hh = $r.Bottom - $r.Top
  if ($w -lt 48 -or $hh -lt 32) { return $true }
  if ($list.Count -lt 200) {
    [void]$list.Add([pscustomobject]@{ title = $title; x = $r.Left; y = $r.Top; width = $w; height = $hh })
  }
  return $true
}
[void][PwWin]::EnumWindows($cb, [IntPtr]::Zero)
@($list) | ConvertTo-Json -Compress
`

function execText(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: 4_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout)
      },
    )
  })
}

/**
 * 枚举可见顶层窗口，供截图时做“窗口悬停/单击选择”。
 *
 * 这是一条 best-effort 路径：PowerShell 不可用、超时或被策略拦截时返回空数组，
 * 截图仍然能用，只是没有窗口吸附。坐标保持 Win32 的物理像素，由主进程按
 * Electron 的 screen.screenToDipPoint 转成 DIP。
 */
export async function listTopWindows(excludePid: number): Promise<TopWindowRect[]> {
  if (process.platform !== 'win32') return []
  try {
    const script = POWERSHELL_SCRIPT.replace('__EXCLUDE_PID__', String(excludePid))
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const stdout = await execText('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encoded,
    ])
    const parsed = JSON.parse(stdout.trim() || '[]') as RawWindow | RawWindow[]
    const items = Array.isArray(parsed) ? parsed : [parsed]
    const result: TopWindowRect[] = []
    for (const item of items) {
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      const x = Number(item.x)
      const y = Number(item.y)
      const width = Number(item.width)
      const height = Number(item.height)
      if (!title || ![x, y, width, height].every(Number.isFinite)) continue
      if (width < 48 || height < 32) continue
      result.push({ title, x, y, width, height })
    }
    return result
  } catch {
    return []
  }
}