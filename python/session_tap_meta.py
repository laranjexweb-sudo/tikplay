"""Tap goal and live likes ranking mixin for GameSession."""
import asyncio
import math
import sys
import time
import uuid

from service_common import emit as _default_emit

def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)

class SessionTapMetaMixin:
    def _tap_meta_public(self) -> dict:
        """Estado da meta enviado à página pública.

        Durante o Final Boss a meta fica congelada (valor não avança) e é exibida
        como concluída (verde): tap_meta_ready = True mesmo que os taps ainda não
        tenham atingido o total. Prêmio devido (meta já atingida) fica retido até
        o fim do Boss, sem despachar nada enquanto ele estiver ativo.
        """
        return {
            "tap_meta_current": int(self.tap_meta_current or 0),
            "tap_meta_total": int(self.tap_meta_total or 1000),
            "tap_meta_ready": bool(self.tap_meta_ready) or bool(getattr(self.game, "is_final_boss", False)),
            "tap_meta_multiplier": 2 if getattr(self, "_tap_meta_x2", False) else 1,
        }

    def _apply_tap_meta_x2(self) -> bool:
        """Sem Modo Boss: ao chegar na zona que ativaria o Final Boss (melhor rank <= 3),
        a meta de tap DOBRA (x2) mantendo o progresso atual. Dispara uma única vez por partida."""
        if self._tap_meta_x2:
            return False
        if not self.game.secret_word or self.game.finished:
            return False
        if not self.game._hint_protected():
            return False
        base = int(self.settings.get("tap_meta", 1000) or 1000)
        self._tap_meta_x2 = True
        self.tap_meta_total = max(50, base * 2)
        self._likes_dirty = True
        _emit(self.tenant_id, "game", {
            "type": "tap_meta_x2",
            "base": base,
            "total": self.tap_meta_total,
            "current": int(self.tap_meta_current or 0),
        })
        _emit(self.tenant_id, "log", f"[Tap] Zona protegida (sem boss): meta de tap DOBROU para {self.tap_meta_total} (x2)")
        return True

    async def _likes_loop(self):
        while True:
            await asyncio.sleep(3)
            # Sem Modo Boss, ao entrar na zona protegida (rank <= 3) a meta dobra (x2).
            self._apply_tap_meta_x2()
            # Durante o Final Boss mantém a marcação "concluída" (verde) na página,
            # mesmo sem likes novos; sem boss, só emite quando houver mudanças.
            if not self._likes_dirty and not getattr(self.game, "is_final_boss", False):
                continue
            self._likes_dirty = False
            ranking = self.build_likes_ranking(5)
            pub = self._tap_meta_public()
            _emit(self.tenant_id, "game", {
                "type": "likes_ranking",
                "ranking": ranking,
                "ranking_all": self.build_likes_ranking(10),
                "tap_meta_current": pub["tap_meta_current"],
                "tap_meta_total": pub["tap_meta_total"],
                "tap_meta_ready": pub["tap_meta_ready"],
                "tap_meta_multiplier": pub["tap_meta_multiplier"],
            })
            # Meta de tap: se atingiu, despacha dica/charada (respeitando Final Boss e cooldown)
            if self.game.secret_word and not self.game.finished:
                await self._check_tap_meta()

    async def _check_tap_meta(self):
        """Verifica a meta de tap.

        Sem Final Boss: ao atingir o total despacha o prêmio (dica/charada).
        Com Final Boss ativo: a meta fica congelada e nada é despachado; uma meta
        já atingida antes/ao entrar no Boss fica retida como prêmio pendente e
        só é despachada se o estado sair do Boss (não dispara no meio do Boss).
        """
        import time
        now = time.time()
        meta = int(self.tap_meta_total or 1000)
        boss = bool(getattr(self.game, "is_final_boss", False))

        if not boss:
            # Prêmio pendente retido durante o Boss (caminho sem Boss agora): despacha.
            if self.tap_meta_ready:
                self.tap_meta_ready = False
                self.tap_meta_current = 0
                await self._dispatch_tap_reward()
                return
            if self.tap_meta_current < meta:
                return
            if now < self._tap_meta_cooldown_until:
                return
            # Atingiu a meta (sem Boss)
            self.tap_meta_current = 0
            self._tap_meta_cooldown_until = now + 15
            await self._dispatch_tap_reward()
            return

        # Final Boss ativo: nada é despachado.
        if self.tap_meta_ready:
            return  # prêmio já pendente — evita re-emitir a cada tick
        if self.tap_meta_current >= meta:
            self.tap_meta_ready = True
            _emit(self.tenant_id, "game", {
                "type": "tap_meta_reached",
                "ready": True,
                "blocked": True,
            })
            _emit(self.tenant_id, "log", "[Tap] Meta atingida, mas o jogo está no Final Boss — dica aguardando...")

    async def _dispatch_tap_reward(self):
        """Prêmio da meta de tap: segue a porcentagem dica/charada da roleta."""
        if not self.game.secret_word or self.game.finished:
            return
        trace_id = uuid.uuid4().hex
        best_rank = 1000
        if self.game.guesses:
            best_rank = min(g["rank"] for g in self.game.guesses)
        import math
        target_rank = best_rank - max(1, math.floor(best_rank * 0.1))
        _emit(self.tenant_id, "game", {"type": "tap_meta_reached", "ready": False, "blocked": False})
        self._log_event("game", "info", "palavra.tap_reward.dispatched",
                        "[Palavra] Meta de curtidas atingida; prêmio enviado à roleta.",
                        game="palavra", game_id=self.game.game_id, trace_id=trace_id,
                        details={"target_rank": target_rank})
        await self._dispatch_reward(
            user="meta_tap",
            nickname="Meta de Tap",
            avatar="",
            gift=None,
            target_rank=target_rank,
            source="tap",
            trace_id=trace_id,
        )

    def build_likes_ranking(self, limit: int = 5) -> list:
        return sorted(self.likes.values(), key=lambda e: -e["likes"])[:limit]
