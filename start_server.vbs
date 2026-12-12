' ============================================================
' AI Video Studio - silent launcher
' ------------------------------------------------------------
' 2026-12-12: removed the hardcoded Node path. The old path pointed at
'   %APPDATA%\TRAE SOLO CN\...\node.exe, which no longer exists, so the
'   desktop shortcut popped "Node.js not found!" and the server never started.
' Now: try known locations first, then `where node` (PATH), then fail loudly.
' Keep this file ASCII-only: Windows Script Host reads it as ANSI.
' ============================================================

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)

Function FirstExisting(paths)
  FirstExisting = ""
  For Each p In paths
    If p <> "" Then
      If fso.FileExists(p) Then
        FirstExisting = p
        Exit Function
      End If
    End If
  Next
End Function

localAppData = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
appData = WshShell.ExpandEnvironmentStrings("%APPDATA%")
programFiles = WshShell.ExpandEnvironmentStrings("%ProgramFiles%")
programFilesX86 = WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%")

candidates = Array( _
  localAppData & "\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe", _
  appData & "\TRAE SOLO CN\ModularData\ai-agent\vm\tools\node\node.exe", _
  programFiles & "\nodejs\node.exe", _
  programFilesX86 & "\nodejs\node.exe", _
  localAppData & "\Programs\nodejs\node.exe", _
  "C:\nodejs\node.exe" _
)

nodePath = FirstExisting(candidates)

' Fallback: ask PATH (works when Node was installed normally or via nvm).
If nodePath = "" Then
  On Error Resume Next
  Set exec = WshShell.Exec("cmd /c where node")
  If Err.Number = 0 Then
    Do While exec.Status = 0
      WScript.Sleep 100
    Loop
    line = exec.StdOut.ReadLine()
    If Err.Number = 0 Then
      If Not IsNull(line) Then
        line = Trim(line)
        If line <> "" Then nodePath = line
      End If
    End If
  End If
  Err.Clear
  On Error GoTo 0
End If

If nodePath = "" Then
  MsgBox "Node.js not found." & vbCrLf & vbCrLf & _
         "Install Node.js, or add it to PATH, then try again." & vbCrLf & _
         "Checked: " & Join(candidates, vbCrLf & "  "), 16, "AI Video Studio"
  WScript.Quit 1
End If

WshShell.CurrentDirectory = scriptDir
WshShell.Run """" & nodePath & """ server.js", 0, False
