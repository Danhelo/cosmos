"""First-run setup (docs/specs/10-distribution.md): the setup code, `/api/setup`, the GitHub App manifest
flow against a fake GitHub, and the encrypted `site_secrets` it stores."""

from __future__ import annotations

import json
import logging
from datetime import timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from test_auth import API, GH, mock_github, start_login

from cosmos import MIN_CLI_VERSION, __version__, setup, site_secrets
from cosmos.cli import announce_setup
from cosmos.config import Settings
from cosmos.models import SiteSecret, User

MANIFEST_FILE = Path(__file__).resolve().parents[1] / "deploy" / "github-app-manifest.json"
FAKE_PEM = "fake-pem: not-a-real-key"
FAKE_APP = {
    "id": 123456,
    "slug": "cosmos-testserver",
    "name": "cosmos (testserver)",
    "owner": {"login": "my-org"},
    "html_url": "https://github.com/apps/cosmos-testserver",
    "client_id": "Iv1.fakeclientid",
    "client_secret": "fake-client-secret-value",
    "webhook_secret": "fake-webhook-secret-value",
    "pem": FAKE_PEM,
}


@pytest.fixture
def fresh(settings: Settings) -> Settings:
    """A server as it first starts: no GitHub sign-in configured, dev login off, no site admin."""
    return settings.model_copy(
        update={"github_client_id": "", "github_client_secret": "", "dev_login": False}
    )


@pytest.fixture
def code(db, settings: Settings) -> str:
    """The setup code a starting server prints."""
    found = setup.new_code(db, settings)
    assert found is not None
    return found


def claim(client: TestClient, code: str):
    return client.post("/api/setup/claim", json={"code": code})


# --- the setup code -------------------------------------------------------------------------


def test_a_server_without_a_site_admin_prints_a_code(db, settings: Settings, capsys) -> None:
    announce_setup(settings)
    printed = capsys.readouterr().err
    assert "http://testserver/setup" in printed and "works once" in printed
    code = next(word for word in printed.split() if word.count("-") == 3)
    assert len(setup.normalise_code(code)) == setup.CODE_LENGTH
    assert setup.claim(db, settings, code.lower().replace("-", " "))  # typed loosely, still the code


def test_no_code_once_a_site_admin_exists(db, settings: Settings, make_user, capsys) -> None:
    assert setup.new_code(db, settings) is not None
    make_user("root", "site_admin")
    announce_setup(settings)
    assert capsys.readouterr().err == ""
    assert db.get(SiteSecret, setup.CODE_KEY) is None  # the old code is gone with the setup
    listed = settings.model_copy(update={"admin_logins": "root"})
    db.execute(SiteSecret.__table__.delete())
    assert setup.new_code(db, listed) is None  # ADMIN_LOGINS set: nothing to claim


def test_each_start_replaces_the_code(db, settings: Settings) -> None:
    first = setup.new_code(db, settings)
    second = setup.new_code(db, settings)
    assert first != second
    assert not setup.claim(db, settings, first)
    assert setup.claim(db, settings, second)


def test_the_code_works_once_for_a_signed_in_user(new_client, code: str, db) -> None:
    uli = new_client("uli", "uploader")
    assert claim(uli, "WRONG-CODE-0000-0000").status_code == 403
    response = claim(uli, code)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["open"] is False and body["can_setup"] is True
    assert body["user"] == {"login": "uli", "site_admin": True}
    assert db.scalar(select(User.role).where(User.login == "uli")) == "site_admin"
    assert uli.get("/api/me").json()["site_role"] == "site_admin"
    again = claim(new_client("eve", "uploader"), code)
    assert again.status_code == 409  # a site admin exists: the server is set up
    assert db.scalar(select(SiteSecret.name)) is None


def test_an_expired_code_is_refused(new_client, db, settings: Settings, monkeypatch) -> None:
    monkeypatch.setattr(setup, "TTL", timedelta(seconds=-1))
    expired = setup.new_code(db, settings)
    assert claim(new_client("uli"), expired).status_code == 403


def test_without_sign_in_the_code_grants_this_browser(make_app, fresh: Settings, code: str, db) -> None:
    with TestClient(make_app(fresh)) as browser, TestClient(make_app(fresh)) as other:
        before = browser.get("/api/setup").json()
        assert before == {
            "open": True,
            "can_setup": False,
            "user": None,
            "sign_in": {"github": False, "dev": False},
        }
        response = claim(browser, code)
        assert response.status_code == 200, response.text
        assert setup.GRANT_COOKIE in response.cookies
        assert "httponly" in response.headers["set-cookie"].lower()
        state = response.json()
        assert state["can_setup"] is True and state["open"] is True
        assert state["github_app"]["source"] is None and state["projects"] is None
        assert state["manifest"]["redirect_url"] == "http://testserver/api/setup/github-app/callback"
        assert state["storage"]["backend"] == "disk" and state["storage"]["disk"]["total"] > 0
        assert browser.get("/api/setup").json()["can_setup"] is True

        assert claim(other, code).status_code == 403  # used: it works once
        assert other.get("/api/setup").json()["can_setup"] is False
        assert other.post("/api/setup/storage-check").status_code == 403
        stored = db.scalar(select(SiteSecret.value_enc).where(SiteSecret.name == setup.GRANT_KEY))
        assert browser.cookies[setup.GRANT_COOKIE] not in stored


def test_the_grant_makes_whoever_signs_in_the_site_admin(make_app, settings: Settings, code: str, db) -> None:
    with TestClient(make_app(settings)) as browser:
        assert claim(browser, code).status_code == 200
        response = browser.get("/auth/dev-login", params={"login": "founder"}, follow_redirects=False)
        assert response.status_code == 302
        assert setup.GRANT_COOKIE not in browser.cookies  # spent
        assert browser.get("/api/me").json()["site_role"] == "site_admin"
        state = browser.get("/api/setup").json()
        assert state["open"] is False and state["user"] == {"login": "founder", "site_admin": True}
        assert [p["slug"] for p in state["projects"]] == ["default"]
    assert db.scalar(select(SiteSecret.name)) is None


def test_github_sign_in_with_the_grant_works_even_when_only_admins_make_projects(
    make_app, settings: Settings, code: str, db
) -> None:
    """With PROJECT_CREATION=admin a user without a project cannot sign in, except the one setting up."""
    closed = settings.model_copy(update={"project_creation": "admin", "dev_login": False})
    with TestClient(make_app(closed)) as browser:
        assert claim(browser, code).status_code == 200
        state = start_login(browser)
        with respx.mock(assert_all_called=False) as router:
            mock_github(router, login="founder")
            response = browser.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert response.status_code == 302 and response.headers["location"] == "/setup"
        assert browser.get("/api/me").json()["site_role"] == "site_admin"
    assert db.scalar(select(User.role).where(User.login == "founder")) == "site_admin"


def test_refused_sign_in_points_at_setup_while_the_server_is_open(make_app, settings: Settings, db) -> None:
    closed = settings.model_copy(update={"project_creation": "admin", "dev_login": False})
    with TestClient(make_app(closed)) as browser:
        state = start_login(browser)
        with respx.mock(assert_all_called=False) as router:
            mock_github(router, login="stranger")
            page = browser.get(
                "/auth/callback",
                params={"code": "c", "state": state},
                headers={"accept": "text/html"},
                follow_redirects=False,
            )
    assert page.status_code == 403
    assert 'href="/setup"' in page.text and "no site admin yet" in page.text


def test_a_site_admin_signs_in_before_any_project_exists(make_app, settings: Settings, db, make_user) -> None:
    make_user("root", "site_admin")
    db.execute(text("UPDATE projects SET deleted_at = now()"))
    db.commit()
    closed = settings.model_copy(update={"project_creation": "admin", "dev_login": False})
    with TestClient(make_app(closed)) as browser:
        state = start_login(browser, "/")
        with respx.mock(assert_all_called=False) as router:
            mock_github(router, login="root")
            response = browser.get(
                "/auth/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert response.status_code == 302 and response.headers["location"] == "/projects/new"
        assert browser.get("/api/me").json()["site_role"] == "site_admin"


def test_browsers_of_a_new_server_are_sent_to_setup(make_app, fresh: Settings) -> None:
    with TestClient(make_app(fresh)) as client:
        page = client.get("/auth/login", headers={"accept": "text/html"}, follow_redirects=False)
        assert page.status_code == 302 and page.headers["location"] == "/setup"
        assert client.get("/auth/login").status_code == 503  # the CLI and scripts still get the error


# --- the GitHub App manifest flow -----------------------------------------------------------


def start_app(client: TestClient, owner: str | None = None) -> tuple[str, dict]:
    response = client.post("/api/setup/github-app", json={"owner": owner} if owner else {})
    assert response.status_code == 200, response.text
    body = response.json()
    return parse_qs(urlparse(body["action"]).query)["state"][0], body


def test_manifest_flow_stores_the_app(make_app, fresh: Settings, code: str, db, caplog) -> None:
    caplog.set_level(logging.DEBUG)
    with TestClient(make_app(fresh)) as browser:
        assert claim(browser, code).status_code == 200
        state, started = start_app(browser, owner="my-org")
        action = urlparse(started["action"])
        assert f"{action.scheme}://{action.netloc}{action.path}" == (
            f"{GH}/organizations/my-org/settings/apps/new"
        )
        manifest = json.loads(started["manifest"])
        assert manifest == setup.github_app_manifest("http://testserver")
        assert manifest["default_permissions"] == {
            "metadata": "read",
            "contents": "read",
            "checks": "write",
            "pull_requests": "write",
        }
        with respx.mock(assert_all_called=True) as router:
            conversion = router.post(f"{API}/app-manifests/the-code/conversions").respond(201, json=FAKE_APP)
            back = browser.get(
                "/api/setup/github-app/callback",
                params={"code": "the-code", "state": state},
                follow_redirects=False,
            )
        assert conversion.called
        assert back.status_code == 302 and back.headers["location"] == "/setup?github_app=created"

        app_state = browser.get("/api/setup").json()["github_app"]
        assert app_state["source"] == "setup"
        assert app_state["app_id"] == "123456" and app_state["slug"] == "cosmos-testserver"
        assert app_state["owner"] == "my-org"
        assert app_state["install_url"] == f"{GH}/apps/cosmos-testserver/installations/new"
        assert browser.get("/api/setup").json()["sign_in"]["github"] is True

        # sign-in now uses the stored App's client id
        login = browser.get("/auth/login", follow_redirects=False)
        assert login.status_code == 302
        assert parse_qs(urlparse(login.headers["location"]).query)["client_id"] == ["Iv1.fakeclientid"]

    rows = {row.name: row.value_enc for row in db.scalars(select(SiteSecret))}
    assert set(site_secrets.GITHUB_APP_SECRETS) <= set(rows)
    for secret in ("fake-client-secret-value", "fake-webhook-secret-value", "not-a-real-key"):
        assert not any(secret in value for value in rows.values())  # encrypted at rest
        assert secret not in caplog.text  # and never logged
    assert site_secrets.get(db, "github_app_private_key", fresh) == FAKE_PEM
    assert site_secrets.get(db, "github_webhook_secret", fresh) == "fake-webhook-secret-value"


def test_manifest_callback_checks_state_and_authority(make_app, fresh: Settings, code: str) -> None:
    with TestClient(make_app(fresh)) as browser, TestClient(make_app(fresh)) as stranger:
        assert claim(browser, code).status_code == 200
        state, _ = start_app(browser)
        with respx.mock(assert_all_called=False) as router:
            conversion = router.post(f"{API}/app-manifests/c/conversions").respond(201, json=FAKE_APP)
            wrong = browser.get(
                "/api/setup/github-app/callback",
                params={"code": "c", "state": "forged"},
                follow_redirects=False,
            )
            denied = stranger.get(
                "/api/setup/github-app/callback", params={"code": "c", "state": state}, follow_redirects=False
            )
        assert wrong.headers["location"] == "/setup?github_app=expired"
        assert denied.headers["location"] == "/setup?github_app=denied"
        assert not conversion.called
        assert stranger.post("/api/setup/github-app", json={}).status_code == 403


def test_a_refused_conversion_stores_nothing(make_app, fresh: Settings, code: str, db) -> None:
    with TestClient(make_app(fresh)) as browser:
        assert claim(browser, code).status_code == 200
        state, _ = start_app(browser)
        with respx.mock() as router:
            router.post(f"{API}/app-manifests/old/conversions").respond(404, json={"message": "Not Found"})
            back = browser.get(
                "/api/setup/github-app/callback",
                params={"code": "old", "state": state},
                follow_redirects=False,
            )
        assert back.headers["location"] == "/setup?github_app=failed"
    assert db.get(SiteSecret, "github_client_id") is None


def test_environment_variables_override_the_stored_app(make_app, settings: Settings, db, make_user) -> None:
    site_secrets.put(db, settings, {"github_client_id": "stored-id", "github_client_secret": "stored"})
    db.commit()
    make_user("root", "site_admin")
    with TestClient(make_app(settings)) as client:  # settings has COSMOS_GITHUB_CLIENT_ID=test-client-id
        login = client.get("/auth/login", follow_redirects=False)
        assert parse_qs(urlparse(login.headers["location"]).query)["client_id"] == ["test-client-id"]
    blank = settings.model_copy(update={"github_client_id": ""})
    assert site_secrets.overlay(db, blank).github_client_id == "stored-id"
    assert site_secrets.resolve(db, settings, "github_client_id") == "test-client-id"
    assert site_secrets.resolve(db, blank, "github_client_id") == "stored-id"


def test_secrets_under_another_secret_key_read_as_missing(db, settings: Settings, caplog) -> None:
    site_secrets.put(db, settings, {"github_client_secret": "fake-old-secret"})
    db.commit()
    rotated = settings.model_copy(update={"secret_key": "another-test-secret-key"})
    assert site_secrets.get(db, "github_client_secret", rotated) is None
    assert "github_client_secret" in caplog.text and "fake-old-secret" not in caplog.text
    assert site_secrets.get(db, "github_client_secret", settings) == "fake-old-secret"


def test_forget_the_stored_app(admin_client: TestClient, db, settings: Settings) -> None:
    site_secrets.put(db, settings, {"github_client_id": "stored-id", "github_app_slug": "x"})
    db.commit()
    state = admin_client.get("/api/setup").json()
    assert state["github_app"]["source"] == "environment"  # the test settings set a client id
    response = admin_client.delete("/api/setup/github-app")
    assert response.status_code == 200
    assert db.scalar(select(SiteSecret.name)) is None


# --- storage, contact, project ----------------------------------------------------------------


def test_storage_check(admin_client: TestClient, app, monkeypatch) -> None:
    checked = admin_client.post("/api/setup/storage-check")
    assert checked.status_code == 200, checked.text
    body = checked.json()
    assert body["ok"] is True and body["detail"] is None and body["backend"] == "disk"
    assert body["disk"]["total"] > 0 and body["warn_pct"] == 70
    assert not any(Path(body["location"]).iterdir())  # the probe file is gone

    def broken(key: str, data: bytes) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(app.state.blob_store, "put_bytes", broken)
    failed = admin_client.post("/api/setup/storage-check").json()
    assert failed["ok"] is False and failed["detail"].startswith("PermissionError")


def test_contact_email(make_app, settings: Settings, db, make_user, new_client) -> None:
    admin = new_client("ada", "admin")
    assert admin.put("/api/setup/contact", json={"email": "not an address"}).status_code == 422
    assert admin.put("/api/setup/contact", json={"email": "ops@example.org"}).json()["contact_email"] == (
        "ops@example.org"
    )
    closed = settings.model_copy(update={"project_creation": "admin", "dev_login": False})
    with TestClient(make_app(closed)) as browser:
        state = start_login(browser)
        with respx.mock(assert_all_called=False) as router:
            mock_github(router, login="stranger")
            page = browser.get(
                "/auth/callback",
                params={"code": "c", "state": state},
                headers={"accept": "text/html"},
                follow_redirects=False,
            )
    assert page.status_code == 403 and 'href="mailto:ops@example.org"' in page.text
    assert admin.put("/api/setup/contact", json={"email": ""}).json()["contact_email"] is None


def test_only_site_admins_see_the_projects_step(new_client) -> None:
    assert new_client("ada", "admin").get("/api/setup").json()["projects"][0]["slug"] == "default"
    uli = new_client("uli", "uploader").get("/api/setup").json()
    assert uli["open"] is False and uli["can_setup"] is False and "projects" not in uli


# --- versions, CSP, manifest file ---------------------------------------------------------------


def test_versions_in_health_me_and_api_headers(uploader_client: TestClient, client: TestClient) -> None:
    health = client.get("/healthz").json()
    assert health == {"ok": True, "version": __version__, "min_cli": MIN_CLI_VERSION}
    me = uploader_client.get("/api/me")
    assert me.json()["version"] == __version__ and me.json()["min_cli"] == MIN_CLI_VERSION
    assert me.headers["x-cosmos-version"] == __version__
    assert me.headers["x-cosmos-min-cli"] == MIN_CLI_VERSION


def test_whoami_answers_upload_tokens(client: TestClient, make_user, make_token, bearer) -> None:
    uli = make_user("uli", "uploader")
    upload = client.get("/api/whoami", headers=bearer(make_token(uli, "upload")))
    assert upload.status_code == 200
    assert upload.json() | {"version": None, "min_cli": None} == {
        "login": "uli",
        "via": "token",
        "scope": "upload",
        "project": "default",
        "projects": [{"slug": "default", "name": "default", "role": "uploader"}],
        "version": None,
        "min_cli": None,
    }
    assert client.get("/api/me", headers=bearer(make_token(uli, "upload"))).status_code == 403
    full = client.get("/api/whoami", headers=bearer(make_token(uli))).json()
    assert full["scope"] == "full" and full["project"] is None
    assert client.get("/api/whoami").status_code == 401


def test_spa_csp_lets_setup_post_the_manifest_to_github(make_app, settings: Settings, tmp_path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>cosmos</html>")
    with TestClient(make_app(settings.model_copy(update={"web_dist": dist}))) as client:
        csp = client.get("/setup").headers["content-security-policy"]
    assert "form-action 'self' https://github.com;" in csp


def test_deploy_manifest_is_the_one_setup_posts() -> None:
    assert json.loads(MANIFEST_FILE.read_text()) == setup.github_app_manifest("https://cosmos.example.org")
