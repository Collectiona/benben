"""Construction boundary for local speech engines; existing defaults unchanged."""
import os
import sys
from pathlib import Path


def offline_enabled(env=None):
    return (os.environ if env is None else env).get('JARVIS_VOICE_OFFLINE') == '1'


def configure_offline(env=None):
    env = os.environ if env is None else env
    if offline_enabled(env):
        env['HF_HUB_OFFLINE'] = '1'
        env['TRANSFORMERS_OFFLINE'] = '1'
    return offline_enabled(env)


def create_stt(factory, model):
    kwargs = dict(device=os.getenv('JARVIS_STT_DEVICE', 'cuda'),
                  compute_type=os.getenv('JARVIS_STT_COMPUTE_TYPE', 'int8_float16'))
    if offline_enabled():
        kwargs['local_files_only'] = True
    return factory(os.getenv('JARVIS_STT_LOCAL_PATH') or model, **kwargs)


def create_tts(factory, *, log):
    worker = os.getenv('JARVIS_TTS_WORKER')
    if not worker:
        return factory(log=log)
    # Explicit operator configuration only, never a model-selected executable.
    script = Path(worker).expanduser().resolve(strict=True)
    if not script.is_file() or script.suffix.lower() != '.py':
        raise ValueError('JARVIS_TTS_WORKER must be a trusted Python worker file')
    return factory(command=[sys.executable, '-u', str(script)], log=log)
