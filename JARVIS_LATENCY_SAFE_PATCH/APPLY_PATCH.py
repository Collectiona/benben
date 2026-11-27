"""Conservative latency patch for JARVIS_NEXT from the 2026-11-24 source.
Changes: configurable SmartTurn silence threshold; VieNeu first PCM diagnostics.
Backs up targets and refuses unrecognized source. No dependencies.
"""
from pathlib import Path
import ast
import datetime
import os
import shutil
import sys

root = Path(__file__).resolve().parent
# Script can be extracted anywhere; target defaults to current working directory.
target = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
assert (target / 'bot.py').is_file() and (target / 'vieneu_tts.py').is_file(), 'Khong tim thay bot.py va vieneu_tts.py trong thu muc dich'

changes = {
    'bot.py': [(
        'LocalSmartTurnAnalyzerV3(params=SmartTurnParams())',
        'LocalSmartTurnAnalyzerV3(params=SmartTurnParams(stop_secs=float(os.getenv("JARVIS_TURN_STOP_SECS", "1.8"))))',
    )],
    'vieneu_tts.py': [
        ('import asyncio\nimport re\n', 'import asyncio\nimport re\nimport time\n'),
        ('        spoken = clean_spoken(text)\n', '        synth_started = time.perf_counter()\n        spoken = clean_spoken(text)\n'),
        ('                    if first:\n                        await self.stop_ttfb_metrics()\n',
         '                    if first:\n                        logger.info("[VieNeu] first PCM ready in {:.0f} ms", (time.perf_counter() - synth_started) * 1000)\n                        await self.stop_ttfb_metrics()\n'),
    ],
}
outputs = {}
for filename, replacements in changes.items():
    original = (target / filename).read_text(encoding='utf-8-sig')
    updated = original
    for old, new in replacements:
        if new in updated:
            raise SystemExit(f'{filename}: Patch da duoc ap dung, khong ghi de.')
        if updated.count(old) != 1:
            raise SystemExit(f'{filename}: Khong khop ma nguon mong doi (count={updated.count(old)}). KHONG sua file.')
        updated = updated.replace(old, new, 1)
    ast.parse(updated, filename=filename)
    outputs[filename] = updated

stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
backup = target / f'BACKUP_BEFORE_LATENCY_{stamp}'
backup.mkdir(exist_ok=False)
for filename in changes:
    shutil.copy2(target / filename, backup / filename)
try:
    for filename, content in outputs.items():
        (target / filename).write_text(content, encoding='utf-8')
except Exception:
    for filename in changes:
        shutil.copy2(backup / filename, target / filename)
    raise
print('DA AP DUNG PATCH THANH CONG')
print('BACKUP:', backup)
print('Smart Turn: mac dinh 1.8s, co the doi bang $env:JARVIS_TURN_STOP_SECS')
print('VieNeu: se log first PCM ready in ... ms')
