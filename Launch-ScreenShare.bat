@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

title Live Full-Screen Share — Backend & Receiver

echo ==========================================================
echo   LIVE FULL-SCREEN SHARE - ONE-CLICK LAUNCHER
echo ==========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  echo         Install Node.js LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies first...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo Detecting active LAN IP and updating local config...
node scripts\configure-lan.js --auto
echo.

echo Checking Windows Firewall rule for port 8787 (Private network)...
powershell -NoProfile -Command "if (-not (Get-NetFirewallRule -DisplayName 'Live Screen Share Backend (8787)' -ErrorAction SilentlyContinue)) { Write-Host '[INFO] Adding Windows Firewall rule for Private network (may prompt UAC)...'; Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -Command New-NetFirewallRule -DisplayName ''Live Screen Share Backend (8787)'' -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Private' -Wait }" 2>nul

echo.
echo   Receiver URL (opening now) : https://sainandan028-max.github.io/admin
echo   Share this with friend     : https://sainandan028-max.github.io/
echo.
echo   Keep this window open and your laptop awake during sharing.
echo ==========================================================
echo.

:: Start Keep-Awake helper
start "lss-keep-awake" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\keep-awake.ps1"

:: Open /admin in default browser after 2 seconds so backend is listening
start "" cmd /c "timeout /t 2 /nobreak >nul & start https://sainandan028-max.github.io/admin"

node backend\server.js

taskkill /FI "WINDOWTITLE eq lss-keep-awake*" /F >nul 2>nul
echo.
echo Backend stopped.
pause
