"""Voice thử nghiệm local cho JARVIS v7. Chạy trên Windows, Python 3.11/3.12.
Nhận tiếng Việt bằng faster-whisper CPU, đọc bằng giọng SAPI có trên Windows.
Không phải streaming duplex; không ngắt lời trong lúc đang phát giọng.
"""
import os, re, sys, time, queue, threading, subprocess
from pathlib import Path
import numpy as np
import sounddevice as sd
import pyttsx3
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parent.parent
SAMPLE_RATE = 16000
FRAME = 1024
START_RMS = 0.020
STOP_RMS = 0.012
SILENCE_SECONDS = 0.9
MAX_SECONDS = 20
print('Đang nạp model nhận diện tiếng Việt (lần đầu có thể tải model về máy)...',flush=True)
model = WhisperModel('small', device='cpu', compute_type='int8')
tts = pyttsx3.init()
tts.setProperty('rate', 170)
voices = tts.getProperty('voices')
vi = next((v for v in voices if 'vi-' in str(getattr(v,'languages', '')).lower() or 'vietnam' in v.name.lower()), None)
if vi: tts.setProperty('voice', vi.id)
else: print('LƯU Ý: Windows chưa có giọng Việt SAPI. Giọng đọc có thể không đúng tiếng Việt.')

print('Khởi động JARVIS...')
proc = subprocess.Popen(['node', str(ROOT/'jarvis_v7.js')], cwd=str(ROOT), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace', bufsize=1)
lines = queue.Queue()
def reader():
 for line in proc.stdout:
  print(line,end='',flush=True)
  lines.put(line)
threading.Thread(target=reader,daemon=True).start()

def capture():
 frames=[]; speaking=False; silence=0; start=time.monotonic()
 with sd.InputStream(samplerate=SAMPLE_RATE,channels=1,dtype='float32',blocksize=FRAME) as stream:
  while time.monotonic()-start<MAX_SECONDS:
   data,_=stream.read(FRAME)
   level=float(np.sqrt(np.mean(np.square(data))))
   if not speaking:
    if level>START_RMS: speaking=True;frames.append(data.copy())
    elif time.monotonic()-start>10:return None
   else:
    frames.append(data.copy())
    silence = silence + FRAME/SAMPLE_RATE if level<STOP_RMS else 0
    if silence>=SILENCE_SECONDS:break
 if not frames:return None
 return np.concatenate(frames,axis=0).flatten()

try:
 print('Đợi JARVIS khởi động. Nói khi thấy thông báo sẵn sàng.')
 while True:
  if proc.poll() is not None:raise RuntimeError('JARVIS đã thoát; kiểm tra LM Studio, Node.js và MCP.')
  try:line=lines.get(timeout=1)
  except queue.Empty:continue
  if 'JARVIS đã sẵn sàng' in line:break
 print('BẮT ĐẦU: Nói tiếng Việt. Im lặng khoảng 1 giây để gửi câu. Ctrl+C để thoát.')
 while True:
  audio=capture()
  if audio is None:continue
  segments,_=model.transcribe(audio,language='vi',beam_size=3,vad_filter=True)
  utterance=' '.join(s.text.strip() for s in segments).strip()
  if not utterance:continue
  print('\nCậu chủ (voice):',utterance)
  if utterance.lower() in ['thoát','kết thúc','exit']:break
  # Bỏ log còn lại từ lượt trước; không làm thay đổi dữ liệu JARVIS.
  while not lines.empty():
   try:lines.get_nowait()
   except queue.Empty:break
  proc.stdin.write(utterance+'\n');proc.stdin.flush()
  answer=None; deadline=time.monotonic()+120
  while time.monotonic()<deadline:
   if proc.poll() is not None:break
   try:line=lines.get(timeout=0.3)
   except queue.Empty:continue
   match=re.search(r'JARVIS:\s*(.+)',line)
   if match and not line.startswith('['):
    answer=match.group(1).strip()
    if answer:break
  if answer:
   try:tts.say(answer);tts.runAndWait()
   except Exception as exc:print('Lỗi đọc giọng:',exc)
  else:print('Chưa lấy được câu trả lời để đọc. Kiểm tra terminal.')
except KeyboardInterrupt:pass
finally:
 try:proc.stdin.write('exit\n');proc.stdin.flush()
 except Exception:pass
 try:proc.terminate()
 except Exception:pass
 print('\nĐã dừng voice test.')
