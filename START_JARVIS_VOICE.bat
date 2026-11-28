@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (echo [ERROR] Can cai Python 3.11 hoac 3.12. & pause & exit /b 1)
where node >nul 2>nul || (echo [ERROR] Can cai Node.js. & pause & exit /b 1)
if not exist ".venv\Scripts\python.exe" (
    echo [JARVIS] Tao moi truong Python...
    python -m venv .venv || (pause & exit /b 1)
)
if not exist ".venv\jarvis_voice_installed.txt" (
    echo [JARVIS] Cai thu vien giong noi mot lan...
    ".venv\Scripts\python.exe" -m pip install -r voice\requirements.txt || (pause & exit /b 1)
    echo installed>".venv\jarvis_voice_installed.txt"
)
if not defined JARVIS_ADAPTIVE_SPEECH set "JARVIS_ADAPTIVE_SPEECH=1"
".venv\Scripts\python.exe" -c "from vieneu import Vieneu" >nul 2>nul
if errorlevel 1 (
    echo [JARVIS] Installing missing VieNeu TTS dependency...
    ".venv\Scripts\python.exe" -m pip install vieneu || (pause & exit /b 1)
    ".venv\Scripts\python.exe" -c "from vieneu import Vieneu" || (pause & exit /b 1)
)
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:3876/api/status | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
    echo [JARVIS] Dang mo giao dien va bo nao...
    start "" /b cmd /d /c call "%~dp0START_JARVIS.bat" <nul
    echo [JARVIS] Cho ket noi toi 60 giay...
    powershell -NoProfile -Command "$ok=$false; for($i=0; $i -lt 30; $i++){ try{$s=Invoke-RestMethod -TimeoutSec 2 http://127.0.0.1:3876/api/status; if($s.ready){$ok=$true;break}}catch{};Start-Sleep -Seconds 2 }; if(!$ok){exit 1}"
    if errorlevel 1 (echo [ERROR] JARVIS Core chua san sang. Kiem tra LM Studio va START_JARVIS.bat. & pause & exit /b 1)
)
echo [JARVIS] Bat micro. Dung Ctrl+C de dung voice.
set "JARVIS_STT_MODEL=large-v3-turbo"
set "JARVIS_HEADSET_MODE=1"

echo [JARVIS] Configuring CUDA libraries...

for /d %%D in (".venv\Lib\site-packages\nvidia\*") do (
    if exist "%%~fD\bin" call set "PATH=%%~fD\bin;%%PATH%%"
)

".venv\Scripts\python.exe" -u voice\jarvis_voice.py
pause
