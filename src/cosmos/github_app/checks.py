"""The `cosmos` check run on a CI run's commit, and the optional comment on its pull request.

A `github_check` job (`queue_check`) brings both up to date with the run: it creates the check run
(`in_progress`, details URL = the run) when the upload starts, and completes it once the run is `ready` or
`failed`; `check_run.rerequested` queues it again. The conclusion, title and summary come from one place,
`summarize`. With `ci.comment` on, the App also keeps one comment on the PR, found by a hidden marker and
edited in place.

Names from the logs (scenarios, conditions, the run's name) go into the Markdown as code spans, so they
cannot mention people, link or embed anything.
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
from cosmos.models import CheckRun, ProjectRepo, Run, Sample

log = logging.getLogger(__name__)

CHECK_NAME = "cosmos"
MAX_ROWS = 60
"""Scenario x condition rows listed in a summary; GitHub caps the summary at 65,535 characters."""
MAX_ERROR = 500


@dataclass(frozen=True)
class CheckSummary:
    """What the check run and the PR comment say about a finished run."""

    conclusion: str
    """`success`, `neutral` or `failure`."""
    title: str
    summary: str
    """Markdown."""


def code(text: Any, *, cell: bool = False) -> str:
    """`text` as one Markdown code span (one line, at most 200 characters); `cell`: also safe in a table."""
    value = " ".join(str(text).split())[:200]
    if cell:
        value = value.replace("|", "\\|")
    fence = "`" * (max((len(run) for run in re.findall(r"`+", value)), default=0) + 1)
    pad = " " if not value or value.startswith("`") or value.endswith("`") else ""
    return f"{fence}{pad}{value}{pad}{fence}"


def _fenced(text: str) -> str:
    fence = "`" * max(3, max((len(run) for run in re.findall(r"`+", text)), default=0) + 1)
    return f"{fence}text\n{text}\n{fence}"


def plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def summarize(db: Session, settings: Settings, run: Run) -> CheckSummary:
    """The check run's conclusion, title and summary for a `ready` or `failed` run.

    Without run health (docs/specs/06-health.md): `success` when the run is ready, `failure` when it failed
    to parse. Health flags and the comparison with a baseline belong here once the server has them: a `fail`
    rule makes it `failure`, notices `neutral`.
    """
    link = f"[Open {code(run.name or run.slug)} in cosmos]({settings.run_url(run.slug)})"
    if run.status == "failed":
        first = ((run.error or "").strip().splitlines() or ["unknown error"])[0][:MAX_ERROR]
        return CheckSummary(
            "failure",
            "the run failed to parse",
            f"{link}\n\ncosmos could not read the run:\n\n{_fenced(first)}\n",
        )
    rows = db.execute(
        select(Sample.scenario, Sample.condition, func.count(), func.count(Sample.error))
        .where(Sample.run_id == run.id)
        .group_by(Sample.scenario, Sample.condition)
        .order_by(Sample.scenario, Sample.condition)
    ).all()
    samples = sum(row[2] for row in rows)
    errored = sum(row[3] for row in rows)
    title = plural(samples, "sample") + (f" · {errored} errored" if errored else "")
    layout = (run.summary or {}).get("layout", "mae")
    rows_label, cols_label = ("Scenario", "Condition") if layout == "mae" else ("Task", "Model")
    lines = [link, "", f"| {rows_label} | {cols_label} | Samples | Errored |", "| --- | --- | ---: | ---: |"]
    for scenario, condition, count, errors in rows[:MAX_ROWS]:
        lines.append(f"| {code(scenario, cell=True)} | {code(condition, cell=True)} | {count} | {errors} |")
    if len(rows) > MAX_ROWS:
        lines.append(f"\n_and {len(rows) - MAX_ROWS} more; see the run page_")
    return CheckSummary("success", title, "\n".join(lines) + "\n")


def _deleted(run: Run) -> CheckSummary:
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


def _run_link(db: Session, run: Run) -> ProjectRepo | None:
    repository_id = (run.source or {}).get("repository_id")
    if not isinstance(repository_id, int):
        return None
    link = installations.ci_link(db, repository_id)
    return link if link is not None and link.project_id == run.project_id else None


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def sync_check_run(db: Session, settings: Settings, run: Run) -> None:
    """Create or update the run's check run, and once it is finished the PR comment (committed). Nothing
    happens for a run that did not come from CI, or whose repository no longer has the App. Raises
    GitHubError or httpx.HTTPError (the job is retried)."""
    source = run.source or {}
    link = _run_link(db, run)
    if source.get("via") != "ci" or link is None or link.installation_id is None:
        return
    prefs = repo_ci(link)
    done = run.status in ("ready", "failed") or run.deleted_at is not None
    result = None
    if done:
        result = summarize(db, settings, run) if run.deleted_at is None else _deleted(run)
    if prefs.check_run:
        _sync_check(db, settings, run, link, result)
    if result is not None and prefs.comment and isinstance(source.get("pr"), int) and run.deleted_at is None:
        upsert_comment(db, settings, run, link, source["pr"], result)
    db.commit()


def _sync_check(
    db: Session, settings: Settings, run: Run, link: ProjectRepo, result: CheckSummary | None
) -> None:
    assert link.installation_id is not None
    body: dict[str, Any] = {
        "name": CHECK_NAME,
        "details_url": settings.run_url(run.slug),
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
        response = client.installation_call(
            settings,
            link.installation_id,
            "POST",
            f"/repos/{link.full_name}/check-runs",
            db=db,
            json={**body, "head_sha": head_sha},
        )
        data = client.json_of(client.expect(response, "creating the check run", (201, 200)), "check run")
        row = CheckRun(
            run_id=run.id, repo=link.full_name, head_sha=head_sha, github_check_id=int(data["id"]), status=""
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
    body = f"{marker}\n**cosmos** · {result.title}\n\n{result.summary}"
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
