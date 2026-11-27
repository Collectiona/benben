# -*- coding: utf-8 -*-
import os
import random
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from speech_text import SpeechSegmenter, clean_for_speech, split_long  # noqa: E402

IP_WORDS = 'một hai bảy chấm không chấm không chấm một'


class CleanForSpeechTests(unittest.TestCase):
    def test_ip_is_read_digit_by_digit_not_split(self):
        out = clean_for_speech('Địa chỉ 127.0.0.1 nhé.')
        self.assertIn(IP_WORDS, out)
        self.assertNotIn('127', out)
        self.assertTrue(out.endswith('nhé.'))

    def test_ip_with_port_and_trailing_period(self):
        out = clean_for_speech('Server chạy ở 127.0.0.1:3876.')
        self.assertIn(IP_WORDS + ' cổng ba tám bảy sáu', out)
        self.assertTrue(out.endswith('sáu.'))

    def test_url_is_spoken_without_scheme_or_slashes(self):
        out = clean_for_speech('Mở http://127.0.0.1:3876/api/status giúp tôi')
        self.assertNotIn('http', out)
        self.assertNotIn('/', out)
        self.assertIn('cổng ba tám bảy sáu', out)
        self.assertIn('đường dẫn api gạch chéo status', out)

    def test_version_numbers_keep_all_parts(self):
        out = clean_for_speech('Chạy Node v26.13.1 hôm nay.')
        self.assertIn('phiên bản 26 chấm 13 chấm 1', out)

    def test_decimal_uses_vietnamese_comma_word(self):
        self.assertEqual(clean_for_speech('mất 1.59 giây'), 'mất 1 phẩy 59 giây')

    def test_thousands_separator_is_not_read_as_decimal(self):
        self.assertEqual(clean_for_speech('Giá 1.000.000 đồng'), 'Giá 1000000 đồng')

    def test_percent_and_degrees(self):
        out = clean_for_speech('Pin 95% và nhiệt độ 25°C')
        self.assertIn('95 phần trăm', out)
        self.assertIn('25 độ C', out)

    def test_memory_metadata_block_is_removed(self):
        out = clean_for_speech('Đã lưu.\n\nNguồn bộ nhớ: memory/projects.md (dòng 16)')
        self.assertEqual(out, 'Đã lưu.')

    def test_inline_memory_references_are_removed(self):
        out = clean_for_speech('Dự án dùng Node.js [memory/projects.md, dòng 16].')
        self.assertNotIn('memory', out)
        self.assertNotIn('dòng', out)

    def test_markdown_is_stripped(self):
        self.assertEqual(clean_for_speech('**Đậm** và `code` và # Tiêu đề'), 'Đậm và code và Tiêu đề')

    def test_underscore_file_names_are_readable(self):
        self.assertEqual(clean_for_speech('mở jarvis_voice'), 'mở jarvis voice')

    def test_emoji_and_symbols_are_dropped(self):
        self.assertEqual(clean_for_speech('Tốt 😀 nhé'), 'Tốt nhé')


class SplitLongTests(unittest.TestCase):
    def test_no_words_lost_and_no_cut_inside_word(self):
        words = [f'từ{i}' for i in range(600)]
        text = ' '.join(words)
        parts = split_long(text, 120)
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(p) <= 120 for p in parts))
        self.assertEqual(' '.join(parts).split(), words)

    def test_short_text_untouched(self):
        self.assertEqual(split_long('xin chào', 50), ['xin chào'])


class SegmenterTests(unittest.TestCase):
    def feed_all(self, chunks):
        seg = SpeechSegmenter()
        out = []
        for c in chunks:
            out += seg.feed(c)
        out += seg.flush()
        return out

    def test_sentences_emitted_in_order_on_boundaries(self):
        out = self.feed_all(['Xin chào. ', 'Cậu chủ khỏe không? ', 'Có việc gì không.'])
        self.assertEqual(out, ['Xin chào.', 'Cậu chủ khỏe không?', 'Có việc gì không.'])

    def test_ip_split_across_tokens_is_not_broken(self):
        out = self.feed_all(['Địa chỉ 127.', '0.', '0.1 ổn.'])
        self.assertEqual(len(out), 1)
        self.assertIn(IP_WORDS, out[0])

    def test_metadata_stops_speech(self):
        out = self.feed_all(['Câu một. ', '\n\nNguồn bộ nhớ: memory/a.md (dòng 2)'])
        self.assertEqual(out, ['Câu một.'])

    def test_metadata_in_same_chunk_stops_speech(self):
        out = self.feed_all(['Câu một. Câu hai.\nNguồn bộ nhớ: memory/a.md (dòng 2) Câu ba.'])
        self.assertEqual(out, ['Câu một.', 'Câu hai.'])

    def test_no_text_lost_under_random_chunking(self):
        random.seed(7)
        sentences = [f'Câu số {i} có vài từ để kiểm tra.' for i in range(150)]
        full = ' '.join(sentences)
        chunks, i = [], 0
        while i < len(full):
            n = random.randint(1, 9)
            chunks.append(full[i:i + n])
            i += n
        out = self.feed_all(chunks)
        self.assertEqual(' '.join(out).split(), clean_for_speech(full).split())

    def test_long_answer_is_not_truncated(self):
        text = ' '.join(f'ý{i}' for i in range(1500)) + '.'
        out = self.feed_all([text[i:i + 37] for i in range(0, len(text), 37)])
        self.assertEqual(' '.join(out).split(), clean_for_speech(text).split())


if __name__ == '__main__':
    unittest.main()
