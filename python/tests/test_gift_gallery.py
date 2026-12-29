import asyncio
import sys
import time
import types
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from session_gift_gallery import SessionGiftGalleryMixin
from tiktoklive_handler import TikTokLiveHandler


class GiftGalleryHandlerTests(unittest.IsolatedAsyncioTestCase):
    async def test_official_panel_update_is_reduced_and_author_is_matched(self):
        handler = TikTokLiveHandler("streamer")
        handler._room_id = "1"
        handler._gift_gallery_sponsors[("1", "5655", "42")] = {
            "at": time.monotonic() - 600, "nickname": "Ana", "avatar": "https://cdn.test/a.webp",
        }
        captured = []
        async def capture(snapshot): captured.append(snapshot)
        handler.on_gift_gallery_cb = capture
        event = SimpleNamespace(
            room_id=1,
            gallery_data=SimpleNamespace(period=8, end_time_in_ms=9000, progress={
                5655: SimpleNamespace(goal_count=1, current_sponsor_id=42),
                6247: SimpleNamespace(goal_count=1, current_sponsor_id=0),
            }),
        )
        await handler._on_gift_panel_update(event)
        self.assertEqual(len(captured), 1)
        snapshot = captured[0]
        self.assertEqual(snapshot["room_id"], "1")
        self.assertEqual(snapshot["period"], 8)
        self.assertEqual(snapshot["gifts"][0]["gift_id"], "5655")
        self.assertEqual(snapshot["gifts"][0]["author"]["user_id"], "42")
        self.assertIsNone(snapshot["gifts"][1]["author"])
        self.assertNotIn("payload", snapshot)

    async def test_wrong_room_and_empty_gallery_are_ignored(self):
        handler = TikTokLiveHandler("streamer")
        handler._room_id = "room-1"
        diagnostic_logs = []
        handler.log_cb = diagnostic_logs.append
        captured = []
        handler.on_gift_gallery_cb = captured.append
        wrong_room = SimpleNamespace(room_id="room-2", gallery_data=SimpleNamespace(
            period=1, end_time_in_ms=1, progress={1: SimpleNamespace(goal_count=1, current_sponsor_id=0)}))
        empty = SimpleNamespace(room_id="room-1", gallery_data=SimpleNamespace(
            period=1, end_time_in_ms=1, progress={}))
        await handler._on_gift_panel_update(wrong_room)
        await handler._on_gift_panel_update(empty)
        self.assertEqual(captured, [])
        self.assertEqual(diagnostic_logs[0]["event"], "gift_gallery.connector.summary")
        self.assertEqual(diagnostic_logs[0]["details"]["events_room_mismatch"], 1)


class SessionGiftGalleryBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_bridge_emits_only_bounded_internal_fields(self):
        captured = []
        previous = sys.modules.get("service")
        fake_service = types.SimpleNamespace(emit=lambda *args: captured.append(args))
        sys.modules["service"] = fake_service
        try:
            session = object.__new__(SessionGiftGalleryMixin)
            session.tenant_id = 7
            await session._on_gift_gallery_update({
                "room_id": "room-1", "period": 2, "end_time_in_ms": 42,
                "secret_payload": {"do_not_forward": True},
                "gifts": [{"gift_id": 5655, "goal_count": 1, "sponsor_id": "42",
                           "author": {"user_id": "42", "nickname": "Ana", "avatar": "https://cdn.test/a.webp"}}],
            })
        finally:
            if previous is None:
                sys.modules.pop("service", None)
            else:
                sys.modules["service"] = previous
        self.assertEqual(captured[0][0:2], (7, "game"))
        payload = captured[0][2]
        self.assertEqual(payload["type"], "gift_gallery_update")
        self.assertNotIn("secret_payload", payload)
        self.assertEqual(payload["gifts"][0]["author"]["user_id"], "42")


if __name__ == "__main__":
    unittest.main()
