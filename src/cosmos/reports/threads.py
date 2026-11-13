"""Threads on blocks (docs/specs/16-reports.md §4.7): the `block` comment target.

A block thread's target id is `{doc key}#{anchor}`: the document key (`study:{slug}:{path}` for a file of a
study's current audit run, `run:{slug}:{path}` for a file of any other run, an earlier audit run included,
`page:{id}` for a page) and the block's anchor (`anchors`). An anchor has no `#`, so the id splits at its last
`#` (`doc_of`) and a path may hold one. Spec 15 owns comments, thread state and the thread lists; this module
tells them where a block thread belongs:

- `resolve_block`, the `block` entry of `api.comments.TARGET_RESOLVERS`: the document exists, the caller
  reaches it (`access.reaches_doc`), and the anchor is a block of the document's current version or a thread
  already there (so a thread whose block is gone stays readable); 404 and 422 otherwise. The veil is spec 15's
  (`resolve_target(…, veil=True)` asks it through `Target.study`); the resolver only keeps its own "no such
  block" from a member who has not seen the study, whom it would tell which blocks a document of it has.
- `new_anchor`: what `comments.anchor` keeps for the first comment of a thread, written by the server only.
- `place_blocks`: where each thread of a document lands now (re-attachment, `anchors.Matcher`), for the lists.
- `block_label` and `block_route`: the thread's link and name.

A document's current blocks come from its `report_docs` row when that row was computed from the file as it is
now (a file is read through the blob store when it is served, which stores the row), and from the text for a
page. A file that was never served has no known blocks: a new thread on it is refused, and its threads keep
their own anchors in the lists. The blocks are read once a session (`_known`): a list asks for the place and
the label of each of its threads.

A file of a run that names itself a study's audit run and has not joined the study yet (it joins when it is
parsed; `studies.awaits_study`) is no document here: `access.reaches_doc` does not reach it, its files are
veiled like the study's (`studies.veiled_file`), and it will be the study's document, under the study's key.
"""

from __future__ import annotations

import posixpath
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

from fastapi import HTTPException
from sqlalchemy import ColumnElement, and_, func, literal, or_, select, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from cosmos.models import Comment, Page, ReportDoc, Run, RunFile, Study
from cosmos.projects import Caller
from cosmos.reports import anchors
from cosmos.reports.access import MAX_PAGE_ID, PAGE_ID, _run_file, _study_file, reaches_doc
from cosmos.reports.blocks import MAX_HEADING, split
from cosmos.studies import awaits_study, current_audit
from cosmos.threads import veiled, viewer_id

if TYPE_CHECKING:
    from cosmos.api.comments import Target

MAX_TARGET = 1100
"""A block target id's length at most: a document key (a path is at most 1,024 characters) and an anchor."""
MAX_DOC_THREADS = 500
"""Block threads one document may have: each one is placed again whenever the document is read."""
MAX_TITLE = 200
"""Characters of a document's title that a thread's label keeps (`blocks.MAX_HEADING` those of a block's
heading, which `blocks.split` cuts): an uploaded Markdown file makes either as long as it likes, and a list
carries both for each thread. A page's own are no longer than that (`pages.MAX_TITLE`, `pages._body`)."""
ANCHOR = re.compile(r"[A-Za-z0-9-]{1,64}")
WRITEUP = "writeup.md"
SHAPE = "block target_id must look like <doc key>#<anchor>"
MEMO = "cosmos.reports.threads"
"""The key of `Session.info` under which a session keeps the documents it has read (`_known`)."""
MAX_KEPT_BLOCKS = 20_000
"""Blocks a session keeps at most, over all its documents (four of the largest): the one read longest ago goes."""


@dataclass
class Known:
    """A document's body blocks of the current version (`id`, `kind`, `heading`, `source`), in order, with what
    places a thread among them."""

    blocks: list[dict[str, Any]]
    title: str | None = None
    """The title a Markdown file gives itself."""
    matcher: anchors.Matcher = field(init=False, repr=False)
    order: dict[str, int] = field(init=False, repr=False)
    """Each block's place, by its anchor."""

    def __post_init__(self) -> None:
        self.matcher = anchors.Matcher(self.blocks)
        self.order = {b["id"]: i for i, b in enumerate(self.blocks)}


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
    known: Known | None = None
    """Its blocks; None when they are not known (a file that was never served)."""

    @property
    def blocks(self) -> list[dict[str, Any]] | None:
        return self.known.blocks if self.known is not None else None


def doc_of(target_id: str) -> str:
    """The document key of a block target id: all before its last `#` (an anchor has none)."""
    return target_id.rpartition("#")[0]


def anchor_of(target_id: str) -> str:
    return target_id.rpartition("#")[2]


def in_doc(column: ColumnElement[str], key: str) -> ColumnElement[bool]:
    """SQL: the target id in `column` is a block of the document `key` (not of a longer key that starts with
    `{key}#`, a path holding a `#`)."""
    return and_(
        column.startswith(f"{key}#", autoescape=True),
        func.strpos(func.substr(column, len(key) + 2), "#") == 0,
    )


BLANK_ANCHOR = {"heading": None, "excerpt": ""}
"""What a block thread's anchor keeps of the file once a scan refused it: no text of it."""


def blank_anchors(db: Session, shas: Iterable[str]) -> None:
    """Blank the heading and excerpt that block threads keep (`new_anchor`) on every document computed from a
    blob in `shas`, one a scan refused: the anchor keeps `doc`, `key` and `kind`, so each thread stays reachable
    and re-attaches by its key, but no text copied from the file is served from it. Does not commit."""
    shas = list(shas)
    if not shas:
        return
    keys = set(db.scalars(select(ReportDoc.doc_key).where(ReportDoc.source_sha256.in_(shas))))
    files = db.execute(
        select(Run, RunFile.path, Study.slug)
        .join(Run, Run.id == RunFile.run_id)
        .outerjoin(Study, Study.id == Run.study_id)
        .where(RunFile.sha256.in_(shas))
    ).all()
    audits: dict[int, Run | None] = {}
    for run, path, study in files:
        keys.add(f"run:{run.slug}:{path}")
        if study is None or run.study_role != "audit":
            continue
        if run.study_id not in audits:  # a study's key is its current audit run's file, not an earlier one's
            audits[run.study_id] = current_audit(db.scalars(select(Run).where(Run.study_id == run.study_id)))
        if (audit := audits[run.study_id]) is not None and audit.id == run.id:
            keys.add(f"study:{study}:{path}")
    ordered = sorted(keys)
    for start in range(0, len(ordered), 100):
        db.execute(
            update(Comment)
            .where(
                Comment.target_type == "block",
                Comment.anchor.is_not(None),
                or_(*(in_doc(Comment.target_id, key) for key in ordered[start : start + 100])),
            )
            .values(anchor=Comment.anchor.op("||")(literal(BLANK_ANCHOR, JSONB)))
            .execution_options(synchronize_session=False)
        )


def split_target(target_id: str) -> tuple[str, str]:
    """`(doc key, anchor)`; 400 for anything else."""
    key, sep, anchor = target_id.rpartition("#")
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
            known=_known(db, key, (page.title, page.body), lambda: Known(_page_blocks(db, page))),
        )
    slug, sep, path = rest.partition(":")
    if kind not in ("study", "run") or not sep or not slug or not path:
        return None
    found = _study_file(db, slug, path) if kind == "study" else _run_file(db, slug, path)
    if found is None or awaits_study(found.run):
        return None
    run = found.run
    # an earlier audit run's file (a `run:` key) is still the study's
    study = db.get(Study, run.study_id) if run.study_id is not None and run.study_role == "audit" else None
    if kind == "study" and study is not None and path == WRITEUP and _current(db, study) == run.id:
        title, route = "Write-up", f"/studies/{study.slug}?tab=writeup"
    else:
        title, route = posixpath.basename(path), f"/runs/{run.slug}/reports/{quote(path)}"
    known: Known | None = Known([])
    if found.kind == "markdown":
        known = _known(db, key, found.sha256, lambda: _file_blocks(db, key, found.sha256))
        if known is not None and known.title and title != "Write-up":
            title = known.title
    elif found.kind == "image":
        source = f"![{posixpath.basename(path)}]({path})"
        [anchor] = anchors.anchors([("image", source)])
        known = Known([{"id": anchor, "kind": "image", "heading": None, "source": source}])
    return Doc(
        key=key,
        project_id=run.project_id,
        title=title,
        route=route,
        run=None if study is not None else run,
        study=study,
        known=known,
    )


def _known(db: Session, key: str, stamp: object, read: Callable[[], Known | None]) -> Known | None:
    """The blocks of the document `key` as it is now (`stamp` changes when its text does), read once a session
    and kept on it: a list of threads asks for the place and the label of each one, and a document has up to
    5,000 blocks. None (and nothing kept) while `read` knows none."""
    memo: dict[str, tuple[object, Known]] = db.info.setdefault(MEMO, {})
    kept = memo.pop(key, None)
    known = kept[1] if kept is not None and kept[0] == stamp else read()
    if known is None:
        return None
    room = MAX_KEPT_BLOCKS - len(known.blocks)
    while memo and sum(len(k.blocks) for _, k in memo.values()) > room:
        del memo[next(iter(memo))]
    memo[key] = (stamp, known)
    return known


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


def _file_blocks(db: Session, key: str, sha256: str) -> Known | None:
    data = _cached(db, key, sha256)
    if data is None:
        return None
    return Known(_body(data["blocks"]), str(data["title"])[:MAX_TITLE] if data.get("title") else None)


def _body(blocks: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"id": b["id"], "kind": b["kind"], "heading": _heading(b.get("heading")), "source": b["source"]}
        for b in blocks
        if b.get("part", "body") == "body"
    ]


def _heading(heading: Any) -> str | None:
    """A block's heading as an anchor keeps it and as a thread is placed by it."""
    return heading[:MAX_HEADING] if isinstance(heading, str) else None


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
    not reach, 422 `no such block` for an anchor that is neither a block of the current version nor a thread.

    An anchor is a hash of its block's text, so the 422 would tell a member who has not seen the study whether
    one of its documents says what they guess. For them every anchor resolves, and what comes next answers as
    for a block that is there: 404 from `resolve_target`, 409 for an ask; `new_anchor` refuses a new thread on
    an unknown block for those the veil is not asked for (an agent, the MCP tools)."""
    from cosmos.api.comments import Target

    key, anchor = split_target(target_id.strip())
    if not reaches_doc(db, caller, key):
        raise HTTPException(404, "document not found")
    doc = document(db, key)
    if doc is None:
        raise HTTPException(404, "document not found")
    normalised = f"{key}#{anchor}"
    there = (doc.known is not None and anchor in doc.known.order) or (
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
    if not there and not veiled(db, viewer_id(caller), "block", normalised, doc.study):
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
            in_doc(Comment.target_id, key),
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
    ids = [t for t in dict.fromkeys(target_ids) if doc_of(t) == doc_key]
    doc = document(db, doc_key)
    if doc is None:
        return {t: (None, 0) for t in ids}
    return _places(doc, ids, _first_anchors(db, doc.project_id, ids) if doc.known is not None else {})


def _places(
    doc: Doc, ids: Iterable[str], records: dict[str, dict[str, Any]]
) -> dict[str, tuple[str | None, int]]:
    """`place_blocks` for threads of `doc`, with each thread's anchor record."""
    known = doc.known
    if known is None:
        return {t: (anchor_of(t), 0) for t in ids}
    out: dict[str, tuple[str | None, int]] = {}
    for target_id in ids:
        record = {**records.get(target_id, {})}
        record["key"] = record.get("key") or anchor_of(target_id)
        place = known.matcher.place(record)
        out[target_id] = (place, known.order[place] if place is not None else len(known.order))
    return out


def _kind_word(kind: str | None, anchor: str) -> str:
    return kind or anchor.split("-", 1)[0] or "block"


def block_label(db: Session, target_id: str) -> tuple[str, str]:
    """`(thread_url, thread_label)` of a block thread: the document's route with `#b-{anchor}` (the block it
    lands on now) and `{document title} · {block kind}`."""
    key, _, anchor = target_id.rpartition("#")
    doc = document(db, key)
    if doc is None:
        return block_route(target_id), f"{key} · {_kind_word(None, anchor)}"
    records = _first_anchors(db, doc.project_id, [target_id])
    kind = _kind_word(records.get(target_id, {}).get("kind"), anchor)
    placed = _places(doc, [target_id], records)[target_id][0]
    return f"{doc.route}#b-{placed or anchor}", f"{doc.title} · {kind}"


def block_route(target_id: str) -> str:
    """The route of a block thread from its id alone (no database): what `api.comments.thread_url` links to.
    A study's file other than its write-up opens on the study's Write-up tab, since its run is not in the id;
    `block_label` gives the exact route."""
    key, _, anchor = target_id.rpartition("#")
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
    key, _, anchor = target_id.rpartition("#")
    kind, _, rest = key.partition(":")
    if kind == "page":
        title = f"page {rest}"
    else:
        path = rest.partition(":")[2]
        title = "Write-up" if kind == "study" and path == WRITEUP else posixpath.basename(path)
    return f"{title} · {_kind_word(None, anchor)}"
