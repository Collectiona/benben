# -*- coding: utf-8 -*-
"""Kiểm thử logic của jarvis_voice.py không cần micro/Whisper: gate loa, wake word, lệnh dừng."""
import sys
import types
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))

# Thay sounddevice/faster_whisper bằng module giả để import được trên máy không có PortAudio.
if 'sounddevice' not in sys.modules:
    sys.modules['sounddevice'] = types.SimpleNamespace(InputStream=None)
if 'faster_whisper' not in sys.modules:
    sys.modules['faster_whisper'] = types.SimpleNamespace(WhisperModel=None)

import jarvis_voice as jv  # noqa: E402


class FakePipeline:
    def __init__(self):
        self.busy_flag = False
        self.interrupts = 0
        self.submitted = []

    def busy(self):
        return self.busy_flag

    def interrupt(self):
        self.interrupts += 1
        self.busy_flag = False
        return True

    def submit(self, message):
        self.submitted.append(message)
        self.busy_flag = True
        return 'gid'


class VoiceLogicTests(unittest.TestCase):
    def make_voice(self):
        v = jv.Voice.__new__(jv.Voice)
        v.pipeline = FakePipeline()
        v.gate_until = 0.0
        v._was_busy = False
        return v

    def test_wake_word_is_stripped(self):
        woke, cleaned = jv.wake_strip('Ben chúng ta đang phát triển dự án gì')
        self.assertTrue(woke)
        self.assertEqual(cleaned, 'chúng ta đang phát triển dự án gì')

    def test_no_wake_word_keeps_text(self):
        self.assertEqual(jv.wake_strip('hôm nay trời đẹp'), (False, 'hôm nay trời đẹp'))

    def test_name_inside_sentence_is_not_wake_word(self):
        text = 'Tôi đang hỏi Ben một câu'
        self.assertEqual(jv.wake_strip(text), (False, text))

    def test_stop_preserves_followup(self):
        self.assertEqual(jv.split_stop('Dừng, cái thứ 2 quan trọng thế nào?'), (True, 'cái thứ 2 quan trọng thế nào'))
        self.assertEqual(jv.split_stop('Dừng lại'), (True, ''))
        self.assertEqual(jv.split_stop('Dừng máy tính bằng cách nào?'), (False, 'Dừng máy tính bằng cách nào?'))

    def test_unpunctuated_trailing_wake(self):
        self.assertEqual(jv.wake_strip('Xin chào Ben.'), (True, 'Xin chào'))

    def test_trailing_vocative_wakes(self):
        self.assertEqual(jv.wake_strip('Xin chào, Ben.'), (True, 'Xin chào'))

    def test_stop_words_match_only_at_start(self):
        self.assertTrue(jv.STOP_RE.match('dừng lại đi'))
        self.assertTrue(jv.STOP_RE.match('thôi'))
        self.assertIsNone(jv.STOP_RE.match('không dừng'))

    def test_speaker_mode_gate_closes_while_busy_and_for_echo_tail(self):
        jv.HEADSET_MODE = False
        v = self.make_voice()
        v.pipeline.busy_flag = True
        self.assertTrue(v._gate_closed(100.0))
        v.pipeline.busy_flag = False
        self.assertTrue(v._gate_closed(100.1), 'phải khoá trong thời gian ECHO_TAIL sau khi nói xong')
        self.assertFalse(v._gate_closed(100.0 + jv.ECHO_TAIL + 0.5))

    def test_headset_mode_never_gates(self):
        jv.HEADSET_MODE = True
        try:
            v = self.make_voice()
            v.pipeline.busy_flag = True
            self.assertFalse(v._gate_closed(1.0))
        finally:
            jv.HEADSET_MODE = False


if __name__ == '__main__':
    unittest.main()
