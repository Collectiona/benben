@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal
if not exist ".venv\Scripts\python.exe" (
    python -m venv .venv || goto fail
)
if not exist node_modules (
    call npm.cmd ci || goto fail
)
".venv\Scripts\python.exe" -m pip install -r voice\requirements.txt || goto fail
".venv\Scripts\python.exe" -m pip check || goto fail
if not exist "models\hf\hub" (
    if exist "%USERPROFILE%\.cache\huggingface\hub" (
        echo [SETUP] Reusing existing model cache...
        robocopy "%USERPROFILE%\.cache\huggingface\hub" "models\hf\hub" /E /SL /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
        if errorlevel 8 goto fail
    )
)
set "HF_HOME=%CD%\models\hf"
set "HF_HUB_OFFLINE=0"
set "TRANSFORMERS_OFFLINE=0"
set "JARVIS_VOICE_OFFLINE=0"
".venv\Scripts\python.exe" -c "from faster_whisper.utils import download_model; download_model('large-v3-turbo')" || goto fail
".venv\Scripts\python.exe" -c "from vieneu import Vieneu; Vieneu(backend='onnx')" || goto fail
".venv\Scripts\python.exe" voice\cuda_runtime.py || goto fail
echo [SETUP] Ready. Start using START_JARVIS_VOICE.bat.
pause
exit /b 0
:fail
echo [ERROR] Setup failed. See the error above.
pause
exit /b 1
