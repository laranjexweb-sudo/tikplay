import asyncio
import json
import math
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

from game import JogoContexto, CacaPalavras, VPetEngine, TresPontinhos, strip_accents, GIFT_PT_MAP
from duelo import DueloEngine
from corda import CordaEngine
from batalha import BatalhaEngine
from tiktools_handler import TikToolsHandler
from tiktoklive_handler import TikTokLiveHandler, configure_signing_api_key
from contexto_public import handle_public_command
import db
import tts
import elevenlabs_tts
import additional_voice_tts
import tts_emotions
from openrouter_generators import PUBLIC_BASE_URL, generate_openrouter_riddle, generate_tres_dicas
from session_access import SessionAccessMixin
from session_recovery import SessionRecoveryMixin
from session_narration import TTS_AUDIO_ROOT, CHAT_NARRATION_QUEUE_SIZE, CHAT_NARRATION_MAX_AGE_SECONDS, CHAT_NARRATION_STATS_INTERVAL, SessionNarrationMixin
from session_timers import SessionTimersMixin
from session_tap_meta import SessionTapMetaMixin
from session_palavra_lifecycle import SessionPalavraLifecycleMixin
from session_command_dispatch import SessionCommandDispatchMixin
from session_gift_images import SessionGiftImagesMixin
from session_gift_gallery import SessionGiftGalleryMixin
from session_live_league import SessionLiveLeagueMixin

CHAT_TTS_CACHE_TTL_SECONDS = 60 * 60
CHAT_TTS_CACHE_CLEANUP_INTERVAL_SECONDS = 10 * 60
_elevenlabs_test_tasks = set()
_quiz_narration_tasks = set()
_chat_tts_cache_cleanup_failed = False

_gifts_sync_running = False


from service_common import (
    DEFAULT_SETTINGS, normalize_settings, get_rank_color, emit,
    bind_session_id, reset_session_id, set_active_session_id, clear_active_session_id,
)


async def _test_elevenlabs_voice(tid, trace_id):
    try:
        audio_path, code = await asyncio.to_thread(
            additional_voice_tts.synthesize, tid,
            "Prévia da voz adicional.",
            os.path.join(TTS_AUDIO_ROOT, str(tid)))
    except Exception:
        audio_path, code = None, "SYNTHESIS_FAILED"
    if audio_path:
        emit(tid, "tts_test_ready", f"/tts-audio/{tid}/{os.path.basename(audio_path)}")
    emit_service_log(tid, "diagnostic" if audio_path else "error", "debug" if audio_path else "error",
                     "tts.provider.completed" if audio_path else "tts.provider.failed",
                     "Prévia da voz adicional concluída." if audio_path else "Não foi possível gerar a prévia da voz adicional.",
                     game="tts", trace_id=trace_id, code=code, details={"operation": "test"})


async def _synthesize_quiz_narration(cmd):
    tid = cmd.get("tenant_id")
    match_id = str(cmd.get("match_id") or "")
    question_no = int(cmd.get("question_no") or 0)
    trace_id = str(cmd.get("trace_id") or uuid.uuid4().hex)
    text = str(cmd.get("text") or "").strip()[:2000]
    session = sessions.get(tid)
    settings = session.settings if session else db.get_tenant_settings(tid)
    voice_key = str(settings.get("tts_voice") or tts.VOICE_EDGE_FRANCISCA)
    try:
        rate = max(0.5, min(2.0, float(settings.get("tts_rate", 1.0))))
    except (TypeError, ValueError):
        rate = 1.0
    started = time.perf_counter()
    try:
        audio_path = await asyncio.to_thread(
            tts.synthesize_edge, text,
            os.path.join(TTS_AUDIO_ROOT, str(tid)), voice_key, rate)
    except Exception as exc:
        audio_path = None
        error_type = type(exc).__name__
    else:
        error_type = "EdgeUnavailable"
    if audio_path:
        emit(tid, "quiz_narration_ready", {
            "match_id": match_id, "question_no": question_no,
            "url": f"/tts-audio/{tid}/{os.path.basename(audio_path)}", "trace_id": trace_id,
            "duration_ms": round((time.perf_counter() - started) * 1000),
        })
    else:
        emit(tid, "quiz_narration_failed", {
            "match_id": match_id, "question_no": question_no,
            "code": "TTS_SYNTHESIS_FAILED", "trace_id": trace_id,
        })
        emit_service_log(tid, "error", "error", "quiz.narration.generation_failed",
                         "Não foi possível gerar o áudio da pergunta.", game="quiz",
                         trace_id=trace_id, game_id=match_id, code="TTS_SYNTHESIS_FAILED",
                         details={"question_no": question_no, "error_type": error_type})



class GameSession(SessionAccessMixin, SessionRecoveryMixin, SessionNarrationMixin, SessionTimersMixin, SessionTapMetaMixin, SessionPalavraLifecycleMixin, SessionCommandDispatchMixin, SessionGiftImagesMixin, SessionGiftGalleryMixin, SessionLiveLeagueMixin):
    def __init__(self, tenant_id, username, api_key, history_path, gift_tags, engine="tiktools", session_id=None, connect_trace_id=None, game_recovery=None):
        self.tenant_id = tenant_id
        self.session_id = str(session_id or uuid.uuid4().hex)
        self.connect_trace_id = str(connect_trace_id or "") or None
        self.shutdown_trace_id = None
        self.username = username
        self.api_key = api_key
        self.engine = engine or "tiktools"
        self.game = JogoContexto(tenant_id=tenant_id, gift_tags=gift_tags)
        self._pending_game_recovery = game_recovery if isinstance(game_recovery, dict) else None
        self._last_game_recovery_signature = None
        self.battle = BatalhaEngine(tenant_id)
        self.caca = CacaPalavras()
        self.caca_prefix = ""
        self.caca_answer_mode = "both"
        self.caca_show_ranking = True
        self.vpet = VPetEngine(tenant_id, emit_cb=self._emit_vpet)
        self._vpet_task = None
        self.tres = TresPontinhos(
            tenant_id,
            emit_cb=self._emit_tres,
            palavra_provider=self._tres_next_round,
            can_autostart=self._tres_live_connected,
        )
        self.corda = CordaEngine(emit_cb=self._emit_duelo)
        self._corda_task = None
        self.duelo = DueloEngine(tenant_id, emit_cb=self._emit_duelo)
        self._duelo_reset_task = None
        self._duelo_match_task = None
        self._duelo_timer_task = None
        self._duelo_round_result_task = None
        self._duelo_round_ends_at = 0
        # Passe Livre: usuários que enviaram o gift ingresso podem palpitar no 3 Pontinhos
        self._tres_allowed = set()
        HandlerCls = TikTokLiveHandler if self.engine == "tiktoklive" else TikToolsHandler
        self.handler = HandlerCls(
            username,
            api_key,
            on_comment=self.on_comment,
            on_gift=self.on_gift,
            on_like=self.on_like,
            on_share=self.on_share,
            on_join=self.on_member,
            on_follow=self.on_follow,
            on_level_up=self.on_level_up,
        )
        self.handler._emit_status = self.emit_status
        self.handler.on_gift_image_cb = self._on_gift_image_cached
        self.handler.on_gift_gallery_cb = self._on_gift_gallery_update
        if self.engine == "tiktoklive":
            self.handler.on_live_league_cb = self._on_live_league_update
        self.handler.on_live_start_cb = self._on_live_start
        self.handler.on_live_end_cb = self._on_live_end
        self.handler.log_cb = lambda text: emit(self.tenant_id, "log", text)
        self.queue = asyncio.create_task if False else asyncio.Queue()
        self._chat_narration_queue = asyncio.Queue(maxsize=CHAT_NARRATION_QUEUE_SIZE)
        self._chat_narration_task = None
        self._chat_narration_epoch = 0
        self._chat_narration_stats = {
            "received": 0,
            "filtered": 0,
            "access_filtered": 0,
            "standard_routed": 0,
            "expressive_routed": 0,
            "queued": 0,
            "synthesized": 0,
            "synthesized_characters": 0,
            "synthesis_duration_ms": 0,
            "stale": 0,
            "failed": 0,
            "dropped": 0,
        }
        self._chat_narration_stats_at = time.monotonic()
        self._chat_narration_configs = set()
        self._chat_narration_overflow_at = 0.0
        self._chat_narration_error_at = 0.0
        self.task = None
        self.likes = {}
        self._likes_dirty = False
        self._likes_loop_task = None
        self._game_recovery_task = None
        # Sala (live) atual — dados de curtidas/ranking são escopados por room_id.
        self.current_room_id = None
        # Evidências positivas do filtro são compartilhadas entre tipos de evento
        # da mesma live, pois o TikTok pode omitir follow/fã-clube no GiftEvent.
        self._live_access_evidence = {}
        # Diagnóstico temporário, deduplicado por usuário/sala/origem/valores.
        self._follower_probe_logged = set()
        # Últimos níveis vistos por (room_id, user) — dedupe de observações.
        self._viewer_levels = {}
        # Meta de tap (likes) da Palavra Secreta: enche barra e libera dica/charada
        self.tap_meta_current = 0
        self.tap_meta_total = 1000
        self.tap_meta_ready = False
        self._tap_meta_cooldown_until = 0
        self._preparing = False
        self._last_logged_status = None
        self.settings = dict(DEFAULT_SETTINGS)
        try:
            db_settings = db.get_tenant_settings(tenant_id)
            if isinstance(db_settings, dict) and db_settings:
                self.settings = normalize_settings(db_settings)
        except Exception:
            pass
        self._tap_meta_x2 = False
        self.game.boss_mode = bool(self.settings.get("boss_mode", True))

    def _emit_interaction(self, type_, user, nickname, avatar, value=0, meta=None,
                          event_id=None, room_id=None, user_id=""):
        """Envia um evento normalizado de interacao para o Node persistir (em lote)."""
        payload = {
            "type": type_,
            "room_id": str(room_id or self.current_room_id or ""),
            "event_id": str(event_id or ""),
            "ts": int(time.time() * 1000),
            "user_id": str(user_id or self._stable_uid(user)),
            "username": str(user or ""),
            "nickname": str(nickname or user or ""),
            "avatar": str(avatar or ""),
            "value": int(value or 0),
        }
        if meta:
            payload["meta"] = meta
        emit(self.tenant_id, "interaction", payload)

    def _palavra_debug(self, event, **details):
        """Log estruturado do fluxo Palavra Secreta; nunca inclui palavra secreta,
        texto de charada ou comentário bruto."""
        self._log_event(
            category="diagnostic",
            level="debug",
            event="palavra." + str(event),
            message="[debug][Palavra] " + str(event),
            game="palavra",
            game_id=details.pop("game_id", None),
            trace_id=details.pop("trace_id", None),
            code=details.pop("code", None),
            duration_ms=details.pop("duration_ms", None),
            details=details,
        )

    def _log_event(self, category, level, event, message, game="", game_id=None,
                   trace_id=None, code=None, duration_ms=None, details=None):
        """Emite um evento de log com metadados persistíveis e sem payload bruto."""
        emit(self.tenant_id, "log", {
            "text": str(message or ""),
            "category": str(category or "system"),
            "level": str(level or "info"),
            "game": str(game or ""),
            "event": str(event or "legacy.message"),
            "source": "python",
            "game_id": str(game_id) if game_id is not None else None,
            "trace_id": str(trace_id) if trace_id else None,
            "code": str(code) if code else None,
            "duration_ms": duration_ms,
            "details": details if details else None,
        })

    def _track_levels(self, user, nickname, avatar, user_meta, room_id=None, level_up_axis=None, event_id=None):
        """Observa os níveis do usuário (presenteador/fã-clube) e emite ao Node só
        quando há valor válido e mudou desde a última vista na sala. O Node decide
        se foi subida (Antes > Depois) e se deve animar."""
        if not user_meta:
            return
        try:
            g = int(user_meta.get("gifter_level") or 0)
        except (TypeError, ValueError):
            g = 0
        try:
            f = int(user_meta.get("fan_club_level") or 0)
        except (TypeError, ValueError):
            f = 0
        if g <= 0 and f <= 0:
            return
        rid = str(room_id or self.current_room_id or "")
        key = (rid, str(user or ""))
        prev = self._viewer_levels.get(key)
        if prev is not None and prev[0] == g and prev[1] == f and not level_up_axis:
            return
        self._viewer_levels[key] = (g, f)
        emit(self.tenant_id, "viewer_level", {
            "room_id": rid,
            "user_id": self._stable_uid(user, user_meta),
            "username": str(user or ""),
            "nickname": str(nickname or user or ""),
            "avatar": str(avatar or ""),
            "gifter_level": g or 0,
            "gifter_grade": str(user_meta.get("gifter_grade") or ""),
            "fan_club_level": f or 0,
            "fan_club_name": str(user_meta.get("fan_club_name") or ""),
            "level_up_axis": level_up_axis,
            "event_id": str(event_id or ""),
            "ts": int(time.time() * 1000),
        })

    async def on_level_up(self, user, nickname, avatar, user_meta=None, axis="fanclub", level=0, room_id=None, event_id=None):
        """Promoção explícita de nível (barrage do TikTokLive): presenteador ou fã-clube."""
        self._ensure_room(room_id)
        meta = dict(user_meta or {})
        key = "gifter_level" if axis == "gifter" else "fan_club_level"
        try:
            meta[key] = int(level or meta.get(key) or 0)
        except (TypeError, ValueError):
            meta[key] = 0
        if meta[key] <= 0:
            return
        self._track_levels(user, nickname, avatar, meta, room_id, level_up_axis=axis, event_id=event_id)

    def _command_prefix(self) -> str:
        p = self.settings.get("command_prefix")
        if p is None:
            return "#"
        return str(p)

    def _throttled_log(self, key, text, game="sistema", level="info", secs=2.0,
                       event=None, trace_id=None, details=None):
        """Log estruturado com throttle por chave (evita flood no diagnóstico)."""
        now = time.time()
        last = getattr(self, "_log_last", {})
        if now - last.get(key, -999) < secs:
            return
        last[key] = now
        self._log_last = last
        game_id = str(game or "").strip().lower()
        if game_id in ("sistema", "system"):
            game_id = ""
        event_scope = game_id or "system"
        emit(self.tenant_id, "log", {
            "text": text,
            "game": game_id,
            "level": level,
            "event": event or f"{event_scope}.throttled",
            "source": "python",
            "trace_id": trace_id,
            "details": details or None,
        })

    def _stable_uid(self, user, user_meta=None):
        try:
            if user_meta:
                if hasattr(user_meta, "userId") and getattr(user_meta, "userId", None):
                    return str(getattr(user_meta, "userId"))
                if hasattr(user_meta, "uniqueId") and getattr(user_meta, "uniqueId", None):
                    return str(getattr(user_meta, "uniqueId"))
                if hasattr(user_meta, "secUid") and getattr(user_meta, "secUid", None):
                    return str(getattr(user_meta, "secUid"))
                if isinstance(user_meta, dict):
                    for k in ("userId", "user_id", "uniqueId", "unique_id", "secUid", "sec_uid", "id"):
                        v = user_meta.get(k)
                        if v:
                            return str(v)
        except Exception:
            pass
        return str(user or "")

    async def on_share(self, user, nickname, avatar, user_meta=None, room_id=None, event_id=None):
        self._ensure_room(room_id)
        self._track_levels(user, nickname, avatar, user_meta, room_id, event_id=event_id)
        emit(self.tenant_id, "game", {"type": "action_alert_event", "action": "share",
             "user": str(user or ""), "nickname": str(nickname or user or ""), "avatar": str(avatar or "")})
        self._emit_interaction("share", user, nickname, avatar, event_id=event_id, room_id=room_id,
                               user_id=self._stable_uid(user, user_meta))
        allowed, _ = self._check_access(user_meta, user, source="share")
        if allowed:
            self.corda.share(self._stable_uid(user, user_meta), user, nickname, avatar)

    async def on_follow(self, user, nickname, avatar, user_meta=None, room_id=None, event_id=None):
        self._ensure_room(room_id)
        self._track_levels(user, nickname, avatar, user_meta, room_id, event_id=event_id)
        follow_evidence = dict(user_meta or {})
        follow_evidence.update({"follow_status": 1, "is_following": True, "is_follower": True})
        self._remember_access_evidence(user, follow_evidence)
        emit(self.tenant_id, "game", {"type": "action_alert_event", "action": "follow",
             "user": str(user or ""), "nickname": str(nickname or user or ""), "avatar": str(avatar or "")})
        self._emit_interaction("follow", user, nickname, avatar, event_id=event_id, room_id=room_id,
                               user_id=self._stable_uid(user, user_meta))
        emit(self.tenant_id, "log", f"[Follow] @{user} começou a seguir")

    async def on_like(self, user, nickname, avatar, like_count, user_meta=None, room_id=None, event_id=None):
        self._ensure_room(room_id)
        self._track_levels(user, nickname, avatar, user_meta, room_id, event_id=event_id)
        # BICHINHO VIRTUAL: likes dão energia/atacam o boss (independe do filtro de tap)
        if self.vpet.active:
            self.vpet.on_like(user, nickname, avatar, like_count)
        # Atividade visual do overlay inclui todos os espectadores, mesmo quando
        # filtros de acesso bloqueiam os taps para a pontuação dos jogos.
        try:
            activity_count = max(0, int(like_count or 0))
        except (TypeError, ValueError):
            activity_count = 0
        if activity_count > 0:
            emit(self.tenant_id, "game", {
                "type": "likes_activity",
                "room_id": str(room_id or self.current_room_id or ""),
                "event_id": str(event_id or ""),
                "user_id": self._stable_uid(user, user_meta),
                "user": str(user or ""),
                "nickname": str(nickname or user or ""),
                "avatar": str(avatar or ""),
                "like_count": activity_count,
            })
            # Relatório: curtidas de todos os espectadores (engajamento da live).
            self._emit_interaction("like", user, nickname, avatar, value=activity_count,
                                   event_id=event_id, room_id=room_id,
                                   user_id=self._stable_uid(user, user_meta))
        # Curtidas do ranking e da meta representam a atividade geral da live,
        # então não passam pelo filtro de seguidores/Heart Me. Esses filtros
        # continuam valendo para as ações de jogo abaixo (batalha, Corda, Duelo).
        entry = self.likes.get(user)
        if entry is None:
            entry = {"user": user, "nickname": nickname, "avatar": avatar, "likes": 0}
            self.likes[user] = entry
        entry["likes"] += like_count
        if nickname:
            entry["nickname"] = nickname
        if avatar:
            entry["avatar"] = avatar
        # O acumulador do Node usa a mesma regra: todas as curtidas da live.
        emit(self.tenant_id, "game", {
            "type": "likes_ranking_delta",
            "room_id": str(room_id or self.current_room_id or ""),
            "event_id": str(event_id or ""),
            "user_id": self._stable_uid(user, user_meta),
            "user": str(user or ""),
            "nickname": str(entry.get("nickname") or user or ""),
            "avatar": str(entry.get("avatar") or ""),
            "like_count": int(like_count or 0),
        })
        self._likes_dirty = True
        # Meta de tap da Palavra Secreta: durante o Final Boss ela fica CONGELADA
        # (não incrementa nem dispara ações da meta enquanto o Boss estiver ativo).
        if not self.game.finished and not getattr(self.game, "is_final_boss", False):
            self.tap_meta_current += int(like_count or 0)

        allowed, reason = self._check_access(user_meta, user, source="like")
        if not allowed:
            emit(self.tenant_id, "log", f"[Access] @{user} bloqueado ({reason}): tap ignorado nos jogos")
            return
        self.battle.add_taps(user, nickname, avatar, like_count)
        self.corda.like(self._stable_uid(user, user_meta), like_count, avatar, user, nickname)
        self._duelo_handle_tap(user, like_count, user_meta, avatar)

    def emit_status(self, state, extra=None):
        if state in ("disconnected", "offline") and (
            self.tres.active or self.tres.task or self.tres._autostart_task
        ):
            # Uma rodada antiga não deve continuar nem preparar novas chamadas pagas
            # enquanto a live está desconectada.
            self.tres.stop()
        status = {"state": state, "user": self.username}
        if self.handler._room_id:
            status["room_id"] = self.handler._room_id
        if extra:
            status.update(extra)
        if state != self._last_logged_status:
            self._log_event("connection", "info", "connection.status.changed",
                            "Estado da conexão com a live alterado.", trace_id=self.connect_trace_id,
                            details={"from": self._last_logged_status, "to": state, "engine": self.engine})
            self._last_logged_status = state
        emit(self.tenant_id, "status", status)

    def _emit_duelo(self, type_, payload):
        """Encaminha eventos do Duelo 1x1 para o node (game/browser)."""
        if type_ == "log":
            emit(self.tenant_id, "log", payload)
        else:
            emit(self.tenant_id, "game", {"type": type_, **payload})

    @staticmethod
    def _match_vpet_command(raw: str):
        """Extrai um comando de chat do bichinho ('#chocar', '!alimentar', etc.)."""
        s = (raw or "").strip().lower()
        if not s:
            return None
        if s[0] in ("#", "!"):
            return s[1:].split()[0].strip()
        return None

    def _match_caca_command(self, raw: str):
        """Tenta extrair coordenadas de uma mensagem do chat.

        Retorna (start, end) se casar, ou None.
        Formatos aceitos (config via self.caca_format / self.caca_prefix):
          - "A1A4"   (sem prefixo, sem separador)
          - "A1:A4"  (com ':')
          - "A1 A4", "A1-A4", "A1,A4", "A1.A4", "A1/A4", "A1;A4"
          - com emoji/pontuacao ao redor: "B2F6 ⚡", "!b2 f6"
          - "cp A1A4" / "cp A1:A4"  (com prefixo)
        """
        s = raw.strip()
        prefix = getattr(self, "caca_prefix", "") or ""
        if prefix:
            if not s.lower().startswith(prefix.lower()):
                return None
            s = s[len(prefix):].strip()

        m = re.search(r"([A-Za-z]\d{1,2})\s*[:.,;/\-]?\s*([A-Za-z]\d{1,2})", s)
        if not m:
            return None
        return (m.group(1).upper(), m.group(2).upper())

    def _match_caca_word(self, raw: str):
        """Aceita a palavra exata, mesmo com emoji/pontuação ao redor.

        O prefixo usado em coordenadas continua opcional para esse formato.
        Comentários com mais de um termo não são tratados como palpite.
        """
        s = raw or ""
        prefix = (getattr(self, "caca_prefix", "") or "").strip()
        if prefix and s.lower().startswith(prefix.lower()):
            after_prefix = s[len(prefix):]
            if not after_prefix or after_prefix[0].isspace():
                s = after_prefix.strip()
        tokens = re.findall(r"[^\W_]+", strip_accents(s).upper(), flags=re.UNICODE)
        if len(tokens) != 1:
            return None
        match = self.caca.try_word_text(tokens[0])
        return match["text"] if match else None

    def _caca_state(self):
        return {**self.caca.state(public=False), "answer_mode": self.caca_answer_mode,
                "show_ranking": self.caca_show_ranking}

    def _match_caca_input(self, raw: str):
        if self.caca_answer_mode in ("word", "both"):
            word = self._match_caca_word(raw)
            if word is not None:
                return ("word", word)
        if self.caca_answer_mode in ("coordinates", "both"):
            coordinates = self._match_caca_command(raw)
            if coordinates is not None:
                return ("coordinates", coordinates)
        return None

    async def _process_caca_command(self, matched, user, nickname, avatar, user_meta, access_override=False):
        start, end = matched
        allowed, reason = self._check_access(user_meta, user, source="comment")
        if not allowed and not access_override:
            emit(self.tenant_id, "log", f"[CacaPalavras] @{user} bloqueado ({reason}): coordenadas ignoradas")
            return
        w = self.caca.find_word(start, end, finder=user, nickname=nickname or user, avatar=avatar or "")
        if w:
            db.record_caca_found(self.tenant_id, user, nickname or user, avatar or "", w["text"])
            self._emit_caca_found(w)
        else:
            emit(self.tenant_id, "log", f"[CacaPalavras] @{user} tentou {start}:{end} — não é uma palavra")
            emit(self.tenant_id, "game", {
                "type": "caca_miss",
                "start": start,
                "end": end,
                "user": user,
                "nickname": nickname or user,
            })

    async def _process_caca_word(self, word, user, nickname, avatar, user_meta, access_override=False):
        allowed, _ = self._check_access(user_meta, user, source="comment")
        if not allowed and not access_override:
            return
        w = self.caca.find_word_text(word, finder=user, nickname=nickname or user, avatar=avatar or "")
        if w:
            db.record_caca_found(self.tenant_id, user, nickname or user, avatar or "", w["text"])
            self._emit_caca_found(w)

    async def on_member(self, user, nickname, user_meta=None, room_id=None, event_id=None):
        """Um espectador entrou na live (JoinEvent — apenas motor TikTokLive)."""
        self._ensure_room(room_id)
        self._track_levels(user, nickname, "", user_meta, room_id, event_id=event_id)
        try:
            gifter_level = max(0, int((user_meta or {}).get("gifter_level") or 0))
        except (TypeError, ValueError):
            gifter_level = 0
        try:
            fan_club_level = max(0, int((user_meta or {}).get("fan_club_level") or 0))
        except (TypeError, ValueError):
            fan_club_level = 0
        emit(self.tenant_id, "game", {"type": "action_alert_event", "action": "gifter_join",
             "user": str(user or ""), "nickname": str(nickname or user or ""),
             "user_id": self._stable_uid(user, user_meta),
             "room_id": str(room_id or self.current_room_id or ""),
             "gifter_level": gifter_level, "fan_club_level": fan_club_level})
        self._emit_interaction("join", user, nickname, "", event_id=event_id, room_id=room_id)
        if self.vpet.active and self.vpet.state.get("assistant_mode"):
            self.vpet.greet_member(nickname or user)

    async def on_comment(self, user, nickname, avatar, text, user_meta=None, room_id=None, event_id=None):
        self._ensure_room(room_id)
        self._track_levels(user, nickname, avatar, user_meta, room_id, event_id=event_id)
        raw = text.strip()
        prefix = self._command_prefix()
        allowed, _ = self._check_access(user_meta, user, source="comment")
        is_streamer_comment = self._is_streamer_comment(user)
        game_allowed = allowed or is_streamer_comment
        if game_allowed:
            self._enqueue_chat_narration(user, raw)
        elif self.settings.get("chat_narr_enabled"):
            self._record_chat_narration("access_filtered")
        emit(self.tenant_id, "game", {
            "type": "chat",
            "user": user,
            "nickname": nickname or user,
            "avatar": avatar or "",
            "text": text,
        })
        if raw:
            self._emit_interaction("comment", user, nickname, avatar, event_id=event_id, room_id=room_id,
                                   user_id=self._stable_uid(user, user_meta), meta={"text": raw})
        if allowed:
            self.corda.join(self._stable_uid(user, user_meta), raw, user, nickname, avatar)
            self.corda.comment(self._stable_uid(user, user_meta), raw)
            self._duelo_comment_team(user, raw, user_meta, avatar, nickname or user)

        # Filtros de acesso valem para espectadores. A conta configurada do
        # streamer pode enviar palpites nos jogos de chat da própria live.
        if not game_allowed:
            return

        # ---------------------------------------------------------
        # 3 PONTINHOS: palpite de texto livre (captura exclusiva quando ativo)
        # ---------------------------------------------------------
        if self.tres.active and not self.tres.paused:
            # PASSE LIVRE: se o ingresso está configurado, só quem mandou o gift pode palpitar
            ticket = (self.tres.gift_config or {}).get("ticket") or ""
            if ticket and user not in self._tres_allowed:
                return
            # Filtro de spam p/ palpites errados: palavra única + sem emojis/dígitos
            guess_text = raw.strip()
            if re.search(r"\s", guess_text):
                return
            cleaned = re.sub(r"[^\w]", "", guess_text, flags=re.UNICODE)
            cleaned = re.sub(r"\d+", "", cleaned)
            norm_guess = strip_accents(cleaned)
            if len(norm_guess) < 2 or len(norm_guess) > 40 or not any(ch.isalnum() for ch in norm_guess):
                return
            res = self.tres.guess(user, nickname, avatar, guess_text)
            if res:
                try:
                    db.record_tres_hit(self.tenant_id, user, nickname or user, avatar or "",
                                       res.get("pontos", 0), bool(res.get("multiplicador")))
                except Exception:
                    pass
                self._emit_tres_weekly_refresh()
            # Sempre retorna quando o jogo está ativo: o chat é capturado pelo 3 Pontinhos
            self._throttled_log("tres_capture", "[3 Dicas] Captura de chat exclusiva ativa; demais jogos não recebem comentários.", game="tres", level="warn", secs=2.0)
            return

        # ---------------------------------------------------------
        # BICHINHO VIRTUAL: comandos de chat (!chocar, #alimentar, etc.)
        # ---------------------------------------------------------
        if self.vpet.active:
            # !falar <texto> — restrito ao streamer (dono da conta)
            falar_prefix = raw.strip().lower()
            if falar_prefix.startswith(("!falar", "#falar")):
                if (user or "").lower() == (self.username or "").lower():
                    texto = falar_prefix.split(None, 1)[1].strip() if len(falar_prefix.split(None, 1)) > 1 else ""
                    if texto:
                        self.vpet.speak(texto)
                        emit(self.tenant_id, "log", f"[Bichinho] Streamer enviou fala ao mascote ({len(texto)} caracteres).")
                else:
                    emit(self.tenant_id, "log", f"[Bichinho] @{user} tentou usar !falar (apenas o streamer)")
                return
            vpet_cmd = self._match_vpet_command(raw)
            if vpet_cmd is not None:
                self.vpet.handle_command(vpet_cmd, user, nickname)
                return

        # ---------------------------------------------------------
        # CAÇA PALAVRAS: aceita a palavra diretamente ou coordenadas.
        # ---------------------------------------------------------
        if self.caca.active:
            matched = self._match_caca_input(raw)
            if matched:
                kind, value = matched
                if kind == "word":
                    await self._process_caca_word(value, user, nickname, avatar, user_meta,
                                                  access_override=is_streamer_comment)
                else:
                    await self._process_caca_command(value, user, nickname, avatar, user_meta,
                                                     access_override=is_streamer_comment)
                return

        if not self.game.secret_word or self.game.finished:
            if prefix and raw.startswith(prefix):
                self._palavra_debug("guess.ignored", reason="no_active_game", game_id=getattr(self.game, "game_id", None), user=user, trace_id=event_id)
            return
        if self._preparing:
            if prefix and raw.startswith(prefix):
                self._palavra_debug("guess.ignored", reason="game_preparing", game_id=self.game.game_id, user=user, trace_id=event_id)
            self._throttled_log("palavra_preparing", "[Palavra] Preparando próxima partida… palpites aguardam", game="palavra", level="warn", secs=3.0)
            return
        if not getattr(self.game, "_pool_ready", False):
            self._throttled_log("palavra_pool_unavailable",
                                "[Palavra] Palpites pausados: o índice de proximidade não está disponível.",
                                game="palavra", level="warn", secs=10.0,
                                event="palavra.guess.pool_unavailable",
                                trace_id=event_id, details={"code": "PALAVRA_POOL_UNAVAILABLE"})
            return
        if prefix and not raw.startswith(prefix):
            self._throttled_log("palavra_prefix", f"[Palavra] palpite ignorado: exige prefixo '{prefix}' no início do comentário", game="palavra", level="warn", secs=2.0)
            return

        body = raw[len(prefix):].strip() if prefix else raw.strip()
        if not body:
            self._palavra_debug("guess.ignored", reason="empty_command", game_id=self.game.game_id, user=user, trace_id=event_id)
            return

        target_user = None
        if "@" in body:
            parts = body.split("@", 1)
            raw_word_part = parts[0].strip()
            user_part = parts[1].strip().lstrip("@")
            if user_part:
                target_user = user_part
                body = raw_word_part
        else:
            body = body

        word = body.strip().lower()
        word = re.sub(r"\d+", "", word)
        if not word or len(word) < 2:
            self._palavra_debug("guess.ignored", reason="invalid_word", game_id=self.game.game_id,
                                user=user, input_length=len(body), trace_id=event_id)
            return

        final_user = target_user if target_user else user
        final_nickname = target_user if target_user else nickname
        final_avatar = avatar
        if target_user:
            rec = db.get_user_by_username(target_user)
            if rec:
                final_nickname = rec["nickname"] or target_user
                final_avatar = rec["avatar"] or ""
            else:
                final_nickname = target_user
                final_avatar = ""

        # Filtros de engajamento (seguiu o canal e/ou heart-me ativo)
        allowed, reason = self._check_access(user_meta, user, source="comment")
        if not allowed and not is_streamer_comment:
            self._palavra_debug("guess.rejected", reason=reason, game_id=self.game.game_id,
                                user=final_user, guess_count=len(self.game.guesses or []), trace_id=event_id)
            emit(self.tenant_id, "game", {
                "type": "guess_rejected",
                "user": final_user,
                "nickname": final_nickname,
                "word": word,
                "reason": reason,
            })
            self._log_event("game", "warning", "palavra.guess.rejected",
                            f"[Palavra] Palpite bloqueado pelo filtro de acesso ({reason}).", game="palavra",
                            game_id=self.game.game_id, trace_id=event_id, code="PALAVRA_ACCESS_REJECTED",
                            details={"user": final_user, "reason": reason})
            return

        db.record_guess(final_user, final_nickname, final_avatar)

        previous_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        result = self.game.process_guess(final_user, word, nickname=final_nickname, avatar=final_avatar)
        if result is None:
            self._palavra_debug("guess.no_result", game_id=self.game.game_id, user=final_user,
                                previous_best_rank=previous_best_rank, trace_id=event_id)
            return
        if result.get("duplicate"):
            self._palavra_debug("guess.duplicate", game_id=self.game.game_id, user=final_user,
                                rank=result.get("rank"), guess_count=len(self.game.guesses or []), trace_id=event_id)
            emit(self.tenant_id, "game", {
                "type": "guess_duplicate",
                "word": result["word"],
                "rank": result["rank"],
                "user": final_user,
                "nickname": final_nickname,
            })
            self._log_event("game", "info", "palavra.guess.duplicate",
                            f"[Palavra] Palpite duplicado (#{result['rank']}).", game="palavra",
                            game_id=self.game.game_id, trace_id=event_id,
                            details={"user": final_user, "rank": int(result["rank"])})
            return
        color = get_rank_color(result["rank"])
        active_gift = self.game.get_active_gift()
        emit(self.tenant_id, "game", {
            "type": "guess",
            "user": final_user,
            "nickname": final_nickname,
            "avatar": final_avatar,
            "word": result["word"],
            "rank": result["rank"],
            "color": color,
            "active_gift": active_gift,
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
        })
        self._log_event("game", "info", "palavra.guess.accepted",
                        f"[Palavra] Palpite registrado no rank #{result['rank']}.", game="palavra",
                        game_id=self.game.game_id, trace_id=event_id,
                        details={"user": final_user, "rank": int(result["rank"])})
        current_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        self._palavra_debug("guess.accepted", game_id=self.game.game_id, user=final_user,
                            rank=int(result["rank"]), previous_best_rank=previous_best_rank,
                            current_best_rank=current_best_rank, guess_count=len(self.game.guesses or []),
                            trace_id=event_id)
        # Relatório: palpite válido (não duplicado).
        self._emit_interaction("guess", final_user, final_nickname, final_avatar,
                               value=int(result["rank"]), event_id=event_id, room_id=room_id,
                               meta={"word": result["word"], "rank": int(result["rank"])})

        if result["rank"] == 1:
            self.game.save_result(winner=final_user, nickname=final_nickname, avatar=final_avatar, total_guesses=len(self.game.guesses), room_id=self._live_room_id())
            emit(self.tenant_id, "game", {
                "type": "game_over",
                "winner": final_user,
                "nickname": final_nickname,
                "avatar": final_avatar,
                "secret_word": self.game.secret_word,
                "total_guesses": len(self.game.guesses),
                "guesses": self.game.get_final_guesses(),
                "post_game_summary": self.game.build_post_game_summary(100),
            })
            self._palavra_debug("game.finished", game_id=self.game.game_id, cause="correct_guess",
                                winner=final_user, guess_count=len(self.game.guesses or []), trace_id=event_id)
            self._emit_interaction("winner", final_user, final_nickname, final_avatar, value=1,
                                   room_id=room_id, meta={"word": self.game.secret_word})
            self._log_event("game", "info", "palavra.game.finished",
                            f"[FIM] Vencedor: {final_user}.", game="palavra", game_id=self.game.game_id,
                            trace_id=event_id, code="PALAVRA_CORRECT_GUESS",
                            details={"winner": final_user, "cause": "correct_guess"})
            self._schedule_auto_next_game()

    async def on_gift(self, user, nickname, avatar, gift_name, diamond_count, repeat_count=1, user_meta=None, gift_id="", room_id=None, event_id=None):
        self._ensure_room(room_id)
        self._track_levels(user, nickname, avatar, user_meta, room_id, event_id=event_id)
        emit(self.tenant_id, "game", {
            "type": "gift_event",
            "user": user,
            "nickname": nickname or user,
            "avatar": avatar or "",
            "gift": gift_name,
            "gift_id": str(gift_id or ""),
            "diamond_count": int(diamond_count or 0),
            "repeat_count": repeat_count,
            "event_id": str(event_id or ""),
            "room_id": str(room_id or ""),
        })
        # Relatório: valor = diamantes totais do envio.
        self._emit_interaction(
            "gift", user, nickname, avatar,
            value=int(diamond_count or 0) * max(1, int(repeat_count or 1)),
            event_id=event_id, room_id=room_id,
            user_id=self._stable_uid(user, user_meta),
            meta={"gift_id": str(gift_id or ""), "gift_name": str(gift_name or ""),
                  "repeat_count": max(1, int(repeat_count or 1)), "diamonds": int(diamond_count or 0)},
        )
        combo_str = f" x{repeat_count}" if repeat_count > 1 else ""
        emit(self.tenant_id, "log", {
            "text": f"[Gift] Presente recebido{combo_str} ({int(diamond_count or 0)} diamantes).",
            "category": "notice", "level": "info", "event": "live.gift.received", "source": "python",
            "trace_id": event_id,
            "details": {"user": user, "gift_name": str(gift_name or ""), "gift_id": str(gift_id or ""),
                        "diamond_count": int(diamond_count or 0), "repeat_count": max(1, int(repeat_count or 1))},
        })

        # 3 PONTINHOS: presente revela tamanho/letra, faz palpite VIP ou marca apoiador
        if self.tres.active and not self.tres.finished:
            self.tres.process_gift(user, nickname, avatar, gift_name, gift_id=gift_id, repeat=repeat_count)

        # PASSE LIVRE: gift ingresso (ticket) libera o usuário para palpitar no 3 Pontinhos
        ticket = (self.tres.gift_config or {}).get("ticket") or ""
        if self.tres.active and ticket and self.tres._gift_matches(self.tres._norm(gift_name), ticket):
            if user not in self._tres_allowed:
                self._tres_allowed.add(user)
                emit(self.tenant_id, "game", {
                    "type": "tres_ticket",
                    "user": user,
                    "nickname": nickname or user,
                    "avatar": avatar or "",
                })
                emit(self.tenant_id, "log", {"text": f"[3 Dicas] @{user} liberou o chat (Passe Livre).",
                                              "category": "game", "level": "info", "game": "tres",
                                              "event": "tres.ticket.granted", "source": "python",
                                              "game_id": str(self.tres.round_id), "details": {"user": user}})

        # BICHINHO VIRTUAL: presente alimenta/choca/ataca o boss (não afeta o fluxo dos jogos)
        if self.vpet.active:
            self.vpet.on_gift(user, nickname, avatar, gift_name, int(diamond_count or 0), repeat_count)

        # Presentes não usam os filtros de participação (seguidor/Heart Me).
        # As ações configuradas por presente devem funcionar para qualquer espectador.
        self.corda.gift(gift_id, gift_name, diamond_count, repeat_count,
                        self._stable_uid(user, user_meta), user, nickname, avatar)

        # DUELO 1x1: presente cadastrado dispara golpe/escudo (módulo isolado, retrocompatível)
        duelo_would_match = False
        if self.duelo.gifts:
            duelo_would_match = any(
                g and g.get("active", True) and self.duelo._matches(g, gift_id, gift_name)
                for g in self.duelo.gifts
            )
        if duelo_would_match or self.duelo.active:
            if not self.duelo.active:
                emit(self.tenant_id, "log", f"[Duelo] Presente '{gift_name}' recebido, mas a ÁREA está INATIVA (clique em Ativar Área)")
            else:
                res = self.duelo.on_gift(gift_id, gift_name, repeat_count, user, nickname or user, coins=int(diamond_count or 0))
                if res == "round_end":
                    delay = int(self.duelo.settings.get("reset_delay_s", 6) or 6)
                    self._schedule_duelo_reset(delay)
                elif res == "match_end":
                    if self._duelo_reset_task:
                        self._duelo_reset_task.cancel()
                        self._duelo_reset_task = None
                    emit(self.tenant_id, "log", "[Duelo] Meta de votos atingida — VENCEDOR FINAL (nova partida automática em breve)")
                    self._schedule_duelo_match_restart()
                if res:
                    added = int(diamond_count or 0) * max(1, repeat_count)
                    emit(self.tenant_id, "log", f"[Duelo] @{user} presente '{gift_name}' x{max(1, repeat_count)} aplicado ({res}) +{added} votos")
                elif not duelo_would_match:
                    emit(self.tenant_id, "log", f"[Duelo] Presente '{gift_name}' NÃO cadastrado como golpe/escudo/apoio")

        # Presentes são processados pelos jogos sem consultar os filtros de acesso.
        self.battle.add_coins(user, nickname, avatar, int(diamond_count or 0) * max(1, repeat_count))
        if not self.game.secret_word or self.game.finished:
            self._log_event("notice", "info", "live.gift.ignored",
                            "Presente ignorado porque não há partida da Palavra ativa.", code="NO_ACTIVE_GAME",
                            trace_id=event_id, details={"user": user})
            return
        self._palavra_debug("gift.received", game_id=self.game.game_id, user=user,
                            gift_id=str(gift_id or ""), gift_name=str(gift_name or ""),
                            diamonds=int(diamond_count or 0), repeat_count=max(1, int(repeat_count or 1)),
                            guess_count=len(self.game.guesses or []), trace_id=event_id)

        # Presente de tamanho: revela o nº de letras da palavra secreta
        size_res = self.game.process_gift(user, gift_name, int(diamond_count or 0), nickname=nickname, avatar=avatar, gift_id=gift_id)
        if size_res and size_res.get("size_revealed"):
            self._palavra_debug("gift.revealed_size", game_id=self.game.game_id, user=user,
                                gift_id=str(gift_id or ""), secret_length=int(size_res.get("secret_length", 0)),
                                trace_id=event_id)
            emit(self.tenant_id, "game", {
                "type": "size_revealed",
                "user": user,
                "nickname": nickname or user,
                "avatar": avatar or "",
                "secret_length": size_res.get("secret_length", 0),
            })
            self._log_event("game", "info", "palavra.gift.revealed_size",
                            f"[Palavra] @{user} revelou o tamanho da palavra ({size_res.get('secret_length', 0)} letras).",
                            game="palavra", game_id=self.game.game_id, trace_id=event_id,
                            details={"user": user, "word_length": int(size_res.get("secret_length", 0))})
            return
        if size_res and size_res.get("first_letter_revealed"):
            self._palavra_debug("gift.revealed_first_letter", game_id=self.game.game_id, user=user,
                                gift_id=str(gift_id or ""), secret_length=int(size_res.get("secret_length", 0)),
                                trace_id=event_id)
            emit(self.tenant_id, "game", {
                "type": "letter_revealed",
                "user": user,
                "nickname": nickname or user,
                "avatar": avatar or "",
                "first_letter": size_res.get("first_letter", ""),
                "secret_length": size_res.get("secret_length", 0),
            })
            self._log_event("game", "info", "palavra.gift.revealed_first_letter",
                            f"[Palavra] @{user} revelou a primeira letra.", game="palavra",
                            game_id=self.game.game_id, trace_id=event_id,
                            details={"user": user, "word_length": int(size_res.get("secret_length", 0))})
            return

        active_gift = self.game.get_active_gift()
        if not active_gift:
            self._palavra_debug("gift.ignored", game_id=self.game.game_id, reason="no_active_gift",
                                gift_id=str(gift_id or ""), trace_id=event_id)
            self._log_event("game", "warning", "palavra.gift.ignored",
                            "Presente ignorado: não há presente ativo configurado.", game="palavra",
                            game_id=self.game.game_id, trace_id=event_id, code="PALAVRA_NO_ACTIVE_GIFT",
                            details={"gift_id": str(gift_id or "")})
            return

        # Match ID-first (catálogo) com fallback por nome/PT — aceita tanto o ID quanto o nome.
        is_active = bool(self.game._gift_ref_match(gift_id, gift_name, active_gift))
        is_final_boss = bool(getattr(self.game, "is_final_boss", False))
        if is_final_boss:
            if not is_active:
                self._palavra_debug("gift.ignored", game_id=self.game.game_id, reason="wrong_final_boss_gift",
                                    gift_id=str(gift_id or ""), gift_name=str(gift_name or ""), trace_id=event_id)
                self._log_event("game", "info", "palavra.gift.ignored",
                                "Presente não corresponde ao presente revelador ativo.", game="palavra",
                                game_id=self.game.game_id, trace_id=event_id, code="PALAVRA_GIFT_NOT_ACTIVE",
                                details={"gift_id": str(gift_id or ""), "reason": "wrong_final_boss_gift"})
                return
        else:
            if not is_active and not self.game.is_gift_recently_active(gift_name, 5):
                self._palavra_debug("gift.ignored", game_id=self.game.game_id, reason="gift_not_active",
                                    gift_id=str(gift_id or ""), gift_name=str(gift_name or ""), trace_id=event_id)
                self._log_event("game", "info", "palavra.gift.ignored",
                                "Presente não corresponde ao presente ativo.", game="palavra",
                                game_id=self.game.game_id, trace_id=event_id, code="PALAVRA_GIFT_NOT_ACTIVE",
                                details={"gift_id": str(gift_id or ""), "reason": "gift_not_active"})
                return
            if not is_active:
                self._log_event("game", "info", "palavra.gift.accepted_recent",
                                "Presente recente da roleta aceito.", game="palavra", game_id=self.game.game_id,
                                trace_id=event_id, details={"gift_id": str(gift_id or "")})

        # -------------------------------------------------------------
        # Scenario A: Final Boss Active
        # -------------------------------------------------------------
        if is_final_boss:
            emit(self.tenant_id, "log", f"[Final Boss] @{user} acionou a vitória instantânea.")
            
            self.game.finished = True
            self.game.winner = user
            self.game.winner_nickname = nickname or user
            self.game.winner_avatar = avatar or ""
            self.game.played_words.add(self.game.secret_word)
            self.game.save_result(winner=user, nickname=nickname or user, avatar=avatar or "", total_guesses=len(self.game.guesses), room_id=self._live_room_id())

            emit(self.tenant_id, "game", {
                "type": "game_over",
                "winner": user,
                "nickname": nickname or user,
                "avatar": avatar,
                "secret_word": self.game.secret_word,
                "total_guesses": len(self.game.guesses),
                "guesses": self.game.get_final_guesses(),
                "post_game_summary": self.game.build_post_game_summary(100),
            })
            self._palavra_debug("game.finished", game_id=self.game.game_id, cause="final_boss_gift",
                                winner=user, gift_id=str(gift_id or ""), guess_count=len(self.game.guesses or []),
                                trace_id=event_id)
            self._log_event("game", "info", "palavra.game.finished",
                            f"[Final Boss] @{user} encerrou a partida.", game="palavra", game_id=self.game.game_id,
                            trace_id=event_id, code="PALAVRA_FINAL_BOSS",
                            details={"winner": user, "cause": "final_boss_gift"})
            self._schedule_auto_next_game()
            return

        # -------------------------------------------------------------
        # Scenario B: Standard Roulette Drop
        # -------------------------------------------------------------
        best_rank = 1000
        if self.game.guesses:
            best_rank = min(g["rank"] for g in self.game.guesses)

        import math
        target_rank = best_rank - max(1, math.floor(best_rank * 0.1))

        import random
        pct_dica = int(self.settings.get("pct_dica", 70))
        pct_charada = int(self.settings.get("pct_charada", 30))
        loop_n = max(1, repeat_count)
        self._palavra_debug("gift.accepted", game_id=self.game.game_id, user=user,
                            gift_id=str(gift_id or ""), is_active=bool(is_active),
                            final_boss=False, repeat_count=loop_n,
                            hint_percent=pct_dica, riddle_percent=pct_charada, trace_id=event_id)
        self._log_event("game", "info", "palavra.reward.accepted",
                        f"[Palavra] Presente ativo aceito pela roleta (x{loop_n}).", game="palavra",
                        game_id=self.game.game_id, trace_id=event_id,
                        details={"target_rank": target_rank, "hint_percent": pct_dica,
                                 "riddle_percent": pct_charada, "repeat_count": loop_n})

        riddle_done_in_combo = False
        for _ in range(loop_n):
            if self.game.current_riddle_stage >= 3:
                choice = "hint"
            else:
                choice = random.choices(["hint", "riddle"], weights=[pct_dica, pct_charada], k=1)[0]
            await self._dispatch_reward(
                user=user, nickname=nickname, avatar=avatar,
                gift=active_gift, target_rank=target_rank,
                choice=choice,
                allow_riddle=not riddle_done_in_combo,
                trace_id=event_id,
            )
            if choice == "riddle":
                riddle_done_in_combo = True

    def _emit_caca_found(self, w):
        emit(self.tenant_id, "game", {
            "type": "caca_word_found",
            "id": w["id"],
            "word": w["text"],
            "start": w["start"],
            "end": w["end"],
            "finder": w["finder"],
            "nickname": w["finder_nickname"],
            "avatar": w["finder_avatar"],
        })
        st = self._caca_state()
        emit(self.tenant_id, "game", {"type": "caca_state", **st})
        if st["finished"]:
            emit(self.tenant_id, "game", {"type": "caca_finished", "found_count": st["found_count"], "total": st["total"]})
            emit(self.tenant_id, "log", "[CacaPalavras] Todas as palavras encontradas! Jogo encerrado.")
        else:
            emit(self.tenant_id, "log", f"[CacaPalavras] {w['finder_nickname']} encontrou uma palavra ({w['start']}:{w['end']}).")

    async def _command_loop(self):
        while True:
            cmd = await self.queue.get()
            try:
                keep_running = await self._dispatch_command(cmd)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                command = str(cmd.get("cmd") or "unknown") if isinstance(cmd, dict) else "unknown"
                game = "palavra" if command in ("new_game", "end_game", "manual_hint", "manual_riddle") else ""
                self._log_event("error", "error", "game.command.failed",
                                "[Jogo] Não foi possível executar um comando; a sessão continua ativa.",
                                game=game, game_id=getattr(self.game, "game_id", None),
                                trace_id=cmd.get("trace_id") if isinstance(cmd, dict) else None,
                                code="GAME_COMMAND_FAILED",
                                details={"command": command, "error_type": type(exc).__name__})
                continue
            if keep_running is False:
                break

    async def run(self):
        session_context = bind_session_id(self.session_id)
        handler_task = None
        cmd_task = None
        narration_task = None
        cancelled = False
        try:
            self._log_event("connection", "info", "connection.session.waiting_live",
                            "Sessão do daemon aguardando a live ficar disponível.",
                            trace_id=self.connect_trace_id,
                            details={"engine": self.engine})
            handler_task = asyncio.create_task(self.handler.run())
            cmd_task = asyncio.create_task(self._command_loop())
            narration_task = asyncio.create_task(self._chat_narration_worker())
            self._chat_narration_task = narration_task
            self._likes_loop_task = asyncio.create_task(self._likes_loop())
            self._game_recovery_task = asyncio.create_task(self._game_recovery_loop())
            self._vpet_task = asyncio.create_task(self.vpet.run())
            self._corda_task = asyncio.create_task(self._corda_loop())
            await asyncio.wait({handler_task, cmd_task}, return_when=asyncio.FIRST_COMPLETED)
        except asyncio.CancelledError:
            cancelled = True
        finally:
            try:
                tres_tasks = tuple(
                    task for task in (self.tres.task, self.tres._autostart_task)
                    if task is not None
                )
                if self.tres.active or tres_tasks:
                    self.tres.stop()
                tasks = [t for t in (
                    handler_task, cmd_task, narration_task, self._likes_loop_task, self._vpet_task,
                    self._corda_task, self._game_recovery_task, *tres_tasks, self._duelo_reset_task,
                    self._duelo_match_task, self._duelo_timer_task, self._duelo_round_result_task,
                ) if t is not None and not t.done()]
                for task in tasks:
                    task.cancel()
                if tasks:
                    done, pending = await asyncio.wait(tasks, timeout=5)
                    if pending:
                        self._log_event("diagnostic", "warning", "connection.session.tasks_pending",
                                        "Há tarefas de sessão pendentes durante o encerramento.",
                                        trace_id=self.shutdown_trace_id or self.connect_trace_id,
                                        code="SESSION_TASKS_PENDING", details={"pending_count": len(pending)})
                        for task in pending:
                            task.cancel()
                        try:
                            await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=5)
                        except (asyncio.TimeoutError, asyncio.CancelledError):
                            self._log_event("notice", "warning", "connection.session.tasks_unconfirmed",
                                            "Algumas tarefas não confirmaram o encerramento.",
                                            trace_id=self.shutdown_trace_id or self.connect_trace_id,
                                            code="SESSION_TASKS_UNCONFIRMED")

                self._likes_loop_task = None
                self._game_recovery_task = None
                self._chat_narration_task = None
                self._vpet_task = None
                self._corda_task = None
                self._duelo_reset_task = None
                self._duelo_match_task = None
                self._duelo_timer_task = None
                self._duelo_round_result_task = None
                self.corda.stop()
                self.battle.stop()
                if self.game and self.game.secret_word and not self.game.finished:
                    if self.shutdown_trace_id:
                        self._palavra_debug("end.begin", cause="session_disconnect", game_id=self.game.game_id,
                                            guess_count=len(self.game.guesses or []),
                                            room_id=self.current_room_id or self._live_room_id() or None,
                                            trace_id=self.shutdown_trace_id)
                        payload = self.game.finalize_game(room_id=self._live_room_id())
                        if payload:
                            emit(self.tenant_id, "game", payload)
                            self._palavra_debug("end.finished", cause="session_disconnect",
                                                game_id=self.game.game_id, winner=payload.get("winner"),
                                                guess_count=len(self.game.guesses or []),
                                                trace_id=self.shutdown_trace_id)
                            emit(self.tenant_id, "log", "[FIM] Partida encerrada devido à desconexão.")
                self._reset_chat_narration(False)
                self._flush_chat_narration_stats()
                self._log_event("connection", "info", "connection.session.ended",
                                "Sessão do daemon encerrada.",
                                trace_id=self.shutdown_trace_id or self.connect_trace_id,
                                details={"engine": self.engine})
                emit(self.tenant_id, "status", {"state": "offline"})
            finally:
                clear_active_session_id(self.tenant_id, self.session_id)
                reset_session_id(session_context)
        if cancelled:
            raise asyncio.CancelledError


sessions = {}
gift_tags = JogoContexto.load_default_gift_tags()


def emit_service_log(tenant_id, category, level, event, message, game="", trace_id=None, code=None, details=None):
    emit(tenant_id, "log", {
        "text": str(message or ""),
        "category": category,
        "level": level,
        "event": event,
        "source": "python",
        "game": game or "",
        "trace_id": trace_id or None,
        "code": code or None,
        "details": details or None,
    })


async def stop_session_task(tid, expected_session_id=None):
    s = sessions.get(tid)
    if not s:
        return False
    if expected_session_id and str(expected_session_id) != str(s.session_id):
        return False
    sessions.pop(tid, None)
    try:
        if s.task and not s.task.done():
            # Stop cooperativamente para que GameSession.run drene os handlers
            # filhos antes de permitir uma nova sessão para o mesmo tenant.
            try:
                s.queue.put_nowait({"cmd": "stop"})
            except Exception:
                pass
            done, _ = await asyncio.wait({s.task}, timeout=8)
            if not done:
                s.task.cancel()
                try:
                    await asyncio.wait_for(asyncio.gather(s.task, return_exceptions=True), timeout=5)
                except (Exception, asyncio.CancelledError, asyncio.TimeoutError):
                    pass
        return True
    finally:
        clear_active_session_id(tid, s.session_id)


async def _run_gifts_sync(tid):
    """Sincroniza o catálogo de gifts em background (não bloqueia o loop de comandos)."""
    global _gifts_sync_running
    if _gifts_sync_running:
        emit(tid, "log", "[Gifts] Sincronização já em andamento.")
        return
    _gifts_sync_running = True
    try:
        import sync_gifts as _sync
        emit(tid, "log", "[Gifts] Sincronizando catálogo de presentes com o TikTok...")
        result = await _sync.sync(username=None, download=True, log=lambda m: emit(tid, "log", m))
        # Recarrega o catálogo em memória (singleton) para o jogo resolver os novos
        # ids/gifts sem precisar reiniciar o daemon.
        try:
            import gifts_catalog as _catalog
            inst = _catalog.get_catalog()
            if inst:
                inst.refresh()
                emit(tid, "log", f"[Gifts] Catálogo em memória recarregado ({len(inst._rows)} gifts)")
        except Exception:
            pass
        emit(tid, "gifts_synced", result)
        emit(tid, "log", f"[Gifts] Catálogo atualizado: +{result.get('inserted', 0)} novos, "
                          f"{result.get('updated', 0)} atualizados, {result.get('unavailable', 0)} indisponíveis.")
    except Exception as e:
        emit(tid, "log", {"text": "[Gifts] Falha na sincronização do catálogo.", "category": "error",
                            "level": "error", "event": "gifts.sync.failed", "source": "python",
                            "code": "GIFTS_SYNC_FAILED", "details": {"error_type": type(e).__name__}})
        emit(tid, "gifts_synced", {"error": str(e)})
    finally:
        _gifts_sync_running = False


async def process_commands(queue):
    while True:
        cmd = await queue.get()
        c = cmd.get("cmd")
        if c == "shutdown":
            break
        # Comandos do jogo publico (site) nao tem tenant_id e nao usam sessao de live.
        if c and c.startswith("public_"):
            await handle_public_command(cmd)
            continue
        if c == "tiktok_signing_config":
            raw_key = cmd.get("api_key")
            if not isinstance(raw_key, str) or (raw_key and not (10 <= len(raw_key) <= 4096 and raw_key.isascii() and all(33 <= ord(char) <= 126 for char in raw_key))):
                emit_service_log(cmd.get("tenant_id"), "notice", "warning", "connection.tiktok_signing_config.rejected",
                                 "Configuração de assinatura do TikTokLive rejeitada.",
                                 trace_id=cmd.get("trace_id"), code="SIGNING_KEY_INVALID")
                continue
            configure_signing_api_key(raw_key)
            emit_service_log(cmd.get("tenant_id"), "connection", "info", "connection.tiktok_signing_config.applied",
                             "Chave de assinatura aplicada às próximas tentativas TikTokLive.",
                             trace_id=cmd.get("trace_id"), details={"key_configured": bool(raw_key)})
            continue
        tid = cmd.get("tenant_id")
        if not tid:
            continue

        if c == "start":
            if tid in sessions:
                await stop_session_task(tid)
            session_id = str(cmd.get("session_id") or uuid.uuid4().hex)
            set_active_session_id(tid, session_id)
            session = GameSession(
                tenant_id=tid,
                username=str(cmd.get("username", "")).lstrip("@"),
                api_key=str(cmd.get("api_key", "")),
                history_path=cmd.get("history_path"),
                gift_tags=gift_tags,
                engine=str(cmd.get("engine", "tiktools") or "tiktools"),
                session_id=session_id,
                connect_trace_id=cmd.get("trace_id"),
                game_recovery=cmd.get("game_recovery"),
            )
            settings = cmd.get("settings")
            if isinstance(settings, dict):
                session.settings = normalize_settings(settings)
            tres_gifts = cmd.get("tres_gifts")
            if isinstance(tres_gifts, dict):
                session.tres.set_gift_config(tres_gifts)
            caca_config = cmd.get("caca_config")
            if isinstance(caca_config, dict):
                session.caca_prefix = str(caca_config.get("prefix") or "").strip()
                session.caca_answer_mode = caca_config.get("answer_mode") if caca_config.get("answer_mode") in ("word", "coordinates", "both") else "both"
                session.caca_show_ranking = caca_config.get("show_ranking", True) is not False
            sessions[tid] = session
            session.task = asyncio.create_task(session.run())
            emit(tid, "log", {"text": "Sessão do daemon iniciada.", "category": "connection", "level": "info",
                               "event": "connection.session.started", "source": "python",
                               "session_id": session.session_id, "trace_id": session.connect_trace_id,
                               "details": {"engine": session.engine,
                                           "tts_voice_configured": bool(session.settings.get("tts_voice")),
                                           "tts_rate": session.settings.get("tts_rate", 1.0)}})

        elif c == "stop":
            expected = cmd.get("session_id")
            existing_session = sessions.get(tid)
            if existing_session:
                existing_session.shutdown_trace_id = str(cmd.get("trace_id") or "") or None
            await stop_session_task(tid, expected)
            clear_active_session_id(tid, expected)
            s = sessions.get(tid)
            if s and getattr(s, "duelo", None):
                s.duelo.reset_teams()

        elif c == "sync_gifts":
            asyncio.create_task(_run_gifts_sync(tid))

        elif c == "battle_start":
            s = sessions.get(tid)
            duration = int(cmd.get("duration") or 180)
            if s:
                s.battle.start(duration, room_id=getattr(s.handler, "_room_id", None) or "")
                emit_service_log(tid, "game", "info", "batalha.round.started",
                                 "[Batalha] Rodada iniciada.", game="batalha",
                                 trace_id=cmd.get("trace_id"), details={"duration_seconds": duration})
            else:
                emit_service_log(tid, "notice", "warning", "batalha.start.rejected",
                                 "[Batalha] Sessão não ativa; conecte a live primeiro.", game="batalha",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "battle_stop":
            s = sessions.get(tid)
            if s:
                await s.battle.end_round()
                emit_service_log(tid, "game", "info", "batalha.round.stopped",
                                 "[Batalha] Rodada finalizada.", game="batalha", trace_id=cmd.get("trace_id"))
            else:
                emit_service_log(tid, "notice", "warning", "batalha.stop.rejected",
                                 "[Batalha] Sessão não ativa.", game="batalha",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "new_game":
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", "palavra.start.rejected",
                                 "[Palavra] Sessão não ativa para iniciar partida.", game="palavra",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "end_game":
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", "palavra.end.rejected",
                                 "[Palavra] Sessão não ativa para encerrar partida.", game="palavra",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c in ("manual_hint", "manual_riddle"):
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", f"palavra.{c}.rejected",
                                 "[Palavra] Sessão não ativa para executar a ação.", game="palavra",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE", details={"command": c})

        elif c in ("caca_start", "caca_stop", "caca_reveal"):
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", f"caca.{c.removeprefix('caca_')}.rejected",
                                 "[Caça Palavras] Sessão não ativa para executar a ação.", game="caca",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE", details={"command": c})

        elif c in ("tres_start", "tres_stop", "tres_pause", "tres_resume", "tres_reset", "tres_config"):
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", f"tres.{c.removeprefix('tres_')}.rejected",
                                 "[3 Dicas] Sessão não ativa para executar a ação.", game="tres",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE", details={"command": c})

        elif c in ("corda_start", "corda_stop", "corda_new_match", "corda_test", "corda_target", "duelo_start", "duelo_stop", "duelo_config", "duelo_reset_round", "duelo_new_match"):
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                target_game = "corda" if c.startswith("corda_") else "duelo"
                emit_service_log(tid, "notice", "warning", f"{target_game}.{c.split('_', 1)[-1]}.rejected",
                                 f"[{target_game.upper()}] Sessão não ativa para executar a ação.", game=target_game,
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE", details={"command": c})

        elif c in ("vpet_start", "vpet_stop", "vpet_battle_start", "vpet_assistant_mode"):
            s = sessions.get(tid)
            if s:
                s.queue.put_nowait(cmd)
            else:
                emit_service_log(tid, "notice", "warning", f"vpet.{c.removeprefix('vpet_')}.rejected",
                                 "[Bichinho] Sessão não ativa para executar a ação.", game="vpet",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE", details={"command": c})

        elif c == "caca_config":
            s = sessions.get(tid)
            if s:
                s.caca_prefix = str(cmd.get("prefix") or "").strip()
                s.caca_answer_mode = cmd.get("answer_mode") if cmd.get("answer_mode") in ("word", "coordinates", "both") else "both"
                s.caca_show_ranking = cmd.get("show_ranking", True) is not False
                if s.caca.active:
                    emit(tid, "game", {"type": "caca_state", **s._caca_state()})
                emit_service_log(tid, "game", "info", "caca.config.applied",
                                 "[Caça Palavras] Configuração aplicada.", game="caca",
                                 trace_id=cmd.get("trace_id"), details={"answer_mode": s.caca_answer_mode,
                                                                        "show_ranking": s.caca_show_ranking,
                                                                        "prefix_enabled": bool(s.caca_prefix),
                                                                        "prefix_length": len(s.caca_prefix)})
            else:
                emit_service_log(tid, "notice", "warning", "caca.config.rejected",
                                 "[Caça Palavras] Configuração não aplicada: sessão não ativa.", game="caca",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "update_gift_config":
            s = sessions.get(tid)
            if s:
                s.game.hint_gifts = cmd.get("hint_gifts") or []
                s.game.riddle_gifts = cmd.get("riddle_gifts") or []
                if "size_gift" in cmd:
                    s.game.size_gift = str(cmd.get("size_gift") or "")
                if "letter_gift" in cmd:
                    s.game.letter_gift = str(cmd.get("letter_gift") or "")
                emit_service_log(tid, "game", "info", "palavra.gift_config.applied",
                                 "[Palavra] Configuração de presentes aplicada.", game="palavra",
                                 trace_id=cmd.get("trace_id"), details={
                                     "hint_gift_count": len(s.game.hint_gifts or []),
                                     "riddle_gift_count": len(s.game.riddle_gifts or []),
                                     "size_gift_configured": bool(s.game.size_gift),
                                     "letter_gift_configured": bool(s.game.letter_gift),
                                 })
            else:
                emit_service_log(tid, "notice", "warning", "palavra.gift_config.rejected",
                                 "[Palavra] Configuração de presentes não aplicada: sessão não ativa.", game="palavra",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "update_settings":
            s = sessions.get(tid)
            if s:
                previous_tts_settings = (
                    bool(s.settings.get("chat_narr_enabled")),
                    s.settings.get("chat_narr_mode", "all"),
                    s.settings.get("chat_narr_char", "#"),
                    s.settings.get("tts_voice", ""),
                    s.settings.get("tts_rate", 1.0),
                    s.settings.get("chat_narr_expressive_mode", "all"),
                    s.settings.get("chat_narr_expressive_prefix", "!"),
                    s.settings.get("chat_narr_voice_strategy", "expressive"),
                )
                s.settings = normalize_settings(cmd.get("settings"))
                current_tts_settings = (
                    bool(s.settings.get("chat_narr_enabled")),
                    s.settings.get("chat_narr_mode", "all"),
                    s.settings.get("chat_narr_char", "#"),
                    s.settings.get("tts_voice", ""),
                    s.settings.get("tts_rate", 1.0),
                    s.settings.get("chat_narr_expressive_mode", "all"),
                    s.settings.get("chat_narr_expressive_prefix", "!"),
                    s.settings.get("chat_narr_voice_strategy", "expressive"),
                )
                if previous_tts_settings != current_tts_settings:
                    s._reset_chat_narration(bool(s.settings.get("chat_narr_enabled")))
                s.game.boss_mode = bool(s.settings.get("boss_mode", True))
                # Meta de tap: aplica em runtime preservando o progresso atual
                s._tap_meta_x2 = False
                s.tap_meta_total = int(s.settings.get("tap_meta", 1000) or 1000)
                if s.game.secret_word and not s.game.finished:
                    s._apply_tap_meta_x2()
                    s_pub = s._tap_meta_public()
                    emit(tid, "game", {
                        "type": "likes_ranking",
                        "ranking": s.build_likes_ranking(5),
                        "ranking_all": s.build_likes_ranking(10),
                        "tap_meta_current": s_pub["tap_meta_current"],
                        "tap_meta_total": s_pub["tap_meta_total"],
                        "tap_meta_ready": s_pub["tap_meta_ready"],
                        "tap_meta_multiplier": s_pub["tap_meta_multiplier"],
                    })
                    await s._check_tap_meta()
                emit_service_log(tid, "game", "info", "palavra.settings.applied",
                                 "[Palavra] Preferências aplicadas à sessão.", game="palavra",
                                 trace_id=cmd.get("trace_id"), details={
                                     "boss_mode": bool(s.settings["boss_mode"]),
                                     "followers_only": bool(s.settings["apenas_seguidores"]),
                                     "heart_me_only": bool(s.settings["apenas_heart_me"]),
                                     "hint_percent": int(s.settings["pct_dica"]),
                                     "riddle_percent": int(s.settings["pct_charada"]),
                                     "tap_target": int(s.tap_meta_total),
                                 })
            else:
                emit_service_log(tid, "notice", "warning", "palavra.settings.rejected",
                                 "[Palavra] Preferências não aplicadas: sessão não ativa.", game="palavra",
                                 trace_id=cmd.get("trace_id"), code="SESSION_NOT_ACTIVE")

        elif c == "elevenlabs_test":
            trace_id = str(cmd.get("trace_id") or uuid.uuid4().hex)
            task = asyncio.create_task(_test_elevenlabs_voice(tid, trace_id))
            _elevenlabs_test_tasks.add(task)
            task.add_done_callback(_elevenlabs_test_tasks.discard)

        elif c == "quiz_narrate":
            task = asyncio.create_task(_synthesize_quiz_narration(cmd))
            _quiz_narration_tasks.add(task)
            task.add_done_callback(_quiz_narration_tasks.discard)

        elif c == "tts_test":
            text = cmd.get("text") or "Olá! Esta é a voz para as charadas do jogo Contexto."
            rate = cmd.get("rate")
            if not isinstance(rate, (int, float)) or not math.isfinite(float(rate)):
                rate = 1.0
            voice_key = str(cmd.get("voice") or tts.VOICE_EDGE_ANTONIO)
            trace_id = str(cmd.get("trace_id") or uuid.uuid4().hex)
            test_started = time.perf_counter()
            emit_service_log(tid, "diagnostic", "debug", "tts.test.started",
                             "Teste de síntese de voz iniciado.", game="tts", trace_id=trace_id,
                             details={"voice": voice_key, "rate": float(rate)})
            audio_dir = os.path.join(TTS_AUDIO_ROOT, str(tid))
            try:
                audio_path = await asyncio.to_thread(tts.synthesize_edge, text, audio_dir, voice_key, float(rate))
            except Exception as exc:
                emit_service_log(tid, "error", "error", "tts.test.failed",
                                 "Não foi possível gerar o áudio de teste.", game="tts", trace_id=trace_id,
                                 code="TTS_TEST_SYNTHESIS_FAILED",
                                 details={"voice": voice_key, "rate": float(rate), "error_type": type(exc).__name__})
                continue
            if audio_path:
                emit(tid, "tts_test_ready", f"/tts-audio/{tid}/{os.path.basename(audio_path)}")
                emit_service_log(tid, "diagnostic", "debug", "tts.test.completed",
                                 "Áudio de teste sintetizado.", game="tts", trace_id=trace_id,
                                 details={"voice": voice_key, "rate": float(rate),
                                          "duration_ms": round((time.perf_counter() - test_started) * 1000)})
            else:
                emit_service_log(tid, "error", "error", "tts.test.failed",
                                 "Não foi possível gerar o áudio de teste.", game="tts", trace_id=trace_id,
                                 code="TTS_TEST_SYNTHESIS_FAILED",
                                 details={"voice": voice_key, "rate": float(rate),
                                          "reason": "EDGE_TTS_NO_AUDIO"})

    for tid in list(sessions.keys()):
        await stop_session_task(tid)


def stdin_reader(loop, queue):
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            asyncio.run_coroutine_threadsafe(queue.put(cmd), loop)
    finally:
        # Push shutdown command when sys.stdin closes (EOF)
        asyncio.run_coroutine_threadsafe(queue.put({"cmd": "shutdown"}), loop)


async def _chat_tts_cache_cleanup_loop():
    global _chat_tts_cache_cleanup_failed
    while True:
        try:
            result = await asyncio.to_thread(
                tts.prune_chat_audio_cache, TTS_AUDIO_ROOT, CHAT_TTS_CACHE_TTL_SECONDS
            )
            if result["files_removed"]:
                emit_service_log(
                    None, "diagnostic", "info", "tts.chat_cache.expired",
                    "Áudios expirados da narração do chat removidos.", game="chat",
                    details={
                        "files_removed": result["files_removed"],
                        "bytes_removed": result["bytes_removed"],
                        "retention_seconds": CHAT_TTS_CACHE_TTL_SECONDS,
                    },
                )
            if _chat_tts_cache_cleanup_failed:
                emit_service_log(None, "diagnostic", "info", "tts.chat_cache.cleanup_recovered",
                                 "A limpeza do cache TTS do chat voltou a funcionar.", game="chat")
                _chat_tts_cache_cleanup_failed = False
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if not _chat_tts_cache_cleanup_failed:
                emit_service_log(None, "error", "error", "tts.chat_cache.cleanup_failed",
                                 "Não foi possível limpar o cache TTS expirado do chat.", game="chat",
                                 code="TTS_CHAT_CACHE_CLEANUP_FAILED",
                                 details={"error_type": type(exc).__name__})
                _chat_tts_cache_cleanup_failed = True
        await asyncio.sleep(CHAT_TTS_CACHE_CLEANUP_INTERVAL_SECONDS)


async def main():
    db.init_db()
    loop = asyncio.get_running_loop()
    cmd_queue = asyncio.Queue()
    reader = threading.Thread(target=stdin_reader, args=(loop, cmd_queue), daemon=True)
    reader.start()
    cache_cleanup_task = asyncio.create_task(_chat_tts_cache_cleanup_loop())
    emit(None, "daemon_ready", {"ready": True})
    emit(None, "log", "[Service] Daemon Jogo Contexto iniciado")
    try:
        await process_commands(cmd_queue)
    finally:
        cache_cleanup_task.cancel()
        await asyncio.gather(cache_cleanup_task, return_exceptions=True)
    emit(None, "log", "[Service] Daemon encerrado")


if __name__ == "__main__":
    asyncio.run(main())
