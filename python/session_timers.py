"""Timers and helper callbacks for Duelo, Corda, VPet and 3 Dicas."""
import asyncio
import random
import re
import sys
import time

import db
from openrouter_generators import generate_tres_dicas as _default_generate_tres_dicas
from service_common import emit as _default_emit, strip_accents

def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)

class SessionTimersMixin:
    def _duelo_handle_tap(self, user, like_count, user_meta=None, avatar=""):
        if not (self.duelo.active and self.duelo._is_hp_new() and self.duelo.roundActive):
            return
        try:
            uid = self._stable_uid(user, user_meta)
            metas = self.duelo.add_tap(uid, like_count)
            if metas:
                _emit(self.tenant_id, "log", f"[Duelo] META DE TAP! {metas} ataque(s) automático(s) disparado(s)")
            if self.duelo.active and self.duelo.roundActive and not self.duelo.winner:
                side = self.duelo.get_team(uid)
                if side and avatar:
                    _emit(self.tenant_id, "game", {
                        "type": "duelo_tap_avatar_burst",
                        "side": side,
                        "user_id": uid,
                        "unique_id": user or "",
                        "avatar_url": str(avatar or ""),
                        "delta": int(like_count or 0),
                    })
            if self.duelo.winner and not self.duelo.roundActive and not self.duelo.final:
                delay = int(self.duelo.settings.get("reset_delay_s", 6) or 6)
                self._schedule_duelo_reset(delay)
                _emit(self.tenant_id, "log", f"[Duelo] KO por meta — nova batalha em {delay}s")
        except Exception as e:
            self._log_event("error", "error", "duelo.tap.processing_failed",
                            "[Duelo] Falha ao processar o TAP.", game="duelo",
                            code="DUELO_TAP_PROCESSING_FAILED", details={"error_type": type(e).__name__})

    def _duelo_comment_team(self, user, raw, user_meta=None, avatar="", nickname=""):
        if not (self.duelo.active and self.duelo._is_hp_new()):
            return
        try:
            norm = strip_accents(raw or "").lower()
            words = set(re.findall(r"[a-z0-9]+", norm))
            if "flavio" in words or "bolsonaro" in words or "22" in words or "azul" in words:
                side = "flavio"
            elif "lula" in words or "13" in words or "vermelho" in words:
                side = "lula"
            else:
                return
            uid = self._stable_uid(user, user_meta)
            old = self.duelo.get_team(uid)
            if self.duelo.register_team(uid, side):
                _emit(self.tenant_id, "log", f"[Duelo] @{user} escolheu equipe {side.upper()}" + (" (troca)" if old and old != side else ""))
                if old != side:
                    _emit(self.tenant_id, "game", {
                        "type": "duelo_team_join",
                        "side": side,
                        "user_id": uid,
                        "unique_id": user or "",
                        "nickname": nickname or user or "",
                        "avatar_url": str(avatar or ""),
                    })
        except Exception as e:
            self._log_event("error", "error", "duelo.team_registration_failed",
                            "[Duelo] Falha ao registrar a equipe.", game="duelo",
                            code="DUELO_TEAM_REGISTRATION_FAILED", details={"error_type": type(e).__name__})

    def _tres_live_connected(self):
        return bool(getattr(self.handler, "_connected", False))

    def _live_room_id(self) -> str:
        """Room id da live atual (usado no ranking da live)."""
        try:
            return str(getattr(self.handler, "_room_id", None) or "")
        except Exception:
            return ""

    def _emit_vpet(self, type_, payload):
        """Encaminha eventos do V-Pet para o node (game/browser) e logs."""
        if type_ == "log":
            _emit(self.tenant_id, "log", payload)
        else:
            _emit(self.tenant_id, "game", {"type": type_, **payload})

    def _emit_tres(self, type_, payload):
        """Encaminha eventos do Jogo dos 3 Pontinhos para o node (game/browser) e logs."""
        if type_ == "log":
            log_payload = dict(payload) if isinstance(payload, dict) else {"text": str(payload or "")}
            log_payload.setdefault("category", "game")
            log_payload.setdefault("level", "info")
            log_payload.setdefault("game", "tres")
            log_payload.setdefault("event", "tres.legacy.message")
            log_payload.setdefault("source", "python")
            _emit(self.tenant_id, "log", log_payload)
        else:
            _emit(self.tenant_id, "game", {"type": type_, **payload})

    async def _corda_loop(self):
        try:
            while True:
                self.corda.tick()
                await asyncio.sleep(0.1)
        except asyncio.CancelledError:
            return

    def _schedule_duelo_reset(self, delay):
        if self._duelo_reset_task:
            self._duelo_reset_task.cancel()
        self._duelo_reset_task = asyncio.ensure_future(self._duelo_auto_reset(delay))

    async def _duelo_auto_reset(self, delay):
        try:
            await asyncio.sleep(delay)
            if self.duelo.active and self.duelo.winner and not self.duelo.final and not self.duelo.roundActive:
                self.duelo.reset_round()
                _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
        except asyncio.CancelledError:
            raise
        finally:
            self._duelo_reset_task = None

    def _cancel_duelo_match_restart(self):
        if self._duelo_match_task:
            self._duelo_match_task.cancel()
            self._duelo_match_task = None

    def _schedule_duelo_match_restart(self):
        self._cancel_duelo_match_restart()
        delay = int(self.duelo.settings.get("match_restart_delay_s", 8) or 8)
        self._duelo_match_task = asyncio.ensure_future(self._duelo_auto_match_restart(delay))

    async def _duelo_auto_match_restart(self, delay):
        try:
            await asyncio.sleep(delay)
            if self.duelo.active and self.duelo.final:
                self.duelo.reset_match()
                _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
                _emit(self.tenant_id, "log", "[Duelo] Nova partida iniciada (automática)")
        except asyncio.CancelledError:
            raise
        finally:
            self._duelo_match_task = None

    # ---- Modo 2 (timed): cronômetro autoritativo ----
    def _cancel_duelo_timed_tasks(self):
        if self._duelo_timer_task:
            self._duelo_timer_task.cancel()
            self._duelo_timer_task = None
        if self._duelo_round_result_task:
            self._duelo_round_result_task.cancel()
            self._duelo_round_result_task = None

    def _start_duelo_timer(self):
        self._cancel_duelo_timed_tasks()
        self._duelo_round_ends_at = time.time() + max(1, self.duelo.time_remaining or int(self.duelo.settings.get("round_time_s", 180) or 180))
        self._duelo_timer_task = asyncio.ensure_future(self._duelo_timer_loop())

    async def _duelo_timer_loop(self):
        try:
            while self.duelo.active and self.duelo._is_timed() and self.duelo.roundActive:
                now = time.time()
                rem = self._duelo_round_ends_at - now
                secs = max(0, int(rem) + (1 if rem > 0 and (rem % 1) > 0 else 0))
                if secs != self.duelo.time_remaining:
                    self.duelo.time_remaining = secs
                    _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
                if rem <= 0:
                    break
                await asyncio.sleep(0.25)
            if self.duelo.active and self.duelo._is_timed() and self.duelo.roundActive and self.duelo.time_remaining <= 0:
                self.duelo.end_timed_round()
                _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
                _emit(self.tenant_id, "log", "[Duelo] Tempo da rodada esgotado — resultado")
                self._duelo_round_ends_at = 0
                self._schedule_duelo_timed_next_round(int(self.duelo.settings.get("round_result_delay_s", 8) or 8))
        except asyncio.CancelledError:
            raise
        finally:
            self._duelo_timer_task = None

    def _schedule_duelo_timed_next_round(self, delay):
        self._cancel_duelo_timed_tasks()
        self._duelo_round_result_task = asyncio.ensure_future(self._duelo_timed_next_round(delay))

    async def _duelo_timed_next_round(self, delay):
        try:
            await asyncio.sleep(delay)
            if self.duelo.active and self.duelo._is_timed() and not self.duelo.roundActive:
                self.duelo.reset_timed_round()
                _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
                _emit(self.tenant_id, "log", "[Duelo] Nova rodada iniciada")
                self._start_duelo_timer()
        except asyncio.CancelledError:
            raise
        finally:
            self._duelo_round_result_task = None

    def _emit_tres_weekly_refresh(self):
        """Emite o ranking semanal atualizado após um acerto."""
        try:
            import db as _db
            _emit(self.tenant_id, "game", {"type": "tres_weekly", "weekly": _db.get_tres_weekly(self.tenant_id, 10)})
        except Exception:
            pass

    def _pick_tres_word(self, trace_id=None, game_id=None) -> str:
        """Reserva atomicamente uma palavra para 3 Dicas no ciclo do streamer."""
        if self.tenant_id is not None:
            try:
                self.game._load_word_pool()
                banned = db.load_banned_words()
                reservation = db.reserve_word_for_tenant(self.tenant_id, self.game.word_pool, banned,
                    game_type="tres", game_id=game_id or int(getattr(self.tres, "round_id", 0) or 0) + 1)
                self.game.played_words = set(reservation["played_words"])
                self._word_draw_reservation = {k: v for k, v in reservation.items() if k != "word"}
                if reservation["filter_fallback"]:
                    self._log_event("notice", "warning", "word_draw.filters.fallback",
                        "Os filtros não tinham palavras ativas; foi usado o catálogo ativo.", game="tres",
                        game_id=str(game_id or getattr(self.tres, "round_id", 0) + 1), trace_id=trace_id,
                        code="WORD_FILTERS_NO_MATCH", details={"cycle": reservation["cycle_id"],
                        "eligible_count": reservation["eligible_count"]})
                self._log_event("diagnostic", "debug", "word_draw.reserved",
                    "Palavra reservada para a rodada.", game="tres",
                    game_id=str(game_id or getattr(self.tres, "round_id", 0) + 1), trace_id=trace_id,
                    details={"cycle": reservation["cycle_id"], "eligible_count": reservation["eligible_count"],
                    "cycle_started": reservation["cycle_started"]})
                return reservation["word"]
            except Exception:
                return ""
        if not self.game.word_pool:
            return ""
        try:
            banned = db.load_banned_words()
        except Exception:
            banned = getattr(self.game, "banned_words", set()) or set()
        disponiveis = [w for w in self.game.word_pool
                       if strip_accents(w) not in self.game.played_words and strip_accents(w) not in banned]
        if not disponiveis:
            self.game.played_words.clear()
            disponiveis = [w for w in self.game.word_pool if strip_accents(w) not in banned]
        if not disponiveis:
            disponiveis = self.game.word_pool[:]
        import random as _r
        return _r.choice(disponiveis)

    def _mark_tres_played(self, palavra: str, game_id=None):
        """Registra a palavra usada no 3 Pontinhos como já jogada e persiste."""
        if not palavra:
            return
        try:
            if self.tenant_id is not None:
                db.record_tenant_word_used(self.tenant_id, palavra, game_type="tres", game_id=game_id)
                self.game.played_words = set(db.load_tenant_history(self.tenant_id)["played_words"])
            else:
                self.game.played_words.add(strip_accents(palavra))
                self.game._save_history()
        except Exception:
            pass

    async def _tres_next_round(self, trace_id=None):
        """Provider do auto-reinício: sorteia nova palavra e gera novas dicas."""
        next_round_id = int(getattr(self.tres, "round_id", 0) or 0) + 1
        started_at = time.perf_counter()
        self._log_event("diagnostic", "debug", "tres.round.preparation_started",
                        "[3 Dicas] Preparação da próxima rodada iniciada.", game="tres",
                        game_id=str(next_round_id), trace_id=trace_id,
                        details={"source": "auto_round"})
        palavra = self._pick_tres_word(trace_id=trace_id, game_id=next_round_id)
        if not palavra:
            self._log_event("notice", "warning", "tres.round.preparation_rejected",
                            "[3 Dicas] Não há palavra disponível para a próxima rodada.", game="tres",
                            game_id=str(next_round_id), trace_id=trace_id,
                            code="TRES_WORD_UNAVAILABLE")
            return None, None
        self._mark_tres_played(palavra, game_id=next_round_id)
        def log_generation(event, details):
            fallback = event.endswith("fallback")
            self._log_event(
                "notice" if fallback else "diagnostic",
                "warning" if fallback else "debug",
                "tres." + event,
                "[3 Dicas] Dicas geradas pelo fallback." if fallback else "[3 Dicas] Dicas geradas.",
                game="tres", game_id=str(next_round_id), trace_id=trace_id,
                duration_ms=details.get("duration_ms"),
                details={**details, "word_length": len(palavra), "source": "auto_round"},
            )
        service_mod = sys.modules.get("service")
        generate_tres_dicas_fn = getattr(service_mod, "generate_tres_dicas", _default_generate_tres_dicas)
        dicas = await generate_tres_dicas_fn(palavra, log_cb=log_generation, tenant_id=self.tenant_id)
        if not dicas or len(dicas) < 3:
            received_clue_count = len(dicas or [])
            dicas = [f"Palavra com {len(palavra)} letras", "É uma palavra comum", "Última dica!"]
            self._log_event("notice", "warning", "tres.round.clues_replaced",
                            "[3 Dicas] Conjunto de dicas incompleto; aplicado fallback simples.", game="tres",
                            game_id=str(next_round_id), trace_id=trace_id,
                            code="TRES_CLUES_INCOMPLETE", duration_ms=round((time.perf_counter() - started_at) * 1000),
                            details={"received_clue_count": received_clue_count, "word_length": len(palavra)})
        return palavra, dicas
