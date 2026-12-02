"""#553 default ("main") library per user: migration, self-service pick,
admin pick limited to the user's libraries, and fallback."""

from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient

from photos_viewer import app_db, session_auth
from photos_viewer.main import create_app
from tests.test_library_assets import (
    _assign,
    _create_library,
    _create_user,
    _login,
)


def _setup(tmp_path):
    app = create_app()
    conn = app_db.connect(tmp_path / "data")
    app.dependency_overrides[session_auth.get_db] = lambda: conn
    app.dependency_overrides[session_auth.get_data_dir] = lambda: tmp_path
    client = TestClient(app, base_url="https://testserver")
    return conn, client


def test_migration_stores_default_only_for_single_library_users(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    real = app_db._MIGRATIONS
    app_db._MIGRATIONS = real[:-1]
    try:
        app_db.migrate(conn)
    finally:
        app_db._MIGRATIONS = real
    for name in ("one", "two", "none"):
        conn.execute(
            "INSERT INTO users (username, password_hash, role) VALUES (?, 'x', 'user')",
            (name,),
        )
    for n in ("A", "B"):
        conn.execute("INSERT INTO libraries (display_name, path) VALUES (?, ?)", (n, n))
    conn.executemany(
        "INSERT INTO library_assignments VALUES (?, ?)", [(1, 2), (2, 1), (2, 2)]
    )
    conn.commit()
    app_db.migrate(conn)
    got = {
        r["username"]: r["default_library_id"]
        for r in conn.execute("SELECT * FROM users")
    }
    assert got == {"one": 2, "two": None, "none": None}
    conn.close()


def test_me_default_is_first_library_until_chosen_and_user_can_pick(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        uid = _create_user(conn, "ann")
        a = _create_library(conn, "Alpha", path=tmp_path / "a")
        b = _create_library(conn, "Beta", path=tmp_path / "b")
        _assign(conn, uid, a)
        _assign(conn, uid, b)
        _login(client, "ann")
        assert client.get("/api/me").json()["default_library_id"] == a
        r = client.put("/api/me/default-library", json={"library_id": b})
        assert r.status_code == 204
        assert client.get("/api/me").json()["default_library_id"] == b
    finally:
        conn.close()


def test_user_cannot_pick_a_library_they_cannot_see(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        uid = _create_user(conn, "ann")
        a = _create_library(conn, "Alpha", path=tmp_path / "a")
        other = _create_library(conn, "Other", path=tmp_path / "o")
        _assign(conn, uid, a)
        _login(client, "ann")
        r = client.put("/api/me/default-library", json={"library_id": other})
        assert r.status_code == 404
        assert client.get("/api/me").json()["default_library_id"] == a
    finally:
        conn.close()


def test_unshared_or_deleted_default_falls_back(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        uid = _create_user(conn, "ann")
        a = _create_library(conn, "Alpha", path=tmp_path / "a")
        b = _create_library(conn, "Beta", path=tmp_path / "b")
        _assign(conn, uid, a)
        _assign(conn, uid, b)
        _login(client, "ann")
        client.put("/api/me/default-library", json={"library_id": b})
        conn.execute("DELETE FROM library_assignments WHERE library_id = ?", (b,))
        conn.commit()
        assert client.get("/api/me").json()["default_library_id"] == a
        _assign(conn, uid, b)  # re-shared: the stored choice still stands
        assert client.get("/api/me").json()["default_library_id"] == b
        conn.execute("DELETE FROM libraries WHERE id = ?", (b,))
        conn.commit()
        assert client.get("/api/me").json()["default_library_id"] == a
    finally:
        conn.close()


def test_admin_sets_default_only_among_users_libraries(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _create_user(conn, "root", role="admin")
        uid = _create_user(conn, "ann")
        a = _create_library(conn, "Alpha", path=tmp_path / "a")
        b = _create_library(conn, "Beta", path=tmp_path / "b")
        c = _create_library(conn, "Gamma", path=tmp_path / "c")
        _assign(conn, uid, a)
        _assign(conn, uid, b)
        _login(client, "root")
        users = {u["username"]: u for u in client.get("/api/admin/users").json()}
        assert users["ann"]["default_library_id"] == a
        assert users["root"]["default_library_id"] is None
        ok = client.patch("/api/admin/users/ann", json={"default_library_id": b})
        assert ok.status_code == 200 and ok.json()["default_library_id"] == b
        bad = client.patch("/api/admin/users/ann", json={"default_library_id": c})
        assert bad.status_code == 400
        assert (
            conn.execute(
                "SELECT default_library_id FROM users WHERE id = ?", (uid,)
            ).fetchone()[0]
            == b
        )
    finally:
        conn.close()


def test_non_admin_cannot_set_another_users_default(tmp_path):
    conn, client = _setup(tmp_path)
    try:
        _create_user(conn, "ann")
        _create_user(conn, "bob")
        _login(client, "ann")
        r = client.patch("/api/admin/users/bob", json={"default_library_id": 1})
        assert r.status_code == 403
    finally:
        conn.close()
