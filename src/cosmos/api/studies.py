"""L2 studies (docs/SPEC.md "v2: L2 studies"): a project's studies, one study's page, its claims, people's
answers to them and the reviewers' accuracy (spec 12 §12.1 and §12.2).

The member routes apply the veil (spec 17 §4.1): while a member reviews a study blind (from `POST
.../blind` until `studies.has_seen`), its claims they have not answered, its conclusions and review and the
reviewers' accuracy are left out; a member who never started sees them all. Share links and MCP tools
call `claims_json` and `detail_json` without `veil`."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from cosmos.api.deps import CallerDep, DbSession
from cosmos.api.home import list_fields
from cosmos.claims import accuracy, answers_of, claim_json, recounts_of, study_claims
from cosmos.models import Claim, ClaimReview, Project, Run, Study
from cosmos.projects import Caller
from cosmos.studies import (
    answered_idx,
    blind_of,
    blind_state,
    blind_states,
    has_seen,
    judge_audits,
    note_seen,
    record_reveal,
    reveal_of,
    start_blind,
    study_detail,
    study_runs,
    study_summary,
)

router = APIRouter(tags=["studies"])

MAX_MS = 24 * 60 * 60 * 1000
"""The longest time to answer kept (a day): longer is stored as a day."""
MAX_IDX = 2**31 - 1
"""The largest `claims.idx`: a number beyond it names no claim."""
Blind = Annotated[
    bool, Query(description="Leave out what a blind review hides on claims the caller has not answered.")
]


def get_study(db: Session, slug: str, caller: Caller) -> Study:
    """A study in a project the caller can open (404 otherwise, as for an unknown slug). A share link of a whole
    run reaches that run's study, read-only; a sample, branch or range link sees only its own target."""
    if "\x00" in slug:  # names no study, and a Postgres text value cannot hold it
        raise HTTPException(404, "study not found")
    study = db.scalar(select(Study).where(Study.slug == slug).options(joinedload(Study.project)))
    if study is None or study.project.deleted_at is not None:
        raise HTTPException(404, "study not found")
    if caller.share is not None:
        if caller.share.sample_id is not None:  # a sample, branch or range link: not the run's study
            raise HTTPException(404, "study not found")
        shared = db.get(Run, caller.share.run_id)
        if shared is None or shared.study_id != study.id:
            raise HTTPException(404, "study not found")
    elif not caller.can(study.project_id):
        raise HTTPException(404, "study not found")
    return study


def _user_id(caller: Caller) -> int | None:
    return caller.user.id if caller.user is not None and caller.share is None else None


def claims_json(db: Session, study: Study, caller: Caller, *, blind: bool, veil: bool = False) -> list[dict]:
    """The study's claims as the caller may see them; a share link sees no one's answers. With `blind` or
    `veil`, each claim the caller has not answered is veiled."""
    claims = study_claims(db, study)
    answers = [] if caller.share is not None else answers_of(db, [c.id for c in claims])
    hide = (blind or veil) and caller.share is None
    out = [claim_json(c, answers, _user_id(caller), blind=hide) for c in claims]
    if caller.share is not None:
        for item in out:
            item.pop("people", None)
    return out


def unanswered(db: Session, study: Study, caller: Caller) -> int:
    """How many of the study's claims the caller has not answered (all of them for a share link)."""
    claims = study_claims(db, study)
    user = _user_id(caller)
    if user is None:
        return len(claims)
    answered = set(
        db.scalars(
            select(ClaimReview.claim_id).where(
                ClaimReview.claim_id.in_([c.id for c in claims]), ClaimReview.user_id == user
            )
        )
    )
    return sum(1 for c in claims if c.id not in answered)


@router.get("/api/projects/{slug}/studies")
def list_studies(slug: str, caller: CallerDep, db: DbSession) -> dict:
    opened = caller.find(slug)
    if opened is None:
        raise HTTPException(404, "project not found")
    project: Project = opened.project
    studies = db.scalars(
        select(Study)
        .where(Study.project_id == project.id)
        .options(joinedload(Study.project))
        .order_by(Study.created_at.desc(), Study.id.desc())
    ).all()
    assert caller.user is not None  # share links never open a project by slug
    states = blind_states(db, caller.user.id, [study.id for study in studies])
    items = []
    for study in studies:
        runs = study_runs(db, study, caller.shown_runs())
        items.append(
            {
                **study_summary(db, study, runs),
                **list_fields(db, caller.user.id, study, runs),
                "seen": states[study.id] != "open",
                "blind": states[study.id],
            }
        )
    return {"items": items}


def detail_json(
    db: Session, study: Study, caller: Caller, *, blind: bool, veil: bool = False, state: str | None = None
) -> dict:
    """`StudyDetail` with the caller's own fields: `claims_answered`, `seen`, `blind`, `revealed_at` and, for
    members, `judge_audits`. With `veil` the conclusions and review are left out; `state` is the caller's
    `blind_state` when the route has it already."""
    blind = blind and caller.share is None
    user = _user_id(caller)
    if state is None:
        state = blind_state(db, user, study)
    shown = caller.shown_runs()
    detail = study_detail(
        db,
        study,
        blind=blind,
        unanswered=unanswered(db, study, caller) if blind else 0,
        veil=veil and caller.share is None,
        shown=shown,
    )
    reveal = reveal_of(db, user, study)
    return {
        **detail,
        "claims_answered": len(answered_idx(db, user, study)) if user is not None else 0,
        "seen": state != "open",
        "blind": state,
        "revealed_at": reveal.revealed_at if reveal is not None else None,
        "judge_audits": judge_audits(db, study_runs(db, study, shown)) if caller.share is None else [],
    }


@router.get("/api/studies/{slug}")
def get_study_detail(slug: str, caller: CallerDep, db: DbSession, blind: Blind = False) -> dict:
    study = get_study(db, slug, caller)
    # `seen` is `blind` not open (has_seen); note_seen records a reveal only where the state is closed already
    state = blind_state(db, _user_id(caller), study)
    seen = state != "open"
    if seen and note_seen(db, _user_id(caller), study):
        db.commit()
    return detail_json(db, study, caller, blind=blind, veil=not seen, state=state)


@router.get("/api/studies/{slug}/claims")
def list_claims(slug: str, caller: CallerDep, db: DbSession, blind: Blind = False) -> dict:
    """The study's claims, by index: each with L2's verdict, cosmos's recount, its citations resolved and
    people's answers; those the caller has not answered are veiled while they review the study blind."""
    study = get_study(db, slug, caller)
    state = blind_state(db, _user_id(caller), study)
    seen = state != "open"
    return {
        "items": claims_json(db, study, caller, blind=blind, veil=not seen),
        "seen": seen,
        "blind": state,
    }


@router.post("/api/studies/{slug}/blind")
def post_blind(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """Start the caller's blind review of the study: its conclusions are veiled for them until they have
    answered every claim or pressed a reveal. A second call, a call after a reveal or after every claim is
    answered, and a call on a study without claims write nothing."""
    study = get_study(db, slug, caller)
    if caller.user is None or caller.share is not None:
        raise HTTPException(404, "study not found")
    if start_blind(db, caller.user.id, study):
        db.commit()
    state = blind_state(db, caller.user.id, study)
    return {"seen": state != "open", "blind": state}


@router.post("/api/studies/{slug}/reveal")
def post_reveal(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """Record that the caller chose to see the study's conclusions, while they review it blind. A second call
    keeps the first reveal; with no blind review started it writes nothing."""
    study = get_study(db, slug, caller)
    if caller.user is None or caller.share is not None:
        raise HTTPException(404, "study not found")
    # once started, a reveal closes blind review: the state is closed after it, and none without a start
    started = blind_of(db, caller.user.id, study) is not None
    if started:
        record_reveal(db, caller.user.id, study, "chose")
        db.commit()
    reveal = reveal_of(db, caller.user.id, study)
    return {
        "seen": True,
        "blind": "closed" if started else "none",
        "revealed_at": reveal.revealed_at if reveal is not None else None,
        "via": reveal.via if reveal is not None else None,
    }


class ReviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    judgement: Literal["supported", "not_supported", "cant_tell"]
    blind: bool = False
    ms_to_answer: int | None = Field(default=None, ge=0)
    revision_of: int | None = None


@router.post("/api/studies/{slug}/claims/{idx}/reviews")
def post_review(slug: str, idx: int, body: ReviewBody, caller: CallerDep, db: DbSession) -> dict:
    """Record the caller's answer to a claim. Answering again adds a row whose `revision_of` is the
    caller's first answer, which is kept. The answer is stored blind only when the caller asked so, was
    reviewing the study blind (`has_seen` false) and had not answered the claim before; the answer that
    completes every claim records a reveal (`answered`) when they started blind review, and nothing for a
    member who never did. Returns the claim, as the caller now sees it."""
    study = get_study(db, slug, caller)
    if caller.user is None or caller.share is not None:
        raise HTTPException(404, "study not found")
    if abs(idx) > MAX_IDX:
        raise HTTPException(404, "claim not found")
    # One answer at a time per member and study, so the one that completes every claim sees the others.
    db.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"study_answers {study.id} {caller.user.id}")))
    )
    seen = has_seen(db, caller.user.id, study)
    claim = db.scalar(select(Claim).where(Claim.study_id == study.id, Claim.idx == idx).with_for_update())
    if claim is None:
        raise HTTPException(404, "claim not found")
    first = db.scalar(
        select(ClaimReview.id)
        .where(ClaimReview.claim_id == claim.id, ClaimReview.user_id == caller.user.id)
        .order_by(ClaimReview.id)
        .limit(1)
    )
    if body.revision_of is not None and body.revision_of != first:
        raise HTTPException(422, "revision_of must be your first answer to this claim")
    db.add(
        ClaimReview(
            claim_id=claim.id,
            user_id=caller.user.id,
            judgement=body.judgement,
            blind=body.blind and not seen and first is None,
            ms_to_answer=min(body.ms_to_answer, MAX_MS) if body.ms_to_answer is not None else None,
            revision_of=first,
        )
    )
    db.flush()
    started = blind_of(db, caller.user.id, study) is not None
    if started and {c.idx for c in study_claims(db, study)} <= answered_idx(db, caller.user.id, study):
        record_reveal(db, caller.user.id, study, "answered")  # kept if the caller revealed earlier
    db.commit()
    return claim_json(claim, answers_of(db, [claim.id]), caller.user.id, blind=False)


@router.get("/api/studies/{slug}/accuracy")
def get_accuracy(slug: str, caller: CallerDep, db: DbSession) -> dict | None:
    """q0, q1 and the median time per claim from blind answers on recounted claims; null until there is a
    blind answer on a claim L2 got wrong, and null while the caller reviews the study blind."""
    study = get_study(db, slug, caller)
    if caller.share is not None or not has_seen(db, _user_id(caller), study):
        return None
    claims = study_claims(db, study)
    return accuracy(recounts_of(claims), answers_of(db, [c.id for c in claims]))
