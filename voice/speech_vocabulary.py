"""Read-only projection of the shared Memory speech records into Voice RAM."""
import json
import os
import re
import time
import unicodedata
from pathlib import Path

def normalize(text):
    return " ".join(unicodedata.normalize("NFC", text).lower().split())

class SpeechVocabulary:
    def __init__(self, project_dir=None, interval=1.0, clock=time.monotonic):
        root = Path(project_dir or os.getenv("JARVIS_PROJECT_DIR") or Path(__file__).resolve().parents[1])
        self.file = root / "memory" / "speech_corrections.jsonl"
        self.interval = interval
        self.clock = clock
        self.next_check = float("-inf")
        self.signature = None
        self.aliases = {}
        self.words = []
        self.error = None
        self.max_span = 0

    def refresh(self):
        now = self.clock()
        if now < self.next_check:
            return
        self.next_check = now + self.interval
        try:
            stat = self.file.stat()
            signature = (stat.st_mtime_ns, stat.st_size)
            if signature == self.signature:
                return
            if stat.st_size > 4 * 1024 * 1024:
                raise ValueError("speech memory too large")
            aliases, words = {}, {}
            rows = 0
            with self.file.open(encoding="utf-8") as stream:
                for line in stream:
                    if not line.strip():
                        continue
                    rows += 1
                    row = json.loads(line)
                    if rows > 10000 or row.get("confirmed") is not True:
                        raise ValueError("invalid speech memory record")
                    heard, correct = row["heard"], row["correct"]
                    if not all(isinstance(x, str) and 0 < len(x.strip()) <= 120 and not any(ord(c)<32 for c in x) for x in (heard, correct)):
                        raise ValueError("invalid speech memory term")
                    key, target = normalize(heard), normalize(correct)
                    words.setdefault(target, correct.strip())
                    aliases.setdefault(key, set()).add(target)
            self.aliases = {key: words[next(iter(targets))] for key, targets in aliases.items() if len(targets)==1 and key not in targets}
            self.max_span = max((len(key.split()) for key in self.aliases), default=0)
            self.words = list(words.values())
            self.signature = signature
            self.error = None
        except FileNotFoundError:
            self.aliases, self.words, self.max_span, self.signature, self.error = {}, [], 0, None, None
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            # Never apply stale or partially loaded corrections after a failed read.
            self.aliases, self.words, self.max_span, self.signature = {}, [], 0, None
            self.error = type(exc).__name__

    def hotwords(self, seed="Ben, JARVIS"):
        self.refresh()
        return ", ".join(dict.fromkeys([s.strip() for s in seed.split(",") if s.strip()] + self.words[-32:]))

    def correct(self, text):
        self.refresh()
        # Longest exact phrase first; preserve punctuation and untouched text.
        # Do not replace a substring inside a larger word.
        if not self.aliases:
            return text
        matches = list(re.finditer(r"\w+(?:[-'.]\w+)*", text, re.UNICODE))
        output, cursor, i = [], 0, 0
        while i < len(matches):
            replacement = None
            for size in range(min(self.max_span, len(matches)-i), 0, -1):
                start, end = matches[i].start(), matches[i+size-1].end()
                replacement = self.aliases.get(normalize(text[start:end]))
                if replacement is not None:
                    output.extend((text[cursor:start], replacement))
                    cursor = end
                    i += size
                    break
            if replacement is None:
                i += 1
        output.append(text[cursor:])
        return "".join(output)
