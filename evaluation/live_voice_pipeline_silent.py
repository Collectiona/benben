"""End-to-end local Core -> VoicePipeline -> VieNeu synthesis, without playback."""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'voice'))
os.environ['JARVIS_VOICE_OFFLINE'] = '1'
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

from voice_pipeline import TTSClient, VoicePipeline  # noqa: E402


def main():
    events, logs = [], []
    worker = Path(__file__).with_name('silent_vieneu_worker.py')
    tts = TTSClient(
        command=[sys.executable, '-u', str(worker)],
        env={'JARVIS_VOICE_OFFLINE': '1', 'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1'},
        log=logs.append,
        on_event=lambda event: events.append({**event, 'receivedAt': time.perf_counter()}),
    )
    started = time.perf_counter()
    try:
        tts.start()
        if not tts.ready.wait(120):
            raise TimeoutError('VieNeu worker did not become ready: ' + str(tts.fatal or logs[-5:]))
        ready_seconds = time.perf_counter() - started
        pipeline = VoicePipeline(tts, log=logs.append)
        pipeline.submit('Trả lời một câu ngắn, tự nhiên để xác nhận BEN Voice đang hoạt động.')
        deadline = time.perf_counter() + 120
        while pipeline.busy() and time.perf_counter() < deadline:
            time.sleep(0.1)
        if pipeline.busy():
            raise TimeoutError('Voice pipeline did not finish within 120 seconds.')
        time.sleep(0.1)

        played = [event for event in events if event.get('event') == 'played']
        errors = [event for event in events if event.get('event') in ('error', 'fatal')]
        answer = next((line[5:] for line in reversed(logs) if line.startswith('Ben: ')), '')
        if errors:
            raise RuntimeError('Voice worker reported errors: ' + json.dumps(errors, ensure_ascii=False))
        if not answer.strip() or not played:
            raise AssertionError('Core returned no answer or no valid segment reached TTS.')
        if any(not event.get('audio', {}).get('durationSeconds') or event['audio'].get('bytes', 0) <= 44 for event in played):
            raise AssertionError('A synthesized segment was empty or invalid.')
        if '<think>' in answer or 'tool_calls' in answer or '"arguments"' in answer:
            raise AssertionError('Reasoning or tool arguments reached the spoken-text pipeline.')

        first_wav_seconds = min(event['receivedAt'] - started for event in played)
        print(json.dumps({
            'pass': True,
            'model': os.getenv('JARVIS_LLM_MODEL', 'Qwen3-4B configured in Core'),
            'path': 'Core /api/voice-stream → sentence segmenter → VieNeu ONNX',
            'playback': 'disabled; generated WAV validated then temporary files removed',
            'workerReadySeconds': round(ready_seconds, 3),
            'firstCompletedWavSeconds': round(first_wav_seconds, 3),
            'totalSeconds': round(time.perf_counter() - started, 3),
            'answer': answer,
            'segments': [event['audio'] for event in played],
            'privacy': 'no reasoning or tool arguments observed',
        }, ensure_ascii=True))
    finally:
        tts.stop()


if __name__ == '__main__':
    main()
