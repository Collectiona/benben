JARVIS — Synthesis worker interruption fix (experimental)

Scope: ONLY vieneu_tts.py. Does not change Whisper, Qwen, Smart Turn,
LocalAudioTransport, memory, Pipecat, or .env.

Hypothesis from actual source: the previous per-turn asyncio.to_thread(producer)
was not stopped on interruption; pending bounded Queue.put could hold its thread
and older inference could overlap newer synthesis.

Changes:
- One serialized native VieNeu worker per TTS service, to avoid concurrent calls.
- Cooperative stop_event when a turn is cancelled/closed.
- Cancel pending queue puts; stale frames are not sent into new turns.
- Diagnostic 'Producer finished' and 'Turn cancelled' logging.
- Native inference cannot be killed mid-call; a slow/blocked inference may
  still delay the NEXT synthesis; this patch cannot guarantee recovery.
- Does NOT fix missing Whisper transcripts or false speech detection.

Install: stop bot first. In PowerShell from downloaded ZIP extracted folder:
  python .\APPLY_FIX.py "$HOME\Documents\JARVIS_NEXT"

Launch (keep conservative silence setting):
  cd "$HOME\Documents\JARVIS_NEXT"
  $env:JARVIS_TURN_STOP_SECS="3.0"
  python -m uv run --no-sync python bot.py --local

Rollback: stop bot, copy file 'vieneu_tts.py' from the printed
BACKUP_BEFORE_INTERRUPT_FIX_* directory back to JARVIS_NEXT.

Testing: 1) greet 2) ask for medium answer 3) interrupt midway
4) immediately ask short question 5) repeat 3-5 times. Watch Whisper
Transcription, LLM and VieNeu Producer finished. If no Transcription,
the STT issue remains independent of this adapter.
