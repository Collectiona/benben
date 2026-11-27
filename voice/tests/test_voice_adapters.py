import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from voice_adapters import configure_offline, create_stt, create_tts

class VoiceAdapterTests(unittest.TestCase):
    def test_default_factory_parameters_preserved(self):
        factory = Mock()
        with patch.dict(os.environ, {}, clear=True):
            create_stt(factory, 'large-v3-turbo')
        factory.assert_called_once_with('large-v3-turbo', device='cuda', compute_type='int8_float16')

    def test_offline_uses_cache_and_optional_local_path(self):
        factory = Mock()
        with patch.dict(os.environ, {'JARVIS_VOICE_OFFLINE':'1','JARVIS_STT_LOCAL_PATH':'local-model'}, clear=True):
            self.assertTrue(configure_offline())
            self.assertEqual(os.environ['HF_HUB_OFFLINE'], '1')
            self.assertEqual(os.environ['TRANSFORMERS_OFFLINE'], '1')
            create_stt(factory, 'default')
        factory.assert_called_once_with('local-model', device='cuda', compute_type='int8_float16', local_files_only=True)

    def test_default_does_not_force_offline(self):
        env = {}
        self.assertFalse(configure_offline(env))
        self.assertEqual(env, {})

    def test_configured_worker_is_explicit_python_file(self):
        factory = Mock()
        with tempfile.TemporaryDirectory() as tmp:
            worker = Path(tmp)/'worker.py'
            worker.write_text('')
            with patch.dict(os.environ, {'JARVIS_TTS_WORKER':str(worker)}, clear=True):
                create_tts(factory, log=print)
            factory.assert_called_once_with(command=[sys.executable,'-u',str(worker.resolve())], log=print)
            with patch.dict(os.environ, {'JARVIS_TTS_WORKER':str(Path(tmp)/'missing.py')}, clear=True):
                with self.assertRaises(FileNotFoundError):
                    create_tts(factory, log=print)

    def test_tts_closed_worker_cannot_restart(self):
        from voice_pipeline import TTSClient
        worker=TTSClient(log=lambda _:None)
        worker.stop()
        with patch('voice_pipeline.subprocess.Popen') as spawn:
            worker.start()
            spawn.assert_not_called()
