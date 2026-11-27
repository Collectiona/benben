JARVIS NEXT - SAFE LATENCY PATCH (2026-11-24)

Giu nguyen Local Mode, Whisper, Qwen, bo nho va Pipecat.
Chi thay 2 viec:
 - Smart Turn: muc im lang toi da mac dinh 3.0s -> 1.8s (co the tuy chinh)
 - VieNeu: them log thoi gian tao audio chunk dau tien.

1) Dung bot bang Ctrl+C.
2) Giai nen ZIP, mo PowerShell trong thu muc JARVIS_NEXT.
3) Chay lenh (duong dan den APPLY_PATCH.py sau khi giai nen):
   python "C:\duong_dan\APPLY_PATCH.py" "C:\Users\Minh\Documents\JARVIS_NEXT"
4) Bat LM Studio Running; chay lai local:
   python -m uv run --no-sync python bot.py --local
5) Quan sat log: [VieNeu] first PCM ready in xxx ms; Whisper, LLM, latency.
6) Neu JARVIS cat loi vi ban dung 1-2 giay, dung bot va thu 2.5s:
   $env:JARVIS_TURN_STOP_SECS="2.5"
   python -m uv run --no-sync python bot.py --local
   Hoac dung 3s de quay lai timing cu.

ROLLBACK: script tu dong tao thu muc BACKUP_BEFORE_LATENCY_<timestamp>.
Dung bot, copy 2 file bot.py va vieneu_tts.py trong do ve JARVIS_NEXT.

Khong xoa hoac thay doi memory, .venv, .env.
Neu ma nguon da khac, patch TU CHOI thay vi ghi de file.
