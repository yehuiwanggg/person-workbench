# Focus an already-running Person Workbench window without starting a second copy.
# Exit 0 when a window was found and activated; exit 1 when the app is not running.
param()

$ErrorActionPreference = 'SilentlyContinue'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PersonWorkbenchFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
}
"@

$window = Get-Process electron |
  Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'Person Workbench' } |
  Select-Object -First 1

if (-not $window) {
  exit 1
}

$handle = [IntPtr]$window.MainWindowHandle
# Restore first. ShowWindowAsync posts to the window thread; SetForegroundWindow
# on a still-minimized window would focus it without expanding it.
[PersonWorkbenchFocus]::ShowWindowAsync($handle, 9) | Out-Null
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 50
  if (-not [PersonWorkbenchFocus]::IsIconic($handle)) { break }
  [PersonWorkbenchFocus]::ShowWindowAsync($handle, 9) | Out-Null
}
if (-not [PersonWorkbenchFocus]::SetForegroundWindow($handle)) {
  [PersonWorkbenchFocus]::SwitchToThisWindow($handle, $true)
}
exit 0