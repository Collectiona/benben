# -*- coding: utf-8 -*-
"""Lõi worker TTS: hàng đợi có hủy, pipeline tổng hợp -> phát.

Không import winsound hay vieneu ở đây: engine và player được truyền vào,
nên toàn bộ logic hàng đợi có thể kiểm thử trên mọi máy.

Giao thức stdin (JSON mỗi dòng):  {"op":"speak","gid":..,"seq":..,"text":..}
                                  {"op":"cancel","gid":..}
                                  {"op":"stop"}
Sự kiện stdout: dòng bắt đầu bằng "EVT " + JSON, gồm played | skipped | error (đúng một lần cho mỗi
yêu cầu speak) và idle khi không còn việc.
"""
import itertools
import hashlib
from collections import OrderedDict
import json
import os
import queue
import tempfile
import threading
import time
from dataclasses import dataclass
from typing import Optional

from speech_text import split_long

PART_CHARS = int(os.getenv('JARVIS_TTS_PART_CHARS', '170'))


@dataclass
class Job:
    gid: str
    seq: int
    text: str


@dataclass
class Piece:
    job: Job
    wav: Optional[str]
    last: bool
    status: str = 'ok'
    message: str = ''


def _remove(path):
    try:
        os.remove(path)
    except OSError:
        pass


class TTSCore:
    """Pipeline hai luồng: tổng hợp (engine.infer) chạy trước, phát (player.play) chạy sau.

    Hàng đợi âm thanh có giới hạn (maxsize=2) để tổng hợp không chạy quá xa việc phát.
    """

    def __init__(self, engine, player, emit, voice=None, tmpdir=None, part_chars=PART_CHARS, log=None):
        self.engine = engine
        self.player = player
        self.emit = emit
        self.voice = voice
        self.part_chars = part_chars
        self.tmpdir = tmpdir or tempfile.mkdtemp(prefix='jarvis_tts_')
        self._log = log or (lambda s: None)
        self._jobs = queue.Queue(maxsize=256)
        self._audio = queue.Queue(maxsize=2)
        self._lock = threading.Lock()
        self._cancelled = set()
        self._pending = 0
        self._current = None
        self._counter = itertools.count(1)
        self._cache = OrderedDict()

    # ----- công khai -----
    def start(self):
        for target in (self._synth_loop, self._play_loop):
            threading.Thread(target=target, daemon=True).start()

    def submit(self, gid, seq, text):
        text = (text or '').strip()
        if not text:
            return False
        with self._lock:
            self._pending += 1
        self._jobs.put(Job(gid, seq, text))
        return True

    def cancel(self, gid):
        with self._lock:
            self._cancelled.add(gid)
            current = self._current
        if current == gid:
            self.player.stop()

    def shutdown(self):
        self._jobs.put(None)

    # ----- nội bộ -----
    def _is_cancelled(self, gid):
        with self._lock:
            return gid in self._cancelled

    def _finish(self, job, status, message=''):
        event = {'event': status, 'gid': job.gid, 'seq': job.seq}
        if message:
            event['message'] = message
        self.emit(event)
        with self._lock:
            self._pending -= 1
            idle = self._pending == 0
        if idle:
            self.emit({'event': 'idle'})

    def _synth_loop(self):
        while True:
            job = self._jobs.get()
            if job is None:
                self._audio.put(None)
                return
            if self._is_cancelled(job.gid):
                self._audio.put(Piece(job, None, True, 'skipped'))
                continue
            try:
                # Start each response with a shorter natural phrase, then synthesize remaining text normally.
                first_limit = min(self.part_chars, 85)
                if job.seq == 1 and len(job.text) > first_limit:
                    first = split_long(job.text, first_limit)[0]
                    parts = [first] + split_long(job.text[len(first):].strip(), self.part_chars)
                else:
                    parts = split_long(job.text, self.part_chars)
                for idx, part in enumerate(parts):
                    if self._is_cancelled(job.gid):
                        self._audio.put(Piece(job, None, True, 'skipped'))
                        break
                    t0 = time.monotonic()
                    path = os.path.join(self.tmpdir, f'{next(self._counter):06d}.wav')
                    key = hashlib.sha256((str(self.voice) + '\0' + part).encode('utf-8')).hexdigest()
                    cached = self._cache.get(key)
                    if cached:
                        with open(path, 'wb') as f:
                            f.write(cached)
                        self._cache.move_to_end(key)
                    else:
                        audio = self.engine.infer(part, voice=self.voice)
                        self.engine.save(audio, path)
                        if len(part) <= 120:
                            if os.path.getsize(path) <= 1024 * 1024:
                                with open(path, 'rb') as f:
                                    self._cache[key] = f.read()
                                while len(self._cache) > 24 or sum(map(len, self._cache.values())) > 8 * 1024 * 1024:
                                    self._cache.popitem(last=False)
                    self._log(f'Tạo xong đoạn {job.seq}.{idx + 1}/{len(parts)} sau {time.monotonic() - t0:.2f}s')
                    self._audio.put(Piece(job, path, idx == len(parts) - 1))
            except Exception as exc:
                self._audio.put(Piece(job, None, True, 'error', repr(exc)))

    def _play_loop(self):
        while True:
            piece = self._audio.get()
            if piece is None:
                return
            job = piece.job
            if piece.wav is None:
                if piece.status == 'error':
                    self._finish(job, 'error', piece.message)
                else:
                    self._finish(job, 'skipped')
                continue
            if self._is_cancelled(job.gid):
                _remove(piece.wav)
                if piece.last:
                    self._finish(job, 'skipped')
                continue
            with self._lock:
                self._current = job.gid
            status, message = 'played', ''
            try:
                self.player.play(piece.wav)
            except Exception as exc:
                status, message = 'error', repr(exc)
            finally:
                with self._lock:
                    self._current = None
                _remove(piece.wav)
            if self._is_cancelled(job.gid) and status == 'played':
                status = 'skipped'      # đoạn đang phát bị dừng do ngắt lời
            if piece.last:
                self._finish(job, status, message)


def serve(core, stream):
    """Vòng đọc lệnh từ stream (thường là stdin). Lệnh cancel được xử lý ngay, không chờ tổng hợp."""
    core.start()
    for raw in stream:
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            core._log('Dòng lệnh TTS không hợp lệ, bỏ qua.')
            continue
        op = msg.get('op')
        if op == 'speak':
            core.submit(str(msg.get('gid', '')), int(msg.get('seq', 0)), msg.get('text', ''))
        elif op == 'cancel':
            core.cancel(str(msg.get('gid', '')))
        elif op == 'stop':
            break
    core.shutdown()
