"""Threads on blocks (docs/specs/16-reports.md §4.7): the `block` comment target.

A block thread's target id is `{doc key}#{anchor}`: the document key (`study:{slug}:{path}` for a file of a
study's audit runs, `run:{slug}:{path}` for a file of any other run, `page:{id}` for a page) and the block's
anchor (`anchors`). Spec 15 owns comments, thread state and the thread lists; this module tells them where a
block thread belongs:

- `resolve_block`, the `block` entry of `api.comments.TARGET_RESOLVERS`: the document exists, the caller
  reaches it (`access.reaches_doc`), and the anchor is a block of the document's current version or a thread
  already there (so a thread whose block is gone stays readable); 404 and 422 otherwise. The veil is spec 15's
  (`resolve_target(…, veil=True)` asks it through `Target.study`).
- `new_anchor`: what `comments.anchor` keeps for the first comment of a thread, written by the server only.
- `place_blocks`: where each thread of a document lands now (re-attachment, `anchors.Matcher`), for the lists.
- `block_label` and `block_route`: the thread's link and name.

A document's current blocks come from its `report_docs` row when that row was computed from the file as it is
now (a file is read through the blob store when it is served, which stores the row), and from the text for a
page. A file that was never served has no known blocks: a new thread on it is refused, and its threads keep
their own anchors in the lists.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos.models import Comment, Page, ReportDoc, Run, Study
from cosmos.projects import Caller
from cosmos.reports import anchors
from cosmos.reports.access import MAX_PAGE_ID, PAGE_ID, _run_file, _study_file, reaches_doc
from cosmos.reports.blocks import split
from cosmos.studies import current_audit

if TYPE_CHECKING:
    from cosmos.api.comments import Target

MAX_TARGET = 1100
"""A block target id's length at most: a document key (a path is at most 1,024 characters) and an anchor."""
MAX_DOC_THREADS = 500
"""Block threads one document may have: each one is placed again whenever the document is read."""
ANCHOR = re.compile(r"[A-Za-z0-9-]{1,64}")
WRITEUP = "writeup.md"
SHAPE = "block target_id must look like <doc key>#<anchor>"


@dataclass
class Doc:
    """A document that block threads are on."""

    key: str
    project_id: int
    title: str
    route: str
    """The SPA route that shows it, without a fragment."""
    run: Run | None
    """The run a thread on it belongs to (`comments.run_id`): a run's file, or a page on a run."""
    study: Study | None
    """The study a thread on it belongs to (`comments.study_id`): a study's file, or a page on a study."""
    page: Page | None = None
    blocks: list[dict[str, Any]] | None = None
    """The body blocks of the current version (`id`, `kind`, `heading`, `source`), in order; None when not
    known (a file that was never served)."""


def split_target(target_id: str) -> tuple[str, str]:
    """`(doc key, anchor)`; 400 for anything else."""
    key, sep, anchor = target_id.partition("#")
    if (
        not sep
        or not key
        or len(target_id) > MAX_TARGET
        or "\x00" in target_id
        or not ANCHOR.fullmatch(anchor)
    ):
        raise HTTPException(400, SHAPE)
    return key, anchor


def document(db: Session, key: str) -> Doc | None:
    """The document `key` names, with its current blocks, or None when there is none."""
    kind, _, rest = key.partition(":")
    if "\x00" in key:
        return None
    if kind == "page":
        if not PAGE_ID.fullmatch(rest) or int(rest) > MAX_PAGE_ID:
            return None
        page = db.get(Page, int(rest))
        if page is None:
            return None
        run = db.get(Run, page.run_id) if page.run_id is not None else None
        study = db.get(Study, page.study_id) if page.study_id is not None else None
        return Doc(
            key=key,
            project_id=page.project_id,
            title=page.title,
            route=f"/pages/{page.id}",
            run=run,
            study=study,
            page=page,
            blocks=_page_blocks(db, page),
        )
    slug, sep, path = rest.partition(":")
    if kind not in ("study", "run") or not sep or not slug or not path:
        return None
    found = _study_file(db, slug, path) if kind == "study" else _run_file(db, slug, path)
    if found is None:
        return None
    run = found.run
    study = db.get(Study, run.study_id) if kind == "study" and run.study_id is not None else None
    if study is not None and path == WRITEUP and _current(db, study) == run.id:
        title, route = "Write-up", f"/studies/{study.slug}?tab=writeup"
    else:
        title, route = posixpath.basename(path), f"/runs/{run.slug}/reports/{quote(path)}"
    blocks: list[dict[str, Any]] | None = []
    if found.kind == "markdown":
        data = _cached(db, key, found.sha256)
        blocks = _body(data["blocks"]) if data is not None else None
        if data is not None and data.get("title") and title != "Write-up":
            title = str(data["title"])
    elif found.kind == "image":
        source = f"![{posixpath.basename(path)}]({path})"
        [anchor] = anchors.anchors([("image", source)])
        blocks = [{"id": anchor, "kind": "image", "heading": None, "source": source}]
    return Doc(
        key=key,
        project_id=run.project_id,
        title=title,
        route=route,
        run=None if study is not None else run,
        study=study,
        blocks=blocks,
    )


def _current(db: Session, study: Study) -> int | None:
    runs = db.scalars(
        select(Run).where(Run.study_id == study.id, Run.study_role == "audit", Run.deleted_at.is_(None))
    )
    current = current_audit(list(runs))
    return current.id if current is not None else None


def _cached(db: Session, key: str, sha256: str) -> dict[str, Any] | None:
    """The cached data of the document as it is now, or None."""
    data = db.scalar(
        select(ReportDoc.data).where(ReportDoc.doc_key == key, ReportDoc.source_sha256 == sha256)
    )
    return data if isinstance(data, dict) and isinstance(data.get("blocks"), list) else None


def _body(blocks: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"id": b["id"], "kind": b["kind"], "heading": b.get("heading"), "source": b["source"]}
        for b in blocks
        if b.get("part", "body") == "body"
    ]


def _page_blocks(db: Session, page: Page) -> list[dict[str, Any]]:
    """A page's blocks: its cached ones when they are of this version (they carry `figure` and `unfurl`),
    else split from its text, which gives the same anchors."""
    from cosmos.reports.service import page_key, page_source

    data = _cached(db, page_key(page), page_source(db, page).sha256)
    if data is not None:
        return _body(data["blocks"])
    parsed, _ = split(page.body)
    ids = anchors.anchors((b.kind, b.source) for b in parsed)
    return _body(
        {"id": anchor, "kind": b.kind, "heading": b.heading, "source": b.source, "part": b.part}
        for b, anchor in zip(parsed, ids, strict=True)
    )


# --- the resolver ---------------------------------------------------------------------------------


def _first_anchors(db: Session, project_id: int, target_ids: Iterable[str]) -> dict[str, dict[str, Any]]:
    """The anchor record of each thread (its first comment's that has one), by target id."""
    ids = list(dict.fromkeys(target_ids))
    if not ids:
        return {}
    rows = db.execute(
        select(Comment.target_id, Comment.anchor)
        .where(Comment.project_id == project_id, Comment.target_type == "block", Comment.target_id.in_(ids))
        .order_by(Comment.created_at, Comment.id)
    ).all()
    out: dict[str, dict[str, Any]] = {}
    for target_id, record in rows:
        if target_id not in out or (not out[target_id] and isinstance(record, dict)):
            out[target_id] = dict(record) if isinstance(record, dict) else {}
    return out


def resolve_block(db: Session, caller: Caller, target_id: str) -> Target:
    """The `block` target: `Target(target_id, run, None)` for a run's document or a page on a run,
    `Target(target_id, None, study)` for a study's. 400 for a malformed id, 404 for a document the caller does
    not reach, 422 `no such block` for an anchor that is neither a block of the current version nor a thread."""
    from cosmos.api.comments import Target

    key, anchor = split_target(target_id.strip())
    if not reaches_doc(db, caller, key):
        raise HTTPException(404, "document not found")
    doc = document(db, key)
    if doc is None:
        raise HTTPException(404, "document not found")
    normalised = f"{key}#{anchor}"
    known = any(b["id"] == anchor for b in doc.blocks or []) or (
        db.scalar(
            select(Comment.id)
            .where(
                Comment.project_id == doc.project_id,
                Comment.target_type == "block",
                Comment.target_id == normalised,
            )
            .limit(1)
        )
        is not None
    )
    if not known:
        raise HTTPException(422, "no such block")
    return Target(normalised, doc.run, doc.study)


def new_anchor(db: Session, target_id: str) -> dict[str, Any]:
    """`comments.anchor` for a new comment on a (resolved) block target: the thread's own when it has one,
    else the block's `{doc, key, kind, heading, excerpt}`. 422 when the page was deleted, when the block is not
    in the current version, and when the document already has `MAX_DOC_THREADS` threads."""
    key, anchor = split_target(target_id)
    doc = document(db, key)
    if doc is None:
        raise HTTPException(404, "document not found")
    if doc.page is not None and doc.page.deleted_at is not None:
        raise HTTPException(422, "the page was deleted")
    existing = _first_anchors(db, doc.project_id, [target_id]).get(target_id)
    if existing:
        return existing
    block = next((b for b in doc.blocks or [] if b["id"] == anchor), None)
    if block is None:
        raise HTTPException(422, "no such block")
    threads = db.scalar(
        select(func.count(func.distinct(Comment.target_id))).where(
            Comment.project_id == doc.project_id,
            Comment.target_type == "block",
            Comment.target_id.startswith(f"{key}#", autoescape=True),
        )
    )
    if (threads or 0) >= MAX_DOC_THREADS:
        raise HTTPException(422, f"this document already has {MAX_DOC_THREADS} threads")
    return {
        "doc": key,
        "key": anchor,
        "kind": block["kind"],
        "heading": block["heading"],
        "excerpt": anchors.excerpt(block["source"]),
    }


# --- lists and links ------------------------------------------------------------------------------


def place_blocks(db: Session, doc_key: str, target_ids: Iterable[str]) -> dict[str, tuple[str | None, int]]:
    """For each block target of the document: the anchor it re-attaches to now (None: an orphan) and its place
    in document order (orphans last). With the document's blocks unknown, a thread keeps its own anchor."""
    ids = [t for t in dict.fromkeys(target_ids) if t.partition("#")[0] == doc_key]
    doc = document(db, doc_key)
    if doc is None:
        return {t: (None, 0) for t in ids}
    if doc.blocks is None:
        return {t: (t.partition("#")[2], 0) for t in ids}
    order = {b["id"]: i for i, b in enumerate(doc.blocks)}
    records = _first_anchors(db, doc.project_id, ids)
    matcher = anchors.Matcher(doc.blocks)
    out: dict[str, tuple[str | None, int]] = {}
    for target_id in ids:
        record = {**records.get(target_id, {})}
        record["key"] = record.get("key") or target_id.partition("#")[2]
        place = matcher.place(record)
        out[target_id] = (place, order[place] if place is not None else len(order))
    return out


def _kind_word(kind: str | None, anchor: str) -> str:
    return kind or anchor.split("-", 1)[0] or "block"


def block_label(db: Session, target_id: str) -> tuple[str, str]:
    """`(thread_url, thread_label)` of a block thread: the document's route with `#b-{anchor}` (the block it
    lands on now) and `{document title} · {block kind}`."""
    key, _, anchor = target_id.partition("#")
    doc = document(db, key)
    record = _first_anchors(db, doc.project_id, [target_id]).get(target_id, {}) if doc is not None else {}
    kind = _kind_word(record.get("kind"), anchor)
    if doc is None:
        return block_route(target_id), f"{key} · {kind}"
    placed = place_blocks(db, key, [target_id]).get(target_id, (None, 0))[0]
    return f"{doc.route}#b-{placed or anchor}", f"{doc.title} · {kind}"


def block_route(target_id: str) -> str:
    """The route of a block thread from its id alone (no database): what `api.comments.thread_url` links to.
    A study's file other than its write-up opens on the study's Write-up tab, since its run is not in the id;
    `block_label` gives the exact route."""
    key, _, anchor = target_id.partition("#")
    kind, _, rest = key.partition(":")
    if kind == "page":
        route = f"/pages/{rest}"
    else:
        slug, _, path = rest.partition(":")
        if kind == "run":
            route = f"/runs/{quote(slug, safe='')}/reports/{quote(path)}"
        else:
            route = f"/studies/{quote(slug, safe='')}?tab=writeup"
    return f"{route}#b-{anchor}"


def block_name(target_id: str) -> str:
    """How a thread label names a block thread from its id alone: `{document} · {block kind}`."""
    key, _, anchor = target_id.partition("#")
    kind, _, rest = key.partition(":")
    if kind == "page":
        title = f"page {rest}"
    else:
        path = rest.partition(":")[2]
        title = "Write-up" if kind == "study" and path == WRITEUP else posixpath.basename(path)
    return f"{title} · {_kind_word(None, anchor)}"
