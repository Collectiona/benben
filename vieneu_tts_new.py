"""VieNeu local ONNX adapter for Spark/Pipecat.

Interruption-safe synthesis: one worker per TTS service, cooperative stop for
abandoned turns, and no synchronous wait on the audio event loop.
"""
import asyncio
import concurrent.futures
import re
import threading
import time
from typing import AsyncGenerator

import numpy as np
from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame, TTSAudioRawFrame, TTSStartedFrame, TTSStoppedFrame
from pipecat.services.tts_service import TTSService

INPUT_RATE = 48000
OUTPUT_RATE = 24000


def clean_spoken(text: str) -> str:
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"(?:\[[^]]+\]\([^)]*\)|`[^`]+`)", "", text)
    text = re.sub(r"[*_#]", "", text)
    return re.sub(r"\s+", " ", text).strip()


def to_pcm24(audio) -> bytes:
    from scipy.signal import resample_poly
    x = np.asarray(audio, dtype=np.float32).reshape(-1)
    if x.size == 0:
        return b""
    y = resample_poly(x, 1, 2)
    return (np.clip(y, -1, 1) * 32767).astype("<i2").tobytes()


class VieNeuTTSService(TTSService):
    def __init__(self, *, voice: str = "Hải Đăng", **kwargs):
        super().__init__(sample_rate=OUTPUT_RATE, **kwargs)
        self._voice = voice
        self._engine = None
        self._engine_lock = asyncio.Lock()
        # The ONNX generator is not assumed to be safe for concurrent calls.
        # Keep at most one native synthesis active across interrupted turns.
        self._synth_executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="jarvis-vieneu"
        )
        self._turn_id = 0

    async def _get_engine(self):
        if self._engine is not None:
            return self._engine
        async with self._engine_lock:
            if self._engine is None:
                logger.info("[VieNeu] Loading ONNX CPU model (first call)...")
                from vieneu import Vieneu
                self._engine = await asyncio.to_thread(Vieneu, backend="onnx")
                logger.info("[VieNeu] Model ready")
        return self._engine

    async def run_tts(self, text: str) -> AsyncGenerator[Frame, None]:
        synth_started = time.perf_counter()
        spoken = clean_spoken(text)
        if not spoken:
            return
        self._turn_id += 1
        turn_id = self._turn_id
        stop_event = threading.Event()
        producer_future = None
        generator_closing = False
        await self.start_ttfb_metrics()
        yield TTSStartedFrame()
        try:
            engine = await self._get_engine()
            loop = asyncio.get_running_loop()
            chunks: asyncio.Queue = asyncio.Queue(maxsize=12)
            stop = object()

            def send(item):
                """Bounded handoff. Never strand a worker in Queue.put on cancel."""
                while not stop_event.is_set():
                    put_future = asyncio.run_coroutine_threadsafe(chunks.put(item), loop)
                    try:
                        put_future.result(timeout=0.2)
                        return True
                    except concurrent.futures.TimeoutError:
                        if stop_event.is_set():
                            put_future.cancel()
                            return False
                        # The queued put is STILL pending; wait for it, do not
                        # enqueue the same PCM chunk a second time.
                        while not stop_event.is_set():
                            try:
                                put_future.result(timeout=0.2)
                                return True
                            except concurrent.futures.TimeoutError:
                                continue
                        put_future.cancel()
                        return False
                return False

            def producer():
                generator = None
                try:
                    if stop_event.is_set():
                        return
                    generator = engine.infer_stream(spoken, voice=self._voice)
                    for audio in generator:
                        if stop_event.is_set():
                            break
                        pcm = to_pcm24(audio)
                        if pcm and not send(pcm):
                            break
                except Exception as exc:
                    if not stop_event.is_set():
                        send(exc)
                finally:
                    if generator is not None:
                        close = getattr(generator, "close", None)
                        if callable(close):
                            try:
                                close()
                            except Exception:
                                logger.debug("[VieNeu] Could not close synthesis iterator")
                    if not stop_event.is_set():
                        send(stop)
                    logger.debug("[VieNeu] Producer finished, turn={}", turn_id)

            producer_future = self._synth_executor.submit(producer)
            first = True
            while True:
                item = await chunks.get()
                if item is stop:
                    break
                if isinstance(item, Exception):
                    raise item
                if first:
                    logger.info(
                        "[VieNeu] first PCM ready in {:.0f} ms",
                        (time.perf_counter() - synth_started) * 1000,
                    )
                    await self.stop_ttfb_metrics()
                    first = False
                yield TTSAudioRawFrame(item, OUTPUT_RATE, 1)
        except GeneratorExit:
            generator_closing = True
            raise
        except asyncio.CancelledError:
            logger.info("[VieNeu] Turn cancelled, turn={}", turn_id)
            raise
        except Exception as exc:
            logger.exception("[VieNeu] synthesis failed: {}", exc)
            yield ErrorFrame(error=str(exc))
        finally:
            stop_event.set()
            if producer_future is not None and not producer_future.done():
                # Will cancel pending queued work, never an already-running
                # Python thread. A native infer_stream step is not killable.
                producer_future.cancel()
            if not generator_closing:
                yield TTSStoppedFrame()
