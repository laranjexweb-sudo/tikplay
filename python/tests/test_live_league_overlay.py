import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tiktoklive_handler import TikTokLiveHandler


class TikTokLiveLeagueHandlerTests(unittest.IsolatedAsyncioTestCase):
    async def test_extracts_only_creator_league_fields(self):
        event = SimpleNamespace(updates=[
            SimpleNamespace(rank_type=13, class_info=SimpleNamespace(class_type=1900, star_count=2),
                            own_rank=7, current_score=34567),
            SimpleNamespace(rank_type=12, class_info=SimpleNamespace(class_type=1500, star_count=1),
                            own_rank=1, current_score=999),
        ])
        self.assertEqual(TikTokLiveHandler._live_league_updates(event), [{
            "rank_type": 13, "league": "A2", "class_type": 1900, "star_count": 2,
            "own_rank": 7, "current_score": 34567,
        }])

    async def test_callback_receives_room_scoped_sanitized_update(self):
        handler = TikTokLiveHandler("streamer")
        handler._room_id = "room-1"
        captured = []

        async def capture(payload):
            captured.append(payload)

        handler.on_live_league_cb = capture
        event = SimpleNamespace(updates=[
            SimpleNamespace(rank_type=13, class_info=SimpleNamespace(class_type=1800, star_count=3),
                            own_rank=2, current_score=1200),
        ])
        await handler._on_rank_update(event)
        self.assertEqual(captured[0]["room_id"], "room-1")
        self.assertEqual(captured[0]["updates"][0]["league"], "A3")
        self.assertNotIn("payload", captured[0])

    async def test_unsupported_division_and_non_league_rank_are_ignored(self):
        event = SimpleNamespace(updates=[
            SimpleNamespace(rank_type=13, class_info=SimpleNamespace(class_type=2200, star_count=0),
                            own_rank=1, current_score=1),
            SimpleNamespace(rank_type=12, class_info=SimpleNamespace(class_type=1900, star_count=1),
                            own_rank=1, current_score=1),
        ])
        self.assertEqual(TikTokLiveHandler._live_league_updates(event), [])

    async def test_supports_a5_and_s(self):
        event = SimpleNamespace(updates=[
            SimpleNamespace(rank_type=13, class_info=SimpleNamespace(class_type=1600, star_count=1),
                            own_rank=3, current_score=400),
            SimpleNamespace(rank_type=13, class_info=SimpleNamespace(class_type=2100, star_count=2),
                            own_rank=1, current_score=800),
        ])
        self.assertEqual([item["league"] for item in TikTokLiveHandler._live_league_updates(event)], ["A5", "S"])


if __name__ == "__main__":
    unittest.main()
