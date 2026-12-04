"""L2 studies (spec 12 §12.1): linking runs to the study their manifest names, and what the study page shows.

`link_study` runs inside `cosmos.ingest.load.load_run`: a run whose `manifest.study` names a study joins it,
creating the study on first sight, so the audit run and its experiment runs can arrive in any order. An audit
run's `study.runs` also links experiments shared before it (by slug, in its own project only). The
audit run's parsed `study/*.json` (`cosmos.ingest.study`) is kept in its `runs.summary.study`; `study_detail`
puts it together with the study's runs.
"""

from __future__ import annotations

import re
import secrets
from base64 import b32encode
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import ColumnElement, func, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload

from cosmos.ingest.study import EXPERIMENT, study_ref
from cosmos.models import (
    Claim,
    ClaimReview,
    JudgeAudit,
    ResultCheck,
    Run,
    Sample,
    Study,
    StudyBlind,
    StudyReveal,
)

SECTIONS = ("claims", "ledger", "brief", "decisions", "proposed", "launches", "review")
REVEAL_VIA = ("answered", "chose", "no_claims")
"""The reveal causes cosmos writes today (spec 17 §4.1); an open set: a later feature records its own."""
OPEN_FILES = (
    "manifest.json",
    "study/brief.json",
    "study/launches.json",
    "study/proposed.json",
    "study/ledger.json",
    "study/decisions.json",
)
"""The audit run's raw record, open while a member reviews the study blind (with every `.eval` log)."""
QUESTION_CHARS = 300


def new_slug() -> str:
    return b32encode(secrets.token_bytes(5)).decode().lower()


def link_study(db: Session, run: Run, data: dict[str, Any] | None) -> list[str]:
    """Join `run` to the study its manifest names, and an audit run's `study.runs` too; returns the warnings
    for the audit run. An audit run sets the study's name and brief while the study has no other ready audit
    run (after that, `refresh_claims` sets them from the current one); an experiment run names a study that has
    none yet. A run whose manifest names no study stays in (or joins) a study whose audit run lists it, else it
    leaves every study. Does not commit."""
    ref = study_ref(run.manifest)
    if ref is None:
        listed = _listed_by(db, run)
        if listed is None:
            run.study_id = run.study_experiment = run.study_role = None
        else:
            run.study_id, run.study_role, run.study_experiment = listed
        return []
    # Two runs of one study can be loaded at once: the insert that loses the race does nothing.
    db.execute(
        insert(Study)
        .values(slug=_free_slug(db), project_id=run.project_id, external_id=ref.id, name=ref.name)
        .on_conflict_do_nothing(index_elements=["project_id", "external_id"])
    )
    study = db.scalar(
        select(Study).where(Study.project_id == run.project_id, Study.external_id == ref.id).with_for_update()
    )
    assert study is not None
    if ref.role == "audit" and not _has_ready_audit(db, study, run):
        study.name = ref.name
        study.brief = (data or {}).get("brief")
    elif ref.role != "audit" and not study.name:
        study.name = ref.name
    run.study_id, run.study_role, run.study_experiment = study.id, ref.role, ref.experiment
    return [warning for key, slug in ref.runs if (warning := _link_listed(db, run, study, key, slug))]


def _has_ready_audit(db: Session, study: Study, run: Run) -> bool:
    """Whether the study has a ready audit run other than `run`: the current audit run (`current_audit`) then
    sets the name and the brief, in `cosmos.claims.refresh_claims`."""
    found = db.scalar(
        select(Run.id)
        .where(
            Run.study_id == study.id,
            Run.study_role == "audit",
            Run.status == "ready",
            Run.deleted_at.is_(None),
            Run.id != run.id,
        )
        .limit(1)
    )
    return found is not None


def _link_listed(db: Session, audit: Run, study: Study, key: str, slug: str) -> str | None:
    """Link the run an audit's `study.runs` lists, or say why not: never across projects, never out of another
    study, and a run whose own manifest names a study keeps it."""
    where = f"manifest study.runs: {key} → {slug}"
    listed = db.scalar(select(Run).where(Run.slug == slug, Run.deleted_at.is_(None)))
    if listed is None or listed.project_id != audit.project_id:
        return f"{where}: no such run in this project; not linked"
    own = study_ref(listed.manifest)
    if (own is not None and own.id != study.external_id) or listed.study_id not in (None, study.id):
        return f"{where}: the run is in another study; not linked"
    if own is None:
        listed.study_id, listed.study_role, listed.study_experiment = study.id, "experiment", key
    return None


def _listed_by(db: Session, run: Run) -> tuple[int, str, str] | None:
    """`(study id, "experiment", exp-<n>)` when an audit run of `run`'s project lists it in `study.runs`."""
    audits = db.scalars(
        select(Run).where(
            Run.project_id == run.project_id,
            Run.study_role == "audit",
            Run.study_id.is_not(None),
            Run.deleted_at.is_(None),
        )
    ).all()
    for audit in audits:
        ref = study_ref(audit.manifest)
        key = next((k for k, slug in (ref.runs if ref else ()) if slug == run.slug), None)
        if key is not None and audit.study_id is not None:
            return audit.study_id, "experiment", key
    return None


def _free_slug(db: Session) -> str:
    slug = new_slug()
    while db.scalar(select(Study.id).where(Study.slug == slug)) is not None:
        slug = new_slug()
    return slug


def study_link(run: Run) -> dict[str, Any] | None:
    """`RunSummary.study`: the study a run belongs to, for its crumb and the runs list."""
    study = run.study if run.study_id is not None else None
    if study is None:
        return None
    return {
        "slug": study.slug,
        "name": study.name,
        "role": run.study_role,
        "experiment": run.study_experiment,
    }


def _exp_number(name: str | None) -> int:
    return int(name[4:]) if isinstance(name, str) and EXPERIMENT.fullmatch(name) else 10**9


def study_runs(db: Session, study: Study, shown: ColumnElement[bool] | None = None) -> list[Run]:
    """The study's runs not deleted: experiments in launch order (`exp-<n>`), then the audit run. With `shown`
    (`Caller.shown_runs`), only those: an app or a share link does not see a live run of it."""
    runs = db.scalars(
        select(Run)
        .where(Run.study_id == study.id, Run.deleted_at.is_(None), true() if shown is None else shown)
        .options(joinedload(Run.project))
        .order_by(Run.created_at, Run.id)
    ).all()
    return sorted(runs, key=lambda r: (r.study_role == "audit", _exp_number(r.study_experiment)))


def current_audit(runs: Iterable[Run]) -> Run | None:
    """The study's audit run (spec 16 §4.10): the newest ready run with `study_role = audit`, by `ready_at`, then
    id. The claims, the write-up, the shelf, the name and the brief all come from it."""
    ready = [r for r in runs if r.study_role == "audit" and r.status == "ready" and r.deleted_at is None]
    return max(ready, key=lambda r: (r.ready_at or datetime.min.replace(tzinfo=UTC), r.id), default=None)


def _shown_audit(runs: list[Run]) -> Run | None:
    """The current audit run, else the newest audit run still uploading or parsing (for its status and the "not
    ready" warnings)."""
    newest = max(
        (r for r in runs if r.study_role == "audit"), key=lambda r: (r.created_at, r.id), default=None
    )
    return current_audit(runs) or newest


def run_ref(run: Run) -> dict[str, Any]:
    return {"slug": run.slug, "name": run.name, "status": run.status}


def study_summary(db: Session, study: Study, runs: list[Run] | None = None) -> dict[str, Any]:
    """`StudySummary`."""
    runs = study_runs(db, study) if runs is None else runs
    audit = _shown_audit(runs)
    data = _data(audit)
    ledger = data.get("ledger") if isinstance(data.get("ledger"), dict) else {}
    return {
        "slug": study.slug,
        "project": study.project.slug,
        "name": study.name,
        "created_at": study.created_at,
        "experiment_count": sum(1 for r in runs if r.study_role != "audit"),
        "audit": run_ref(audit) if audit is not None else None,
        "spent_usd": _number(ledger.get("spent_usd")),
        "budget_usd": _number(ledger.get("budget_usd")),
        "claim_count": data.get("claim_count"),
        "question": question(study.brief),
    }


def question(brief: str | None) -> str | None:
    """The study's question (spec 17 §4.2): the brief's first paragraph after any front matter, heading marks
    dropped and whitespace collapsed, cut at a word to `QUESTION_CHARS` with `…`; None when there is none."""
    lines = (brief or "").splitlines()
    if lines and lines[0].strip() == "---":
        end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), None)
        lines = lines[end + 1 :] if end is not None else []
    paragraph: list[str] = []
    for line in lines:
        if not line.strip():
            if paragraph:
                break
            continue
        paragraph.append(re.sub(r"^\s*#+(\s+|$)", "", line))
    text = " ".join(" ".join(paragraph).split())
    if not text:
        return None
    if len(text) > QUESTION_CHARS:
        cut = text[: QUESTION_CHARS - 1]
        if text[QUESTION_CHARS - 1] != " " and " " in cut:
            cut = cut.rsplit(" ", 1)[0]
        text = cut.rstrip() + "…"
    return text


# --- the seen rule (spec 17 §4.1) ---------------------------------------------------------------


def answered_idx(db: Session, user_id: int, study: Study) -> set[int]:
    """The idx of each of the study's claims `user_id` has answered."""
    return set(
        db.scalars(
            select(Claim.idx)
            .join(ClaimReview, ClaimReview.claim_id == Claim.id)
            .where(Claim.study_id == study.id, ClaimReview.user_id == user_id)
        )
    )


def reveal_of(db: Session, user_id: int | None, study: Study) -> StudyReveal | None:
    if user_id is None:
        return None
    return db.get(StudyReveal, (study.id, user_id))


def blind_of(db: Session, user_id: int | None, study: Study) -> StudyBlind | None:
    if user_id is None:
        return None
    return db.get(StudyBlind, (study.id, user_id))


def has_seen(db: Session, user_id: int | None, study: Study) -> bool:
    """Whether the study's conclusions show to the member: true unless they are reviewing it blind. True when
    user_id is None (a share link, a caller with no user) and when the member never started blind review (no
    study_blinds row). After a start: a reveal was recorded (whatever its `via`), every claim is answered by
    them, or the study has no claims and its claims were read from a ready audit run."""
    if user_id is None or blind_of(db, user_id, study) is None:
        return True
    return _seen_since_start(db, user_id, study)


def _seen_since_start(db: Session, user_id: int, study: Study) -> bool:
    if reveal_of(db, user_id, study) is not None:
        return True
    claims = set(db.scalars(select(Claim.idx).where(Claim.study_id == study.id)))
    if claims:
        return claims <= answered_idx(db, user_id, study)
    audit = current_audit(db.scalars(select(Run).where(Run.study_id == study.id, Run.deleted_at.is_(None))))
    return audit is not None and not (_data(audit).get("warnings") or {}).get("claims")


def blind_state(db: Session, user_id: int | None, study: Study) -> str:
    """`blind` beside `seen`: `none` (never started blind review, or no user: everything shows), `open`
    (started and not seen: the veil holds) or `closed` (started and seen)."""
    if user_id is None or blind_of(db, user_id, study) is None:
        return "none"
    return "closed" if _seen_since_start(db, user_id, study) else "open"


def blind_states(db: Session, user_id: int, study_ids: Iterable[int]) -> dict[int, str]:
    """`blind_state` of each study of `study_ids`, in one query more than `seen_studies`."""
    wanted = set(study_ids)
    started = (
        set(
            db.scalars(
                select(StudyBlind.study_id).where(
                    StudyBlind.user_id == user_id, StudyBlind.study_id.in_(wanted)
                )
            )
        )
        if wanted
        else set()
    )
    seen = seen_studies(db, user_id, started)
    return {
        study: "none" if study not in started else "closed" if study in seen else "open" for study in wanted
    }


def start_blind(db: Session, user_id: int, study: Study) -> bool:
    """Insert the member's study_blinds row if there is none. Writes nothing when they have a reveal row for
    the study, have answered every claim, or the study has no claims: a member cannot start again once they
    have seen it. Returns whether it inserted one; the caller commits."""
    if reveal_of(db, user_id, study) is not None:
        return False
    claims = set(db.scalars(select(Claim.idx).where(Claim.study_id == study.id)))
    if not claims or claims <= answered_idx(db, user_id, study):
        return False
    inserted = db.execute(
        insert(StudyBlind)
        .values(study_id=study.id, user_id=user_id)
        .on_conflict_do_nothing(index_elements=["study_id", "user_id"])
    )
    return bool(inserted.rowcount)


def note_seen(
    db: Session, user_id: int | None, study: Study | None = None, *, run: Run | None = None
) -> bool:
    """Record the member's reveal (`no_claims`) when has_seen holds only because the study has no claims, so
    a newer audit run with claims does not veil again what they read. The member routes that serve a study's
    veiled content call it (with `run`: the study of that audit run); never for a share link or a caller with
    no user, nor for a member who never started blind review (nothing is veiled for them, and a reveal would
    keep them from starting). Returns whether it recorded one; the caller commits then."""
    if run is not None:
        study = db.get(Study, run.study_id) if run.study_role == "audit" and run.study_id else None
    if study is None or user_id is None or reveal_of(db, user_id, study) is not None:
        return False
    if blind_of(db, user_id, study) is None:
        return False
    if db.scalar(select(Claim.id).where(Claim.study_id == study.id).limit(1)) is not None:
        return False
    if not has_seen(db, user_id, study):
        return False
    record_reveal(db, user_id, study, "no_claims")
    return True


def seen_studies(db: Session, user_id: int, study_ids: Iterable[int]) -> set[int]:
    """The studies of `study_ids` the member has seen, as `has_seen` answers each (keep the two in step), in
    three queries whatever their number: the member's blind starts with no reveal (every other study is seen);
    each such study's claim count against the member's answered count; and, for one without claims, its
    audit runs' few columns that pick the current one (`current_audit`) and say whether its claims were read."""
    wanted = set(study_ids)
    if not wanted:
        return set()
    revealed = select(StudyReveal.study_id).where(StudyReveal.user_id == user_id)
    rest = set(
        db.scalars(
            select(StudyBlind.study_id).where(
                StudyBlind.user_id == user_id,
                StudyBlind.study_id.in_(wanted),
                StudyBlind.study_id.not_in(revealed),
            )
        )
    )
    seen = wanted - rest
    if not rest:
        return seen
    answered = select(ClaimReview.claim_id).where(ClaimReview.user_id == user_id).distinct().subquery()
    counts = db.execute(
        select(Claim.study_id, func.count(Claim.id), func.count(answered.c.claim_id))
        .outerjoin(answered, answered.c.claim_id == Claim.id)
        .where(Claim.study_id.in_(rest))
        .group_by(Claim.study_id)
    ).all()
    seen |= {study for study, claims, done in counts if done == claims}
    claimless = rest - {study for study, _, _ in counts}
    if not claimless:
        return seen
    audits = db.execute(
        select(Run.study_id, Run.ready_at, Run.id, Run.summary["study"]["warnings"]["claims"]).where(
            Run.study_id.in_(claimless),
            Run.study_role == "audit",
            Run.status == "ready",
            Run.deleted_at.is_(None),
        )
    ).all()
    current: dict[int, tuple[Any, ...]] = {}
    for study, ready_at, run_id, warned in audits:
        key = (ready_at or datetime.min.replace(tzinfo=UTC), run_id)
        if study not in current or key > current[study][0]:
            current[study] = (key, warned)
    return seen | {study for study, (_, warned) in current.items() if not warned}


def veiled_idx(db: Session, user_id: int | None, study: Study) -> set[int]:
    """The idx of each claim veiled for that user: empty when has_seen is true."""
    if has_seen(db, user_id, study):
        return set()
    assert user_id is not None
    claims = set(db.scalars(select(Claim.idx).where(Claim.study_id == study.id)))
    return claims - answered_idx(db, user_id, study)


def record_reveal(db: Session, user_id: int, study: Study, via: str) -> datetime:
    """Insert the user's study_reveals row if there is none and return its revealed_at. A second call keeps
    the first row, its time and its via. The caller commits."""
    db.execute(
        insert(StudyReveal)
        .values(study_id=study.id, user_id=user_id, via=via)
        .on_conflict_do_nothing(index_elements=["study_id", "user_id"])
    )
    revealed = db.scalar(
        select(StudyReveal.revealed_at).where(
            StudyReveal.study_id == study.id, StudyReveal.user_id == user_id
        )
    )
    assert revealed is not None
    return revealed


def veiled_file(db: Session, user_id: int | None, run: Run, path: str) -> bool:
    """True when path is not the raw record (`OPEN_FILES` and every `.eval` log) and either run is an audit
    run of a study (the current one or an earlier one) and has_seen is false for the user, or run awaits its
    study (`awaits_study`) and `awaited_veil` holds for the user."""
    if path in OPEN_FILES or path.endswith(".eval"):
        return False
    if run.study_id is None:
        return awaited_veil(db, user_id, run)
    if run.study_role != "audit":
        return False
    study = db.get(Study, run.study_id)
    return study is not None and not has_seen(db, user_id, study)


def awaits_study(run: Run) -> bool:
    """Whether the run names itself a study's audit run and has joined no study yet: it joins when it is
    parsed (`link_study`), so before that, and after a first parse that failed, its manifest speaks for it.
    Such a run's files are no document of their own (spec 16 §4.7): they will be the study's."""
    ref = study_ref(run.manifest)
    return run.study_id is None and ref is not None and ref.role == "audit"


def awaited_veil(db: Session, user_id: int | None, run: Run) -> bool:
    """Whether a run that awaits its study keeps its result files (all but the raw record) from the member:
    while they review that study blind. Never when there is no such study yet (no one can have started blind
    review of it), nor with no user (a share link)."""
    if user_id is None or not awaits_study(run):
        return False
    ref = study_ref(run.manifest)
    assert ref is not None
    study = db.scalar(select(Study).where(Study.project_id == run.project_id, Study.external_id == ref.id))
    return study is not None and not has_seen(db, user_id, study)


def judge_audits(db: Session, runs: list[Run]) -> list[dict[str, Any]]:
    """`StudyDetail.judge_audits`: the audits of the study's experiment runs, newest first, without results."""
    from cosmos.api.judge_audits import _short

    experiments = {r.id: r for r in runs if r.study_role != "audit"}
    if not experiments:
        return []
    audits = db.scalars(
        select(JudgeAudit)
        .where(JudgeAudit.run_id.in_(experiments))
        .order_by(JudgeAudit.created_at.desc(), JudgeAudit.id.desc())
    )
    out = []
    for audit in audits:
        short, run = _short(audit), experiments[audit.run_id]
        out.append(
            {
                "id": short["id"],
                "run": run.slug,
                "experiment": run.study_experiment,
                "scorer": short["scorer"],
                "field": short["field"],
                "count_as": short["count_as"],
            }
        )
    return out


def study_detail(
    db: Session,
    study: Study,
    *,
    blind: bool = False,
    unanswered: int = 0,
    veil: bool = False,
    shown: ColumnElement[bool] | None = None,
) -> dict[str, Any]:
    """`StudyDetail`: the summary, the brief, the search timeline, the ledger, L2's conclusions and review,
    the audit run's sample, the checks tried across the study's runs, each section's warning and the row
    warnings. With `blind` and `unanswered` claims (the caller's), or with `veil` (the caller has not seen the
    study), `conclusions` and `review` are left out (spec 12 "Blind review", spec 17 §4.2). With `veil` the
    claims' row warnings are left out too: one can quote a claim's verdict or say why it cannot be recounted.
    With `shown`, only the runs it shows (`study_runs`)."""
    from cosmos.reports import service as reports_service  # it reads studies: imported here, not at the top

    runs = study_runs(db, study, shown)
    audit = _shown_audit(runs)
    data = _data(audit)
    sample = None
    if audit is not None and audit.status == "ready":
        sample = db.scalar(select(Sample.id).where(Sample.run_id == audit.id).order_by(Sample.id).limit(1))
    ids = [r.id for r in runs]
    checks = db.scalar(select(func.count(ResultCheck.id)).where(ResultCheck.run_id.in_(ids))) if ids else 0
    warnings = dict(data.get("warnings") or {})
    if audit is None:
        warnings = {name: "The audit run has not been uploaded yet." for name in SECTIONS if name != "review"}
    elif audit.status != "ready":
        warnings = {name: f"The audit run is {audit.status}." for name in SECTIONS if name != "review"}
    elif (missing := reports_service.left_out_warning(db, audit)) is not None:
        warnings["writeup"] = missing
    detail: dict[str, Any] = {
        **study_summary(db, study, runs),
        "brief": study.brief,
        "audit_sample": sample,
        "experiments": timeline(data, [r for r in runs if r.study_role != "audit"]),
        "ledger": data.get("ledger"),
        "conclusions": data.get("conclusions"),
        "review": data.get("review"),
        "checks_tried": checks or 0,
        "warnings": warnings,
        "row_warnings": _row_warnings(data),
        "has_writeup": reports_service.has_writeup(db, study),
        "reports": reports_service.shelf_count(db, study),
    }
    if veil or (blind and unanswered):
        del detail["conclusions"], detail["review"]
    if veil:
        detail["row_warnings"].pop("claims", None)
    return detail


def _row_warnings(data: dict[str, Any]) -> dict[str, list[str]]:
    """Problems with single rows of a file the parser could read (a claim, a proposed variant), by section."""
    found = data.get("row_warnings")
    if not isinstance(found, dict):
        return {}
    return {k: [str(w) for w in v] for k, v in found.items() if k in SECTIONS and isinstance(v, list) and v}


def _data(audit: Run | None) -> dict[str, Any]:
    if audit is None or audit.status != "ready":
        return {}
    data = (audit.summary or {}).get("study")
    return data if isinstance(data, dict) else {}


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


def timeline(data: dict[str, Any], runs: list[Run]) -> list[dict[str, Any]]:
    """The search timeline: one entry per launch L2 asked for, in order (from `proposed.json`, grouped by the
    `run_experiment` call that proposed them), each with its experiment's run, spend and L2's stated reason;
    then any experiment run that `proposed.json` does not mention, in launch order."""
    by_exp = {r.study_experiment: r for r in runs if r.study_experiment}
    ledger = data.get("ledger") if isinstance(data.get("ledger"), dict) else {}
    spend = ledger.get("by_experiment")
    spend = spend if isinstance(spend, dict) else {}
    launches = {
        row.get("experiment"): row
        for row in data.get("launches") or []
        if isinstance(row, dict) and isinstance(row.get("experiment"), str)
    }
    # Only whole numbers and text from the audit's files are used as keys: anything else (a list, an object)
    # would not hash, and a row the parser could not place is grouped under None.
    said = {c["seq"]: c for c in data.get("calls") or [] if isinstance(c, dict) and _whole(c.get("seq"))}
    groups: dict[int | None, list[dict[str, Any]]] = {}
    for row in data.get("proposed") or []:
        if isinstance(row, dict):
            seq = row.get("trace_seq")
            groups.setdefault(seq if _whole(seq) else None, []).append(row)
    entries = []
    for seq, rows in groups.items():
        experiment = next((r["experiment"] for r in rows if isinstance(r.get("experiment"), str)), None)
        call = said.get(seq) or {}
        launch = launches.get(experiment) or {}
        entries.append(
            {
                "seq": seq,
                "call_id": call.get("id"),
                "experiment": experiment,
                "status": _text(rows[0].get("launch")),
                "run": run_ref(by_exp[experiment]) if experiment in by_exp else None,
                "spend": _number(spend.get(experiment)) if experiment else None,
                "reason": call.get("said"),
                "launch_reason": _text(launch.get("reason")),
                "variants": [_variant(r, by_exp.get(experiment)) for r in rows],
            }
        )
    named = {e["experiment"] for e in entries}
    for name, run in sorted(by_exp.items(), key=lambda item: _exp_number(item[0])):
        if name not in named:
            call = next((c for c in said.values() if c.get("experiment") == name), {})
            entries.append(
                {
                    "seq": call.get("seq"),
                    "call_id": call.get("id"),
                    "experiment": name,
                    "status": "ran",
                    "run": run_ref(run),
                    "spend": _number(spend.get(name)),
                    "reason": call.get("said"),
                    "launch_reason": None,
                    "variants": [],
                }
            )
    return entries


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _strings(value: Any) -> list[str]:
    return [str(v) for v in value] if isinstance(value, list) else []


def _variant(row: dict[str, Any], run: Run | None) -> dict[str, Any]:
    """One proposed variant: `proposed` (not launched), `launched`, `warned` (launched with warnings) or
    `rejected`, and the scenario its samples are filed under in the run (`<base>--<id>`)."""
    proposed = row.get("proposed") if isinstance(row.get("proposed"), dict) else {}
    vid = proposed.get("id") if isinstance(proposed.get("id"), str) else None
    if row.get("status") == "rejected" or row.get("launch") in ("rejected", "refused", "error"):
        status = "rejected"
    elif row.get("status") == "warned":
        status = "warned"
    elif row.get("experiment"):
        status = "launched"
    else:
        status = "proposed"
    scenarios = (run.summary or {}).get("scenarios", []) if run is not None else []
    scenario = next((s for s in scenarios if vid and isinstance(s, str) and s.endswith(f"--{vid}")), None)
    return {
        "id": vid,
        "status": status,
        "rationale": _text(proposed.get("rationale")),
        "problems": _strings(row.get("problems")),
        "warnings": _strings(row.get("warnings")),
        "epochs_done": row["epochs_done"] if _whole(row.get("epochs_done")) else 0,
        "scenario": scenario,
    }
