@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [TEST] Kiem thu Node (giao thuc, bridge, server, lo i core that qua LM Studio gia lap)...
node --test scripts\bridge.test.js scripts\server.test.js scripts\core.test.js scripts\core_e2e.test.js
if errorlevel 1 (echo [TEST] NODE THAT BAI & pause & exit /b 1)
set PY=python
if exist ".venv\Scripts\python.exe" set PY=.venv\Scripts\python.exe
echo [TEST] Kiem thu Python (TTS, pipeline giong noi, segmenter)...
"%PY%" -m unittest discover -s voice\tests -p "test_*.py"
if errorlevel 1 (echo [TEST] PYTHON THAT BAI & pause & exit /b 1)
echo [TEST] TAT CA KIEM THU DA QUA. Luu y: kiem thu nay KHONG thay the kiem tra micro, loa va LM Studio that.
pause
