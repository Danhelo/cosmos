"""Blind review of a study (spec 17 §4.3): the caller's queue of unanswered claims with the evidence each one
rests on, and the run frame's reads of an experiment sample.

`GET /api/studies/{slug}/review` is built from an allowlist: nothing of a claim row is copied without being
named here, so it never carries the auditor's verdict, the recount's outcome or anyone's answer, whether or
not the caller has seen the study. Every `url` in it is written here and opens the run frame
(`/studies/{slug}/review/samples/{id}`); calls and Results cells have none.

The frame's reads answer only for a sample of one of the study's ready experiment runs: the audit run's
sample (the auditor's transcript holds its draft claims and conclusions) and any other sample are 404. They
are for signed-in members; a share link gets 404 everywhere here.

The claims and the posts they cite are uploaded, so what one queue reads is bounded: `MAX_CARDS` quote cards,
`MAX_SEARCHED` characters searched for quoted words, and of each post a card shows only its first
`MAX_CONTENT` characters unless it is searched.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Annotated, Any
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import quotes
from cosmos.api import samples as sample_routes
from cosmos.api.deps import BlobStoreDep, CallerDep, DbSession, SettingsDep
from cosmos.api.samples import MAX_MESSAGES, Kind, restore_messages
from cosmos.api.studies import get_study
from cosmos.claims import MAX_EARLIER, MAX_POST, MAX_QUOTE, RECOUNTED, hit, shown_value, study_claims
from cosmos.config import Settings
from cosmos.models import Claim, ClaimReview, Message, Run, Sample, Study
from cosmos.projects import Caller
from cosmos.storage import BlobStore
from cosmos.studies import blind_state, has_seen, study_runs

router = APIRouter(tags=["studies"])

MAX_CONTENT = 4000
"""The most UTF-16 code units of a post's text sent; a longer post is a window around its first mark."""
CONTEXT_BEFORE = 2
CONTEXT_AFTER = 1
MAX_CARDS = 200
"""The most cited posts one queue reads for quote cards. An uploaded claims.json decides how many it cites, so
the ones after that get no card and stay in their claim's citations."""
MAX_SEARCHED = 4_000_000
"""The most characters one queue searches for quoted words (`Reader.searched`); a card that would pass it is
not built. A post over `MAX_POST` characters is not searched at all: it is sent by its start, with no marks."""
FIELDS = ("a", "b", "target", "direction", "variant", "k", "n")
BASIS = ("call", "scorer", "field", "rounds")
POST_REF = ("variant", "epoch", "post", "quote")


def _member(db: Session, slug: str, caller: Caller) -> tuple[Study, int]:
    """The study and the signed-in member's id: a share link reaches no blind review (404)."""
    study = get_study(db, slug, caller)
    if caller.user is None or caller.share is not None:
        raise HTTPException(404, "study not found")
    return study, caller.user.id


@dataclass(frozen=True)
class Opened:
    """What blind review opens: the study's ready experiment runs, by id, and their samples' ids."""

    runs: dict[int, Run]
    samples: set[int]

    def post(self, sample: Any, branch: Any, seq: Any) -> bool:
        """Whether a stored post names a sample the frame opens, a branch and a seq (posts resolved before
        spec 17 have no branch or seq)."""
        return _whole(sample) and sample in self.samples and isinstance(branch, str) and _whole(seq)


def _experiments(db: Session, study: Study) -> dict[int, Run]:
    """The study's ready experiment runs, by id."""
    return {r.id: r for r in study_runs(db, study) if r.study_role != "audit" and r.status == "ready"}


def _opened(db: Session, study: Study) -> Opened:
    runs = _experiments(db, study)
    ids = set(db.scalars(select(Sample.id).where(Sample.run_id.in_(runs)))) if runs else set()
    return Opened(runs, ids)


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _scalar(value: Any) -> Any:
    """A stored value kept only when it is plain (text, a number, a boolean or null)."""
    return value if value is None or isinstance(value, str | int | float | bool) else None


def frame_url(slug: str, sample: int, idx: int, branch: str, seq: int) -> str:
    query = urlencode({"claim": idx, "branch": branch, "kind": "channel"})
    return f"/studies/{slug}/review/samples/{sample}?{query}#msg-{seq}"


# --- text windows -----------------------------------------------------------------------------


def window(content: str, marks: list[tuple[int, int]], limit: int = MAX_CONTENT) -> dict[str, Any]:
    """`{content, cut, marks}`: at most `limit` UTF-16 code units of content, around the first mark (or from
    the start), `cut` saying whether text was left out before and after, and the marks moved into it."""
    units = content.encode("utf-16-le")
    total = len(units) // 2
    if total <= limit:
        return {"content": content, "cut": [False, False], "marks": [list(m) for m in marks]}
    start = 0
    if marks:
        middle = (marks[0][0] + marks[0][1]) // 2
        start = max(0, min(total - limit, middle - limit // 2))
        start = min(start, marks[0][0])  # the first mark starts inside the window
    end = start + limit

    def unit(i: int) -> int:
        return int.from_bytes(units[2 * i : 2 * i + 2], "little")

    if start > 0 and 0xDC00 <= unit(start) <= 0xDFFF:  # never half a surrogate pair
        start += 1
    if end < total and 0xD800 <= unit(end - 1) <= 0xDBFF:
        end -= 1
    shown = units[2 * start : 2 * end].decode("utf-16-le")
    moved = [[max(s, start) - start, min(e, end) - start] for s, e in marks if s < end and e > start]
    return {"content": shown, "cut": [start > 0, end < total], "marks": moved}


# --- the queue --------------------------------------------------------------------------------


@router.get("/api/studies/{slug}/review")
def get_review(
    slug: str, caller: CallerDep, db: DbSession, store: BlobStoreDep, settings: SettingsDep
) -> dict:
    """`ReviewQueue`: the caller's unanswered claims, by idx, each with its evidence and nothing the auditor
    or anyone concluded."""
    study, user_id = _member(db, slug, caller)
    claims = study_claims(db, study)
    firsts = db.execute(
        select(Claim.idx, ClaimReview.id)
        .join(ClaimReview, ClaimReview.claim_id == Claim.id)
        .where(Claim.study_id == study.id, ClaimReview.user_id == user_id)
        .order_by(ClaimReview.id)
    ).all()
    answered = list(dict.fromkeys(row.idx for row in firsts))
    runs = _opened(db, study)
    reader = Reader(db, store, settings)
    done = set(answered)
    return {
        "study": {"slug": study.slug, "name": study.name, "project": study.project.slug},
        "total": len(claims),
        "answered": answered,
        "seen": has_seen(db, user_id, study),
        "blind": blind_state(db, user_id, study),
        "claims": [review_claim(reader, study, c, runs) for c in claims if c.idx not in done],
    }


@dataclass
class Reader:
    """What the evidence reads posts with, and how much one queue has read: a compacted sample's messages are
    restored first, as the sample page restores them, once for each sample."""

    db: Session
    store: BlobStore
    settings: Settings
    cards: int = 0
    """The cited posts read for cards so far, of `MAX_CARDS`."""
    searched: int = 0
    """The characters searched for quoted words so far, of `MAX_SEARCHED`."""
    restored: set[int] = field(default_factory=set)

    def restore(self, sample: Sample) -> None:
        if sample.id not in self.restored:
            self.restored.add(sample.id)
            restore_messages(self.db, self.store, self.settings, sample, required=False)


def review_claim(reader: Reader, study: Study, claim: Claim, runs: Opened) -> dict[str, Any]:
    """`ReviewClaim`."""
    stored = claim.fields if isinstance(claim.fields, dict) else {}
    fields = {key: _scalar(stored[key]) for key in FIELDS if key in stored}
    if isinstance(stored.get("basis"), dict):
        fields["basis"] = {key: _scalar(stored["basis"][key]) for key in BASIS if key in stored["basis"]}
    citations = [
        review_citation(study, claim, c, runs) for c in (claim.citations or []) if isinstance(c, dict)
    ]
    return {
        "idx": claim.idx,
        "kind": claim.kind,
        "text": claim.text,
        "fields": fields,
        "citations": citations,
        "evidence": evidence(reader, study, claim, runs),
    }


def review_citation(study: Study, claim: Claim, cited: dict[str, Any], runs: Opened) -> dict[str, Any]:
    """`ReviewCitation`: the reference (a call or a post's keys only), its text, what it resolved to and, when
    it did not resolve, why."""
    ref = cited.get("ref")
    if isinstance(ref, dict) and "call" in ref:
        ref_out: dict[str, Any] | None = {"call": _scalar(ref["call"])}
    elif isinstance(ref, dict) and "post" in ref:
        ref_out = {key: _scalar(ref[key]) for key in POST_REF if key in ref}
    else:
        ref_out = None
    out: dict[str, Any] = {
        "ref": ref_out,
        "text": _scalar(cited.get("text")),
        "resolved": _target(study, claim, cited.get("resolved"), runs),
    }
    if isinstance(cited.get("reason"), str):
        out["reason"] = cited["reason"]
    return out


def _target(study: Study, claim: Claim, resolved: Any, runs: Opened) -> dict[str, Any] | None:
    """`ReviewTarget`: a post (with the frame's url when its sample is in the study's ready experiment runs),
    a call, or a scores call's cells (each variant's k of n, no url and no run)."""
    if not isinstance(resolved, dict) or resolved.get("kind") not in ("post", "call", "cells"):
        return None
    out: dict[str, Any] = {"kind": resolved["kind"], "label": _scalar(resolved.get("label"))}
    if resolved["kind"] == "post":
        out["author"] = _scalar(resolved.get("author"))
        sample, branch, seq = resolved.get("sample"), resolved.get("branch"), resolved.get("seq")
        if runs.post(sample, branch, seq):
            out["url"] = frame_url(study.slug, sample, claim.idx, branch, seq)
        if isinstance(resolved.get("quote_found"), bool):
            out["quote_found"] = resolved["quote_found"]
    elif resolved["kind"] == "cells":
        out["cells"] = [
            {"variant": _scalar(c.get("variant")), "k": _scalar(c.get("k")), "n": _scalar(c.get("n"))}
            for c in resolved.get("cells") or []
            if isinstance(c, dict)
        ]
    return out


# --- evidence ---------------------------------------------------------------------------------


def evidence(reader: Reader, study: Study, claim: Claim, runs: Opened) -> dict[str, Any]:
    """`RunsEvidence` for a count claim whose stored recount has a measure and each side's runs; `QuoteEvidence`
    for an existence claim with a checked quote in a resolved post; otherwise `{shape: "citations"}`."""
    recount = claim.recount if isinstance(claim.recount, dict) else None
    if claim.kind in RECOUNTED and recount is not None and recount.get("measure"):
        found = runs_evidence(claim, recount, runs)
        if found is not None:
            return found
    if claim.kind == "existence":
        posts = quote_posts(reader, study, claim, runs)
        if posts:
            return {"shape": "quote", "posts": posts}
    return {"shape": "citations"}


def side_count_as(recount: dict[str, Any], variant: str) -> str:
    """The answer a side's samples count as: `recount.count_as`, or that side's part of it when the two sides
    differ (`<a>: <answer>; <b>: <answer>`, `cosmos.claims.recount`)."""
    count_as = recount.get("count_as") if isinstance(recount.get("count_as"), str) else ""
    a, b = (recount.get(s, {}).get("variant") if isinstance(recount.get(s), dict) else None for s in "ab")
    if isinstance(a, str) and isinstance(b, str) and count_as.startswith(f"{a}: ") and f"; {b}: " in count_as:
        first, second = count_as[len(a) + 2 :].split(f"; {b}: ", 1)
        return first if variant == a else second if variant == b else count_as
    return count_as


def runs_evidence(claim: Claim, recount: dict[str, Any], runs: Opened) -> dict[str, Any] | None:
    """`RunsEvidence`: one side for a rate, two for a comparison, each with its stored runs in the study's
    ready experiment runs; None when a side has no stored runs (a recount refreshed before spec 17)."""
    fields = claim.fields if isinstance(claim.fields, dict) else {}
    if claim.kind == "rate":
        sides = [recount]
        variants = [recount.get("variant") or fields.get("variant")]
    else:
        sides = [recount.get("a"), recount.get("b")]
        variants = [s.get("variant") if isinstance(s, dict) else None for s in sides]
    if not all(isinstance(s, dict) and isinstance(s.get("runs"), list) for s in sides):
        return None
    names = {r.slug: r.name for r in runs.runs.values()}
    out = []
    for side, variant in zip(sides, variants, strict=True):
        assert isinstance(side, dict)
        out.append(
            {
                "variant": _scalar(variant),
                "count_as": side_count_as(recount, variant) if isinstance(variant, str) else "",
                "runs": [
                    {
                        "sample": r["sample"],
                        "run": {"slug": r["run"], "name": names[r["run"]]},
                        "epoch": _scalar(r.get("epoch")),
                        "value": shown_value(r.get("value")),
                        "hit": r.get("hit") if isinstance(r.get("hit"), bool) else None,
                    }
                    for r in side["runs"]
                    if isinstance(r, dict)
                    and _whole(r.get("sample"))
                    and isinstance(r.get("run"), str)
                    and r["run"] in names
                ],
            }
        )
    return {
        "shape": "runs",
        "measure": _scalar(recount.get("measure")),
        "target": _scalar(fields.get("target")),
        "sides": out,
    }


def quote_posts(reader: Reader, study: Study, claim: Claim, runs: Opened) -> list[dict[str, Any]]:
    """One card per cited post whose quote was checked (`quote_found` stored), in a sample the frame opens,
    while the queue has cards and characters left to read (`MAX_CARDS`, `MAX_SEARCHED`)."""
    out = []
    for i, cited in enumerate(claim.citations or []):
        if not isinstance(cited, dict):
            continue
        ref, resolved = cited.get("ref"), cited.get("resolved")
        if not isinstance(ref, dict) or not isinstance(resolved, dict) or resolved.get("kind") != "post":
            continue
        if not isinstance(resolved.get("quote_found"), bool) or not isinstance(ref.get("quote"), str):
            continue
        sample_id, branch, seq = resolved.get("sample"), resolved.get("branch"), resolved.get("seq")
        if not runs.post(sample_id, branch, seq) or len(ref["quote"]) > MAX_QUOTE:
            continue
        if reader.cards >= MAX_CARDS:
            break
        reader.cards += 1
        card = _quote_card(reader, study, claim, i, ref, resolved, runs)
        if card is not None:
            out.append(card)
    return out


def _quote_card(
    reader: Reader,
    study: Study,
    claim: Claim,
    citation: int,
    ref: dict[str, Any],
    resolved: dict[str, Any],
    runs: Opened,
) -> dict[str, Any] | None:
    """The card of one cited post: the post, its neighbours on the branch and the stored earlier posts. Only
    these rows are read, each by its first `MAX_CONTENT` characters; the cited post and the earlier ones are
    then read whole to be searched, unless one is over `MAX_POST`. None when the post is gone, or when
    searching would take the queue past `MAX_SEARCHED`."""
    db = reader.db
    sample = db.get(Sample, resolved["sample"])
    if sample is None or sample.run_id not in runs.runs:
        return None
    reader.restore(sample)
    branch, seq, quote = resolved["branch"], resolved["seq"], ref["quote"]
    rows = select(
        Message.id,
        Message.seq,
        Message.sequence,
        Message.author,
        Message.channel,
        func.left(Message.content, MAX_CONTENT).label("start"),
        func.length(Message.content).label("size"),
    ).where(Message.sample_fk == sample.id, Message.branch_key == branch, Message.kind == "channel")
    message = db.execute(rows.where(Message.seq == seq).order_by(Message.id).limit(1)).first()
    if message is None:
        return None
    before = db.execute(
        rows.where(Message.seq < seq).order_by(Message.seq.desc(), Message.id.desc()).limit(CONTEXT_BEFORE)
    ).all()
    after = db.execute(
        rows.where(Message.seq > seq).order_by(Message.seq, Message.id).limit(CONTEXT_AFTER)
    ).all()
    seqs = [e.get("seq") for e in resolved.get("earlier") or [] if isinstance(e, dict)]
    seqs = [s for s in seqs if _whole(s)][:MAX_EARLIER]
    earlier = []
    if seqs:
        by_seq = {m.seq: m for m in db.execute(rows.where(Message.seq.in_(seqs)))}
        earlier = [by_seq[s] for s in seqs if s in by_seq]
    searched = [m for m in (message, *earlier) if m.size <= MAX_POST]
    cost = sum(m.size + len(quote) for m in searched)
    if reader.searched + cost > MAX_SEARCHED:
        return None
    reader.searched += cost
    ids = [m.id for m in searched]
    whole = (
        dict(db.execute(select(Message.id, Message.content).where(Message.id.in_(ids))).all()) if ids else {}
    )

    def post(m: Any, marked: bool) -> dict[str, Any]:
        if marked and m.id in whole:
            shown = window(whole[m.id], quotes.find(whole[m.id], quote) or [])
        else:
            shown = window(m.start, [])
            shown["cut"][1] = shown["cut"][1] or m.size > len(m.start)
        return {
            "seq": m.seq,
            "post": m.sequence,
            "author": m.author or None,
            "channel": m.channel,
            **shown,
            "url": frame_url(study.slug, sample.id, claim.idx, branch, m.seq),
        }

    run = runs.runs[sample.run_id]
    cited = post(message, True)
    return {
        "citation": citation,
        "sample": sample.id,
        "run": {"slug": run.slug, "name": run.name},
        "variant": _scalar(ref.get("variant")),
        "epoch": sample.epoch,
        "branch": branch,
        "seq": seq,
        "post": message.sequence,
        "author": message.author or None,
        "channel": message.channel,
        "quote": quote,
        "quote_found": resolved["quote_found"],
        "marks": cited["marks"],
        "content": cited["content"],
        "cut": cited["cut"],
        "context": [post(m, False) for m in (*reversed(before), *after)],
        "earlier": [post(m, True) for m in earlier],
    }


# --- the run frame ----------------------------------------------------------------------------


def _frame_sample(db: Session, slug: str, sample_id: int, caller: Caller) -> tuple[Study, Sample]:
    """A sample of one of the study's ready experiment runs (404 for the audit run's sample, a sample of
    another run and an unknown id)."""
    study, _user = _member(db, slug, caller)
    sample = db.get(Sample, sample_id)
    if sample is None or sample.run_id not in _experiments(db, study):
        raise HTTPException(404, "sample not found")
    return study, sample


@router.get("/api/studies/{slug}/review/samples/{sample_id}")
def frame_sample(
    slug: str,
    sample_id: int,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    claim: int | None = None,
) -> dict:
    """`{sample, facts}`: the sample as `GET /api/samples/{id}` gives it, with no tags, and the facts the
    frame's line shows; with `claim`, that claim's measure and target for this sample."""
    study, sample = _frame_sample(db, slug, sample_id, caller)
    detail = sample_routes.sample_detail(sample.id, caller, db, store, settings)
    run = db.get(Run, sample.run_id)
    assert run is not None
    variant = (sample.facets or {}).get("l2.variant_id")
    found = None
    if claim is not None:
        found = db.scalar(select(Claim).where(Claim.study_id == study.id, Claim.idx == claim))
    return {
        "sample": {**detail, "tags": []},
        "facts": {
            "variant": variant if isinstance(variant, str) else None,
            "epoch": sample.epoch,
            "run": {"slug": run.slug, "name": run.name},
            "value": _value(found, sample, variant) if found is not None else None,
        },
    }


def _value(claim: Claim, sample: Sample, variant: Any) -> dict[str, Any] | None:
    """`{measure, target, value, hit}` of the claim's recount measure and target for one sample; None when
    the claim has no measure or target."""
    recount = claim.recount if isinstance(claim.recount, dict) else {}
    measure = recount.get("measure")
    target = (claim.fields or {}).get("target") if isinstance(claim.fields, dict) else None
    if not isinstance(measure, str) or not isinstance(target, str):
        return None
    values = (sample.agent_values or {}).get(target)
    value = values.get(measure) if isinstance(values, dict) else None
    count_as = side_count_as(recount, variant) if isinstance(variant, str) else recount.get("count_as") or ""
    return {
        "measure": measure,
        "target": target,
        "value": shown_value(value),
        "hit": hit(measure, count_as, value),
    }


@router.get("/api/studies/{slug}/review/samples/{sample_id}/branches/{key}/messages")
def frame_messages(
    slug: str,
    sample_id: int,
    key: str,
    caller: CallerDep,
    db: DbSession,
    store: BlobStoreDep,
    settings: SettingsDep,
    kind: Kind | None = None,
    agent: str | None = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=MAX_MESSAGES)] = 500,
) -> dict:
    """A branch's messages, as `/api/samples/{id}/branches/{key}/messages` gives them."""
    _study, sample = _frame_sample(db, slug, sample_id, caller)
    return sample_routes.branch_messages(
        sample.id, key, caller, db, store, settings, kind, agent, offset, limit
    )


@router.get("/api/studies/{slug}/review/samples/{sample_id}/branches/{key}/events")
def frame_events(
    slug: str, sample_id: int, key: str, caller: CallerDep, db: DbSession, include_replayed: bool = False
) -> dict:
    """A branch's auditor events, as `/api/samples/{id}/branches/{key}/events` gives them."""
    _study, sample = _frame_sample(db, slug, sample_id, caller)
    return sample_routes.branch_events(sample.id, key, caller, db, include_replayed)
