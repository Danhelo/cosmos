"""The GitHub App (docs/specs/02-github-app.md): signing in and refreshing user tokens, the repo-access check,
webhooks and the installation events, the setup page, repo CI settings, pin on merge and `create_issue`.

GitHub is `tests/github_fake.py` on a respx router: nothing reaches the network. Uploads from CI and check
runs are in test_github_ci.py.
"""

from __future__ import annotations

import json
import uuid
from datetime import timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from conftest import FIXTURES, dev_login, upload
from conftest import github_sign_in as sign_in
from fastapi.testclient import TestClient
from github_fake import APP_SLUG, CLIENT_ID, FakeGitHub, sign_webhook
from sqlalchemy import Engine, create_engine, delete, func, make_url, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from cosmos import auth, cli, feedback, jobs, mail, migrations, notifications, projects, setup, site_secrets
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.github_app import client as app_client_module
from cosmos.github_app import installations, webhooks
from cosmos.github_app.client import AppNotConfigured
from cosmos.github_app.credentials import CredentialsError, auth_mode, github_credentials
from cosmos.github_app.issues import create_issue
from cosmos.models import (
    Commit,
    GitHubDelivery,
    GitHubInstallation,
    Job,
    LoginPin,
    Project,
    ProjectMember,
    ProjectRepo,
    Run,
    User,
    WebSession,
)
from cosmos.projects import grant
from cosmos.worker import run_worker

INSTALLATION = 9


@pytest.fixture
def world(github: FakeGitHub, db: Session) -> FakeGitHub:
    """org/evals (private, the App installed) linked to the first project; octo pushes to it, to org/other and
    to the public org/open."""
    evals = github.add_repo("org/evals", repo_id=11)
    github.add_repo("org/other", repo_id=12)
    github.add_repo("org/secret", repo_id=13)
    github.add_repo("org/open", repo_id=14, private=False)
    github.add_repo("org/open-no-app", repo_id=15, private=False)
    github.add_repo("org/no-app", repo_id=16)
    github.install(INSTALLATION, "org", ["org/evals", "org/other", "org/secret", "org/open"])
    github.add_user(
        "octo", reads=("org/open-no-app", "org/no-app"), writes=("org/evals", "org/other", "org/open")
    )
    db.add(
        ProjectRepo(
            project_id=1, full_name="org/evals", github_repo_id=evals["id"], installation_id=INSTALLATION
        )
    )
    db.add(GitHubInstallation(id=INSTALLATION, account_login="org", account_type="Organization"))
    db.commit()
    return github


@pytest.fixture
def app_client(make_app, app_settings: Settings, world: FakeGitHub):
    """Signed in only through the App (no dev login, which would excuse a missing GitHub token)."""
    with TestClient(make_app(app_settings.model_copy(update={"dev_login": False}))) as client:
        yield client


def octo(db: Session) -> User:
    user = db.scalar(select(User).where(User.login == "octo"))
    db.refresh(user)
    return user


def deliver(
    client: TestClient, event: str, payload: dict, *, delivery: str | None = None, signature: str | None = ""
):
    body = json.dumps(payload).encode()
    headers = {
        "X-GitHub-Event": event,
        "X-GitHub-Delivery": str(uuid.uuid4()) if delivery is None else delivery,
    }
    if signature is not None:
        headers["X-Hub-Signature-256"] = signature or sign_webhook(body)
    return client.post("/api/github/webhook", content=body, headers=headers)


def links(db: Session) -> dict[str, tuple[bool, int | None]]:
    db.expire_all()
    return {link.full_name: (link.active, link.installation_id) for link in db.scalars(select(ProjectRepo))}


# --- signing in -----------------------------------------------------------------------------


def test_login_asks_the_app_without_a_scope(app_client: TestClient):
    response = app_client.get("/auth/login", follow_redirects=False)
    url = urlparse(response.headers["location"])
    query = parse_qs(url.query)
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://github.com/login/oauth/authorize"
    assert query["client_id"] == [CLIENT_ID] and "scope" not in query


def test_callback_stores_expiring_tokens_encrypted(app_client, world, db, app_settings):
    sign_in(app_client, world)
    assert app_client.get("/api/me").json()["projects"] == [
        {"slug": "default", "name": "default", "role": "uploader"}
    ]
    user = octo(db)
    token = auth.decrypt_token(app_settings, user.gh_token_enc)
    refresh = auth.decrypt_token(app_settings, user.gh_refresh_enc)
    assert token in world.access_tokens and refresh in world.refresh_tokens
    assert token not in user.gh_token_enc and refresh not in user.gh_refresh_enc
    remaining = user.gh_token_expires_at - auth.utcnow()
    assert timedelta(hours=7, minutes=59) < remaining <= timedelta(hours=8)
    assert user.gh_refresh_expires_at - auth.utcnow() > timedelta(days=170)
    assert db.get(ProjectMember, (1, user.id)).source == "repo"


def test_a_token_about_to_expire_is_refreshed(app_client, world, db, app_settings):
    sign_in(app_client, world)
    user = octo(db)
    old_token, old_refresh = (
        auth.decrypt_token(app_settings, v) for v in (user.gh_token_enc, user.gh_refresh_enc)
    )
    user.gh_token_expires_at = auth.utcnow() + timedelta(minutes=4)
    user.access_checked_at = None
    db.commit()
    assert app_client.get("/api/me").status_code == 200
    user = octo(db)
    token = auth.decrypt_token(app_settings, user.gh_token_enc)
    assert token != old_token and token in world.access_tokens
    assert old_refresh not in world.refresh_tokens  # GitHub retired it
    assert auth.decrypt_token(app_settings, user.gh_refresh_enc) in world.refresh_tokens
    assert user.gh_token_expires_at - auth.utcnow() > timedelta(hours=7)
    assert user.access_checked_at is not None


def test_a_refused_refresh_means_signing_in_again(app_client, world, db):
    sign_in(app_client, world)
    user = octo(db)
    user.gh_token_expires_at = auth.utcnow() - timedelta(minutes=1)
    user.access_checked_at = None
    db.commit()
    world.refuse_refresh = True
    response = app_client.get("/api/me")
    assert response.status_code == 401 and "log in with GitHub again" in response.json()["detail"]
    user = octo(db)
    assert user.gh_token_enc is None and user.gh_refresh_enc is None
    assert db.scalar(select(func.count()).select_from(WebSession)) == 0


def test_github_down_during_a_refresh_keeps_the_session(app_client, world, db, app_settings):
    sign_in(app_client, world)
    user = octo(db)
    old = auth.decrypt_token(app_settings, user.gh_token_enc)
    user.gh_token_expires_at = auth.utcnow() + timedelta(minutes=2)
    user.access_checked_at = None
    db.commit()
    world.down = True
    assert app_client.get("/api/me").status_code == 200
    assert auth.decrypt_token(app_settings, octo(db).gh_token_enc) == old


def test_switching_the_login_flow_needs_a_new_sign_in(make_app, app_settings, world, db):
    with TestClient(make_app(app_settings)) as client:
        sign_in(client, world)
        user = octo(db)
        user.access_checked_at = None
        db.commit()
        # The same SECRET_KEY, but the token was stored for the App: the OAuth flow cannot use it.
    oauth = app_settings.model_copy(update={"github_auth": "oauth"})
    assert not auth.has_user_token(oauth, octo(db))
    assert auth.has_user_token(app_settings, octo(db))


def test_installing_with_user_authorization_lands_on_the_setup_page(app_client):
    response = app_client.get(
        "/auth/callback",
        params={"code": "abc", "installation_id": INSTALLATION, "setup_action": "install"},
        follow_redirects=False,
    )
    assert response.status_code == 302
    assert (
        response.headers["location"] == f"/github/setup?installation_id={INSTALLATION}&setup_action=install"
    )


def test_oauth_mode_keeps_v1(make_app, settings, github):
    """COSMOS_GITHUB_AUTH=oauth with an App configured: the OAuth app's scope, a token that does not expire."""
    custom = settings.model_copy(update={**github.settings(), "github_auth": "oauth"})
    with TestClient(make_app(custom)) as client:
        response = client.get("/auth/login", follow_redirects=False)
    assert parse_qs(urlparse(response.headers["location"]).query)["scope"] == ["repo"]


def test_empty_variables_mean_the_defaults(monkeypatch):
    """deploy/docker-compose.yml passes `${COSMOS_GITHUB_AUTH:-}`: empty is unset, not an invalid mode."""
    monkeypatch.setenv("COSMOS_DEV_LOGIN", "true")
    monkeypatch.setenv("COSMOS_GITHUB_AUTH", "")
    monkeypatch.setenv("COSMOS_GITHUB_APP_PRIVATE_KEY_FILE", " ")
    monkeypatch.setenv("COSMOS_OIDC_ISSUER", "")
    monkeypatch.setenv("COSMOS_GITHUB_URL", "")
    monkeypatch.setenv("COSMOS_GITHUB_API_URL", " ")
    loaded = Settings()
    assert loaded.github_auth is None and loaded.github_app_private_key_file is None
    assert loaded.oidc_issuer == "https://token.actions.githubusercontent.com"
    assert (loaded.github_url, loaded.github_api_url) == ("https://github.com", "https://api.github.com")
    monkeypatch.setenv("COSMOS_GITHUB_AUTH", "oauth")
    monkeypatch.setenv("COSMOS_GITHUB_URL", "https://ghe.example/")
    monkeypatch.setenv("COSMOS_GITHUB_API_URL", "https://ghe.example/api/v3")
    loaded = Settings()
    assert loaded.github_auth == "oauth"
    assert (loaded.github_url, loaded.github_api_url) == ("https://ghe.example", "https://ghe.example/api/v3")


DEPLOY = Path(__file__).parent.parent / "deploy"
NOT_DEPLOYED = {"COSMOS_WEB_DIST", "COSMOS_SESSION_DAYS"}
"""Settings the deploy files leave out: the image sets the first; the second keeps its default."""


def test_every_setting_reaches_the_container():
    """Compose passes only the variables its `environment:` lists, so a setting missing there cannot be set
    from deploy/.env (GitHub Enterprise Server's URLs once were)."""
    compose = (DEPLOY / "docker-compose.yml").read_text()
    example = (DEPLOY / ".env.example").read_text()
    names = {f"COSMOS_{name.upper()}" for name in Settings.model_fields} - NOT_DEPLOYED
    assert sorted(n for n in names if f"\n    {n}: " not in compose) == []
    assert sorted(n for n in names if f"{n}=" not in example) == []


def test_an_unreadable_app_key_stops_the_start_not_every_request(make_app, app_settings, world, db, tmp_path):
    """COSMOS_GITHUB_APP_PRIVATE_KEY_FILE that cannot be read (say, mounted only into the worker): the server
    and the worker refuse to start with the reason. A key file that goes away later breaks only the App's
    own calls: signing in, signed-in requests and webhooks do not read it."""
    no_key = {"github_app_private_key": ""}
    missing = app_settings.model_copy(update={**no_key, "github_app_private_key_file": tmp_path / "gone.pem"})
    with pytest.raises(CredentialsError, match=r"cannot read COSMOS_GITHUB_APP_PRIVATE_KEY_FILE \("):
        create_app(missing)
    with pytest.raises(CredentialsError, match="COSMOS_GITHUB_APP_PRIVATE_KEY_FILE"):
        run_worker(missing, once=True)
    (tmp_path / "junk.pem").write_text("not a key")
    junk = app_settings.model_copy(update={**no_key, "github_app_private_key_file": tmp_path / "junk.pem"})
    with pytest.raises(CredentialsError, match="COSMOS_GITHUB_APP_PRIVATE_KEY_FILE: .*not a PEM RSA key"):
        create_app(junk)
    with pytest.raises(CredentialsError, match="^COSMOS_GITHUB_APP_PRIVATE_KEY: "):
        create_app(app_settings.model_copy(update={"github_app_private_key": "not a key"}))

    key = tmp_path / "app.pem"
    key.write_text(world.app_key_pem)
    from_file = app_settings.model_copy(
        update={**no_key, "github_app_private_key_file": key, "dev_login": False}
    )
    with TestClient(make_app(from_file)) as client:
        sign_in(client, world)
        key.unlink()
        assert auth_mode(from_file) == "app" and github_credentials(from_file).app
        assert auth.decrypt_token(from_file, octo(db).gh_token_enc) is not None
        assert client.get("/api/me").status_code == 200
        assert client.get("/api/projects/default").json()["github_app"]["slug"] == APP_SLUG
        assert client.get("/auth/login", follow_redirects=False).status_code == 302
        assert deliver(client, "installation", installation_payload("suspend")).status_code == 202
        app_client_module.clear_caches()
        with pytest.raises(AppNotConfigured, match="cannot read COSMOS_GITHUB_APP_PRIVATE_KEY_FILE"):
            app_client_module.installation_token(from_file, INSTALLATION)


# --- the repo-access check ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("repo", "readable"),
    [
        ("org/evals", True),  # private, App installed, octo pushes to it
        ("org/open", True),  # public, App installed
        ("org/no-app", False),  # private, octo reads it, App not installed: GitHub answers 404
        ("org/open-no-app", False),  # public: any token reads it, so the App's installation decides
        ("org/secret", False),  # App installed, octo cannot read it
    ],
)
def test_repo_access_means_the_app_is_installed_and_the_user_reads_it(
    app_client, world, db, repo: str, readable: bool
):
    db.execute(delete(ProjectRepo))
    db.commit()
    sign_in(app_client, world)
    grant(db, 1, octo(db).id, "admin")
    db.commit()
    response = app_client.post("/api/projects/default/repos", json={"full_name": repo})
    if readable:
        assert response.status_code == 201, response.text
        (item,) = response.json()["items"]
        assert item["full_name"] == repo and item["app_installed"] is True
        link = db.scalar(select(ProjectRepo).where(ProjectRepo.full_name == repo))
        assert link.installation_id == INSTALLATION and link.github_repo_id == world.repos[repo]["id"]
    else:
        assert response.status_code == 422
        assert "cosmos GitHub App is not installed" in response.json()["detail"]


def test_a_repo_is_linked_only_by_someone_who_can_push_to_it(
    app_client, make_app, app_settings, world, db, make_project
):
    """Reading a repository does not show it is yours (anyone reads a public one; an outside collaborator may
    read a private one), and with the App a link also decides who opens the project and where the
    repository's CI uploads go. So linking any repo takes push access, or a site admin."""
    db.execute(delete(ProjectRepo))
    db.commit()
    world.add_user("octo", reads=("org/evals", "org/other", "org/open"))
    sign_in(app_client, world)
    grant(db, 1, octo(db).id, "admin")
    db.commit()
    setup = f"/api/github/installations/{INSTALLATION}/link"
    for repo in ("org/open", "org/evals"):
        refused = app_client.post("/api/projects/default/repos", json={"full_name": repo})
        assert refused.status_code == 422
        assert refused.json()["detail"] == f"linking {repo} takes push access to it on GitHub"
        assert app_client.post(setup, json={"project": "default", "repos": [repo]}).status_code == 422
        request = {"slug": "mine", "name": "Mine", "repos": [repo]}
        assert app_client.post("/api/project-requests", json=request).status_code == 422

    world.add_user("octo", reads=("org/other",), writes=("org/evals", "org/open"))
    assert app_client.post("/api/projects/default/repos", json={"full_name": "org/evals"}).status_code == 201
    assert app_client.post("/api/projects/default/repos", json={"full_name": "org/open"}).status_code == 201
    with TestClient(make_app(app_settings)) as admin:  # a site admin decides which teams get projects
        dev_login(admin, "ada", "admin")
        body = {"slug": "public", "name": "Public", "repos": ["org/open-no-app"]}
        assert admin.post("/api/projects", json=body).status_code == 201


def test_a_public_repo_link_makes_members_only_of_those_who_push_to_it(
    make_app, app_settings, world, db, make_project
):
    """Any GitHub account reads a public repository (`permissions.pull`), so a public link makes members only of
    those who can push to it (or administer it), as linking one takes. A stranger who signs in gets nothing:
    no member row, no run, no way past the PROJECT_CREATION=admin gate."""
    project = make_project("oss", repos=("org/open",))
    world.add_user("octo", reads=("org/evals",), writes=("org/open",))
    world.add_user("reader", reads=("org/open",))  # an org member with read access only: like anyone else
    world.add_user("mallory")
    settings = app_settings.model_copy(update={"dev_login": False, "project_creation": "admin"})
    app = make_app(settings)
    with TestClient(app) as lead:
        sign_in(lead, world, "octo")
        assert {"slug": "oss", "name": "oss", "role": "uploader"} in lead.get("/api/me").json()["projects"]
        slug = upload(lead, FIXTURES / "rollback", {"project": "oss"})
    for login in ("mallory", "reader"):
        with TestClient(app) as stranger:
            response = stranger.get("/auth/login", params={"next": "/"}, follow_redirects=False)
            state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
            code = world.authorize(login)
            response = stranger.get(
                "/auth/callback", params={"code": code, "state": state}, follow_redirects=False
            )
            assert response.status_code == 403, response.text  # no project, and creating one is admin-only
            assert stranger.get("/api/me").status_code == 401
            assert stranger.get(f"/api/runs/{slug}").status_code == 401
        user = db.scalar(select(User).where(User.login == login))
        assert user is None or db.get(ProjectMember, (project.id, user.id)) is None

    # with project creation open the stranger signs in, and still sees nothing of oss
    with TestClient(make_app(app_settings.model_copy(update={"dev_login": False}))) as stranger:
        sign_in(stranger, world, "mallory")
        assert "oss" not in [p["slug"] for p in stranger.get("/api/me").json()["projects"]]
        assert stranger.get(f"/api/runs/{slug}").status_code == 404
    db.expire_all()
    mallory = db.scalar(select(User).where(User.login == "mallory"))
    assert db.get(ProjectMember, (project.id, mallory.id)) is None


def test_a_link_without_the_app_shows_the_install_hint(app_client, world, db, make_project):
    make_project("lab", repos=("org/no-app",))
    sign_in(app_client, world)
    grant(db, db.scalar(select(Project.id).where(Project.slug == "lab")), octo(db).id, "admin")
    db.commit()
    project = app_client.get("/api/projects/lab").json()
    assert project["github_app"] == {
        "slug": APP_SLUG,
        "install_url": f"https://github.com/apps/{APP_SLUG}/installations/new",
    }
    assert [(r["full_name"], r["app_installed"]) for r in project["repos"]] == [("org/no-app", False)]


# --- webhooks -------------------------------------------------------------------------------


def test_webhooks_need_a_secret_and_a_valid_signature(make_app, app_settings, world, db):
    with TestClient(make_app(app_settings.model_copy(update={"github_webhook_secret": ""}))) as client:
        assert deliver(client, "installation", {"action": "created"}).status_code == 503
    with TestClient(make_app(app_settings)) as client:
        assert deliver(client, "installation", {"action": "created"}, signature=None).status_code == 401
        bad = sign_webhook(b"something else")
        assert deliver(client, "installation", {"action": "created"}, signature=bad).status_code == 401
        wrong_secret = sign_webhook(json.dumps({"action": "created"}).encode(), "not-the-secret")
        assert (
            deliver(client, "installation", {"action": "created"}, signature=wrong_secret).status_code == 401
        )
        ok = deliver(client, "installation", {"action": "created"}, delivery="d-1")
        assert ok.status_code == 202 and ok.json() == {"status": "queued"}
        again = deliver(client, "installation", {"action": "created"}, delivery="d-1")
        assert again.status_code == 202 and again.json() == {"status": "duplicate"}
        for event in ("ping", "push", "workflow_run"):
            ignored = deliver(client, event, {"zen": "x"})
            assert ignored.status_code == 202 and ignored.json() == {"status": "ignored"}
        assert deliver(client, "installation", {}, delivery="").status_code == 400
    assert db.scalar(select(func.count()).select_from(GitHubDelivery)) == 1
    queued = db.scalars(select(Job).where(Job.kind == "github_event", Job.status == "queued")).all()
    assert len(queued) == 1


def test_a_mangled_signature_is_401_not_500(app_client):
    body = json.dumps({"action": "created"}).encode()
    for value in ("sha256=\xe9", "sha256=" + "\xe9" * 64, "\xff"):
        headers = {
            "X-GitHub-Event": "installation",
            "X-GitHub-Delivery": str(uuid.uuid4()),
            "X-Hub-Signature-256": value.encode("latin-1"),
        }
        response = app_client.post("/api/github/webhook", content=body, headers=headers)
        assert response.status_code == 401, response.text
    assert webhooks.signature_ok("s", b"x", "sha256=\u2603") is False
    assert auth.unsign(Settings(dev_login=True), "session", "abc.\u2603") is None


def test_only_the_newest_delivery_ids_are_kept(app_client, db, monkeypatch):
    monkeypatch.setattr(webhooks, "KEEP_DELIVERIES", 3)
    for n in range(5):
        assert deliver(app_client, "repository", {"action": "edited"}, delivery=f"d-{n}").status_code == 202
    assert set(db.scalars(select(GitHubDelivery.id))) == {"d-2", "d-3", "d-4"}


def installation_payload(action: str, **extra) -> dict:
    return {
        "action": action,
        "installation": {"id": INSTALLATION, "account": {"login": "org", "type": "Organization"}, **extra},
    }


def test_installation_events_keep_the_links_in_step(app_client, app_settings, world, db, make_user):
    member = make_user("reader", role="uploader", access_checked_at=auth.utcnow())
    db.execute(update(ProjectMember).where(ProjectMember.user_id == member.id).values(source="repo"))
    db.commit()

    def handle(event: str, payload: dict) -> None:
        assert deliver(app_client, event, payload).status_code == 202
        run_worker(app_settings, once=True)

    handle("installation", installation_payload("suspend", suspended_at="2026-10-29T10:00:00Z"))
    assert links(db) == {"org/evals": (False, INSTALLATION)}
    assert db.get(User, member.id).access_checked_at is None  # re-checked at their next request
    assert db.get(GitHubInstallation, INSTALLATION).suspended_at is not None
    handle("installation", installation_payload("unsuspend"))
    assert links(db) == {"org/evals": (True, INSTALLATION)}

    removed = {"id": 11, "full_name": "org/evals"}
    handle(
        "installation_repositories",
        installation_payload("removed", repository_selection="selected")
        | {"repositories_removed": [removed]},
    )
    assert links(db) == {"org/evals": (False, None)}
    handle(
        "installation_repositories",
        installation_payload("added") | {"repositories_added": [removed], "repositories_removed": []},
    )
    assert links(db) == {"org/evals": (True, INSTALLATION)}

    handle("repository", {"action": "renamed", "repository": {"id": 11, "full_name": "org/evals-2"}})
    assert links(db) == {"org/evals-2": (True, INSTALLATION)}

    handle("installation", installation_payload("deleted"))
    assert links(db) == {"org/evals-2": (False, None)}
    assert db.get(GitHubInstallation, INSTALLATION) is None
    handle(
        "installation",
        installation_payload("created", repository_selection="all")
        | {"repositories": [{"id": 11, "full_name": "org/evals-2"}]},
    )
    assert links(db) == {"org/evals-2": (True, INSTALLATION)}
    assert db.get(GitHubInstallation, INSTALLATION).target_repos == "all"
    assert (
        db.scalar(select(func.count()).select_from(GitHubDelivery).where(GitHubDelivery.error.is_not(None)))
        == 0
    )


def test_a_delivery_that_fails_is_recorded_and_the_rest_still_run(app_client, app_settings, db, monkeypatch):
    def broken(db, payload):
        raise RuntimeError("boom")

    monkeypatch.setitem(webhooks.HANDLERS, "repository", broken)
    deliver(app_client, "repository", {"action": "renamed"}, delivery="bad")
    deliver(app_client, "installation", installation_payload("suspend"), delivery="good")
    run_worker(app_settings, once=True)
    rows = {row.id: row for row in db.scalars(select(GitHubDelivery))}
    assert rows["bad"].error == "RuntimeError: boom" and rows["bad"].processed_at is not None
    assert rows["good"].error is None and links(db) == {"org/evals": (False, INSTALLATION)}

    # GitHub's "Redeliver" sends the same delivery id: the failed one is handled again, the good one is not.
    monkeypatch.setitem(webhooks.HANDLERS, "repository", webhooks.on_repository)
    again = deliver(app_client, "repository", {"action": "renamed"}, delivery="bad")
    assert again.json() == {"status": "queued"}
    good = deliver(app_client, "installation", installation_payload("suspend"), delivery="good")
    assert good.json() == {"status": "duplicate"}
    run_worker(app_settings, once=True)
    db.expire_all()
    bad = db.get(GitHubDelivery, "bad")
    assert bad is not None and bad.error is None and bad.processed_at is not None


def ci_run(db: Session, slug: str, pr: int, *, repository_id: int = 11, status: str = "ready") -> Run:
    commit = Commit(project_id=1, sha=slug.ljust(40, "0"), short_sha=slug[:7], pr=pr)
    db.add(commit)
    db.flush()
    source = {"via": "ci", "repository_id": repository_id, "repository": "org/evals", "run_id": "1", "pr": pr}
    run = Run(
        slug=slug, name=slug, status=status, manifest={}, project_id=1, commit_id=commit.id, source=source
    )
    db.add(run)
    db.commit()
    return run


def merged(number: int, *, merged: bool = True) -> dict:
    return {
        "action": "closed",
        "number": number,
        "pull_request": {"number": number, "merged": merged},
        "repository": {"id": 11, "full_name": "org/evals"},
    }


def test_merging_a_pr_pins_its_latest_ready_run(app_client, app_settings, db):
    older = ci_run(db, "aaaa1111", 5)
    latest = ci_run(db, "bbbb2222", 5)
    ci_run(db, "cccc3333", 5, status="failed")
    other_pr = ci_run(db, "dddd4444", 6)
    deliver(app_client, "pull_request", merged(6, merged=False))
    deliver(app_client, "pull_request", merged(5))
    run_worker(app_settings, once=True)
    db.expire_all()
    assert [run.slug for run in db.scalars(select(Run).where(Run.pinned))] == [latest.slug]
    assert not db.get(Run, older.id).pinned and not db.get(Run, other_pr.id).pinned


def test_pin_on_merge_can_be_turned_off(app_client, app_settings, db):
    run = ci_run(db, "aaaa1111", 5)
    db.get(ProjectRepo, 1).ci = {"pin_on_merge": False}
    db.commit()
    deliver(app_client, "pull_request", merged(5))
    run_worker(app_settings, once=True)
    db.expire_all()
    assert not db.get(Run, run.id).pinned


# --- the setup page -------------------------------------------------------------------------


def test_the_setup_page_offers_the_repos_the_caller_reads(app_client, world, db, make_project):
    sign_in(app_client, world)
    grant(db, 1, octo(db).id, "admin")
    db.commit()
    # Linked after octo's access check: octo is not (yet) a member, so the project is not named.
    hidden = make_project("hidden")
    db.add(ProjectRepo(project_id=hidden.id, full_name="org/other", github_repo_id=12))
    db.commit()
    page = app_client.get(f"/api/github/installations/{INSTALLATION}")
    assert page.status_code == 200, page.text
    body = page.json()
    assert body["installation"] == {
        "id": INSTALLATION,
        "account_login": "org",
        "account_type": "Organization",
        "target_repos": "selected",
        "suspended": False,
        "manage_url": f"https://github.com/organizations/org/settings/installations/{INSTALLATION}",
    }
    assert [(r["full_name"], r["linked"], r["project"]) for r in body["repos"]] == [
        ("org/evals", True, {"slug": "default", "name": "default"}),
        ("org/open", False, None),
        ("org/other", True, None),
    ]
    assert body["projects"] == [{"slug": "default", "name": "default"}]
    assert body["can_create"] is False and body["project_creation"] == "approval"
    world.install(77, "elsewhere", ["org/secret"])
    assert app_client.get("/api/github/installations/77").status_code == 404
    assert app_client.get("/api/github/installations/78").status_code == 404


def test_the_setup_page_needs_a_login_and_the_app(client, make_app, settings, github):
    assert client.get(f"/api/github/installations/{INSTALLATION}").status_code == 401
    with TestClient(make_app(settings)) as plain:
        dev_login(plain, "dev", "admin")
        assert plain.get(f"/api/github/installations/{INSTALLATION}").status_code == 404


def test_the_setup_page_keeps_a_suspended_installations_links_inactive(app_client, app_settings, world, db):
    """GitHub suspended the installation: opening the setup page or linking from it leaves the links
    inactive (no CI uploads, no repo-based access) until it is unsuspended."""
    sign_in(app_client, world)
    grant(db, 1, octo(db).id, "admin")
    db.commit()
    assert (
        deliver(
            app_client, "installation", installation_payload("suspend", suspended_at="2026-10-29T10:00:00Z")
        ).status_code
        == 202
    )
    world.installations[INSTALLATION]["suspended_at"] = "2026-10-29T10:00:00Z"
    run_worker(app_settings, once=True)
    assert links(db) == {"org/evals": (False, INSTALLATION)}
    page = app_client.get(f"/api/github/installations/{INSTALLATION}")
    assert page.status_code == 200 and page.json()["installation"]["suspended"] is True
    assert links(db) == {"org/evals": (False, INSTALLATION)}
    path = f"/api/github/installations/{INSTALLATION}/link"
    assert app_client.post(path, json={"project": "default", "repos": ["org/other"]}).status_code == 200
    assert links(db) == {"org/evals": (False, INSTALLATION), "org/other": (False, INSTALLATION)}
    world.installations[INSTALLATION]["suspended_at"] = None
    assert deliver(app_client, "installation", installation_payload("unsuspend")).status_code == 202
    run_worker(app_settings, once=True)
    assert links(db) == {"org/evals": (True, INSTALLATION), "org/other": (True, INSTALLATION)}


def test_oauth_mode_shows_no_installation_the_caller_cannot_read(make_app, app_settings, world, db):
    """With COSMOS_GITHUB_AUTH=oauth (the App configured for the change) the setup endpoint does not tell a
    signed-in user which accounts installed the App, nor record installations they probe."""
    world.user_token_ttl = 0
    world.install(77, "elsewhere", ["org/secret"])
    custom = app_settings.model_copy(update={"github_auth": "oauth", "dev_login": False})
    with TestClient(make_app(custom)) as client:
        sign_in(client, world)
        assert client.get("/api/github/installations/77").status_code == 404
        assert client.get(f"/api/github/installations/{INSTALLATION}").status_code == 200
    assert db.get(GitHubInstallation, 77) is None


def test_linking_repos_from_the_setup_page(app_client, world, db, make_project):
    sign_in(app_client, world)
    grant(db, 1, octo(db).id, "admin")
    other = make_project("other-team")
    db.add(ProjectRepo(project_id=other.id, full_name="org/other", github_repo_id=12))
    db.commit()
    path = f"/api/github/installations/{INSTALLATION}/link"
    response = app_client.post(path, json={"project": "default", "repos": ["ORG/open"]})
    assert response.status_code == 200, response.text
    assert response.json()["project"] == "default"
    assert [(r["full_name"], r["app_installed"]) for r in response.json()["items"]] == [
        ("org/evals", True),
        ("org/open", True),
    ]
    link = db.scalar(select(ProjectRepo).where(ProjectRepo.full_name == "org/open"))
    assert (link.installation_id, link.github_repo_id, link.active) == (INSTALLATION, 14, True)
    secret = app_client.post(path, json={"project": "default", "repos": ["org/secret"]})
    assert secret.status_code == 422 and "not in this installation" in secret.json()["detail"]
    taken = app_client.post(path, json={"project": "default", "repos": ["org/other"]})
    assert taken.status_code == 422 and "already linked to another project" in taken.json()["detail"]
    assert app_client.post(path, json={"project": "other-team", "repos": ["org/open"]}).status_code == 404


def test_a_project_request_from_the_setup_page_keeps_the_installation(app_client, world, db):
    db.execute(delete(ProjectRepo))
    db.commit()
    sign_in(app_client, world)
    body = {"slug": "evals", "name": "Evals", "repos": ["org/evals"], "installation_id": INSTALLATION}
    response = app_client.post("/api/project-requests", json=body)
    assert response.status_code == 201, response.text
    assert response.json()["installation_id"] == INSTALLATION
    world.install(78, "elsewhere", ["org/other"])
    wrong = app_client.post("/api/project-requests", json={**body, "slug": "evals-2", "installation_id": 78})
    assert wrong.status_code == 422 and "not in installation 78" in wrong.json()["detail"]


# --- repo CI settings -----------------------------------------------------------------------


def test_repo_ci_settings(admin_client: TestClient, viewer_client: TestClient, db):
    db.add(ProjectRepo(project_id=1, full_name="org/evals"))
    db.commit()
    path = "/api/projects/default/repos"
    response = admin_client.patch(
        path, json={"full_name": "ORG/evals", "ci": {"comment": True, "upload": False}}
    )
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["ci"] == {
        "upload": False,
        "check_run": True,
        "comment": True,
        "pin_on_merge": True,
    }
    assert admin_client.patch(path, json={"full_name": "org/evals", "ci": {"pin_on_merge": False}}).json()[
        "items"
    ][0]["ci"] == {"upload": False, "check_run": True, "comment": True, "pin_on_merge": False}
    assert admin_client.patch(path, json={"full_name": "org/nope", "ci": {}}).status_code == 404
    for bad in ({"upload": "maybe"}, {"upload": "true"}, {"upload": 1}, {"deploy": True}):
        assert admin_client.patch(path, json={"full_name": "org/evals", "ci": bad}).status_code == 422, bad
    assert (
        viewer_client.patch(path, json={"full_name": "org/evals", "ci": {"upload": True}}).status_code == 403
    )


# --- cosmos github-sync ---------------------------------------------------------------------


def test_sync_brings_links_in_step_with_github(app_settings, world, db, make_project):
    lab = make_project("lab", repos=("org/open",))  # linked by name before the App existed
    db.add(
        ProjectRepo(project_id=lab.id, full_name="org/gone", github_repo_id=99, installation_id=INSTALLATION)
    )
    db.commit()
    assert installations.sync_all(db, app_settings) == 1
    db.commit()
    assert links(db) == {
        "org/evals": (True, INSTALLATION),
        "org/open": (True, INSTALLATION),
        "org/gone": (False, None),
    }
    assert db.scalar(select(ProjectRepo.github_repo_id).where(ProjectRepo.full_name == "org/open")) == 14
    del world.installations[INSTALLATION]
    installations.sync_all(db, app_settings)
    db.commit()
    assert links(db)["org/evals"] == (False, None)
    assert db.get(GitHubInstallation, INSTALLATION) is None


# --- issues (for feedback forwarding, docs/specs/07-feedback.md) ----------------------------


def test_create_issue(app_settings, settings, world, db):
    url = create_issue(db, app_settings, "org/evals", "Bug: run page", "It broke.", labels=("feedback",))
    assert url == "https://github.com/org/evals/issues/1"
    assert world.issues == [
        {
            "repo": "org/evals",
            "number": 1,
            "title": "Bug: run page",
            "body": "It broke.",
            "labels": ["feedback"],
        }
    ]
    assert create_issue(db, app_settings, "org/no-app", "t", "b") is None
    assert create_issue(db, settings, "org/evals", "t", "b") is None  # no App configured
    world.down = True
    assert create_issue(db, app_settings, "org/evals", "t", "b") is None


# --- with the other v2 specs ----------------------------------------------------------------


def test_feedback_issues_go_through_the_app(make_app, app_settings, world, db, monkeypatch):
    """Spec 07: the app factory installs `create_issue` as the feedback issue creator, with the check that the
    App is installed on COSMOS_FEEDBACK_REPO (the App needs no project link there)."""
    monkeypatch.setattr(feedback, "_issue_creator", None)
    monkeypatch.setattr(feedback, "_issue_check", None)
    with TestClient(make_app(app_settings.model_copy(update={"feedback_repo": "org/other"}))) as ada:
        assert feedback.issue_creator_installed()
        dev_login(ada, "ada", "admin")
        report = ada.post("/api/feedback", json={"kind": "bug", "body": "The diff tab is empty"}).json()
        assert ada.get("/api/admin/feedback").json()["forwarding"]["available"] is True
        response = ada.post(f"/api/admin/feedback/{report['id']}/issue")
        assert response.status_code == 201, response.text
        assert response.json() == {"url": "https://github.com/org/other/issues/1"}
        assert [(i["repo"], i["labels"]) for i in world.issues] == [("org/other", ["feedback", "bug"])]
    app_client_module.clear_caches()
    with TestClient(make_app(app_settings.model_copy(update={"feedback_repo": "org/no-app"}))) as ada:
        dev_login(ada, "ada", "admin")
        assert ada.get("/api/admin/feedback").json()["forwarding"]["available"] is False
        assert ada.post(f"/api/admin/feedback/{report['id']}/issue").status_code == 409
    assert len(world.issues) == 1


@pytest.mark.parametrize("mode", ["app", "oauth"])
def test_the_setup_grant_survives_the_github_sign_in(make_app, app_settings, world, db, mode):
    """Spec 10: a browser that entered the setup code makes whoever signs in from it next the site admin, also
    when only site admins make projects and that person can open none, in either sign-in mode."""
    closed = app_settings.model_copy(
        update={"github_auth": mode, "project_creation": "admin", "dev_login": False}
    )
    world.add_user("founder")
    code = setup.new_code(db, closed)
    assert code is not None
    with TestClient(make_app(closed)) as browser:
        assert browser.post("/api/setup/claim", json={"code": code}).status_code == 200
        response = browser.get("/auth/login", params={"next": "/"}, follow_redirects=False)
        query = parse_qs(urlparse(response.headers["location"]).query)
        assert ("scope" in query) is (mode == "oauth")
        response = browser.get(
            "/auth/callback",
            params={"code": world.authorize("founder"), "state": query["state"][0]},
            follow_redirects=False,
        )
        assert response.status_code == 302 and response.headers["location"] == "/setup"
        assert browser.get("/api/me").json()["site_role"] == "site_admin"
        assert setup.GRANT_COOKIE not in browser.cookies  # spent
    with TestClient(make_app(closed)) as stranger:  # without the grant the same server refuses
        world.add_user("stranger")
        start = stranger.get("/auth/login", follow_redirects=False)
        state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
        response = stranger.get(
            "/auth/callback",
            params={"code": world.authorize("stranger"), "state": state},
            follow_redirects=False,
        )
        assert response.status_code == 403


@pytest.mark.parametrize("mode", ["app", "oauth"])
def test_sign_in_returns_to_the_mcp_authorization(make_app, app_settings, world, mode):
    """Spec 04: /oauth/authorize sends a signed-out browser to /auth/login?next=...; signing in through the
    App (or the OAuth app) comes back to it."""
    with TestClient(make_app(app_settings.model_copy(update={"github_auth": mode, "dev_login": False}))) as c:
        authorize = "/oauth/authorize?client_id=https%3A%2F%2Fapp.example%2Fclient.json&response_type=code"
        response = c.get(authorize, follow_redirects=False)
        assert response.status_code == 302
        login = response.headers["location"]
        assert parse_qs(urlparse(login).query)["next"] == [authorize]
        response = c.get(login, follow_redirects=False)
        state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
        response = c.get(
            "/auth/callback", params={"code": world.authorize("octo"), "state": state}, follow_redirects=False
        )
        assert response.status_code == 302 and response.headers["location"] == authorize


def test_a_stored_app_is_used_by_the_worker_and_github_sync(
    make_app, settings, github, world, db, monkeypatch
):
    """Spec 10: an App registered through /setup lives in `site_secrets`. The web app overlays it on its
    settings, and so do the worker (check runs need its key) and `cosmos github-sync`; the environment wins,
    and an app named by the environment is never mixed with the stored one."""
    stored = {k: v for k, v in github.settings().items() if k in site_secrets.GITHUB_APP_SECRETS}
    assert set(stored) == set(site_secrets.GITHUB_APP_SECRETS)  # every App secret spec 02 reads is stored
    urls = {k: v for k, v in github.settings().items() if k not in stored}
    bare = settings.model_copy(update={**urls, "github_client_id": "", "github_client_secret": ""})
    site_secrets.put(db, bare, dict(stored))
    db.commit()
    overlaid = site_secrets.overlay(db, bare)
    assert github_credentials(overlaid).app and auth_mode(overlaid) == "app"
    assert github_credentials(overlaid).webhook_secret == stored["github_webhook_secret"]
    # The environment names its own OAuth app: nothing stored is overlaid, not even the App's key.
    oauth = bare.model_copy(update={"github_client_id": "Ov-env", "github_client_secret": "env"})
    assert site_secrets.overlay(db, oauth) == oauth and auth_mode(site_secrets.overlay(db, oauth)) == "oauth"
    # A key file in the environment is the environment's key.
    keyed = bare.model_copy(update={"github_app_private_key_file": "/run/secrets/app.pem"})
    assert github_credentials(site_secrets.overlay(db, keyed)).private_key_pem == ""

    # `cosmos github-sync` finds the installations as the stored App.
    monkeypatch.setattr(cli, "_settings", lambda: bare)
    db.execute(delete(GitHubInstallation))
    db.commit()
    result = CliRunner().invoke(cli.app, ["github-sync"])
    assert result.exit_code == 0, result.output
    db.expire_all()
    assert db.get(GitHubInstallation, INSTALLATION) is not None

    # The worker creates a CI run's check run with the stored App's key.
    run = Run(
        slug="storedap",
        project_id=1,
        status="ready",
        source={"via": "ci", "repository": "org/evals", "repository_id": 11, "head_sha": "e" * 40},
    )
    db.add(run)
    db.commit()
    jobs.enqueue(db, jobs.GITHUB_CHECK, run.id)
    db.commit()
    run_worker(bare, once=True)
    (check,) = world.check_runs_of("org/evals")
    assert (check["head_sha"], check["status"], check["conclusion"]) == ("e" * 40, "completed", "success")

    # The web app checks webhooks with the stored secret.
    with TestClient(make_app(bare)) as client:
        assert deliver(client, "installation", installation_payload("suspend")).status_code == 202
    run_worker(bare, once=True)
    assert links(db)["org/evals"] == (False, INSTALLATION)


def test_a_stored_app_refreshes_tokens_wherever_access_is_checked(
    make_app, settings, github, world, db, monkeypatch, tmp_path
):
    """With the App stored by /setup (not in the environment), the access check reads a signed-in user's
    GitHub token, and refreshes it when it expires, with the stored App everywhere it runs: the web app's
    pages (their link previews), `/mcp`, and the worker's notification emails. Under the environment alone
    the token does not decrypt (it is kept under the App's sign-in mode), so a repo member was signed out
    by every page load and every MCP request, and their emails were held."""
    stored = {k: v for k, v in github.settings().items() if k in site_secrets.GITHUB_APP_SECRETS}
    urls = {k: v for k, v in github.settings().items() if k not in stored}
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html><head><title>cosmos</title></head><body></body></html>")
    bare = settings.model_copy(
        update={
            **urls,
            "github_client_id": "",
            "github_client_secret": "",
            "dev_login": False,
            "web_dist": dist,
            "smtp_url": "smtp://mail.example.org:587",
            "mail_from": "cosmos <cosmos@example.org>",
        }
    )
    site_secrets.put(db, bare, dict(stored))
    db.commit()
    keys = site_secrets.overlay(db, bare)  # App user tokens are encrypted under the App's sign-in mode

    def expiring() -> str:
        user = octo(db)
        user.gh_token_expires_at = auth.utcnow() + timedelta(minutes=4)
        user.access_checked_at = None
        db.commit()
        return auth.decrypt_token(keys, user.gh_token_enc)

    def refreshed(old: str) -> bool:
        token = auth.decrypt_token(keys, octo(db).gh_token_enc)
        return token is not None and token != old and token in world.access_tokens

    with TestClient(make_app(bare)) as client:
        sign_in(client, world)
        cos_token = client.post("/api/tokens", json={"name": "mcp", "scope": "full"}).json()["token"]

        old = expiring()
        page = client.get("/runs/nosuchrun")
        assert page.status_code == 200 and "<title>" in page.text
        assert refreshed(old), "a page load forgot the token"
        assert client.get("/api/me").status_code == 200, "a page load signed the user out"

        old = expiring()
        initialize = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t"}},
        }
        response = client.post(
            "/mcp",
            json=initialize,
            headers={"Authorization": f"Bearer {cos_token}", "Accept": "application/json, text/event-stream"},
        )
        assert response.status_code == 200, response.text
        assert refreshed(old), "/mcp forgot the token"
        assert client.get("/api/me").status_code == 200, "/mcp signed the user out"

    user = octo(db)
    user.email = "octo@example.org"
    notifications.notify(db, user.id, 1, "mention", {"author": "ada", "where": "a sample"}, "/samples/1")
    old = expiring()
    sent: list[str] = []
    monkeypatch.setattr(
        mail, "send", lambda _settings, mails: sent.extend(m["To"] for m in mails) or len(mails)
    )
    run_worker(bare, once=True)
    assert refreshed(old), "the worker's email pass forgot the token"
    assert sent == ["octo@example.org"]


def test_a_stored_app_lets_an_agent_listen_without_signing_its_owner_out(
    make_app, settings, github, world, db
):
    """The agent inbox's long poll and event stream check the owner's access every round, with the App the
    first-run setup stored, as the request that opened them did. Under the environment alone the owner's
    token did not decrypt: every round refused the agent (403, "must sign in again") and signed its owner
    out of every browser, so no bridge could listen on such a server."""
    stored = {k: v for k, v in github.settings().items() if k in site_secrets.GITHUB_APP_SECRETS}
    urls = {k: v for k, v in github.settings().items() if k not in stored}
    bare = settings.model_copy(
        update={**urls, "github_client_id": "", "github_client_secret": "", "dev_login": False}
    )
    site_secrets.put(db, bare, dict(stored))
    db.commit()

    def sessions() -> int:
        return db.scalar(
            select(func.count()).select_from(WebSession).where(WebSession.user_id == octo(db).id)
        )

    with TestClient(make_app(bare)) as client:
        sign_in(client, world)
        created = client.post("/api/projects/default/agents", json={"handle": "helper", "runner": "bridge"})
        assert created.status_code == 201, created.text
        headers = {"Authorization": f"Bearer {created.json()['token']}"}
        assert client.get("/api/agent/me", headers=headers).status_code == 200
        db.add(Run(slug="run-a", project_id=1, status="ready", name="run-a"))
        db.commit()
        comment = {"target_type": "run", "target_id": "run-a", "body": "@helper have a look"}
        assert client.post("/api/comments", json=comment).status_code == 201
        before = sessions()

        inbox = client.get("/api/agent/inbox", headers=headers)
        assert inbox.status_code == 200, inbox.text
        [item] = inbox.json()["items"]
        with client.stream("GET", "/api/agent/events", headers=headers) as stream:
            lines = stream.iter_lines()
            assert [next(lines) for _ in range(4)] == [
                "retry: 5000",
                "",
                f"id: {item['id']}",
                "event: mention",
            ]
            stream.close()
        assert sessions() == before, "a look at the inbox signed the owner out"
        assert client.get("/api/me").status_code == 200


# --- the migration --------------------------------------------------------------------------


def test_github_app_migration_round_trip(engine: Engine, pg_url: str):
    """0007 adds the App's tables and columns, and its downgrade takes them away again."""
    name = "cosmos_migration_0007"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)

    def state() -> tuple[set[str], set[str]]:
        with scratch.connect() as conn:
            tables = set(
                conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).scalars()
            )
            columns = set(
                conn.execute(
                    text(
                        "SELECT table_name || '.' || column_name FROM information_schema.columns "
                        "WHERE table_name IN ('users', 'project_repos', 'runs')"
                    )
                ).scalars()
            )
        return tables, columns

    added_tables = {"github_installations", "check_runs", "github_deliveries"}
    added_columns = {
        "users.gh_refresh_enc",
        "users.gh_token_expires_at",
        "users.gh_refresh_expires_at",
        "project_repos.ci",
        "runs.source",
    }
    try:
        migrations.upgrade(url)
        tables, columns = state()
        assert added_tables <= tables and added_columns <= columns
        migrations.downgrade(url, "0006")
        tables, columns = state()
        assert not added_tables & tables and not added_columns & columns
        migrations.upgrade(url)
        assert added_tables <= state()[0]
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))


# --- logins GitHub frees ----------------------------------------------------------------------


def test_a_reregistered_admin_login_is_not_a_site_admin(make_app, app_settings, github, db, caplog):
    """COSMOS_ADMIN_LOGINS names a login, and GitHub frees a renamed account's login for anyone. The grant
    stays with the GitHub account first seen with it; a stranger who registers the login gets nothing."""
    app = make_app(app_settings.model_copy(update={"admin_logins": "alice", "allowed_logins": "alice"}))
    github.add_user("alice", user_id=1001)
    with TestClient(app) as real:
        sign_in(real, github, "alice")
        assert real.get("/api/me").json()["site_role"] == "site_admin"
    # alice renames her account; a stranger registers "alice"
    github.users.pop("alice")
    github.add_user("alice2", user_id=1001)
    github.add_user("alice", user_id=666)
    with TestClient(app) as stranger, caplog.at_level("WARNING", logger="cosmos.auth"):
        sign_in(stranger, github, "alice")
        me = stranger.get("/api/me").json()
        assert (me["login"], me["site_role"], me["projects"]) == ("alice", "user", [])
    assert "COSMOS_ADMIN_LOGINS lists alice" in caplog.text
    with TestClient(app) as renamed:
        sign_in(renamed, github, "alice2")
        assert renamed.get("/api/me").json()["site_role"] == "site_admin"
    stranger_row = db.scalar(select(User).where(User.github_id == 666))
    assert stranger_row.role == "user"


def test_site_admins_from_a_recycled_login_are_named_for_review(app_settings, db, monkeypatch, capsys):
    """Under 1.x whoever signed in with a listed login got a stored `site_admin` role. Nothing demotes them
    on its own: `cosmos site-admins` and the start of `cosmos serve` name them for the operator."""
    settings = app_settings.model_copy(update={"admin_logins": "alice,bob:42"})
    db.add_all(
        [
            User(login="alice~1001", github_id=1001, role="site_admin"),  # the real alice, renamed
            User(login="alice", github_id=666, role="site_admin"),  # took the freed login under 1.x
            User(login="bob", github_id=42, role="user"),  # holds `bob:42`
            User(login="carol", github_id=5, role="site_admin"),  # promoted by hand
            User(login="dave", github_id=6, role="site_admin", disabled=True),
        ]
    )
    db.add(LoginPin(login="alice", github_id=1001))
    db.commit()
    assert projects.site_admins(db, settings) == [
        projects.SiteAdmin("alice", 666, covered=False, suspect=True),
        projects.SiteAdmin("alice~1001", 1001, covered=False, suspect=False),
        projects.SiteAdmin("bob", 42, covered=True, suspect=False),
        projects.SiteAdmin("carol", 5, covered=False, suspect=False),
    ]
    assert db.scalar(select(User.role).where(User.github_id == 666)) == "site_admin"  # not demoted
    monkeypatch.setattr(cli, "_settings", lambda: settings)
    result = CliRunner().invoke(cli.app, ["site-admins"])
    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert (
        lines[0]
        == "alice\tGitHub id 666\tSUSPECT: listed login, but not the GitHub account first seen with it"
    )
    assert lines[2] == "bob\tGitHub id 42\tCOSMOS_ADMIN_LOGINS"
    assert lines[3] == "carol\tGitHub id 5\tstored role only (not in COSMOS_ADMIN_LOGINS)"
    cli.warn_site_admins(settings)
    said = capsys.readouterr().err
    assert "site admin(s) alice sign in with a login COSMOS_ADMIN_LOGINS lists" in said
    assert "cosmos site-admins" in said


def test_an_admin_login_can_name_its_github_account(make_app, app_settings, github):
    """`login:github_id` grants to that account only, even the first time the login is seen."""
    app = make_app(app_settings.model_copy(update={"admin_logins": "bob:42"}))
    github.add_user("bob", user_id=7)
    with TestClient(app) as other:
        sign_in(other, github, "bob")
        assert other.get("/api/me").json()["site_role"] == "user"
    github.add_user("bob", user_id=42)
    with TestClient(app) as bob:
        sign_in(bob, github, "bob")
        assert bob.get("/api/me").json()["site_role"] == "site_admin"


def test_login_lists_are_checked_at_start(settings):
    custom = settings.model_copy(update={"admin_logins": " Ann , bob:42,,"})
    assert custom.admin_login_entries == {"ann": None, "bob": 42}
    assert custom.admin_login_set == frozenset({"ann", "bob"})
    with pytest.raises(ValueError, match="login:numeric-github-id"):
        Settings(**{**settings.model_dump(), "admin_logins": "bob:x"})


def test_login_pins_migration_seeds_earlier_holders(engine: Engine, pg_url: str):
    """0035 pins each existing login to its earliest known account: a row a later account pushed aside
    (`<login>~<id>`) wins over the row that holds the login now."""
    name = "cosmos_migration_0035"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:  # a COSMOS_TEST_DATABASE_URL role without CREATEDB
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)
    try:
        migrations.upgrade(url)
        migrations.downgrade(url, "0034")
        with scratch.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (login, github_id) VALUES "
                    "('Alice~1001', 1001), ('Alice', 666), ('bob', 7), ('dev', NULL)"
                )
            )
        migrations.upgrade(url)
        with scratch.connect() as conn:
            pins = dict(conn.execute(text("SELECT login, github_id FROM login_pins")).all())
        assert pins == {"alice": 1001, "bob": 7}
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
