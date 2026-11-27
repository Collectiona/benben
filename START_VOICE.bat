@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (echo Python 3.11/3.12 is required. & pause & exit /b 1)
if not exist node_modules (call npm.cmd ci || (pause & exit /b 1))
if not exist .venv (python -m venv .venv || (pause & exit /b 1))
call .venv\Scripts\activate.bat
python -m pip install -r voice\requirements.txt || (pause & exit /b 1)
python voice\voice_test.py
pause
