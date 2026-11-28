Option Explicit

Dim shell, fso, root, logPath, cmd, focusScript, focusCmd

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)

' If the app is already running, activate its window instead of starting a second
' copy (which would build again and then exit on Electron's single-instance lock).
focusScript = root & "\scripts\focus-running.ps1"
If fso.FileExists(focusScript) Then
  focusCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & focusScript & Chr(34)
  If shell.Run(focusCmd, 0, True) = 0 Then
    WScript.Quit 0
  End If
End If

If Not fso.FolderExists(root & "\node_modules") Then
  MsgBox "node_modules is missing. Run npm install first.", vbExclamation, "Person Workbench"
  WScript.Quit 1
End If

logPath = root & "\launch.log"
shell.CurrentDirectory = root

' Hidden launch: no terminal window. Startup output goes to launch.log.
cmd = "cmd /c npm start >> " & Chr(34) & logPath & Chr(34) & " 2>&1"
shell.Run cmd, 0, False