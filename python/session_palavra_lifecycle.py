"""Palavra Secreta game lifecycle and reward mixin for GameSession."""
import asyncio
import json
import math
import random
import sys
import time
import uuid

from service_common import emit as _default_emit, get_rank_color
from openrouter_generators import generate_openrouter_riddle as _default_generate_openrouter_riddle


def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)


def _generate_openrouter_riddle(*args, **kwargs):
    service_mod = sys.modules.get("service")
    generator = getattr(service_mod, "generate_openrouter_riddle", _default_generate_openrouter_riddle)
    return generator(*args, **kwargs)


class SessionPalavraLifecycleMixin:
    async def start_game(self, hint_gifts=None, riddle_gifts=None, size_gift=None, letter_gift=None, source="command", trace_id=None):
        previous_active = bool(self.game.secret_word and not self.game.finished)
        previous_game_id = getattr(self.game, "game_id", None)
        previous_guesses = len(getattr(self.game, "guesses", []) or [])
        started_at = time.perf_counter()
        self._palavra_debug(
            "start.begin",
            source=source,
            trace_id=trace_id,
            previous_game_id=previous_game_id,
            previous_status="running" if previous_active else ("finished" if getattr(self.game, "finished", False) else "idle"),
            previous_guess_count=previous_guesses,
            room_id=self.current_room_id or self._live_room_id() or None,
            hint_gifts=len(hint_gifts or []),
            riddle_gifts=len(riddle_gifts or []),
        )
        try:
            self.game.start_new_game(hint_gifts=hint_gifts, riddle_gifts=riddle_gifts, size_gift=size_gift, letter_gift=letter_gift, build_pool=False)
        except ValueError as exc:
            code = "PALAVRA_NO_ELIGIBLE_WORDS" if str(exc) == "NO_ELIGIBLE_WORDS" else "PALAVRA_DRAW_FAILED"
            self._log_event("notice", "warning", "palavra.start.rejected",
                "Não há palavras elegíveis para iniciar a partida.", game="palavra",
                trace_id=trace_id, code=code)
            return
        reservation = getattr(self.game, "_word_reservation", {}) or {}
        if reservation.get("filter_fallback"):
            self._log_event("notice", "warning", "word_draw.filters.fallback",
                "Os filtros não tinham palavras ativas; foi usado o catálogo ativo.", game="palavra",
                game_id=self.game.game_id, trace_id=trace_id, code="WORD_FILTERS_NO_MATCH",
                details={"cycle": reservation.get("cycle_id"), "eligible_count": reservation.get("eligible_count")})
        self._log_event("diagnostic", "debug", "word_draw.reserved",
            "Palavra reservada para a partida.", game="palavra", game_id=self.game.game_id,
            trace_id=trace_id, details={"cycle": reservation.get("cycle_id"),
            "eligible_count": reservation.get("eligible_count"), "cycle_started": reservation.get("cycle_started")})
        # Meta de tap: zera a cada partida e aplica o valor configurado
        self.tap_meta_current = 0
        self.tap_meta_total = int(self.settings.get("tap_meta", 1000) or 1000)
        self.tap_meta_ready = False
        self._tap_meta_cooldown_until = 0
        self._tap_meta_x2 = False
        # Índice de proximidade: normalmente instantâneo (cache), mas a 1ª vez de uma
        # palavra nunca vista calcula similaridade do pool (~10-16s). Roda em thread
        # para NÃO travar a live; o jogo só é liberado quando o ranking fica pronto.
        self._preparing = True
        self._log_event("game", "info", "palavra.start.preparation_started",
                        "[Palavra] Preparando nova partida.", game="palavra",
                        game_id=self.game.game_id, trace_id=trace_id)
        _emit(self.tenant_id, "game", {"type": "game_preparing"})
        pool_error_type = None
        try:
            await asyncio.to_thread(self.game._build_hint_pool)
        except Exception as exc:
            pool_error_type = type(exc).__name__
        self.game._pool_ready = bool(self.game.all_scored and self.game.hint_pool)
        self._palavra_debug(
            "start.pool_ready",
            game_id=self.game.game_id,
            trace_id=trace_id,
            pool_ready=self.game._pool_ready,
            scored_words=len(self.game.all_scored or []),
            hint_pool_size=len(self.game.hint_pool or []),
            elapsed_ms=round((time.perf_counter() - started_at) * 1000),
        )
        if not self.game._pool_ready:
            self._log_event("error", "error", "palavra.start.pool_fallback",
                            "[Palavra] Índice de proximidade indisponível; palpites e charadas serão pausados.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_POOL_UNAVAILABLE",
                            details={"error_type": pool_error_type} if pool_error_type else {"reason": "empty_index"})
        self._preparing = False
        active_gift = self.game.get_active_gift()
        _emit(self.tenant_id, "log", {"text": "[Jogo] Partida preparada.", "category": "game",
                                       "level": "info", "game": "palavra", "event": "palavra.game.prepared",
                                       "source": "python", "game_id": self.game.game_id,
                                       "trace_id": trace_id,
                                       "details": {"hint_gift_count": len(self.game.hint_gifts or []),
                                                   "riddle_gift_count": len(self.game.riddle_gifts or [])}})
        prefix = self._command_prefix()
        self._log_event("game", "info", "palavra.start.configuration_loaded",
                        "[Palavra] Configuração da partida aplicada.", game="palavra",
                        game_id=self.game.game_id, trace_id=trace_id,
                        details={"prefix_required": bool(prefix), "hint_gift_count": len(self.game.hint_gifts or []),
                                 "riddle_gift_count": len(self.game.riddle_gifts or []),
                                 "size_gift_configured": bool(self.game.size_gift),
                                 "letter_gift_configured": bool(self.game.letter_gift)})
        _emit(self.tenant_id, "panel_word", self.game.secret_word)
        pub_tap = self._tap_meta_public()
        _emit(self.tenant_id, "game", {
            "type": "game_start",
            "game_id": self.game.game_id,
            "secret_length": len(self.game.secret_word) if (self.game.size_revealed or not self.game.size_gift) else 0,
            "hint_gifts": self.game.hint_gifts,
            "riddle_gifts": self.game.riddle_gifts,
            "size_gift": self.game.size_gift,
            "size_revealed": self.game.size_revealed,
            "letter_gift": self.game.letter_gift,
            "first_letter_revealed": self.game.first_letter_revealed,
            "first_letter": self.game.secret_word[0] if (self.game.first_letter_revealed and self.game.secret_word) else "",
            "active_gift": active_gift,
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
            "tap_meta_current": pub_tap["tap_meta_current"],
            "tap_meta_total": pub_tap["tap_meta_total"],
            "tap_meta_ready": pub_tap["tap_meta_ready"],
            "tap_meta_multiplier": pub_tap["tap_meta_multiplier"],
        })
        # Garante que os clientes recebam o estado zerado da meta imediatamente
        _emit(self.tenant_id, "game", {
            "type": "likes_ranking",
            "ranking": self.build_likes_ranking(5),
            "ranking_all": self.build_likes_ranking(10),
            "tap_meta_current": pub_tap["tap_meta_current"],
            "tap_meta_total": pub_tap["tap_meta_total"],
            "tap_meta_ready": pub_tap["tap_meta_ready"],
            "tap_meta_multiplier": pub_tap["tap_meta_multiplier"],
        })
        checkpoint = self._game_recovery_checkpoint()
        if checkpoint and checkpoint["room_id"]:
            _emit(self.tenant_id, "game", {"type": "game_recovery_checkpoint", "checkpoint": checkpoint})
            self._last_game_recovery_signature = json.dumps(checkpoint, ensure_ascii=False, sort_keys=True)
        self._palavra_debug(
            "start.game_started",
            game_id=self.game.game_id,
            trace_id=trace_id,
            status="running",
            active_gift=active_gift,
            hint_gifts=len(self.game.hint_gifts or []),
            riddle_gifts=len(self.game.riddle_gifts or []),
            secret_length=len(self.game.secret_word or ""),
        )

    async def _dispatch_reward(self, user, nickname, avatar, gift, target_rank, choice=None, allow_riddle=True, source="roleta", trace_id=None):
        """Revela 1 palavra (dica) OU gera 1 charada, seguindo a porcentagem dica/charada.

        Reutilizado pela roleta de presentes e pela meta de tap.
        """
        if not self.game.secret_word or self.game.finished:
            return
        if self._preparing:
            self._throttled_log("reward_preparing", "[Palavra] Presente aguardando preparação da partida…", game="palavra", level="warn", secs=3.0)
            return
        if not getattr(self.game, "_pool_ready", False):
            self._throttled_log("palavra_pool_unavailable",
                                "[Palavra] Dica ou charada do presente indisponível: índice de proximidade não preparado.",
                                game="palavra", level="warn", secs=10.0,
                                event="palavra.reward.pool_unavailable",
                                trace_id=trace_id, details={"code": "PALAVRA_POOL_UNAVAILABLE"})
            return
        if choice is None:
            pct_dica = int(self.settings.get("pct_dica", 70))
            pct_charada = int(self.settings.get("pct_charada", 30))
            if self.game.current_riddle_stage >= 3:
                choice = "hint"
            else:
                import random
                choice = random.choices(["hint", "riddle"], weights=[pct_dica, pct_charada], k=1)[0]

        protect = self.game._hint_protected()
        self._palavra_debug("reward.begin", source=source, game_id=self.game.game_id,
                            trace_id=trace_id,
                            choice=choice, target_rank=target_rank,
                            allow_riddle=bool(allow_riddle),
                            riddle_stage=self.game.current_riddle_stage,
                            guess_count=len(self.game.guesses or []),
                            gift_present=bool(gift))

        if choice == "riddle" and allow_riddle:
            riddle_res = self.game.process_riddle_gift(user, gift, force=True)
            if riddle_res:
                stage = riddle_res["stage"]
                cluster_words = self.game.hint_cluster(target_rank)
                riddle_trace_id = str(trace_id or uuid.uuid4().hex)
                riddle_tts_config = self._tts_config_snapshot()
                generation_started = time.perf_counter()
                self._palavra_debug("riddle.generation_started", source=source,
                                    game_id=self.game.game_id, stage=stage,
                                    trace_id=riddle_trace_id,
                                    target_rank=target_rank, clue_count=len(cluster_words))

                _emit(self.tenant_id, "game", {
                    "type": "roulette_drop",
                    "reward_type": "riddle_started",
                    "stage": stage,
                    "user": user,
                    "nickname": nickname,
                    "avatar": avatar,
                    "gift": gift,
                    "active_gift": self.game.get_active_gift(),
                    "tension_score": getattr(self.game, "tension_score", 0),
                    "is_final_boss": getattr(self.game, "is_final_boss", False),
                })
                _emit(self.tenant_id, "log", {"text": f"[{source}] Gerando charada do estágio {stage}.",
                                              "category": "game", "level": "info", "game": "palavra",
                                              "event": "palavra.riddle.generation_started", "source": "python",
                                              "trace_id": riddle_trace_id,
                                              "game_id": self.game.game_id,
                                              "details": {"stage": stage, "clue_candidate_count": len(cluster_words)}})

                try:
                    riddle_text = await _generate_openrouter_riddle(self.game.secret_word, cluster_words, tenant_id=self.tenant_id)
                except Exception as exc:
                    self._palavra_debug("riddle.generation_failed", source=source,
                                        game_id=self.game.game_id, stage=stage,
                                        trace_id=riddle_trace_id,
                                        error_type=type(exc).__name__,
                                        generation_ms=round((time.perf_counter() - generation_started) * 1000))
                    self._log_event("error", "error", "palavra.riddle.generation_failed",
                                    "[Palavra] Não foi possível gerar a charada.", game="palavra",
                                    game_id=self.game.game_id, code="PALAVRA_RIDDLE_GENERATION_FAILED",
                                    duration_ms=round((time.perf_counter() - generation_started) * 1000),
                                    details={"stage": stage, "error_type": type(exc).__name__})
                    return
                asyncio.create_task(self._narrate_riddle_async(
                    stage, riddle_text, trace_id=riddle_trace_id, tts_config=riddle_tts_config
                ))
                self._palavra_debug("riddle.generated", source=source,
                                    game_id=self.game.game_id, stage=stage,
                                    trace_id=riddle_trace_id,
                                    text_length=len(riddle_text or ""),
                                    generation_ms=round((time.perf_counter() - generation_started) * 1000))

                _emit(self.tenant_id, "game", {
                    "type": "roulette_drop",
                    "reward_type": "riddle_ready",
                    "stage": stage,
                    "user": user,
                    "nickname": nickname,
                    "avatar": avatar,
                    "gift": gift,
                    "text": riddle_text,
                    "audio_url": None,
                    "words": cluster_words,
                    "active_gift": self.game.get_active_gift(),
                    "tension_score": getattr(self.game, "tension_score", 0),
                    "is_final_boss": getattr(self.game, "is_final_boss", False),
                })
                _emit(self.tenant_id, "log", f"[{source}] Charada do estágio {stage} liberada.")
                self._palavra_debug("riddle.ready_sent", source=source,
                                    game_id=self.game.game_id, stage=stage,
                                    trace_id=riddle_trace_id,
                                    text_length=len(riddle_text or ""))
                return

        # choice == "hint" (ou charada convertida em dica pelo limite de 1 por combo)
        picked = self.game.pick_hint_word(target_rank)
        if picked is None:
            self._palavra_debug("hint.ignored", source=source, reason="no_eligible_hint",
                                game_id=self.game.game_id, target_rank=target_rank,
                                protected=bool(protect), guess_count=len(self.game.guesses or []),
                                trace_id=trace_id)
            if protect:
                _emit(self.tenant_id, "log", f"[{source}] Sem dica válida na zona protegida (não pode revelar rank 1-2 nem piorar o melhor rank)")
            else:
                _emit(self.tenant_id, "log", f"[{source}] Sem novas dicas no pool")
            return

        best_word, hint_rank = picked
        previous_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        self.game.hints_given.append(best_word)

        entry = {"user": user, "word": best_word, "rank": hint_rank, "is_hint": True, "gift": gift}
        if nickname:
            entry["nickname"] = nickname
        if avatar:
            entry["avatar"] = avatar
        self.game.guesses.append(entry)
        self.game.guesses.sort(key=lambda x: x["rank"])

        _emit(self.tenant_id, "game", {
            "type": "roulette_drop",
            "reward_type": "hint",
            "user": user,
            "nickname": nickname,
            "avatar": avatar,
            "gift": gift,
            "hint_word": best_word,
            "hint_rank": hint_rank,
            "color": get_rank_color(hint_rank),
            "active_gift": self.game.get_active_gift(),
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
        })
        _emit(self.tenant_id, "log", f"[{source}] Dica revelada (#{hint_rank}).")
        current_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        self._palavra_debug("hint.revealed", source=source, game_id=self.game.game_id,
                            rank=hint_rank, target_rank=target_rank,
                            trace_id=trace_id,
                            previous_best_rank=previous_best_rank, current_best_rank=current_best_rank,
                            guess_count=len(self.game.guesses), protected=bool(protect))
        self._emit_interaction("hint", user, nickname, avatar, value=int(hint_rank),
                               meta={"word": best_word, "rank": int(hint_rank), "source": source})

    async def end_game(self, cause="manual", trace_id=None):
        if not self.game.secret_word or self.game.finished:
            self._palavra_debug("end.noop", cause=cause, game_id=getattr(self.game, "game_id", None),
                                finished=bool(getattr(self.game, "finished", False)), trace_id=trace_id)
            return
        self._palavra_debug("end.begin", cause=cause, game_id=self.game.game_id,
                            guess_count=len(self.game.guesses or []),
                            room_id=self.current_room_id or self._live_room_id() or None,
                            trace_id=trace_id)
        payload = self.game.finalize_game(room_id=self._live_room_id())
        if payload:
            _emit(self.tenant_id, "game", payload)
            self._palavra_debug("end.finished", cause=cause, game_id=self.game.game_id,
                                winner=payload.get("winner"), guess_count=len(self.game.guesses or []),
                                trace_id=trace_id)
            self._log_event("game", "info", "palavra.game.finished",
                            "[Palavra] Partida encerrada.", game="palavra", game_id=self.game.game_id,
                            trace_id=trace_id, details={"cause": cause, "winner": payload.get("winner"),
                                                        "guess_count": len(self.game.guesses or [])})

    def _stop_other_chat_games(self, keep=None):
        """Garante captura única de chat: desativa os demais jogos de captura (3 Dicas/Bichinho/Caça)."""
        for name in ("tres", "vpet", "caca"):
            if name == keep:
                continue
            eng = getattr(self, name, None)
            if eng and getattr(eng, "active", False):
                try:
                    eng.stop()
                except Exception:
                    pass
                self._throttled_log("stop_" + name, f"[Jogo] {name} encerrado para manter a captura exclusiva.", game=name, level="info")

    def _schedule_auto_next_game(self):
        """Agenda o auto-início da próxima partida da Palavra Secreta (se habilitado)."""
        if not self.settings.get("auto_round"):
            return
        pause = int(self.settings.get("auto_round_pause", 20) or 20)
        _emit(self.tenant_id, "log", f"[Jogo] Próxima partida em {pause}s (auto-rodada)...")
        loop = asyncio.get_running_loop()
        loop.create_task(self._auto_start_next(pause))

    async def _auto_start_next(self, pause):
        try:
            await asyncio.sleep(pause)
            if not self.settings.get("auto_round"):
                return
            await self.start_game(
                hint_gifts=self.game.hint_gifts,
                riddle_gifts=self.game.riddle_gifts,
                size_gift=self.game.size_gift,
                letter_gift=self.game.letter_gift,
                source="auto_round",
            )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            self._log_event("error", "error", "palavra.auto_round.failed",
                            "[Palavra] Não foi possível iniciar a próxima rodada automática.", game="palavra",
                            code="PALAVRA_AUTO_ROUND_FAILED", details={"error_type": type(e).__name__})

    async def manual_hint(self, trace_id=None):
        if not self.game.secret_word or self.game.finished:
            self._palavra_debug("hint.ignored", source="manual", reason="no_active_game",
                                game_id=getattr(self.game, "game_id", None), finished=bool(self.game.finished),
                                trace_id=trace_id)
            self._log_event("notice", "warning", "palavra.hint.rejected", "[Palavra] Não há partida ativa para dar uma dica.",
                            game="palavra", game_id=getattr(self.game, "game_id", None), trace_id=trace_id,
                            code="PALAVRA_NO_ACTIVE_GAME")
            return
        if self._preparing:
            self._palavra_debug("hint.ignored", source="manual", reason="game_preparing",
                                game_id=self.game.game_id, trace_id=trace_id)
            self._log_event("notice", "warning", "palavra.hint.rejected", "[Palavra] A partida ainda está sendo preparada.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_GAME_PREPARING")
            return
        if not getattr(self.game, "_pool_ready", False):
            self._log_event("notice", "warning", "palavra.hint.rejected",
                            "[Palavra] Dica indisponível porque o índice não foi preparado. Inicie uma nova partida.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_POOL_UNAVAILABLE")
            return
        best_rank = 1000
        if self.game.guesses:
            best_rank = min(g["rank"] for g in self.game.guesses)
        import math
        target_rank = best_rank - max(1, math.floor(best_rank * 0.1))
        picked = self.game.pick_hint_word(target_rank)
        if picked is None:
            self._palavra_debug("hint.ignored", source="manual", reason="no_eligible_hint",
                                game_id=self.game.game_id, target_rank=target_rank,
                                protected=bool(self.game._hint_protected()), trace_id=trace_id)
            if self.game._hint_protected():
                reason = "protected_zone"
            else:
                reason = "no_hint_available"
            self._log_event("notice", "warning", "palavra.hint.rejected", "[Palavra] Nenhuma dica elegível neste momento.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_HINT_UNAVAILABLE", details={"reason": reason, "target_rank": target_rank})
            return
        best_word, hint_rank = picked
        previous_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        self.game.hints_given.append(best_word)
        entry = {"user": "streamer", "word": best_word, "rank": hint_rank, "is_hint": True}
        self.game.guesses.append(entry)
        self.game.guesses.sort(key=lambda x: x["rank"])
        _emit(self.tenant_id, "game", {
            "type": "roulette_drop",
            "reward_type": "hint",
            "user": "streamer",
            "nickname": "Streamer",
            "avatar": "",
            "gift": None,
            "hint_word": best_word,
            "hint_rank": hint_rank,
            "color": get_rank_color(hint_rank),
            "active_gift": self.game.get_active_gift(),
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
        })
        self._log_event("game", "info", "palavra.hint.revealed", f"[Palavra] Dica revelada (#{hint_rank}).",
                        game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                        details={"rank": hint_rank, "target_rank": target_rank})
        current_best_rank = min((int(g.get("rank", 1000)) for g in self.game.guesses), default=1000)
        self._palavra_debug("hint.revealed", source="manual", game_id=self.game.game_id,
                            rank=hint_rank, target_rank=target_rank,
                            previous_best_rank=previous_best_rank, current_best_rank=current_best_rank,
                            guess_count=len(self.game.guesses), protected=bool(self.game._hint_protected()),
                            trace_id=trace_id)

    async def manual_riddle(self, trace_id=None):
        if not self.game.secret_word or self.game.finished:
            self._palavra_debug("riddle.ignored", source="manual", reason="no_active_game",
                                game_id=getattr(self.game, "game_id", None), finished=bool(self.game.finished),
                                trace_id=trace_id)
            self._log_event("notice", "warning", "palavra.riddle.rejected", "[Palavra] Não há partida ativa para gerar charada.",
                            game="palavra", game_id=getattr(self.game, "game_id", None), trace_id=trace_id,
                            code="PALAVRA_NO_ACTIVE_GAME")
            return
        if self._preparing:
            self._palavra_debug("riddle.ignored", source="manual", reason="game_preparing",
                                game_id=self.game.game_id, trace_id=trace_id)
            self._log_event("notice", "warning", "palavra.riddle.rejected", "[Palavra] A partida ainda está sendo preparada.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_GAME_PREPARING")
            return
        if not getattr(self.game, "_pool_ready", False):
            self._log_event("notice", "warning", "palavra.riddle.rejected",
                            "[Palavra] Charada indisponível porque o índice não foi preparado. Inicie uma nova partida.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_POOL_UNAVAILABLE")
            return
        best_rank = 1000
        if self.game.guesses:
            best_rank = min(g["rank"] for g in self.game.guesses)
        import math
        target_rank = best_rank - max(1, math.floor(best_rank * 0.1))
        trace_id = str(trace_id or uuid.uuid4().hex)
        riddle_tts_config = self._tts_config_snapshot()
        generation_started = time.perf_counter()
        riddle_res = self.game.process_riddle_gift("streamer", None, force=True)
        if not riddle_res:
            self._palavra_debug("riddle.ignored", source="manual", reason="stage_unavailable",
                                game_id=self.game.game_id, current_stage=self.game.current_riddle_stage,
                                trace_id=trace_id)
            self._log_event("notice", "warning", "palavra.riddle.rejected", "[Palavra] Não há etapa de charada disponível.",
                            game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_RIDDLE_STAGE_UNAVAILABLE",
                            details={"current_stage": self.game.current_riddle_stage})
            return
        stage = riddle_res["stage"]
        cluster_words = self.game.hint_cluster(target_rank)
        self._palavra_debug("riddle.generation_started", source="manual", game_id=self.game.game_id,
                            stage=stage, target_rank=target_rank, clue_count=len(cluster_words), trace_id=trace_id)
        _emit(self.tenant_id, "game", {
            "type": "roulette_drop",
            "reward_type": "riddle_started",
            "stage": stage,
            "user": "streamer",
            "nickname": "Streamer",
            "avatar": "",
            "gift": None,
            "active_gift": self.game.get_active_gift(),
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
        })
        self._log_event("game", "info", "palavra.riddle.generation_started",
                        f"[Palavra] Geração de charada do estágio {stage} iniciada.", game="palavra",
                        game_id=self.game.game_id, trace_id=trace_id,
                        details={"stage": stage, "clue_candidate_count": len(cluster_words)})
        try:
            riddle_text = await _generate_openrouter_riddle(self.game.secret_word, cluster_words, tenant_id=self.tenant_id)
        except Exception as exc:
            self._palavra_debug("riddle.generation_failed", source="manual",
                                game_id=self.game.game_id, stage=stage,
                                trace_id=trace_id,
                                error_type=type(exc).__name__,
                                generation_ms=round((time.perf_counter() - generation_started) * 1000))
            self._log_event("error", "error", "palavra.riddle.generation_failed",
                            "[Palavra] Não foi possível gerar a charada.", game="palavra",
                            game_id=self.game.game_id, trace_id=trace_id,
                            code="PALAVRA_RIDDLE_GENERATION_FAILED",
                            duration_ms=round((time.perf_counter() - generation_started) * 1000),
                            details={"stage": stage, "error_type": type(exc).__name__})
            return
        asyncio.create_task(self._narrate_riddle_async(
            stage, riddle_text, trace_id=trace_id, tts_config=riddle_tts_config
        ))
        _emit(self.tenant_id, "game", {
            "type": "roulette_drop",
            "reward_type": "riddle_ready",
            "stage": stage,
            "user": "streamer",
            "nickname": "Streamer",
            "avatar": "",
            "gift": None,
            "text": riddle_text,
            "audio_url": None,
            "words": cluster_words,
            "active_gift": self.game.get_active_gift(),
            "tension_score": getattr(self.game, "tension_score", 0),
            "is_final_boss": getattr(self.game, "is_final_boss", False),
        })
        self._log_event("game", "info", "palavra.riddle.ready",
                        f"[Palavra] Charada do estágio {stage} liberada.", game="palavra",
                        game_id=self.game.game_id, trace_id=trace_id,
                        details={"stage": stage, "text_length": len(riddle_text or "")})
        self._palavra_debug("riddle.generated", source="manual", game_id=self.game.game_id,
                            stage=stage, text_length=len(riddle_text or ""),
                            generation_ms=round((time.perf_counter() - generation_started) * 1000), trace_id=trace_id)
        self._palavra_debug("riddle.ready_sent", source="manual", game_id=self.game.game_id,
                            stage=stage, text_length=len(riddle_text or ""), trace_id=trace_id)
