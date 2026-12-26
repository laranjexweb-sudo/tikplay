"""Bridge verified TikTok gift-gallery updates into the existing daemon channel."""
import sys
import uuid

from service_common import emit as _default_emit


def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)


class SessionGiftGalleryMixin:
    async def _on_gift_gallery_update(self, snapshot):
        if not isinstance(snapshot, dict):
            return
        room_id = str(snapshot.get("room_id") or "")[:128]
        if not room_id:
            return
        gifts = snapshot.get("gifts")
        if not isinstance(gifts, list):
            return
        clean = []
        for item in gifts[:500]:
            if not isinstance(item, dict):
                continue
            gift_id = str(item.get("gift_id") or "")[:80]
            if not gift_id:
                continue
            sponsor_id = str(item.get("sponsor_id") or "")[:80]
            author = item.get("author") if isinstance(item.get("author"), dict) else None
            clean.append({
                "gift_id": gift_id,
                "goal_count": max(0, int(item.get("goal_count") or 0)),
                "sponsor_id": sponsor_id,
                "author": ({
                    "user_id": str(author.get("user_id") or "")[:80],
                    "nickname": str(author.get("nickname") or "")[:100],
                    "avatar": str(author.get("avatar") or "")[:500],
                } if author and str(author.get("user_id") or "") == sponsor_id else None),
            })
        if not clean:
            return
        _emit(self.tenant_id, "game", {
            "type": "gift_gallery_update",
            "trace_id": uuid.uuid4().hex,
            "room_id": room_id,
            "period": max(0, int(snapshot.get("period") or 0)),
            "end_time_in_ms": max(0, int(snapshot.get("end_time_in_ms") or 0)),
            "gifts": clean,
        })
