"""Shared pytest fixtures.

Database
    pg_url          (session) URL of a migrated throwaway Postgres: `COSMOS_TEST_DATABASE_URL` if set, else a
                    cluster started with initdb/pg_ctl from `PG_BIN` (default: newest /usr/lib/postgresql/*/bin)
                    on a free port in a temp dir. DB tests are skipped when neither is available.
    engine          (session) SQLAlchemy engine for `pg_url`.
    db              a Session for direct ORM access; all tables are truncated after the test.

App
    settings        Settings for tests (dev login on, blobs in tmp_path, http public URL). Override fields
                    with `settings.model_copy(update={...})` and build your own app with `make_app`.
    make_app        factory: make_app(settings=None) -> FastAPI (truncation is handled for you).
    app / client    the app and an anonymous TestClient.
    new_client      factory: new_client(login=None, role="uploader") -> TestClient, logged in via dev-login when
                    `login` is given. Each client has its own cookie jar.
    viewer_client / uploader_client / admin_client
                    TestClients logged in as "vera" (viewer), "uli" (uploader), "ada" (admin).

Helpers
    make_user       factory: make_user(login="alice", role="uploader", **fields) -> User (committed).
    make_token      factory: make_token(user, scope="full", name="test") -> plaintext token.
    bearer          bearer(token) -> {"Authorization": "Bearer ..."} headers.
    upload_run      factory: upload_run(client, run_dir, manifest=None, finish=True, headers=None) -> slug; drives
                    POST /api/uploads, PUT of every missing blob, and finish (run ends up `queued`). `run_dir`
                    may be a single log, uploaded under its own name.
    mockrun_dir     Path of tests/fixtures/mockrun (real `experiments.run --mock` output).
"""

from __future__ import annotations

import glob
import hashlib
import json
import os
import shutil
import socket
import subprocess
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session

from cosmos.api.app import create_app
from cosmos.auth import create_api_token, upsert_user
from cosmos.config import Settings
from cosmos.migrations import upgrade
from cosmos.models import Base, User

FIXTURES = Path(__file__).parent / "fixtures"
UPLOAD_SUFFIXES = (".eval", ".json", ".html")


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
    if not url:
        bin_dir = _pg_bin()
        if bin_dir is None:
            pytest.skip("no Postgres available (set COSMOS_TEST_DATABASE_URL or PG_BIN)")
        cluster = _TempCluster(bin_dir)
        try:
            url = cluster.start()
        except (subprocess.SubprocessError, OSError) as exc:
            cluster.stop()
            pytest.skip(f"could not start a temporary Postgres: {exc}")
    try:
        upgrade(url)
        yield url
    finally:
        if cluster is not None:
            cluster.stop()


@pytest.fixture(scope="session")
def engine(pg_url: str) -> Iterator[Engine]:
    engine = create_engine(pg_url)
    yield engine
    engine.dispose()


def _truncate(engine: Engine) -> None:
    tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
    with engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))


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
        secret_key="test-secret-key",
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


def dev_login(client: TestClient, login: str, role: str | None = "uploader") -> None:
    """Log `client` in through /auth/dev-login (creates the user with `role` or updates its role)."""
    params = {"login": login}
    if role:
        params["role"] = role
    response = client.get("/auth/dev-login", params=params, follow_redirects=False)
    assert response.status_code == 302, response.text


@pytest.fixture
def new_client(app: FastAPI) -> Iterator[Callable[..., TestClient]]:
    """Factory: new_client(login=None, role="uploader") -> TestClient (logged in when `login` is given)."""
    clients: list[TestClient] = []

    def factory(login: str | None = None, role: str | None = "uploader") -> TestClient:
        client = TestClient(app)
        clients.append(client)
        if login:
            dev_login(client, login, role)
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


@pytest.fixture
def make_user(db: Session, settings: Settings) -> Callable[..., User]:
    """Factory: make_user(login="alice", role="uploader", **fields) -> committed User."""

    def factory(login: str = "alice", role: str = "uploader", **fields: Any) -> User:
        user = upsert_user(db, settings, login, role=role)
        for key, value in fields.items():
            setattr(user, key, value)
        db.commit()
        return user

    return factory


@pytest.fixture
def make_token(db: Session) -> Callable[..., str]:
    """Factory: make_token(user, scope="full", name="test") -> plaintext API token."""

    def factory(user: User, scope: str = "full", name: str = "test") -> str:
        _, plaintext = create_api_token(db, user, name, scope)
        db.commit()
        return plaintext

    return factory


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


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
