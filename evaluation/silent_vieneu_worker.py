"""Test-only real VieNeu worker that validates synthesized WAVs without playback."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parents[1] / 'voice'
sys.path.insert(0, str(HERE))
for stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

os.environ['JARVIS_VOICE_OFFLINE'] = '1'
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'

from voice_adapters import configure_offline  # noqa: E402
from tts_core import TTSCore, serve  # noqa: E402
from vieneu import Vieneu  # noqa: E402


def emit(event):
    print('EVT ' + json.dumps(event, ensure_ascii=True), flush=True)


def log(text):
    print('LOG ' + str(text), flush=True)


class SilentPlayer:
    def __init__(self):
        self.last_audio = None

    def play(self, path):
        with wave.open(path, 'rb') as audio:
            frames, rate = audio.getnframes(), audio.getframerate()
            self.last_audio = {
                'frames': frames,
                'sampleRate': rate,
                'channels': audio.getnchannels(),
                'bytes': os.path.getsize(path),
                'durationSeconds': frames / rate if rate else 0,
            }
        if not self.last_audio['durationSeconds'] or self.last_audio['bytes'] < 44:
            raise RuntimeError('VieNeu output WAV is empty or invalid.')

    def stop(self):
        pass


def main():
    configure_offline()
    log('Loading local VieNeu ONNX in offline mode.')
    engine = Vieneu(backend='onnx')
    voice = next((name for name in engine._preset_voices if name.startswith('H') and name.endswith('ng')), None)
    if not voice:
        raise RuntimeError('Configured Hải Đăng preset is unavailable locally.')
    player = SilentPlayer()

    def measured_emit(event):
        if event.get('event') == 'played' and player.last_audio:
            event['audio'] = player.last_audio
        emit(event)

    with tempfile.TemporaryDirectory(prefix='ben-live-voice-silent-') as scratch:
        core = TTSCore(engine, player, measured_emit, voice=voice, tmpdir=scratch, log=log)
        emit({'event': 'ready'})
        serve(core, sys.stdin)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        emit({'event': 'fatal', 'message': repr(exc)})
        raise
