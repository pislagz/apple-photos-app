"""#590: a per-device app icon (favicon + PWA icons).

The choice lives in the browser (localStorage plus a random device id), never
in the login session. Light is the static default and Dark is a second fixed
set under `web/public/app-icons/dark`; only a *custom* image needs the server:
it is validated, decoded with Pillow, rendered at every size a browser or
home screen asks for, and kept under `<data>/device-icons/<key>/`, where `key`
is a hash of the device id. It is served without a login from
`/api/device-app/icons/<key>/<secret>/<file>`; `secret` is random per upload,
so the URL is the only thing that grants access. Everything lives under
`/api/`, which the service worker never touches.

Uploads need a signed-in user (no anonymous disk filling); reading and
resetting need none, so a logged-out or expired session leaves the device's
icon alone.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import json
import os
import pathlib
import re
import secrets
import shutil
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field

from . import session_auth

router = APIRouter()

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_SOURCE_PIXELS = 40_000_000
MAX_CUSTOM_ICONS = 500
STALE_AFTER_SECONDS = 90 * 24 * 3600
# `last_requested` is only rewritten when it is older than this, so a busy
# manifest does not turn every request into a disk write.
_TOUCH_AFTER_SECONDS = 24 * 3600
_ACCEPTED_FORMATS = {"PNG", "JPEG", "WEBP", "GIF", "MPO"}

_DEVICE_ID = re.compile(r"^[A-Za-z0-9_-]{22,64}$")
_KEY = re.compile(r"^[0-9a-f]{32}$")
_SECRET = re.compile(r"^[A-Za-z0-9_-]{20,64}$")
_VERSION = re.compile(r"^[0-9a-f]{8,32}$")

# file name -> (pixels, kind). "any" keeps the shape's transparency, "flat" is
# opaque (iOS paints transparency black), "maskable" is full-bleed with the
# artwork inside the 80% safe zone.
ICON_FILES: dict[str, tuple[int, str]] = {
    "favicon-16x16.png": (16, "any"),
    "favicon-32x32.png": (32, "any"),
    "favicon-96x96.png": (96, "any"),
    "apple-touch-icon.png": (180, "flat"),
    "android-chrome-192x192.png": (192, "any"),
    "android-chrome-512x512.png": (512, "any"),
    "maskable-icon-192x192.png": (192, "maskable"),
    "maskable-icon-512x512.png": (512, "maskable"),
}

_MANIFEST_BASE = {
    "name": "Fotky",
    "short_name": "Fotky",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "background_color": "#1c1c1e",
    "theme_color": "#1c1c1e",
}


def icons_root(data_dir: pathlib.Path) -> pathlib.Path:
    return pathlib.Path(data_dir) / "device-icons"


def device_key(device_id: str) -> str:
    return hashlib.sha256(device_id.encode()).hexdigest()[:32]


def _meta_path(folder: pathlib.Path) -> pathlib.Path:
    return folder / "meta.json"


def _read_meta(folder: pathlib.Path) -> dict | None:
    try:
        meta = json.loads(_meta_path(folder).read_text())
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def _render(source: Image.Image) -> dict[str, bytes]:
    """Every icon file, centre-cropped to a square."""
    source = ImageOps.exif_transpose(source).convert("RGBA")
    side = min(source.size)
    left, top = (source.width - side) // 2, (source.height - side) // 2
    square = source.crop((left, top, left + side, top + side))
    # Average colour (premultiplied by alpha) for the maskable / flat backdrop.
    flat_on_white = Image.alpha_composite(
        Image.new("RGBA", square.size, (255, 255, 255, 255)), square
    ).convert("RGB")
    backdrop = flat_on_white.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
    out: dict[str, bytes] = {}
    for name, (px, kind) in ICON_FILES.items():
        scaled = square.resize((px, px), Image.Resampling.LANCZOS)
        if kind == "any":
            image = scaled
        elif kind == "flat":
            image = Image.alpha_composite(
                Image.new("RGBA", (px, px), (*backdrop, 255)), scaled
            ).convert("RGB")
        else:
            inner = round(px * 0.8)
            canvas = Image.new("RGB", (px, px), backdrop)
            art = square.resize((inner, inner), Image.Resampling.LANCZOS)
            canvas.paste(art, ((px - inner) // 2, (px - inner) // 2), art)
            image = canvas
        buf = io.BytesIO()
        image.save(buf, "PNG", optimize=True)
        out[name] = buf.getvalue()
    return out


def render_upload(raw: bytes) -> dict[str, bytes]:
    """Validate an uploaded image and render all sizes; HTTP errors on bad input."""
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="image is too large (5 MB at most)")
    try:
        with Image.open(io.BytesIO(raw)) as image:
            if image.format not in _ACCEPTED_FORMATS:
                raise HTTPException(
                    status_code=415, detail="use a PNG, JPEG or WebP image"
                )
            if image.width * image.height > MAX_SOURCE_PIXELS:
                raise HTTPException(status_code=413, detail="image has too many pixels")
            if min(image.size) < 64:
                raise HTTPException(
                    status_code=422, detail="image is too small (64 px at least)"
                )
            image.load()
            return _render(image)
    except HTTPException:
        raise
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
    ) as exc:
        raise HTTPException(
            status_code=415, detail="that file is not a usable image"
        ) from exc


def _folder_for(data_dir: pathlib.Path, key: str) -> pathlib.Path:
    return icons_root(data_dir) / key


def _store(data_dir: pathlib.Path, key: str, files: dict[str, bytes]) -> dict:
    root = icons_root(data_dir)
    root.mkdir(parents=True, exist_ok=True)
    folder = _folder_for(data_dir, key)
    if not folder.exists():
        existing = sum(1 for p in root.iterdir() if p.is_dir())
        if existing >= MAX_CUSTOM_ICONS:
            raise HTTPException(status_code=507, detail="too many custom icons stored")
    secret = secrets.token_urlsafe(24)
    version = hashlib.sha256(b"".join(files[n] for n in sorted(files))).hexdigest()[:12]
    staging = root / f".{key}.new"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir()
    for name, data in files.items():
        (staging / name).write_bytes(data)
    meta = {"secret": secret, "version": version, "last_requested": time.time()}
    _meta_path(staging).write_text(json.dumps(meta))
    shutil.rmtree(folder, ignore_errors=True)
    os.replace(staging, folder)
    return meta


def _touch(folder: pathlib.Path, meta: dict) -> None:
    now = time.time()
    if now - float(meta.get("last_requested", 0)) < _TOUCH_AFTER_SECONDS:
        return
    meta["last_requested"] = now
    try:
        _meta_path(folder).write_text(json.dumps(meta))
    except OSError:
        pass


def _lookup(
    data_dir: pathlib.Path, key: str, secret: str
) -> tuple[pathlib.Path, dict] | None:
    """The icon folder for a key + secret, or None. Never reveals which part was wrong."""
    if not _KEY.match(key) or not _SECRET.match(secret):
        return None
    folder = _folder_for(data_dir, key)
    meta = _read_meta(folder)
    if meta is None or not secrets.compare_digest(str(meta.get("secret", "")), secret):
        return None
    return folder, meta


def cleanup_stale(data_dir: pathlib.Path, now: float | None = None) -> int:
    """Delete custom icons nobody requested for 90 days. Returns how many."""
    root = icons_root(data_dir)
    if not root.is_dir():
        return 0
    now = time.time() if now is None else now
    removed = 0
    for folder in root.iterdir():
        if not folder.is_dir():
            continue
        if folder.name.startswith("."):  # a half-written upload
            if now - folder.stat().st_mtime > 3600:
                shutil.rmtree(folder, ignore_errors=True)
            continue
        meta = _read_meta(folder)
        try:
            last = float(meta["last_requested"]) if meta else folder.stat().st_mtime
        except (KeyError, TypeError, ValueError):
            last = folder.stat().st_mtime
        if now - last > STALE_AFTER_SECONDS:
            shutil.rmtree(folder, ignore_errors=True)
            removed += 1
    return removed


class IconUpload(BaseModel):
    # Base64 (the CSRF guard in session_auth only admits JSON bodies).
    image: str = Field(max_length=MAX_UPLOAD_BYTES * 4 // 3 + 16)


class IconInfo(BaseModel):
    key: str
    secret: str
    version: str


@router.put(
    "/api/device-app/{device_id}",
    response_model=IconInfo,
    dependencies=[
        Depends(session_auth.reject_cross_site_requests),
        Depends(session_auth.require_session),
    ],
)
def upload_icon(
    device_id: str,
    payload: IconUpload,
    data_dir: pathlib.Path = Depends(session_auth.get_data_dir),
) -> IconInfo:
    if not _DEVICE_ID.match(device_id):
        raise HTTPException(status_code=422, detail="bad device id")
    try:
        raw = base64.b64decode(payload.image, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=422, detail="bad image data") from exc
    files = render_upload(raw)
    key = device_key(device_id)
    meta = _store(data_dir, key, files)
    return IconInfo(key=key, secret=meta["secret"], version=meta["version"])


@router.delete("/api/device-app/{device_id}", status_code=204)
def reset_icon(
    device_id: str,
    request: Request,
    data_dir: pathlib.Path = Depends(session_auth.get_data_dir),
) -> Response:
    # No login: the random device id is the proof of ownership, and a
    # logged-out device must still be able to drop its image.
    session_auth.reject_cross_site_requests(request)
    if not _DEVICE_ID.match(device_id):
        raise HTTPException(status_code=422, detail="bad device id")
    shutil.rmtree(_folder_for(data_dir, device_key(device_id)), ignore_errors=True)
    return Response(status_code=204)


@router.get("/api/device-app/icons/{key}/{secret}/{name}")
def read_icon(
    key: str,
    secret: str,
    name: str,
    data_dir: pathlib.Path = Depends(session_auth.get_data_dir),
) -> Response:
    found = _lookup(data_dir, key, secret) if name in ICON_FILES else None
    if found is None:
        raise HTTPException(status_code=404, detail="not found")
    folder, meta = found
    try:
        data = (folder / name).read_bytes()
    except OSError as exc:
        raise HTTPException(status_code=404, detail="not found") from exc
    _touch(folder, meta)
    return Response(
        content=data,
        media_type="image/png",
        # The URL carries ?v=<version>, so a new image is a new URL.
        headers={"Cache-Control": "public, max-age=86400"},
    )


def _manifest(prefix: str, query: str) -> dict:
    icons = []
    for name, (px, kind) in ICON_FILES.items():
        if name.startswith(("favicon", "apple")):
            continue
        icons.append(
            {
                "src": f"{prefix}/{name}{query}",
                "sizes": f"{px}x{px}",
                "type": "image/png",
                "purpose": "maskable" if kind == "maskable" else "any",
            }
        )
    return {**_MANIFEST_BASE, "icons": icons}


@router.get("/api/device-app/manifest.webmanifest")
def device_manifest(
    icon: str = "dark",
    k: str = "",
    s: str = "",
    v: str = "",
    data_dir: pathlib.Path = Depends(session_auth.get_data_dir),
) -> Response:
    """Per-device manifest. Anything unknown or stale falls back to the default
    icons, so a deleted custom image never leaves a broken install icon."""
    version = v if _VERSION.match(v) else ""
    found = _lookup(data_dir, k, s) if icon == "custom" else None
    if found is not None:
        _touch(*found)
        manifest = _manifest(
            f"/api/device-app/icons/{k}/{s}", f"?v={version}" if version else ""
        )
    elif icon == "dark":
        manifest = _manifest("/app-icons/dark", "")
    else:
        manifest = _manifest("/icons", "")
    return Response(
        content=json.dumps(manifest),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )
