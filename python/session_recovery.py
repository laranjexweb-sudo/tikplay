"""Room lifecycle and active Word Secret recovery mixin."""
import asyncio
import json
import sys
import time

from service_common import emit as _default_emit, get_rank_color

def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)

class SessionRecoveryMixin:
    async def _on_live_start(self, room_id, force_new=False):
        self._ensure_room(room_id, force_new=force_new)
        await self._restore_pending_game_recovery(room_id)

    def _game_recovery_checkpoint(self):
        if not self.game.secret_word or self.game.finished or not self.game.game_id:
            return None
        return {
            "version": 1,
            "game_id": self.game.game_id,
            "room_id": str(self.current_room_id or self._live_room_id() or ""),
            "secret_word": self.game.secret_word,
            "guesses": [dict(g) for g in self.game.guesses[-500:]],
            "hints": list(self.game.hints_given[-100:]),
            "hint_gifts": list(self.game.hint_gifts or []),
            "riddle_gifts": list(self.game.riddle_gifts or []),
            "size_gift": str(self.game.size_gift or ""),
            "size_revealed": bool(self.game.size_revealed),
            "letter_gift": str(self.game.letter_gift or ""),
            "first_letter_revealed": bool(self.game.first_letter_revealed),
            "active_gift": self.game.get_active_gift(),
            "current_riddle_stage": int(getattr(self.game, "current_riddle_stage", 0) or 0),
            "tension_score": int(getattr(self.game, "tension_score", 0) or 0),
            "is_final_boss": bool(getattr(self.game, "is_final_boss", False)),
            "tap_meta_current": int(self.tap_meta_current or 0),
            "tap_meta_total": int(self.tap_meta_total or 1000),
            "tap_meta_ready": bool(self.tap_meta_ready),
            "tap_meta_x2": bool(self._tap_meta_x2),
        }

    async def _game_recovery_loop(self):
        try:
            while True:
                checkpoint = self._game_recovery_checkpoint()
                signature = json.dumps(checkpoint, ensure_ascii=False, sort_keys=True) if checkpoint and checkpoint["room_id"] else None
                if signature and signature != self._last_game_recovery_signature:
                    _emit(self.tenant_id, "game", {
                        "type": "game_recovery_checkpoint", "checkpoint": checkpoint,
                    })
                    self._last_game_recovery_signature = signature
                elif not signature and self._last_game_recovery_signature is not None:
                    _emit(self.tenant_id, "game", {"type": "game_recovery_cleared"})
                    self._last_game_recovery_signature = None
                await asyncio.sleep(1)
        except asyncio.CancelledError:
            return

    async def _restore_pending_game_recovery(self, room_id):
        checkpoint = self._pending_game_recovery
        if not checkpoint:
            return
        self._pending_game_recovery = None
        if (checkpoint.get("version") != 1 or
                not str(room_id or "").strip() or
                str(checkpoint.get("room_id") or "") != str(room_id).strip()):
            _emit(self.tenant_id, "game", {"type": "game_recovery_cleared", "reason": "room_mismatch"})
            self._log_event("diagnostic", "warning", "palavra.recovery.rejected",
                            "Recuperação da partida descartada porque a sala da live mudou.",
                            game="palavra", code="GAME_RECOVERY_ROOM_MISMATCH")
            return
        secret = str(checkpoint.get("secret_word") or "").strip()
        game_id = checkpoint.get("game_id")
        if not secret or not game_id or len(secret) > 80:
            _emit(self.tenant_id, "game", {"type": "game_recovery_cleared", "reason": "invalid_checkpoint"})
            self._log_event("diagnostic", "warning", "palavra.recovery.rejected",
                            "Recuperação da partida descartada por estado inválido.",
                            game="palavra", code="GAME_RECOVERY_INVALID")
            return

        self.game.secret_word = secret
        self.game.game_id = game_id
        self.game.guesses = [g for g in checkpoint.get("guesses", [])[-500:] if isinstance(g, dict)]
        self.game.hints_given = [str(h) for h in checkpoint.get("hints", [])[-100:] if isinstance(h, str)]
        self.game.hint_gifts = checkpoint.get("hint_gifts", []) if isinstance(checkpoint.get("hint_gifts"), list) else []
        self.game.riddle_gifts = checkpoint.get("riddle_gifts", []) if isinstance(checkpoint.get("riddle_gifts"), list) else []
        self.game.size_gift = str(checkpoint.get("size_gift") or "")
        self.game.size_revealed = bool(checkpoint.get("size_revealed"))
        self.game.letter_gift = str(checkpoint.get("letter_gift") or "")
        self.game.first_letter_revealed = bool(checkpoint.get("first_letter_revealed"))
        self.game.current_riddle_stage = int(checkpoint.get("current_riddle_stage") or 0)
        self.game.finished = False
        self.game.winner = None
        self.game._pool_ready = False
        self.game.tension_score = int(checkpoint.get("tension_score") or 0)
        self.game.is_final_boss = bool(checkpoint.get("is_final_boss"))
        self.game.recent_active_gifts = []
        self.tap_meta_current = max(0, int(checkpoint.get("tap_meta_current") or 0))
        self.tap_meta_total = max(50, int(checkpoint.get("tap_meta_total") or 1000))
        self.tap_meta_ready = bool(checkpoint.get("tap_meta_ready"))
        self._tap_meta_x2 = bool(checkpoint.get("tap_meta_x2"))
        self._preparing = True
        try:
            await asyncio.to_thread(self.game._build_hint_pool)
        except Exception as exc:
            self._log_event("error", "error", "palavra.recovery.pool_failed",
                            "Partida recuperada, mas o índice de proximidade não pôde ser carregado.",
                            game="palavra", game_id=str(game_id), code="PALAVRA_RECOVERY_POOL_FAILED",
                            details={"error_type": type(exc).__name__})
        finally:
            self.game._pool_ready = bool(self.game.all_scored and self.game.hint_pool)
            self._preparing = False

        active_gift = self.game.get_active_gift()
        _emit(self.tenant_id, "panel_word", self.game.secret_word)
        _emit(self.tenant_id, "game", {
            "type": "game_start", "game_id": self.game.game_id,
            "secret_length": len(secret) if (self.game.size_revealed or not self.game.size_gift) else 0,
            "hint_gifts": self.game.hint_gifts, "riddle_gifts": self.game.riddle_gifts,
            "size_gift": self.game.size_gift, "size_revealed": self.game.size_revealed,
            "letter_gift": self.game.letter_gift,
            "first_letter_revealed": self.game.first_letter_revealed,
            "first_letter": secret[0] if self.game.first_letter_revealed else "",
            "active_gift": active_gift, "tension_score": self.game.tension_score,
            "is_final_boss": self.game.is_final_boss,
            "tap_meta_current": self.tap_meta_current, "tap_meta_total": self.tap_meta_total,
            "tap_meta_ready": self.tap_meta_ready,
        })
        for guess in self.game.guesses:
            _emit(self.tenant_id, "game", {
                "type": "guess", "user": guess.get("user", ""),
                "nickname": guess.get("nickname") or guess.get("user", ""),
                "avatar": guess.get("avatar", ""), "word": guess.get("word", ""),
                "rank": int(guess.get("rank", 1001)),
                "color": get_rank_color(int(guess.get("rank", 1001))),
                "is_hint": bool(guess.get("is_hint")), "gift": guess.get("gift"),
            })
        for hint in self.game.hints_given:
            _emit(self.tenant_id, "game", {"type": "gift_hint", "hint_word": hint})
        current_riddle = checkpoint.get("current_riddle")
        if isinstance(current_riddle, dict) and current_riddle.get("text"):
            self.game.current_riddle_stage = max(self.game.current_riddle_stage,
                                                 int(current_riddle.get("stage") or 0))
            _emit(self.tenant_id, "game", {"type": "riddle_ready", **current_riddle})
        checkpoint = self._game_recovery_checkpoint()
        if checkpoint and checkpoint["room_id"]:
            _emit(self.tenant_id, "game", {"type": "game_recovery_checkpoint", "checkpoint": checkpoint})
            self._last_game_recovery_signature = json.dumps(checkpoint, ensure_ascii=False, sort_keys=True)
        _emit(self.tenant_id, "game", {"type": "likes_ranking", "ranking": self.build_likes_ranking(5),
                                       "ranking_all": self.build_likes_ranking(10),
                                       "tap_meta_current": self.tap_meta_current,
                                       "tap_meta_total": self.tap_meta_total,
                                       "tap_meta_ready": self.tap_meta_ready})
        self._log_event("game", "info", "palavra.recovery.restored",
                        "Partida restaurada após reinício do motor.", game="palavra",
                        game_id=str(game_id), details={"guess_count": len(self.game.guesses),
                                                       "hint_count": len(self.game.hints_given)})

    async def _on_live_end(self, room_id):
        self._log_event(
            "connection", "info", "live.session.ended",
            "A transmissão do TikTok terminou.",
            code="LIVE_SESSION_ENDED",
            details={"room_id": str(room_id or ""), "engine": self.engine},
        )

    def _ensure_room(self, room_id, force_new=False):
        """Detecta troca de sala. Nova sala => abre nova sessao de live e zera o
        ranking/acumulador de curtidas (dados sao por live). A mesma sala só é
        reiniciada quando o conector confirmou LiveEndEvent. NAO encerra partidas."""
        rid = str(room_id or "").strip()
        if not rid or (rid == self.current_room_id and not force_new):
            return
        same_room_restart = rid == self.current_room_id and force_new
        previous_room_id = self.current_room_id
        self.current_room_id = rid
        self.likes = {}
        self.battle.reset_live_window(rid)
        self._viewer_levels = {}
        self._live_access_evidence = {}
        self._follower_probe_logged = set()
        self._likes_dirty = True
        self._log_event(
            "connection", "info", "live.session.started",
            "O ranking da transmissão foi iniciado.",
            code="LIVE_SESSION_STARTED",
            details={
                "room_id": rid,
                "previous_room_id": str(previous_room_id or ""),
                "same_room_restart": bool(same_room_restart),
                "engine": self.engine,
            },
        )
        _emit(self.tenant_id, "live_session", {
            "state": "start",
            "room_id": rid,
            "engine": self.engine,
            "username": self.username,
            "ts": int(time.time() * 1000),
            "new_live": bool(same_room_restart),
        })
        # Publica ranking vazio imediatamente (a live anterior nao vaza).
        pub = self._tap_meta_public()
        _emit(self.tenant_id, "game", {
            "type": "likes_ranking",
            "ranking": [],
            "tap_meta_current": pub["tap_meta_current"],
            "tap_meta_total": pub["tap_meta_total"],
            "tap_meta_ready": pub["tap_meta_ready"],
            "tap_meta_multiplier": pub["tap_meta_multiplier"],
        })
        reason = "nova transmissão confirmada" if same_room_restart else "nova sala detectada"
        _emit(self.tenant_id, "log", f"[Live] {reason} ({rid}) — ranking de curtidas reiniciado")
