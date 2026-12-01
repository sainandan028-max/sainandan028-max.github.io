@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ==========================================================
echo   LIVE FULL-SCREEN SHARE - WINDOWS LAPTOP BACKEND
echo ==========================================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  echo         Install Node.js LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)

if not exist ".env" (
  echo [WARNING] .env file not found. Copying .env.example to .env...
  copy ".env.example" ".env" >nul
  echo [ACTION REQUIRED] Please edit .env and set a strong ADMIN_PASSWORD!
  echo.
)

set "PORT=8787"
for /f "tokens=1,2 delims==" %%A in ('findstr /b "PORT=" ".env" 2^>nul') do (
  set "PORT=%%B"
)

echo Detecting active LAN IPv4 interfaces...
node scripts\detect-lan-ip.js
echo.
echo Receiver Local Endpoint : ws://127.0.0.1:%PORT%/ws
echo Receiver Page Route     : /admin (e.g. https://USERNAME.github.io/admin)
echo.
echo IMPORTANT: Keep this laptop awake and connected to the network during the session.
echo Starting backend server...
echo.

node backend\server.js

echo.
echo Server stopped.
pause
