# -*- coding: utf-8 -*-
"""Pipeline giọng nói: BEN Core (stream NDJSON) -> câu hoàn chỉnh -> worker VieNeu.

Không phụ thuộc micro, Whisper hay sounddevice, nên có thể kiểm thử độc lập.
"""
import http.client
import json
import os
import queue
import socket
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from speech_text import SpeechSegmenter, clean_for_speech, split_long

STREAM_URL = os.getenv('JARVIS_STREAM_URL', 'http://127.0.0.1:3876/api/voice-stream')
IDLE_TIMEOUT = float(os.getenv('JARVIS_STREAM_IDLE_TIMEOUT', '120'))
ERROR_SPEECH = 'Xin lỗi cậu chủ, Ben gặp lỗi kỹ thuật. Chi tiết đã ghi trong cửa sổ log.'


class StreamCancelled(Exception):
    """Lượt trả lời bị hủy theo yêu cầu (người dùng ngắt lời)."""


class TTSClient:
    """Quản lý tiến trình tts_vieneu.py. Không khởi động lại tiến trình khi ngắt lời."""

    def __init__(self, command=None, env=None, log=print, on_event=None):
        self.command = command or [sys.executable, '-u', str(Path(__file__).with_name('tts_vieneu.py'))]
        self.extra_env = env or {}
        self.log = log
        self.on_event = on_event
        self._proc = None
        self._closed = False
        self._proc_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._pending = 0
        self._idle = threading.Event()
        self._idle.set()
        self.ready = threading.Event()
        self.fatal = None

    def start(self):
        with self._proc_lock:
            if self._closed:
                return
            if self._proc is not None and self._proc.poll() is None:
                return
            env = dict(os.environ)
            env.update(self.extra_env)
            env['PYTHONIOENCODING'] = 'utf-8'
            self.ready.clear()
            self._proc = subprocess.Popen(
                self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
                bufsize=1, env=env,
            )
            threading.Thread(target=self._reader, args=(self._proc,), daemon=True).start()

    def _reader(self, proc):
        try:
            for raw in proc.stdout:
                line = raw.rstrip('\r\n')
                if line.startswith('EVT '):
                    try:
                        self._on_event(json.loads(line[4:]))
                    except ValueError:
                        self.log('[TTS] Sự kiện không hợp lệ: ' + line[:200])
                elif line.startswith('LOG '):
                    self.log('[TTS] ' + line[4:])
                elif line.strip():
                    self.log('[TTS] ' + line)
        finally:
            self._reset_pending()
            self.log('[TTS] Tiến trình VieNeu đã dừng.')

    def _on_event(self, ev):
        kind = ev.get('event')
        if kind == 'ready':
            self.ready.set()
            self.log('[TTS] VieNeu sẵn sàng.')
        elif kind == 'fatal':
            self.fatal = ev.get('message')
            self.log('[TTS] Lỗi nạp VieNeu: ' + str(self.fatal))
        elif kind in ('played', 'skipped', 'error'):
            if kind == 'error':
                self.log(f"[TTS] Lỗi đoạn {ev.get('seq')}: {ev.get('message')}")
            with self._state_lock:
                self._pending = max(0, self._pending - 1)
                if self._pending == 0:
                    self._idle.set()
        if self.on_event:
            self.on_event(ev)

    def _reset_pending(self):
        with self._state_lock:
            self._pending = 0
            self._idle.set()

    def _send(self, msg):
        with self._proc_lock:
            proc = self._proc
            if self._closed and msg.get('op') != 'stop':
                return False
            if proc is None or proc.poll() is not None:
                return False
            try:
                proc.stdin.write(json.dumps(msg, ensure_ascii=True) + '\n')
                proc.stdin.flush()
                return True
            except (OSError, ValueError):
                return False

    def speak(self, gid, seq, text):
        self.start()
        with self._state_lock:
            self._pending += 1
            self._idle.clear()
        if not self._send({'op': 'speak', 'gid': gid, 'seq': seq, 'text': text}):
            with self._state_lock:
                self._pending = max(0, self._pending - 1)
                if self._pending == 0:
                    self._idle.set()
            raise RuntimeError('Không gửi được đoạn nói tới worker VieNeu.')

    def cancel(self, gid):
        self._send({'op': 'cancel', 'gid': gid})

    def is_idle(self):
        return self._idle.is_set()

    def wait_idle(self, timeout=None):
        return self._idle.wait(timeout)

    def stop(self):
        with self._proc_lock:
            self._closed = True
            proc = self._proc
        self._send({'op': 'stop'})
        if proc is not None:
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)


def stream_answer(message, on_sentence, cancel_event, url=STREAM_URL, idle_timeout=IDLE_TIMEOUT, connect_timeout=10.0):
    """Gửi câu hỏi tới /api/voice-stream và gọi on_sentence với từng câu hoàn chỉnh.

    Trả về toàn bộ câu trả lời khi nhận 'done'. Nếu cancel_event được bật, đóng kết nối
    (server sẽ hủy yêu cầu trong core) và ném StreamCancelled. Lỗi kỹ thuật được ném ra,
    không thay bằng câu trả lời giả.
    """
    parts = urlsplit(url)
    conn_cls = http.client.HTTPSConnection if parts.scheme == 'https' else http.client.HTTPConnection
    conn = conn_cls(parts.hostname, parts.port, timeout=connect_timeout)
    body = json.dumps({'message': message}, ensure_ascii=False).encode('utf-8')
    try:
        conn.request('POST', parts.path or '/', body=body,
                     headers={'Content-Type': 'application/json; charset=utf-8'})
        res = conn.getresponse()
        if conn.sock is not None:
            conn.sock.settimeout(None)
    except OSError as exc:
        conn.close()
        raise ConnectionError(f'Không kết nối được JARVIS tại {url}: {exc}') from exc
    if res.status != 200:
        detail = res.read(2000).decode('utf-8', 'replace')
        conn.close()
        raise RuntimeError(f'JARVIS trả HTTP {res.status}: {detail}')

    events = queue.Queue()

    def reader():
        try:
            while True:
                raw = res.readline()
                if not raw:
                    events.put(('eof', None))
                    return
                events.put(('line', raw))
        except Exception as exc:  # socket đóng khi hủy
            events.put(('error', exc))

    threading.Thread(target=reader, daemon=True).start()

    def abort():
        # Đóng thật sự để server nhận RST và hủy yêu cầu trong core. Chỉ shutdown() là chưa đủ:
        # luồng đọc còn giữ tham chiếu tới socket nên fd chưa đóng, server không biết client đã đi.
        sock = getattr(conn, 'sock', None)
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)  # đánh thức luồng đọc đang chặn
            except OSError:
                pass
        try:
            res.close()
        except OSError:
            pass
        conn.close()
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    seg = SpeechSegmenter()
    full = []
    last = time.monotonic()
    try:
        while True:
            if cancel_event.is_set():
                raise StreamCancelled()
            try:
                kind, payload = events.get(timeout=0.2)
            except queue.Empty:
                if time.monotonic() - last > idle_timeout:
                    raise TimeoutError(f'Quá {idle_timeout:.0f} giây không nhận được dữ liệu từ JARVIS.')
                continue
            if kind == 'error':
                if cancel_event.is_set():
                    raise StreamCancelled()
                raise ConnectionError(f'Mất kết nối khi nhận dữ liệu: {payload}')
            if kind == 'eof':
                if cancel_event.is_set():
                    raise StreamCancelled()
                raise ConnectionError('JARVIS đóng kết nối trước khi kết thúc câu trả lời.')
            last = time.monotonic()
            text_line = payload.decode('utf-8').strip()
            if not text_line:
                continue
            ev = json.loads(text_line)
            typ = ev.get('type')
            if typ == 'chunk':
                piece = ev.get('text', '')
                if isinstance(piece, str) and piece:
                    full.append(piece)
                    for sentence in seg.feed(piece):
                        on_sentence(sentence)
            elif typ == 'done':
                answer = ev.get('answer') or ''.join(full)
                for sentence in seg.flush():
                    on_sentence(sentence)
                return answer
            elif typ == 'error':
                raise RuntimeError(ev.get('message') or 'JARVIS trả lỗi không xác định.')
            # 'start' và các loại khác: bỏ qua
    except StreamCancelled:
        abort()
        raise
    except (ConnectionError, TimeoutError, RuntimeError):
        abort()
        raise
    finally:
        conn.close()


class VoicePipeline:
    """Điều phối một lượt trả lời tại một thời điểm. Ngắt lời = hủy stream + hủy đoạn đang chờ."""

    def __init__(self, tts, stream_fn=stream_answer, log=print, url=STREAM_URL):
        self.tts = tts
        self.stream_fn = stream_fn
        self.log = log
        self.url = url
        self._lock = threading.Lock()
        self._active = None
        self._last_gid = None

    def busy(self):
        with self._lock:
            active = self._active is not None
        return active or not self.tts.is_idle()

    def submit(self, message):
        gid = uuid.uuid4().hex
        cancel = threading.Event()
        with self._lock:
            if self._active is not None:
                raise RuntimeError('Đang có lượt trả lời khác; cần ngắt lời trước.')
            self._active = {'gid': gid, 'cancel': cancel}
            self._last_gid = gid
        threading.Thread(target=self._run, args=(gid, message, cancel), daemon=True).start()
        return gid

    def interrupt(self):
        with self._lock:
            active = self._active
            self._active = None
            last = self._last_gid
        if active is not None:
            active['cancel'].set()
            self.log('[BARGE-IN] Hủy lượt trả lời đang chạy.')
        if last is not None:
            self.tts.cancel(last)
        return active is not None

    def _run(self, gid, message, cancel):
        spoken = []
        seq = 0

        def on_sentence(text):
            nonlocal seq
            if cancel.is_set():
                raise StreamCancelled()
            seq += 1
            spoken.append(text)
            self.tts.speak(gid, seq, text)

        started = time.monotonic()
        try:
            answer = self.stream_fn(message, on_sentence, cancel, url=self.url)
            if not spoken and answer:
                # Câu trả lời không đi qua stream (ví dụ: không tìm thấy trong bộ nhớ): đọc từ kết quả cuối.
                for sentence in split_long(clean_for_speech(answer), 220):
                    on_sentence(sentence)
            self.log(f'Ben: {answer}')
            self.log(f'[LATENCY] Lượt trả lời hoàn tất sau {time.monotonic() - started:.2f}s')
        except StreamCancelled:
            self.log('[TURN] Đã hủy theo yêu cầu ngắt lời.')
        except Exception as exc:
            self.log(f'[TURN] Lỗi kỹ thuật: {exc!r}')
            if not cancel.is_set():
                try:
                    on_sentence(ERROR_SPEECH)
                except Exception as speak_exc:
                    self.log(f'[TURN] Không đọc được thông báo lỗi: {speak_exc!r}')
        finally:
            with self._lock:
                if self._active is not None and self._active['gid'] == gid:
                    self._active = None
