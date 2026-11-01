"""The `cosmos` check run on a CI run's commit, and the optional comment on its pull request.

A `github_check` job (`queue_check`) brings both up to date with the run: it creates the check run
(`in_progress`, details URL = the run) when the upload starts, and completes it once the run is `ready` or
`failed`; `check_run.rerequested` queues it again. The conclusion, title and summary come from one place,
`summarize`, which reads the run's health and its comparison with the baseline
(`cosmos.health.check_summary`). With `ci.comment` on, the App also keeps one comment on the PR, found by a
hidden marker and edited in place.

Names from the logs (scenarios, conditions, metrics, the run's name) and branch names go into the Markdown as
code spans, so they cannot mention people, link or embed anything.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import jobs
from cosmos.config import Settings
from cosmos.github_app import client, installations
from cosmos.github_app.credentials import github_credentials
from cosmos.github_app.installations import repo_ci
from cosmos.health import check_summary
from cosmos.models import CheckRun, ProjectRepo, Run

log = logging.getLogger(__name__)

CHECK_NAME = "cosmos"
CHECK_LOCK = "cosmos-github-check"
"""Names the advisory locks `github_check` jobs of one run take turns with (`_take_turns`)."""


@dataclass(frozen=True)
class CheckSummary:
    """What the check run and the PR comment say about a finished run."""

    conclusion: str
    """`success`, `neutral` or `failure`."""
    title: str
    """Plain text, as GitHub shows a check run's title."""
    summary: str
    """Markdown."""
    title_markdown: str = ""
    """The title for the PR comment, with the base branch as a code span; empty: `title`."""
    details_url: str = ""
    """Where the check's "Details" leads (the comparison, the run's Health panel or the run); empty: the run."""


def code(text: Any, *, cell: bool = False) -> str:
    """`text` as one Markdown code span (one line, at most 200 characters); `cell`: also safe in a table."""
    value = " ".join(str(text).split())[:200]
    if cell:
        value = value.replace("|", "\\|")
    fence = "`" * (max((len(run) for run in re.findall(r"`+", value)), default=0) + 1)
    pad = " " if not value or value.startswith("`") or value.endswith("`") else ""
    return f"{fence}{pad}{value}{pad}{fence}"


def summarize(db: Session, settings: Settings, run: Run) -> CheckSummary:
    """The check run's conclusion, title and summary for a `ready` or `failed` run, from its health and its
    comparison with the auto baseline (`cosmos.health.check_summary`, which brings stale health up to the
    project's rules first): `failure` when the run failed to parse or a `fail` rule fires, `neutral` for
    notices, `success` otherwise. Titles read like "18 samples · clean" or "2 regressions vs main"."""
    found = check_summary(db, run, settings=settings)
    return CheckSummary(
        found["conclusion"],
        found["title"],
        found["summary_markdown"] + "\n",
        found["title_markdown"],
        found.get("details_url", ""),
    )


def _deleted(run: Run) -> CheckSummary:
    if run.project.deleted_at is not None:
        return CheckSummary("neutral", "the project was deleted", "The run's cosmos project was deleted.\n")
    if run.status == "uploading":
        return CheckSummary(
            "neutral",
            "the upload was not finished",
            "The upload never finished (the workflow stopped, or a file was refused), so cosmos removed "
            "the run. Run the workflow again to upload it.\n",
        )
    return CheckSummary("neutral", "the run was deleted", "The run was deleted in cosmos.\n")


def queue_check(db: Session, run: Run) -> None:
    """Queue bringing a CI run's check run up to date (joins the caller's transaction)."""
    if (run.source or {}).get("via") == "ci":
        jobs.enqueue(db, jobs.GITHUB_CHECK, run.id)


def queue_rules_checks(db: Session, project_id: int) -> int:
    """After the project's rules changed: queue bringing up to date the check runs its pull requests show,
    those of the newest ready CI run of each pull request and workflow (a regression rule changes the
    comparison without changing any run's health; a `health` job queues the check runs of the runs whose
    health a flag change changed). Older runs' check runs are on commits their PR no longer heads. Joins the
    caller's transaction; returns how many were queued."""
    rows = db.execute(
        select(Run.id, Run.source["pr"].astext, Run.source["workflow"].astext)
        .where(
            Run.project_id == project_id,
            Run.deleted_at.is_(None),
            Run.status == "ready",
            Run.source["via"].astext == "ci",
            Run.source["pr"].astext.is_not(None),
        )
        .order_by(Run.created_at.desc(), Run.id.desc())
    )
    newest: dict[tuple[str, str | None], int] = {}
    for run_id, pr, workflow in rows:
        newest.setdefault((pr, workflow), run_id)
    for run_id in newest.values():
        jobs.enqueue(db, jobs.GITHUB_CHECK, run_id)
    return len(newest)


def _run_link(db: Session, run: Run) -> ProjectRepo | None:
    repository_id = (run.source or {}).get("repository_id")
    if not isinstance(repository_id, int):
        return None
    link = installations.ci_link(db, repository_id)
    return link if link is not None and link.project_id == run.project_id else None


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _take_turns(db: Session, run: Run) -> None:
    """Wait for any other `github_check` job of the run to commit, and keep them waiting until this one does.
    Two of them at once (the upload's start and its completion on two workers) would both find no check run
    and create two. A transaction-level advisory lock: it holds nothing else, and ends with the transaction."""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(CHECK_LOCK), run.id)))


def sync_check_run(db: Session, settings: Settings, run: Run) -> None:
    """Create or update the run's check run, and once it is finished the PR comment (committed). Nothing
    happens for a run that did not come from CI. A check run whose project was deleted, or whose repository is
    no longer linked to it, is still completed (`_complete_orphan`), so it does not stay in progress. Raises
    GitHubError or httpx.HTTPError (the job is retried).

    Jobs of one run take turns (`_take_turns`), and each sends the run's state as it is once its turn comes:
    one that read the run while it was uploading and waited for the completion's job reads it again, rather
    than putting the check run back in progress."""
    source = run.source or {}
    if source.get("via") != "ci":
        return
    for _ in range(3):
        link = _run_link(db, run)
        if link is None or link.installation_id is None:
            _take_turns(db, run)
            db.refresh(run)
            _complete_orphan(db, settings, run)
            db.commit()
            return
        seen = _state(run)
        result = None
        if run.status in ("ready", "failed") or run.deleted_at is not None:
            # read before the turn: the summary may bring the run's health up to date, which commits
            result = summarize(db, settings, run) if run.deleted_at is None else _deleted(run)
        _take_turns(db, run)
        db.refresh(run)
        if _state(run) == seen:
            break
        db.rollback()  # the run moved on meanwhile: read it again
    else:  # it kept moving: each move queued a job, and a later one sends where it ends up
        queue_check(db, run)
        db.commit()
        return
    prefs = repo_ci(link)
    if prefs.check_run:
        _sync_check(db, settings, run, link, result)
    if result is not None and prefs.comment and isinstance(source.get("pr"), int) and run.deleted_at is None:
        upsert_comment(db, settings, run, link, source["pr"], result)
    db.commit()


def _state(run: Run) -> tuple[str, bool]:
    """What the check run says depends on: the run's status, and whether it is deleted."""
    return run.status, run.deleted_at is not None


def _orphan_summary(run: Run) -> CheckSummary:
    if run.deleted_at is not None or run.project.deleted_at is not None:
        return _deleted(run)
    return CheckSummary(
        "neutral",
        "the repository is no longer linked",
        "The repository was unlinked from the run's cosmos project, so cosmos no longer reports on the run.\n",
    )


def _complete_orphan(db: Session, settings: Settings, run: Run) -> None:
    """Complete the in-progress check run of a run its repository's link no longer serves (the project was
    deleted, the repository unlinked or its link made inactive), once the run is deleted or finished; a run
    still under way is completed when it finishes or the stale-upload sweep removes it. The installation is
    any link's of the repository (a deleted project's link keeps its installation), else the one GitHub names
    for it. Flushes."""
    row = db.scalar(select(CheckRun).where(CheckRun.run_id == run.id))
    if row is None or row.status == "completed":
        return
    gone = run.deleted_at is not None or run.project.deleted_at is not None
    if not gone and run.status not in ("ready", "failed"):
        return
    repository_id = (run.source or {}).get("repository_id")
    other = (
        db.scalar(
            select(ProjectRepo)
            .where(ProjectRepo.github_repo_id == repository_id, ProjectRepo.installation_id.is_not(None))
            .order_by((ProjectRepo.project_id != run.project_id), ProjectRepo.id)
            .limit(1)
        )
        if isinstance(repository_id, int)
        else None
    )
    if other is not None and other.installation_id is not None:
        installation_id, repo = other.installation_id, other.full_name
    elif (found := client.repo_installation(settings, row.repo, db=db)) is not None:
        installation_id, repo = int(found["id"]), row.repo
    else:
        log.info(
            "the check run of run %s cannot be completed: the App no longer covers %s", run.slug, row.repo
        )
        return
    result = _orphan_summary(run)
    response = client.installation_call(
        settings,
        installation_id,
        "PATCH",
        f"/repos/{repo}/check-runs/{row.github_check_id}",
        db=db,
        json={
            "status": "completed",
            "conclusion": result.conclusion,
            "completed_at": _iso(datetime.now(UTC)),
            "output": {"title": result.title, "summary": result.summary},
        },
    )
    client.expect(response, "completing the check run")
    row.status, row.conclusion, row.updated_at = "completed", result.conclusion, datetime.now(UTC)
    db.flush()


def _existing_check(
    db: Session, settings: Settings, run: Run, link: ProjectRepo, head_sha: str
) -> int | None:
    """The id of a check run the App made for the run earlier (found by its `external_id`) that was never
    recorded: GitHub created it, but its answer was lost (a timeout) or the worker died before committing.
    Creating another would leave that one in progress for good."""
    assert link.installation_id is not None
    response = client.installation_call(
        settings,
        link.installation_id,
        "GET",
        f"/repos/{link.full_name}/commits/{head_sha}/check-runs",
        db=db,
        params={"check_name": CHECK_NAME, "filter": "all", "per_page": client.PAGE_SIZE},
    )
    if response.status_code in (404, 422):
        return None
    found = client.json_of(client.expect(response, "listing the check runs"), "check runs")
    runs = found.get("check_runs") if isinstance(found, dict) else None
    app_id = github_credentials(settings, db).app_id
    for check in runs if isinstance(runs, list) else []:
        if not isinstance(check, dict) or check.get("external_id") != run.slug:
            continue
        app = check.get("app")
        if isinstance(app, dict) and app.get("id") is not None and str(app.get("id")) != app_id:
            continue
        if isinstance(check.get("id"), int):
            return check["id"]
    return None


def _sync_check(
    db: Session, settings: Settings, run: Run, link: ProjectRepo, result: CheckSummary | None
) -> None:
    assert link.installation_id is not None
    body: dict[str, Any] = {
        "name": CHECK_NAME,
        "details_url": (result.details_url if result is not None else "") or settings.run_url(run.slug),
        "external_id": run.slug,
    }
    if result is not None:
        body |= {
            "status": "completed",
            "conclusion": result.conclusion,
            "completed_at": _iso(datetime.now(UTC)),
            "output": {"title": result.title, "summary": result.summary},
        }
    else:
        title = "uploading" if run.status == "uploading" else "reading the logs"
        body |= {
            "status": "in_progress",
            "output": {
                "title": title,
                "summary": f"cosmos is {title}: [the run]({settings.run_url(run.slug)})\n",
            },
        }
    row = db.scalar(select(CheckRun).where(CheckRun.run_id == run.id))
    if row is None and run.deleted_at is not None:
        return  # nothing on GitHub to complete
    if row is None:
        head_sha = str((run.source or {}).get("head_sha") or "")
        check_id = _existing_check(db, settings, run, link, head_sha) if head_sha else None
        if check_id is None:
            response = client.installation_call(
                settings,
                link.installation_id,
                "POST",
                f"/repos/{link.full_name}/check-runs",
                db=db,
                json={**body, "head_sha": head_sha},
            )
            data = client.json_of(client.expect(response, "creating the check run", (201, 200)), "check run")
            check_id = int(data["id"])
        else:
            response = client.installation_call(
                settings,
                link.installation_id,
                "PATCH",
                f"/repos/{link.full_name}/check-runs/{check_id}",
                db=db,
                json=body,
            )
            client.expect(response, "updating the check run")
        row = CheckRun(
            run_id=run.id, repo=link.full_name, head_sha=head_sha, github_check_id=check_id, status=""
        )
        db.add(row)
    else:
        response = client.installation_call(
            settings,
            link.installation_id,
            "PATCH",
            f"/repos/{link.full_name}/check-runs/{row.github_check_id}",
            db=db,
            json=body,
        )
        client.expect(response, "updating the check run")
    row.status = body["status"]
    row.conclusion = body.get("conclusion")
    row.updated_at = datetime.now(UTC)
    db.flush()


def comment_marker(project: str, name: str) -> str:
    """The hidden marker that finds the run's PR comment again: one per project and run name."""
    safe = re.sub(r"[^A-Za-z0-9 ._/@()+=:-]+", "", " ".join(name.split()))
    safe = re.sub(r"-{2,}", "-", safe)[:100] or "run"  # nothing that could end the comment early
    return f"<!-- cosmos:run-comment:{project}:{safe} -->"


def comment_name(run: Run) -> str:
    """What the comment is kept per: the run's own name (`--name`, the manifest's `name`), else the
    workflow's, so each push of a PR updates one comment."""
    named = (run.manifest or {}).get("name")
    if isinstance(named, str) and named.strip():
        return named.strip()
    return str((run.source or {}).get("workflow") or "run")


def _ours(comment: dict[str, Any], app_id: str, app_slug: str) -> bool:
    app = comment.get("performed_via_github_app")
    if isinstance(app, dict) and app.get("id") is not None:
        return str(app.get("id")) == app_id
    user = comment.get("user") if isinstance(comment.get("user"), dict) else {}
    return bool(app_slug) and user.get("login") == f"{app_slug}[bot]"


def upsert_comment(
    db: Session, settings: Settings, run: Run, link: ProjectRepo, pr: int, result: CheckSummary
) -> None:
    """Keep one comment of the App on the PR with the summary: edited when the marker finds it, else added."""
    assert link.installation_id is not None
    credentials = github_credentials(settings, db)
    marker = comment_marker(run.project.slug, comment_name(run))
    body = f"{marker}\n**cosmos** · {result.title_markdown or result.title}\n\n{result.summary}"
    existing = None
    for page in range(1, client.MAX_PAGES + 1):
        response = client.installation_call(
            settings,
            link.installation_id,
            "GET",
            f"/repos/{link.full_name}/issues/{pr}/comments",
            db=db,
            params={"per_page": client.PAGE_SIZE, "page": page},
        )
        comments = client.json_of(client.expect(response, "listing PR comments"), "comments")
        comments = [c for c in comments if isinstance(c, dict)] if isinstance(comments, list) else []
        existing = next(
            (
                c
                for c in comments
                if marker in str(c.get("body") or "") and _ours(c, credentials.app_id, credentials.app_slug)
            ),
            None,
        )
        if existing is not None or len(comments) < client.PAGE_SIZE:
            break
    if existing is not None:
        response = client.installation_call(
            settings,
            link.installation_id,
            "PATCH",
            f"/repos/{link.full_name}/issues/comments/{existing['id']}",
            db=db,
            json={"body": body},
        )
        client.expect(response, "updating the PR comment")
    else:
        response = client.installation_call(
            settings,
            link.installation_id,
            "POST",
            f"/repos/{link.full_name}/issues/{pr}/comments",
            db=db,
            json={"body": body},
        )
        client.expect(response, "commenting on the PR", (201, 200))
