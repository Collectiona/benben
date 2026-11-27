# -*- coding: utf-8 -*-
"""Kiểm thử pipeline giọng nói end-to-end: HTTP NDJSON thật + subprocess TTS (chế độ giả lập)."""
import json
import os
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from voice_pipeline import ERROR_SPEECH, StreamCancelled, TTSClient, VoicePipeline, stream_answer  # noqa: E402

IP_WORDS = 'một hai bảy chấm không chấm không chấm một'


class FakeQwenHandler(BaseHTTPRequestHandler):
    server_version = 'FakeJarvis/1.0'
    protocol_version = 'HTTP/1.0'

    def log_message(self, *args):
        pass

    def _line(self, obj):
        self.wfile.write((json.dumps(obj, ensure_ascii=False) + '\n').encode('utf-8'))
        self.wfile.flush()

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0) or 0)
        body = json.loads(self.rfile.read(length) or b'{}') if length else {}
        msg = body.get('message', '')
        state = self.server.state
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        self.end_headers()
        try:
            if msg == 'normal':
                self._line({'type': 'start', 'id': 'n'})
                for piece in ['Xin chào. ', 'Cậu chủ khỏe không? Địa chỉ 127.', '0.0.1 nhé. ',
                              'Nguồn bộ nhớ: memory/x.md (dòng 3)']:
                    self._line({'type': 'chunk', 'text': piece})
                self._line({'type': 'done', 'answer': 'Xin chào. Cậu chủ khỏe không? Địa chỉ 127.0.0.1 nhé.\n\nNguồn bộ nhớ: memory/x.md (dòng 3)'})
            elif msg == 'slow':
                self._line({'type': 'start', 'id': 's'})
                i = 0
                while True:
                    i += 1
                    self._line({'type': 'chunk', 'text': f'Đoạn {i} đang đọc. '})
                    time.sleep(0.03)
                    if i > 400:
                        break
            elif msg == 'error':
                self._line({'type': 'start', 'id': 'e'})
                self._line({'type': 'error', 'message': 'LM Studio lỗi giả lập'})
            elif msg == 'cut':
                self._line({'type': 'start', 'id': 'c'})
                self._line({'type': 'chunk', 'text': 'Đang dở dang'})
                # đóng kết nối không gửi done
            state.setdefault('finished', 0)
        except (BrokenPipeError, ConnectionResetError, OSError):
            state.setdefault('disconnects', 0)
            state['disconnects'] += 1


class QwenServer:
    def __init__(self):
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), FakeQwenHandler)
        self.httpd.state = {}
        self.url = f'http://127.0.0.1:{self.httpd.server_address[1]}/api/voice-stream'
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    @property
    def disconnects(self):
        return self.httpd.state.get('disconnects', 0)

    def wait_disconnect(self, timeout=5.0):
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            if self.disconnects:
                return True
            time.sleep(0.02)
        return False


class StreamAnswerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = QwenServer()
        cls.server.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.stop()

    def test_sentences_are_emitted_in_order_without_metadata(self):
        sentences = []
        answer = stream_answer('normal', sentences.append, threading.Event(), url=self.server.url)
        self.assertEqual(sentences, ['Xin chào.', 'Cậu chủ khỏe không?', f'Địa chỉ {IP_WORDS} nhé.'])
        self.assertTrue(answer.startswith('Xin chào.'))

    def test_cancel_closes_connection_and_raises(self):
        cancel = threading.Event()
        got = []

        def on_sentence(s):
            got.append(s)
            if len(got) == 2:
                cancel.set()

        with self.assertRaises(StreamCancelled):
            stream_answer('slow', on_sentence, cancel, url=self.server.url)
        self.assertTrue(self.server.wait_disconnect(), 'server phải thấy client đóng kết nối')

    def test_error_event_raises_real_message(self):
        with self.assertRaises(RuntimeError) as ctx:
            stream_answer('error', lambda s: None, threading.Event(), url=self.server.url)
        self.assertIn('LM Studio lỗi giả lập', str(ctx.exception))

    def test_premature_close_raises_connection_error(self):
        with self.assertRaises(ConnectionError):
            stream_answer('cut', lambda s: None, threading.Event(), url=self.server.url)

    def test_unreachable_server_raises_connection_error(self):
        with self.assertRaises(ConnectionError):
            stream_answer('x', lambda s: None, threading.Event(), url='http://127.0.0.1:9/api/voice-stream')


class PipelineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = QwenServer()
        cls.server.start()
        cls.spoken = []
        cls.speak_lock = threading.Lock()
        cls.events = []
        cls.logs = []
        cls.tts = TTSClient(
            command=[sys.executable, '-u', str(HERE / 'tts_vieneu.py')],
            env={'JARVIS_TTS_FAKE': '1'},
            log=lambda s: cls.logs.append(s),
            on_event=lambda ev: cls.events.append(ev),
        )
        original = cls.tts.speak

        def recording_speak(gid, seq, text):
            with cls.speak_lock:
                cls.spoken.append((gid, seq, text))
            return original(gid, seq, text)

        cls.tts.speak = recording_speak
        cls.tts.start()
        cls.pipeline = VoicePipeline(cls.tts, url=cls.server.url, log=lambda s: cls.logs.append(s))

    @classmethod
    def tearDownClass(cls):
        cls.tts.stop()
        cls.server.stop()

    def wait_turn_done(self, timeout=15):
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            if self.pipeline._active is None:
                return True
            time.sleep(0.02)
        return False

    def wait_tts_idle(self, timeout=15):
        return self.tts.wait_idle(timeout)

    def test_normal_turn_speaks_clean_sentences_in_order(self):
        with self.speak_lock:
            self.spoken.clear()
        self.pipeline.submit('normal')
        self.assertTrue(self.wait_turn_done())
        self.assertTrue(self.wait_tts_idle())
        with self.speak_lock:
            texts = [t for _, _, t in self.spoken]
        self.assertEqual(texts, ['Xin chào.', 'Cậu chủ khỏe không?', f'Địa chỉ {IP_WORDS} nhé.'])
        self.assertFalse(any('memory' in t or 'dòng' in t for t in texts))
        gids = {g for g, _, _ in self.spoken}
        self.assertEqual(len(gids), 1)

    def test_tts_reports_one_terminal_event_per_sentence(self):
        gid = self.pipeline.submit('normal')
        self.assertTrue(self.wait_turn_done())
        self.assertTrue(self.wait_tts_idle())
        terminal = [e for e in self.events if e.get('event') in ('played', 'skipped', 'error') and e.get('gid') == gid]
        self.assertEqual(len(terminal), 3)
        self.assertTrue(all(e['event'] == 'played' for e in terminal))

    def test_barge_in_cancels_stream_and_playback(self):
        self.pipeline.submit('slow')
        t0 = time.monotonic()
        while time.monotonic() - t0 < 5:
            with self.speak_lock:
                if self.spoken:
                    break
            time.sleep(0.02)
        self.assertTrue(self.spoken, 'phải có ít nhất một đoạn trước khi ngắt lời')
        self.assertTrue(self.pipeline.interrupt())
        self.assertTrue(self.server.wait_disconnect(), 'ngắt lời phải làm server hủy yêu cầu')
        self.assertTrue(self.wait_tts_idle(10), 'hàng đợi TTS phải rỗng sau khi ngắt')
        self.assertTrue(self.wait_turn_done())
        self.assertFalse(self.pipeline.busy())

    def test_new_turn_after_interrupt_works(self):
        with self.speak_lock:
            self.spoken.clear()
        self.pipeline.submit('normal')
        self.assertTrue(self.wait_turn_done())
        self.assertTrue(self.wait_tts_idle())
        with self.speak_lock:
            self.assertEqual(len(self.spoken), 3)

    def test_technical_error_is_spoken_as_error_not_as_fake_answer(self):
        with self.speak_lock:
            self.spoken.clear()
        self.pipeline.submit('error')
        self.assertTrue(self.wait_turn_done())
        self.assertTrue(self.wait_tts_idle())
        with self.speak_lock:
            texts = [t for _, _, t in self.spoken]
        self.assertEqual(texts, [ERROR_SPEECH])
        self.assertTrue(any('LM Studio lỗi giả lập' in line for line in self.logs))
        self.assertFalse(any('Không có phản hồi' in t for t in texts))

    def test_only_one_turn_at_a_time(self):
        self.pipeline.submit('slow')
        with self.assertRaises(RuntimeError):
            self.pipeline.submit('normal')
        self.pipeline.interrupt()
        self.server.wait_disconnect()
        self.wait_turn_done()
        self.wait_tts_idle(10)


if __name__ == '__main__':
    unittest.main()
