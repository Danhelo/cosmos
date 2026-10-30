"""The App's webhooks: checked and recorded by `POST /api/github/webhook`, handled by the worker.

A delivery is accepted only with a configured secret and a matching `X-Hub-Signature-256` (compared in
constant time). Each `X-GitHub-Delivery` id is kept (the newest 10,000), so a redelivery is not handled
twice, unless handling it failed the first time. The endpoint answers 202 and queues a `github_event` job; the worker handles the waiting deliveries
in the order they arrived. Handlers change only the database; GitHub calls they need (a check run asked
to run again) are queued as `github_check` jobs.

Events: `installation` (created, deleted, suspend, unsuspend, new_permissions_accepted),
`installation_repositories` (added, removed), `repository` (renamed, transferred), `pull_request`
(closed and merged: pin the PR's latest ready run) and `check_run` (rerequested). Others are ignored.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
from collections.abc import Callable
from typing import Any

from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos import jobs
from cosmos.github_app import installations
from cosmos.github_app.installations import repo_ci
from cosmos.models import CheckRun, Commit, GitHubDelivery, GitHubInstallation, Project, ProjectRepo, Run

log = logging.getLogger(__name__)

KEEP_DELIVERIES = 10_000
MAX_PAYLOAD_BYTES = 25 * 1024 * 1024
"""GitHub caps webhook payloads at 25 MB."""
BATCH = 100


def signature_ok(secret: str, body: bytes, header: str | None) -> bool:
    """Whether `X-Hub-Signature-256` is the HMAC-SHA256 of the body with the webhook secret."""
    if not secret or not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    given = header.removeprefix("sha256=").strip().lower()
    # As bytes: compare_digest refuses str with non-ASCII characters, and a header may hold any.
    return hmac.compare_digest(expected.encode(), given.encode("utf-8", "surrogatepass"))


def record(db: Session, delivery: str, event: str, payload: dict[str, Any]) -> bool:
    """Keep the delivery and queue its handling (committed). False for a delivery id seen before, unless
    handling it failed: GitHub's "Redeliver" sends the same id, and that one is handled again."""
    action = payload.get("action")
    statement = insert(GitHubDelivery).values(
        id=delivery,
        event=event,
        action=action if isinstance(action, str) else None,
        payload=payload,
    )
    inserted = db.scalar(
        statement.on_conflict_do_update(
            index_elements=["id"],
            set_={
                "event": statement.excluded.event,
                "action": statement.excluded.action,
                "payload": statement.excluded.payload,
                "received_at": func.now(),
                "processed_at": None,
                "error": None,
            },
            where=GitHubDelivery.error.is_not(None),
        ).returning(GitHubDelivery.seq)
    )
    if inserted is None:
        db.rollback()
        return False
    oldest_kept = (
        select(GitHubDelivery.seq).order_by(GitHubDelivery.seq.desc()).offset(KEEP_DELIVERIES - 1).limit(1)
    )
    db.execute(delete(GitHubDelivery).where(GitHubDelivery.seq < oldest_kept.scalar_subquery()))
    jobs.enqueue(db, jobs.GITHUB_EVENT)
    db.commit()
    return True


# --- handling ---------------------------------------------------------------------------------


def process_deliveries(db: Session) -> int:
    """Handle the deliveries waiting, oldest first; each one in its own transaction. A delivery that fails
    is marked with its error and not tried again, until GitHub redelivers it (`record`). Returns how many."""
    handled = 0
    while True:
        rows = db.scalars(
            select(GitHubDelivery)
            .where(GitHubDelivery.processed_at.is_(None))
            .order_by(GitHubDelivery.seq)
            .limit(BATCH)
            .with_for_update(skip_locked=True)
        ).all()
        if not rows:
            db.commit()
            return handled
        for row in rows:
            try:
                with db.begin_nested():
                    handle(db, row.event, row.payload if isinstance(row.payload, dict) else {})
            except Exception as exc:  # one bad delivery must not stop the others
                log.exception("github webhook %s (%s) failed", row.event, row.id)
                row.error = f"{type(exc).__name__}: {exc}"[:2000]
            row.processed_at = installations.utcnow()
            handled += 1
        db.commit()


def handle(db: Session, event: str, payload: dict[str, Any]) -> None:
    handler = HANDLERS.get(event)
    if handler is not None:
        handler(db, payload)


def _installation_id(payload: dict[str, Any]) -> int | None:
    installation = payload.get("installation")
    value = installation.get("id") if isinstance(installation, dict) else None
    return value if isinstance(value, int) else None


def _repos(value: Any) -> list[dict[str, Any]]:
    return [repo for repo in value if isinstance(repo, dict)] if isinstance(value, list) else []


def on_installation(db: Session, payload: dict[str, Any]) -> None:
    installation_id, action = _installation_id(payload), payload.get("action")
    if installation_id is None:
        return
    data = payload["installation"]
    if action == "deleted":
        installations.set_installation_active(db, installation_id, False, forget=True)
        db.execute(delete(GitHubInstallation).where(GitHubInstallation.id == installation_id))
        return
    installations.upsert_installation(db, data)
    if action == "created":
        installations.attach_repos(db, installation_id, _repos(payload.get("repositories")))
    elif action == "suspend":
        installations.set_installation_active(db, installation_id, False)
    elif action == "unsuspend":
        installations.set_installation_active(db, installation_id, True)


def on_installation_repositories(db: Session, payload: dict[str, Any]) -> None:
    installation_id = _installation_id(payload)
    if installation_id is None:
        return
    installations.upsert_installation(db, payload["installation"])
    installations.attach_repos(db, installation_id, _repos(payload.get("repositories_added")))
    installations.detach_repos(db, installation_id, _repos(payload.get("repositories_removed")))


def on_repository(db: Session, payload: dict[str, Any]) -> None:
    if payload.get("action") in ("renamed", "transferred") and isinstance(payload.get("repository"), dict):
        installations.rename_repo(db, payload["repository"])


def on_pull_request(db: Session, payload: dict[str, Any]) -> None:
    pull = payload.get("pull_request")
    repo = payload.get("repository")
    if payload.get("action") != "closed" or not isinstance(pull, dict) or not isinstance(repo, dict):
        return
    number = payload.get("number", pull.get("number"))
    if pull.get("merged") is True and isinstance(number, int) and isinstance(repo.get("id"), int):
        pin_merged(db, repo["id"], number)


def pin_merged(db: Session, repository_id: int, pr: int) -> list[Run]:
    """Pin the latest ready run of the merged PR in each project that links the repository with
    `ci.pin_on_merge` on. A run counts when CI uploaded it from this repository for this PR (GitHub's PR,
    not a manifest's), or, in a project that links no other repository, when an upload from a laptop
    names the PR. Returns the runs."""
    pinned: list[Run] = []
    links = db.scalars(
        select(ProjectRepo)
        .join(Project, Project.id == ProjectRepo.project_id)
        .where(
            ProjectRepo.github_repo_id == repository_id,
            ProjectRepo.active.is_(True),
            Project.deleted_at.is_(None),
        )
    ).all()
    for link in links:
        if not repo_ci(link).pin_on_merge:
            continue
        only_repo = (
            db.scalar(
                select(ProjectRepo.id)
                .where(
                    ProjectRepo.project_id == link.project_id, ProjectRepo.id != link.id, ProjectRepo.active
                )
                .limit(1)
            )
            is None
        )
        candidates = db.scalars(
            select(Run)
            .outerjoin(Commit, Commit.id == Run.commit_id)
            .where(
                Run.project_id == link.project_id,
                Run.deleted_at.is_(None),
                Run.status == "ready",
                or_(Commit.pr == pr, Run.source["pr"].astext == str(pr)),
            )
            .order_by(Run.created_at.desc(), Run.id.desc())
        ).all()
        for run in candidates:
            source = run.source or {}
            if source.get("via") == "ci":
                counts = source.get("repository_id") == repository_id and source.get("pr") == pr
            else:
                counts = only_repo and run.commit is not None and run.commit.pr == pr
            if counts:
                run.pinned = True
                pinned.append(run)
                break
    db.flush()
    return pinned


def on_check_run(db: Session, payload: dict[str, Any]) -> None:
    check = payload.get("check_run")
    if (
        payload.get("action") != "rerequested"
        or not isinstance(check, dict)
        or not isinstance(check.get("id"), int)
    ):
        return
    row = db.scalar(select(CheckRun).where(CheckRun.github_check_id == check["id"]))
    if row is not None:
        jobs.enqueue(db, jobs.GITHUB_CHECK, row.run_id)


HANDLERS: dict[str, Callable[[Session, dict[str, Any]], None]] = {
    "installation": on_installation,
    "installation_repositories": on_installation_repositories,
    "repository": on_repository,
    "pull_request": on_pull_request,
    "check_run": on_check_run,
}
