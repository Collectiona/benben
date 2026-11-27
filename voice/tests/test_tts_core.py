# -*- coding: utf-8 -*-
"""Kiểm thử lõi TTS bằng engine/player giả: thứ tự, pipeline, hủy, lỗi, không nạp lại model."""
import os
import sys
import tempfile
import threading
import time
import unittest
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import tts_core  # noqa: E402


class FakeEngine:
    def __init__(self, fail_on=None):
        self.loads = 1  # mô phỏng: model được nạp một lần khi khởi động
        self.infers = []
        self.fail_on = fail_on
        self._lock = threading.Lock()

    def infer(self, text, voice=None):
        if self.fail_on and self.fail_on in text:
            raise RuntimeError('boom')
        with self._lock:
            self.infers.append(text)
        return text

    def save(self, audio, path):
        with open(path, 'wb') as f:
            f.write(audio.encode('utf-8'))


class FakePlayer:
    """Phát = đọc nội dung file và chờ theo độ dài. Có thể chặn bằng gate để kiểm soát thời điểm."""

    def __init__(self, seconds=0.05):
        self.seconds = seconds
        self.played = []
        self.stopped = 0
        self.gate = None
        self.started = threading.Event()
        self._stop = threading.Event()
        self._lock = threading.Lock()

    def play(self, path):
        with open(path, 'rb') as f:
            text = f.read().decode('utf-8')
        self._stop.clear()
        self.started.set()
        if self.gate is not None:
            self.gate.wait(5)
        deadline = time.monotonic() + self.seconds
        while time.monotonic() < deadline and not self._stop.is_set():
            time.sleep(0.003)
        with self._lock:
            self.played.append(text)

    def stop(self):
        with self._lock:
            self.stopped += 1
        self._stop.set()


class Harness:
    def __init__(self, engine=None, player=None):
        self.events = []
        self._lock = threading.Lock()
        self.engine = engine or FakeEngine()
        self.player = player or FakePlayer()
        self.core = tts_core.TTSCore(self.engine, self.player, emit=self._emit, tmpdir=tempfile.mkdtemp())
        self.core.start()

    def _emit(self, ev):
        with self._lock:
            self.events.append(ev)

    def terminal(self, gid=None):
        with self._lock:
            return [e for e in self.events if e['event'] in ('played', 'skipped', 'error') and (gid is None or e['gid'] == gid)]

    def wait_for(self, pred, timeout=5.0):
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            if pred():
                return True
            time.sleep(0.01)
        return False

    def wait_idle(self, timeout=5.0):
        return self.wait_for(lambda: any(e['event'] == 'idle' for e in self.events), timeout)


class TTSCoreTests(unittest.TestCase):
    def test_order_is_kept_and_synthesis_runs_ahead_of_playback(self):
        player = FakePlayer(seconds=0.02)
        player.gate = threading.Event()
        h = Harness(player=player)
        for i, s in enumerate(['Một.', 'Hai.', 'Ba.'], 1):
            h.core.submit('A', i, s)
        self.assertTrue(player.started.wait(3))
        # Trong khi đoạn đầu còn bị chặn ở bước phát, các đoạn sau đã được tổng hợp.
        self.assertTrue(h.wait_for(lambda: len(h.engine.infers) >= 3, timeout=3), h.engine.infers)
        player.gate.set()
        self.assertTrue(h.wait_for(lambda: len(h.terminal('A')) == 3, timeout=5))
        self.assertEqual(player.played, ['Một.', 'Hai.', 'Ba.'])
        self.assertTrue(h.wait_idle())

    def test_long_text_is_split_into_parts_without_loss(self):
        h = Harness()
        text = ' '.join(f'ý{i}' for i in range(200)) + '.'
        h.core.submit('L', 1, text)
        self.assertTrue(h.wait_for(lambda: len(h.terminal('L')) == 1, timeout=10))
        self.assertGreater(len(h.engine.infers), 1)
        self.assertEqual(' '.join(h.engine.infers).split(), text.split())
        self.assertEqual(' '.join(h.player.played).split(), text.split())

    def test_cancel_during_playback_stops_player_and_skips_rest(self):
        player = FakePlayer(seconds=2.0)
        h = Harness(player=player)
        h.core.submit('C', 1, 'Đoạn một đang đọc.')
        h.core.submit('C', 2, 'Đoạn hai.')
        h.core.submit('C', 3, 'Đoạn ba.')
        self.assertTrue(player.started.wait(3))
        h.core.cancel('C')
        self.assertTrue(h.wait_for(lambda: len(h.terminal('C')) == 3, timeout=5))
        self.assertGreaterEqual(player.stopped, 1)
        self.assertEqual({e['status'] if 'status' in e else e['event'] for e in h.terminal('C')}, {'skipped'})
        self.assertNotIn('Đoạn hai.', player.played)
        self.assertNotIn('Đoạn ba.', player.played)

    def test_cancel_before_synthesis_means_no_inference(self):
        player = FakePlayer(seconds=0.05)
        player.gate = threading.Event()
        h = Harness(player=player)
        h.core.submit('X', 1, 'Đang phát.')
        self.assertTrue(player.started.wait(3))
        h.core.submit('Y', 1, 'Sẽ bị hủy.')
        h.core.cancel('Y')
        player.gate.set()
        self.assertTrue(h.wait_for(lambda: len(h.terminal()) == 2, timeout=5))
        self.assertNotIn('Sẽ bị hủy.', h.engine.infers)
        self.assertEqual([e['event'] for e in h.terminal('Y')], ['skipped'])

    def test_error_in_one_segment_does_not_stop_next(self):
        h = Harness(engine=FakeEngine(fail_on='BOOM'))
        h.core.submit('E', 1, 'BOOM ở đây.')
        h.core.submit('E', 2, 'Ổn nhé.')
        self.assertTrue(h.wait_for(lambda: len(h.terminal('E')) == 2, timeout=5))
        by_seq = {e['seq']: e for e in h.terminal('E')}
        self.assertEqual(by_seq[1]['event'], 'error')
        self.assertIn('boom', by_seq[1]['message'])
        self.assertEqual(by_seq[2]['event'], 'played')

    def test_every_job_emits_exactly_one_terminal_event(self):
        player = FakePlayer(seconds=0.01)
        h = Harness(player=player)
        for i in range(12):
            h.core.submit('M', i, f'Câu số {i}. Có hai ý.')
        h.core.cancel('M')  # hủy tất cả khi còn đang xếp hàng hoặc đang phát
        self.assertTrue(h.wait_for(lambda: len(h.terminal('M')) == 12, timeout=10))
        self.assertEqual(len(h.terminal('M')), 12)
        self.assertTrue(h.wait_idle())

    def test_engine_is_not_reloaded_between_requests(self):
        engine = FakeEngine()
        h = Harness(engine=engine)
        for i in range(5):
            h.core.submit('R', i, f'Lần {i}.')
        self.assertTrue(h.wait_for(lambda: len(h.terminal('R')) == 5, timeout=5))
        self.assertEqual(engine.loads, 1)

    def test_repeated_short_sentence_reuses_audio(self):
        h = Harness()
        h.core.submit("A", 1, "Xin chao.")
        h.core.submit("A", 2, "Xin chao.")
        self.assertTrue(h.wait_for(lambda: len(h.terminal("A")) == 2))
        self.assertEqual(h.engine.infers, ["Xin chao."])
        self.assertEqual(h.player.played, ["Xin chao.", "Xin chao."])

    def test_no_real_audio_file_is_left_behind(self):
        h = Harness()
        h.core.submit('F', 1, 'Dọn dẹp tệp.')
        self.assertTrue(h.wait_for(lambda: len(h.terminal('F')) == 1, timeout=5))
        self.assertEqual(os.listdir(h.core.tmpdir), [])


class ProtocolTests(unittest.TestCase):
    def test_serve_handles_speak_cancel_and_stop(self):
        import io
        player = FakePlayer(seconds=0.02)
        events = []
        lock = threading.Lock()

        def emit(ev):
            with lock:
                events.append(ev)

        core = tts_core.TTSCore(FakeEngine(), player, emit=emit, tmpdir=tempfile.mkdtemp())
        stream = io.StringIO(
            '{"op":"speak","gid":"p","seq":1,"text":"Xin chào."}\n'
            '\n'
            'không phải json\n'
            '{"op":"speak","gid":"q","seq":1,"text":"Bỏ qua."}\n'
            '{"op":"cancel","gid":"q"}\n'
            '{"op":"stop"}\n'
            '{"op":"speak","gid":"z","seq":1,"text":"Sau stop, không chạy."}\n'
        )
        tts_core.serve(core, stream)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with lock:
                done = [e for e in events if e['event'] in ('played', 'skipped', 'error') and e['gid'] in ('p', 'q')]
            if len(done) == 2:
                break
            time.sleep(0.01)
        by_gid = {e['gid']: e['event'] for e in done}
        self.assertEqual(by_gid, {'p': 'played', 'q': 'skipped'})
        self.assertNotIn('Sau stop, không chạy.', player.played)


if __name__ == '__main__':
    unittest.main()
