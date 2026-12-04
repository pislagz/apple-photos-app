"""#590: per-device custom app icon -- upload, resize, serving, cleanup."""

from __future__ import annotations

import base64
import io
import json
import time

from PIL import Image

from photos_viewer import device_icons, session_auth
from tests.test_library_assets import _client, _create_user, _login

DEVICE = "abcdefghijklmnopqrstuv0123456789"


def _png(size=(300, 200), colour=(200, 30, 30, 255), fmt="PNG") -> bytes:
    buf = io.BytesIO()
    Image.new(
        "RGBA" if fmt == "PNG" else "RGB", size, colour[: 4 if fmt == "PNG" else 3]
    ).save(buf, fmt)
    return buf.getvalue()


def _b64(data: bytes) -> dict:
    return {"image": base64.b64encode(data).decode()}


def _setup(tmp_path):
    conn, client = _client(tmp_path)
    client.app.dependency_overrides[session_auth.get_data_dir] = lambda: tmp_path
    _create_user(conn, "alice")
    return conn, client


def _upload(client, data=None, device=DEVICE):
    return client.put(f"/api/device-app/{device}", json=_b64(data or _png()))


def test_upload_makes_every_size_and_serves_without_login(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        response = _upload(client)
        assert response.status_code == 200, response.text
        info = response.json()
        client.post("/api/auth/logout")  # served with no session at all
        base = f"/api/device-app/icons/{info['key']}/{info['secret']}"
        for name, (px, kind) in device_icons.ICON_FILES.items():
            got = client.get(f"{base}/{name}")
            assert got.status_code == 200, name
            assert got.headers["content-type"] == "image/png"
            image = Image.open(io.BytesIO(got.content))
            assert image.size == (px, px)
            if kind != "any":
                assert image.mode == "RGB"  # no transparency on iOS / maskable
        assert (tmp_path / "device-icons" / info["key"]).is_dir()
        assert DEVICE not in info["key"]
    finally:
        conn.close()


def test_upload_needs_a_session_and_a_json_body(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        assert _upload(client).status_code == 401
        _login(client, "alice")
        assert (
            client.put(f"/api/device-app/{DEVICE}", content=_png()).status_code == 415
        )
        assert not (tmp_path / "device-icons").exists()
    finally:
        conn.close()


def test_rejects_bad_uploads(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        assert _upload(client, b"not an image").status_code == 415
        assert (
            _upload(client, b"<svg xmlns='http://www.w3.org/2000/svg'/>").status_code
            == 415
        )
        assert _upload(client, _png((32, 32))).status_code == 422
        assert _upload(
            client, b"x" * (device_icons.MAX_UPLOAD_BYTES + 1)
        ).status_code in (413, 422)
        assert (
            client.put(f"/api/device-app/{DEVICE}", json={"image": "***"}).status_code
            == 422
        )
        assert _upload(client, device="short").status_code == 422
        assert _upload(
            client, device="../../etc/passwd/................"
        ).status_code in (404, 405, 422)
        assert not (tmp_path / "device-icons").exists()
    finally:
        conn.close()


def test_rejects_huge_pixel_counts(tmp_path, monkeypatch):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        monkeypatch.setattr(device_icons, "MAX_SOURCE_PIXELS", 1000)
        assert _upload(client, _png((100, 100))).status_code == 413
    finally:
        conn.close()


def test_wrong_secret_or_key_or_name_404s_and_devices_are_separate(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        a = _upload(client).json()
        b = _upload(client, _png(colour=(10, 10, 200, 255)), device="Z" * 30).json()
        assert a["key"] != b["key"]
        name = "favicon-32x32.png"
        ok = f"/api/device-app/icons/{a['key']}/{a['secret']}/{name}"
        assert client.get(ok).status_code == 200
        for url in (
            f"/api/device-app/icons/{a['key']}/{b['secret']}/{name}",
            f"/api/device-app/icons/{a['key']}/{'x' * 32}/{name}",
            f"/api/device-app/icons/{'0' * 32}/{a['secret']}/{name}",
            f"/api/device-app/icons/{a['key']}/{a['secret']}/meta.json",
            f"/api/device-app/icons/{a['key']}/{a['secret']}/..%2Fmeta.json",
            f"/api/device-app/icons/../{a['secret']}/{name}",
        ):
            assert client.get(url).status_code == 404, url
    finally:
        conn.close()


def test_reupload_replaces_image_with_new_url_and_reset_deletes(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        first = _upload(client).json()
        second = _upload(client, _png(colour=(0, 200, 0, 255))).json()
        assert first["version"] != second["version"]
        assert first["secret"] != second["secret"]
        name = "favicon-32x32.png"
        assert (
            client.get(
                f"/api/device-app/icons/{first['key']}/{first['secret']}/{name}"
            ).status_code
            == 404
        )
        client.post("/api/auth/logout")  # reset works with no login
        assert client.request("DELETE", f"/api/device-app/{DEVICE}").status_code == 204
        assert (
            client.get(
                f"/api/device-app/icons/{second['key']}/{second['secret']}/{name}"
            ).status_code
            == 404
        )
        assert client.request("DELETE", f"/api/device-app/{DEVICE}").status_code == 204
    finally:
        conn.close()


def test_manifest_default_dark_custom_and_fallback(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        info = _upload(client).json()
        url = "/api/device-app/manifest.webmanifest"
        dark = client.get(url, params={"icon": "dark"})
        assert dark.headers["content-type"].startswith("application/manifest+json")
        assert dark.headers["cache-control"] == "no-cache"
        srcs = [i["src"] for i in dark.json()["icons"]]
        assert srcs and all(s.startswith("/app-icons/dark/") for s in srcs)
        assert {i["purpose"] for i in dark.json()["icons"]} == {"any", "maskable"}
        custom = client.get(
            url,
            params={
                "icon": "custom",
                "k": info["key"],
                "s": info["secret"],
                "v": info["version"],
            },
        ).json()
        assert len(custom["icons"]) == 4
        for icon in custom["icons"]:
            assert icon["src"].startswith(
                f"/api/device-app/icons/{info['key']}/{info['secret']}/"
            )
            assert icon["src"].endswith(f"?v={info['version']}")
            assert client.get(icon["src"]).status_code == 200
        # A wrong secret never leaks; it falls back to the default set.
        bad = client.get(
            url, params={"icon": "custom", "k": info["key"], "s": "x" * 30}
        ).json()
        assert all(i["src"].startswith("/icons/") for i in bad["icons"])
        assert custom["start_url"] == "/" == bad["start_url"]
    finally:
        conn.close()


def test_cleanup_removes_only_icons_unrequested_for_90_days(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        old = _upload(client).json()
        fresh = _upload(client, device="Y" * 30).json()
        root = tmp_path / "device-icons"
        meta_path = root / old["key"] / "meta.json"
        meta = json.loads(meta_path.read_text())
        meta["last_requested"] = time.time() - 91 * 86400
        meta_path.write_text(json.dumps(meta))
        assert device_icons.cleanup_stale(tmp_path) == 1
        assert not (root / old["key"]).exists()
        assert (root / fresh["key"]).is_dir()
        assert device_icons.cleanup_stale(tmp_path / "nope") == 0
    finally:
        conn.close()


def test_a_request_keeps_an_icon_alive(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _login(client, "alice")
        info = _upload(client).json()
        meta_path = tmp_path / "device-icons" / info["key"] / "meta.json"
        meta = json.loads(meta_path.read_text())
        meta["last_requested"] = time.time() - 89 * 86400
        meta_path.write_text(json.dumps(meta))
        assert (
            client.get(
                f"/api/device-app/icons/{info['key']}/{info['secret']}/favicon-16x16.png"
            ).status_code
            == 200
        )
        assert device_icons.cleanup_stale(tmp_path, now=time.time() + 5 * 86400) == 0
        assert device_icons.cleanup_stale(tmp_path, now=time.time() + 100 * 86400) == 1
    finally:
        conn.close()


def test_maskable_icon_keeps_art_inside_the_safe_zone():
    files = device_icons.render_upload(_png((200, 200), (255, 0, 0, 255)))
    image = Image.open(io.BytesIO(files["maskable-icon-512x512.png"]))
    assert image.getpixel((2, 2)) == image.getpixel((256, 256)) == (255, 0, 0)
