import sys
import time

sys.path.insert(0, "voice")
from voice_pipeline import TTSClient, VoicePipeline

tts = TTSClient()
pipeline = VoicePipeline(tts)

print("Dang nap giong Viet...")
tts.start()

if not tts.ready.wait(timeout=120):
    print("TTS chua san sang:", tts.fatal)
    sys.exit(1)

print("BEN TEXT TEST - go exit de thoat")

try:
    while True:
        question = input("\nCau chu: ").strip()

        if question.lower() == "exit":
            break

        if not question:
            continue

        pipeline.submit(question)

        while pipeline.busy():
            time.sleep(0.1)

finally:
    tts.stop()
