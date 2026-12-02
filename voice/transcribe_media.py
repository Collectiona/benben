"""Offline file transcription for local multimodal analysis; never downloads models."""
from __future__ import annotations
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'voice'))
os.environ['JARVIS_VOICE_OFFLINE'] = '1'
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
os.environ['JARVIS_STT_DEVICE'] = 'cpu'
os.environ['JARVIS_STT_COMPUTE_TYPE'] = 'int8'

from faster_whisper import WhisperModel  # noqa: E402
from voice_adapters import create_stt  # noqa: E402


def main():
    if len(sys.argv) != 2:
        raise SystemExit('Expected one audio file path.')
    model_name = os.getenv('JARVIS_STT_MODEL', 'large-v3-turbo')
    model = create_stt(WhisperModel, model_name)
    segments, _ = model.transcribe(
        sys.argv[1], beam_size=1, best_of=1, vad_filter=True,
        condition_on_previous_text=False,
    )
    result = [{'start': float(s.start), 'end': float(s.end), 'text': str(s.text).strip()}
              for s in segments if str(s.text).strip()]
    print(json.dumps({'segments': result}, ensure_ascii=True))


if __name__ == '__main__':
    main()
