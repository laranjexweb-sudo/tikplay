"""Capture imagens de presentes da live no diretório público canônico."""
import asyncio
import os
import re
import tempfile
from urllib.parse import urlsplit

import httpx

from gifts_catalog import GIFT_IMAGES_DIR, get_catalog

MAX_GIFT_IMAGE_BYTES = 5 * 1024 * 1024
_GIFT_ID_RE = re.compile(r"^[0-9]{1,40}$")


def _image_extension(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return ""


def _gift_image_stem(gift_id, owner_key):
    owner = re.sub(r"[^a-zA-Z0-9_-]", "", str(owner_key or "streamer").lstrip("@").lower())[:40]
    return f"community-{owner or 'streamer'}-{gift_id}"


def _existing_image(gift_id, owner_key):
    try:
        for extension in (".webp", ".png", ".jpg", ".gif"):
            name = f"{_gift_image_stem(gift_id, owner_key)}{extension}"
            if os.path.isfile(os.path.join(GIFT_IMAGES_DIR, name)):
                return name
    except OSError:
        return None
    return None


def _catalog_image_exists(gift_id):
    try:
        catalog = get_catalog()
        row = catalog.by_id(gift_id) if catalog else None
        filename = os.path.basename(str((row or {}).get("icon_local") or ""))
        return bool(filename and filename not in (".", "..")
                    and os.path.isfile(os.path.join(GIFT_IMAGES_DIR, filename)))
    except (OSError, ValueError, TypeError):
        return False


def _save_image(gift_id, owner_key, data):
    extension = _image_extension(data)
    if not extension or not data or len(data) > MAX_GIFT_IMAGE_BYTES:
        return None

    os.makedirs(GIFT_IMAGES_DIR, exist_ok=True)
    filename = f"{_gift_image_stem(gift_id, owner_key)}{extension}"
    destination = os.path.join(GIFT_IMAGES_DIR, filename)
    file_descriptor, temporary_path = tempfile.mkstemp(prefix=".gift-image-", dir=GIFT_IMAGES_DIR)
    try:
        with os.fdopen(file_descriptor, "wb") as image_file:
            image_file.write(data)
            image_file.flush()
            os.fsync(image_file.fileno())
        os.replace(temporary_path, destination)
        os.chmod(destination, 0o644)
    finally:
        try:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)
        except OSError:
            pass
    return filename


async def cache_live_gift_image(client, gift_id, image, owner_key=""):
    """Baixa pelo cliente autenticado do TikTokLive e grava como arquivo local.

    O nome do arquivo depende apenas do ID numérico do presente. URL/CDN não é
    persistida nem enviada ao painel; apenas o basename seguro chega ao Node.
    """
    gift_id = str(gift_id or "").strip()
    if not _GIFT_ID_RE.fullmatch(gift_id) or image is None:
        return None
    if _catalog_image_exists(gift_id):
        return None
    cached = _existing_image(gift_id, owner_key)
    if cached:
        return cached
    fetch_image = getattr(getattr(client, "web", None), "fetch_image_data", None)
    if not callable(fetch_image):
        return None
    data = await fetch_image(image)
    if not isinstance(data, bytes) or not data or len(data) > MAX_GIFT_IMAGE_BYTES:
        return None
    return await asyncio.to_thread(_save_image, gift_id, owner_key, data)


async def cache_remote_gift_image(gift_id, image_url, owner_key=""):
    """Cache de URL entregue por adaptadores que não expõem ImageModel."""
    parts = urlsplit(str(image_url or ""))
    host = (parts.hostname or "").lower().rstrip(".")
    if (parts.scheme != "https" or not (host == "tiktokcdn.com" or host.endswith(".tiktokcdn.com"))
        or parts.username or parts.password or parts.port):
        return None
    gift_id = str(gift_id or "").strip()
    if not _GIFT_ID_RE.fullmatch(gift_id):
        return None
    if _catalog_image_exists(gift_id):
        return None
    cached = _existing_image(gift_id, owner_key)
    if cached:
        return cached
    async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
        response = await client.get(str(image_url))
        response.raise_for_status()
        data = response.content
    if not data or len(data) > MAX_GIFT_IMAGE_BYTES:
        return None
    return await asyncio.to_thread(_save_image, gift_id, owner_key, data)
