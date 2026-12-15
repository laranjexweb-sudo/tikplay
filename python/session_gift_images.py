"""Callback bridge for locally cached TikTok gift images."""
import sys

from service_common import emit as _default_emit


def _emit(*args, **kwargs):
    service_mod = sys.modules.get("service")
    emit_fn = getattr(service_mod, "emit", _default_emit)
    return emit_fn(*args, **kwargs)


class SessionGiftImagesMixin:
    async def _on_gift_image_cached(self, gift_id, gift_name, image_file, room_id):
        _emit(self.tenant_id, "game", {
            "type": "gift_image_cached",
            "gift_id": str(gift_id or "")[:40],
            "gift_name": str(gift_name or "")[:100],
            "image_file": str(image_file or "")[:120],
            "room_id": str(room_id or "")[:128],
        })
