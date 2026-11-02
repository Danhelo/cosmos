"""First-run setup (docs/specs/10-distribution.md): the setup code, `/api/setup`, the GitHub App manifest
flow against a fake GitHub, and the encrypted `site_secrets` it stores."""

from __future__ import annotations

import json
import logging
import re
import threading
from datetime import timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
import respx
from fastapi.testclient import TestClient
from github_fake import CLIENT_ID
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session
from test_auth import API, GH, mock_github, start_login
from typer.testing import CliRunner

import cosmos
from cosmos import MIN_CLI_VERSION, __version__, cli, setup, site_secrets
from cosmos.api import app as app_module
from cosmos.api import setup as setup_api
from cosmos.auth import sign
from cosmos.cli import announce_setup
from cosmos.config import Settings
from cosmos.models import ProjectInvite, ProjectRepo, SiteSecret, User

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
    wrong = claim(uli, "WRONG-CODE-0000-0000")
    assert wrong.status_code == 403
    # the setup page shows the message as plain text: it says what to run without Markdown backticks
    assert (
        wrong.json()["detail"]
        == "wrong or expired setup code; run cosmos setup-code where the server runs for a new one"
    )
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


def test_of_two_claims_at_once_only_one_gets_the_code(db, engine: Engine, settings: Settings) -> None:
    """Two requests with the code at the same moment: the second waits for the first and finds no code,
    so only one person becomes the site admin (or gets the grant)."""
    code = setup.new_code(db, settings)
    with Session(engine) as first, Session(engine) as second:
        assert setup.claim(first, settings, code)  # not committed yet: the code's row stays locked
        outcome: dict[str, bool] = {}
        waiting = threading.Thread(target=lambda: outcome.update(second=setup.claim(second, settings, code)))
        waiting.start()
        waiting.join(timeout=1)
        assert waiting.is_alive()  # the second claim waits for the first one's transaction
        first.commit()
        waiting.join(timeout=10)
        second.rollback()
    assert outcome == {"second": False}
    assert db.get(SiteSecret, setup.CODE_KEY) is None


def test_the_grant_lasts_a_day_from_the_claim(make_app, fresh: Settings, db, monkeypatch) -> None:
    """SPEC: the grant cookie lives 24 hours from the claim, however old the code was."""
    code = setup.new_code(db, fresh)
    later = setup.utcnow() + timedelta(hours=23)
    monkeypatch.setattr(setup, "utcnow", lambda: later)
    monkeypatch.setattr(setup_api, "utcnow", lambda: later)
    with TestClient(make_app(fresh)) as browser:
        response = claim(browser, code)
    assert response.status_code == 200, response.text
    max_age = re.search(r"Max-Age=(\d+)", response.headers["set-cookie"])
    assert max_age is not None and int(max_age.group(1)) == int(setup.TTL.total_seconds())
    stored = setup._load(db, fresh, setup.GRANT_KEY)
    assert stored is not None and stored.expires_at == later + setup.TTL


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


def test_installing_the_app_lands_on_the_setup_page(client: TestClient) -> None:
    """With user authorization on install, GitHub ignores the setup URL and sends the browser to the
    callback URL with a code and no state. It lands on spec 02's /github/setup, which links the installed
    repositories to projects; the code is not used (nobody signs in)."""
    with respx.mock():  # any request to GitHub would fail the test
        response = client.get(
            "/auth/callback",
            params={"code": "c", "installation_id": "42", "setup_action": "install"},
            follow_redirects=False,
        )
    assert response.status_code == 302
    assert response.headers["location"] == "/github/setup?installation_id=42&setup_action=install"
    assert "set-cookie" not in response.headers
    assert client.get("/auth/callback", params={"code": "c"}).status_code == 400  # a sign-in needs its state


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
        assert manifest["public"] is True  # any account may install it; projects still decide who signs in
        assert manifest["default_permissions"] == {
            "metadata": "read",
            "contents": "read",
            "checks": "write",
            "issues": "write",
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
        assert app_state["source"] == "setup" and app_state["stored"] is True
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


def test_first_run_from_the_code_to_a_signed_in_site_admin(
    make_app, fresh: Settings, code: str, github
) -> None:
    """Spec 10's acceptance on a fresh server, against the fake GitHub: the code works once, the manifest flow
    stores the App, and the next sign-in, through that App, makes the browser's user the site admin."""
    github.add_user("founder")
    with TestClient(make_app(fresh)) as browser, TestClient(make_app(fresh)) as other:
        page = browser.get("/auth/login", headers={"accept": "text/html"}, follow_redirects=False)
        assert page.headers["location"] == "/setup"
        assert claim(browser, code).status_code == 200
        assert claim(other, code).status_code == 403  # once
        state, started = start_app(browser, owner="e2e-org")
        manifest = json.loads(started["manifest"])
        back = browser.get(
            manifest["redirect_url"],
            params={"code": github.create_app(manifest, "e2e-org"), "state": state},
            follow_redirects=False,
        )
        assert back.headers["location"] == "/setup?github_app=created"
        app_state = browser.get("/api/setup").json()
        assert app_state["github_app"]["source"] == "setup" and app_state["github_app"]["owner"] == "e2e-org"
        assert app_state["sign_in"]["github"] is True and app_state["user"] is None

        login = browser.get("/auth/login", params={"next": "/"}, follow_redirects=False)
        query = parse_qs(urlparse(login.headers["location"]).query)
        assert query["client_id"] == [CLIENT_ID]  # the stored App signs people in
        signed_in = browser.get(
            "/auth/callback",
            params={"code": github.authorize("founder"), "state": query["state"][0]},
            follow_redirects=False,
        )
        assert signed_in.status_code == 302 and signed_in.headers["location"] == "/setup"
        final = browser.get("/api/setup").json()
        assert final["open"] is False and final["user"] == {"login": "founder", "site_admin": True}
        assert claim(other, code).status_code == 409  # set up: nothing left to claim
    assert github.manifests == {}  # the code was converted, once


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


def test_codes_stay_out_of_the_access_log(make_app, fresh: Settings, caplog) -> None:
    """A manifest code is redeemed for the App's private key and secrets with nothing else, for an hour, and a
    callback that ends `denied`, `expired` or `failed` leaves it unspent: uvicorn's access log blanks the `code`
    of a query string (sign-in's too), as it blanks share tokens."""
    make_app(fresh)  # installs the access log's filter
    access = logging.getLogger("uvicorn.access")
    with caplog.at_level(logging.INFO):
        for path in (
            "/api/setup/github-app/callback?code=0a1b2c3d4e5f60718293&state=abc",
            "/auth/callback?state=xyz&code=9f8e7d6c5b4a&next=/",
            "/api/setup/github-app/callback?Code=MiXeDcAsE1234",
        ):
            access.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4", "GET", path, "1.1", 302)
        logging.getLogger("uvicorn.error").info("while serving /auth/callback?code=errorlog5678")
    for code in ("0a1b2c3d4e5f60718293", "9f8e7d6c5b4a", "MiXeDcAsE1234", "errorlog5678"):
        assert code not in caplog.text
    assert "/api/setup/github-app/callback?code=…&state=abc" in caplog.text
    assert "/auth/callback?state=xyz&code=…&next=/" in caplog.text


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


def test_the_setup_can_choose_a_private_app(make_app, fresh: Settings, code: str) -> None:
    with TestClient(make_app(fresh)) as browser:
        assert claim(browser, code).status_code == 200
        response = browser.post("/api/setup/github-app", json={"public": False})
        assert response.status_code == 200
        assert json.loads(response.json()["manifest"])["public"] is False


def test_an_oauth_app_in_the_environment_still_lets_the_setup_register_an_app(
    make_app, settings: Settings, code: str, db
) -> None:
    """v1's OAuth app (`COSMOS_GITHUB_CLIENT_ID` without an App id) is not a GitHub App: the setup says so and
    registers one, which waits until the OAuth app's variables are removed."""
    assert settings.github_client_id and not settings.github_app_id
    with TestClient(make_app(settings)) as browser:
        assert claim(browser, code).status_code == 200
        app_state = browser.get("/api/setup").json()["github_app"]
        assert app_state["source"] == "oauth" and app_state["stored"] is False
        state, _ = start_app(browser)
        with respx.mock(assert_all_called=True) as router:
            router.post(f"{API}/app-manifests/the-code/conversions").respond(201, json=FAKE_APP)
            back = browser.get(
                "/api/setup/github-app/callback",
                params={"code": "the-code", "state": state},
                follow_redirects=False,
            )
        assert back.headers["location"] == "/setup?github_app=created"
        app_state = browser.get("/api/setup").json()["github_app"]
        assert app_state["source"] == "oauth" and app_state["stored"] is True
        assert app_state["slug"] == "cosmos-testserver" and app_state["owner"] == "my-org"
        assert app_state["install_url"] is None  # its webhooks would not verify yet
        login = browser.get("/auth/login", follow_redirects=False)  # the OAuth app still signs people in
        assert parse_qs(urlparse(login.headers["location"]).query)["client_id"] == ["test-client-id"]
    switched = settings.model_copy(update={"github_client_id": "", "github_client_secret": ""})
    with TestClient(make_app(switched)) as browser:
        assert claim(browser, setup.new_code(db, switched)).status_code == 200
        app_state = browser.get("/api/setup").json()["github_app"]
        assert app_state["source"] == "setup"
        assert app_state["install_url"] == f"{GH}/apps/cosmos-testserver/installations/new"


def test_a_github_app_in_the_environment_hides_the_stored_one(
    make_app, settings: Settings, code: str, db
) -> None:
    site_secrets.put(db, settings, {"github_client_id": "stored-id", "github_app_slug": "x"})
    db.commit()
    with TestClient(make_app(settings.model_copy(update={"github_app_id": "99"}))) as browser:
        assert claim(browser, code).status_code == 200
        app_state = browser.get("/api/setup").json()["github_app"]
    assert app_state["source"] == "environment" and app_state["stored"] is False
    assert app_state["slug"] is None and app_state["install_url"] is None


def test_forget_the_stored_app(admin_client: TestClient, db, settings: Settings) -> None:
    site_secrets.put(db, settings, {"github_client_id": "stored-id", "github_app_slug": "x"})
    db.commit()
    state = admin_client.get("/api/setup").json()
    assert state["github_app"]["source"] == "oauth"  # the test settings set an OAuth app's client id
    assert state["github_app"]["stored"] is True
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


def test_a_token_bound_to_a_project_has_no_setup_authority(
    client: TestClient, db, settings: Settings, make_user, make_project, make_token, bearer
) -> None:
    """A site admin's token bound to one project acts in that project only: no setup steps, no list of the
    other projects, and none of the setup's writes (the access layer's `site_admin` is False for it)."""
    root = make_user("root", "site_admin")
    make_project("secret-beta")
    whole = bearer(make_token(root))
    assert [p["slug"] for p in client.get("/api/setup", headers=whole).json()["projects"]] == [
        "default",
        "secret-beta",
    ]

    bound = bearer(make_token(root, project="default"))
    assert [p["slug"] for p in client.get("/api/projects", headers=bound).json()["items"]] == ["default"]
    state = client.get("/api/setup", headers=bound).json()
    assert state["can_setup"] is False and "projects" not in state and "github_app" not in state
    assert state["user"] == {"login": "root", "site_admin": False}
    assert (
        client.put("/api/setup/contact", json={"email": "x@evil.example"}, headers=bound).status_code == 403
    )
    assert client.post("/api/setup/storage-check", headers=bound).status_code == 403
    assert client.post("/api/setup/github-app", json={}, headers=bound).status_code == 403
    site_secrets.put(db, settings, {"github_client_id": "stored-id"})
    db.commit()
    assert client.delete("/api/setup/github-app", headers=bound).status_code == 403

    # Even with a valid state cookie, GitHub's redirect stores no App for it.
    client.cookies.set(setup_api.APP_STATE_COOKIE, sign(settings, "setup-app", "the-state"))
    with respx.mock(assert_all_called=False) as router:
        conversion = router.post(f"{API}/app-manifests/c/conversions").respond(201, json=FAKE_APP)
        back = client.get(
            "/api/setup/github-app/callback",
            params={"code": "c", "state": "the-state"},
            headers=bound,
            follow_redirects=False,
        )
    assert back.headers["location"] == "/setup?github_app=denied" and not conversion.called
    assert site_secrets.get(db, "github_client_id", settings) == "stored-id"
    assert site_secrets.get(db, setup.CONTACT_KEY, settings) is None


def test_a_bound_token_cannot_claim_the_server(
    client: TestClient, db, settings: Settings, make_user, make_token, bearer
) -> None:
    uli = make_user("uli", "uploader")
    code = setup.new_code(db, settings)
    response = client.post(
        "/api/setup/claim", json={"code": code}, headers=bearer(make_token(uli, project="default"))
    )
    assert response.status_code == 403
    assert db.scalar(select(User.role).where(User.login == "uli")) == "user"
    assert setup.claim(db, settings, code)  # the code was not spent


def test_the_migrations_empty_project_is_a_placeholder(new_client, db) -> None:
    """The project the migration made counts as the "first project" step's to-do until someone uses it."""
    admin = new_client("ada", "admin")
    assert admin.get("/api/setup").json()["projects"] == [
        {
            "slug": "default",
            "name": "default",
            "runs": 0,
            "url": "http://testserver/p/default",
            "placeholder": True,
        }
    ]
    new_client("uli", "uploader")  # signing in adds a member: still the placeholder
    assert setup.placeholder_project(db) == 1

    # What the step does: create the first project, then delete the empty one.
    assert admin.post("/api/projects", json={"slug": "evals", "name": "Evals"}).status_code == 201
    assert admin.delete("/api/projects/default").status_code == 204
    assert admin.get("/api/setup").json()["projects"] == [
        {
            "slug": "evals",
            "name": "Evals",
            "runs": 0,
            "url": "http://testserver/p/evals",
            "placeholder": False,
        }
    ]


@pytest.mark.parametrize("change", ["rename", "describe", "repo", "invite"])
def test_a_used_first_project_is_no_placeholder(new_client, db, change: str) -> None:
    admin = new_client("ada", "admin")
    if change == "rename":
        assert admin.patch("/api/projects/default", json={"name": "Evals"}).status_code == 200
    elif change == "describe":
        assert admin.patch("/api/projects/default", json={"description": "Our evals"}).status_code == 200
    elif change == "repo":
        db.add(ProjectRepo(project_id=1, full_name="lab/evals"))
        db.commit()
    else:
        db.add(ProjectInvite(project_id=1, github_login="vera", role="viewer"))
        db.commit()
    assert setup.placeholder_project(db) is None
    assert admin.get("/api/setup").json()["projects"][0]["placeholder"] is False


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


def test_an_installed_package_serves_its_own_web_app(
    make_app, settings: Settings, tmp_path: Path, monkeypatch
) -> None:
    """`pip install 'cosmos-evals[server]'` has no checkout: the release puts the web app in the package."""
    packaged = tmp_path / "site-packages" / "cosmos" / "web"
    packaged.mkdir(parents=True)
    (packaged / "index.html").write_text("<html>packaged cosmos</html>")
    assert app_module.PACKAGED_WEB == Path(cosmos.__file__).resolve().parent / "web"
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(app_module, "CHECKOUT_WEB", tmp_path / "no-checkout")
    monkeypatch.setattr(app_module, "PACKAGED_WEB", packaged)
    with TestClient(make_app(settings.model_copy(update={"web_dist": None}))) as client:
        assert "packaged cosmos" in client.get("/setup").text


def test_serve_warns_when_it_has_no_web_app(settings: Settings, monkeypatch) -> None:
    import uvicorn

    started: list[str] = []
    monkeypatch.setattr(cli, "_settings", lambda: settings)  # its web_dist has no index.html
    monkeypatch.setattr(cli, "announce_setup", lambda _: None)
    monkeypatch.setattr(uvicorn, "run", lambda target, **_: started.append(target))
    result = CliRunner().invoke(cli.app, ["serve"])
    assert result.exit_code == 0, result.output
    assert "no web app found" in result.stderr and "COSMOS_WEB_DIST" in result.stderr
    assert started == ["cosmos.api.app:create_app"]


def test_deploy_manifest_is_the_one_setup_posts() -> None:
    assert json.loads(MANIFEST_FILE.read_text()) == setup.github_app_manifest("https://cosmos.example.org")
