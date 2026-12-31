@echo off
chcp 65001 >nul
title Pi Web UI Launcher

rem Switch to the directory containing this launcher script.
cd /d "%~dp0"

set "PI_URL=http://127.0.0.1:3001/"
set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

rem If Pi Web UI is already running on port 3001, open it as a standalone Chrome app window and exit.
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3001/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel% equ 0 (
    echo Pi Web UI is already running. Opening app window...
    if exist "%CHROME_EXE%" (
        start "" "%CHROME_EXE%" "--app=%PI_URL%"
    ) else (
        start "" "%PI_URL%"
    )
    exit /b 0
)

rem Build the frontend and server automatically if build artifacts are missing.
if not exist "dist\index.html" (
    echo Building Pi Web UI...
    call npm run build
    if errorlevel 1 (
        echo Build failed. Press any key to close.
        pause >nul
        exit /b 1
    )
)
if not exist "dist-server\index.js" (
    echo Compiling Pi Web UI server...
    call npm run build:server
    if errorlevel 1 (
        echo Server build failed. Press any key to close.
        pause >nul
        exit /b 1
    )
)

rem Poll /api/health and open as a standalone Chrome app window as soon as the server is ready.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$url = 'http://127.0.0.1:3001/'; $candidates = @(\"$env:ProgramFiles\Google\Chrome\Application\chrome.exe\", \"${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe\", \"$env:LocalAppData\Google\Chrome\Application\chrome.exe\"); $chrome = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1; for ($i = 0; $i -lt 100; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3001/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { if ($chrome) { Start-Process $chrome -ArgumentList ('--app=' + $url) } else { Start-Process $url }; break } } catch {} Start-Sleep -Milliseconds 300 }"

rem Run the production server in the foreground. Closing this window stops the service.
npm start

echo.
echo Pi Web UI server has stopped. Press any key to close this window.
pause >nul
