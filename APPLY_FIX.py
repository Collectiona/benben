"""Safe VieNeu producer cancellation patch, only for recognized JARVIS_NEXT source."""
import ast
import datetime
import hashlib
from pathlib import Path
import shutil
import sys

EXPECTED = {
    'b46efa74a07e1efb66d9b13e94c149b10a631ab08f0c37f7b12dc9b94997c263',
    'c84a8574c1d83396bda5f0027775fb104a318b28754ea375df228917eaa6bc9c',
}
source = Path(__file__).resolve().parent / 'vieneu_tts_new.py'
target_root = Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
target = target_root / 'vieneu_tts.py'
if not target.is_file() or not (target_root / 'bot.py').is_file():
    raise SystemExit('LOI: Khong tim thay bot.py / vieneu_tts.py trong JARVIS_NEXT. Khong thay doi gi.')
old = target.read_bytes()
digest = hashlib.sha256(old.replace(b'\r\n',b'\n')).hexdigest()
if digest not in EXPECTED:
    raise SystemExit('LOI: Source vieneu_tts.py khac ban da kiem tra; khong ghi de. SHA256=' + digest)
new = source.read_text(encoding='utf-8')
ast.parse(new, filename='vieneu_tts.py')
stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
backup = target_root / ('BACKUP_BEFORE_INTERRUPT_FIX_' + stamp)
backup.mkdir(exist_ok=False)
shutil.copy2(target, backup / target.name)
try:
    target.write_text(new, encoding='utf-8')
    ast.parse(target.read_text(encoding='utf-8'), filename='vieneu_tts.py')
except Exception:
    shutil.copy2(backup / target.name, target)
    raise
print('DA AP DUNG VIE NEU INTERRUPT FIX')
print('BACKUP:', backup)
print('CHI THAY: vieneu_tts.py')
