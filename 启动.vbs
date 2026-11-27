Option Explicit

Dim shell, fso, root, logPath, cmd

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)

If Not fso.FolderExists(root & "\node_modules") Then
  MsgBox "node_modules is missing. Run npm install first.", vbExclamation, "Person Workbench"
  WScript.Quit 1
End If

logPath = root & "\launch.log"
shell.CurrentDirectory = root

' Hidden launch: no terminal window. Startup output goes to launch.log.
cmd = "cmd /c npm start >> " & Chr(34) & logPath & Chr(34) & " 2>&1"
shell.Run cmd, 0, False