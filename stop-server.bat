@echo off
setlocal
cd /d "%~dp0"

echo Stopping Live Full-Screen Share backend server...

if exist ".server.pid" (
  set /p SERVER_PID=<".server.pid"
  echo Found server PID: %SERVER_PID%
  taskkill /PID %SERVER_PID% /T /F >nul 2>nul
  if errorlevel 1 (
    echo Process %SERVER_PID% was not running or already stopped.
  ) else (
    echo Server process %SERVER_PID% stopped cleanly.
  )
  del /f /q ".server.pid" >nul 2>nul
) else (
  echo No .server.pid file found. Checking for running backend\server.js...
  powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.CommandLine -like '*backend*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('Stopped PID ' + $_.ProcessId) }"
)

pause
