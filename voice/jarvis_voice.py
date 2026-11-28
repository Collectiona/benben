# -*- coding: utf-8 -*-
"""Client giọng nói liên tục cho JARVIS: micro -> Whisper -> Qwen (stream) -> VieNeu (stream).

Chỉ phần micro/VAD/nhận diện nằm ở đây. Pipeline trả lời nằm trong voice_pipeline.py để kiểm thử được.
Không sửa lõi JARVIS hay bộ nhớ.
"""
import os
import queue
import re
import threading
import time
_STARTUP = time.monotonic()
from collections import deque
from voice_adapters import create_stt, create_tts, configure_offline

_OFFLINE = configure_offline()

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel

from voice_pipeline import TTSClient, VoicePipeline
from asr_guard import validate_segments
from speech_vocabulary import SpeechVocabulary


def startup(stage, started=_STARTUP):
    if os.getenv('JARVIS_DEBUG') == '1':
        print(f"[STARTUP] {stage}: {(time.monotonic() - started)*1000:.0f} ms", flush=True)


startup("imports")
if _OFFLINE:
    print("[STARTUP] offline voice cache enabled", flush=True)

HOTWORDS = os.getenv('JARVIS_STT_HOTWORDS', 'Ben, JARVIS')
ADAPTIVE_SPEECH = os.getenv('JARVIS_ADAPTIVE_SPEECH', '0') == '1'

RATE = 16000
FRAME_MS = 30
BLOCK = int(RATE * FRAME_MS / 1000)
MAX_UTTERANCE = 20.0
SILENCE_END = float(os.getenv('JARVIS_SILENCE_END', '0.45'))
MIN_UTTERANCE = 0.35
PRE_ROLL = 0.36
WAKE_TIMEOUT = 25.0
ECHO_TAIL = 0.4  # giây bỏ qua sau khi JARVIS nói xong, tránh tự nghe lại tiếng loa
MODEL = os.getenv('JARVIS_STT_MODEL', 'large-v3-turbo')
# Mặc định chế độ loa: chờ JARVIS nói xong để tránh tự nghe lại. Tai nghe: có thể ngắt lời.
HEADSET_MODE = os.getenv('JARVIS_HEADSET_MODE', '0') == '1'
NOISE_FLOOR = float(os.getenv('JARVIS_MIC_THRESHOLD', '0.013'))

WAKE = re.compile(r'\b(?:ben|bên|bén)\b', re.I)
STOP_RE = re.compile(r'^(?:dừng|dừng lại|dừng đi|ngừng|thôi|im|im đi)\b', re.I)


def say(*parts):
    print(*parts, flush=True)


def wake_strip(text):
    text = text.lstrip()
    found = WAKE.match(text)
    if not found:
        suffix = re.search(r'[,，]\s*(?:ben|bên|bén)[.!?\s]*$', text, re.I)
        if suffix:
            return True, text[:suffix.start()].strip()
        return False, text
    cleaned = text[found.end():].strip(' \t,.:!?')
    return True, cleaned


class Voice:
    def __init__(self):
        self.frames = queue.Queue(maxsize=350)
        self.speech_vocabulary = SpeechVocabulary()
        self.tts = create_tts(TTSClient, log=self.tts_log)
        self.pipeline = VoicePipeline(self.tts, log=say)
        self.mic_threshold = NOISE_FLOOR
        self.last_wake = 0.0
        self.gate_until = 0.0
        self._was_busy = False

    def tts_log(self, message):
        if os.getenv('JARVIS_DEBUG') == '1' or not message.startswith('[TTS] Tạo xong đoạn'):
            say(message)
        if message == "[TTS] VieNeu sẵn sàng.":
            startup("tts_ready")

    def audio_callback(self, indata, frames, timing, status):
        try:
            self.frames.put_nowait(indata[:, 0].copy())
        except queue.Full:
            try:
                self.frames.get_nowait()
            except queue.Empty:
                pass
            try:
                self.frames.put_nowait(indata[:, 0].copy())
            except queue.Full:
                pass

    def _gate_closed(self, now):
        """Micro bị khoá khi JARVIS đang trả lời (chế độ loa) hoặc vừa nói xong."""
        busy = self.pipeline.busy()
        if busy:
            self.last_wake = now
        if busy:
            self._was_busy = True
        elif self._was_busy:
            self._was_busy = False
            self.gate_until = now + ECHO_TAIL
        return (busy or now < self.gate_until) and not HEADSET_MODE

    def run(self):
        threading.Thread(target=self.tts.start, daemon=True).start()
        say('Đang nạp Whisper', MODEL)
        started = time.monotonic()
        whisper = create_stt(WhisperModel, MODEL)
        startup("whisper_load", started)
        say('Sau khi gọi, có thể nói tiếp trong 25 giây mà không cần gọi lại.')
        if HEADSET_MODE:
            say('Chế độ tai nghe: có thể ngắt lời khi JARVIS đang nói (nói "Ben dừng lại" hoặc nói câu mới).')
        else:
            say('Chế độ loa: chờ JARVIS nói xong để tránh tự nghe lại giọng.')
        pre = deque(maxlen=max(1, int(PRE_ROLL * RATE / BLOCK)))
        recording = []
        voiced = 0
        silent = 0
        with sd.InputStream(samplerate=RATE, channels=1, dtype='float32', blocksize=BLOCK, callback=self.audio_callback):
            startup("microphone_ready")
            say('JARVIS VOICE: Sẵn sàng. Gọi "Ben" để bắt đầu.')
            while True:
                try:
                    frame = self.frames.get(timeout=0.5)
                except queue.Empty:
                    continue
                now = time.monotonic()
                if self._gate_closed(now):
                    recording = []
                    silent = 0
                    voiced = 0
                    pre.clear()
                    continue
                rms = float(np.sqrt(np.mean(frame * frame)))
                speaking_now = rms >= self.mic_threshold
                if not recording:
                    pre.append(frame)
                    if speaking_now:
                        voiced += 1
                        if voiced >= 5:
                            if HEADSET_MODE and self.pipeline.busy():
                                self.pipeline.interrupt()
                                self.last_wake = now
                                say('[BARGE-IN] Voice detected - interrupted.')
                            recording = list(pre)
                            silent = 0
                    else:
                        voiced = 0
                    continue
                recording.append(frame)
                silent = 0 if speaking_now else silent + 1
                duration = len(recording) * BLOCK / RATE
                if silent * FRAME_MS < SILENCE_END * 1000 and duration < MAX_UTTERANCE:
                    continue
                data = np.concatenate(recording).astype(np.float32)
                recording = []
                voiced = 0
                silent = 0
                pre.clear()
                if duration < MIN_UTTERANCE:
                    continue
                try:
                    stt_started = time.monotonic()
                    segments, _ = whisper.transcribe(
                        data, language='vi', beam_size=5, best_of=1,
                        vad_filter=True, vad_parameters={
                            "min_speech_duration_ms": 150,
                            "min_silence_duration_ms": 200,
                            "speech_pad_ms": 150,
                        }, condition_on_previous_text=False, hotwords=self.speech_vocabulary.hotwords(HOTWORDS) if ADAPTIVE_SPEECH else HOTWORDS,
                    )
                    utterance, reject_reason = validate_segments(segments)
                    say(f'[LATENCY] Nhận diện: {time.monotonic() - stt_started:.2f}s')
                except Exception as exc:
                    say('Lỗi nhận giọng:', exc)
                    continue
                if not utterance:
                    say(f'[ASR FILTER] {reject_reason}')
                    continue
                say('Cậu chủ:', utterance)
                now = time.monotonic()
                woke, cleaned = wake_strip(utterance)
                # During an active conversation retain ambiguous initial words;
                # only a standalone name, explicit separator or stop is a wake prefix.
                if woke and cleaned and WAKE.match(utterance.lstrip()) and now - self.last_wake <= WAKE_TIMEOUT:
                    tail = utterance.lstrip()[WAKE.match(utterance.lstrip()).end():]
                    if not tail.lstrip().startswith((',', ':', '.')) and not STOP_RE.match(cleaned):
                        woke, cleaned = False, utterance
                if woke:
                    self.last_wake = now
                if not woke and (now - self.last_wake) > WAKE_TIMEOUT:
                    say('(Chưa gọi Ben; bỏ qua)')
                    continue
                if woke and not cleaned:
                    say('JARVIS: Tôi đang nghe.')
                    continue
                message = cleaned if woke else utterance
                if STOP_RE.match(message.strip()):
                    self.pipeline.interrupt()
                    self.last_wake = now
                    say('JARVIS: Da dung.')
                    continue

                if ADAPTIVE_SPEECH:
                    corrected = self.speech_vocabulary.correct(message)
                    if corrected != message:
                        say('[ASR CORRECTION] Đã áp dụng từ vựng xác nhận.')
                    message = corrected
                self.last_wake = now
                busy = self.pipeline.busy()
                if busy:
                    if STOP_RE.match(message.strip()):
                        self.pipeline.interrupt()
                        say('JARVIS: Đã dừng.')
                        continue
                    # Người dùng nói câu mới khi JARVIS đang trả lời: ngắt câu cũ, trả lời câu mới.
                    self.pipeline.interrupt()
                try:
                    self.pipeline.submit(message)
                except RuntimeError as exc:
                    say('Lỗi:', exc)


if __name__ == '__main__':
    if os.name != 'nt':
        say('Chương trình giọng nói này được thiết kế để chạy trên Windows 11.')
    voice = Voice()
    try:
        voice.run()
    except KeyboardInterrupt:
        say('\nĐã dừng JARVIS Voice.')
    finally:
        voice.pipeline.interrupt()
        voice.tts.stop()

, text, re.I)
        if suffix:
            return True, text[:suffix.start()].strip()
        return False, text
    cleaned = (text[:found.start()] + ' ' + text[found.end():]).strip(' \t,.:!?')
    return True, cleaned


class Voice:
    def __init__(self):
        self.frames = queue.Queue(maxsize=350)
        self.speech_vocabulary = SpeechVocabulary()
        self.tts = create_tts(TTSClient, log=self.tts_log)
        self.pipeline = VoicePipeline(self.tts, log=say)
        self.mic_threshold = NOISE_FLOOR
        self.last_wake = 0.0
        self.gate_until = 0.0
        self._was_busy = False

    def tts_log(self, message):
        say(message)
        if message == "[TTS] VieNeu sẵn sàng.":
            startup("tts_ready")

    def audio_callback(self, indata, frames, timing, status):
        try:
            self.frames.put_nowait(indata[:, 0].copy())
        except queue.Full:
            try:
                self.frames.get_nowait()
            except queue.Empty:
                pass
            try:
                self.frames.put_nowait(indata[:, 0].copy())
            except queue.Full:
                pass

    def _gate_closed(self, now):
        """Micro bị khoá khi JARVIS đang trả lời (chế độ loa) hoặc vừa nói xong."""
        busy = self.pipeline.busy()
        if busy:
            self.last_wake = now
        if busy:
            self._was_busy = True
        elif self._was_busy:
            self._was_busy = False
            self.gate_until = now + ECHO_TAIL
        return (busy or now < self.gate_until) and not HEADSET_MODE

    def run(self):
        threading.Thread(target=self.tts.start, daemon=True).start()
        say('Đang nạp Whisper', MODEL, '(lần đầu có thể tải mô hình)...')
        started = time.monotonic()
        whisper = create_stt(WhisperModel, MODEL)
        startup("whisper_load", started)
        say('Sau khi gọi, có thể nói tiếp trong 25 giây mà không cần gọi lại.')
        if HEADSET_MODE:
            say('Chế độ tai nghe: có thể ngắt lời khi JARVIS đang nói (nói "Ben dừng lại" hoặc nói câu mới).')
        else:
            say('Chế độ loa: chờ JARVIS nói xong để tránh tự nghe lại giọng.')
        pre = deque(maxlen=max(1, int(PRE_ROLL * RATE / BLOCK)))
        recording = []
        voiced = 0
        silent = 0
        with sd.InputStream(samplerate=RATE, channels=1, dtype='float32', blocksize=BLOCK, callback=self.audio_callback):
            startup("microphone_ready")
            say('JARVIS VOICE: Sẵn sàng. Gọi "Ben" để bắt đầu.')
            while True:
                try:
                    frame = self.frames.get(timeout=0.5)
                except queue.Empty:
                    continue
                now = time.monotonic()
                if self._gate_closed(now):
                    recording = []
                    silent = 0
                    voiced = 0
                    pre.clear()
                    continue
                rms = float(np.sqrt(np.mean(frame * frame)))
                speaking_now = rms >= self.mic_threshold
                if not recording:
                    pre.append(frame)
                    if speaking_now:
                        voiced += 1
                        if voiced >= 5:
                            if HEADSET_MODE and self.pipeline.busy():
                                self.pipeline.interrupt()
                                self.last_wake = now
                                say('[BARGE-IN] Voice detected - interrupted.')
                            recording = list(pre)
                            silent = 0
                    else:
                        voiced = 0
                    continue
                recording.append(frame)
                silent = 0 if speaking_now else silent + 1
                duration = len(recording) * BLOCK / RATE
                if silent * FRAME_MS < SILENCE_END * 1000 and duration < MAX_UTTERANCE:
                    continue
                data = np.concatenate(recording).astype(np.float32)
                recording = []
                voiced = 0
                silent = 0
                pre.clear()
                if duration < MIN_UTTERANCE:
                    continue
                try:
                    stt_started = time.monotonic()
                    segments, _ = whisper.transcribe(
                        data, language='vi', beam_size=5, best_of=1,
                        vad_filter=True, vad_parameters={
                            "min_speech_duration_ms": 150,
                            "min_silence_duration_ms": 200,
                            "speech_pad_ms": 150,
                        }, condition_on_previous_text=False, hotwords=self.speech_vocabulary.hotwords(HOTWORDS) if ADAPTIVE_SPEECH else HOTWORDS,
                    )
                    utterance, reject_reason = validate_segments(segments)
                    say(f'[LATENCY] Nhận diện: {time.monotonic() - stt_started:.2f}s')
                except Exception as exc:
                    say('Lỗi nhận giọng:', exc)
                    continue
                if not utterance:
                    say(f'[ASR FILTER] {reject_reason}')
                    continue
                say('Cậu chủ:', utterance)
                now = time.monotonic()
                woke, cleaned = wake_strip(utterance)
                # During an active conversation retain ambiguous initial words;
                # only a standalone name, explicit separator or stop is a wake prefix.
                if woke and cleaned and now - self.last_wake <= WAKE_TIMEOUT:
                    tail = utterance.lstrip()[WAKE.match(utterance.lstrip()).end():]
                    if not tail.lstrip().startswith((',', ':', '.')) and not STOP_RE.match(cleaned):
                        woke, cleaned = False, utterance
                if woke:
                    self.last_wake = now
                if not woke and (now - self.last_wake) > WAKE_TIMEOUT:
                    say('(Chưa gọi Ben; bỏ qua)')
                    continue
                if woke and not cleaned:
                    say('JARVIS: Tôi đang nghe.')
                    continue
                message = cleaned if woke else utterance
                if STOP_RE.match(message.strip()):
                    self.pipeline.interrupt()
                    self.last_wake = now
                    say('JARVIS: Da dung.')
                    continue

                if ADAPTIVE_SPEECH:
                    corrected = self.speech_vocabulary.correct(message)
                    if corrected != message:
                        say('[ASR CORRECTION] Đã áp dụng từ vựng xác nhận.')
                    message = corrected
                self.last_wake = now
                busy = self.pipeline.busy()
                if busy:
                    if STOP_RE.match(message.strip()):
                        self.pipeline.interrupt()
                        say('JARVIS: Đã dừng.')
                        continue
                    # Người dùng nói câu mới khi JARVIS đang trả lời: ngắt câu cũ, trả lời câu mới.
                    self.pipeline.interrupt()
                try:
                    self.pipeline.submit(message)
                except RuntimeError as exc:
                    say('Lỗi:', exc)


if __name__ == '__main__':
    if os.name != 'nt':
        say('Chương trình giọng nói này được thiết kế để chạy trên Windows 11.')
    voice = Voice()
    try:
        voice.run()
    except KeyboardInterrupt:
        say('\nĐã dừng JARVIS Voice.')
    finally:
        voice.pipeline.interrupt()
        voice.tts.stop()

