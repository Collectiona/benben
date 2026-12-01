@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if not defined JARVIS_ADAPTIVE_SPEECH set "JARVIS_ADAPTIVE_SPEECH=1"
if not defined JARVIS_COMPUTER_AWARENESS set "JARVIS_COMPUTER_AWARENESS=1"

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

if not defined JARVIS_LLM_MODEL set "JARVIS_LLM_MODEL=qwen3-4b"
if /i "%JARVIS_LLM_MODEL%"=="qwen3-4b" if not defined JARVIS_LLM_CHAT_TEMPLATE_KWARGS set "JARVIS_LLM_CHAT_TEMPLATE_KWARGS={"enable_thinking":false}"
if not defined JARVIS_LLM_CONTEXT_TOKENS set "JARVIS_LLM_CONTEXT_TOKENS=8192"
echo [JARVIS] Checking %JARVIS_LLM_MODEL%...

call lms ps | findstr /i /l /c:"%JARVIS_LLM_MODEL%" >nul

if errorlevel 1 (
    call lms load "%JARVIS_LLM_MODEL%" --context-length %JARVIS_LLM_CONTEXT_TOKENS% --parallel 1 --identifier "%JARVIS_LLM_MODEL%" --yes
    if errorlevel 1 (pause & exit /b 1)
)

echo [JARVIS] Starting Core...

node app\server.js
pause
