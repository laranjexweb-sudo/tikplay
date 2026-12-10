"""Chat and riddle narration mixin for GameSession."""
import asyncio
import math
import os
import sys
import time

import additional_voice_tts
import elevenlabs_tts
import tts
import tts_emotions
from service_common import emit as _default_emit

TTS_AUDIO_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "node", "public", "tts-audio")
CHAT_NARRATION_QUEUE_SIZE = 10
CHAT_NARRATION_MAX_AGE_SECONDS = 10.0
CHAT_NARRATION_STATS_INTERVAL = 30.0

def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)

class SessionNarrationMixin:
    def _rate_value(self) -> float:
        try:
            rate = float(self.settings.get("tts_rate", 1.0))
            return rate if math.isfinite(rate) else 1.0
        except (TypeError, ValueError):
            return 1.0

    def _tts_config_snapshot(self) -> dict:
        return {
            "voice_key": str(self.settings.get("tts_voice") or tts.VOICE_EDGE_ANTONIO),
            "rate": self._rate_value(),
        }

    def _record_chat_narration(self, key: str, amount: int = 1):
        stats = self._chat_narration_stats
        stats[key] = int(stats.get(key, 0)) + int(amount)
        now = time.monotonic()
        if now - self._chat_narration_stats_at < CHAT_NARRATION_STATS_INTERVAL:
            return
        self._flush_chat_narration_stats(now)

    def _flush_chat_narration_stats(self, now=None):
        now = time.monotonic() if now is None else now
        stats = self._chat_narration_stats
        summary = {name: value for name, value in stats.items() if value}
        if summary:
            self._log_event(
                "chat", "info", "chat.tts.batch", "Resumo agregado da narração do chat.",
                details={
                    **summary,
                    "window_ms": round((now - self._chat_narration_stats_at) * 1000),
                    "configurations": [
                        {"voice": voice, "rate": rate, "expressive_mode": mode, "voice_strategy": strategy}
                        for voice, rate, mode, strategy in sorted(self._chat_narration_configs)
                    ],
                    "queue_limit": CHAT_NARRATION_QUEUE_SIZE,
                },
            )
            self._chat_narration_stats = {name: 0 for name in stats}
            self._chat_narration_configs.clear()
        self._chat_narration_stats_at = now

    def _enqueue_chat_narration(self, user: str, text: str):
        if not self.settings.get("chat_narr_enabled"):
            return
        self._record_chat_narration("received")

        speech_text, emotion = tts_emotions.extract_trailing_emotion(text)
        voice_strategy = self.settings.get("chat_narr_voice_strategy", "expressive")
        expressive_mode = self.settings.get("chat_narr_expressive_mode", "all")
        expressive_prefix = str(self.settings.get("chat_narr_expressive_prefix") or "!")[:1]
        has_expressive_prefix = speech_text.startswith(expressive_prefix)
        if voice_strategy == "both":
            use_expressive = has_expressive_prefix
        elif expressive_mode == "prefix":
            if not has_expressive_prefix:
                self._record_chat_narration("filtered")
                return
            use_expressive = voice_strategy == "expressive"
        else:
            use_expressive = voice_strategy == "expressive"
        if has_expressive_prefix and (voice_strategy == "both" or expressive_mode == "prefix"):
            speech_text = speech_text[len(expressive_prefix):].lstrip()
        cleaned = tts.prepare_chat_text(
            speech_text,
            mode=self.settings.get("chat_narr_mode", "all"),
            marker=self.settings.get("chat_narr_char", "#"),
        )
        if not cleaned:
            self._record_chat_narration("filtered")
            return

        item = {
            "text": cleaned,
            "emotion": emotion,
            "use_expressive": use_expressive,
            "expressive_mode": expressive_mode,
            "voice_strategy": voice_strategy,
            "queued_at": time.monotonic(),
            "epoch": self._chat_narration_epoch,
            **self._tts_config_snapshot(),
        }
        try:
            self._chat_narration_queue.put_nowait(item)
            self._chat_narration_configs.add((item["voice_key"], item["rate"], item["expressive_mode"], item["voice_strategy"]))
            self._record_chat_narration("expressive_routed" if use_expressive else "standard_routed")
            self._record_chat_narration("queued")
        except asyncio.QueueFull:
            self._record_chat_narration("dropped")
            now = time.monotonic()
            if now - self._chat_narration_overflow_at >= CHAT_NARRATION_STATS_INTERVAL:
                self._chat_narration_overflow_at = now
                self._log_event(
                    "chat", "warning", "chat.tts.queue_full",
                    "Fila de narração do chat cheia; novos comentários foram descartados.",
                    code="TTS_CHAT_QUEUE_FULL",
                    details={"queue_limit": CHAT_NARRATION_QUEUE_SIZE},
                )

    def _reset_chat_narration(self, enabled: bool):
        self._chat_narration_epoch += 1
        drained = 0
        while True:
            try:
                self._chat_narration_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            else:
                self._chat_narration_queue.task_done()
                drained += 1
        if drained:
            self._record_chat_narration("stale", drained)
        _emit(self.tenant_id, "narrate", {"reset": True, "enabled": bool(enabled)})

    async def _chat_narration_worker(self):
        while True:
            item = await self._chat_narration_queue.get()
            synthesis_started = time.perf_counter()
            try:
                if (item["epoch"] != self._chat_narration_epoch
                        or not self.settings.get("chat_narr_enabled")
                        or time.monotonic() - item["queued_at"] > CHAT_NARRATION_MAX_AGE_SECONDS):
                    self._record_chat_narration("stale")
                    continue
                audio_url = await self._chat_tts_url(item)
                if audio_url:
                    age = time.monotonic() - item["queued_at"]
                    if (item["epoch"] != self._chat_narration_epoch
                            or not self.settings.get("chat_narr_enabled")
                            or age > CHAT_NARRATION_MAX_AGE_SECONDS):
                        self._record_chat_narration("stale")
                        continue
                    # Usa o caminho daemon → Node → clientes de log já existente.
                    _emit(self.tenant_id, "narrate", {
                        "url": audio_url,
                        "expires_in_ms": max(0, round((CHAT_NARRATION_MAX_AGE_SECONDS - age) * 1000)),
                    })
                    self._record_chat_narration("synthesized")
                    self._record_chat_narration("synthesized_characters", len(item["text"]))
                    self._record_chat_narration(
                        "synthesis_duration_ms",
                        round((time.perf_counter() - synthesis_started) * 1000),
                    )
                else:
                    self._record_chat_narration("failed")
                    self._log_chat_narration_failure(item.get("_failure_reason") or "EDGE_TTS_NO_AUDIO", item)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._record_chat_narration("failed")
                self._log_chat_narration_failure(type(exc).__name__, item)
            finally:
                self._chat_narration_queue.task_done()

    def _log_chat_narration_failure(self, reason: str, item: dict):
        now = time.monotonic()
        if now - self._chat_narration_error_at < 5.0:
            return
        self._chat_narration_error_at = now
        self._log_event(
            "error", "error", "chat.tts.failed",
            "Não foi possível gerar o áudio de um comentário.", game="chat",
            code="TTS_CHAT_SYNTHESIS_FAILED",
            details={
                "reason": str(reason)[:80],
                "voice": str(item.get("voice_key") or "")[:40],
                "rate": item.get("rate"),
            },
        )

    async def _chat_tts_url(self, item):
        audio_dir = os.path.join(TTS_AUDIO_ROOT, str(self.tenant_id), "chat")
        if not item.get("use_expressive", True):
            return await self._tts_url(item["text"], voice_key=item["voice_key"], rate=item["rate"], output_dir=audio_dir)
        try:
            path, code = await asyncio.to_thread(
                additional_voice_tts.synthesize, self.tenant_id, item["text"],
                audio_dir, item["rate"],
                emotion=item.get("emotion"))
            if path:
                self._record_chat_narration("elevenlabs_synthesized")
                tenant_audio_dir = os.path.join(TTS_AUDIO_ROOT, str(self.tenant_id))
                try:
                    relative_path = os.path.relpath(path, tenant_audio_dir).replace(os.sep, "/")
                except ValueError:
                    relative_path = os.path.basename(path)
                return f"/tts-audio/{self.tenant_id}/{relative_path}"
        except (elevenlabs_tts.ProviderError, additional_voice_tts.ProviderError) as exc:
            code = str(exc)
        except Exception:
            code = "PROVIDER_UNAVAILABLE"
        if code == "INSUFFICIENT_CREDITS":
            item["_failure_reason"] = code
            return None
        if code not in ("NOT_CONFIGURED", "NOT_SELECTED", "NOT_AVAILABLE"):
            now = time.monotonic()
            if now - getattr(self, "_elevenlabs_failure_at", 0) >= 30:
                self._elevenlabs_failure_at = now
                self._log_event("notice", "warning", "tts.provider.fallback",
                                "Voz adicional indisponível; usando a voz padrão.",
                                code=code, details={"engine": "additional_voice"})
        return await self._tts_url(item["text"], voice_key=item["voice_key"], rate=item["rate"], output_dir=audio_dir)

    async def _tts_url(self, text: str, voice_key: str = None, rate: float = None, output_dir: str = None) -> str:
        """Gera áudio pelo Edge com voz/taxa explícitas e retorna sua URL pública."""
        if not text:
            return None
        cfg = self._tts_config_snapshot()
        voice_key = str(voice_key or cfg["voice_key"])
        rate = cfg["rate"] if rate is None else float(rate)
        tenant_audio_dir = os.path.join(TTS_AUDIO_ROOT, str(self.tenant_id))
        audio_dir = output_dir or tenant_audio_dir
        try:
            audio_path = await asyncio.to_thread(tts.synthesize_edge, text, audio_dir, voice_key, rate)
            if not audio_path:
                # Edge e flaky: tenta mais uma vez (1ª falha pode ser transitoria)
                await asyncio.sleep(0.8)
                audio_path = await asyncio.to_thread(tts.synthesize_edge, text, audio_dir, voice_key, rate)
        except Exception:
            return None
        if not audio_path:
            return None
        try:
            relative_path = os.path.relpath(audio_path, tenant_audio_dir).replace(os.sep, "/")
        except ValueError:
            relative_path = os.path.basename(audio_path)
        return f"/tts-audio/{self.tenant_id}/{relative_path}"

    async def _narrate_riddle_async(self, stage, riddle_text, trace_id=None, tts_config=None):
        """Gera o áudio da charada em background (não trava a liberação na live)
        e emite 'riddle_audio' quando o mp3 fica pronto."""
        config = dict(tts_config or self._tts_config_snapshot())
        started = time.perf_counter()
        self._palavra_debug(
            "riddle.tts_started", game_id=self.game.game_id, trace_id=trace_id,
            stage=stage, text_length=len(riddle_text or ""),
            voice=config.get("voice_key"), rate=config.get("rate"),
        )
        try:
            audio_url = await self._tts_url(
                riddle_text,
                voice_key=config.get("voice_key"),
                rate=config.get("rate"),
            )
        except Exception as e:
            audio_url = None
            error_type = type(e).__name__
        else:
            error_type = "EdgeUnavailable"
        duration_ms = round((time.perf_counter() - started) * 1000)
        if not audio_url:
            self._log_event(
                "error", "error", "tts.riddle_audio.failed",
                "Não foi possível gerar o áudio da charada.", game="palavra",
                game_id=getattr(self.game, "game_id", None), trace_id=trace_id,
                code="TTS_RIDDLE_SYNTHESIS_FAILED", duration_ms=duration_ms,
                details={"stage": stage, "error_type": error_type,
                         "voice": config.get("voice_key"), "rate": config.get("rate")},
            )
            return
        self._palavra_debug(
            "riddle.tts_completed", game_id=self.game.game_id, trace_id=trace_id,
            stage=stage, duration_ms=duration_ms,
            voice=config.get("voice_key"), rate=config.get("rate"),
        )
        _emit(self.tenant_id, "game", {
            "type": "riddle_audio",
            "stage": stage,
            "audio_url": audio_url,
        })
