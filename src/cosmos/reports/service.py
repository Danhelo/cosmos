"""Report documents and shelves (docs/specs/16-reports.md §4.3, §4.4): the one part of `cosmos.reports` that
reads the database and the blob store.

- **Documents.** A run's Markdown file or a page is split into blocks (`blocks`), its references found
  (`refs`), and, in a study's document (a `study:` key or a page on the study), its numbers and quotes checked
  (`checks`) and its comparison figures drawn again from the logs (`figures`). What does not change between
  reads (blocks, spans, checks, twins and the `call`, `claim` and `post` refs) is cached in `report_docs`, keyed
  by the source's sha256 and the study's version (a hash of its runs' ids, statuses and `ready_at`). `run`,
  `sample` and `message` refs are resolved at read time (at most `MAX_LIVE_REFS`), since they show live state;
  so are block threads, image URLs and what a share link may see. A reference that does not resolve stays
  plain text or a plain link.
- **Shelves.** "Made by this run": the run's files of kind `markdown`, `image` and `report`, and its pages.
  "Made by this audit": the same of the study's current audit run, and the study's pages. Ordered and labelled
  by §2.1; for a member who has not seen the study an item of its audit runs, or a page on it, carries kind,
  title and author only.
- **Counts for other pages.** `has_writeup` and `shelf_count` are counts, sent whether or not the caller has
  seen the study (spec 17 §4.2).

The veil is asked, never decided: `reports.access.veiled_run_file` for a run's file and `veiled_study` for a
page or the write-up. A file's text is read only from a blob that passed the secret scan: one that lost its
`scanned_at` (`cosmos rescan` found a newer pattern in it) is scanned again first, as the files endpoint does,
and refused with a secret (`Refused`).
"""

from __future__ import annotations

import hashlib
import logging
import posixpath
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from functools import partial
from typing import Any
from urllib.parse import quote, unquote

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload, load_only

from cosmos import claims as claims_
from cosmos import quotes
from cosmos.api.shapes import run_health_summary
from cosmos.auth import utcnow
from cosmos.claims import Basis, StudyContext, basis_of, load_study, resolve_ref
from cosmos.models import (
    TSV_CONFIG,
    Agent,
    Blob,
    Claim,
    Comment,
    Message,
    Page,
    ReportDoc,
    Run,
    RunFile,
    Sample,
    Study,
    User,
)
from cosmos.projects import Caller, project_settings
from cosmos.reports import anchors, checks, figures, refs
from cosmos.reports.access import (
    REPORT_KINDS,
    reaches_page,
    reaches_report_file,
    veiled_run_file,
    veiled_study,
)
from cosmos.reports.blocks import Block, heading_text, split
from cosmos.reports.refs import name
from cosmos.reports.threads import MAX_TITLE, blank_anchors, in_doc
from cosmos.scan import TooLarge, scan_file
from cosmos.storage import BlobStore
from cosmos.studies import blind_state, current_audit, has_seen
from cosmos.threads import states

log = logging.getLogger(__name__)

CACHE_VERSION = 2
"""Bumped when what `report_docs.data` holds changes shape: a cached document of another version is computed
again on its next read."""
MAX_ITEMS = 500
MAX_LIVE_REFS = 200
MAX_CONTENT = 2000
MAX_CANDIDATES = 200
"""Messages a quote is confirmed in, of those the text index offers."""
MAX_TWINS = 400
"""Figure twins per document, as many as the images an audit uploads: an embed after that stays an image, so a
figure embedded over and over does not multiply what the document holds."""
MAX_REFS = 1000
"""Reference spans and links one document keeps, and references it resolves: a document of 5,000 blocks can
name one in every word. A reference after that stays plain text or a plain link."""
MAX_SEARCHED = 20_000_000
"""The most characters one document's computation searches for quotes (`Facts.searched`), each post and each
rewrite charged with the quote before it is folded: a quote after that is not checked, and the document's
warnings say so once."""
SEARCH_STOPPED = f"quote search stopped at {MAX_SEARCHED:,} characters; later quotes not checked"
MAX_POST = claims_.MAX_POST
MAX_EARLIER = claims_.MAX_EARLIER
WRITEUP = "writeup.md"
REPORT = "report.html"
PARSING = ("uploading", "queued", "parsing")
VIEW_KINDS = {"markdown": "markdown", "image": "image", "report": "html"}
"""A report file's kind as `ReportView.kind` names it."""
LIVE_KINDS = ("run", "sample", "message")
MAX_SAMPLE_ID = 2**31 - 1
"""`samples.id` is a Postgres `integer`: a larger number in a link names no sample (and must not reach the
query)."""


# --- keys and versions ------------------------------------------------------------------------


def doc_key(run: Run, path: str, study: Study | None) -> str:
    """§4.7: `study:{slug}:{path}` for a file of a study's current audit run (it outlives a new audit upload;
    `study` is set for that run only), else `run:{slug}:{path}`, an earlier audit run's file included."""
    return f"study:{study.slug}:{path}" if study is not None else f"run:{run.slug}:{path}"


def page_key(page: Page) -> str:
    return f"page:{page.id}"


def study_version(db: Session, study: Study | None) -> str:
    if study is None:
        return "none"
    rows = db.execute(
        select(Run.id, Run.status, Run.ready_at)
        .where(Run.study_id == study.id, Run.deleted_at.is_(None))
        .order_by(Run.id)
    ).all()
    text = ";".join(f"{r.id}:{r.status}:{r.ready_at.isoformat() if r.ready_at else ''}" for r in rows)
    return hashlib.sha256(text.encode()).hexdigest()[:32]


def _study_runs(db: Session, study_id: int) -> list[Run]:
    return list(
        db.scalars(
            select(Run)
            .where(Run.study_id == study_id, Run.deleted_at.is_(None))
            .options(joinedload(Run.project))
            .order_by(Run.id)
        )
    )


def audit_of(db: Session, study: Study) -> Run | None:
    """The study's current audit run (spec 16 §4.10)."""
    return current_audit(_study_runs(db, study.id))


def _study_of_audit(db: Session, run: Run) -> Study | None:
    """The study whose audit run `run` is (the current one or an earlier one)."""
    if run.study_role != "audit" or run.study_id is None:
        return None
    return db.get(Study, run.study_id)


def _audit_place(db: Session, run: Run) -> tuple[Study | None, bool]:
    """The study whose audit run `run` is, and whether it is the study's current audit run."""
    study = _study_of_audit(db, run)
    current = study is not None and (audit := audit_of(db, study)) is not None and audit.id == run.id
    return study, current


def _audit_data(run: Run | None) -> dict[str, Any]:
    data = (run.summary or {}).get("study") if run is not None and run.status == "ready" else None
    return data if isinstance(data, dict) else {}


def _writeup_meta(run: Run) -> dict[str, Any] | None:
    meta = _audit_data(run).get("writeup")
    return meta if isinstance(meta, dict) else None


def _figure_entries(run: Run) -> dict[str, dict[str, Any]]:
    return figures.entries(_audit_data(run).get("figures"))


class Refused(Exception):
    """A file that is not read as a document: its blob no longer passes the secret scan. The words are the
    files endpoint's (`api.runs.file_response`), naming the file and the pattern, never the match."""


def _read(db: Session, store: BlobStore, path: str, blob: Blob | None) -> str:
    """The file's text. A blob without `scanned_at` (stored before every file was scanned, or hit by a later
    `cosmos rescan`) is scanned once first; with a secret it is `Refused`, and what was computed from it
    before is dropped from `report_docs` and from the anchors of its block threads."""
    if blob is None or blob.storage_key is None:
        return ""
    if blob.scanned_at is None:
        with store.local_file(blob.storage_key) as local:
            try:
                hit = scan_file(local)
            except TooLarge as exc:
                raise Refused(f"{path}: its {exc}; not served") from None
        if hit is not None:
            blank_anchors(db, [blob.sha256])
            db.execute(delete(ReportDoc).where(ReportDoc.source_sha256 == blob.sha256))
            db.commit()
            raise Refused(f"{path}: contains a secret matching {hit.describe()}; not served")
        blob.scanned_at = utcnow()
        db.commit()
    return store.get_bytes(blob.storage_key).decode("utf-8", errors="replace").replace("\x00", "�")


def _files(db: Session, run: Run) -> dict[str, tuple[str, Blob]]:
    """The run's report files: path → (kind, blob)."""
    rows = db.execute(
        select(RunFile.path, RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.kind.in_(REPORT_KINDS))
    ).all()
    return {path: (kind, blob) for path, kind, blob in rows}


def _resolve_path(base: str, path: str) -> str | None:
    """An image's path in the run, from the document's folder; None for a URL or a path out of the run."""
    if "://" in path or path.startswith(("/", "#", "data:")) or "\\" in path:
        return None
    joined = posixpath.normpath(posixpath.join(base, unquote(path.split("#", 1)[0].split("?", 1)[0])))
    # a NUL (`%00`) is in no file's path, and JSON cannot hold one
    return None if joined.startswith("..") or joined in (".", "") or "\x00" in joined else joined


# --- the study's facts ------------------------------------------------------------------------


@dataclass
class Facts:
    """What a study's document reads of the study, loaded once per computation."""

    db: Session
    study: Study
    ctx: StudyContext | None
    claims: dict[int, Claim] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    _compacted: int | None = None
    _posts: dict[tuple[str, int, int], dict[str, Any] | None] = field(default_factory=dict)
    """Each post asked for, resolved once: every found quote of a block asks for the posts the block cites."""
    searched: int = 0
    """The characters searched for quotes so far, of `MAX_SEARCHED`."""
    spent: bool = False

    @classmethod
    def load(cls, db: Session, study: Study) -> Facts:
        ctx = load_study(db, study)
        found = {c.idx: c for c in db.scalars(select(Claim).where(Claim.study_id == study.id))}
        return cls(db, study, ctx, found)

    # numbers and twins

    def count(self, basis: Basis, variant: str, target: str) -> dict[str, Any] | None:
        ctx = self.ctx
        samples = ctx.samples.get(variant) if ctx is not None else None
        if ctx is None or not samples:
            return None
        base = claims_._base(ctx, {"fields": {"variant": variant}})
        rule = claims_.measure_of(basis, ctx.adopted, base, variant, target)
        if isinstance(rule, str):
            return None
        got = claims_.count(samples, target, rule[0], rule[1])
        run = ctx.runs_by_id.get(samples[0].run_id)
        url = (
            claims_._cell_url(ctx, run, (rule[0], rule[1]), target, set(got["sample_ids"]))
            if run is not None
            else None
        )
        return {"k": got["k"], "n": got["n"], "incomplete": got["incomplete"], "measure": rule[0], "url": url}

    def targets_of(self, variant: str) -> list[str]:
        return claims_._targets_of(self.ctx, [variant]) if self.ctx is not None else []

    def call_url(self, seq: int) -> str | None:
        ref = self.call(seq)
        return ref["url"] if ref is not None else None

    def check_facts(self) -> checks.StudyFacts:
        ctx = self.ctx
        variants = set(ctx.samples) if ctx is not None else set()
        targets = {
            t.lower(): t
            for variant in variants
            for t in (self.targets_of(variant) if ctx is not None else [])
        }
        trace = ctx.trace if ctx is not None else {}
        bases = {idx: b for idx, c in self.claims.items() if (b := basis_of(self._claim(c), trace))}
        return checks.StudyFacts(
            variants=variants,
            targets=targets,
            trace=trace,
            claim_bases=bases,
            study_basis=checks.study_basis(trace),
            count=self.count,
            find=self.find,
        )

    def twin_facts(self) -> figures.TwinFacts:
        variants = set(self.ctx.samples) if self.ctx is not None else set()
        return figures.TwinFacts(variants, self.targets_of, self.count, self.call_url)

    @staticmethod
    def _claim(claim: Claim) -> dict[str, Any]:
        return {"fields": claim.fields or {}, "citations": []}

    # references

    def call(self, seq: int) -> dict[str, Any] | None:
        if self.ctx is None:
            return None
        found = resolve_ref(self.ctx, {"call": seq}, None).get("resolved")
        if not isinstance(found, dict):
            return None
        url = (found.get("transcript") or {}).get("url") or found.get("url")
        cells = [
            {
                **{k: cell.get(k) for k in ("k", "n", "url")},
                "variant": name(cell.get("variant")),
                "target": name(cell.get("target")),
            }
            for cell in found.get("cells") or []
        ]
        return {"kind": "call", "seq": seq, "label": name(found.get("label")), "url": url, "cells": cells}

    def claim(self, idx: int) -> dict[str, Any] | None:
        claim = self.claims.get(idx)
        if claim is None:
            return None
        recount = claim.recount if isinstance(claim.recount, dict) else {}
        holds = recount.get("holds")
        target = (claim.fields or {}).get("target")
        return {
            "kind": "claim",
            "idx": idx,
            "claim_kind": name(claim.kind),
            "target": name(target),
            "text": claim.text,
            "outcome": "holds" if holds is True else "fails" if holds is False else "none",
            "url": f"/studies/{self.study.slug}?tab=claims#claim-{idx}",
        }

    def post(self, variant: str, epoch: int, post: int) -> dict[str, Any] | None:
        key = (variant, epoch, post)
        if key not in self._posts:
            self._posts[key] = self._post(variant, epoch, post)
        return self._posts[key]

    def _post(self, variant: str, epoch: int, post: int) -> dict[str, Any] | None:
        if self.ctx is None:
            return None
        found = resolve_ref(self.ctx, {"variant": variant, "epoch": epoch, "post": post}, None).get(
            "resolved"
        )
        if not isinstance(found, dict):
            return None
        content = self.db.scalar(
            select(func.left(Message.content, MAX_CONTENT)).where(
                Message.sample_fk == found["sample"],
                Message.branch_key == found["branch"],
                Message.seq == found["seq"],
            )
        )
        return {
            "kind": "post",
            "author": name(found.get("author")) or None,
            "variant": name(variant),
            "epoch": epoch,
            "post": post,
            "sample": found["sample"],
            "branch": found["branch"],
            "seq": found["seq"],
            "url": found["url"],
            "content": content or "",
        }

    # quotes

    def find(self, quote: str, keys: set[str]) -> dict[str, Any] | None:
        """Where the quote is first said in the study's experiment runs: channel posts (rewritten texts
        included), then chat messages; a message the block references comes first. Raises `checks.Unchecked`
        once the document's `MAX_SEARCHED` is spent."""
        ctx = self.ctx
        pieces = quotes.parts(quote)
        if ctx is None or not ctx.runs or pieces is None:
            return None
        if self.spent:
            raise checks.Unchecked
        if self._compacted is None:
            self._compacted = self.db.scalar(
                select(func.count(Sample.id)).where(
                    Sample.run_id.in_([r.id for r in ctx.runs]), Sample.compacted.is_(True)
                )
            )
            if self._compacted:
                self.warnings.append(
                    f"{self._compacted} compacted sample{'s' if self._compacted != 1 else ''} not searched"
                )
        query = func.plainto_tsquery(TSV_CONFIG, " ".join(pieces))
        rows = self.db.execute(
            select(
                Message.id,
                Message.sample_fk,
                Message.branch_key,
                Message.seq,
                Message.kind,
                Message.author,
                Message.sequence,
                Message.content,
                Message.rewrites,
                Sample.epoch,
                Sample.facets,
            )
            .join(Sample, Sample.id == Message.sample_fk)
            .where(
                Sample.run_id.in_([r.id for r in ctx.runs]),
                Sample.compacted.is_not(True),
                Message.kind.in_(("channel", "chat")),
                Message.tsv.op("@@")(query),
                func.length(Message.content) <= MAX_POST,
            )
            .order_by(Message.kind != "channel", Message.sample_fk, Message.branch_key, Message.seq)
            .limit(MAX_CANDIDATES)
        ).all()
        # the first message that holds it, unless a referenced one does too: only those are searched after it
        first: Any = None
        wanted: set[tuple[int, str, int]] = set()
        row: Any = None
        for candidate in rows:
            at = (candidate.sample_fk, candidate.branch_key, candidate.seq)
            if first is not None and at not in wanted:
                continue
            if not self._holds(candidate, quote):
                continue
            if first is None:
                first, wanted = candidate, self._referenced(keys)
                if wanted and at not in wanted:
                    continue
            row = candidate
            break
        if first is None:
            return None
        row = row if row is not None else first
        variant = (row.facets or {}).get(claims_.VARIANT)
        place = {
            "author": name(row.author) or None,
            "variant": name(variant),
            "epoch": row.epoch,
            "post": row.sequence,
            "url": _message_url(row.sample_fk, row.branch_key, row.seq, row.kind),
        }
        earlier = []
        if row.kind == "channel":
            before = (
                Message.sample_fk == row.sample_fk,
                Message.branch_key == row.branch_key,
                Message.kind == "channel",
                Message.seq < row.seq,
                func.length(Message.content) <= MAX_POST,
            )
            count, size = self.db.execute(
                select(func.count(), func.coalesce(func.sum(func.length(Message.content)), 0)).where(*before)
            ).one()
            self._charge(size + count * len(quote))  # every earlier post is folded, and the quote with it
            branch = self.db.execute(
                select(Message.seq, Message.sequence, Message.author, Message.channel, Message.content)
                .where(*before)
                .order_by(Message.seq)
            ).all()
            posts = [quotes.QuotePost(r.seq, r.sequence, r.author, r.channel, r.content) for r in branch]
            earlier = [
                {
                    "author": name(p.author) or None,
                    "post": p.post,
                    "url": _message_url(row.sample_fk, row.branch_key, p.seq, "channel"),
                }
                for p in quotes.earlier(posts, quote, row.seq, row.author)[:MAX_EARLIER]
            ]
        return {"place": place, "earlier": earlier}

    def _referenced(self, keys: set[str]) -> set[tuple[int, str, int]]:
        out = set()
        for key in keys:
            kind, _, rest = key.partition(":")
            if kind == "post":
                variant, epoch, post = rest.rsplit(":", 2)
                found = self.post(variant, int(epoch), int(post))
                if found is not None:
                    out.add((found["sample"], found["branch"], found["seq"]))
            elif kind == "message":
                sample, branch, seq = _message_key(rest)
                out.add((sample, branch, seq))
        return out

    def _holds(self, row: Any, quote: str) -> bool:
        """Whether the message, or one of its rewritten texts, holds the quote; each text is charged first."""
        texts = [row.content or ""]
        texts += [
            r.get("content")
            for r in row.rewrites or []
            if isinstance(r, dict) and isinstance(r.get("content"), str)
        ]
        for text in texts:
            if len(text) > MAX_POST:
                continue
            self._charge(len(text) + len(quote))
            if quotes.contains(text, quote):
                return True
        return False

    def _charge(self, size: int) -> None:
        """Count `size` characters searched; `checks.Unchecked` (and the warning, once) past `MAX_SEARCHED`."""
        if self.searched + size > MAX_SEARCHED:
            if not self.spent:
                self.spent = True
                self.warnings.append(SEARCH_STOPPED)
            raise checks.Unchecked
        self.searched += size


def _message_url(sample: int, branch: str, seq: int, kind: str = "channel") -> str:
    return f"/samples/{sample}?branch={quote(branch, safe='')}&kind={kind}#msg-{seq}"


def _message_key(rest: str) -> tuple[int, str, int]:
    sample, _, tail = rest.partition(":")
    branch, _, seq = tail.rpartition(":")
    return int(sample), branch, int(seq)


# --- computing a document ---------------------------------------------------------------------


@dataclass
class Source:
    """One document to compute: its text and where it lives."""

    key: str
    text: str | None
    """None until `body()` reads it: a file whose cached data is current is never read."""
    sha256: str
    project_id: int
    run: Run | None
    """The run holding the file (None for a page)."""
    images: Run | None
    """The run whose images the document embeds: the file's run, a page's run or its study's audit run."""
    base: str
    """The document's folder in that run."""
    study: Study | None
    """Set for a study's document: checks, twins and calls, claims and posts."""
    page: Page | None = None
    meta: dict[str, Any] | None = None
    """`writeup.json`, for the study's write-up."""
    size: int | None = None
    """The file's size in bytes, as uploaded (None for a page)."""
    read: Callable[[], str] | None = field(default=None, repr=False)
    """Reads the text of a file whose `text` is None (`Refused` when it no longer passes the secret scan)."""

    def body(self) -> str:
        if self.text is None:
            self.text = self.read() if self.read is not None else ""
        return self.text


def _image_files(db: Session, run: Run | None) -> set[str]:
    if run is None:
        return set()
    return set(db.scalars(select(RunFile.path).where(RunFile.run_id == run.id, RunFile.kind == "image")))


def compute(db: Session, source: Source, origin: str | None) -> dict[str, Any]:
    """What `report_docs.data` caches for one document."""
    meta = source.meta or {}
    body_line = meta.get("body_line") if isinstance(meta.get("body_line"), int) else None
    parsed, total = split(source.body(), body_line)
    facts = Facts.load(db, source.study) if source.study is not None else None
    study_slug = source.study.slug if source.study is not None else None
    uploaded = _image_files(db, source.images)
    entries = _figure_entries(source.images) if source.study is not None and source.images is not None else {}
    twin_facts = facts.twin_facts() if facts is not None else None
    check_facts = facts.check_facts() if facts is not None else None
    static: dict[str, dict[str, Any] | None] = {}
    twins: dict[str, dict[str, Any]] = {}
    twins_left = MAX_TWINS
    refs_left = MAX_REFS

    def resolve(key: str) -> dict[str, Any] | None:
        if key not in static:
            if len(static) >= MAX_REFS:
                return None
            kind, _, rest = key.partition(":")
            if facts is None:
                static[key] = None
            elif kind == "call":
                static[key] = facts.call(int(rest))
            elif kind == "claim":
                static[key] = facts.claim(int(rest))
            elif kind == "post":
                variant, epoch, post = rest.rsplit(":", 2)
                static[key] = facts.post(variant, int(epoch), int(post))
        return static[key]

    out_blocks: list[dict[str, Any]] = []
    numbers_left = [checks.MAX_NUMBERS]
    quotes_left = checks.MAX_QUOTES
    summary = {
        "numbers": {"checked": 0, "differ": 0},
        "quotes": {"checked": 0, "missing": 0},
        "figures": {"twins": 0, "differ": 0},
    }
    previous: Block | None = None
    for block in parsed:
        scan = refs.scan(block.source, block.kind, study=study_slug, origin=origin)
        spans = []
        for start, end, key in scan.spans:
            if refs_left <= 0:
                break
            if key.split(":", 1)[0] in refs.STUDY_KINDS and resolve(key) is None:
                continue
            refs_left -= 1
            spans.append({"start": start, "end": end, "kind": "ref", "ref": key})
        links = {}
        for href, key in scan.links.items():
            if refs_left <= 0:
                break
            if key.split(":", 1)[0] in LIVE_KINDS or resolve(key) is not None:
                refs_left -= 1
                links[href] = key
        kind, unfurl = block.kind, None
        if scan.unfurl is not None and (
            scan.unfurl in links.values() or any(s["ref"] == scan.unfurl for s in spans)
        ):
            kind, unfurl = "unfurl", scan.unfurl
        image = twin = None
        if block.kind == "image" and block.path is not None:
            path = _resolve_path(source.base, block.path)
            image = {"path": path if path is not None else block.path, "alt": block.alt, "uploaded": False}
            if path is not None and path in uploaded:
                image["uploaded"] = True
                if path in entries and twin_facts is not None and twins_left > 0:
                    if path not in twins:
                        twins[path] = figures.twin(entries[path], twin_facts)
                    kind, twin = "figure", twins[path]
                    twins_left -= 1
        block_checks: list[dict[str, Any]] = []
        if check_facts is not None and block.part == "body":
            keys = [s["ref"] for s in spans]
            caption = previous.source.rsplit("\n", 1)[-1] if previous is not None else ""
            for start, end, check in checks.numbers(block, keys, check_facts, caption, numbers_left):
                spans.append({"start": start, "end": end, "kind": "number", "check": len(block_checks)})
                block_checks.append(check)
                summary["numbers"]["checked"] += 1
                summary["numbers"]["differ"] += check["status"] == "differs"
            for text in checks.quoted(block):
                if quotes_left <= 0:
                    break
                found = checks.quote_check(text, set(keys) | set(links.values()), check_facts)
                if found is not None:
                    quotes_left -= 1
                    block_checks.append(found)
                    summary["quotes"]["checked"] += 1
                    summary["quotes"]["missing"] += found["status"] == "missing"
            spans.sort(key=lambda s: (s["start"], s["end"]))
        if twin is not None and block.part == "body":
            summary["figures"]["twins"] += 1
            summary["figures"]["differ"] += bool(twin["differs"])
        out_blocks.append(
            {
                "kind": kind,
                "level": block.level,
                "part": block.part,
                "source": block.source,
                "lines": [block.first, block.last],
                "heading": block.heading,
                "spans": spans,
                "links": links,
                "checks": block_checks,
                "image": image,
                "figure": twin,
                "unfurl": unfurl,
            }
        )
        previous = block
    for block, anchor in zip(
        out_blocks, anchors.anchors((b["kind"], b["source"]) for b in out_blocks), strict=True
    ):
        block["id"] = anchor
    body = [b for b in out_blocks if b["part"] == "body"]
    heading = next((b for b in body if b["kind"] == "heading"), None)
    return {
        "v": CACHE_VERSION,
        "origin": origin,
        "title": heading_text(heading["source"])[:MAX_TITLE] if heading is not None else None,
        "final": meta.get("final") if isinstance(meta.get("final"), bool) else None,
        "question": meta.get("question") if isinstance(meta.get("question"), str) else None,
        "facts": meta.get("facts") if source.meta is not None else None,
        "blocks": out_blocks,
        "total_blocks": total,
        "refs": {key: ref for key, ref in static.items() if ref is not None},
        "summary": summary,
        "counts": {
            "figures": sum(
                1 for b in body if b["kind"] in ("image", "figure") and (b["image"] or {}).get("uploaded")
            ),
            "tables": sum(1 for b in body if b["kind"] == "table"),
        },
        "warnings": facts.warnings if facts is not None else [],
        "computed_at": utcnow().isoformat(),
    }


def cached(db: Session, source: Source, origin: str | None) -> dict[str, Any]:
    """The document's cached data, computed (and stored) when it is missing or stale."""
    version = study_version(db, source.study)
    row = db.scalar(select(ReportDoc).where(ReportDoc.doc_key == source.key))
    if (
        row is not None
        and row.source_sha256 == source.sha256
        and row.study_version == version
        and isinstance(row.data, dict)
        and row.data.get("v") == CACHE_VERSION
        and row.data.get("origin") == origin
    ):
        return row.data
    data = compute(db, source, origin)
    values = {
        "doc_key": source.key,
        "project_id": source.project_id,
        "run_id": source.run.id if source.run is not None and source.page is None else None,
        "study_id": source.study.id if source.study is not None else None,
        "page_id": source.page.id if source.page is not None else None,
        "source_sha256": source.sha256,
        "study_version": version,
        "data": data,
        "computed_at": func.now(),
    }
    statement = insert(ReportDoc).values(**values)
    db.execute(
        statement.on_conflict_do_update(
            index_elements=["doc_key"], set_={k: statement.excluded[k] for k in values if k != "doc_key"}
        )
    )
    db.commit()
    return data


def file_source(db: Session, store: BlobStore, run: Run, path: str, blob: Blob) -> Source:
    """A run's Markdown file as a document: a study's when the run is one of its audit runs, keyed by the
    study for its current audit run and by the run for an earlier one. The blob is read only when the
    document is computed (`cached`: its `report_docs` row is missing or stale), except one that lost its
    `scanned_at`, which is scanned again now. `Refused` when the file no longer passes the secret scan."""
    study, current = _audit_place(db, run)
    meta = _writeup_meta(run) if study is not None and path == WRITEUP else None
    return Source(
        key=doc_key(run, path, study if current else None),
        text=_read(db, store, path, blob) if blob.scanned_at is None else None,
        read=lambda: _read(db, store, path, blob),
        sha256=blob.sha256,
        project_id=run.project_id,
        run=run,
        images=run,
        base=posixpath.dirname(path),
        study=study,
        meta=meta,
        size=blob.size,
    )


def page_source(db: Session, page: Page) -> Source:
    """A page as a document: a study's when it is on a study; its images are its run's, or the study's audit
    run's."""
    study = db.get(Study, page.study_id) if page.study_id is not None else None
    images = db.get(Run, page.run_id) if page.run_id is not None else (audit_of(db, study) if study else None)
    text = page.body
    return Source(
        key=page_key(page),
        text=text,
        sha256=_page_sha(page),
        project_id=page.project_id,
        run=None,
        images=images,
        base="",
        study=study,
        page=page,
    )


def _page_sha(page: Page) -> str:
    return hashlib.sha256((page.title + page.body).encode()).hexdigest()


def page_doc_data(db: Session, page: Page, origin: str | None) -> dict[str, Any]:
    """A page's cached data, computed when stale: what saving a page calls (spec 16 §4.4 "When it is
    computed")."""
    return cached(db, page_source(db, page), origin)


# --- reading a document -----------------------------------------------------------------------


@dataclass
class Reader:
    """Who reads, and how their URLs are written: the private API, or a share link's."""

    caller: Caller
    prefix: str = "/api"
    """`/api`, or `/api/shared/{token}` for a share link."""

    @property
    def shared(self) -> bool:
        return self.caller.share is not None

    @property
    def threads(self) -> bool:
        """Whether the reader sees block threads: a member, or a share link with `include_comments` (§7)."""
        return self.caller.share is None or self.caller.share.comments

    def file_url(self, run: Run, path: str) -> str:
        if self.shared:
            return f"{self.prefix}/runs/{run.slug}/reports/{quote(path)}?raw=1"
        return f"/api/runs/{run.slug}/files/{quote(path)}"


def _live_refs(
    db: Session, project_id: int, keys: Iterable[str], reader: Reader
) -> dict[str, dict[str, Any]]:
    """`run`, `sample` and `message` refs of the document's project, at most `MAX_LIVE_REFS`. A share link sees
    only those of its own run, and nobody those of a live run hidden from them (spec 20, rule R15)."""
    from cosmos.api.runs import held_health, withheld_warnings  # it imports the reports: not at the top

    out: dict[str, dict[str, Any]] = {}
    share = reader.caller.share
    for key in list(dict.fromkeys(keys))[:MAX_LIVE_REFS]:
        kind, _, rest = key.partition(":")
        if kind == "run":
            run = db.scalar(
                select(Run).where(Run.slug == rest, Run.project_id == project_id, Run.deleted_at.is_(None))
            )
            if run is None or reader.caller.hides(run) or (share is not None and run.id != share.run_id):
                continue
            health = run_health_summary(run)
            # the level the reader reads on the run's own page: without the warnings held back from them
            if health is not None and (withheld := withheld_warnings(db, reader.caller, [run]).get(run.id)):
                health = {**health, "level": held_health(run.health, withheld)["level"]}
            out[key] = {
                "kind": "run",
                "slug": run.slug,
                "name": name(run.name),
                "status": run.status,
                "samples": (run.summary or {}).get("samples", 0),
                "health": health,
                "url": f"/runs/{run.slug}",
            }
        elif kind in ("sample", "message"):
            sample_id = int(rest.split(":", 1)[0])
            if sample_id > MAX_SAMPLE_ID:
                continue
            sample = db.scalar(
                select(Sample)
                .join(Run, Run.id == Sample.run_id)
                .where(
                    Sample.id == sample_id,
                    Run.project_id == project_id,
                    Run.deleted_at.is_(None),
                    reader.caller.shown_runs(),
                )
                .options(load_only(Sample.id, Sample.run_id, Sample.scenario, Sample.condition, Sample.epoch))
            )
            if sample is None or (share is not None and sample.run_id != share.run_id):
                continue
            if kind == "sample":
                scenario, condition = name(sample.scenario), name(sample.condition)
                title = f"{scenario} / {condition} / epoch {sample.epoch}"
                out[key] = {
                    "kind": "sample",
                    "id": sample.id,
                    "scenario": scenario,
                    "condition": condition,
                    "epoch": sample.epoch,
                    "title": title,
                    "url": f"/samples/{sample.id}",
                }
                continue
            _, branch, seq = _message_key(rest)
            message = db.execute(
                select(Message.kind, Message.author, func.left(Message.content, MAX_CONTENT)).where(
                    Message.sample_fk == sample.id, Message.branch_key == branch, Message.seq == seq
                )
            ).first()
            if message is not None:
                out[key] = {
                    "kind": "message",
                    "sample": sample.id,
                    "branch": branch,
                    "seq": seq,
                    "author": name(message[1]) or None,
                    "content": message[2] or "",
                    "url": _message_url(sample.id, branch, seq, message[0]),
                }
    return out


def _visible_ref(ref: dict[str, Any], share_run: int | None, runs: dict[int, int]) -> bool:
    """Whether a share link may see a cached ref: a post only of its own run (`runs`: sample → run)."""
    if share_run is None or ref.get("kind") != "post":
        return True
    return runs.get(ref.get("sample")) == share_run


def block_threads(
    db: Session, project_id: int, key: str, blocks: Sequence[dict[str, Any]]
) -> tuple[dict[str, dict[str, int]], list[dict[str, Any]]]:
    """Each block's threads `{open, total}` by anchor, and the threads whose block is gone (orphans)."""
    rows = db.execute(
        select(Comment.target_id, Comment.anchor, Comment.created_at)
        .where(
            Comment.project_id == project_id,
            Comment.target_type == "block",
            in_doc(Comment.target_id, key),
            Comment.deleted_at.is_(None),
        )
        .order_by(Comment.created_at, Comment.id)
    ).all()
    first: dict[str, dict[str, Any]] = {}
    for target_id, anchor, _ in rows:
        record = anchor if isinstance(anchor, dict) else {}
        if target_id not in first or (not first[target_id] and record):
            first[target_id] = {**record, "key": record.get("key") or target_id.rpartition("#")[2]}
    if not first:
        return {}, []
    status = states(db, [(project_id, "block", t) for t in first])
    counts: dict[str, dict[str, int]] = {}
    orphans = []
    matcher = anchors.Matcher(blocks)
    for target_id, record in first.items():
        place = matcher.place(record)
        resolved = (
            state := status.get((project_id, "block", target_id))
        ) is not None and state.status == "resolved"
        if place is None:
            orphans.append(
                {
                    "comment_target_id": target_id,
                    "excerpt": record.get("excerpt") or "",
                    "heading": record.get("heading"),
                    "kind": record.get("kind"),
                }
            )
            continue
        count = counts.setdefault(place, {"open": 0, "total": 0})
        count["total"] += 1
        count["open"] += not resolved
    return counts, orphans


def doc_threads(db: Session, project_id: int, key: str) -> dict[str, int]:
    """`{open, total}` of every block thread on a document."""
    targets = list(
        db.scalars(
            select(Comment.target_id)
            .where(
                Comment.project_id == project_id,
                Comment.target_type == "block",
                in_doc(Comment.target_id, key),
                Comment.deleted_at.is_(None),
            )
            .distinct()
        )
    )
    status = states(db, [(project_id, "block", t) for t in targets])
    resolved = sum(
        1 for t in targets if (s := status.get((project_id, "block", t))) and s.status == "resolved"
    )
    return {"open": len(targets) - resolved, "total": len(targets)}


def _pending(db: Session, study: Study | None) -> int:
    if study is None:
        return 0
    return (
        db.scalar(
            select(func.count(Run.id)).where(
                Run.study_id == study.id, Run.deleted_at.is_(None), Run.status.in_(PARSING)
            )
        )
        or 0
    )


def document(
    db: Session,
    source: Source,
    data: dict[str, Any],
    reader: Reader,
    *,
    author: dict[str, Any],
    created_at: datetime,
    updated_at: datetime | None = None,
) -> dict[str, Any]:
    """`ReportDoc` for the reader, from the cached data: live refs, image URLs and block threads filled in."""
    blocks = [dict(b) for b in data["blocks"]]
    share_run = reader.caller.share.run_id if reader.caller.share is not None else None
    live_keys = [
        key
        for b in blocks
        for key in [*(s["ref"] for s in b["spans"] if s["kind"] == "ref"), *b["links"].values(), b["unfurl"]]
        if key and key.split(":", 1)[0] in LIVE_KINDS
    ]
    live = _live_refs(db, source.project_id, live_keys, reader)
    cached_refs = data.get("refs") or {}
    post_runs: dict[int, int] = {}
    if share_run is not None:
        samples = [r["sample"] for r in cached_refs.values() if r.get("kind") == "post"]
        if samples:
            post_runs = dict(db.execute(select(Sample.id, Sample.run_id).where(Sample.id.in_(samples))).all())
    shown = {k: r for k, r in cached_refs.items() if _visible_ref(r, share_run, post_runs)} | live
    files = _files(db, source.images) if source.images is not None else {}
    pending = _pending(db, source.study)
    counts, orphans = block_threads(db, source.project_id, source.key, blocks) if reader.threads else ({}, [])
    for block in blocks:
        block["spans"] = [
            s
            for s in block["spans"]
            if (s["kind"] == "ref" and s["ref"] in shown) or (s["kind"] == "number" and not pending)
        ]
        block["links"] = {href: key for href, key in block["links"].items() if key in shown}
        if block["unfurl"] is not None and block["unfurl"] not in shown:
            block["kind"], block["unfurl"] = "paragraph", None
        if pending:
            block["checks"] = []
        image = block.get("image")
        if image is not None:
            path, uploaded = image["path"], image.get("uploaded")
            kind_blob = files.get(path) if uploaded else None
            blob = kind_blob[1] if kind_blob is not None else None
            block["image"] = {
                "path": path,
                "url": _report_url(source.images, path) if blob is not None and source.images else None,
                "file_url": reader.file_url(source.images, path)
                if blob is not None and source.images
                else None,
                "width": blob.image_width if blob is not None else None,
                "height": blob.image_height if blob is not None else None,
                "alt": image.get("alt"),
            }
            if blob is None and block["kind"] == "figure":
                block["kind"], block["figure"] = "image", None
        if block.get("figure") is not None:
            block["figure"] = {**block["figure"], "image_url": (block["image"] or {}).get("file_url")}
        block["threads"] = counts.get(block["id"], {"open": 0, "total": 0})
    summary = (
        data["summary"]
        if not pending
        else {
            "numbers": {"checked": 0, "differ": 0},
            "quotes": {"checked": 0, "missing": 0},
            "figures": data["summary"]["figures"],
        }
    )
    run = source.run
    return {
        "key": source.key,
        "source": (
            {"page": source.page.id}
            if source.page is not None
            else {
                "run": {"slug": run.slug, "name": run.name},
                "path": source.key.split(":", 2)[2],
                # 12 characters, as the CLI prints: a full hash would let any uploader on the server read the
                # file through a run of their own (blobs are shared by hash), even after a share link ends.
                "sha256": source.sha256[:12],
                "size": source.size if source.size is not None else len(source.body().encode()),
            }
        ),
        "title": data.get("title"),
        "author": author,
        "created_at": created_at,
        "updated_at": updated_at,
        "final": data.get("final"),
        "question": data.get("question"),
        "facts": data.get("facts"),
        "blocks": blocks,
        "total_blocks": data["total_blocks"],
        "refs": shown,
        "summary": summary,
        "pending": pending,
        "orphans": orphans,
        "warnings": data.get("warnings") or [],
        "computed_at": data.get("computed_at") or created_at,
    }


def _report_url(run: Run, path: str) -> str:
    return f"/runs/{run.slug}/reports/{quote(path)}"


# --- authors ----------------------------------------------------------------------------------


def file_author(run: Run) -> dict[str, Any]:
    if run.study_role == "audit" and run.study_id is not None:
        return {"kind": "auditor"}
    return {"kind": "uploader", "login": run.uploader.login if run.uploader is not None else None}


def page_author(db: Session, page: Page) -> dict[str, Any]:
    if page.author_agent_id is not None and (agent := db.get(Agent, page.author_agent_id)) is not None:
        owner = db.get(User, agent.owner_id)
        return {
            "kind": "agent",
            "handle": agent.handle,
            "display_name": agent.display_name,
            "owner": owner.login if owner is not None else None,
        }
    user = db.get(User, page.author_id) if page.author_id is not None else None
    return {
        "kind": "user",
        "login": user.login if user is not None else None,
        "avatar_url": user.avatar_url if user is not None else None,
    }


def _author_name(author: dict[str, Any]) -> str:
    return str(author.get("display_name") or author.get("login") or "someone")


# --- shelves ----------------------------------------------------------------------------------


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def writeup_label(counts: dict[str, int] | None) -> str:
    """`by the auditor · {f} figures, {t} tables`, a part that is 0 left out; `… · text` when both are."""
    parts = [
        _plural(n, word)
        for n, word in (
            ((counts or {}).get("figures", 0), "figure"),
            ((counts or {}).get("tables", 0), "table"),
        )
        if n
    ]
    return f"by the auditor · {', '.join(parts)}" if parts else "by the auditor · text"


@dataclass
class _Light:
    """What a shelf reads of a document's cached data: its title and counts, and what says whether it is
    current (as `cached` asks)."""

    sha256: str
    study_version: str
    v: Any
    origin: Any
    title: Any
    counts: Any

    def fresh(self, sha256: str, version: str, origin: str | None) -> bool:
        return (
            self.sha256 == sha256
            and self.study_version == version
            and self.v == CACHE_VERSION
            and self.origin == origin
        )


def _light(db: Session, keys: Sequence[str]) -> dict[str, _Light]:
    """The title and counts of each document's cached row, in one query for all of them: never the rest of
    its data (a document of 5,000 blocks caches megabytes)."""
    if not keys:
        return {}
    data = ReportDoc.data
    rows = db.execute(
        select(
            ReportDoc.doc_key,
            ReportDoc.source_sha256,
            ReportDoc.study_version,
            data["v"],
            data["origin"],
            data["title"],
            data["counts"],
        ).where(ReportDoc.doc_key.in_(keys))
    ).all()
    return {key: _Light(*rest) for key, *rest in rows}


@dataclass
class _Item:
    order: tuple[Any, ...]
    build: Callable[[dict[str, _Light]], dict[str, Any]]
    """The item, from the light reads of the shelf's kept items."""
    key: str | None = None
    """The document whose title and counts `build` reads, if any."""


def _file_items(
    db: Session,
    store: BlobStore,
    run: Run,
    reader: Reader,
    origin: str | None,
    *,
    veiled: bool,
    study: Study | None,
    current: bool,
) -> list[_Item]:
    """The shelf items of one run's report files. `study` is set for an audit run of a study, `current` when
    it is the study's current audit run (its items open the study's Write-up tab where they can)."""
    files = {
        path: kb for path, kb in _files(db, run).items() if reaches_report_file(db, reader.caller, run, kb[0])
    }
    if not files:
        return []
    auditor = study is not None
    author = file_author(run)
    entries = _figure_entries(run) if auditor else {}
    writeup: dict[str, Any] | None = None
    embeds: dict[str, str] = {}
    version: list[str] = []

    def data_of(path: str, blob: Blob) -> dict[str, Any]:
        """The file's cached data; nothing of a file that is `Refused`, which is listed by its name alone."""
        try:
            return cached(db, file_source(db, store, run, path, blob), origin)
        except Refused:
            return {}

    def light_of(path: str, blob: Blob, key: str, light: dict[str, _Light]) -> dict[str, Any]:
        """The file's title from its current cached row, else from `data_of` (a missing or stale row, or a
        blob to scan again first)."""
        row = light.get(key)
        if row is not None and blob.scanned_at is not None:
            if not version:
                version.append(study_version(db, study))
            if row.fresh(blob.sha256, version[0], origin):
                return {"title": row.title, "counts": row.counts}
        return data_of(path, blob)

    if WRITEUP in files and files[WRITEUP][0] == "markdown":
        writeup = data_of(WRITEUP, files[WRITEUP][1])
        for block in writeup.get("blocks") or []:
            image = block.get("image")
            if block["part"] == "body" and image is not None and image.get("uploaded"):
                embeds.setdefault(image["path"], block["id"])
    embed_order = list(embeds)

    def build(path: str, kind: str, blob: Blob, key: str, light: dict[str, _Light]) -> dict[str, Any]:
        item: dict[str, Any] = {
            "kind": None,
            "title": None,
            "label": None,
            "run": run.slug,
            "path": path,
            "page_id": None,
            "url": _report_url(run, path),
            "file_url": None,
            "author": author,
            "size": None,
            "created_at": run.created_at,
            "updated_at": None,
            "counts": None,
            "figure": None,
            "image": None,
            "scripts": None,
            "threads": None,
            "veiled": veiled,
        }
        if kind == "markdown":
            is_writeup = auditor and path == WRITEUP
            data = writeup if path == WRITEUP and writeup is not None else light_of(path, blob, key, light)
            item["kind"] = "writeup" if is_writeup else "markdown"
            item["title"] = "Write-up" if is_writeup else (data.get("title") or path)
            if is_writeup:
                item["label"] = "by the auditor · text" if veiled else writeup_label(data.get("counts"))
                item["counts"] = data.get("counts")
                if current and study is not None:
                    item["url"] = f"/studies/{study.slug}?tab=writeup"
            else:
                item["label"] = "by the auditor · text" if auditor else "uploaded · text"
        elif kind == "image":
            twin = path in entries
            item["kind"] = "image"
            item["title"] = posixpath.basename(path)
            if auditor:
                item["label"] = "by the auditor · figure" if twin and not veiled else "by the auditor · image"
            else:
                item["label"] = "uploaded · image"
            item["figure"] = {"twin": twin}
            item["image"] = (
                {"width": blob.image_width, "height": blob.image_height}
                if blob.image_width is not None
                else None
            )
            if current and study is not None and path in embeds:
                item["url"] = f"/studies/{study.slug}?tab=writeup#b-{embeds[path]}"
        else:
            item["kind"] = "html"
            item["title"] = posixpath.basename(path)
            item["label"] = "uploaded · page"
            item["scripts"] = project_settings(run.project).reports.scripts
        item["size"] = blob.size
        item["file_url"] = reader.file_url(run, path)
        item["threads"] = doc_threads(db, run.project_id, key) if reader.threads else {"open": 0, "total": 0}
        if veiled:
            for name in ("file_url", "size", "counts", "figure", "image", "scripts", "threads"):
                item[name] = None
        return item

    items = []
    for path, (kind, blob) in files.items():
        key = doc_key(run, path, study if current else None)
        if kind == "markdown":
            order: tuple[Any, ...] = (0, path != WRITEUP, path)
        elif kind == "image":
            order = (1, 0, embed_order.index(path), path) if path in embeds else (1, 1, 0, path)
        else:
            order = (2, path != REPORT, path)
        light_key = key if kind == "markdown" and path != WRITEUP else None
        items.append(_Item(order, partial(build, path, kind, blob, key), light_key))
    return items


def _page_items(db: Session, pages: Sequence[Page], reader: Reader, origin: str | None) -> list[_Item]:
    versions: dict[int | None, str] = {}

    def counts_of(page: Page, light: dict[str, _Light]) -> Any:
        """The page's counts from its current cached row, else from `page_doc_data`."""
        row = light.get(page_key(page))
        if row is not None:
            if page.study_id not in versions:
                study = db.get(Study, page.study_id) if page.study_id is not None else None
                versions[page.study_id] = study_version(db, study)
            if row.fresh(_page_sha(page), versions[page.study_id], origin):
                return row.counts
        return page_doc_data(db, page, origin).get("counts")

    def build(page: Page, light: dict[str, _Light]) -> dict[str, Any]:
        veiled = veiled_study(db, reader.caller, page=page) is not None
        author = page_author(db, page)
        if reader.shared and "avatar_url" in author:
            author["avatar_url"] = None  # as the page route sends it to a share link
        item: dict[str, Any] = {
            "kind": "page",
            "title": page.title,
            "label": f"{_author_name(author)} · page",
            "run": None,
            "path": None,
            "page_id": page.id,
            "url": f"/pages/{page.id}",
            "file_url": None,
            "author": author,
            "size": None,
            "created_at": page.created_at,
            "updated_at": page.updated_at,
            "counts": None,
            "figure": None,
            "image": None,
            "scripts": None,
            "threads": None,
            "veiled": veiled,
        }
        if not veiled:
            item["counts"] = counts_of(page, light)
            item["threads"] = doc_threads(db, page.project_id, page_key(page))
        return item

    return [
        _Item((3, -page.updated_at.timestamp(), -page.id), partial(build, page), page_key(page))
        for page in pages
        if reaches_page(db, reader.caller, page)
    ]


def _live_pages(db: Session, *, run: Run | None = None, study: Study | None = None) -> list[Page]:
    where = Page.run_id == run.id if run is not None else Page.study_id == study.id  # type: ignore[union-attr]
    return list(db.scalars(select(Page).where(where, Page.deleted_at.is_(None))))


def _shelf(db: Session, items: list[_Item], limit: int) -> dict[str, Any]:
    """The first `limit` items in order, built only now: one light read for all of them, and no work for an
    item left out."""
    kept = sorted(items, key=lambda i: i.order)[:limit]
    light = _light(db, [i.key for i in kept if i.key is not None])
    return {"items": [i.build(light) for i in kept], "total": len(items)}


def run_shelf(
    db: Session, store: BlobStore, run: Run, reader: Reader, origin: str | None, limit: int = MAX_ITEMS
) -> dict[str, Any]:
    """ "Made by this run": the run's report files and its pages."""
    study, current = _audit_place(db, run)
    veiled = veiled_run_file(db, reader.caller, run, WRITEUP)
    items = _file_items(db, store, run, reader, origin, veiled=veiled, study=study, current=current)
    items += _page_items(db, _live_pages(db, run=run), reader, origin)
    return _shelf(db, items, limit)


def study_shelf(
    db: Session, store: BlobStore, study: Study, reader: Reader, origin: str | None, limit: int = MAX_ITEMS
) -> dict[str, Any]:
    """ "Made by this audit": the current audit run's report files and the study's pages."""
    audit = audit_of(db, study)
    items: list[_Item] = []
    if audit is not None:
        veiled = veiled_run_file(db, reader.caller, audit, WRITEUP)
        items = _file_items(db, store, audit, reader, origin, veiled=veiled, study=study, current=True)
    items += _page_items(db, _live_pages(db, study=study), reader, origin)
    return _shelf(db, items, limit)


def has_writeup(db: Session, study: Study) -> bool:
    """Whether the study's current audit run has a write-up (`writeup.md` at its root)."""
    audit = audit_of(db, study)
    if audit is None:
        return False
    found = db.get(RunFile, (audit.id, WRITEUP))
    return found is not None and found.kind == "markdown"


LEFT_OUT = (
    "{files} named by the audit's study files {verb} not in this audit run. An older cosmos CLI skipped .md and "
    "image files without saying so: upgrade it (uv tool upgrade cosmos-evals) and "
    "upload the audit run's folder again; the newest audit run becomes the study's."
)
"""The study's `writeup` warning: the documents the audit meant to send that did not arrive."""


def left_out(db: Session, run: Run) -> list[str]:
    """The files the audit run's `study/writeup.json` and `study/figures.json` name (the write-up, the images it
    embeds and the comparison figures) that the run does not hold, in that order."""
    meta = _writeup_meta(run)
    if meta is None and not _figure_entries(run):
        return []
    missing = set((meta or {}).get("missing") or [])
    named = [WRITEUP] if meta is not None else []
    named += [p for p in (meta or {}).get("embeds") or [] if p not in missing]
    named += list(_figure_entries(run))
    held = set(db.scalars(select(RunFile.path).where(RunFile.run_id == run.id)))
    return [p for p in dict.fromkeys(named) if p not in held]


def left_out_warning(db: Session, run: Run) -> str | None:
    """`LEFT_OUT` for the run's missing documents (at most three named), or None when nothing is missing."""
    paths = left_out(db, run)
    if not paths:
        return None
    files = ", ".join(paths[:3]) + (f" and {len(paths) - 3} more" if len(paths) > 3 else "")
    return LEFT_OUT.format(files=files, verb="is" if len(paths) == 1 else "are")


def shelf_count(db: Session, study: Study) -> int:
    """How many items the study's shelf has: the current audit run's report files and the study's live
    pages."""
    audit = audit_of(db, study)
    files = (
        db.scalar(select(func.count()).where(RunFile.run_id == audit.id, RunFile.kind.in_(REPORT_KINDS)))
        if audit is not None
        else 0
    )
    pages = db.scalar(select(func.count(Page.id)).where(Page.study_id == study.id, Page.deleted_at.is_(None)))
    return (files or 0) + (pages or 0)


# --- report views -----------------------------------------------------------------------------


def study_link(
    db: Session, store: BlobStore, run: Run, path: str, reader: Reader, origin: str | None
) -> dict[str, Any] | None:
    """`StudyLink` for a file of a study's audit run: `url` is the write-up route that replaces the run route,
    for the current audit run's write-up and the images it embeds."""
    study = _study_of_audit(db, run)
    if study is None:
        return None
    user_id = reader.caller.user.id if reader.caller.user is not None and not reader.shared else None
    url = None
    audit = audit_of(db, study)
    if audit is not None and audit.id == run.id:
        if path == WRITEUP:
            url = f"/studies/{study.slug}?tab=writeup"
        else:
            anchor = _embedded(db, store, run, path, origin)
            if anchor is not None:
                url = f"/studies/{study.slug}?tab=writeup#b-{anchor}"
    return {
        "slug": study.slug,
        "name": study.name,
        "seen": has_seen(db, user_id, study),
        "blind": blind_state(db, user_id, study),
        "url": url,
    }


def _embedded(db: Session, store: BlobStore, run: Run, path: str, origin: str | None) -> str | None:
    """The anchor of the write-up block that embeds the image at `path`, or None."""
    found = db.execute(
        select(RunFile.kind, Blob)
        .join(Blob, Blob.sha256 == RunFile.sha256)
        .where(RunFile.run_id == run.id, RunFile.path == WRITEUP)
    ).first()
    if found is None or found[0] != "markdown":
        return None
    try:
        data = cached(db, file_source(db, store, run, WRITEUP, found[1]), origin)
    except Refused:
        return None
    return next(
        (
            b["id"]
            for b in data["blocks"]
            if b["part"] == "body"
            and (b.get("image") or {}).get("path") == path
            and b["image"].get("uploaded")
        ),
        None,
    )


def report_view(
    db: Session,
    store: BlobStore,
    run: Run,
    path: str,
    kind: str,
    blob: Blob,
    reader: Reader,
    origin: str | None,
) -> dict[str, Any]:
    """`ReportView` of one report file the reader reaches; `{kind, study, veiled: true}` while it is veiled."""
    view_kind = VIEW_KINDS[kind]
    study = study_link(db, store, run, path, reader, origin)
    if veiled_run_file(db, reader.caller, run, path):
        return {"kind": view_kind, "study": study, "veiled": True}
    author = file_author(run)
    if kind == "markdown":
        source = file_source(db, store, run, path, blob)
        data = cached(db, source, origin)
        doc = document(db, source, data, reader, author=author, created_at=run.created_at)
        return {"kind": "markdown", "study": study, "veiled": False, "doc": doc}
    if kind == "report":
        return {
            "kind": "html",
            "study": study,
            "veiled": False,
            "path": path,
            "file_url": reader.file_url(run, path),
            "size": blob.size,
            "author": author,
            "created_at": run.created_at,
            "scripts": project_settings(run.project).reports.scripts,
        }
    audit_study, current = _audit_place(db, run)
    alt = posixpath.basename(path)
    key = doc_key(run, path, audit_study if current else None)
    image_source = f"![{alt}]({path})"
    [anchor] = anchors.anchors([("image", image_source)])
    entry = _figure_entries(run).get(path) if audit_study is not None else None
    twin = None
    if entry is not None:
        facts = Facts.load(db, audit_study)
        twin = {**figures.twin(entry, facts.twin_facts()), "image_url": reader.file_url(run, path)}
    counts, _ = (
        block_threads(
            db,
            run.project_id,
            key,
            [{"id": anchor, "kind": "image", "heading": None, "source": image_source}],
        )
        if reader.threads
        else ({}, [])
    )
    threads = counts.get(anchor, {"open": 0, "total": 0})
    block = {
        "id": anchor,
        "kind": "figure" if twin is not None else "image",
        "level": None,
        "part": "body",
        "source": image_source,
        "lines": [1, 1],
        "heading": None,
        "spans": [],
        "links": {},
        "checks": [],
        "image": {
            "path": path,
            "url": _report_url(run, path),
            "file_url": reader.file_url(run, path),
            "width": blob.image_width,
            "height": blob.image_height,
            "alt": alt,
        },
        "figure": twin,
        "unfurl": None,
        "threads": threads,
    }
    return {
        "kind": "image",
        "study": study,
        "veiled": False,
        "path": path,
        "file_url": reader.file_url(run, path),
        "type": f"image/{blob.image_type}" if blob.image_type else None,
        "width": blob.image_width,
        "height": blob.image_height,
        "size": blob.size,
        "author": author,
        "created_at": run.created_at,
        "alt": alt,
        "twin": twin,
        "block": block,
        "threads": threads,
    }


def writeup_doc(
    db: Session, store: BlobStore, study: Study, audit: Run, blob: Blob, reader: Reader, origin: str | None
) -> dict[str, Any]:
    """`ReportDoc` of the study's write-up (the current audit run's `writeup.md`)."""
    source = file_source(db, store, audit, WRITEUP, blob)
    data = cached(db, source, origin)
    return document(db, source, data, reader, author={"kind": "auditor"}, created_at=audit.created_at)


# --- the worker -------------------------------------------------------------------------------


def recompute_study(db: Session, store: BlobStore, study_id: int, origin: str | None) -> None:
    """Compute the study's documents again after one of its runs became ready (the worker, after the parse
    commits): the current audit run's Markdown files and the study's pages. A failure is logged and leaves the
    cache stale; it never fails the run."""
    try:
        study = db.get(Study, study_id)
        if study is None:
            return
        audit = audit_of(db, study)
        if audit is not None:
            for path, (kind, blob) in _files(db, audit).items():
                if kind == "markdown":
                    try:
                        cached(db, file_source(db, store, audit, path, blob), origin)
                    except Refused:
                        continue  # not read, and not a failure of the others
        for page in _live_pages(db, study=study):
            page_doc_data(db, page, origin)
    except Exception:
        db.rollback()
        log.exception("computing the documents of study %s failed", study_id)
