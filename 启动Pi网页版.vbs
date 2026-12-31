Option Explicit

Dim fso, shell, scriptDir, psCmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)

psCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command """ & _
  "$dir = '" & Replace(scriptDir, "'", "''") & "'; " & _
  "$url = 'http://127.0.0.1:3001/'; " & _
  "$health = 'http://127.0.0.1:3001/api/health'; " & _
  "function Test-PiUp { try { (Invoke-WebRequest -UseBasicParsing -Uri $health -TimeoutSec 1).StatusCode -eq 200 } catch { $false } }; " & _
  "if (-not (Test-PiUp)) { " & _
    "Set-Location $dir; " & _
    "Start-Process -FilePath 'node' -ArgumentList 'dist-server/index.js' -WorkingDirectory $dir -WindowStyle Hidden; " & _
    "for ($i = 0; $i -lt 80; $i++) { if (Test-PiUp) { break }; Start-Sleep -Milliseconds 250 } " & _
  "}; " & _
  "$chrome = @(\"$env:ProgramFiles\Google\Chrome\Application\chrome.exe\", \"${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe\", \"$env:LocalAppData\Google\Chrome\Application\chrome.exe\") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1; " & _
  "if ($chrome) { Start-Process -FilePath $chrome -ArgumentList ('--app=' + $url) } else { Start-Process $url }" & _
""""

' 0 = hidden window, False = do not block
shell.Run psCmd, 0, False
