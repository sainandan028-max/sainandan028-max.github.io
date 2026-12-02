@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

title Live Full-Screen Share — Remote (Any Network) Launcher

echo ==========================================================
echo   LIVE FULL-SCREEN SHARE - REMOTE (ANY NETWORK) LAUNCHER
echo ==========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed or not in PATH.
  pause
  exit /b 1
)

where ngrok >nul 2>nul
if errorlevel 1 (
  echo [ERROR] ngrok is not installed or not in PATH.
  echo         Install ngrok or use Launch-ScreenShare.bat for same-Wi-Fi sharing.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies first...
  call npm install
)

echo Starting Keep-Awake helper (prevents Windows sleep)...
start "lss-keep-awake" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\keep-awake.ps1"

echo Starting ngrok tunnel on port 8787...
start "ngrok-tunnel" /min ngrok http 8787

echo Waiting for ngrok public HTTPS URL...
set "NGROK_URL="
for /l %%i in (1,1,15) do (
  if "!NGROK_URL!"=="" (
    timeout /t 1 /nobreak >nul
    for /f "usebackq delims=" %%u in (`powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2; ($r.tunnels | Where-Object { $_.public_url -like 'https://*' } | Select-Object -First 1).public_url } catch { '' }"`) do (
      set "NGROK_URL=%%u"
    )
  )
)

if "!NGROK_URL!"=="" (
  echo [ERROR] Could not get ngrok public URL from http://127.0.0.1:4040/api/tunnels.
  echo         Check your ngrok window or internet connection.
  pause
  exit /b 1
)

echo Detected ngrok URL: !NGROK_URL!
echo Updating frontend/public/config.json...
node scripts\configure-lan.js --url=!NGROK_URL!

echo Pushing updated config.json to GitHub Pages...
git add frontend/public/config.json
git commit -m "Update remote ngrok WSS endpoint" >nul 2>nul
git push origin main
where gh >nul 2>nul && gh workflow run deploy-pages.yml >nul 2>nul

echo.
echo ==========================================================
echo   READY!
echo   GitHub Pages is updating (~30 seconds to go live).
echo.
echo   Open on YOUR MOBILE        : https://sainandan028-max.github.io/admin
echo   Share with FRIEND          : https://sainandan028-max.github.io/
echo.
echo   (Laptop will NOT open /admin so your mobile can receive.)
echo   Keep this window AND the minimized ngrok/keep-awake windows open!
echo   Plug in laptop charger and do NOT close the laptop lid.
echo ==========================================================
echo.

node backend\server.js

echo.
echo Stopping ngrok tunnel and keep-awake...
taskkill /FI "WINDOWTITLE eq ngrok-tunnel*" /F >nul 2>nul
taskkill /FI "WINDOWTITLE eq lss-keep-awake*" /F >nul 2>nul
echo Stopped.
pause
