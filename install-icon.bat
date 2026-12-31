@echo off
chcp 65001 >nul
title Create Pi Web UI Icon

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-icon.ps1"

echo.
echo Done. Press any key to close this window.
pause >nul
