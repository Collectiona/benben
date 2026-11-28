# -*- coding: utf-8 -*-
"""Worker VieNeu-TTS: nạp model MỘT LẦN cho cả phiên, nhận lệnh qua stdin.

Chế độ kiểm thử: đặt JARVIS_TTS_FAKE=1 để dùng engine và player giả (không cần VieNeu/loa).
"""
import json
import os
import sys
import threading
import time
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
for _stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

import tts_core  # noqa: E402


def emit(obj):
    print('EVT ' + json.dumps(obj, ensure_ascii=True), flush=True)


def log(text):
    print('LOG ' + str(text), flush=True)


def load_real():
    from voice_adapters import configure_offline
    configure_offline()
    import winsound
    from vieneu import Vieneu

    engine = Vieneu(backend='onnx')
    voices = list(engine._preset_voices)
    voice = next((v for v in voices if v.startswith('H') and v.endswith('ng')), None)
    if not voice:
        raise RuntimeError('Không tìm thấy giọng Hải Đăng')

    class WinPlayer:
        def __init__(self):
            self._stop = threading.Event()

        def play(self, path):
            import sounddevice as sd
            import numpy as np

            self._stop.clear()

            with wave.open(path, 'rb') as w:
                rate = w.getframerate()
                channels = w.getnchannels()
                width = w.getsampwidth()
                raw = w.readframes(w.getnframes())

            dtype = {1: 'uint8', 2: 'int16', 4: 'int32'}[width]
            audio = np.frombuffer(raw, dtype=dtype)
            audio = audio.reshape(-1, channels)

            if self._stop.is_set():
                return

            sd.play(audio, rate, blocking=False)

            while sd.get_stream().active:
                if self._stop.wait(0.01):
                    sd.stop()
                    break

        def stop(self):
            self._stop.set()


    return engine, voice, WinPlayer()


class FakeEngine:
    """Engine giả: độ dài âm thanh tỉ lệ với số ký tự, ghi WAV im lặng."""

    def infer(self, text, voice=None):
        return text

    def save(self, text, path):
        seconds = min(0.4, max(0.05, 0.012 * len(text)))
        frames = int(16000 * seconds)
        with wave.open(path, 'wb') as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b'\x00\x00' * frames)


class FakePlayer:
    def __init__(self):
        self._stop = threading.Event()

    def play(self, path):
        self._stop.clear()
        with wave.open(path, 'rb') as w:
            seconds = w.getnframes() / float(w.getframerate())
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline and not self._stop.is_set():
            time.sleep(0.005)

    def stop(self):
        self._stop.set()


def main():
    if os.getenv('JARVIS_TTS_FAKE') == '1':
        engine, voice, player = FakeEngine(), None, FakePlayer()
        log('Chế độ giả lập (JARVIS_TTS_FAKE=1).')
    else:
        try:
            log('Đang nạp VieNeu...')
            engine, voice, player = load_real()
        except Exception as exc:
            emit({'event': 'fatal', 'message': repr(exc)})
            sys.exit(1)
    core = tts_core.TTSCore(engine, player, emit=emit, voice=voice, log=log)
    emit({'event': 'ready'})
    try:
        tts_core.serve(core, sys.stdin)
    except KeyboardInterrupt:
        core.shutdown()


if __name__ == '__main__':
    main()
