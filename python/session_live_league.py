"""Bridge typed TikTok LIVE league updates to the existing Node daemon channel."""
import sys
import uuid

from service_common import emit as _default_emit


def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)


class SessionLiveLeagueMixin:
    async def _on_live_league_update(self, update):
        if not isinstance(update, dict):
            return
        room_id = str(update.get("room_id") or "")[:128]
        updates = update.get("updates")
        if not room_id or room_id != str(self.current_room_id or "") or not isinstance(updates, list):
            return
        clean = []
        for item in updates[:8]:
            if not isinstance(item, dict) or item.get("rank_type") != 13:
                continue
            clean.append({
                "rank_type": 13,
                "league": str(item.get("league") or "")[:2],
                "class_type": max(0, min(10_000, int(item.get("class_type") or 0))),
                "star_count": max(0, min(99, int(item.get("star_count") or 0))),
                "own_rank": max(0, min(2_000_000_000, int(item.get("own_rank") or 0))),
                "current_score": max(0, min(2_000_000_000, int(item.get("current_score") or 0))),
            })
        if not clean:
            return
        _emit(self.tenant_id, "game", {
            "type": "live_league_update",
            "trace_id": uuid.uuid4().hex,
            "room_id": room_id,
            "updates": clean,
        }, session_id=self.session_id)
