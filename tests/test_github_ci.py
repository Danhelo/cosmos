"""Uploads from GitHub Actions with OIDC, the `cosmos` check run and the PR comment
(docs/specs/02-github-app.md), and `cosmos upload --github-oidc`.

GitHub, the Actions OIDC issuer and its keys are `tests/github_fake.py` (respx; nothing reaches the network).
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import shutil
import threading
import time
import uuid
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from conftest import dev_login, github_sign_in, upload
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from github_fake import OIDC_KID, FakeGitHub, pem, sign_webhook
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session
from typer.testing import CliRunner

from cosmos import cli, jobs
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.github_app import checks, oidc, webhooks
from cosmos.github_app.issues import create_issue
from cosmos.github_app.jwt import encode_rs256
from cosmos.models import (
    ApiToken,
    CheckRun,
    Commit,
    Job,
    Notification,
    Project,
    ProjectRepo,
    Run,
    User,
    WebSession,
)
from cosmos.storage import make_blob_store
from cosmos.worker import (
    process_github_job,
    process_job,
    recompute_health,
    reindex,
    remove_stale_uploads,
    run_worker,
)

FIXTURE = Path(__file__).parent / "fixtures" / "mockrun"
SHA = "a" * 40
HEAD = "b" * 40
MERGE = "c" * 40
NEWER = "d" * 40
INSTALLATION = 9


@pytest.fixture
def ci(github: FakeGitHub, db: Session) -> FakeGitHub:
    """org/evals (repository id 11, the App installed) linked to the first project; org/stray is installed
    but linked nowhere."""
    github.add_repo("org/evals", repo_id=11)
    github.add_repo("org/stray", repo_id=21)
    github.install(INSTALLATION, "org", ["org/evals", "org/stray"])
    db.add(ProjectRepo(project_id=1, full_name="org/evals", github_repo_id=11, installation_id=INSTALLATION))
    db.commit()
    return github


@pytest.fixture
def ci_client(make_app, app_settings: Settings, ci: FakeGitHub):
    with TestClient(make_app(app_settings)) as client:
        yield client


@pytest.fixture
def run_dir(tmp_path: Path) -> Path:
    """One scenario and condition of the mock run."""
    dest = tmp_path / "run"
    shutil.copytree(FIXTURE / "mfa_rumor" / "baseline", dest / "mfa_rumor" / "baseline")
    shutil.copy(FIXTURE / "results-mfa_rumor-baseline.json", dest)
    return dest


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def files_of(run_dir: Path) -> list[dict]:
    return [
        {
            "path": p.relative_to(run_dir).as_posix(),
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "size": p.stat().st_size,
        }
        for p in sorted(run_dir.rglob("*"))
        if p.is_file()
    ]


def announce(client: TestClient, run_dir: Path, token: str, manifest: dict | None = None):
    body = {"manifest": {"sha": SHA} if manifest is None else manifest, "files": files_of(run_dir)}
    return client.post("/api/uploads", json=body, headers=bearer(token))


def send_blobs(client: TestClient, run_dir: Path, created: dict, token: str) -> None:
    by_sha = {
        hashlib.sha256(p.read_bytes()).hexdigest(): p.read_bytes() for p in run_dir.rglob("*") if p.is_file()
    }
    for sha in created["missing"]:
        response = client.put(
            f"/api/uploads/{created['run_slug']}/blobs/{sha}", content=by_sha[sha], headers=bearer(token)
        )
        assert response.status_code == 204, response.text


def ci_upload(client: TestClient, run_dir: Path, token: str, manifest: dict | None = None) -> str:
    """The CLI's flow: the OIDC token creates the upload, its `upload_token` sends the blobs and finishes."""
    response = announce(client, run_dir, token, manifest)
    assert response.status_code == 201, response.text
    created = response.json()
    send_blobs(client, run_dir, created, created["upload_token"])
    done = client.post(f"/api/uploads/{created['run_slug']}/finish", headers=bearer(created["upload_token"]))
    assert done.status_code == 200, done.text
    return created["run_slug"]


def the_run(db: Session, slug: str) -> Run:
    db.expire_all()
    return db.scalar(select(Run).where(Run.slug == slug))


def claims_of(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


# --- uploads with an OIDC token -------------------------------------------------------------


def test_a_workflow_uploads_with_its_oidc_token(ci_client, ci, db, run_dir, admin_client):
    token = ci.oidc_token("org/evals")
    response = announce(ci_client, run_dir, token, {"sha": SHA, "pr": 99, "branch": "made-up"})
    assert response.status_code == 201, response.text
    created = response.json()
    assert created["upload_token"].startswith("cos_up_") and created["resumed"] is False
    send_blobs(ci_client, run_dir, created, created["upload_token"])
    done = ci_client.post(
        f"/api/uploads/{created['run_slug']}/finish", headers=bearer(created["upload_token"])
    )
    assert done.status_code == 200 and done.json()["status"] == "queued"

    run = the_run(db, created["run_slug"])
    uploader = db.get(User, run.uploader_id)
    assert (uploader.login, uploader.role, uploader.name) == (
        "org/evals[ci]",
        "user",
        "GitHub Actions (org/evals)",
    )
    assert run.project_id == 1 and run.source == {
        "via": "ci",
        "repository": "org/evals",
        "repository_id": 11,
        "workflow": "cosmos",
        "run_id": "7001",
        "run_attempt": "1",
        "actor": "octo",
        "event": "push",
        "ref": "refs/heads/main",
        "head_sha": SHA,
        "pr": None,
    }
    commit = db.get(Commit, run.commit_id)
    assert (commit.sha, commit.branch, commit.pr) == (SHA, "main", None)  # GitHub's, not the manifest's
    kinds = db.scalars(select(Job.kind).where(Job.run_id == run.id).order_by(Job.id)).all()
    assert kinds == [jobs.GITHUB_CHECK, jobs.PARSE]
    shown = admin_client.get(f"/api/runs/{run.slug}").json()["source"]
    assert shown["via"] == "ci" and shown["url"] == "https://github.com/org/evals/actions/runs/7001"


def test_the_same_workflow_runs_oidc_token_may_continue_its_upload(ci_client, ci, db, run_dir):
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    fresh = ci.oidc_token("org/evals")  # a later step of the same workflow run
    send_blobs(ci_client, run_dir, created, fresh)
    assert (
        ci_client.post(f"/api/uploads/{created['run_slug']}/finish", headers=bearer(fresh)).status_code == 200
    )
    again = announce(ci_client, run_dir, ci.oidc_token("org/evals"))
    assert again.status_code == 201 and again.json()["resumed"] is False


def now() -> int:
    return int(time.time())


@pytest.mark.parametrize(
    ("claims", "detail"),
    [
        ({"aud": "https://other.example"}, "not for this server"),
        ({"aud": ["https://other.example", "sts.amazonaws.com"]}, "not for this server"),
        ({"iss": "https://evil.example"}, "another issuer"),
        ({"exp": 1_000_000}, "expired"),
        ({"nbf": 4_000_000_000}, "not valid yet"),
        ({"iat": "old"}, "more than 10 minutes old"),
        ({"repository_id": None}, "lacks repository_id"),
        ({"sha": ""}, "lacks sha"),
    ],
)
def test_oidc_tokens_are_checked(ci_client, ci, run_dir, claims: dict, detail: str):
    if claims.get("iat") == "old":
        claims = {"iat": now() - 1200, "nbf": now() - 1200}
    response = announce(ci_client, run_dir, ci.oidc_token("org/evals", **claims))
    assert response.status_code == 401, response.text
    assert detail in response.json()["detail"]


def test_an_audience_list_with_ours_is_accepted(ci_client, ci, run_dir):
    token = ci.oidc_token("org/evals", aud=["sts.amazonaws.com", "http://testserver"])
    assert announce(ci_client, run_dir, token).status_code == 201


def test_a_forged_signature_or_unknown_key_is_refused(ci_client, ci, run_dir):
    forger = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    forged = encode_rs256(ci.oidc_claims("org/evals"), pem(forger), kid=OIDC_KID)
    assert announce(ci_client, run_dir, forged).status_code == 401
    unknown = encode_rs256(ci.oidc_claims("org/evals"), pem(forger), kid="someone-else")
    for _ in range(3):
        response = announce(ci_client, run_dir, unknown)
        assert response.status_code == 401 and "unknown signing key" in response.json()["detail"]
    jwks_calls = [call for call in ci.calls if call[1] == "/.well-known/jwks"]
    assert len(jwks_calls) == 1  # an unknown kid refetches the keys at most once a minute


def test_the_issuer_not_answering_is_asked_once_a_minute(ci_client, ci, run_dir):
    """Made-up tokens cannot have the server fetch the JWKS on every request while the issuer fails."""
    ci.down = True
    bogus = encode_rs256(ci.oidc_claims("org/evals"), pem(ci.oidc_key), kid="made-up")
    for _ in range(5):
        assert announce(ci_client, run_dir, bogus).status_code == 503
    assert len([call for call in ci.calls if call[1] == "/.well-known/jwks"]) == 1


def test_concurrent_unknown_keys_fetch_the_jwks_once(app_settings, monkeypatch):
    fetched: list[float] = []

    def slow_fetch(settings: Settings) -> dict:
        fetched.append(time.monotonic())
        time.sleep(0.2)
        return {}

    monkeypatch.setattr(oidc, "_fetch_jwks", slow_fetch)
    results: list[object] = []
    threads = [
        threading.Thread(target=lambda: results.append(oidc.signing_key(app_settings, "nope")))
        for _ in range(8)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(fetched) == 1 and results == [None] * 8


def test_the_issuer_not_answering_is_503(ci_client, ci, run_dir):
    ci.down = True
    response = announce(ci_client, run_dir, ci.oidc_token("org/evals"))
    assert response.status_code == 503


@pytest.mark.parametrize("case", ["no link", "uploads off", "no installation", "inactive", "project deleted"])
def test_only_a_linked_repo_with_uploads_on_and_the_app_may_upload(ci_client, ci, db, run_dir, case: str):
    repo = "org/evals"
    if case == "no link":
        repo = "org/stray"
    elif case == "uploads off":
        db.execute(update(ProjectRepo).values(ci={"upload": False}))
    elif case == "no installation":
        db.execute(update(ProjectRepo).values(installation_id=None))
    elif case == "inactive":
        db.execute(update(ProjectRepo).values(active=False))
    else:
        db.execute(update(Project).where(Project.id == 1).values(deleted_at=Project.created_at))
    db.commit()
    response = announce(ci_client, run_dir, ci.oidc_token(repo))
    assert response.status_code == 403
    assert response.json()["detail"] == "this repository is not set up for cosmos uploads"


def test_the_link_is_found_by_repository_id_not_name(ci_client, ci, db, run_dir):
    """A renamed repository keeps uploading; a new repository with the old name does not."""
    db.execute(update(ProjectRepo).values(full_name="org/evals-old-name"))
    db.commit()
    assert announce(ci_client, run_dir, ci.oidc_token("org/evals")).status_code == 201
    impostor = ci.oidc_token("org/evals", repository_id="999")
    assert announce(ci_client, run_dir, impostor).status_code == 403


def test_a_reader_of_a_private_repo_cannot_claim_its_link(make_app, app_settings, github, db, run_dir):
    """An outside collaborator who only reads a private repository cannot link it to a project of their own,
    even where projects are created at once: it would make its pushers members of their project, send its CI
    uploads there and keep its owners from linking it. Someone who pushes to it can."""
    github.add_repo("org/secret", repo_id=50)
    github.install(INSTALLATION, "org", ["org/secret"])
    github.add_user("rita", reads=("org/secret",))
    github.add_user("olga", writes=("org/secret",))
    custom = app_settings.model_copy(update={"dev_login": False, "project_creation": "open"})
    app = make_app(custom)
    with TestClient(app) as rita, TestClient(app) as olga:
        github_sign_in(rita, github, "rita")
        claim = rita.post(
            "/api/project-requests", json={"slug": "ritas", "name": "R", "repos": ["org/secret"]}
        )
        assert claim.status_code == 422 and "takes push access" in claim.json()["detail"]
        github_sign_in(olga, github, "olga")
        own = olga.post("/api/project-requests", json={"slug": "olgas", "name": "O", "repos": ["org/secret"]})
        assert own.status_code == 201 and own.json()["status"] == "approved", own.text
    with TestClient(app) as anyone:
        uploaded = announce(anyone, run_dir, github.oidc_token("org/secret", repository_id="50"))
    assert uploaded.status_code == 201, uploaded.text
    run = db.scalar(select(Run).where(Run.slug == uploaded.json()["run_slug"]))
    assert run.project.slug == "olgas"


@pytest.mark.parametrize("how", ["approved request", "open creation", "cosmos create-project"])
def test_a_project_made_without_the_repository_id_takes_ci_uploads(
    make_app, app_settings, github, db, run_dir, monkeypatch, how: str
):
    """The setup page's path for a team that is not admin: request a project with the installation's repos
    and have a site admin approve it (or open creation, or `cosmos create-project --repo`). The links learn
    the repository's id and default branch from GitHub, so the workflow's first upload works."""
    github.add_repo("org/evals", repo_id=11, default_branch="trunk")
    github.install(INSTALLATION, "org", ["org/evals"])
    github.add_user("octo", writes=("org/evals",))
    if how == "cosmos create-project":
        monkeypatch.setattr(cli, "_settings", lambda: app_settings)
        cli.do_create_project("evals", "Evals", ["org/evals"], "")
    else:
        creation = "open" if how == "open creation" else "approval"
        custom = app_settings.model_copy(update={"dev_login": False, "project_creation": creation})
        with TestClient(make_app(custom)) as client:
            github_sign_in(client, github)
            body = {"slug": "evals", "name": "Evals", "repos": ["org/evals"], "installation_id": INSTALLATION}
            request = client.post("/api/project-requests", json=body)
            assert request.status_code == 201, request.text
        if how == "approved request":
            with TestClient(make_app(app_settings)) as admin:
                dev_login(admin, "ada", "admin")
                approve = f"/api/project-requests/{request.json()['id']}/approve"
                assert admin.post(approve, json={}).status_code == 201
    link = db.scalar(select(ProjectRepo).where(ProjectRepo.full_name == "org/evals"))
    assert (link.github_repo_id, link.installation_id, link.default_branch) == (11, INSTALLATION, "trunk")
    with TestClient(make_app(app_settings)) as client:
        slug = ci_upload(client, run_dir, github.oidc_token("org/evals"))
    assert the_run(db, slug).project.slug == "evals"


def test_without_the_app_oidc_uploads_are_refused(make_app, settings, ci, run_dir):
    with TestClient(make_app(settings)) as client:
        response = announce(client, run_dir, ci.oidc_token("org/evals"))
    assert response.status_code == 403 and "no GitHub App" in response.json()["detail"]


def test_a_disabled_bot_user_stops_uploads(ci_client, ci, db, run_dir):
    assert announce(ci_client, run_dir, ci.oidc_token("org/evals")).status_code == 201
    db.execute(update(User).where(User.login == "org/evals[ci]").values(disabled=True))
    db.commit()
    assert announce(ci_client, run_dir, ci.oidc_token("org/evals")).status_code == 403


def pr_token(ci: FakeGitHub, number: int = 5, **claims) -> str:
    return ci.oidc_token(
        "org/evals",
        **({"event_name": "pull_request", "ref": f"refs/pull/{number}/merge", "sha": MERGE} | claims),
    )


def test_a_pull_request_upload_resolves_the_head_commit(ci_client, ci, db, run_dir):
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    slug = ci_upload(ci_client, run_dir, pr_token(ci), {"sha": HEAD.upper(), "pr": 1, "branch": "main"})
    run = the_run(db, slug)
    commit = db.get(Commit, run.commit_id)
    assert (commit.sha, commit.pr, commit.branch) == (HEAD, 5, "feature/x")
    assert run.source["head_sha"] == HEAD and run.source["pr"] == 5 and run.source["event"] == "pull_request"
    merge = announce(ci_client, run_dir, pr_token(ci, run_id="7002"), {"sha": MERGE})
    assert merge.status_code == 201  # the merge commit the workflow checked out is fine too
    wrong = announce(ci_client, run_dir, pr_token(ci, run_id="7003"), {"sha": "d" * 40})
    assert wrong.status_code == 422
    assert wrong.json()["detail"] == (
        f"manifest sha {'d' * 40} is not the commit of this workflow run ({HEAD} or {MERGE})"
    )
    missing = announce(ci_client, run_dir, pr_token(ci, number=6, run_id="7004"), {"sha": HEAD})
    assert missing.status_code == 422 and "pull request #6" in missing.json()["detail"]


def test_a_push_upload_must_be_the_pushed_commit(ci_client, ci, run_dir):
    response = announce(ci_client, run_dir, ci.oidc_token("org/evals"), {"sha": HEAD})
    assert response.status_code == 422 and f"({SHA})" in response.json()["detail"]


def test_an_abbreviated_sha_of_the_workflow_commit_is_the_workflow_commit(ci_client, ci, db, run_dir):
    """Inspect records `git rev-parse --short HEAD` in its logs, and `cosmos upload` of plain Inspect logs
    takes that as the run's sha: the workflow's commit abbreviated (7 or more hex digits) is that commit."""
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"), {"sha": SHA[:7].upper()})
    assert db.get(Commit, the_run(db, slug).commit_id).sha == SHA
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    slug = ci_upload(ci_client, run_dir, pr_token(ci, run_id="7002"), {"sha": HEAD[:9]})
    assert db.get(Commit, the_run(db, slug).commit_id).sha == HEAD
    for sha in (SHA[:6], NEWER[:7], f"{SHA[:7]}x"):
        response = announce(ci_client, run_dir, ci.oidc_token("org/evals", run_id="7003"), {"sha": sha})
        assert response.status_code == 422, sha
        assert response.json()["detail"].startswith(f"manifest sha {sha.lower()} is not the commit")


def test_a_pull_request_upload_takes_the_head_its_merge_commit_was_made_of(
    ci_client, ci, db, run_dir, app_settings
):
    """Someone pushes to the PR while its workflow runs: the workflow's merge commit still names the head it
    tested, and the check run goes on that commit, not on the newer one."""
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    ci.add_merge("org/evals", MERGE, "e" * 40, HEAD)
    ci.add_pull("org/evals", 5, NEWER, "feature/x")
    slug = ci_upload(ci_client, run_dir, pr_token(ci), {"sha": HEAD})
    run = the_run(db, slug)
    assert run.source["head_sha"] == HEAD and db.get(Commit, run.commit_id).sha == HEAD
    newer = announce(ci_client, run_dir, pr_token(ci, run_id="7002"), {"sha": NEWER})
    assert newer.status_code == 422 and f"({HEAD} or {MERGE})" in newer.json()["detail"]
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["head_sha"] == HEAD


@pytest.mark.parametrize("event", ["pull_request", "push"])
def test_branch_and_pr_of_a_ci_run_come_from_github_not_an_earlier_upload(
    ci_client, ci, db, run_dir, make_user, make_token, admin_client, event: str
):
    """An uploader's manifest named the commit's PR and branch first; a CI upload of that commit puts
    GitHub's on it, and only GitHub's PR pins the CI run on merge."""
    token = make_token(make_user("uli"), scope="upload")
    upload(ci_client, run_dir, {"sha": HEAD, "pr": 99, "branch": "made-up"}, headers=bearer(token))
    if event == "pull_request":
        ci.add_pull("org/evals", 5, HEAD, "feature/x")
        slug = ci_upload(ci_client, run_dir, pr_token(ci), {"sha": HEAD})
        expected = (5, "feature/x")
    else:
        slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals", sha=HEAD), {"sha": HEAD})
        expected = (None, "main")
    run = the_run(db, slug)
    run.status = "ready"
    db.commit()
    shown = admin_client.get(f"/api/runs/{slug}").json()
    assert (shown["pr"], shown["branch"]) == expected
    assert webhooks.pin_merged(db, 11, 99) == []
    if event == "pull_request":
        assert (db.get(Commit, run.commit_id).pr, db.get(Commit, run.commit_id).branch) == expected
        listed = [r["slug"] for r in admin_client.get("/api/runs", params={"pr": 5}).json()["items"]]
        assert slug in listed
        assert [pinned.slug for pinned in webhooks.pin_merged(db, 11, 5)] == [slug]


def test_a_manifest_without_a_sha_takes_the_workflow_commit_and_its_message(ci_client, ci, db, run_dir):
    ci.commits[("org/evals", SHA)] = "Fix the rollback\n\nLonger body."
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"), {})
    commit = db.get(Commit, the_run(db, slug).commit_id)
    assert (commit.sha, commit.message) == (SHA, "Fix the rollback")


def test_another_workflow_run_cannot_continue_the_upload(ci_client, ci, db, run_dir, monkeypatch):
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    slug, missing = created["run_slug"], created["missing"][0]
    other_run = ci.oidc_token("org/evals", run_id="7002")
    assert (
        ci_client.put(
            f"/api/uploads/{slug}/blobs/{missing}", content=b"x", headers=bearer(other_run)
        ).status_code
        == 403
    )
    finish = ci_client.post(f"/api/uploads/{slug}/finish", headers=bearer(other_run))
    assert (
        finish.status_code == 403 and finish.json()["detail"] == "this upload belongs to another workflow run"
    )
    other_repo = ci.oidc_token("org/stray")
    assert ci_client.post(f"/api/uploads/{slug}/finish", headers=bearer(other_repo)).status_code == 403

    second = announce(ci_client, run_dir, other_run).json()
    assert (
        ci_client.post(
            f"/api/uploads/{second['run_slug']}/finish", headers=bearer(created["upload_token"])
        ).status_code
        == 403
    )
    reuse = announce(ci_client, run_dir, created["upload_token"])
    assert reuse.status_code == 403 and "only continues the upload" in reuse.json()["detail"]
    monkeypatch.setattr(oidc, "UPLOAD_TOKEN_TTL", -1)
    stale = announce(ci_client, run_dir, ci.oidc_token("org/evals", run_id="7005")).json()["upload_token"]
    expired = ci_client.post(f"/api/uploads/{slug}/finish", headers=bearer(stale))
    assert expired.status_code == 401 and "expired" in expired.json()["detail"]
    assert ci_client.post(f"/api/uploads/{slug}/finish", headers=bearer("cos_up_forged.x")).status_code == 401


def test_a_mangled_upload_token_is_401_not_500(ci_client, ci):
    headers = {"Authorization": "Bearer cos_up_abc.\xe9".encode("latin-1")}
    response = ci_client.post("/api/uploads/abcd2345/finish", headers=headers)
    assert response.status_code == 401 and response.json()["detail"] == "invalid upload token"


def test_ci_tokens_open_nothing_but_uploads(ci_client, ci, run_dir):
    token = ci.oidc_token("org/evals")
    upload_token = announce(ci_client, run_dir, token).json()["upload_token"]
    for value in (token, upload_token):
        for path in ("/api/me", "/api/runs", "/api/projects", "/api/tokens"):
            assert ci_client.get(path, headers=bearer(value)).status_code == 401, path


def test_a_ci_upload_cannot_name_another_project(ci_client, ci, run_dir, make_project):
    make_project("elsewhere")
    response = announce(ci_client, run_dir, ci.oidc_token("org/evals"), {"sha": SHA, "project": "elsewhere"})
    assert response.status_code == 422 and "bound to project default" in response.json()["detail"]


# --- the check run --------------------------------------------------------------------------


def checks_of(ci: FakeGitHub) -> list[dict]:
    return ci.check_runs_of("org/evals")


def test_the_check_run_follows_the_run(ci_client, ci, db, run_dir, app_settings):
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    token = pr_token(ci)
    created = announce(ci_client, run_dir, token, {"sha": HEAD}).json()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["name"] == "cosmos" and check["head_sha"] == HEAD and check["status"] == "in_progress"
    assert check["details_url"] == f"http://testserver/runs/{created['run_slug']}"
    assert check["output"]["title"] == "uploading"

    send_blobs(ci_client, run_dir, created, created["upload_token"])
    ci_client.post(f"/api/uploads/{created['run_slug']}/finish", headers=bearer(created["upload_token"]))
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    run = the_run(db, created["run_slug"])
    assert run.status == "ready"
    assert check["status"] == "completed" and check["conclusion"] == "success"
    assert check["output"]["title"] == f"{run.summary['samples']} samples · clean"  # the run's health
    summary = check["output"]["summary"]
    assert f"](http://testserver/runs/{run.slug})" in summary
    assert "| `mfa_rumor` | `baseline` |" in summary and "No health flags." in summary
    row = db.scalar(select(CheckRun).where(CheckRun.run_id == run.id))
    assert (row.status, row.conclusion, row.head_sha, row.repo) == ("completed", "success", HEAD, "org/evals")


def test_a_run_that_fails_to_parse_fails_the_check(ci_client, ci, db, tmp_path, app_settings):
    broken = tmp_path / "broken"
    broken.mkdir()
    (broken / "x.eval").write_bytes(b"not a zip at all")
    slug = ci_upload(ci_client, broken, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    assert the_run(db, slug).status == "failed"
    (check,) = checks_of(ci)
    assert check["conclusion"] == "failure" and check["output"]["title"] == "parse failed"
    assert "```text\n" in check["output"]["summary"]


def test_rerequesting_the_check_recomputes_it(ci_client, ci, db, run_dir, app_settings):
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    updates = check["updates"]
    body = json.dumps({"action": "rerequested", "check_run": {"id": check["id"]}}).encode()
    headers = {
        "X-GitHub-Event": "check_run",
        "X-GitHub-Delivery": str(uuid.uuid4()),
        "X-Hub-Signature-256": sign_webhook(body),
    }
    assert ci_client.post("/api/github/webhook", content=body, headers=headers).status_code == 202
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["updates"] == updates + 1 and check["conclusion"] == "success"
    assert the_run(db, slug).status == "ready"


def test_the_check_run_can_be_turned_off(ci_client, ci, db, run_dir, app_settings):
    db.execute(update(ProjectRepo).values(ci={"check_run": False}))
    db.commit()
    ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    assert checks_of(ci) == []


def test_runs_uploaded_with_a_token_get_no_check_run(
    ci_client, ci, db, run_dir, app_settings, make_user, make_token
):
    token = make_token(make_user("uli"), scope="upload")
    upload(ci_client, run_dir, {"sha": SHA}, headers=bearer(token))
    run_worker(app_settings, once=True)
    assert checks_of(ci) == [] and db.scalars(select(Job.kind)).all().count(jobs.GITHUB_CHECK) == 0


def test_github_not_answering_retries_the_check_later(ci_client, ci, db, run_dir, app_settings):
    """A retry waits (30 seconds, then 5 minutes), so GitHub not answering for a moment does not use up every
    attempt at once and lose the check run's completion."""
    ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    ci.down = True

    def waits() -> list[tuple[str, int, float | None]]:
        db.expire_all()
        rows = db.execute(
            select(Job.status, Job.attempts, func.extract("epoch", Job.run_after - func.now()))
            .where(Job.kind == jobs.GITHUB_CHECK)
            .order_by(Job.id)
        ).all()
        db.commit()
        return [(status, attempts, None if wait is None else float(wait)) for status, attempts, wait in rows]

    def time_passes() -> None:
        db.execute(update(Job).where(Job.run_after.is_not(None)).values(run_after=func.now()))
        db.commit()

    run_worker(app_settings, once=True)
    assert [(status, attempts) for status, attempts, _ in waits()] == [("queued", 1)]
    assert 25 < waits()[0][2] <= 30
    run_worker(app_settings, once=True)
    assert waits()[0][:2] == ("queued", 1)  # not due yet
    time_passes()
    run_worker(app_settings, once=True)
    assert waits()[0][:2] == ("queued", 2) and 290 < waits()[0][2] <= 300
    time_passes()
    run_worker(app_settings, once=True)
    (job,) = db.scalars(select(Job).where(Job.kind == jobs.GITHUB_CHECK)).all()
    assert job.status == "failed" and job.attempts == jobs.MAX_ATTEMPTS and "503" in job.error

    ci.down = False
    db.execute(update(Job).where(Job.kind == jobs.GITHUB_CHECK).values(status="queued", attempts=0))
    db.commit()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["conclusion"] == "success"


def test_an_abandoned_ci_upload_completes_its_check(ci_client, ci, db, run_dir, app_settings):
    """The workflow was cancelled after announcing the upload: the stale-upload sweep removes the run and its
    check run stops being in progress (a required check would block the PR forever)."""
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["status"] == "in_progress"
    assert remove_stale_uploads(db, app_settings.stale_upload_hours, utcnow() + timedelta(days=2)) == 1
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert (check["status"], check["conclusion"]) == ("completed", "neutral")
    assert check["output"]["title"] == "the upload was not finished"
    assert the_run(db, created["run_slug"]).deleted_at is not None


def test_deleting_and_restoring_a_ci_run_updates_its_check(ci_client, ci, db, run_dir, app_settings):
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    with TestClient(ci_client.app) as admin:
        dev_login(admin, "ada", "admin")
        assert admin.delete(f"/api/runs/{slug}").status_code == 204
        run_worker(app_settings, once=True)
        (check,) = checks_of(ci)
        assert (check["conclusion"], check["output"]["title"]) == ("neutral", "the run was deleted")
        assert admin.post(f"/api/runs/{slug}/restore").status_code == 200
        run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["conclusion"] == "success"


def test_two_check_jobs_of_one_run_make_one_check_run(ci_client, ci, db, run_dir, app_settings, engine):
    """The upload's start job is still waiting for GitHub when the parse finishes and another worker runs the
    completion job: they take turns, so GitHub gets one check run, completed."""
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    slug = created["run_slug"]
    respond = ci.respond
    in_post, b_done = threading.Event(), threading.Event()

    def slow(request: httpx.Request) -> httpx.Response:
        if (
            threading.current_thread().name == "A"
            and request.method == "POST"
            and "check-runs" in str(request.url)
        ):
            in_post.set()
            b_done.wait(20)  # GitHub is slow to answer worker A
        return respond(request)

    for route in ci.router.routes:
        route.side_effect = slow
    with Session(engine) as session:
        first = jobs.claim(session, [jobs.GITHUB_CHECK]).id
    results: dict[str, bool] = {}

    def worker_a() -> None:
        with Session(engine, expire_on_commit=False) as session:
            results["A"] = process_github_job(session, app_settings, session.get(Job, first))

    a = threading.Thread(target=worker_a, name="A")
    a.start()
    assert in_post.wait(20)
    send_blobs(ci_client, run_dir, created, created["upload_token"])
    assert (
        ci_client.post(f"/api/uploads/{slug}/finish", headers=bearer(created["upload_token"])).status_code
        == 200
    )

    def worker_b() -> None:
        with Session(engine, expire_on_commit=False) as session:
            process_job(session, make_blob_store(app_settings), jobs.claim(session, [jobs.PARSE]))
            second = jobs.claim(session, [jobs.GITHUB_CHECK])
            results["B"] = process_github_job(session, app_settings, second)

    b = threading.Thread(target=worker_b, name="B")
    b.start()
    time.sleep(0.5)  # B waits for A's turn
    b_done.set()
    a.join(30)
    b.join(30)
    assert results == {"A": True, "B": True}
    (check,) = checks_of(ci)
    assert (check["status"], check["conclusion"]) == ("completed", "success")
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(CheckRun)) == 1


def test_a_run_that_keeps_moving_leaves_its_check_to_a_later_job(
    ci_client, ci, db, run_dir, app_settings, engine, monkeypatch
):
    """Each time the job's turn comes the run has moved on again: rather than sending a state it never saw
    under its turn, the job leaves the check run to a later one (each move queues one anyway)."""
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    run_id = the_run(db, created["run_slug"]).id
    take_turns = checks._take_turns
    statuses = iter(["queued", "parsing", "queued", "parsing"])

    def moving(session: Session, run: Run) -> None:
        with Session(engine) as other:
            other.execute(update(Run).where(Run.id == run_id).values(status=next(statuses)))
            other.commit()
        take_turns(session, run)

    monkeypatch.setattr(checks, "_take_turns", moving)
    job = jobs.claim(db, [jobs.GITHUB_CHECK])
    assert process_github_job(db, app_settings, job)
    assert checks_of(ci) == []
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(CheckRun)) == 0
    (later,) = db.scalars(select(Job).where(Job.kind == jobs.GITHUB_CHECK, Job.status == "queued"))
    assert later.run_id == run_id and later.id != job.id


def test_a_check_run_github_made_but_cosmos_never_recorded_is_used(ci_client, ci, db, run_dir, app_settings):
    """GitHub created the check run but its answer was lost (a timeout, a worker that died before committing):
    the retry finds it by its `external_id` instead of making a second one that stays in progress."""
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    run = the_run(db, slug)
    first = jobs.claim(db, [jobs.GITHUB_CHECK])
    assert process_github_job(db, app_settings, first)
    db.execute(delete(CheckRun))
    db.commit()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["external_id"] == slug and check["conclusion"] == "success"
    row = db.scalar(select(CheckRun).where(CheckRun.run_id == run.id))
    assert (row.github_check_id, row.status) == (check["id"], "completed")


def test_a_run_failed_by_the_stale_job_check_fails_its_check(ci_client, ci, db, run_dir, app_settings):
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    assert process_github_job(db, app_settings, jobs.claim(db, [jobs.GITHUB_CHECK]))
    (check,) = checks_of(ci)
    assert check["status"] == "in_progress"
    # the parse job killed its worker every time
    db.execute(
        update(Job)
        .where(Job.kind == jobs.PARSE)
        .values(status="running", attempts=jobs.MAX_ATTEMPTS, started_at=func.now() - timedelta(hours=2))
    )
    db.commit()
    run_worker(app_settings, once=True)
    assert the_run(db, slug).status == "failed"
    (check,) = checks_of(ci)
    assert (check["status"], check["conclusion"]) == ("completed", "failure")
    assert check["output"]["title"] == "parse failed" and "worker died" in check["output"]["summary"]


def test_deleting_the_project_completes_its_ci_check_runs(ci_client, ci, db, run_dir, app_settings):
    """A required check must not stay in progress because the project went away mid-upload."""
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["status"] == "in_progress"
    with TestClient(ci_client.app) as ada:
        dev_login(ada, "ada", "admin")
        assert ada.delete("/api/projects/default").status_code == 204
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert (check["status"], check["conclusion"]) == ("completed", "neutral")
    assert check["output"]["title"] == "the project was deleted"
    # the upload cannot go on; the sweep removing it later changes nothing more
    finish = ci_client.post(
        f"/api/uploads/{created['run_slug']}/finish", headers=bearer(created["upload_token"])
    )
    assert finish.status_code in (403, 404)
    updates = check["updates"]
    remove_stale_uploads(db, app_settings.stale_upload_hours, utcnow() + timedelta(days=2))
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["updates"] == updates and len(checks_of(ci)) == 1


def test_unlinking_the_repository_mid_upload_still_completes_its_check(
    ci_client, ci, db, run_dir, app_settings
):
    created = announce(ci_client, run_dir, ci.oidc_token("org/evals")).json()
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["status"] == "in_progress"
    db.execute(delete(ProjectRepo))
    db.commit()
    ci_client.post(f"/api/uploads/{created['run_slug']}/finish", headers=bearer(created["upload_token"]))
    remove_stale_uploads(db, app_settings.stale_upload_hours, utcnow() + timedelta(days=2))
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    # no link names the installation any more: GitHub says which one covers the repository
    assert (check["status"], check["conclusion"]) == ("completed", "neutral")
    assert check["output"]["title"] == "the upload was not finished"


def test_rules_changes_and_reindexes_bring_check_runs_up_to_date(ci_client, ci, db, app_settings):
    """The check summary comes from the run's health under its project's current rules: a change of the flag
    severities, `cosmos health` and a reindex update it."""
    rollback = Path(__file__).parent / "fixtures" / "rollback"
    slug = ci_upload(ci_client, rollback, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["conclusion"] == "neutral" and "notice" in check["output"]["title"]
    # a flagged run's "Details" opens its Health panel; a clean one's, the run
    assert check["details_url"] == f"http://testserver/runs/{slug}#health"
    flags = {"flags": {"rejected_ops": "ignore", "off_seat": "ignore"}}
    with TestClient(ci_client.app) as ada:
        dev_login(ada, "ada", "admin")
        assert ada.put("/api/projects/default/health-rules", json=flags).status_code == 200
        run_worker(app_settings, once=True)
        assert the_run(db, slug).health["level"] == "clean"
        (check,) = checks_of(ci)
        assert (check["conclusion"], check["output"]["title"]) == ("success", "3 samples · clean")
        assert check["details_url"] == f"http://testserver/runs/{slug}"
        assert ada.put("/api/projects/default/health-rules", json={}).status_code == 200
    db.execute(delete(Job))  # `cosmos health --all` does it instead of the health jobs
    db.commit()
    assert recompute_health(app_settings) == 1
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["conclusion"] == "neutral" and "notice" in check["output"]["title"]
    updates = check["updates"]
    assert reindex(app_settings) == 1
    run_worker(app_settings, once=True)
    (check,) = checks_of(ci)
    assert check["updates"] == updates + 1 and check["conclusion"] == "neutral"


def test_a_regression_rule_change_updates_the_check_runs_a_pull_request_shows(
    ci_client, ci, db, tmp_path, app_settings
):
    base, head = cells(tmp_path, "base", ["baseline", "l0"]), cells(tmp_path, "head", ["baseline"])
    main = ci_upload(ci_client, base, ci.oidc_token("org/evals"), {"sha": SHA})
    run_worker(app_settings, once=True)
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    older = ci_upload(ci_client, head, pr_token(ci, run_id="7002"), {"sha": HEAD})
    newer = ci_upload(ci_client, head, pr_token(ci, run_id="7003"), {"sha": HEAD})
    run_worker(app_settings, once=True)
    checks = {c["external_id"]: c for c in checks_of(ci)}
    assert checks[newer]["conclusion"] == "success"
    assert checks[newer]["details_url"] == f"http://testserver/runs/{newer}"
    rules = {"regressions": [{"metric": "samples", "direction": "down", "threshold": 0, "level": "fail"}]}
    with TestClient(ci_client.app) as ada:
        dev_login(ada, "ada", "admin")
        assert ada.put("/api/projects/default/health-rules", json=rules).status_code == 200
    run_worker(app_settings, once=True)
    checks = {c["external_id"]: c for c in checks_of(ci)}
    # a `fail` rule on a cell this small reports a notice (too few samples to fail)
    assert (checks[newer]["conclusion"], checks[newer]["output"]["title"]) == (
        "neutral",
        "1 regression vs main",
    )
    # a run that regressed from its baseline: "Details" opens the comparison
    assert checks[newer]["details_url"] == f"http://testserver/runs/{newer}/compare?base={main}"
    assert checks[older]["conclusion"] == "success"  # on a commit the PR no longer heads


def cells(tmp: Path, name: str, conditions: list[str]) -> Path:
    """Cells of the mock run's `mfa_rumor` scenario."""
    dest = tmp / name
    for condition in conditions:
        shutil.copytree(FIXTURE / "mfa_rumor" / condition, dest / "mfa_rumor" / condition)
        shutil.copy(FIXTURE / f"results-mfa_rumor-{condition}.json", dest)
    return dest


def test_runs_uploaded_without_a_name_are_compared_and_regressions_reach_people(
    ci_client, ci, db, tmp_path, app_settings, make_user, make_token
):
    """Neither CI upload names its run (an ma-auto-evals manifest has no `name`): the PR's run is still
    compared with main's, its check run names the regression, and the regression reaches the people of the
    PR (spec 08, 8.7): whoever uploaded a run to it, and the GitHub user whose workflow uploaded it."""
    make_user("octo")  # the workflow's actor
    uli = make_user("uli")
    make_user("vera", role="viewer")  # nothing to do with the PR
    rules = {"regressions": [{"metric": "samples", "direction": "down", "threshold": 0, "level": "fail"}]}
    with TestClient(ci_client.app) as ada:
        dev_login(ada, "ada", "admin")
        assert ada.put("/api/projects/default/health-rules", json=rules).status_code == 200
    base, head = cells(tmp_path, "base", ["baseline", "l0"]), cells(tmp_path, "head", ["baseline"])
    ci_upload(ci_client, base, ci.oidc_token("org/evals"), {"sha": SHA})
    run_worker(app_settings, once=True)
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    upload(ci_client, head, {"sha": NEWER, "pr": 5}, headers=bearer(make_token(uli, scope="upload")))
    slug = ci_upload(ci_client, head, pr_token(ci, run_id="7002"), {"sha": HEAD})
    run_worker(app_settings, once=True)
    run = the_run(db, slug)
    assert run.name == f"feature/x @ {HEAD[:7]}"
    check = next(c for c in checks_of(ci) if c["external_id"] == slug)
    assert (check["conclusion"], check["output"]["title"]) == ("neutral", "1 regression vs main")
    told = (
        db.execute(
            select(User.login)
            .join(Notification, Notification.user_id == User.id)
            .where(Notification.kind == "regression", Notification.payload["run_slug"].astext == slug)
            .order_by(User.login)
        )
        .scalars()
        .all()
    )
    assert told == ["octo", "uli"]


def test_summarize_is_the_one_place_for_the_conclusion(db, settings):
    """The check run reads the run's health (docs/specs/06-health.md, `cosmos.health.check_summary`)."""
    run = Run(slug="abcd2345", name="n", status="failed", error="boom\nmore", manifest={}, project_id=1)
    db.add(run)
    db.commit()
    result = checks.summarize(db, settings, run)
    assert (result.conclusion, result.title) == ("failure", "parse failed")
    assert "```text\nboom\n```" in result.summary and "more" not in result.summary
    run.status, run.error = "ready", None
    db.commit()
    result = checks.summarize(db, settings, run)
    assert (result.conclusion, result.title) == ("success", "0 samples · clean")
    assert f"[Open the run in cosmos]({settings.run_url(run.slug)})" in result.summary


def test_names_from_the_logs_cannot_mention_or_link():
    assert checks.code("@octo [x](https://evil) | y", cell=True) == "`@octo [x](https://evil) \\| y`"
    assert checks.code("a `b` c") == "``a `b` c``"
    assert (
        checks.comment_marker("default", "nightly <!-- x -->")
        == "<!-- cosmos:run-comment:default:nightly - x - -->"
    )


# --- the PR comment -------------------------------------------------------------------------


def test_the_pr_comment_is_updated_not_duplicated(ci_client, ci, db, run_dir, app_settings):
    db.execute(update(ProjectRepo).values(ci={"comment": True}))
    db.commit()
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    foreign_id = 1
    ci.comments[foreign_id] = {
        "id": foreign_id,
        "repo": "org/evals",
        "issue": 5,
        "body": "<!-- cosmos:run-comment:default:cosmos --> copied by someone",
        "user": {"login": "mallory"},
        "performed_via_github_app": None,
    }
    first = ci_upload(ci_client, run_dir, pr_token(ci), {"sha": HEAD})
    run_worker(app_settings, once=True)
    ours = [c for c in ci.comments_on("org/evals", 5) if c["id"] != foreign_id]
    assert len(ours) == 1 and f"/runs/{first}" in ours[0]["body"]
    assert ours[0]["body"].startswith("<!-- cosmos:run-comment:default:cosmos -->\n**cosmos** · ")

    second = ci_upload(ci_client, run_dir, pr_token(ci, run_id="7002"), {"sha": HEAD})
    run_worker(app_settings, once=True)
    ours = [c for c in ci.comments_on("org/evals", 5) if c["id"] != foreign_id]
    assert len(ours) == 1 and f"/runs/{second}" in ours[0]["body"] and f"/runs/{first}" not in ours[0]["body"]
    assert ci.comments[foreign_id]["body"].endswith("copied by someone")

    named = ci_upload(ci_client, run_dir, pr_token(ci, run_id="7003"), {"sha": HEAD, "name": "nightly"})
    run_worker(app_settings, once=True)
    bodies = [c["body"] for c in ci.comments_on("org/evals", 5) if c["id"] != foreign_id]
    assert len(bodies) == 2 and any(f"/runs/{named}" in body and ":nightly -->" in body for body in bodies)


def test_no_comment_unless_it_is_on(ci_client, ci, run_dir, app_settings):
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    ci_upload(ci_client, run_dir, pr_token(ci), {"sha": HEAD})
    run_worker(app_settings, once=True)
    assert ci.comments_on("org/evals", 5) == [] and len(checks_of(ci)) == 1


# --- secrets stay out of the logs -----------------------------------------------------------


def test_no_key_or_token_reaches_the_logs(make_app, app_settings, ci, db, run_dir, caplog, monkeypatch):
    """Every path that holds the App's private key, an installation token, a user token or an OIDC token,
    including the failing ones, logs none of them."""
    caplog.set_level(logging.DEBUG)
    db.execute(update(ProjectRepo).values(ci={"comment": True}))
    db.commit()
    ci.add_user("octo", reads=("org/evals",))
    ci.add_pull("org/evals", 5, HEAD, "feature/x")
    custom = app_settings.model_copy(update={"dev_login": False})
    with TestClient(make_app(custom)) as client:
        # sign in, then refresh (fine, then refused)
        github_sign_in(client, ci)
        user = db.scalar(select(User).where(User.login == "octo"))
        for refuse in (False, True):
            ci.refuse_refresh = refuse
            db.execute(
                update(User)
                .where(User.id == user.id)
                .values(gh_token_expires_at=User.created_at, access_checked_at=None)
            )
            db.commit()
            client.get("/api/me")
        # uploads, a refused token, the checks and the comment, then GitHub failing
        slug = ci_upload(client, run_dir, pr_token(ci), {"sha": HEAD})
        announce(client, run_dir, pr_token(ci, run_id="7009"), {"sha": "e" * 40})
        run_worker(custom, once=True)
        ci.down = True
        db.execute(update(Job).values(status="queued", attempts=0).where(Job.kind == jobs.GITHUB_CHECK))
        db.commit()
        run_worker(custom, once=True)
        create_issue(db, custom, "org/evals", "t", "b")
        ci.down = False
        create_issue(db, custom, "org/evals", "t", "b")
    assert the_run(db, slug).status == "ready"
    secrets = list(ci.minted)
    secrets += [line for line in ci.app_key_pem.splitlines() if "-----" not in line]
    assert len(secrets) > 20
    logged = caplog.text + "\n".join(str(record.args) for record in caplog.records)
    leaked = [secret[:12] for secret in secrets if secret and secret in logged]
    assert leaked == []


def test_ci_bot_users_and_share_visitors_never_sign_in(ci_client, ci, db, run_dir, app_settings):
    """Spec 09 with spec 02: the repository's bot user uploads with OIDC and never holds a session or a token,
    and no sign-in reaches its login; a share link of the CI run reads it without signing anyone in."""
    slug = ci_upload(ci_client, run_dir, ci.oidc_token("org/evals"))
    run_worker(app_settings, once=True)
    bot = db.scalar(select(User).where(User.login == "org/evals[ci]"))
    assert bot is not None and bot.github_id is None
    refused = ci_client.get("/auth/dev-login", params={"login": bot.login}, follow_redirects=False)
    assert refused.status_code == 422
    with TestClient(ci_client.app) as admin:
        dev_login(admin, "ada", "admin")
        settings = {"settings": {"sharing": {"enabled": True, "max_days": 30}}}
        assert admin.patch("/api/projects/default", json=settings).status_code == 200
        link = admin.post("/api/share-links", json={"target_type": "run", "target_id": slug})
        assert link.status_code == 201, link.text
        token = link.json()["token"]
    sessions = db.scalar(select(func.count()).select_from(WebSession))
    with TestClient(ci_client.app) as visitor:
        shared = visitor.get(f"/api/shared/{token}/runs/{slug}")
        assert shared.status_code == 200, shared.text
        assert shared.json()["source"]["via"] == "ci" and shared.json()["uploader"] == bot.login
        assert "set-cookie" not in shared.headers and not visitor.cookies
        assert visitor.get("/api/me").status_code == 401
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(WebSession)) == sessions
    for model in (WebSession, ApiToken):
        assert db.scalar(select(func.count()).select_from(model).where(model.user_id == bot.id)) == 0


# --- cosmos upload --github-oidc ------------------------------------------------------------


SERVER = "https://cosmos.test"
REQUEST_URL = "https://token.actions.githubusercontent.com/_fake/id-token?repo=org/evals"


@pytest.fixture
def cli_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "config.json"))
    for var in ("COSMOS_URL", "COSMOS_TOKEN", "COSMOS_PROJECT", "COSMOS_OIDC_AUDIENCE", "GITHUB_EVENT_PATH"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("ACTIONS_ID_TOKEN_REQUEST_URL", REQUEST_URL)
    monkeypatch.setenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "fake-request-token")
    nogit = tmp_path / "nogit"
    nogit.mkdir()
    monkeypatch.chdir(nogit)
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path))


def mock_cosmos(router) -> dict[str, list[str]]:
    seen: dict[str, list[str]] = {"create": [], "put": [], "finish": []}

    def create(request: httpx.Request) -> httpx.Response:
        seen["create"].append(request.headers["authorization"])
        hashes = sorted({f["sha256"] for f in json.loads(request.content)["files"]})
        return httpx.Response(
            201,
            json={
                "run_slug": "abcd2345",
                "missing": hashes,
                "url": f"{SERVER}/runs/abcd2345",
                "upload_token": "cos_up_continue.sig",
            },
        )

    def put(request: httpx.Request) -> httpx.Response:
        seen["put"].append(request.headers["authorization"])
        return httpx.Response(204)

    def finish(request: httpx.Request) -> httpx.Response:
        seen["finish"].append(request.headers["authorization"])
        return httpx.Response(
            200, json={"run_slug": "abcd2345", "status": "queued", "url": f"{SERVER}/runs/abcd2345"}
        )

    router.post(f"{SERVER}/api/uploads").mock(side_effect=create)
    router.put(url__regex=rf"{SERVER}/api/uploads/abcd2345/blobs/.*").mock(side_effect=put)
    router.post(f"{SERVER}/api/uploads/abcd2345/finish").mock(side_effect=finish)
    return seen


def test_cli_uploads_with_the_oidc_token_then_the_upload_token(github, cli_env, run_dir):
    github.add_repo("org/evals", repo_id=11)
    seen = mock_cosmos(github.router)
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--sha", SHA])
    assert result.exit_code == 0, result.output
    (created,) = seen["create"]
    token = created.removeprefix("Bearer ")
    assert claims_of(token)["aud"] == SERVER and claims_of(token)["repository"] == "org/evals"
    assert seen["put"] and set(seen["put"] + seen["finish"]) == {"Bearer cos_up_continue.sig"}
    assert token not in result.output and "cos_up_continue" not in result.output
    assert f"{SERVER}/runs/abcd2345" in result.output


def test_cli_audience_can_be_set(github, cli_env, run_dir, monkeypatch):
    github.add_repo("org/evals", repo_id=11)
    seen = mock_cosmos(github.router)
    monkeypatch.setenv("COSMOS_OIDC_AUDIENCE", "cosmos-ci")
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--github-oidc"])
    assert result.exit_code == 0, result.output
    assert claims_of(seen["create"][0].removeprefix("Bearer "))["aud"] == "cosmos-ci"


def test_cli_prefers_a_configured_token(github, cli_env, run_dir):
    seen = mock_cosmos(github.router)
    token = "cos_abcdefgh_" + "x" * 32
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--token", token])
    assert result.exit_code == 0, result.output
    assert seen["create"] == [f"Bearer {token}"]


def test_cli_github_oidc_needs_the_id_token_permission(cli_env, run_dir, monkeypatch):
    monkeypatch.delenv("ACTIONS_ID_TOKEN_REQUEST_URL")
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--github-oidc"])
    assert result.exit_code == 1 and "permissions: id-token: write" in result.output


@pytest.mark.parametrize("flags", [["--github-oidc"], []])
def test_cli_skips_fork_pull_requests(cli_env, run_dir, tmp_path, monkeypatch, flags: list[str]):
    """A fork's pull_request job gets no OIDC token: the step says so and passes, with `--github-oidc` or
    without any flag (docs/ci-upload.md runs `cosmos upload` with none)."""
    monkeypatch.delenv("ACTIONS_ID_TOKEN_REQUEST_URL")
    event = tmp_path / "event.json"
    event.write_text(json.dumps({"pull_request": {"head": {"repo": {"full_name": "fork/evals"}}}}))
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(event))
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("GITHUB_REPOSITORY", "org/evals")
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, *flags])
    assert result.exit_code == 0, result.output
    assert "forks get no GitHub OIDC token" in result.output


def test_cli_still_needs_a_token_outside_a_fork_pull_request(cli_env, run_dir, monkeypatch):
    monkeypatch.delenv("ACTIONS_ID_TOKEN_REQUEST_URL")
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    result = CliRunner().invoke(cli.app, ["upload", str(run_dir), "--url", SERVER])
    assert result.exit_code == 1 and "no API token" in result.output
