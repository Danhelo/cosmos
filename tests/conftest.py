"""Shared pytest fixtures.

Database
    pg_url          (session) URL of a migrated throwaway Postgres: `COSMOS_TEST_DATABASE_URL` if set, else a
                    cluster started with initdb/pg_ctl from `PG_BIN` (default: newest /usr/lib/postgresql/*/bin)
                    on a free port in a temp dir. When neither is available the DB tests fail, unless
                    COSMOS_TEST_ALLOW_NO_DB=1, which skips them and ends the run with a banner. Under
                    `pytest -n` (xdist) each worker gets its own: a cluster of its own, or a database
                    `<name>_<worker>` on the server `COSMOS_TEST_DATABASE_URL` names (made, and dropped at the
                    end). A test that makes a scratch database gives it a name no other test uses.
    engine          (session) SQLAlchemy engine for `pg_url`.
    db              a Session for direct ORM access; all tables are truncated after the test, and the first
                    project (`DEFAULT_PROJECT`, "default", id 1) is created again, as the migration does.

App
    settings        Settings for tests (dev login on, blobs in tmp_path, http public URL). Override fields
                    with `settings.model_copy(update={...})` and build your own app with `make_app`. Live
                    runs and passkeys are off, as on a server by default: a module that uses them overrides
                    `settings` with them on (as test_live_runs.py and test_passkeys.py do).
    make_app        factory: make_app(settings=None) -> FastAPI (truncation is handled for you).
    app / client    the app and an anonymous TestClient.
    new_client      factory: new_client(login=None, role="uploader", project=None) -> TestClient, logged in via
                    dev-login when `login` is given: `role` in `project` (default: the first project), and
                    `role="admin"` without a project makes a site admin. Each client has its own cookie jar.
    viewer_client / uploader_client / admin_client
                    TestClients logged in as "vera" (viewer), "uli" (uploader) in the first project, and "ada"
                    (site admin).

Helpers
    make_user       factory: make_user(login="alice", role="uploader", project=None, **fields) -> User
                    (committed): `role` in `project` (default: the first project); "admin" without a project, or
                    "site_admin", makes a site admin; "user" grants nothing.
    make_project    factory: make_project(slug, name=None, repos=(), **fields) -> Project (committed).
    make_token      factory: make_token(user, scope="full", name="test", project=None) -> plaintext token,
                    bound to `project` (a slug); upload tokens are bound to the first project by default.
    bearer          bearer(token) -> {"Authorization": "Bearer ..."} headers.
    upload_run      factory: upload_run(client, run_dir, manifest=None, finish=True, headers=None) -> slug; drives
                    POST /api/uploads, PUT of every missing blob, and finish (run ends up `queued`). `run_dir`
                    may be a single log, uploaded under its own name.
    mockrun_dir     Path of tests/fixtures/mockrun (real `experiments.run --mock` output).

Blind review (spec 17 §4.1: a study's conclusions show to a member unless they review it blind)
    start_blind     start_blind(client, slug) -> body: POST /api/studies/{slug}/blind as that client, asserted
                    200 (a plain function: `from conftest import start_blind`). The veil holds from then on.
    begin_blind     begin_blind(db, user_id, study_id): the member's study_blinds row written directly
                    (committed), for a study the route will not start (one without claims).

GitHub App
    github          a FakeGitHub (tests/github_fake.py) answering every call to github.com, api.github.com
                    and the Actions OIDC issuer (respx; nothing reaches the network), with the App's caches
                    cleared before and after.
    app_settings    `settings` with the fake's GitHub App configured (so COSMOS_GITHUB_AUTH is `app`).
    github_sign_in  github_sign_in(client, github, login="octo"): sign in through /auth/login and the
                    callback, as the fake's user `login` (a plain function).
    trickling_server
                    context manager: with trickling_server() as url: an HTTP server on loopback that answers
                    every request one header byte every 0.2 s, for deadline tests.
    cosmos_server   the app (`make_app()`) served by uvicorn on a free loopback port, in a thread: its URL. For
                    clients that need a real socket, such as the live-run plugin's sender thread.
"""

from __future__ import annotations

import functools
import glob
import hashlib
import json
import os
import shutil
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from github_fake import FakeGitHub
from sqlalchemy import Engine, create_engine, make_url, select, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from cosmos.api.app import create_app
from cosmos.auth import create_api_token, upsert_user
from cosmos.config import Settings
from cosmos.migrations import upgrade
from cosmos.models import PROJECT_ROLES, Base, Project, ProjectRepo, StudyBlind, User
from cosmos.projects import grant

FIXTURES = Path(__file__).parent / "fixtures"
UPLOAD_SUFFIXES = (".eval", ".json", ".html")

# A TestClient's peer is "testclient" unless told otherwise, which is not an IP address and so not a local
# client (`cosmos.api.auth.local_client`, which dev login asks): tests talk from loopback, as a developer would.
_test_client_init = TestClient.__init__


@functools.wraps(_test_client_init)
def _loopback_test_client(
    self: TestClient, *args: Any, client: tuple[str, int] = ("127.0.0.1", 50000), **kwargs
):
    _test_client_init(self, *args, client=client, **kwargs)


TestClient.__init__ = _loopback_test_client  # type: ignore[method-assign]


# --- Postgres -------------------------------------------------------------------------------


def _pg_bin() -> Path | None:
    if env := os.environ.get("PG_BIN"):
        return Path(env)
    candidates = sorted(
        glob.glob("/usr/lib/postgresql/*/bin"), key=lambda p: int(p.split("/")[-2]), reverse=True
    )
    for candidate in candidates:
        if (Path(candidate) / "initdb").exists():
            return Path(candidate)
    found = shutil.which("initdb")
    return Path(found).parent if found else None


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class _TempCluster:
    """A disposable Postgres cluster. Runs as the `postgres` user when the tests run as root."""

    def __init__(self, bin_dir: Path) -> None:
        self.bin = bin_dir
        self.dir = Path(tempfile.mkdtemp(prefix="cosmos-pg-"))
        self.data = self.dir / "data"
        self.port = _free_port()
        self.as_postgres = os.geteuid() == 0
        if self.as_postgres:
            shutil.chown(self.dir, "postgres")
            self.dir.chmod(0o755)

    def _run(self, *args: str) -> None:
        cmd = list(args)
        if self.as_postgres:
            cmd = ["runuser", "-u", "postgres", "--", *cmd]
        subprocess.run(cmd, check=True, capture_output=True, timeout=120)

    def start(self) -> str:
        self._run(
            str(self.bin / "initdb"),
            "-D",
            str(self.data),
            "-U",
            "cosmos",
            "--auth=trust",
            "-E",
            "UTF8",
            "--locale=C",
        )
        options = (
            f"-p {self.port} -k {self.dir} -c listen_addresses=127.0.0.1 -c fsync=off "
            "-c synchronous_commit=off -c full_page_writes=off"
        )
        self._run(
            str(self.bin / "pg_ctl"),
            "-D",
            str(self.data),
            "-o",
            options,
            "-l",
            str(self.dir / "log"),
            "-w",
            "start",
        )
        admin = create_engine(
            f"postgresql+psycopg://cosmos@127.0.0.1:{self.port}/postgres", isolation_level="AUTOCOMMIT"
        )
        with admin.connect() as conn:
            conn.execute(text("CREATE DATABASE cosmos_test"))
        admin.dispose()
        return f"postgresql+psycopg://cosmos@127.0.0.1:{self.port}/cosmos_test"

    def stop(self) -> None:
        try:
            self._run(str(self.bin / "pg_ctl"), "-D", str(self.data), "-m", "immediate", "stop")
        except (subprocess.SubprocessError, OSError):
            pass
        shutil.rmtree(self.dir, ignore_errors=True)


@pytest.fixture(scope="session")
def pg_url() -> Iterator[str]:
    """URL of a migrated, throwaway Postgres database (see module docstring)."""
    url = os.environ.get("COSMOS_TEST_DATABASE_URL")
    cluster: _TempCluster | None = None
    worker_db: str | None = None
    if url and (worker := os.environ.get("PYTEST_XDIST_WORKER")):
        # pytest -n: every worker gets a database of its own on the shared server.
        url, worker_db = _worker_database(url, worker), worker
    if not url:
        bin_dir = _pg_bin()
        if bin_dir is None:
            _no_postgres("no Postgres available (set COSMOS_TEST_DATABASE_URL or PG_BIN)")
        cluster = _TempCluster(bin_dir)
        try:
            url = cluster.start()
        except (subprocess.SubprocessError, OSError) as exc:
            cluster.stop()
            _no_postgres(f"could not start a temporary Postgres: {exc}")
    try:
        upgrade(url)
        _truncate(create_engine(url, poolclass=NullPool))
        yield url
    finally:
        if cluster is not None:
            cluster.stop()
        if worker_db is not None:
            _drop_database(url)


ALLOW_NO_DB = "COSMOS_TEST_ALLOW_NO_DB"
NO_DB_SKIP = "no Postgres for the DB tests"
"""The start of the skip reason of a DB test skipped under COSMOS_TEST_ALLOW_NO_DB=1."""


def _no_postgres(reason: str) -> None:
    """No database for the DB tests: they fail (more than half the suite would otherwise skip and the run
    still pass), unless COSMOS_TEST_ALLOW_NO_DB=1 says to skip them; the run then ends with a banner."""
    if os.environ.get(ALLOW_NO_DB) == "1":
        pytest.skip(f"{NO_DB_SKIP}: {reason}")
    pytest.fail(
        f"{reason}. The DB tests need Postgres (see CONTRIBUTING.md); "
        f"set {ALLOW_NO_DB}=1 to skip them instead",
        pytrace=False,
    )


def pytest_terminal_summary(terminalreporter: Any, exitstatus: int, config: pytest.Config) -> None:
    """A banner when DB tests were skipped for want of Postgres: such a run is not a pass."""
    skipped = [
        report
        for report in terminalreporter.stats.get("skipped", [])
        if isinstance(report.longrepr, tuple) and NO_DB_SKIP in str(report.longrepr[-1])
    ]
    if skipped:
        terminalreporter.write_sep("!", f"{len(skipped)} DB tests SKIPPED: no Postgres", red=True, bold=True)
        terminalreporter.write_line(
            f"{ALLOW_NO_DB}=1 skipped every test that needs the database: this run does not show the suite "
            "passes. Start Postgres (see CONTRIBUTING.md) and run the tests again.",
            red=True,
        )


def _admin_engine(url: str) -> Engine:
    """An AUTOCOMMIT engine on the server's `postgres` database, for CREATE and DROP DATABASE."""
    return create_engine(
        make_url(url).set(database="postgres"), poolclass=NullPool, isolation_level="AUTOCOMMIT"
    )


def _worker_database(url: str, worker: str) -> str:
    """A fresh database `<name>_<worker>` next to the one `url` names, and its URL."""
    worker_url = make_url(url).set(database=f"{make_url(url).database}_{worker}")
    admin = _admin_engine(url)
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{worker_url.database}" WITH (FORCE)'))
        conn.execute(text(f'CREATE DATABASE "{worker_url.database}"'))
    admin.dispose()
    return worker_url.render_as_string(hide_password=False)


def _drop_database(url: str) -> None:
    admin = _admin_engine(url)
    with admin.connect() as conn:
        conn.execute(text(f'DROP DATABASE IF EXISTS "{make_url(url).database}" WITH (FORCE)'))
    admin.dispose()


@pytest.fixture(scope="session")
def engine(pg_url: str) -> Iterator[Engine]:
    engine = create_engine(pg_url)
    yield engine
    engine.dispose()


DEFAULT_PROJECT = "default"
"""Slug of the first project, which every test starts with (id 1)."""


def _truncate(engine: Engine) -> None:
    """Empty every table, then create the first project again (the migration makes one)."""
    tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
    with engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
        conn.execute(
            text("INSERT INTO projects (slug, name) VALUES (:slug, :slug)"), {"slug": DEFAULT_PROJECT}
        )


@pytest.fixture
def clean_db(engine: Engine) -> Iterator[Engine]:
    """Truncates every table after the test."""
    yield engine
    _truncate(engine)


@pytest.fixture
def db(clean_db: Engine) -> Iterator[Session]:
    """A Session on the test database (expire_on_commit=False); tables are truncated afterwards."""
    with Session(clean_db, expire_on_commit=False) as session:
        yield session


# --- app and clients ------------------------------------------------------------------------


@pytest.fixture
def settings(pg_url: str, tmp_path: Path) -> Settings:
    """Test settings: dev login on, no GitHub access repo, blobs under tmp_path."""
    return Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="test-secret-key-at-least-32-characters",
        github_client_id="test-client-id",
        github_client_secret="test-client-secret",
        access_repo="",
        allowed_logins="",
        admin_logins="",
        storage="disk",
        blob_dir=tmp_path / "blobs",
        dev_login=True,
        web_dist=tmp_path / "no-web-dist",
    )


@pytest.fixture
def make_app(settings: Settings, clean_db: Engine) -> Iterator[Callable[..., FastAPI]]:
    """Factory: make_app(settings=None) -> FastAPI built with `settings` (or the given override)."""
    apps: list[FastAPI] = []

    def factory(custom: Settings | None = None) -> FastAPI:
        app = create_app(custom or settings)
        apps.append(app)
        return app

    yield factory
    for app in apps:
        app.state.engine.dispose()


@pytest.fixture
def app(make_app: Callable[..., FastAPI]) -> FastAPI:
    return make_app()


def dev_login(
    client: TestClient, login: str, role: str | None = "uploader", project: str | None = None
) -> None:
    """Log `client` in through /auth/dev-login: `role` in `project` (default: the first project);
    `role="admin"` without a project makes a site admin."""
    params = {"login": login}
    if role:
        params["role"] = role
    if project:
        params["project"] = project
    response = client.get("/auth/dev-login", params=params, follow_redirects=False)
    assert response.status_code == 302, response.text


@pytest.fixture
def new_client(app: FastAPI) -> Iterator[Callable[..., TestClient]]:
    """Factory: new_client(login=None, role="uploader", project=None) -> TestClient (logged in when `login`
    is given)."""
    clients: list[TestClient] = []

    def factory(
        login: str | None = None, role: str | None = "uploader", project: str | None = None
    ) -> TestClient:
        client = TestClient(app)
        clients.append(client)
        if login:
            dev_login(client, login, role, project)
        return client

    yield factory
    for client in clients:
        client.close()


@pytest.fixture
def client(new_client: Callable[..., TestClient]) -> TestClient:
    """Anonymous TestClient."""
    return new_client()


@pytest.fixture
def viewer_client(new_client: Callable[..., TestClient]) -> TestClient:
    return new_client("vera", "viewer")


@pytest.fixture
def uploader_client(new_client: Callable[..., TestClient]) -> TestClient:
    return new_client("uli", "uploader")


@pytest.fixture
def admin_client(new_client: Callable[..., TestClient]) -> TestClient:
    return new_client("ada", "admin")


# --- data helpers ---------------------------------------------------------------------------


def project_id(db: Session, slug: str | None = None) -> int:
    """Id of the project `slug` (default: the first project)."""
    return db.scalars(select(Project.id).where(Project.slug == (slug or DEFAULT_PROJECT))).one()


@pytest.fixture
def make_user(db: Session, settings: Settings) -> Callable[..., User]:
    """Factory: make_user(login="alice", role="uploader", project=None, **fields) -> committed User."""

    def factory(
        login: str = "alice", role: str = "uploader", project: str | None = None, **fields: Any
    ) -> User:
        site_admin = role == "site_admin" or (role == "admin" and project is None)
        user = upsert_user(db, settings, login, role="site_admin" if site_admin else "user")
        if not site_admin and role in PROJECT_ROLES:
            grant(db, project_id(db, project), user.id, role)
        for key, value in fields.items():
            setattr(user, key, value)
        db.commit()
        return user

    return factory


@pytest.fixture
def make_project(db: Session) -> Callable[..., Project]:
    """Factory: make_project(slug, name=None, repos=(), **fields) -> committed Project."""

    def factory(slug: str, name: str | None = None, repos: tuple[str, ...] = (), **fields: Any) -> Project:
        project = Project(slug=slug, name=name or slug, settings={}, **fields)
        db.add(project)
        db.flush()
        for repo in repos:
            db.add(ProjectRepo(project_id=project.id, full_name=repo))
        db.commit()
        return project

    return factory


@pytest.fixture
def make_token(db: Session) -> Callable[..., str]:
    """Factory: make_token(user, scope="full", name="test", project=None) -> plaintext API token."""

    def factory(user: User, scope: str = "full", name: str = "test", project: str | None = None) -> str:
        bound = project_id(db, project) if project or scope == "upload" else None
        _, plaintext = create_api_token(db, user, name, scope, bound)
        db.commit()
        return plaintext

    return factory


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def start_blind(client: TestClient, slug: str) -> dict[str, Any]:
    response = client.post(f"/api/studies/{slug}/blind")
    assert response.status_code == 200, response.text
    return response.json()


def begin_blind(db: Session, user_id: int, study_id: int) -> None:
    db.add(StudyBlind(study_id=study_id, user_id=user_id))
    db.commit()


@pytest.fixture(name="bearer")
def bearer_fixture() -> Callable[[str], dict[str, str]]:
    """bearer(token) -> Authorization headers."""
    return bearer


def collect_files(run_dir: Path) -> dict[str, bytes]:
    """Uploadable files of a run folder, keyed by relative POSIX path (a single log: by its name)."""
    if run_dir.is_file():
        return {run_dir.name: run_dir.read_bytes()}
    return {
        p.relative_to(run_dir).as_posix(): p.read_bytes()
        for p in sorted(run_dir.rglob("*"))
        if p.is_file() and p.suffix in UPLOAD_SUFFIXES
    }


def upload(
    client: TestClient,
    run_dir: Path,
    manifest: dict[str, Any] | None = None,
    *,
    finish: bool = True,
    headers: dict[str, str] | None = None,
) -> str:
    files = collect_files(run_dir)
    if manifest is None:
        manifest_path = run_dir / "manifest.json"
        manifest = (
            json.loads(manifest_path.read_text()) if run_dir.is_dir() and manifest_path.exists() else {}
        )
    by_sha = {hashlib.sha256(data).hexdigest(): data for data in files.values()}
    body = {
        "manifest": manifest,
        "files": [
            {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
            for path, data in files.items()
        ],
    }
    response = client.post("/api/uploads", json=body, headers=headers)
    assert response.status_code == 201, response.text
    slug = response.json()["run_slug"]
    for sha in response.json()["missing"]:
        put = client.put(f"/api/uploads/{slug}/blobs/{sha}", content=by_sha[sha], headers=headers)
        assert put.status_code == 204, put.text
    if finish:
        done = client.post(f"/api/uploads/{slug}/finish", headers=headers)
        assert done.status_code == 200, done.text
    return slug


@pytest.fixture
def upload_run() -> Callable[..., str]:
    """Factory: upload_run(client, run_dir, manifest=None, finish=True, headers=None) -> run slug."""
    return upload


@pytest.fixture(scope="session")
def mockrun_dir() -> Path:
    return FIXTURES / "mockrun"


# --- GitHub App -----------------------------------------------------------------------------


def _clear_github_caches() -> None:
    from cosmos.github_app import client, oidc

    client.clear_caches()
    oidc.clear_caches()


@pytest.fixture
def github() -> Iterator[FakeGitHub]:
    """A fake GitHub on a respx router; requests to any other host fail the test."""
    _clear_github_caches()
    fake = FakeGitHub()
    with respx.mock(assert_all_called=False) as router:
        fake.mount(router)
        yield fake
    _clear_github_caches()


def github_sign_in(client: TestClient, github: FakeGitHub, login: str = "octo") -> None:
    response = client.get("/auth/login", params={"next": "/"}, follow_redirects=False)
    assert response.status_code == 302, response.text
    state = parse_qs(urlparse(response.headers["location"]).query)["state"][0]
    response = client.get(
        "/auth/callback", params={"code": github.authorize(login), "state": state}, follow_redirects=False
    )
    assert response.status_code == 302, response.text


@pytest.fixture
def app_settings(settings: Settings, github: FakeGitHub) -> Settings:
    """`settings` with the fake GitHub's App: its id, key, client and webhook secret, and its URLs."""
    return settings.model_copy(update=github.settings())


@contextmanager
def trickling_server() -> Iterator[str]:
    """An HTTP server on loopback that answers every request one header byte every 0.2 seconds, forever."""

    class Slow(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            self.request.recv(65536)
            self.request.sendall(b"HTTP/1.1 200 OK\r\nX-Slow: ")
            for _ in range(200):
                time.sleep(0.2)
                try:
                    self.request.sendall(b"z")
                except OSError:
                    return

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True
        allow_reuse_address = True

    with Server(("127.0.0.1", 0), Slow) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f"http://127.0.0.1:{server.server_address[1]}/hook"
        finally:
            server.shutdown()


@pytest.fixture
def cosmos_server(make_app: Callable[..., FastAPI]) -> Iterator[str]:
    """The app on a free loopback port, served by uvicorn in a thread; yields its URL."""
    import uvicorn

    port = _free_port()
    server = uvicorn.Server(
        uvicorn.Config(make_app(), host="127.0.0.1", port=port, log_config=None, access_log=False)
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        assert time.monotonic() < deadline and thread.is_alive(), "uvicorn did not start"
        time.sleep(0.05)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(timeout=10)
