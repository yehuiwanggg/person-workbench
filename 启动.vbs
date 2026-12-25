Option Explicit

Dim shell, fso, root, logPath, stamp, probe, cmd, focusScript, focusCmd, focusResult
Dim wmi, procs, proc, appRunning

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)

' 只有本项目的 electron 进程在跑时才启动 PowerShell 聚焦（PowerShell 冷启动约 0.5 秒）；
' 没在跑时直接用 WMI 判断，避免每次双击都白等一次 PowerShell。
appRunning = False
On Error Resume Next
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
If Err.Number = 0 Then
  Set procs = wmi.ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name = 'electron.exe'")
  For Each proc In procs
    If Not IsNull(proc.CommandLine) Then
      If InStr(1, proc.CommandLine, root, vbTextCompare) > 0 Then appRunning = True
    End If
  Next
End If
Err.Clear
On Error GoTo 0

' If the app is already running, activate its window instead of starting a second
' copy (which would build again and then exit on Electron's single-instance lock).
focusScript = root & "\scripts\focus-running.ps1"
If appRunning And fso.FileExists(focusScript) Then
  focusCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & focusScript & Chr(34)
  focusResult = shell.Run(focusCmd, 0, True)
  If focusResult = 0 Then
    WScript.Quit 0
  End If
End If

If Not fso.FolderExists(root & "\node_modules") Then
  MsgBox "node_modules is missing. Run npm install first.", vbExclamation, "Person Workbench"
  WScript.Quit 1
End If

' A previous run can leave long-lived child processes holding launch.log open.
' In that case cmd's `>> launch.log` fails before npm starts, so the app never
' opens and there is no new log line. Pick a writable log instead.
logPath = root & "\launch.log"
On Error Resume Next
Set probe = fso.OpenTextFile(logPath, 8, True)
If Err.Number <> 0 Then
  Err.Clear
  stamp = Year(Now) & Right("0" & Month(Now), 2) & Right("0" & Day(Now), 2) & "-" & _
          Right("0" & Hour(Now), 2) & Right("0" & Minute(Now), 2) & Right("0" & Second(Now), 2)
  logPath = root & "\launch-" & stamp & ".log"
  Set probe = fso.OpenTextFile(logPath, 8, True)
  If Err.Number <> 0 Then
    Err.Clear
    logPath = shell.ExpandEnvironmentStrings("%TEMP%") & "\person-workbench-launch.log"
    Set probe = fso.OpenTextFile(logPath, 8, True)
  End If
End If
On Error GoTo 0
If IsObject(probe) Then probe.Close

' node 入口会先补插件链接、再构建，最后以生产形态启动；
' 单靠 npm start 不会重新构建，改过代码后会跑旧产物。
shell.CurrentDirectory = root
cmd = "cmd /c node " & Chr(34) & root & "\scripts\start-app.mjs" & Chr(34) & " >> " & Chr(34) & logPath & Chr(34) & " 2>&1"
shell.Run cmd, 0, False
