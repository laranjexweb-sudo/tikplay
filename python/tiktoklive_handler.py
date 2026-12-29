import asyncio
import os
import socket
import ssl
import time
import uuid

from TikTokLive import TikTokLiveClient
from TikTokLive.client.web.web_settings import WebDefaults
from TikTokLive.client.errors import UserOfflineError
from TikTokLive.events import (
    ConnectEvent,
    DisconnectEvent,
    CommentEvent,
    GiftEvent,
    LikeEvent,
    JoinEvent,
    ShareEvent,
    FollowEvent,
    BarrageEvent,
    LiveEndEvent,
)
try:
    from TikTokLive.events import GiftPanelUpdateEvent
except ImportError:  # Keep compatibility with TikTokLive releases without this message.
    GiftPanelUpdateEvent = None
try:
    from TikTokLive.events import RankUpdateEvent
except ImportError:
    RankUpdateEvent = None
from TikTokLiveProto.v3.webcast.im import BarrageMessageBarrageType
from live_gift_images import cache_live_gift_image


def configure_signing_api_key(api_key: str) -> None:
    """Configure the provider key for TikTokLive clients constructed from now on."""
    value = str(api_key or "")
    if value:
        os.environ["SIGN_API_KEY"] = value
    else:
        os.environ.pop("SIGN_API_KEY", None)
    WebDefaults.tiktok_sign_api_key = value or None


class TikTokLiveHandler:
    """Motor de conexao TikTok usando a biblioteca TikTokLive (conexao direta).

    Interface compativel com o TikToolsHandler (mesmos callbacks, status, room_id).
    The `api_key` parameter is retained for handler compatibility and is not
    used here. TikTokLive can use the global Euler Stream signer key configured
    through `SIGN_API_KEY`.
    """

    def __init__(self, username: str, api_key: str = "", on_comment=None, on_gift=None, on_like=None, on_join=None, on_share=None, on_follow=None, on_level_up=None):
        self.username = username
        self.api_key = api_key
        self.on_comment_cb = on_comment
        self.on_gift_cb = on_gift
        self.on_like_cb = on_like
        self.on_join_cb = on_join
        self.on_share_cb = on_share
        self.on_follow_cb = on_follow
        self.on_level_up_cb = on_level_up
        self.log_cb = None
        self._room_id = None
        self._connected = False
        self._attempt_connected = False
        self.client = None
        self._last_like_total = {}
        self._connected_at = None
        self._live_session_initialized = False
        self._live_ended = False
        self.on_gift_image_cb = None
        self._gift_image_tasks = {}
        self.on_live_start_cb = None
        self.on_live_end_cb = None
        self.on_gift_gallery_cb = None
        self.on_live_league_cb = None
        self._gift_gallery_sponsors = {}
        self._gift_gallery_diag_counts = {}
        self._gift_gallery_diag_started_at = 0.0
        self._gift_gallery_diag_reported = False
        self._gift_gallery_listener_reported = False

    @staticmethod
    def _live_league_updates(event):
        """Return only typed creator-league fields from WebcastRankUpdateMessage."""
        class_names = {
            100: "D5", 200: "D4", 300: "D3", 400: "D2", 500: "D1",
            600: "C5", 700: "C4", 800: "C3", 900: "C2", 1000: "C1",
            1100: "B5", 1200: "B4", 1300: "B3", 1400: "B2", 1500: "B1",
            1600: "A5", 1700: "A4", 1800: "A3", 1900: "A2", 2000: "A1", 2100: "S",
        }

        def integer(value, minimum=0, maximum=2_000_000_000):
            try:
                value = int(value)
            except (TypeError, ValueError, OverflowError):
                return None
            return value if minimum <= value <= maximum else None

        updates = []
        for item in getattr(event, "updates", None) or []:
            rank_type = integer(getattr(item, "rank_type", None), 0, 1_000_000)
            if rank_type != 13:  # ProfitRankType.TYPE_RANK_LEAGUE
                continue
            class_info = getattr(item, "class_info", None)
            class_type = integer(getattr(class_info, "class_type", None), 0, 10_000)
            league = class_names.get(class_type)
            if not league:
                continue
            star_count = integer(getattr(class_info, "star_count", None), 0, 99)
            own_rank = integer(getattr(item, "own_rank", None), 0, 2_000_000_000)
            current_score = integer(getattr(item, "current_score", None), 0, 2_000_000_000)
            updates.append({
                "rank_type": rank_type,
                "league": league,
                "class_type": class_type,
                "star_count": star_count,
                "own_rank": own_rank,
                "current_score": current_score,
            })
        return updates

    async def _on_rank_update(self, event):
        updates = self._live_league_updates(event)
        if not updates or not self.on_live_league_cb:
            return
        await self.on_live_league_cb({
            "type": "live_league_update",
            "room_id": str(self._room_id or ""),
            "updates": updates,
        })

    def log(self, text: str):
        if self.log_cb:
            self.log_cb(text)
        else:
            print(text, flush=True)

    @staticmethod
    def _retry_schedule(outcome: str, backoff: int, connected: bool):
        """Use a short poll while offline and reset failure backoff after a live connection."""
        if connected:
            return 5, 5
        if outcome == "live_offline":
            return 10, 5
        delay = max(5, min(int(backoff or 5), 60))
        return delay, min(delay * 2, 60)

    @staticmethod
    def _connection_error_details(error):
        """Retorna somente metadados seguros; nunca inclui str(error) ou payloads."""
        details = {"error_type": type(error).__name__}
        chain = []
        current = error
        for _ in range(4):
            if current is None or current in chain:
                break
            chain.append(current)
            current = getattr(current, "__cause__", None) or getattr(current, "__context__", None)

        root = next((item for item in chain if isinstance(item, (socket.gaierror, ssl.SSLError,
            TimeoutError, asyncio.TimeoutError, OSError))), error)
        if root is not error:
            details["cause_type"] = type(root).__name__
        error_number = next((getattr(item, "errno", None) for item in chain
                             if isinstance(getattr(item, "errno", None), int)), None)
        winerror = next((getattr(item, "winerror", None) for item in chain
                         if isinstance(getattr(item, "winerror", None), int)), None)
        if error_number is not None:
            details["network_errno"] = error_number
        if winerror is not None:
            details["network_winerror"] = winerror

        status = None
        for item in chain:
            response = getattr(item, "response", None)
            candidate = getattr(item, "status_code", None) or getattr(response, "status_code", None)
            if isinstance(candidate, int) and 100 <= candidate <= 599:
                status = candidate
                details["http_status"] = status
                break

        close_code = None
        for item in chain:
            close = getattr(item, "rcvd", None)
            candidate = getattr(item, "code", None)
            if not isinstance(candidate, int):
                candidate = getattr(close, "code", None)
            if isinstance(candidate, int) and 0 <= candidate <= 65535:
                close_code = candidate
                details["websocket_close_code"] = candidate
                break

        if any(isinstance(item, socket.gaierror) for item in chain):
            details["failure_family"] = "dns"
        elif any(isinstance(item, ssl.SSLError) for item in chain):
            details["failure_family"] = "tls"
        elif any(isinstance(item, (TimeoutError, asyncio.TimeoutError))
                 or "timeout" in type(item).__name__.lower() for item in chain):
            details["failure_family"] = "timeout"
        elif status == 429:
            details["failure_family"] = "provider_rate_limit"
        elif status in (401, 403):
            details["failure_family"] = "provider_rejected"
        elif close_code is not None:
            details["failure_family"] = "websocket_closed"
        elif error_number is not None or winerror is not None:
            details["failure_family"] = "network"
        else:
            details["failure_family"] = "client_or_protocol"
        return details

    @staticmethod
    def _avatar(user) -> str:
        if user is None:
            return ""
        for attr in ("avatar_large", "avatar_medium", "avatar_thumb", "avatar_jpg", "profile_picture", "avatar_url"):
            v = getattr(user, attr, None)
            if not v:
                continue
            if hasattr(v, "url_list") and getattr(v, "url_list", None):
                return str(v.url_list[0])
            if isinstance(v, str):
                return v
        return ""

    @staticmethod
    def _display_name(user) -> str:
        if user is None:
            return "?"
        return str(getattr(user, "unique_id", None) or getattr(user, "display_id", None) or getattr(user, "nickname", None) or getattr(user, "uniqueId", None) or "?")

    @staticmethod
    def _nickname(user) -> str:
        if user is None:
            return "?"
        return str(getattr(user, "nickname", None) or getattr(user, "unique_id", None) or getattr(user, "display_id", None) or "?")

    @staticmethod
    def _user_meta(user) -> dict:
        if user is None:
            return {}

        def deep(obj, *attrs):
            cur = obj
            for a in attrs:
                if cur is None:
                    return None
                cur = getattr(cur, a, None)
            return cur

        def first_level(*values):
            for value in values:
                try:
                    level = int(value)
                except (TypeError, ValueError):
                    continue
                if level > 0:
                    return level
            return 0

        def first_int(*values):
            for value in values:
                if value is None:
                    continue
                try:
                    return int(value)
                except (TypeError, ValueError):
                    continue
            return None

        def badge_level(wanted_scene):
            badges = getattr(user, "badge_list", None) or getattr(user, "badges", None) or []
            scene_codes = {8: "USER_GRADE", 10: "FANS"}
            for badge in badges:
                scene = getattr(badge, "scene_type", None)
                if scene is None:
                    scene = getattr(badge, "badge_scene", None)
                scene_name = getattr(scene, "name", None)
                if not scene_name:
                    scene_code = first_int(scene)
                    scene_name = scene_codes.get(scene_code, str(scene or ""))
                scene_name = str(scene_name).upper().replace("BADGE_SCENE_TYPE_", "")
                if scene_name != wanted_scene:
                    continue
                extra = getattr(badge, "privilege_log_extra", None)
                if extra is None:
                    extra = getattr(badge, "log_extra", None)
                level = first_level(getattr(extra, "level", None) if extra else None,
                                    getattr(badge, "level", None))
                if level:
                    return level
            return 0

        def fan_status(value):
            if value is None:
                return None
            name = str(getattr(value, "name", "") or value).strip().lower()
            if name in ("active", "1"):
                return "active"
            if name in ("inactive", "2"):
                return "inactive"
            if name in ("not_joined", "not joined", "notjoined", "0"):
                return "not_joined"
            return None

        # v3: fans_club.prefer_data é dict[int, FansClubData] — pega o maior nível.
        prefer = deep(user, "fans_club", "prefer_data")
        prefer_level = 0
        prefer_name = ""
        if isinstance(prefer, dict):
            for v in prefer.values():
                try:
                    lv = int(getattr(v, "level", 0) or 0)
                except (TypeError, ValueError):
                    lv = 0
                if lv > prefer_level:
                    prefer_level = lv
                    prefer_name = str(getattr(v, "club_name", "") or "")

        fan_level = first_level(
            deep(user, "fans_club", "data", "level"),
            prefer_level,
            deep(user, "fans_club_info", "fans_level"),
            getattr(user, "member_level", None),
            getattr(user, "member_rank", None),
            badge_level("FANS"),
        )
        fan_name = (
            deep(user, "fans_club", "data", "club_name")
            or prefer_name
            or deep(user, "fans_club_info", "fans_club_name")
            or ""
        )

        # TikTokLive v3 expõe o status atual do fã-clube no FansClubData.
        # `is_sleeping` é o fallback do FansClubInfo legado (membro pausado).
        fan_data = deep(user, "fans_club", "data")
        fan_status_value = fan_status(getattr(fan_data, "user_fans_club_status", None))
        if fan_status_value is None:
            preferred_statuses = [
                fan_status(getattr(item, "user_fans_club_status", None))
                for item in (prefer.values() if isinstance(prefer, dict) else [])
            ]
            known_statuses = {value for value in preferred_statuses if value is not None}
            if len(known_statuses) == 1:
                fan_status_value = known_statuses.pop()
        legacy_fan_info = getattr(user, "fans_club_info", None)
        legacy_heart_me_active = None
        if legacy_fan_info is not None:
            legacy_level = first_level(getattr(legacy_fan_info, "fans_level", None))
            if legacy_level > 0:
                legacy_heart_me_active = not bool(getattr(legacy_fan_info, "is_sleeping", False))
        if fan_status_value == "active":
            heart_me_active = True
        elif fan_status_value == "inactive":
            heart_me_active = False
        elif fan_status_value == "not_joined":
            # Enum zero pode ser o default do protobuf; se o objeto também
            # traz o status legado de membro, ele é evidência mais útil que
            # esse zero não informado.
            heart_me_active = legacy_heart_me_active if legacy_heart_me_active is not None else False
        else:
            heart_me_active = legacy_heart_me_active

        follow_info = deep(user, "follow_info")
        follow_info_follow_status = first_int(deep(user, "follow_info", "follow_status"))
        top_level_follow_status = first_int(getattr(user, "follow_status", None))
        follow_status = first_int(
            follow_info_follow_status,
            # O FollowInfo aninhado é o campo canônico do protobuf. Em algumas
            # versões, `user.follow_status` pode existir como valor padrão (0)
            # mesmo quando `follow_info.follow_status` traz a relação atual.
            top_level_follow_status,
        )
        direct_is_follower = getattr(user, "is_follower", None)
        direct_is_following = getattr(user, "is_following", None)
        follow_role = first_int(getattr(user, "follow_role", None))
        # O follow_status 0 aparece como valor padrão em alguns payloads, mesmo
        # quando os campos `is_following`, `is_follower` ou `follow_role` já
        # descrevem o vínculo.
        # Evidências positivas são conclusivas; só depois consideramos o enum
        # default e os valores negativos.
        is_follower = (
            True if follow_status in (1, 2)
            else True if direct_is_following is True
            else True if direct_is_follower is True
            else True if follow_role is not None and follow_role >= 1
            else bool(direct_is_follower) if direct_is_follower is not None
            else False if follow_status is not None
            else None
        )
        if follow_role is None:
            follow_role = follow_status if follow_status is not None else (1 if is_follower else None)

        return {
            "follow_role": follow_role,
            "follow_status": follow_status,
            # Campos temporários usados pelo diagnóstico direcionado do filtro.
            # Não carregam texto do chat nem o objeto protobuf original.
            "follow_info_present": follow_info is not None,
            "follow_info_follow_status": follow_info_follow_status,
            "follow_status_top_level": top_level_follow_status,
            "is_following": direct_is_following,
            "is_subscriber": getattr(user, "is_subscriber", False) or getattr(user, "subscribed", False),
            "is_follower": is_follower,
            # No TikTokLive v3, as badges vêm em badge_list/scene_type/privilege_log_extra.
            # USER_GRADE é presenteador; FANS é o nível da comunidade.
            "gifter_level": first_level(
                deep(user, "pay_grade", "level"), getattr(user, "gifter_level", None), badge_level("USER_GRADE")),
            "gifter_grade": deep(user, "pay_grade", "grade_describe"),
            "fan_club_level": fan_level,
            "fan_club_name": fan_name,
            "fan_club_status": fan_status_value,
            "is_heart_me_active": heart_me_active,
            "badges": [
                {"name": str(getattr(b, "name", "") or ""), "level": getattr(b, "level", None)}
                for b in (getattr(user, "badges", None) or [])
                if b is not None
            ],
            "user_id": str(getattr(user, "id", None) or ""),
        }

    def _meta_for(self, user, kind=None):
        return self._user_meta(user)

    @staticmethod
    def _event_create_time(event) -> int:
        common = getattr(event, "common", None)
        return int(getattr(common, "create_time", 0) or 0)

    @staticmethod
    def _event_ids(event):
        """(room_id, event_id) do envelope `common` do Webcast (pode ser ausente)."""
        common = getattr(event, "common", None)
        if common is None:
            return (None, None)
        rid = getattr(common, "room_id", None)
        mid = getattr(common, "msg_id", None)
        return (str(rid) if rid else None, str(mid) if mid else None)

    def _is_backlog(self, event, margin_seconds=5) -> bool:
        """Descarta eventos criados antes da conexao (backlog reenviado pelo
        WebSocket/cursor), mantendo margem para o handshake."""
        if not self._connected_at:
            return False
        ct = self._event_create_time(event)
        if not ct:
            return False
        return ct < self._connected_at - margin_seconds

    def _emit_status(self, state: str, extra: dict = None):
        status = {"state": state, "user": self.username}
        if self._room_id:
            status["room_id"] = self._room_id
        if extra:
            status.update(extra)
        # Mesmo contrato: o service espera emit_status(state, extra)
        self._emit_status_cb(status)

    def _emit_status_cb(self, status: dict):
        # Substituido pelo GameSession via handler._emit_status
        pass

    async def _on_connect(self, event: ConnectEvent):
        self._connected = True
        self._attempt_connected = True
        self._connected_at = time.time()
        previous_room_id = self._room_id
        ended_before_connect = self._live_ended
        rid = getattr(event, "room_id", None)
        if not rid:
            conn = getattr(event, "conn", None)
            rid = getattr(conn, "room_id", None) if conn else None
        new_rid = str(rid or "").strip() or None
        room_changed = bool(new_rid and new_rid != previous_room_id)
        # Só LiveEndEvent encerra a sessão. DisconnectEvent pode ser uma queda
        # transitória, então a reconexão à mesma sala mantém o baseline de likes.
        if new_rid and (room_changed or ended_before_connect):
            self._last_like_total = {}
            self._gift_gallery_sponsors.clear()
        self._room_id = new_rid
        if new_rid and (not self._live_session_initialized or room_changed or ended_before_connect):
            force_new = bool(ended_before_connect and new_rid == previous_room_id)
            if self.on_live_start_cb:
                await self.on_live_start_cb(new_rid, force_new=force_new)
            self._live_session_initialized = True
        self._live_ended = False
        self._emit_status("connected")
        self.log(f"[TikTokLive] Conectado a @{self.username}" + (f" (room {self._room_id})" if self._room_id else ""))

    async def _on_disconnect(self, event: DisconnectEvent):
        self._connected = False
        self._emit_status("disconnected")
        self.log(f"[TikTokLive] Desconectado de @{self.username}")

    async def _on_live_end(self, event: LiveEndEvent):
        if self._live_ended:
            return
        self._live_ended = True
        self._connected = False
        self._gift_gallery_sponsors.clear()
        if self.on_live_end_cb:
            await self.on_live_end_cb(self._room_id)
        self._emit_status("waiting")
        self.log(f"[TikTokLive] Live de @{self.username} encerrada")

    async def _on_gift_panel_update(self, event):
        """Forward only the official gallery map, never the raw protocol payload."""
        if not self.on_gift_gallery_cb:
            self._record_gift_gallery_diagnostic("callback_missing")
            return
        gallery = getattr(event, "gallery_data", None)
        progress = getattr(gallery, "progress", None) if gallery is not None else None
        if not isinstance(progress, dict) or not progress:
            self._record_gift_gallery_diagnostic("empty_progress")
            return
        room_id = str(getattr(event, "room_id", None) or self._room_id or "").strip()
        if not room_id or (self._room_id and room_id != str(self._room_id)):
            self._record_gift_gallery_diagnostic("room_mismatch", room_id=room_id, gift_count=len(progress))
            return
        gifts = []
        for raw_gift_id, title_data in progress.items():
            try:
                gift_id = str(int(raw_gift_id))
                goal_count = max(0, int(getattr(title_data, "goal_count", 0) or 0))
                sponsor_id = str(max(0, int(getattr(title_data, "current_sponsor_id", 0) or 0)))
            except (TypeError, ValueError, OverflowError):
                continue
            author = None
            if sponsor_id != "0":
                sponsor = self._gift_gallery_sponsors.get((room_id, gift_id, sponsor_id))
                # Keep the bounded per-session sponsor cache for the life of
                # the room. TikTok can repeat a sponsor in later panel updates
                # long after the original gift event, and the card still needs
                # that participant's name and avatar.
                if sponsor:
                    author = {
                        "user_id": sponsor_id,
                        "nickname": sponsor["nickname"],
                        "avatar": sponsor["avatar"],
                    }
            gifts.append({"gift_id": gift_id, "goal_count": goal_count,
                          "sponsor_id": sponsor_id, "author": author})
        if not gifts:
            self._record_gift_gallery_diagnostic("invalid_items", room_id=room_id, gift_count=len(progress))
            return
        await self.on_gift_gallery_cb({
            "room_id": room_id,
            "period": max(0, int(getattr(gallery, "period", 0) or 0)),
            "end_time_in_ms": max(0, int(getattr(gallery, "end_time_in_ms", 0) or 0)),
            "gifts": gifts,
        })
        self._record_gift_gallery_diagnostic("forwarded", room_id=room_id, gift_count=len(gifts))

    def _record_gift_gallery_diagnostic(self, result, room_id="", gift_count=0):
        now = time.monotonic()
        if not self._gift_gallery_diag_started_at:
            self._gift_gallery_diag_started_at = now
        self._gift_gallery_diag_counts[result] = self._gift_gallery_diag_counts.get(result, 0) + 1
        if self._gift_gallery_diag_reported and now - self._gift_gallery_diag_started_at < 30:
            return
        details = {
            "window_ms": max(0, round((now - self._gift_gallery_diag_started_at) * 1000)),
            "events_received": sum(self._gift_gallery_diag_counts.values()),
            "events_forwarded": self._gift_gallery_diag_counts.get("forwarded", 0),
            "events_empty_progress": self._gift_gallery_diag_counts.get("empty_progress", 0),
            "events_room_mismatch": self._gift_gallery_diag_counts.get("room_mismatch", 0),
            "events_callback_missing": self._gift_gallery_diag_counts.get("callback_missing", 0),
            "events_invalid_items": self._gift_gallery_diag_counts.get("invalid_items", 0),
            "last_result": str(result),
            "last_progress_count": max(0, int(gift_count or 0)),
            "room_id": str(room_id or self._room_id or "")[:128],
            "suppressed_count": max(0, sum(self._gift_gallery_diag_counts.values()) - 1),
        }
        self.log({
            "text": "Resumo diagnóstico do recebimento da galeria de presentes.",
            "category": "diagnostic", "level": "debug",
            "event": "gift_gallery.connector.summary", "source": "python",
            "trace_id": uuid.uuid4().hex, "code": "GIFT_GALLERY_CONNECTOR_SUMMARY",
            "details": details,
        })
        self._gift_gallery_diag_counts = {}
        self._gift_gallery_diag_started_at = now
        self._gift_gallery_diag_reported = True

    async def _on_comment(self, event: CommentEvent):
        if not self.on_comment_cb:
            return
        if not self._connected or self._is_backlog(event, margin_seconds=0):
            return
        user = getattr(event, "user", None)
        rid, mid = self._event_ids(event)
        await self.on_comment_cb(
            user=self._display_name(user),
            nickname=self._nickname(user),
            avatar=self._avatar(user),
            text=str(getattr(event, "comment", "") or getattr(event, "content", "")),
            user_meta=self._meta_for(user, "comment"),
            room_id=rid or self._room_id,
            event_id=mid,
        )

    async def _on_gift(self, event: GiftEvent):
        if not self.on_gift_cb:
            return
        if self._is_backlog(event):
            return
        user = getattr(event, "user", None)
        gift = getattr(event, "gift", None)
        gift_name = str(getattr(gift, "name", None) or "")
        gift_id = str(getattr(gift, "id", None) or "")
        diamond_count = int(getattr(gift, "diamond_count", 0) or 0)
        if gift is not None and diamond_count == 0:
            self.log(f"[TikTokLive] AVISO: gift '{gift_name}' sem diamond_count (dano mínimo será aplicado)")
        # Gifts com streak disparam multiplos eventos (repeat_count incrementando);
        # so o frame final (repeat_end=1 / streaking=False) deve ser processado.
        if bool(getattr(event, "streaking", False)):
            return
        repeat_count = max(1, int(getattr(event, "repeat_count", 1) or 1))
        rid, mid = self._event_ids(event)
        user_id = str(getattr(user, "id", None) or getattr(user, "user_id", None) or "").strip()
        room_id = str(rid or self._room_id or "")
        if user_id and gift_id and room_id:
            self._gift_gallery_sponsors[(room_id, gift_id, user_id)] = {
                "at": time.monotonic(), "nickname": self._nickname(user)[:100],
                "avatar": self._avatar(user)[:500],
            }
            if len(self._gift_gallery_sponsors) > 1000:
                oldest = sorted(self._gift_gallery_sponsors, key=lambda key: self._gift_gallery_sponsors[key]["at"])[:200]
                for key in oldest:
                    self._gift_gallery_sponsors.pop(key, None)
        await self.on_gift_cb(
            user=self._display_name(user),
            nickname=self._nickname(user),
            avatar=self._avatar(user),
            gift_name=gift_name,
            gift_id=gift_id,
            diamond_count=diamond_count,
            repeat_count=repeat_count,
            user_meta=self._meta_for(user, "gift"),
            room_id=rid or self._room_id,
            event_id=mid,
        )
        self._capture_gift_image(gift, gift_id, gift_name, rid or self._room_id)

    def _capture_gift_image(self, gift, gift_id, gift_name, room_id):
        if not self.on_gift_image_cb or not self.client or not gift_id:
            return
        image = getattr(gift, "image", None)
        if image is None:
            image = getattr(gift, "icon", None)
        if image is None:
            return
        gift_id = str(gift_id)
        pending = self._gift_image_tasks.get(gift_id)
        if pending and not pending.done():
            return
        task = asyncio.create_task(self._cache_gift_image(
            self.client, gift_id, gift_name, image, room_id,
        ))
        self._gift_image_tasks[gift_id] = task

        def discard(done):
            if self._gift_image_tasks.get(gift_id) is done:
                self._gift_image_tasks.pop(gift_id, None)

        task.add_done_callback(discard)

    async def _cache_gift_image(self, client, gift_id, gift_name, image, room_id):
        try:
            filename = await cache_live_gift_image(client, gift_id, image, owner_key=self.username)
            if filename and self.on_gift_image_cb:
                await self.on_gift_image_cb(
                    gift_id=gift_id,
                    gift_name=gift_name,
                    image_file=filename,
                    room_id=str(room_id or ""),
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.log({
                "text": "Não foi possível guardar a imagem de um presente da live.",
                "category": "diagnostic",
                "level": "warning",
                "event": "gift.image.capture.failed",
                "source": "python",
                "code": "GIFT_IMAGE_CAPTURE_FAILED",
                "details": {"gift_id": str(gift_id)[:40], "error_type": type(exc).__name__},
            })

    async def _on_share(self, event):
        if self.on_share_cb and not self._is_backlog(event):
            user = getattr(event, "user", None)
            if user is not None:
                rid, mid = self._event_ids(event)
                await self.on_share_cb(user=self._display_name(user), nickname=self._nickname(user),
                                       avatar=self._avatar(user), user_meta=self._meta_for(user, "share"),
                                       room_id=rid or self._room_id, event_id=mid)

    async def _on_follow(self, event):
        if self.on_follow_cb and not self._is_backlog(event):
            user = getattr(event, "user", None)
            if user is not None:
                rid, mid = self._event_ids(event)
                await self.on_follow_cb(user=self._display_name(user), nickname=self._nickname(user),
                                        avatar=self._avatar(user), user_meta=self._meta_for(user, "follow"),
                                        room_id=rid or self._room_id, event_id=mid)

    async def _on_barrage(self, event: BarrageEvent):
        msg_type = int(getattr(event, "msg_type", 0) or 0)
        flp = getattr(event, "fans_level_param", None)
        ugp = getattr(event, "user_grade_param", None)
        is_backlog = self._is_backlog(event)
        if not self.on_level_up_cb or is_backlog:
            return
        axis = None
        param = None
        if msg_type == int(BarrageMessageBarrageType.USER_UPGRADE):
            axis = "gifter"          # nível de presenteador (pay grade)
            param = getattr(event, "user_grade_param", None)
        elif msg_type == int(BarrageMessageBarrageType.FANS_LEVEL_UPGRADE):
            axis = "fanclub"         # nível de membro/fã-clube
            param = getattr(event, "fans_level_param", None)
        if axis is None:
            return
        level = int(getattr(param, "current_grade", 0) or 0) if param else 0
        user = (getattr(param, "user", None) if param else None) or getattr(event, "user", None)
        if level <= 0 or user is None:
            return
        rid, mid = self._event_ids(event)
        meta = self._meta_for(user, f"barrage_{axis}")
        meta["gifter_level" if axis == "gifter" else "fan_club_level"] = level
        await self.on_level_up_cb(
            user=self._display_name(user),
            nickname=self._nickname(user),
            avatar=self._avatar(user),
            user_meta=meta,
            axis=axis,
            level=level,
            room_id=rid or self._room_id,
            event_id=mid,
        )

    async def _on_like(self, event: LikeEvent):
        if not self.on_like_cb:
            return
        if self._is_backlog(event):
            return
        user = getattr(event, "user", None)
        count = int(getattr(event, "count", 0) or 0)
        total = int(getattr(event, "total", 0) or 0)
        # `count` e o numero de likes neste evento (incremento, igual ao likeCount
        # do TikTools). O TikTok agrega likes em rajadas e alguns frames chegam com
        # count=0; nesse caso usa-se o delta do `total` (monotonico por usuario)
        # para nao perder likes, sem jamais somar o total acumulado direto.
        like_count = count
        uid = str(getattr(user, "id", None) or self._display_name(user))
        last = self._last_like_total.get(uid, 0)
        if like_count <= 0:
            # Frame intermediario com count=0: usa delta do total (monotonico por
            # usuario). No primeiro contato apenas estabelece o baseline sem emitir,
            # para nao inflar a contagem no meio de uma sessao.
            if total > last:
                if last > 0:
                    like_count = total - last
                self._last_like_total[uid] = total
        elif total > last:
            self._last_like_total[uid] = total
        if like_count <= 0:
            return
        rid, mid = self._event_ids(event)
        await self.on_like_cb(
            user=self._display_name(user),
            nickname=self._nickname(user),
            avatar=self._avatar(user),
            like_count=like_count,
            user_meta=self._meta_for(user, "like"),
            room_id=rid or self._room_id,
            event_id=mid,
        )

    async def _on_join(self, event: JoinEvent):
        if not self.on_join_cb:
            return
        user = getattr(event, "user", None)
        rid, mid = self._event_ids(event)
        await self.on_join_cb(
            user=self._display_name(user),
            nickname=self._nickname(user),
            user_meta=self._meta_for(user, "join"),
            room_id=rid or self._room_id,
            event_id=mid,
        )

    async def run(self):
        backoff = 5
        attempt = 0
        while True:
            attempt += 1
            attempt_started = time.monotonic()
            self._attempt_connected = False
            outcome = "connection_closed"
            failure_details = None
            self.log(f"[TikTokLive] Iniciando conexao com @{self.username}...")
            client = TikTokLiveClient(
                unique_id=self.username,
                ws_kwargs={"base_uri_params": {"history_comment_count": "0"}},
            )
            self.client = client
            # Silencia bug de schema conhecido do TikTokLiveProto (WebcastLinkLayerMessage)
            try:
                ignore = getattr(client, "parse_error_ignorelist", None)
                if ignore is not None:
                    for token in ("HashtagNamespace",):
                        if token not in ignore:
                            ignore.append(token)
            except Exception:
                pass
            client.add_listener(ConnectEvent, self._on_connect)
            client.add_listener(DisconnectEvent, self._on_disconnect)
            client.add_listener(LiveEndEvent, self._on_live_end)
            client.add_listener(CommentEvent, self._on_comment)
            client.add_listener(ShareEvent, self._on_share)
            client.add_listener(FollowEvent, self._on_follow)
            client.add_listener(BarrageEvent, self._on_barrage)
            client.add_listener(GiftEvent, self._on_gift)
            if GiftPanelUpdateEvent is not None:
                client.add_listener(GiftPanelUpdateEvent, self._on_gift_panel_update)
            if RankUpdateEvent is not None:
                client.add_listener(RankUpdateEvent, self._on_rank_update)
            if not self._gift_gallery_listener_reported:
                self.log({
                    "text": "Disponibilidade do listener da Galeria de Presentes verificada.",
                    "category": "diagnostic", "level": "info",
                    "event": "gift_gallery.connector.ready", "source": "python",
                    "code": "GIFT_GALLERY_LISTENER_READY",
                    "details": {"listener_available": GiftPanelUpdateEvent is not None},
                })
                self._gift_gallery_listener_reported = True
            client.add_listener(LikeEvent, self._on_like)
            client.add_listener(JoinEvent, self._on_join)
            try:
                # start() retorna a task interna sem bloquear; aguardamos ela.
                # process_connect_events=False descarta o chat/gifts/likes acumulados
                # dos ultimos instantes antes de conectar (evita ler coisa atrasada).
                task = await client.start(process_connect_events=False)
                outcome = "live_stream_ended"
                await task
                self.log("[TikTokLive] Conexao encerrada")
                self._connected = False
                self._emit_status("waiting")
            except asyncio.CancelledError:
                try:
                    await client._ws.disconnect()
                except Exception:
                    pass
                raise
            except UserOfflineError:
                outcome = "live_offline"
                self._room_id = None
                self._connected = False
                self._emit_status("waiting")
                self.log(f"[TikTokLive] @{self.username} nao esta ao vivo. Verificando novamente em 10s...")
            except Exception as e:
                outcome = "connection_failed"
                failure_details = self._connection_error_details(e)
                failure_details.update({
                    "attempt": attempt,
                    "phase": "live_stream" if self._attempt_connected else "client_start",
                    "connected_this_attempt": self._attempt_connected,
                    "duration_ms": max(0, round((time.monotonic() - attempt_started) * 1000)),
                    "retry_seconds": backoff,
                })
                self.log({
                    "text": "[TikTokLive] Falha na conexão com o provedor; nova tentativa agendada.",
                    "category": "error",
                    "level": "error",
                    "event": "tiktoklive.connection.failed",
                    "source": "python",
                    "code": "TIKTOKLIVE_CONNECTION_FAILED",
                    "details": failure_details,
                })
                self._connected = False
                self._emit_status("waiting")
            finally:
                try:
                    await client.disconnect()
                except Exception:
                    pass
                self.client = None
            retry_seconds, next_backoff = self._retry_schedule(
                outcome, backoff, connected=self._attempt_connected
            )
            self.log({
                "text": f"[TikTokLive] Nova tentativa de conexão em {retry_seconds}s.",
                "category": "connection",
                "level": "warning" if outcome == "connection_failed" else "info",
                "event": "tiktoklive.connection.retry_scheduled",
                "source": "python",
                "code": "TIKTOKLIVE_RETRY_SCHEDULED",
                "details": {
                    "attempt": attempt,
                    "reason": outcome,
                    "retry_seconds": retry_seconds,
                    "connected_this_attempt": self._attempt_connected,
                    "duration_ms": max(0, round((time.monotonic() - attempt_started) * 1000)),
                    "error_type": failure_details.get("error_type") if failure_details else None,
                },
            })
            await asyncio.sleep(retry_seconds)
            backoff = next_backoff
