"""Command dispatch mixin for GameSession."""
import sys
import time

import db
from service_common import emit as _default_emit
from openrouter_generators import generate_tres_dicas as _default_generate_tres_dicas


def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)


def _generate_tres_dicas(*args, **kwargs):
    service_mod = sys.modules.get("service")
    generator = getattr(service_mod, "generate_tres_dicas", _default_generate_tres_dicas)
    return generator(*args, **kwargs)


class SessionCommandDispatchMixin:
    async def _dispatch_command(self, cmd):
        c = cmd.get("cmd")
        if c == "new_game":
            trace_id = str(cmd.get("trace_id") or "") or None
            self._palavra_debug(
                "start.command_received",
                source="panel",
                trace_id=trace_id,
                game_id=getattr(self.game, "game_id", None),
                game_status="running" if self.game.secret_word and not self.game.finished else ("finished" if self.game.finished else "idle"),
                guess_count=len(self.game.guesses or []),
                room_id=self.current_room_id or self._live_room_id() or None,
            )
            self._stop_other_chat_games()
            await self.start_game(
                hint_gifts=cmd.get("hint_gifts"),
                riddle_gifts=cmd.get("riddle_gifts"),
                size_gift=cmd.get("size_gift") or "",
                letter_gift=cmd.get("letter_gift") or "",
                source="panel",
                trace_id=trace_id,
            )
        elif c == "end_game":
            await self.end_game(cause="panel", trace_id=cmd.get("trace_id"))
        elif c == "manual_hint":
            trace_id = cmd.get("trace_id")
            self._palavra_debug("hint.command_received", source="panel", game_id=getattr(self.game, "game_id", None), trace_id=trace_id)
            await self.manual_hint(trace_id=trace_id)
        elif c == "manual_riddle":
            trace_id = cmd.get("trace_id")
            self._palavra_debug("riddle.command_received", source="panel", game_id=getattr(self.game, "game_id", None), trace_id=trace_id)
            await self.manual_riddle(trace_id=trace_id)
        elif c == "caca_start":
            await self.end_game(cause="switch_to_caca")
            self._stop_other_chat_games(keep="caca")
            self.caca.start(word_pool=self.game.word_pool, count=int(cmd.get("count") or 10))
            _emit(self.tenant_id, "game", {"type": "caca_state", **self._caca_state()})
            _emit(self.tenant_id, "log", f"[CacaPalavras] Grade gerada com {len(self.caca.words)} palavras")
        elif c == "caca_stop":
            self.caca.stop()
            _emit(self.tenant_id, "game", {"type": "caca_state", **self._caca_state()})
            _emit(self.tenant_id, "log", "[CacaPalavras] Jogo encerrado")
        elif c == "caca_reveal":
            w = self.caca.find_word(
                str(cmd.get("start") or ""),
                str(cmd.get("end") or ""),
                finder="streamer",
                nickname="Streamer",
                avatar="",
            )
            if w:
                self._emit_caca_found(w)
        elif c in ("corda_start", "corda_new_match"):
            self.corda.start(cmd.get("config") or {})
            _emit(self.tenant_id, "log", "[CORDA] Nova partida iniciada")
        elif c == "corda_stop":
            self.corda.stop()
            _emit(self.tenant_id, "log", "[CORDA] Jogo parado")
        elif c == "corda_target":
            self.corda.update_target(cmd.get("tap_target"))
        elif c == "corda_test":
            self.corda.add_force(cmd.get("side"), cmd.get("force", 25), "test", "streamer")
        elif c == "duelo_start":
            self._cancel_duelo_match_restart()
            self._cancel_duelo_timed_tasks()
            self.duelo.start(gifts=cmd.get("gifts"), settings=cmd.get("settings"))
            _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
            if self.duelo._is_timed():
                self._start_duelo_timer()
            _emit(self.tenant_id, "log", f"[Duelo] Área ativa (modo {self.duelo.mode}{'/' + str(self.duelo.settings.get('game_mode')) if self.duelo._is_timed() else ''}, presentes {len(self.duelo.gifts)})")
        elif c == "duelo_stop":
            self._cancel_duelo_match_restart()
            self._cancel_duelo_timed_tasks()
            self.duelo.stop()
            if self._duelo_reset_task:
                self._duelo_reset_task.cancel()
                self._duelo_reset_task = None
            _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
            _emit(self.tenant_id, "log", "[Duelo] Área parada")
        elif c == "duelo_config":
            self.duelo.set_config(gifts=cmd.get("gifts"), settings=cmd.get("settings"))
            _emit(self.tenant_id, "log", f"[Duelo] Config de presentes atualizada ({len(self.duelo.gifts)})")
            if self.duelo.active:
                if self.duelo._is_timed() and self.duelo.roundActive and self._duelo_timer_task is None:
                    # Garante o cronômetro ao trocar para o modo Tempo com a área já ativa.
                    if self.duelo.time_remaining <= 0 and not self.duelo.winner and not self.duelo.final:
                        self.duelo._reset_timed_clock()
                    self._start_duelo_timer()
                if self._duelo_reset_task is not None and self.duelo.winner and not self.duelo.roundActive and not self.duelo.final:
                    # Delay alterado durante o resultado: reagenda a próxima batalha com o novo tempo.
                    self._schedule_duelo_reset(max(2, int(self.duelo.settings.get("reset_delay_s", 6) or 6)))
                _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
        elif c == "duelo_reset_round":
            self._cancel_duelo_match_restart()
            if self._duelo_reset_task:
                self._duelo_reset_task.cancel()
                self._duelo_reset_task = None
            self.duelo.reset_round()
            _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
            _emit(self.tenant_id, "log", f"[Duelo] Rodada reiniciada (hp {self.duelo.hp['flavio']}/{self.duelo.settings.get('hp_max')}, escudo {self.duelo.shield['flavio']}/{self.duelo.settings.get('shield_max')})")
        elif c == "duelo_new_match":
            self._cancel_duelo_match_restart()
            self._cancel_duelo_timed_tasks()
            if self._duelo_reset_task:
                self._duelo_reset_task.cancel()
                self._duelo_reset_task = None
            self.duelo.reset_match()
            _emit(self.tenant_id, "game", {"type": "duelo_state", **self.duelo.state()})
            if self.duelo._is_timed():
                self._start_duelo_timer()
            _emit(self.tenant_id, "log", "[Duelo] Nova disputa iniciada (votos/debates zerados)")
        elif c == "tres_start":
            palavra = str(cmd.get("palavra") or "").strip()
            dicas = cmd.get("dicas") or []
            trace_id = str(cmd.get("trace_id") or "") or None
            next_round_id = int(getattr(self.tres, "round_id", 0) or 0) + 1
            preparation_started = time.perf_counter()
            self._log_event("game", "info", "tres.start.command_received",
                            "[3 Dicas] Solicitação de início recebida.", game="tres",
                            game_id=str(next_round_id), trace_id=trace_id,
                            details={"custom_word_supplied": bool(palavra), "custom_clues_supplied": len(dicas) >= 3})
            if not palavra:
                palavra = self._pick_tres_word(trace_id=trace_id, game_id=next_round_id)
            if not palavra:
                self._log_event("notice", "warning", "tres.start.rejected",
                                "[3 Dicas] Não há palavra disponível para iniciar a rodada.", game="tres",
                                game_id=str(next_round_id), trace_id=trace_id,
                                code="TRES_WORD_UNAVAILABLE")
                return True
            try:
                self._mark_tres_played(palavra, game_id=next_round_id)
                if not dicas or len(dicas) < 3:
                    def log_generation(event, details):
                        fallback = event.endswith("fallback")
                        self._log_event(
                            "notice" if fallback else "diagnostic",
                            "warning" if fallback else "debug",
                            "tres." + event,
                            "[3 Dicas] Dicas geradas com fallback." if fallback else "[3 Dicas] Dicas geradas.",
                            game="tres", game_id=str(next_round_id), trace_id=trace_id,
                            duration_ms=details.get("duration_ms"),
                            details={**details, "word_length": len(palavra)},
                        )
                    dicas = await _generate_tres_dicas(palavra, log_cb=log_generation, tenant_id=self.tenant_id)
                await self.end_game(cause="switch_to_tres")
                self._stop_other_chat_games(keep="tres")
                self.tres.start(palavra, dicas, trace_id=trace_id)
                self._log_event("game", "info", "tres.start.accepted",
                                "[3 Dicas] Rodada preparada e iniciada.", game="tres",
                                game_id=str(self.tres.round_id), trace_id=trace_id,
                                duration_ms=round((time.perf_counter() - preparation_started) * 1000),
                                details={"word_length": len(palavra), "clue_count": len(dicas[:3])})
                _emit(self.tenant_id, "game", {"type": "tres_weekly", "weekly": db.get_tres_weekly(self.tenant_id, 10)})
            except Exception as exc:
                self._log_event("error", "error", "tres.start.failed",
                                "[3 Dicas] Não foi possível iniciar a rodada.", game="tres",
                                game_id=str(next_round_id), trace_id=trace_id,
                                code="TRES_START_FAILED",
                                duration_ms=round((time.perf_counter() - preparation_started) * 1000),
                                details={"error_type": type(exc).__name__})
        elif c == "tres_stop":
            self.tres.trace_id = str(cmd.get("trace_id") or self.tres.trace_id or "") or None
            self.tres.stop()
            _emit(self.tenant_id, "game", {"type": "tres_state", **self.tres.state(public=False)})
        elif c == "tres_pause":
            self.tres.trace_id = str(cmd.get("trace_id") or self.tres.trace_id or "") or None
            self.tres.pause()
            _emit(self.tenant_id, "game", {"type": "tres_state", **self.tres.state(public=False)})
        elif c == "tres_resume":
            self.tres.trace_id = str(cmd.get("trace_id") or self.tres.trace_id or "") or None
            self.tres.resume()
            _emit(self.tenant_id, "game", {"type": "tres_state", **self.tres.state(public=False)})
        elif c == "tres_reset":
            self.tres.reset(trace_id=cmd.get("trace_id"))
            _emit(self.tenant_id, "game", {"type": "tres_state", **self.tres.state(public=False)})
        elif c == "tres_config":
            self.tres.set_gift_config(cmd.get("config") or {})
            self._log_event("game", "info", "tres.config.updated",
                            "[3 Dicas] Configuração da rodada atualizada.", game="tres",
                            game_id=str(self.tres.round_id) if self.tres.round_id else None,
                            trace_id=cmd.get("trace_id"),
                            details={
                                "size_gift_configured": bool(self.tres.gift_config.get("size")),
                                "letter_gift_configured": bool(self.tres.gift_config.get("letter")),
                                "ticket_configured": bool(self.tres.gift_config.get("ticket")),
                                "stage_times": list(self.tres.stage_times.values()),
                                "stage_points": list(self.tres.stage_points.values()),
                            })
        elif c == "vpet_start":
            await self.end_game(cause="switch_to_vpet")
            self._stop_other_chat_games(keep="vpet")
            self.vpet.start()
            _emit(self.tenant_id, "game", {"type": "vpet_state", **self.vpet.public_state()})
        elif c == "vpet_stop":
            self.vpet.stop()
            _emit(self.tenant_id, "game", {"type": "vpet_state", **self.vpet.public_state()})
            _emit(self.tenant_id, "log", "[Bichinho] Mascote desativado")
        elif c == "vpet_battle_start":
            ok = self.vpet.start_battle(force=True)
            _emit(self.tenant_id, "log", "[Bichinho] Boss forçado invocado!" if ok else "[Bichinho] Não foi possível invocar o boss")
        elif c == "vpet_assistant_mode":
            self.vpet.set_assistant_mode(bool(cmd.get("enabled")))
            _emit(self.tenant_id, "game", {"type": "vpet_state", **self.vpet.public_state()})
        elif c == "stop":
            return False
