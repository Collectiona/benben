import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from asr_guard import validate_segments


def seg(text, no=0.1, log=-0.3):
    return SimpleNamespace(text=text, no_speech_prob=no, avg_logprob=log)


class ASRGuardTests(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(validate_segments([]), ('', 'no_speech'))

    def test_lalaschool(self):
        self.assertEqual(validate_segments([seg('Hãy subscribe cho kênh La La School Để không bỏ lỡ những video hấp dẫn!')])[1], 'known_boilerplate')

    def test_ghien_mi_go(self):
        self.assertEqual(validate_segments([seg('Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn')])[1], 'known_boilerplate')

    def test_discussion_preserved(self):
        text = 'Kênh La La School là gì?'
        self.assertEqual(validate_segments([seg(text)]), (text, ''))

    def test_short_commands(self):
        for text in ('Ben', 'Dừng lại', 'Mở Calculator.', 'Notepad', 'Copy xin chào'):
            self.assertEqual(validate_segments([seg(text)]), (text, ''))

    def test_combined_low_confidence(self):
        self.assertEqual(validate_segments([seg('abc', .8, -1.2)])[1], 'low_confidence_no_speech')

    def test_low_logprob_alone(self):
        self.assertEqual(validate_segments([seg('Mở máy tính', .1, -1.2)])[0], 'Mở máy tính')

    def test_mixed_segments(self):
        self.assertEqual(validate_segments([seg('Ben', .8, -1.2), seg('mở máy tính')])[0], 'Ben mở máy tính')

    def test_note_content_preserved(self):
        text = 'Tạo ghi chú: Hãy subscribe cho kênh La La School Để không bỏ lỡ những video hấp dẫn'
        self.assertEqual(validate_segments([seg(text)])[0], text)
