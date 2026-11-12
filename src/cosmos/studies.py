"""L2 studies (spec 12 §12.1): linking runs to the study their manifest names, and what the study page shows.

`link_study` runs inside `cosmos.ingest.load.load_run`: a run whose `manifest.study` names a study joins it,
creating the study on first sight, so the audit run and its experiment runs can arrive in any order. An audit
run's `study.runs` also links experiments shared before it (by slug, in its own project only). The
audit run's parsed `study/*.json` (`cosmos.ingest.study`) is kept in its `runs.summary.study`; `study_detail`
puts it together with the study's runs.
"""

from __future__ import annotations

import secrets
from base64 import b32encode
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, joinedload

from cosmos.ingest.study import EXPERIMENT, study_ref
from cosmos.models import ResultCheck, Run, Sample, Study

SECTIONS = ("claims", "ledger", "brief", "decisions", "proposed", "launches", "review")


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


def study_runs(db: Session, study: Study) -> list[Run]:
    """The study's live runs: experiments in launch order (`exp-<n>`), then the audit run."""
    runs = db.scalars(
        select(Run)
        .where(Run.study_id == study.id, Run.deleted_at.is_(None))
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
    }


def study_detail(db: Session, study: Study, *, blind: bool = False, unanswered: int = 0) -> dict[str, Any]:
    """`StudyDetail`: the summary, the brief, the search timeline, the ledger, L2's conclusions and review,
    the audit run's sample, the checks tried across the study's runs, each section's warning and the row
    warnings. With `blind` and `unanswered` claims (the caller's), `conclusions` and `review` are left out
    (spec 12 "Blind review")."""
    runs = study_runs(db, study)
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
    }
    if blind and unanswered:
        del detail["conclusions"], detail["review"]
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
