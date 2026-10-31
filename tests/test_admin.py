from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import func, select

import cosmos.api.admin as admin_module
from cosmos.api.admin import projected_months_to_warn
from cosmos.api.uploads import DiskUsage
from cosmos.models import User, WebSession


def test_stats(admin_client: TestClient, uploader_client: TestClient, upload_run, mockrun_dir, monkeypatch):
    slug = upload_run(uploader_client, mockrun_dir, {"sha": "abcdef1", "pr": 1})
    disk = DiskUsage(total=10**12, used=10**11, free=9 * 10**11)
    monkeypatch.setattr(admin_module, "disk_usage", lambda _: disk)
    stats = admin_client.get("/api/admin/stats").json()
    total = sum(p.stat().st_size for p in mockrun_dir.rglob("*") if p.is_file())
    assert stats["runs"] == 1
    assert stats["blobs_bytes"] == total
    assert stats["disk"] == {"total": 10**12, "used": 10**11, "free": 9 * 10**11, "pct": 10.0}
    name = admin_client.get(f"/api/runs/{slug}").json()["name"]
    assert stats["per_run"] == [{"slug": slug, "name": name, "project": "default", "bytes": total}]
    assert stats["per_project"] == [
        {
            "slug": "default",
            "name": "default",
            "bytes": total,
            "runs": 1,
            "members": 1,
            "last_run_at": stats["per_project"][0]["last_run_at"],
            "quota_bytes": 20 * 1024**3,
        }
    ]
    assert stats["per_project"][0]["last_run_at"]
    expected = round((0.7 * 10**12 - 10**11) / total, 1)
    assert stats["projected_months_to_warn"] == expected


def test_stats_on_real_disk(admin_client: TestClient):
    stats = admin_client.get("/api/admin/stats").json()
    assert stats["runs"] == 0 and stats["blobs_bytes"] == 0 and stats["per_run"] == []
    assert stats["disk"]["total"] > 0 and 0 <= stats["disk"]["pct"] <= 100
    assert stats["projected_months_to_warn"] in (None, 0.0)


def test_projection():
    assert projected_months_to_warn(used=50, total=100, warn_pct=70, bytes_per_month=10) == 2.0
    assert projected_months_to_warn(used=80, total=100, warn_pct=70, bytes_per_month=10) == 0.0
    assert projected_months_to_warn(used=50, total=100, warn_pct=70, bytes_per_month=0) is None


def test_admin_endpoints_require_admin(uploader_client: TestClient, client: TestClient):
    assert uploader_client.get("/api/admin/stats").status_code == 403
    assert client.get("/api/admin/stats").status_code == 401
    assert uploader_client.patch("/api/admin/users/1", json={"role": "site_admin"}).status_code == 403


def test_list_and_patch_users(admin_client: TestClient, uploader_client: TestClient, db):
    users = {u["login"]: u for u in admin_client.get("/api/admin/users").json()["items"]}
    assert set(users) == {"ada", "uli"}
    assert users["uli"]["role"] == "user" and users["uli"]["disabled"] is False
    assert users["uli"]["projects"] == [{"slug": "default", "role": "uploader", "source": "invite"}]
    assert users["ada"]["role"] == "site_admin" and users["ada"]["projects"] == []

    uli = users["uli"]["id"]
    patched = admin_client.patch(f"/api/admin/users/{uli}", json={"role": "site_admin"}).json()
    assert patched["role"] == "site_admin"
    me = uploader_client.get("/api/me").json()
    assert me["site_role"] == "site_admin" and me["role"] == "admin"
    assert uploader_client.get("/api/admin/users").status_code == 200
    assert admin_client.patch(f"/api/admin/users/{uli}", json={"role": "user"}).json()["role"] == "user"
    me = uploader_client.get("/api/me").json()
    assert me["site_role"] == "user" and me["role"] == "uploader"
    assert uploader_client.get("/api/admin/users").status_code == 403

    assert admin_client.patch(f"/api/admin/users/{uli}", json={"disabled": True}).json()["disabled"] is True
    assert db.scalar(select(func.count()).select_from(WebSession).where(WebSession.user_id == uli)) == 0
    assert uploader_client.get("/api/me").status_code == 401

    assert admin_client.patch("/api/admin/users/9999", json={"role": "user"}).status_code == 404
    assert admin_client.patch(f"/api/admin/users/{uli}", json={"role": "god"}).status_code == 422
    assert admin_client.patch(f"/api/admin/users/{uli}", json={"role": "viewer"}).status_code == 422


def test_admin_cannot_lock_self_out(admin_client: TestClient, db):
    ada = db.scalar(select(User).where(User.login == "ada"))
    assert admin_client.patch(f"/api/admin/users/{ada.id}", json={"role": "user"}).status_code == 400
    assert admin_client.patch(f"/api/admin/users/{ada.id}", json={"disabled": True}).status_code == 400
    assert admin_client.patch(f"/api/admin/users/{ada.id}", json={"role": "site_admin"}).status_code == 200


def test_admin_logins_cannot_be_demoted(make_app, settings, db):
    app = make_app(settings.model_copy(update={"admin_logins": "root"}))
    with TestClient(app) as ada, TestClient(app) as root:
        ada.get("/auth/dev-login", params={"login": "ada", "role": "admin"}, follow_redirects=False)
        root.get("/auth/dev-login", params={"login": "root"}, follow_redirects=False)
        root_id = db.scalar(select(User.id).where(User.login == "root"))
        refused = ada.patch(f"/api/admin/users/{root_id}", json={"role": "user"})
        assert refused.status_code == 400 and "COSMOS_ADMIN_LOGINS" in refused.json()["detail"]
