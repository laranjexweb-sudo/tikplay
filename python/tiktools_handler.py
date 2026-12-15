import asyncio
import json
import time

import httpx
import websockets
from live_gift_images import cache_remote_gift_image


API_BASE = "https://api.tik.tools"
WS_BASE = "wss://api.tik.tools"

# Close codes documentados pelo Tik.Tools
STREAM_END_CODES = {4005, 4006, 4404, 4556}  # fim de stream / nao live

RATE_REPORT_INTERVAL = 60


async def check_live_status_tiktools(username: str, api_key: str, log_cb=None) -> dict:
    """Verifica se a live esta no ar via /webcast/live_status (primario).

    Retorna:
      {"live": True, "room_id": ...}   -> ao vivo
      {"live": False, "room_id": None} -> offline
      {"live": None, "room_id": None}  -> indeterminado (tentar conectar mesmo assim)
    """
    async with httpx.AsyncClient(timeout=15) as client:
        try:
            r = await client.get(
                f"{API_BASE}/webcast/live_status",
                params={"unique_id": username, "apiKey": api_key},
            )
            r.raise_for_status()
            data = r.json().get("data") or {}
            if data.get("is_live"):
                return {"live": True, "room_id": str(data.get("room_id")), "info": data}
            return {"live": False, "room_id": None}
        except Exception as e:
            msg = f"[TikTools] live_status falhou ({type(e).__name__}); tentando check_alive..."
            if log_cb:
                log_cb(msg)
            else:
                print(msg, flush=True)
        try:
            r = await client.get(
                f"{API_BASE}/webcast/check_alive",
                params={"unique_id": username, "apiKey": api_key},
            )
            r.raise_for_status()
            data = r.json()
            rooms = data.get("data") or []
            if rooms and rooms[0].get("alive"):
                return {"live": True, "room_id": str(rooms[0]["room_id"]), "info": rooms[0]}
            if data.get("action") == "resolve_required":
                return {"live": None, "room_id": None, "resolve": True}
            return {"live": False, "room_id": None}
        except Exception as e:
            return {"live": None, "room_id": None, "error": str(e)}


class TikToolsHandler:
    def __init__(self, username: str, api_key: str, on_comment=None, on_gift=None, on_like=None, on_join=None, on_share=None, on_follow=None, on_level_up=None):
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
        self._drops = 0
        self._status_task = None
        self._pending_gifts = {}
        self._emitted_gifts = {}
        self._gift_flush_task = None
        self.on_gift_image_cb = None
        self._gift_image_tasks = {}

    def log(self, text: str):
        if self.log_cb:
            self.log_cb(text)
        else:
            print(text, flush=True)

    @staticmethod
    def _avatar(user: dict) -> str:
        return (user or {}).get("profilePictureUrl") or ""

    @staticmethod
    def _display_name(user: dict) -> str:
        return (user or {}).get("uniqueId") or (user or {}).get("nickname") or "?"

    @staticmethod
    def _nickname(user: dict) -> str:
        return (user or {}).get("nickname") or (user or {}).get("uniqueId") or "?"

    @staticmethod
    def _user_meta(user: dict) -> dict:
        u = user or {}
        def as_bool(value):
            if isinstance(value, str):
                return value.strip().lower() in ("1", "true", "yes", "sim", "active", "ativo")
            return bool(value)

        fan_sources = [value for value in (
            u.get("fansClub"), u.get("fansClubInfo"), u.get("fans_club_info")
        ) if isinstance(value, dict)]
        fans = fan_sources[0] if fan_sources else {}
        follow_status = u.get("followStatus", u.get("follow_status"))
        try:
            follow_status = int(follow_status) if follow_status is not None else None
        except (TypeError, ValueError):
            follow_status = None
        direct_follower = u.get("isFollower", u.get("is_follower"))
        direct_following = u.get("isFollowing", u.get("is_following"))
        is_follower = (
            True if follow_status in (1, 2)
            else True if as_bool(direct_following)
            else True if as_bool(direct_follower)
            else False if follow_status is not None or direct_follower is not None or direct_following is not None
            else None
        )

        raw_fan_status = next((fans.get(key) for key in (
            "userFansClubStatus", "user_fans_club_status", "fanClubStatus", "status"
        ) if fans.get(key) is not None), None)
        status_value = getattr(raw_fan_status, "name", None)
        if status_value is None:
            status_value = raw_fan_status
        status_name = "" if status_value is None else str(status_value).strip().lower()
        sleeping = fans.get("isSleeping", fans.get("is_sleeping"))
        if status_name in ("active", "1"):
            heart_me_active = True
            fan_status = "active"
        elif status_name in ("inactive", "2"):
            heart_me_active = False
            fan_status = "inactive"
        elif status_name in ("not_joined", "not joined", "notjoined", "0"):
            legacy_member_active = False
            for source in fan_sources:
                try:
                    level = int(source.get("fansLevel") or source.get("fans_level") or source.get("level") or 0)
                except (TypeError, ValueError):
                    level = 0
                if level > 0 and not as_bool(source.get("isSleeping", source.get("is_sleeping", False))):
                    legacy_member_active = True
                    break
            heart_me_active = legacy_member_active
            fan_status = "active" if legacy_member_active else "not_joined"
        elif sleeping is not None:
            try:
                fan_level_value = int(fans.get("fansLevel") or fans.get("fans_level") or fans.get("level") or u.get("fanClubLevel") or 0)
            except (TypeError, ValueError):
                fan_level_value = 0
            heart_me_active = not as_bool(sleeping) and fan_level_value > 0
            fan_status = "active" if heart_me_active else "inactive"
        else:
            fan_level = fans.get("level") or fans.get("fansLevel") or fans.get("fans_level") or u.get("fanClubLevel")
            try:
                heart_me_active = int(fan_level or 0) > 0
            except (TypeError, ValueError):
                heart_me_active = None
            fan_status = "active" if heart_me_active else None
        return {
            "follow_role": u.get("followRole", follow_status),
            "follow_status": follow_status,
            "is_following": as_bool(direct_following) if direct_following is not None else None,
            "is_subscriber": u.get("isSubscriber"),
            "is_follower": is_follower,
            # Níveis — best-effort: TikTools pode não trazer estes campos.
            "gifter_level": (u.get("payGrade") or {}).get("level") if isinstance(u.get("payGrade"), dict) else (u.get("payGradeLevel") or u.get("gifterLevel")),
            "gifter_grade": u.get("payGradeName") or u.get("gifterGrade") or "",
            "fan_club_level": fans.get("level") or u.get("fanClubLevel"),
            "fan_club_name": fans.get("clubName") or u.get("fanClubName") or "",
            "fan_club_status": fan_status,
            "is_heart_me_active": heart_me_active,
            "badges": u.get("badges") or [],
            "user_id": str(u.get("id") or u.get("userId") or ""),
        }

    def _emit_status(self, state: str, extra: dict = None):
        status = {"state": state, "user": self.username}
        if self._room_id:
            status["room_id"] = self._room_id
        if extra:
            status.update(extra)
        print(f"[STATUS] {json.dumps(status, ensure_ascii=False)}", flush=True)

    def _ids(self, event: dict, data: dict):
        """(room_id, event_id) best-effort: o TikTools pode não trazer por evento."""
        rid = (event or {}).get("roomId") or (data or {}).get("roomId") or self._room_id
        mid = (data or {}).get("msgId") or (data or {}).get("messageId") or (event or {}).get("msgId")
        return (str(rid) if rid else None, str(mid) if mid else None)

    @staticmethod
    def _gift_image_url(data):
        for key in ("giftImageUrl", "gift_image_url", "giftImage", "gift_image", "giftPicture", "giftPictureUrl", "giftIcon", "gift_icon", "image", "icon"):
            value = (data or {}).get(key)
            if isinstance(value, str) and value.startswith("https://"):
                return value
            if isinstance(value, dict):
                candidates = value.get("url_list") or value.get("urlList") or [value.get("url")]
                for candidate in candidates:
                    if isinstance(candidate, str) and candidate.startswith("https://"):
                        return candidate
            if isinstance(value, list):
                for candidate in value:
                    if isinstance(candidate, str) and candidate.startswith("https://"):
                        return candidate
        return ""

    async def _handle_event(self, event: dict):
        etype = event.get("event", "")
        if etype == "roomInfo":
            return
        data = event.get("data") or {}
        user = data.get("user") or {}
        if etype in ("liveStatus", "roomUser", "status"):
            return
        room_id, event_id = self._ids(event, data)
        if etype == "chat":
            if self.on_comment_cb:
                await self.on_comment_cb(
                    user=self._display_name(user),
                    nickname=self._nickname(user),
                    avatar=self._avatar(user),
                    text=data.get("comment", ""),
                    user_meta=self._user_meta(user),
                    room_id=room_id,
                    event_id=event_id,
                )

        elif etype == "gift":
            gift_name = data.get("giftName", "")
            gift_id = str(data.get("giftId") or "")
            gift_image_url = self._gift_image_url(data)
            diamond_count = int(data.get("diamondCount") or 0)
            repeat_count = max(1, int(data.get("repeatCount") or 1))
            repeat_end = bool(data.get("repeatEnd", True))
            uid = str(user.get("id") or user.get("userId") or self._display_name(user))
            gid = str(data.get("groupId") or "")
            key = (uid, gid) if gid else (uid, gift_name)

            # Processa apenas o frame final do combo, bufferizando frames intermediarios
            # para nao perder gifts caso o frame final se perca (queda/reconexao).
            if repeat_end:
                self._pending_gifts.pop(key, None)
                await self._emit_gift(user, gift_name, diamond_count, repeat_count, key, gift_id, room_id, event_id, gift_image_url)
            else:
                prev = self._pending_gifts.get(key)
                if prev is None:
                    self._pending_gifts[key] = {
                        "user": user,
                        "gift_name": gift_name,
                        "gift_id": gift_id,
                        "diamond_count": diamond_count,
                        "repeat_count": repeat_count,
                        "room_id": room_id,
                        "event_id": event_id,
                        "gift_image_url": gift_image_url,
                        "ts": time.time(),
                    }
                else:
                    prev["repeat_count"] = max(prev["repeat_count"], repeat_count)
                    prev["diamond_count"] = diamond_count
                    prev["room_id"] = room_id or prev.get("room_id")
                    prev["event_id"] = event_id or prev.get("event_id")
                    prev["gift_image_url"] = gift_image_url or prev.get("gift_image_url")
                    prev["ts"] = time.time()

        elif etype in ("share", "social_share"):
            if self.on_share_cb and user:
                await self.on_share_cb(user=self._display_name(user), nickname=self._nickname(user),
                                       avatar=self._avatar(user), user_meta=self._user_meta(user),
                                       room_id=room_id, event_id=event_id)

        elif etype in ("follow", "social_follow"):
            if self.on_follow_cb and user:
                await self.on_follow_cb(user=self._display_name(user), nickname=self._nickname(user),
                                        avatar=self._avatar(user), user_meta=self._user_meta(user),
                                        room_id=room_id, event_id=event_id)

        elif etype in ("member", "join", "roomMember"):
            if self.on_join_cb and user:
                await self.on_join_cb(user=self._display_name(user), nickname=self._nickname(user),
                                      user_meta=self._user_meta(user), room_id=room_id, event_id=event_id)

        elif etype == "like":
            like_count = int(data.get("likeCount") or 0)
            if like_count <= 0:
                return
            if self.on_like_cb:
                await self.on_like_cb(
                    user=self._display_name(user),
                    nickname=self._nickname(user),
                    avatar=self._avatar(user),
                    like_count=like_count,
                    user_meta=self._user_meta(user),
                    room_id=room_id,
                    event_id=event_id,
                )

    async def _emit_gift(self, user, gift_name, diamond_count, repeat_count, key, gift_id="", room_id=None, event_id=None, gift_image_url=""):
        now = time.time()
        self._emitted_gifts = {k: v for k, v in self._emitted_gifts.items() if now - v <= 12}
        if key in self._emitted_gifts:
            return
        self._emitted_gifts[key] = now
        if self.on_gift_cb:
            await self.on_gift_cb(
                user=self._display_name(user),
                nickname=self._nickname(user),
                avatar=self._avatar(user),
                gift_name=gift_name,
                gift_id=gift_id,
                diamond_count=diamond_count,
                repeat_count=repeat_count,
                user_meta=self._user_meta(user),
                room_id=room_id or self._room_id,
                event_id=event_id,
            )
            self._capture_gift_image(gift_id, gift_name, gift_image_url, room_id or self._room_id)

    def _capture_gift_image(self, gift_id, gift_name, image_url, room_id):
        if not self.on_gift_image_cb or not image_url or not gift_id:
            return
        gift_id = str(gift_id)
        pending = self._gift_image_tasks.get(gift_id)
        if pending and not pending.done():
            return
        task = asyncio.create_task(self._cache_gift_image(gift_id, gift_name, image_url, room_id))
        self._gift_image_tasks[gift_id] = task

        def discard(done):
            if self._gift_image_tasks.get(gift_id) is done:
                self._gift_image_tasks.pop(gift_id, None)

        task.add_done_callback(discard)

    async def _cache_gift_image(self, gift_id, gift_name, image_url, room_id):
        try:
            filename = await cache_remote_gift_image(gift_id, image_url, owner_key=self.username)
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

    async def _flush_pending_gifts(self):
        while True:
            await asyncio.sleep(4)
            now = time.time()
            for key in list(self._pending_gifts.keys()):
                entry = self._pending_gifts[key]
                if now - entry["ts"] > 6:
                    self._pending_gifts.pop(key, None)
                    await self._emit_gift(
                        entry["user"],
                        entry["gift_name"],
                        entry["diamond_count"],
                        entry["repeat_count"],
                        key,
                        entry.get("gift_id", "") or "",
                        entry.get("room_id"),
                        entry.get("event_id"),
                        entry.get("gift_image_url", ""),
                    )

    async def _connect(self):
        uri = f"{WS_BASE}?uniqueId={self.username}&apiKey={self.api_key}"
        async with websockets.connect(uri, ping_interval=20, ping_timeout=20, close_timeout=10) as ws:
            self._connected = True
            self._emit_status("connected")
            self.log(f"[TikTools] Conectado a @{self.username}")
            async for raw in ws:
                try:
                    event = json.loads(raw)
                except Exception:
                    continue
                try:
                    await self._handle_event(event)
                except Exception as e:
                    self.log({
                        "text": f"[TikTools] Falha ao processar evento {event.get('event') or 'unknown'}.",
                        "category": "error",
                        "level": "error",
                        "event": "tiktoktools.event_processing.failed",
                        "source": "python",
                        "code": "TIKTOOLS_EVENT_PROCESSING_FAILED",
                        "details": {"error_type": type(e).__name__, "provider_event": str(event.get("event") or "unknown")[:48]},
                    })

    async def _fetch_rate(self) -> dict:
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                r = await client.get(
                    f"{API_BASE}/webcast/rate_limits",
                    params={"apiKey": self.api_key},
                )
                r.raise_for_status()
                return r.json().get("data", {})
        except Exception as e:
            return {"error": str(e)}

    async def _status_report_loop(self):
        while True:
            await asyncio.sleep(RATE_REPORT_INTERVAL)
            rate = await self._fetch_rate()
            if self._connected:
                self._emit_status("connected", {"rate": rate})
            else:
                self._emit_status("waiting", {"rate": rate})

    async def run(self):
        self._status_task = asyncio.create_task(self._status_report_loop())
        self._gift_flush_task = asyncio.create_task(self._flush_pending_gifts())
        try:
            backoff = 5
            while True:
                status = await check_live_status_tiktools(self.username, self.api_key, log_cb=self.log)
                live = status.get("live")

                if live is False:
                    self._room_id = None
                    self._emit_status("waiting")
                    msg = "nao esta ao vivo"
                    if status.get("error"):
                        msg += f" ({status['error']})"
                    self.log(f"[TikTools] @{self.username} {msg}. Verificando novamente em {backoff}s...")
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, 60)
                    continue

                if live is True:
                    self._room_id = status.get("room_id")
                else:
                    self._room_id = None
                    self.log("[TikTools] Status indeterminado; tentando conectar mesmo assim...")
                backoff = 5

                try:
                    await self._connect()
                    self.log("[TikTools] Conexao encerrada")
                except asyncio.CancelledError:
                    raise
                except websockets.exceptions.ConnectionClosed as e:
                    code = getattr(e, "code", None)
                    self.log(f"[TikTools] Conexão fechada (código {code}).")
                    if code in STREAM_END_CODES:
                        backoff = 30
                    else:
                        # 1006 (queda anormal/transitória): reconecta rápido
                        backoff = 5
                        self._drops += 1
                        if self._drops == 3:
                            self.log("[TikTools] AVISO: múltiplas quedas consecutivas (conexão instável)")
                            self._drops = 0
                except Exception as e:
                    self.log({
                        "text": "[TikTools] Falha na conexão com o provedor.",
                        "category": "error",
                        "level": "error",
                        "event": "tiktoktools.connection.failed",
                        "source": "python",
                        "code": "TIKTOOLS_CONNECTION_FAILED",
                        "details": {"error_type": type(e).__name__},
                    })
                    backoff = min(backoff * 2, 60)
                finally:
                    self._connected = False
                    self._emit_status("disconnected")

                self.log({
                    "text": f"[TikTools] Reconectando em {backoff}s.",
                    "category": "connection",
                    "level": "warning" if backoff >= 30 else "info",
                    "event": "tiktoktools.connection.retry_scheduled",
                    "source": "python",
                    "details": {"backoff_seconds": backoff},
                })
                await asyncio.sleep(backoff)
                if backoff >= 30:
                    backoff = 30
        finally:
            if self._status_task:
                self._status_task.cancel()
                try:
                    await self._status_task
                except Exception:
                    pass
            if self._gift_flush_task:
                self._gift_flush_task.cancel()
                try:
                    await self._gift_flush_task
                except Exception:
                    pass
