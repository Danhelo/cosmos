from __future__ import annotations

import importlib
import re
from datetime import timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import respx
from conftest import dev_login
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from cosmos import MIN_CLI_VERSION, __version__, auth, filetypes
from cosmos.config import Settings
from cosmos.models import ApiToken, ProjectInvite, ProjectMember, ProjectRepo, User, WebSession

GH = "https://github.com"
API = "https://api.github.com"


def start_login(client: TestClient, next_url: str = "/runs/abc") -> str:
    response = client.get("/auth/login", params={"next": next_url}, follow_redirects=False)
    assert response.status_code == 302
    return parse_qs(urlparse(response.headers["location"]).query)["state"][0]


def mock_github(router: respx.MockRouter, login: str = "octo", repo_status: int | None = 200) -> respx.Route:
    router.post(f"{GH}/login/oauth/access_token").respond(json={"access_token": "gho_secret_token"})
    router.get(f"{API}/user").respond(
        json={"login": login, "id": 42, "name": "Octo Cat", "avatar_url": "https://a/x"}
    )
    return router.get(f"{API}/repos/org/repo").respond(repo_status or 200)


@pytest.fixture
def repo_settings(settings: Settings, db) -> Settings:
    """The first project linked to org/repo, as the migration does for COSMOS_ACCESS_REPO."""
    db.add(ProjectRepo(project_id=1, full_name="org/repo"))
    db.commit()
    return settings.model_copy(update={"access_repo": "org/repo"})


@pytest.fixture
def admin_mode(repo_settings: Settings) -> Settings:
    """Only site admins create projects: someone without a project cannot sign in."""
    return repo_settings.model_copy(update={"project_creation": "admin"})


@pytest.fixture
def repo_client(make_app, repo_settings: Settings):
    with TestClient(make_app(repo_settings)) as client:
        yield client


def test_login_redirects_to_github_with_state_cookie(make_app, settings: Settings):
    custom = settings.model_copy(update={"project_creation": "admin"})
    with TestClient(make_app(custom)) as client:
        response = client.get("/auth/login", params={"next": "//evil.example"}, follow_redirects=False)
    assert response.status_code == 302
    url = urlparse(response.headers["location"])
    query = parse_qs(url.query)
    assert f"{url.scheme}://{url.netloc}{url.path}" == f"{GH}/login/oauth/authorize"
    assert query["scope"] == ["read:user"]  # no repo links, and nobody may request a project
    assert query["redirect_uri"] == ["http://testserver/auth/callback"]
    assert auth.STATE_COOKIE in response.cookies


def test_login_requests_repo_scope_when_projects_can_be_requested(client: TestClient):
    response = client.get("/auth/login", follow_redirects=False)
    assert parse_qs(urlparse(response.headers["location"]).query)["scope"] == ["repo"]


def test_login_requests_repo_scope_when_access_repo_set(repo_client: TestClient):
    response = repo_client.get("/auth/login", follow_redirects=False)
    assert parse_qs(urlparse(response.headers["location"]).query)["scope"] == ["repo"]


def test_callback_with_repo_access_creates_session(repo_client: TestClient, db, repo_settings: Settings):
    state = start_login(repo_client)
    with respx.mock(assert_all_called=True) as router:
        repo_route = mock_github(router)
        response = repo_client.get(
            "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
        )
    assert response.status_code == 302, response.text
    assert response.headers["location"] == "/runs/abc"
    assert repo_route.called
    assert "HttpOnly" in response.headers["set-cookie"]
    assert repo_client.get("/api/me").json() == {
        "login": "octo",
        "name": "Octo Cat",
        "avatar_url": "https://a/x",
        "role": "uploader",
        "site_role": "user",
        "projects": [{"slug": "default", "name": "default", "role": "uploader"}],
        "project_creation": "approval",
        "pending_requests": None,
        "version": __version__,
        "min_cli": MIN_CLI_VERSION,
        "feedback_updates": 0,
        "new_feedback": None,
        "mcp": True,
        "oauth_dcr": True,
        "review_blind": False,
    }
    user = db.scalar(select(User).where(User.login == "octo"))
    assert user.gh_token_enc and "gho_secret_token" not in user.gh_token_enc
    assert auth.decrypt_token(repo_settings, user.gh_token_enc) == "gho_secret_token"
    assert user.access_checked_at is not None
    member = db.get(ProjectMember, (1, user.id))
    assert member.source == "repo" and member.role == "uploader" and member.checked_at is not None


def test_callback_keeps_the_public_github_email_for_notifications(repo_client: TestClient, db):
    """A login stores the account's public email (where notification emails go) while the user has none;
    once they set or clear an address themselves, logins leave it alone."""

    def login(email: str) -> User:
        state = start_login(repo_client)
        with respx.mock() as router:
            mock_github(router)
            router.get(f"{API}/user").respond(json={"login": "octo", "id": 42, "name": None, "email": email})
            response = repo_client.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert response.status_code == 302, response.text
        return db.scalar(select(User).where(User.login == "octo").execution_options(populate_existing=True))

    assert login("octo@example.org").email == "octo@example.org"
    assert login("new@example.org").email == "octo@example.org"
    # cleared on the settings page: no email any more, whatever GitHub says at the next login
    cleared = repo_client.put("/api/notifications/prefs", json={"email": ""})
    assert cleared.status_code == 200 and cleared.json()["email"] is None
    user = login("octo@example.org")
    assert user.email is None and user.email_chosen
    repo_client.put("/api/notifications/prefs", json={"email": "chosen@example.org"})
    assert login("new@example.org").email == "chosen@example.org"


def test_callback_without_any_project_is_refused_when_only_admins_create_projects(make_app, admin_mode, db):
    with TestClient(make_app(admin_mode)) as client:
        state = start_login(client)
        with respx.mock() as router:
            mock_github(router, repo_status=404)
            response = client.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert response.status_code == 403
        assert response.json()["detail"] == "You don't have access to any cosmos project (octo)"
        state = start_login(client)
        with respx.mock() as router:
            mock_github(router, repo_status=404)
            page = client.get(
                "/auth/callback",
                params={"code": "c", "state": state},
                headers={"accept": "text/html"},
                follow_redirects=False,
            )
        assert page.status_code == 403
        assert "You don&#x27;t have access to any cosmos project" in page.text and "invite" in page.text
    assert db.scalar(select(func.count()).select_from(User)) == 0


def test_callback_without_any_project_lands_on_the_request_form(repo_client: TestClient, db):
    state = start_login(repo_client)
    with respx.mock() as router:
        mock_github(router, repo_status=404)
        response = repo_client.get(
            "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
        )
    assert response.status_code == 302 and response.headers["location"] == "/projects/new"
    me = repo_client.get("/api/me").json()
    assert me["projects"] == [] and me["role"] is None and me["site_role"] == "user"
    assert repo_client.get("/api/runs").json()["items"] == []
    assert repo_client.get("/api/runs", params={"project": "default"}).status_code == 404


def test_callback_rejects_bad_state(repo_client: TestClient):
    start_login(repo_client)
    for state in ("forged", "f\u00f6rged"):  # non-ASCII is a 400 too, not a 500
        response = repo_client.get(
            "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
        )
        assert response.status_code == 400


def test_allowed_and_admin_logins_need_no_repo_access(make_app, admin_mode: Settings):
    custom = admin_mode.model_copy(update={"allowed_logins": "friend", "admin_logins": "Boss"})
    for login, role, site_role in (("friend", "uploader", "user"), ("boss", "admin", "site_admin")):
        with TestClient(make_app(custom)) as client:
            state = start_login(client)
            with respx.mock(assert_all_called=False) as router:
                mock_github(router, login=login, repo_status=404)
                response = client.get(
                    "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
                )
            assert response.status_code == 302 and response.headers["location"] == "/runs/abc"
            me = client.get("/api/me").json()
            assert (me["role"], me["site_role"]) == (role, site_role)


def test_no_repo_links_and_not_listed_is_refused_in_admin_mode(make_app, settings: Settings):
    custom = settings.model_copy(update={"project_creation": "admin"})
    with TestClient(make_app(custom)) as client:
        state = start_login(client)
        with respx.mock(assert_all_called=False) as router:
            repo_route = mock_github(router)
            response = client.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
    assert response.status_code == 403
    assert not repo_route.called  # no project links a repo


def test_pending_invite_lets_a_new_login_in(make_app, admin_mode: Settings, db):
    db.add(ProjectInvite(project_id=1, github_login="octo", role="viewer"))
    db.commit()
    with TestClient(make_app(admin_mode)) as client:
        state = start_login(client)
        with respx.mock() as router:
            mock_github(router, repo_status=404)
            response = client.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert response.status_code == 302
        assert client.get("/api/me").json()["projects"] == [
            {"slug": "default", "name": "default", "role": "viewer"}
        ]
    invite = db.scalar(select(ProjectInvite))
    db.refresh(invite)
    assert invite.accepted_at is not None


def test_github_failure_is_502(repo_client: TestClient):
    state = start_login(repo_client)
    with respx.mock() as router:
        router.post(f"{GH}/login/oauth/access_token").mock(side_effect=httpx.ConnectError("down"))
        response = repo_client.get(
            "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
        )
    assert response.status_code == 502


def _logged_in_with_stale_check(client, db, settings) -> User:
    """octo, a member of the first project through its repo link, last checked two hours ago."""
    user = auth.upsert_user(db, settings, "octo", github_id=42)
    db.flush()
    db.add(ProjectMember(project_id=1, user_id=user.id, role="uploader", source="repo"))
    user.gh_token_enc = auth.encrypt_token(settings, "gho_x")
    user.access_checked_at = auth.utcnow() - timedelta(hours=2)
    client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, settings, user))
    db.commit()
    return user


@pytest.fixture
def admin_mode_client(make_app, admin_mode: Settings):
    with TestClient(make_app(admin_mode)) as client:
        yield client


def test_hourly_recheck_revokes_session_on_lost_access(admin_mode_client, db, admin_mode):
    user = _logged_in_with_stale_check(admin_mode_client, db, admin_mode)
    with respx.mock() as router:
        router.get(f"{API}/repos/org/repo").respond(404)
        assert admin_mode_client.get("/api/me").status_code == 401
    assert db.scalar(select(func.count()).select_from(WebSession).where(WebSession.user_id == user.id)) == 0
    assert admin_mode_client.get("/api/me").status_code == 401


def test_hourly_recheck_removes_the_repo_membership_but_keeps_invites(
    repo_client, db, repo_settings, make_project
):
    user = _logged_in_with_stale_check(repo_client, db, repo_settings)
    other = make_project("other")
    db.add(ProjectMember(project_id=other.id, user_id=user.id, role="viewer", source="invite"))
    db.commit()
    with respx.mock() as router:
        router.get(f"{API}/repos/org/repo").respond(404)
        me = repo_client.get("/api/me").json()
    assert me["projects"] == [{"slug": "other", "name": "other", "role": "viewer"}]
    assert db.get(ProjectMember, (1, user.id)) is None
    assert repo_client.get("/api/projects/default").status_code == 404


def test_hourly_recheck_refreshes_timestamp(repo_client, db, repo_settings):
    user = _logged_in_with_stale_check(repo_client, db, repo_settings)
    with respx.mock() as router:
        route = router.get(f"{API}/repos/org/repo").respond(200)
        assert repo_client.get("/api/me").status_code == 200
        assert repo_client.get("/api/me").status_code == 200
    assert route.call_count == 1
    db.refresh(user)
    assert auth.utcnow() - user.access_checked_at < timedelta(minutes=1)


def test_dev_login_disabled(make_app, settings: Settings):
    for update in ({"dev_login": False}, {"public_url": "https://cosmos.example"}):
        custom = settings.model_copy(update=update)
        with TestClient(make_app(custom), base_url=custom.public_url) as client:
            assert client.get("/auth/dev-login", params={"login": "x"}).status_code == 404


def test_dev_login_and_logout(uploader_client: TestClient, db):
    assert uploader_client.get("/api/me").json()["login"] == "uli"
    assert uploader_client.post("/auth/logout").status_code == 204
    assert db.scalar(select(func.count()).select_from(WebSession)) == 0
    assert uploader_client.get("/api/me").status_code == 401


def test_tampered_session_cookie_rejected(client: TestClient, db, settings: Settings):
    client.get("/auth/dev-login", params={"login": "uli"}, follow_redirects=False)
    session_id = db.scalar(select(WebSession.id))
    client.cookies.set(auth.SESSION_COOKIE, f"{session_id}.forgedmac")
    assert client.get("/api/me").status_code == 401
    client.cookies.set(auth.SESSION_COOKIE, auth.sign(settings, "session", session_id))
    assert client.get("/api/me").status_code == 200


def test_expired_session_rejected(uploader_client: TestClient, db):
    db.execute(WebSession.__table__.update().values(expires_at=auth.utcnow() - timedelta(seconds=1)))
    db.commit()
    assert uploader_client.get("/api/me").status_code == 401


def test_disabled_user_refused(uploader_client: TestClient, db):
    db.execute(User.__table__.update().values(disabled=True))
    db.commit()
    assert uploader_client.get("/api/me").status_code == 403


def test_api_token_lifecycle(uploader_client: TestClient, client: TestClient, db):
    response = uploader_client.post("/api/tokens", json={"name": "laptop", "scope": "full"})
    assert response.status_code == 201
    token = response.json()["token"]
    assert re.fullmatch(r"cos_[a-z0-9]{8}_[a-z0-9]{32}", token)
    row = db.scalar(select(ApiToken))
    assert row.token_hash == auth.hash_token(token) and token not in row.token_hash

    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/me", headers=headers).json()["login"] == "uli"
    listed = uploader_client.get("/api/tokens").json()["items"]
    assert [t["name"] for t in listed] == ["laptop"] and "token" not in listed[0]
    db.refresh(row)
    assert row.last_used_at is not None

    assert uploader_client.delete(f"/api/tokens/{row.id}").status_code == 204
    assert client.get("/api/me", headers=headers).status_code == 401
    assert uploader_client.get("/api/tokens").json()["items"] == []


def test_upload_scope_token_limited_to_uploads(make_user, make_token, client: TestClient):
    token = make_token(make_user("ci", "uploader"), scope="upload")
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/me", headers=headers).status_code == 403
    assert client.get("/api/tokens", headers=headers).status_code == 403
    body = {"manifest": {}, "files": [{"path": "a.json", "sha256": "0" * 64, "size": 2}]}
    assert client.post("/api/uploads", json=body, headers=headers).status_code == 201


def test_invalid_bearer_token(client: TestClient):
    for token in ("garbage", "cos_abcdefgh_" + "x" * 32):
        assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_roles(viewer_client: TestClient, new_client):
    assert viewer_client.post("/api/tokens", json={"name": "ci", "scope": "upload"}).status_code == 422
    upload = {"name": "ci", "scope": "upload", "project": "default"}
    assert viewer_client.post("/api/tokens", json=upload).status_code == 403
    assert viewer_client.post("/api/tokens", json={"name": "read"}).status_code == 201
    body = {"manifest": {}, "files": [{"path": "a.json", "sha256": "0" * 64, "size": 2}]}
    assert viewer_client.post("/api/uploads", json=body).status_code == 403
    assert viewer_client.get("/api/admin/users").status_code == 403


def test_cannot_revoke_someone_elses_token(uploader_client: TestClient, new_client):
    token_id = uploader_client.post("/api/tokens", json={"name": "mine"}).json()["id"]
    other = new_client("mallory", "uploader")
    assert other.delete(f"/api/tokens/{token_id}").status_code == 404
    admin = new_client("ada", "admin")
    assert admin.delete(f"/api/tokens/{token_id}").status_code == 204


def test_validation_errors_have_string_detail(uploader_client: TestClient):
    response = uploader_client.post("/api/tokens", json={"name": ""})
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str)


def test_healthz_and_security_headers(client: TestClient):
    response = client.get("/healthz")
    assert response.json() == {
        "ok": True,
        "version": __version__,
        "min_cli": MIN_CLI_VERSION,
        "uploads": list(filetypes.UPLOAD_SUFFIXES),
    }
    assert filetypes.UPLOAD_SUFFIXES == (".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".md")
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "same-origin"
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    # run files and frame URLs may be framed by the app itself; nothing else may
    for path in ("/api/runs/abc12345/files/report.html", "/api/frames/t/report.html"):
        assert client.get(path).headers["x-frame-options"] == "SAMEORIGIN"
    assert client.get("/api/framesx/t").headers["x-frame-options"] == "DENY"


def test_report_routers_mounted_private_and_shared():
    from fastapi import APIRouter

    from cosmos.api import frames, pages, reports
    from cosmos.api.app import ROUTERS

    for module in (reports, frames, pages):
        name = module.__name__.rsplit(".", 1)[1]
        assert name in ROUTERS and f"{name}:shared_router" in ROUTERS
        assert isinstance(module.router, APIRouter)
        assert module.shared_router.prefix == "/api/shared/{token}"
    # every entry, `module` or `module:name`, names a router `_include` can mount
    for entry in ROUTERS:
        module_name, _, attribute = entry.partition(":")
        module = importlib.import_module(f"cosmos.api.{module_name}")
        assert isinstance(getattr(module, attribute or "router"), APIRouter), entry


def test_spa_served_with_fallback(make_app, settings: Settings, tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>cosmos</html>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    with TestClient(make_app(settings.model_copy(update={"web_dist": dist}))) as client:
        page = client.get("/runs/abc12345")
        assert page.status_code == 200 and "cosmos" in page.text
        # v1 links keep opening: /runs/<slug> and /samples/<id> (its #msg-<seq> stays in the browser)
        assert client.get("/samples/42").text == "<html>cosmos</html>"
        assert "script-src 'self'" in page.headers["content-security-policy"]
        assert page.headers["x-frame-options"] == "DENY"
        assert client.get("/assets/app.js").text == "console.log(1)"
        assert client.get("/").text == "<html>cosmos</html>"
        assert client.get("/../../etc/passwd").text == "<html>cosmos</html>"
        missing = client.get("/api/does-not-exist")
        assert missing.status_code == 404 and missing.json() == {"detail": "Not Found"}
        assert client.get("/auth/nope").status_code == 404
        assert client.get("/api/me").status_code == 401
        assert client.get("/healthz").json()["ok"] is True


@pytest.mark.parametrize(
    ("update", "flags"),
    [({}, (True, True)), ({"oauth_dcr": False}, (True, False)), ({"mcp": False}, (False, False))],
)
def test_me_says_whether_mcp_and_registration_are_on(make_app, settings: Settings, update, flags):
    """The connect guides read these: with MCP off nothing registers, whatever COSMOS_OAUTH_DCR says."""
    with TestClient(make_app(settings.model_copy(update=update))) as client:
        dev_login(client, "vera", "viewer")
        me = client.get("/api/me").json()
        assert (me["mcp"], me["oauth_dcr"]) == flags


def test_guide_screenshots_are_images_and_its_routes_the_app(make_app, settings: Settings, tmp_path):
    """`/guide` and `/guide/agents` are pages of the app although `guide/` holds its screenshots, which are
    served as WebP (under nosniff a wrong type would not show)."""
    dist = tmp_path / "dist"
    (dist / "guide").mkdir(parents=True)
    (dist / "index.html").write_text("<html>cosmos</html>")
    (dist / "guide" / "runs-light.webp").write_bytes(b"RIFF\x00\x00\x00\x00WEBPVP8 ")
    with TestClient(make_app(settings.model_copy(update={"web_dist": dist}))) as client:
        for path in ("/guide", "/guide/", "/guide/agents"):
            assert client.get(path).text == "<html>cosmos</html>", path
        shot = client.get("/guide/runs-light.webp")
        assert shot.status_code == 200 and shot.headers["content-type"] == "image/webp"
        assert shot.headers["x-content-type-options"] == "nosniff"


def test_spa_index_has_no_inline_scripts():
    """The SPA is served with script-src 'self', which blocks inline <script> blocks in index.html."""
    index = (Path(__file__).resolve().parents[1] / "web" / "index.html").read_text()
    scripts = re.findall(r"<script\b([^>]*)>(.*?)</script>", index, flags=re.DOTALL)
    assert scripts and all("src=" in attrs and not body.strip() for attrs, body in scripts)


def test_spa_index_describes_cosmos_to_previews_and_without_javascript():
    """A pasted link and a home screen show what cosmos is (the brand card and icon are in web/public, and
    the server adds og:image), and a browser without JavaScript says it needs it."""
    web = Path(__file__).resolve().parents[1] / "web"
    index = (web / "index.html").read_text()
    assert '<meta name="description" content="cosmos is a place to share and read Inspect eval logs' in index
    assert '<meta property="og:description"' in index
    assert '<meta name="twitter:card" content="summary_large_image" />' in index
    assert '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />' in index
    assert "<noscript>cosmos is a web app and needs JavaScript." in index
    for name, size in (("og.png", (1200, 630)), ("apple-touch-icon.png", (180, 180))):
        png = (web / "public" / name).read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n"
        assert (int.from_bytes(png[16:20], "big"), int.from_bytes(png[20:24], "big")) == size, name


def test_api_schema_needs_login_and_has_no_cdn_doc_pages(client: TestClient, viewer_client: TestClient):
    assert client.get("/api/docs").status_code == 404
    assert client.get("/api/openapi.json").status_code == 401
    assert viewer_client.get("/api/openapi.json").json()["info"]["title"] == "cosmos"


# --- access policy on every request -----------------------------------------------------------


def _session_client(app, db, settings: Settings, user: User) -> TestClient:
    client = TestClient(app)
    client.cookies.set(auth.SESSION_COOKIE, auth.create_session(db, settings, user))
    db.commit()
    return client


def test_allowlist_only_instance_revokes_users_removed_from_the_list(make_app, settings, db, make_token):
    custom = settings.model_copy(
        update={"dev_login": False, "allowed_logins": "alice", "project_creation": "admin"}
    )
    app = make_app(custom)
    carol = auth.upsert_user(db, custom, "carol", github_id=7)
    carol.gh_token_enc = auth.encrypt_token(custom, "gho_carol")
    token = make_token(carol)
    session = _session_client(app, db, custom, carol)
    with TestClient(app) as anon:
        assert anon.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    assert session.get("/api/me").status_code == 401
    db.refresh(carol)
    assert carol.gh_token_enc is None
    assert db.scalar(select(func.count()).select_from(WebSession)) == 0

    alice = auth.upsert_user(db, custom, "alice", github_id=8)
    assert _session_client(app, db, custom, alice).get("/api/me").status_code == 200


def test_missing_or_undecryptable_github_token_requires_a_new_login(make_app, repo_settings, db, make_token):
    custom = repo_settings.model_copy(update={"dev_login": False})
    app = make_app(custom)
    octo = auth.upsert_user(db, custom, "octo", github_id=42)
    db.flush()
    db.add(ProjectMember(project_id=1, user_id=octo.id, role="uploader", source="repo"))
    octo.gh_token_enc = auth.encrypt_token(custom.model_copy(update={"secret_key": "old-key"}), "gho_x")
    octo.access_checked_at = auth.utcnow()
    db.commit()
    headers = {"Authorization": f"Bearer {make_token(octo)}"}
    with respx.mock(assert_all_called=False) as router, TestClient(app) as client:
        route = router.get(f"{API}/repos/org/repo").respond(200)
        response = client.get("/api/me", headers=headers)
        assert response.status_code == 401 and "log in with GitHub again" in response.json()["detail"]
        octo.gh_token_enc = None
        db.commit()
        assert client.get("/api/me", headers=headers).status_code == 401
        assert not route.called
        octo.gh_token_enc = auth.encrypt_token(custom, "gho_x")
        db.commit()
        assert client.get("/api/me", headers=headers).status_code == 200


def test_lost_repo_access_forgets_the_github_token(admin_mode_client, db, admin_mode):
    user = _logged_in_with_stale_check(admin_mode_client, db, admin_mode)
    with respx.mock() as router:
        router.get(f"{API}/repos/org/repo").respond(404)
        assert admin_mode_client.get("/api/me").status_code == 401
    db.refresh(user)
    assert user.gh_token_enc is None and user.access_checked_at is None


def test_disabling_a_user_forgets_the_github_token(admin_client, db, settings, make_user):
    bob = make_user("bob", gh_token_enc=auth.encrypt_token(settings, "gho_bob"))
    assert admin_client.patch(f"/api/admin/users/{bob.id}", json={"disabled": True}).status_code == 200
    db.refresh(bob)
    assert bob.gh_token_enc is None


def test_logout_forgets_the_github_token_when_nothing_else_uses_it(uploader_client, db, settings, make_token):
    user = db.scalar(select(User).where(User.login == "uli"))
    user.gh_token_enc = auth.encrypt_token(settings, "gho_uli")
    db.commit()
    token = make_token(user)
    assert uploader_client.post("/auth/logout").status_code == 204
    db.refresh(user)
    assert user.gh_token_enc is not None  # the API token still needs the access re-check
    db.execute(
        ApiToken.__table__.update()
        .where(ApiToken.prefix == token.split("_")[1])
        .values(revoked_at=auth.utcnow())
    )
    db.commit()
    dev_client = TestClient(uploader_client.app)
    dev_client.get("/auth/dev-login", params={"login": "uli"}, follow_redirects=False)
    assert dev_client.post("/auth/logout").status_code == 204
    db.refresh(user)
    assert user.gh_token_enc is None


# --- users are matched by GitHub id -----------------------------------------------------------


def _github_login(client: TestClient, login: str, github_id: int):
    state = start_login(client)
    with respx.mock(assert_all_called=False) as router:
        router.post(f"{GH}/login/oauth/access_token").respond(json={"access_token": "gho_t"})
        router.get(f"{API}/user").respond(json={"login": login, "id": github_id, "name": None})
        return client.get("/auth/callback", params={"code": "c", "state": state}, follow_redirects=False)


def test_reregistered_login_does_not_inherit_the_old_account(make_app, settings, db):
    custom = settings.model_copy(update={"allowed_logins": "dana"})
    with TestClient(make_app(custom)) as client:
        assert _github_login(client, "dana", 1).status_code == 302
        old = db.scalar(select(User).where(User.login == "dana"))
        old.role = "site_admin"
        db.commit()
        # the original account renamed itself; someone else registered "dana", which ALLOWED_LOGINS lists
        # for the account first seen with it, not for them
        assert _github_login(client, "dana", 2).status_code == 302
        assert client.get("/api/me").json()["role"] is None
    db.refresh(old)
    assert old.login == "dana~1" and old.role == "site_admin"
    new = db.scalar(select(User).where(User.login == "dana"))
    assert new.github_id == 2 and new.id != old.id


def test_renamed_account_keeps_its_row(make_app, settings, db):
    custom = settings.model_copy(update={"allowed_logins": "erin,erin2"})
    with TestClient(make_app(custom)) as client:
        assert _github_login(client, "erin", 5).status_code == 302
        first = db.scalar(select(User).where(User.login == "erin"))
        assert _github_login(client, "erin2", 5).status_code == 302
    db.refresh(first)
    assert first.login == "erin2"
    assert db.scalar(select(func.count()).select_from(User)) == 1


def test_precreated_admin_is_adopted_on_first_github_login(make_app, settings, db):
    auth.upsert_user(db, settings, "fran", role="site_admin")
    db.commit()
    custom = settings.model_copy(update={"allowed_logins": "fran"})
    with TestClient(make_app(custom)) as client:
        assert _github_login(client, "fran", 9).status_code == 302
        assert client.get("/api/me").json()["role"] == "admin"
    assert db.scalar(select(User.github_id).where(User.login == "fran")) == 9


# --- configuration, hosts and CSRF ------------------------------------------------------------


@pytest.mark.parametrize(
    "fields",
    [
        {"public_url": "HTTPS://cosmos.example"},
        {"github_client_id": "id"},
        {"dev_login": False},
    ],
)
def test_secret_key_required_outside_local_dev_login(fields):
    base = {"dev_login": True, "github_client_id": "", "public_url": "http://localhost:8000"}
    with pytest.raises(ValueError, match="COSMOS_SECRET_KEY is required"):
        Settings(_env_file=None, secret_key="", **{**base, **fields})
    dev = Settings(_env_file=None, secret_key="", **base)
    assert dev.secret_key and dev.dev_login_enabled
    assert Settings(_env_file=None, secret_key="k" * 32, public_url="HTTPS://Cosmos.Example/").public_url == (
        "https://cosmos.example"
    )


def test_unknown_host_is_refused(client: TestClient):
    assert (
        client.get(
            "/auth/dev-login", params={"login": "x"}, headers={"host": "rebind.attacker.example:8000"}
        ).status_code
        == 400
    )
    assert client.get("/healthz", headers={"host": "127.0.0.1:8000"}).status_code == 200


def test_cross_origin_cookie_writes_are_refused(admin_client: TestClient, make_token, db):
    evil = {"origin": "https://evil.danhelo.com"}
    assert admin_client.post("/api/tokens", json={"name": "x"}, headers=evil).status_code == 403
    assert admin_client.post("/auth/logout", headers={"sec-fetch-site": "same-site"}).status_code == 403
    assert (
        admin_client.post(
            "/api/tokens", json={"name": "x"}, headers={"origin": "http://testserver"}
        ).status_code
        == 201
    )
    assert (
        admin_client.post(
            "/api/tokens", json={"name": "y"}, headers={"sec-fetch-site": "same-origin"}
        ).status_code
        == 201
    )
    assert admin_client.get("/api/me", headers=evil).status_code == 200
    token = make_token(db.scalar(select(User).where(User.login == "ada")))
    bearer = {"Authorization": f"Bearer {token}", **evil}
    assert (
        TestClient(admin_client.app).post("/api/tokens", json={"name": "z"}, headers=bearer).status_code
        == 201
    )


def test_signed_out_page_and_html_login_fallback(make_app, settings, make_user):
    make_user("root", "site_admin")  # set up already: without one, browsers go to /setup instead
    custom = settings.model_copy(update={"github_client_id": ""})
    with TestClient(make_app(custom)) as client:
        page = client.get("/auth/signed-out")
        assert page.status_code == 200 and "Signed out" in page.text and "/auth/dev-login" in page.text
        html = client.get("/auth/login", params={"next": "/runs/x"}, headers={"accept": "text/html"})
        assert html.status_code == 503 and "next=%2Fruns%2Fx" in html.text
        assert client.get("/auth/login").json()["detail"].startswith("GitHub login is not configured")


def test_sign_in_page_is_the_front_door(client: TestClient):
    """A signed-out browser lands here: what cosmos is, this server, GitHub sign-in carrying `next`, dev
    login only because it is on, and the README."""
    page = client.get("/auth/sign-in", params={"next": "/runs/x?tab=1"})
    assert page.status_code == 200
    assert page.headers["cache-control"] == "no-store"
    assert "<h1>Sign in to cosmos</h1>" in page.text and "Inspect eval logs" in page.text
    assert "<strong>testserver</strong>" in page.text
    assert (
        'class="button button-primary" href="/auth/login?next=%2Fruns%2Fx%3Ftab%3D1">Sign in with GitHub'
        in (page.text)
    )
    assert "/auth/dev-login?login=dev&amp;next=%2Fruns%2Fx%3Ftab%3D1" in page.text
    assert 'href="https://github.com/Danhelo/cosmos#readme"' in page.text
    assert "//evil.example" not in client.get("/auth/sign-in", params={"next": "//evil.example"}).text


def test_sign_in_page_hides_dev_login_when_it_is_off(make_app, settings: Settings):
    with TestClient(make_app(settings.model_copy(update={"dev_login": False}))) as client:
        page = client.get("/auth/sign-in")
    assert page.status_code == 200 and "Sign in with GitHub" in page.text
    assert "dev-login" not in page.text


def test_sign_in_page_sends_a_signed_in_browser_on(client: TestClient):
    dev_login(client, "ada")
    response = client.get("/auth/sign-in", params={"next": "/runs/x"}, follow_redirects=False)
    assert response.status_code == 302 and response.headers["location"] == "/runs/x"


def test_sign_in_page_without_any_sign_in_hands_over_to_login(make_app, settings: Settings):
    custom = settings.model_copy(update={"github_client_id": "", "dev_login": False})
    with TestClient(make_app(custom)) as client:
        response = client.get("/auth/sign-in", params={"next": "/runs/x"}, follow_redirects=False)
    assert response.status_code == 302 and response.headers["location"] == "/auth/login?next=%2Fruns%2Fx"
