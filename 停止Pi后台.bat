@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$conns = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue; if ($conns) { $conns | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; Write-Host 'Pi background server stopped.' } else { Write-Host 'Pi background server is not running.' }"
timeout /t 2 >nul
