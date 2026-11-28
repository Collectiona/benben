import json
import sys
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from speech_vocabulary import SpeechVocabulary

class SpeechVocabularyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.file = self.root / "memory" / "speech_corrections.jsonl"
        self.file.parent.mkdir()
        self.v = SpeechVocabulary(self.root, interval=0)

    def write(self, *pairs):
        self.file.write_text("".join(json.dumps({"heard":h,"correct":c,"confirmed":True},ensure_ascii=False)+"\n" for h,c in pairs),encoding="utf-8")

    def test_missing_memory_is_noop(self):
        self.assertEqual(self.v.correct("Xin chào"),"Xin chào")
        self.assertEqual(self.v.hotwords(),"Ben, JARVIS")

    def test_exact_phrase_and_punctuation(self):
        self.write(("ben mách","Benchmark"))
        self.assertEqual(self.v.correct("Giải thích BEN MÁCH là gì?"),"Giải thích Benchmark là gì?")
        self.assertEqual(self.v.correct("ben máchx"),"ben máchx")
        self.assertIn("Benchmark",self.v.hotwords())

    def test_refresh_and_conflict(self):
        self.write(("ben mách","Benchmark"))
        self.assertEqual(self.v.correct("ben mách"),"Benchmark")
        self.write(("ben mách","Benchmark"),("ben mách","Ben Match"))
        self.assertEqual(self.v.correct("ben mách"),"ben mách")

    def test_bad_file_fails_closed(self):
        self.write(("ben mách","Benchmark"))
        self.assertEqual(self.v.correct("ben mách"),"Benchmark")
        self.file.write_text("{invalid",encoding="utf-8")
        self.assertEqual(self.v.correct("ben mách"),"ben mách")
        self.assertIsNotNone(self.v.error)

    def test_longest_phrase_and_no_cascade(self):
        self.write(("a","b"),("a c","d"),("b","e"))
        self.assertEqual(self.v.correct("a c, a"),"d, b")
