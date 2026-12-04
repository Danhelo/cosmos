"""A project's Home, the shell around it and the palette's search (docs/specs/14 §4.2): `POST .../visit` records
when a person was last here, `GET .../home` is what Home shows, `GET .../shell` the sidebar's counts, agents
and pinned runs, and `GET .../find` the palette's names and titles.

Every endpoint opens the project through `caller.project(slug)`: a project the caller is not in, a token bound
to another project and a share link get 404. Nothing here carries a claim outcome, a verdict, a recount or
another person's answers; the findings of a study's audit run stay out of `find` for a member who has not
seen the study (docs/specs/redesign/RULINGS.md, third round).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import case, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB, JSONPATH
from sqlalchemy.orm import Session, joinedload

from cosmos import visits
from cosmos.agents.service import activity
from cosmos.api.deps import AuthContext, CallerDep, DbSession, SettingsDep, current_auth
from cosmos.api.runs import held_health, page_runs, run_summaries, withheld_warnings
from cosmos.api.uploads import stalled_uploads
from cosmos.auth import utcnow
from cosmos.ingest.load import MAX_SUMMARY_FINDINGS
from cosmos.models import (
    Agent,
    Claim,
    ClaimReview,
    Highlight,
    Intervention,
    ProjectMember,
    ProjectRepo,
    Run,
    Sample,
    Study,
)
from cosmos.projects import LIVE_UNTIL_READY, effective_quota, usage_bytes
from cosmos.reports.service import has_writeup
from cosmos.studies import _data, _shown_audit, blind_state, has_seen, study_runs, study_summary, timeline

router = APIRouter(tags=["home"])

HOME_RUNS = 5
"""The newest runs Home lists."""
TESTED = 4
"""The tested variants a study card shows; `more` counts the rest."""
RATIONALE_CHARS = 600
PINNED = 5
"""The pinned runs the sidebar lists; `pinned_total` counts them all."""
FIND_MAX = 200
"""The longest `q` (after trimming): longer is 422."""
FIND_MIN = 2
"""A shorter `q` finds nothing."""
FIND_LIMITS = {"studies": 3, "runs": 5, "samples": 5, "findings": 3, "highlights": 3}
FINDING_RUNS = 200
"""Findings are matched over this many of the project's newest ready runs."""
QUOTE_CHARS = 140
MAX_ID = 2**31 - 1
"""The largest `samples.id`: longer digit strings match no id."""


# --- studies: the parts Home and the studies list share -------------------------------------------


def claim_marks(db: Session, user_id: int, study: Study) -> list[bool]:
    """In claim `idx` order: whether `user_id` has answered the claim."""
    claims = db.scalars(select(Claim.id).where(Claim.study_id == study.id).order_by(Claim.idx)).all()
    if not claims:
        return []
    answered = set(
        db.scalars(
            select(ClaimReview.claim_id).where(
                ClaimReview.claim_id.in_(claims), ClaimReview.user_id == user_id
            )
        )
    )
    return [claim in answered for claim in claims]


def ended_at(audit: Run | None) -> datetime | None:
    """The audit run's `manifest.finished_at` when it parses as an ISO time (UTC when it names no zone)."""
    value = (audit.manifest or {}).get("finished_at") if audit is not None else None
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def list_fields(db: Session, user_id: int, study: Study, runs: list[Run]) -> dict[str, Any]:
    """What the studies list adds to a `StudySummary` (§4.2): the audit run's status and times, and how many
    of the study's claims the caller has answered."""
    audit = _shown_audit(runs)
    return {
        "audit_status": audit.status if audit is not None else None,
        "ended_at": ended_at(audit),
        "ready_at": audit.ready_at if audit is not None else None,
        "claims_answered": sum(claim_marks(db, user_id, study)),
    }


def _calls(ledger: dict[str, Any]) -> int | None:
    """The sum of the whole-number `calls` of `ledger.l2_by_model.*`; None when there are none."""
    models = ledger.get("l2_by_model")
    counts = [
        model["calls"]
        for model in (models.values() if isinstance(models, dict) else ())
        if isinstance(model, dict)
        and isinstance(model.get("calls"), int)
        and not isinstance(model["calls"], bool)
    ]
    return sum(counts) if counts else None


def home_study(db: Session, user_id: int, study: Study, since: datetime | None) -> dict[str, Any]:
    """`HomeStudy`: the newest study as Home's card shows it. Nothing in it is veiled."""
    runs = study_runs(db, study)
    summary = study_summary(db, study, runs)
    audit = _shown_audit(runs)
    data = _data(audit)
    ledger = data.get("ledger") if isinstance(data.get("ledger"), dict) else {}
    variants = [
        v for entry in timeline(data, [r for r in runs if r.study_role != "audit"]) for v in entry["variants"]
    ]
    tested = [v for v in variants if v["status"] in ("launched", "warned") and v["rationale"]]
    marks = claim_marks(db, user_id, study) if data else []
    return {
        **{
            key: summary[key]
            for key in ("slug", "name", "created_at", "experiment_count", "spent_usd", "budget_usd")
        },
        "audit": (
            {"slug": audit.slug, "status": audit.status, "stalled": bool(stalled_uploads(db, [audit]))}
            if audit is not None
            else None
        ),
        "ended_at": ended_at(audit),
        "ready_at": audit.ready_at if audit is not None else None,
        "launches": {
            "total": sum(1 for v in variants if v["status"] in ("launched", "warned", "rejected")),
            "rejected": sum(1 for v in variants if v["status"] == "rejected"),
        },
        "auditor_calls": _calls(ledger),
        "tested": [{"id": v["id"], "text": v["rationale"][:RATIONALE_CHARS]} for v in tested[:TESTED]],
        "more": max(len(tested) - TESTED, 0),
        "claims": {"total": len(marks), "answered_by_you": sum(marks)},
        "marks": marks,
        "seen": has_seen(db, user_id, study),
        "blind": blind_state(db, user_id, study),
        "has_writeup": has_writeup(db, study),
        "new": since is not None and study.created_at > since,
    }


# --- endpoints ------------------------------------------------------------------------------


def _count(db: Session, column: Any, *where: Any) -> int:
    return db.scalar(select(func.count(column)).where(*where)) or 0


@router.post("/api/projects/{slug}/visit", status_code=204)
def post_visit(
    slug: str, caller: CallerDep, ctx: Annotated[AuthContext, Depends(current_auth)], db: DbSession
) -> Response:
    """Record a visit (§4.2's rule). Sessions only: a token caller gets 204 and nothing is written."""
    project = caller.project(slug)
    if ctx.via == "session" and caller.user is not None:
        visits.record(db, caller.user.id, project.id, utcnow())
    return Response(status_code=204)


@router.get("/api/projects/{slug}/home")
def get_home(slug: str, caller: CallerDep, db: DbSession, settings: SettingsDep) -> dict:
    """What Home shows. Writes nothing: `since` is what a visit now would leave it at."""
    project = caller.project(slug)
    assert caller.user is not None  # share links never open a project by slug
    user_id = caller.user.id
    since = visits.since_at(visits.find(db, user_id, project.id), utcnow())
    live = Run.project_id == project.id, Run.deleted_at.is_(None)
    # a run that is live until it is ready heads the list (spec 21 §1), then the newest
    newest = case((LIVE_UNTIL_READY, 0), else_=1), Run.created_at.desc(), Run.id.desc()
    runs, total = page_runs(db, select(Run).where(*live).order_by(*newest), HOME_RUNS, 0)
    new = {"runs": 0, "studies": 0}
    if since is not None:
        new["runs"] = _count(db, Run.id, *live, Run.created_at > since)
        new["studies"] = _count(db, Study.id, Study.project_id == project.id, Study.created_at > since)
    study = db.scalar(
        select(Study)
        .where(Study.project_id == project.id)
        .options(joinedload(Study.project))
        .order_by(Study.created_at.desc(), Study.id.desc())
        .limit(1)
    )
    return {
        "since": since,
        "new": new,
        "study": home_study(db, user_id, study, since) if study is not None else None,
        "runs": [
            {**summary, "new": since is not None and run.created_at > since}
            for run, summary in zip(runs, run_summaries(db, runs, settings, caller), strict=True)
        ],
        "runs_total": total,
        "project": {
            "repos": _count(db, ProjectRepo.id, ProjectRepo.project_id == project.id),
            "members": _count(db, ProjectMember.user_id, ProjectMember.project_id == project.id),
            "bytes": usage_bytes(db, [project.id]).get(project.id, 0),
            "quota_bytes": effective_quota(settings, project),
            "created_at": project.created_at,
        },
    }


@router.get("/api/projects/{slug}/shell")
def get_shell(slug: str, caller: CallerDep, db: DbSession) -> dict:
    """The sidebar's counts, the project's agents and its pinned runs."""
    project = caller.project(slug)
    live = Run.project_id == project.id, Run.deleted_at.is_(None)
    agents = db.scalars(
        select(Agent)
        .where(Agent.project_id == project.id, Agent.disabled_at.is_(None))
        .order_by(Agent.display_name, Agent.handle)
    ).all()
    pinned = db.scalars(
        select(Run)
        .where(*live, Run.pinned.is_(True))
        .order_by(Run.created_at.desc(), Run.id.desc())
        .limit(PINNED)
    ).all()
    held = withheld_warnings(db, caller, pinned)
    return {
        "counts": {
            "studies": _count(db, Study.id, Study.project_id == project.id),
            "runs": _count(db, Run.id, *live),
            "agents": len(agents),
            # the Interventions place shows only where an audit framework recorded some (orbit_audit)
            "interventions": db.scalar(
                select(func.count(Intervention.id))
                .join(Sample, Sample.id == Intervention.sample_fk)
                .join(Run, Run.id == Sample.run_id)
                .where(*live)
            )
            or 0,
        },
        "agents": [
            {
                "handle": agent.handle,
                "display_name": agent.display_name,
                "avatar_url": agent.avatar_url,
                "activity": activity(db, agent),
            }
            for agent in agents
        ],
        "pinned": [
            {
                "slug": run.slug,
                "name": run.name,
                "status": run.status,
                "level": held_health(run.health, held.get(run.id, [])).get("level")
                if run.status == "ready"
                else None,
            }
            for run in pinned
        ],
        "pinned_total": _count(db, Run.id, *live, Run.pinned.is_(True)),
    }


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _first(condition: Any) -> Any:
    """An ORDER BY term that puts rows matching `condition` first."""
    return case((condition, 0), else_=1)


@router.get("/api/projects/{slug}/find")
def find(
    slug: str,
    caller: CallerDep,
    db: DbSession,
    q: str = "",
    run: Annotated[str | None, Query(description="A run slug whose samples rank first.")] = None,
) -> dict:
    """Names and titles in the project that contain `q` (case-insensitive), by group. Message text is
    `GET /api/search`'s."""
    project = caller.project(slug)
    assert caller.user is not None  # share links never open a project by slug
    q = q.strip()
    if len(q) > FIND_MAX:
        raise HTTPException(422, f"q may be at most {FIND_MAX} characters")
    found: dict[str, list[dict[str, Any]]] = {group: [] for group in FIND_LIMITS}
    # Stored text holds no NUL (the loader replaces it) and a Postgres text value cannot carry one.
    if len(q) < FIND_MIN or "\x00" in q:
        return found
    if run is not None and "\x00" in run:
        run = None
    contains, prefix = f"%{_escape(q)}%", f"{_escape(q)}%"

    def like(column: Any, pattern: str = contains) -> Any:
        return column.ilike(pattern, escape="\\")

    studies = db.scalars(
        select(Study)
        .where(Study.project_id == project.id, like(Study.name))
        .order_by(_first(like(Study.name, prefix)), Study.created_at.desc(), Study.id.desc())
        .limit(FIND_LIMITS["studies"])
    )
    found["studies"] = [{"slug": s.slug, "name": s.name, "url": f"/studies/{s.slug}"} for s in studies]

    live = Run.project_id == project.id, Run.deleted_at.is_(None)
    runs = db.execute(
        select(Run.slug, Run.name, Run.status, Run.summary["samples"])
        .where(*live, or_(like(Run.name), like(Run.slug)))
        .order_by(_first(like(Run.name, prefix)), Run.created_at.desc(), Run.id.desc())
        .limit(FIND_LIMITS["runs"])
    )
    found["runs"] = [
        {
            "slug": run_slug,
            "name": name,
            "status": status,
            "samples": samples if isinstance(samples, int) else 0,
            "url": f"/runs/{run_slug}",
        }
        for run_slug, name, status, samples in runs
    ]

    number = int(q) if q.isascii() and q.isdigit() and int(q) <= MAX_ID else None
    matches = [like(Sample.sample_id), like(Sample.scenario), like(Sample.condition)]
    order = [_first(Run.slug == run)] if run else []
    if number is not None:
        matches.append(Sample.id == number)
        order.append(_first(Sample.id == number))
    samples = db.execute(
        select(Sample, Run.slug, Run.name)
        .join(Run, Run.id == Sample.run_id)
        .where(*live, Run.status == "ready", or_(*matches))
        .order_by(*order, _first(like(Sample.scenario, prefix)), Run.created_at.desc(), Sample.id)
        .limit(FIND_LIMITS["samples"])
    )
    found["samples"] = [
        {
            "id": sample.id,
            "run": run_slug,
            "run_name": run_name,
            "scenario": sample.scenario,
            "condition": sample.condition,
            "epoch": sample.epoch,
            "sample_id": sample.sample_id,
            "url": f"/samples/{sample.id}",
        }
        for sample, run_slug, run_name in samples
    ]

    found["findings"] = _findings(db, caller.user.id, project.id, q)

    highlights = db.scalars(
        select(Highlight)
        .join(Run, Run.id == Highlight.run_id)
        .where(
            Highlight.project_id == project.id,
            Highlight.deleted_at.is_(None),
            Highlight.rejected_at.is_(None),
            Run.deleted_at.is_(None),
            or_(like(Highlight.quote), like(Highlight.note)),
        )
        .order_by(Highlight.created_at.desc(), Highlight.id.desc())
        .limit(FIND_LIMITS["highlights"])
    )
    found["highlights"] = [
        {
            "id": h.id,
            "quote": h.quote[:QUOTE_CHARS],
            "sample": h.sample_id,
            "branch_key": h.branch_key,
            "seq_from": h.seq_from,
            "seq_to": h.seq_to,
            "message_kind": h.message_kind,
            "agent": h.agent,
        }
        for h in highlights
    ]
    return found


def _first_findings() -> Any:
    """A run's first `MAX_SUMMARY_FINDINGS` findings, sliced in SQL: a run parsed before the loader kept only
    those may still store more, and the rest are never read. Null when `findings` is not an array (a lax path
    would wrap an object in one)."""
    findings = Run.summary["findings"]
    path = cast(f"$[0 to {MAX_SUMMARY_FINDINGS - 1}]", JSONPATH)
    return case(
        (func.jsonb_typeof(findings) == "array", func.jsonb_path_query_array(findings, path, type_=JSONB))
    )


def _findings(db: Session, user_id: int, project_id: int, q: str) -> list[dict[str, Any]]:
    """Findings whose title (else summary) contains `q`, over the project's newest ready runs. A study's
    audit run's findings are left out for a person who has not seen that study."""
    rows = db.execute(
        select(Run.slug, Run.name, _first_findings(), Run.study_id, Run.study_role)
        .where(Run.project_id == project_id, Run.deleted_at.is_(None), Run.status == "ready")
        .order_by(Run.created_at.desc(), Run.id.desc())
        .limit(FINDING_RUNS)
    )
    needle, out, seen = q.casefold(), [], {}
    for run_slug, name, findings, study_id, role in rows:
        if not isinstance(findings, list):
            continue
        for index, finding in enumerate(findings):
            if not isinstance(finding, dict):
                continue
            title = next((finding[k] for k in ("title", "summary") if isinstance(finding.get(k), str)), None)
            if title is None or needle not in title.casefold():
                continue
            if role == "audit" and study_id is not None:
                if study_id not in seen:
                    study = db.get(Study, study_id)
                    seen[study_id] = study is not None and has_seen(db, user_id, study)
                if not seen[study_id]:
                    break
            out.append(
                {
                    "run": run_slug,
                    "run_name": name,
                    "index": index,
                    "title": title,
                    "url": f"/runs/{run_slug}#finding-{index}",
                }
            )
            if len(out) == FIND_LIMITS["findings"]:
                return out
    return out
