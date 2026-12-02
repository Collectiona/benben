"""Run one real, offline VieNeu synthesis with a silent player; never opens audio devices."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import sys
import threading
import time
import wave
from pathlib import Path

os.environ['JARVIS_VOICE_OFFLINE'] = '1'
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
os.environ.setdefault('OMP_NUM_THREADS', '4')
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'voice'))

from voice_adapters import configure_offline  # noqa: E402
from tts_core import TTSCore  # noqa: E402


class SilentPlayer:
    def __init__(self):
        self.wav = None

    def play(self, path):
        with wave.open(path, 'rb') as audio:
            frames = audio.getnframes()
            rate = audio.getframerate()
            self.wav = {
                'frames': frames,
                'sampleRate': rate,
                'channels': audio.getnchannels(),
                'sampleWidth': audio.getsampwidth(),
                'bytes': os.path.getsize(path),
                'durationSeconds': frames / rate if rate else 0,
            }
        if not self.wav['durationSeconds'] or self.wav['bytes'] < 44:
            raise RuntimeError('VieNeu produced an empty or invalid WAV.')

    def stop(self):
        pass


def gpu_sample():
    try:
        row = subprocess.check_output(
            ['nvidia-smi', '--query-gpu=memory.used,utilization.gpu', '--format=csv,noheader,nounits'],
            text=True, timeout=2,
        ).strip().split(',')
        return {'vramMiB': int(row[0]), 'gpuPercent': int(row[1])}
    except Exception:
        return None


def main():
    configure_offline()
    started = time.perf_counter()
    gpu_before = gpu_sample()
    from vieneu import Vieneu

    engine = Vieneu(backend='onnx')
    voices = list(engine._preset_voices)
    voice = next((name for name in voices if name.startswith('H') and name.endswith('ng')), None)
    if not voice:
        raise RuntimeError('Configured Hải Đăng preset is not available locally.')
    load_seconds = time.perf_counter() - started
    terminal = threading.Event()
    events = []
    player = SilentPlayer()

    def emit(event):
        events.append(event)
        if event.get('event') in ('played', 'error', 'skipped'):
            terminal.set()

    with tempfile.TemporaryDirectory(prefix='ben-vieneu-silent-') as scratch:
        core = TTSCore(engine, player, emit=emit, voice=voice, tmpdir=scratch, log=lambda _: None)
        core.start()
        synthesis_started = time.perf_counter()
        core.submit('synthetic-live-voice-check', 1, 'Chào cậu chủ. Đây là phép thử giọng nói cục bộ.')
        if not terminal.wait(120):
            core.shutdown()
            raise TimeoutError('VieNeu synthesis did not finish within 120 seconds.')
        synthesis_seconds = time.perf_counter() - synthesis_started
        core.shutdown()
        result = next((event for event in events if event.get('event') in ('played', 'error', 'skipped')), {})
        if result.get('event') != 'played' or not player.wav:
            raise RuntimeError('VieNeu synthesis failed: ' + json.dumps(result, ensure_ascii=False))
        gpu_after = gpu_sample()
        print(json.dumps({
            'pass': True,
            'backend': 'VieNeu ONNX, local/offline',
            'audioOutput': 'silent inspection only; no speaker or microphone opened',
            'modelLoadSeconds': round(load_seconds, 3),
            'synthesisSeconds': round(synthesis_seconds, 3),
            'wav': player.wav,
            'gpuBefore': gpu_before,
            'gpuAfter': gpu_after,
            'totalSeconds': round(time.perf_counter() - started, 3),
        }, ensure_ascii=False))


if __name__ == '__main__':
    main()
