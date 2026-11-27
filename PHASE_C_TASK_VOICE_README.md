# JARVIS Phase C — bounded file tasks and voice lifecycle

Apply over Phase B Integrity. Stop Voice and the Core listener before extracting. No launcher, model, memory, permission manifest or dependency changes.

## Task capability

Open local Chat at http://127.0.0.1:3876. Example (choose a source file that actually exists inside the project):

`Tác vụ: Đọc file test.txt rồi tạo file copy.txt chứa nguyên văn kết quả đọc, không sửa nội dung.`

Inspect the complete plan. Copy the exact `Xác nhận tác vụ <token>` line into Chat. Nothing is executed until confirmation. The plan expires in 5 minutes, is discarded on a different ordinary request, and is consumed once. `Hủy tác vụ` discards it. Voice cannot approve writes. The new path uses local filesystem I/O (not MCP execution), requires the existing read/write capability flags, validates read paths using the existing project path guard, and only creates new TXT/MD files in `task_outputs/` under the project root. Maximum 4 steps, 20 KB per text. All reads precede writes. Read output is copied verbatim as UTF-8 text, not fed back into the model. Existing output files and linked output directory are rejected; exclusive creation and read-back verify each write. Failure or cancellation stops further steps and reports verified progress; no rollback or automatic retry, and a failed write can leave a partial file. Not a sandbox against concurrent hostile filesystem manipulation. No deletion, overwriting, arbitrary command execution, external writes, or generic dynamic write plugins. This is not a general autonomous write agent.

Alternative deterministic plan (no inference):
`Tác vụ: [{"op":"read","path":"test.txt"},{"op":"create","name":"copy.txt","from":1}]`

## Voice

Existing Whisper CUDA / int8_float16 and VieNeu ONNX defaults unchanged. Optional from PowerShell before starting Voice:

`$env:JARVIS_VOICE_OFFLINE = '1'`

` .\START_JARVIS_VOICE.bat`

Sets Hugging Face/Transformers offline flags before import and Whisper local_files_only. Requires already cached assets; no automatic network fallback, not a guarantee of OS-level network isolation. To revert, stop Voice and run `Remove-Item Env:JARVIS_VOICE_OFFLINE -ErrorAction SilentlyContinue` in the same shell. Optional JARVIS_STT_LOCAL_PATH points to an existing compatible Whisper model; JARVIS_TTS_WORKER can point to a trusted local Python worker implementing the existing JSON-line protocol. This does not implement alternate speech protocols. Voice shutdown interrupts the pipeline and stops its worker; Core and LM Studio lifetime remain controlled by the existing launcher. No new inference on ordinary turns.

## Evaluation

`JARVIS_EVALUATE.bat` includes `live-task`, which uses actual local model planning and real temporary files; it verifies no write before approval, exact output, single inference, and rejection of token replay. No production task data is written by this check. Compact report remains enabled. Other live checks preserve their prior behavior.

Local development tests: 86 JS, 59 Python passed on Linux with simulated external Windows/model components as in the baseline. Live task/plugin/workflow scripts checked with simulated HTTP model responses; actual LM Studio, Windows PowerShell, microphone, CUDA/TTS cache and startup performance still require real-machine verification.
