Option Explicit

Dim shell, fso, root, logPath, stamp, probe, cmd, focusScript, focusCmd, focusResult

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)

' If the app is already running, activate its window instead of starting a second
' copy (which would build again and then exit on Electron's single-instance lock).
focusScript = root & "\scripts\focus-running.ps1"
If fso.FileExists(focusScript) Then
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