@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
set "JARVIS_DEBUG=1"
node evaluation\diagnose_agent.cjs %*
exit /b %errorlevel%
