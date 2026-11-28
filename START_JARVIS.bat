@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if not defined JARVIS_ADAPTIVE_SPEECH set "JARVIS_ADAPTIVE_SPEECH=1"

where node >nul 2>nul || (echo Node.js not found. & pause & exit /b 1)
where lms >nul 2>nul || (echo LM Studio CLI not found. & pause & exit /b 1)

if not exist node_modules (
    echo [ERROR] Run SETUP_JARVIS_VOICE.bat first. & pause & exit /b 1
)

echo [JARVIS] Checking LM Studio server...

powershell -NoProfile -Command "try { Invoke-RestMethod -TimeoutSec 3 http://127.0.0.1:1234/v1/models | Out-Null; exit 0 } catch { exit 1 }"

if errorlevel 1 (
    call lms server start --port 1234 --bind 127.0.0.1
    if errorlevel 1 (pause & exit /b 1)
)

echo [JARVIS] Checking Qwen3-4B...

call lms ps | findstr /i "qwen3-4b" >nul

if errorlevel 1 (
    call lms load qwen3-4b --context-length 8192 --parallel 4 --identifier qwen3-4b --yes
    if errorlevel 1 (pause & exit /b 1)
)

echo [JARVIS] Starting Core...

node app\server.js
pause