"""Pages by people and agents (docs/specs/16-reports.md §2.6, §4.8): a Markdown document with a title on one study
or one run, shown with the run's or the study's reports.

Uploaders and admins of the project write pages, and so do agents of the project (an agent token, or a user's
`cosmos:comment` grant over MCP). A page is edited in place by its author or a project admin, and
each save adds 1 to its `version` (no history); project admins delete it (softly: its threads stay readable).
Title and body are text, secret-scanned like comments and rendered only by the web's safe Markdown renderer;
a heading in the body is at most `MAX_HEADING` characters (each block under it carries it).
Saving a page computes its document (`service.page_doc_data`) in the same request.

A page on a study is veiled until the member has seen the study (spec 17's `has_seen`, asked through
`access.veiled_study`): its `doc` is null, `can_edit` false, and an edit is 409. A page on a run, a share link
and an agent are never veiled.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos.auth import utcnow
from cosmos.models import Agent, Page, Project, Run, Study, User
from cosmos.projects import Caller
from cosmos.ratelimit import RateLimited, RateLimiter
from cosmos.reports import service
from cosmos.reports.access import reaches_page, veiled_study
from cosmos.reports.blocks import heading_text, split
from cosmos.reports.threads import MAX_HEADING
from cosmos.scan import scan_note
from cosmos.studies import blind_state

MAX_TITLE = 200
MAX_BODY = 100_000
MAX_PAGES = 200
"""Live pages one run or one study may have; the shelf shows them all."""
USER_RATE = RateLimiter(30, 3600.0)
"""Pages a user creates or edits: at most 30 an hour."""
AGENT_RATE = RateLimiter(10, 3600.0)
"""Pages an agent creates or edits: at most 10 an hour."""


class Veiled(Exception):
    """The page is on a study the caller has not seen: the route answers spec 17's 409."""


def _text(field: str, value: str, most: int) -> str:
    """A title or body as it is kept: 422 when it is empty or too long, holds a NUL (no text value can) or a
    secret."""
    if not value.strip():
        raise HTTPException(422, f"{field}: is empty")
    if len(value) > most:
        raise HTTPException(422, f"{field}: at most {most:,} characters")
    if "\x00" in value:
        raise HTTPException(422, f"{field}: contains a NUL character")
    if (label := scan_note(value)) is not None:
        raise HTTPException(
            422, f"{field}: contains a secret matching pattern {label}; remove it and save again"
        )
    return value


def _body(value: str) -> str:
    """A page's text as it is kept (`_text`): 422 too for a heading over `MAX_HEADING` characters. Every block
    under a heading carries the heading's text in the page's document, so one as long as the body over
    thousands of short blocks would make each read of the page send hundreds of megabytes."""
    body = _text("body", value, MAX_BODY)
    parsed, _ = split(body)
    if any(b.kind == "heading" and len(heading_text(b.source)) > MAX_HEADING for b in parsed):
        raise HTTPException(422, f"body: a heading is at most {MAX_HEADING} characters")
    return body


def _count(caller: Caller, agent: Agent | None) -> None:
    """Count one save toward the author's hourly limit; 429 with `Retry-After` past it."""
    limiter, key, most = (
        (AGENT_RATE, ("agent", agent.id), 10) if agent is not None else (USER_RATE, caller.user.id, 30)
    )
    try:
        limiter.hit(key)
    except RateLimited as exc:
        raise HTTPException(
            429,
            f"at most {most} pages created or edited an hour; try again in {exc.retry_after} s",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc


def _may_write(caller: Caller, project_id: int, agent: Agent | None) -> None:
    """An uploader or admin of the project, or an agent of the project: 403 for anyone else who opens it."""
    if agent is not None:
        if agent.project_id != project_id:
            raise HTTPException(404, "not found")
        return
    caller.require(project_id, "uploader")


def _seen(db: Session, caller: Caller, page: Page, agent: Agent | None) -> bool:
    return agent is not None or veiled_study(db, caller, page=page) is None


def _blind(db: Session, caller: Caller, page: Page, agent: Agent | None) -> str:
    """`blind` beside `seen`: the caller's blind review of the page's study; `none` for a page on a run, an
    agent and a share link."""
    if agent is not None or caller.share is not None or caller.user is None or page.study_id is None:
        return "none"
    study = db.get(Study, page.study_id)
    return "none" if study is None else blind_state(db, caller.user.id, study)


def own(page: Page, caller: Caller, agent: Agent | None) -> bool:
    """Whether the caller wrote the page: its agent, or its user (an agent never edits a person's page)."""
    if agent is not None:
        return page.author_agent_id == agent.id
    return page.author_agent_id is None and caller.user is not None and page.author_id == caller.user.id


def can_edit(db: Session, caller: Caller, page: Page, agent: Agent | None = None) -> bool:
    """Its author or a project admin, on a live page they may read whole; never through a share link."""
    if caller.share is not None or page.deleted_at is not None or not _seen(db, caller, page, agent):
        return False
    return own(page, caller, agent) or (agent is None and caller.can(page.project_id, "admin"))


def can_delete(caller: Caller, page: Page, agent: Agent | None = None) -> bool:
    return (
        caller.share is None
        and agent is None
        and page.deleted_at is None
        and caller.can(page.project_id, "admin")
    )


# --- reading --------------------------------------------------------------------------------------


def find(db: Session, caller: Caller, page_id: int) -> Page:
    """A page the caller reaches, deleted or not (`access.reaches_page`); 404 otherwise."""
    page = db.get(Page, page_id) if 0 < page_id <= 2**31 - 1 else None
    if page is None or not reaches_page(db, caller, page):
        raise HTTPException(404, "page not found")
    return page


def target_json(db: Session, page: Page) -> dict[str, Any]:
    """`{kind: "study" | "run", slug, name}`."""
    if page.study_id is not None:
        study = db.get(Study, page.study_id)
        assert study is not None
        return {"kind": "study", "slug": study.slug, "name": study.name}
    run = db.get(Run, page.run_id)
    assert run is not None
    return {"kind": "run", "slug": run.slug, "name": run.name}


def gone(db: Session, page: Page) -> JSONResponse:
    """The 410 of a deleted page, naming its study or run (the web's deleted-page state links to it)."""
    return JSONResponse({"detail": "page deleted", "target": target_json(db, page)}, status_code=410)


def page_json(
    db: Session,
    caller: Caller,
    page: Page,
    reader: service.Reader | None,
    origin: str | None,
    agent: Agent | None = None,
) -> dict[str, Any]:
    """`Page`; `doc` (its `ReportDoc`) only with a `reader` and while the caller may read it whole. A share
    link sees its author without the avatar, as on shared comments (spec 09)."""
    seen = _seen(db, caller, page, agent)
    author = service.page_author(db, page)
    if caller.share is not None and "avatar_url" in author:
        author["avatar_url"] = None
    editor = db.get(User, page.edited_by_id) if page.edited_by_id is not None else None
    project = db.get(Project, page.project_id)
    assert project is not None
    doc = None
    if seen and reader is not None:
        source = service.page_source(db, page)
        data = service.cached(db, source, origin)
        doc = service.document(
            db, source, data, reader, author=author, created_at=page.created_at, updated_at=page.updated_at
        )
    return {
        "id": page.id,
        "project": project.slug,
        "title": page.title,
        "target": target_json(db, page),
        "author": author,
        "edited_by": {"login": editor.login} if editor is not None else None,
        "via": page.via,
        "version": page.version,
        "created_at": page.created_at,
        "updated_at": page.updated_at,
        "can_edit": can_edit(db, caller, page, agent),
        "can_delete": can_delete(caller, page, agent),
        "seen": seen,
        "blind": _blind(db, caller, page, agent),
        "doc": doc,
    }


# --- writing --------------------------------------------------------------------------------------


def create(
    db: Session,
    caller: Caller,
    *,
    title: str,
    body: str,
    study: Study | None = None,
    run: Run | None = None,
    agent: Agent | None = None,
    via: str | None = None,
    origin: str | None = None,
) -> Page:
    """A new page on `study` or `run` (exactly one), which the caller opens. 403 below uploader (a person),
    422 for a bad title or body or past `MAX_PAGES`, 429 past the hourly limit. Creating one needs no `seen`:
    it sends nothing back but the new page."""
    if (study is None) == (run is None):
        raise HTTPException(422, "pass exactly one of study and run")
    project_id = study.project_id if study is not None else run.project_id  # type: ignore[union-attr]
    _may_write(caller, project_id, agent)
    title, body = _text("title", title.strip(), MAX_TITLE), _body(body)
    where = Page.study_id == study.id if study is not None else Page.run_id == run.id  # type: ignore[union-attr]
    live = db.scalar(select(func.count(Page.id)).where(where, Page.deleted_at.is_(None))) or 0
    if live >= MAX_PAGES:
        raise HTTPException(
            422, f"this {'study' if study is not None else 'run'} already has {MAX_PAGES} pages"
        )
    _count(caller, agent)
    page = Page(
        project_id=project_id,
        study_id=study.id if study is not None else None,
        run_id=run.id if run is not None else None,
        title=title,
        body=body,
        author_id=None if agent is not None else caller.user.id,
        author_agent_id=agent.id if agent is not None else None,
        via=via,
    )
    db.add(page)
    db.commit()
    service.page_doc_data(db, page, origin)
    return page


def update(
    db: Session,
    caller: Caller,
    page: Page,
    *,
    title: str | None = None,
    body: str | None = None,
    agent: Agent | None = None,
    via: str | None = None,
    origin: str | None = None,
) -> Page:
    """Save a new title or body over the old (`version` + 1). Its author or a project admin: 403 for anyone
    else; `Veiled` on a study the caller has not seen; 422 on a deleted page."""
    if page.deleted_at is not None:
        raise HTTPException(422, "the page was deleted")
    if not own(page, caller, agent) and (agent is not None or not caller.can(page.project_id, "admin")):
        raise HTTPException(403, "only the page's author or a project admin edits it")
    if not _seen(db, caller, page, agent):
        raise Veiled()
    new_title = _text("title", title.strip(), MAX_TITLE) if title is not None else page.title
    new_body = _body(body) if body is not None else page.body
    _count(caller, agent)
    page.title, page.body = new_title, new_body
    page.version = Page.version + 1  # in the database, so two saves at once both count
    page.updated_at = utcnow()
    if own(page, caller, agent):
        page.edited_by_id, page.via = None, via
    else:
        page.edited_by_id = caller.user.id
    db.commit()
    service.page_doc_data(db, page, origin)
    return page


def delete(db: Session, caller: Caller, page: Page) -> None:
    """Project admins only (403 otherwise). Its threads stay readable; a deleted page answers 410."""
    if caller.share is not None or not caller.can(page.project_id, "admin"):
        raise HTTPException(403, "only a project admin deletes a page")
    if page.deleted_at is None:
        page.deleted_at = utcnow()
        db.commit()
