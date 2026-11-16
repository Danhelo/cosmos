"""A project's Home (docs/specs/14 §4.2): `GET /api/projects/{slug}/home`, its `HomeStudy`, the runs and the
project's facts, and who may read it. Runs and studies are written straight to the database (an audit run's
parsed `study/*.json` lives in `runs.summary.study`), so each case can shape exactly what it needs.

The helpers here (`add_run`, `add_study`, `add_audit`, `proposal`, `answer`) are shared by
tests/test_shell_api.py and tests/test_find.py.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from conftest import begin_blind
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos.api import home
from cosmos.models import Claim, ClaimReview, ProjectVisit, Run, Study, User
from cosmos.projects import ShareScope, grant, share_caller

T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
_slugs = iter(range(10**6))


def add_run(db: Session, *, at: datetime = T0, project_id: int = 1, **fields: Any) -> Run:
    """A run (ready, by default) created at `at`, committed."""
    n = next(_slugs)
    run = Run(
        slug=fields.pop("slug", f"run{n:05d}"),
        project_id=project_id,
        name=fields.pop("name", f"run {n}"),
        status=fields.pop("status", "ready"),
        created_at=at,
        **fields,
    )
    db.add(run)
    db.commit()
    return run


def add_study(db: Session, name: str = "a study", *, at: datetime = T0, project_id: int = 1) -> Study:
    n = next(_slugs)
    study = Study(slug=f"st{n:05d}", project_id=project_id, external_id=f"ext-{n}", name=name, created_at=at)
    db.add(study)
    db.commit()
    return study


def proposal(vid: str, *, rationale: Any = "why", experiment: str | None = "exp-1", **row: Any) -> dict:
    """One row of `proposed.json` as the parser keeps it."""
    return {"experiment": experiment, "trace_seq": 1, "proposed": {"id": vid, "rationale": rationale}, **row}


def add_audit(
    db: Session,
    study: Study,
    *,
    proposed: list[dict] | None = None,
    ledger: dict | None = None,
    manifest: dict | None = None,
    claims: int = 0,
    **fields: Any,
) -> Run:
    """The study's audit run, with its parsed study files and `claims` claims on the study."""
    data = {
        "ledger": ledger if ledger is not None else {},
        "proposed": proposed or [],
        "calls": [],
        "launches": [],
    }
    run = add_run(
        db,
        study_id=study.id,
        study_role="audit",
        summary={"study": data, **fields.pop("summary", {})},
        manifest=manifest or {},
        ready_at=fields.pop("ready_at", T0 + timedelta(hours=1)),
        **fields,
    )
    for idx in range(1, claims + 1):
        db.add(Claim(study_id=study.id, idx=idx, kind="other", verdict="supported", text=f"claim {idx}"))
    db.commit()
    return run


def answer(db: Session, user: User, study: Study, *idxs: int) -> None:
    """`user` answers the study's claims `idxs`."""
    for claim in db.scalars(select(Claim).where(Claim.study_id == study.id, Claim.idx.in_(idxs))):
        db.add(ClaimReview(claim_id=claim.id, user_id=user.id, judgement="supported", blind=True))
    db.commit()


def user_of(db: Session, login: str) -> User:
    return db.scalars(select(User).where(User.login == login)).one()


def get_home(client, slug: str = "default") -> dict:
    response = client.get(f"/api/projects/{slug}/home")
    assert response.status_code == 200, response.text
    return response.json()


def at(when: datetime, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(home, "utcnow", lambda: when)


# --- no study, runs and facts ---------------------------------------------------------------------


def test_a_project_without_studies_or_runs(viewer_client, db):
    body = get_home(viewer_client)
    assert body["since"] is None and body["new"] == {"runs": 0, "studies": 0}
    assert body["study"] is None and body["runs"] == [] and body["runs_total"] == 0
    facts = body["project"]
    assert facts["repos"] == 0 and facts["members"] == 1 and facts["bytes"] == 0
    assert facts["quota_bytes"] is None or isinstance(facts["quota_bytes"], int)
    assert facts["created_at"]


def test_runs_newest_first_not_pinned_first_and_without_deleted(viewer_client, db, make_project):
    runs = [add_run(db, at=T0 + timedelta(minutes=i)) for i in range(7)]
    runs[0].pinned = True
    runs[6].deleted_at = T0
    db.commit()
    add_run(db, at=T0 + timedelta(hours=9), project_id=make_project("other").id)
    body = get_home(viewer_client)
    assert [r["slug"] for r in body["runs"]] == [r.slug for r in runs[5:0:-1]]
    assert body["runs_total"] == 6
    first = body["runs"][0]
    assert first["new"] is False and first["url"].endswith(f"/runs/{runs[5].slug}") and "stalled" in first


def test_project_facts(viewer_client, db, make_project, settings):
    project = make_project("facts", repos=("o/a", "o/b"), quota_bytes=12345)
    grant(db, project.id, user_of(db, "vera").id, "viewer")
    db.commit()
    facts = get_home(viewer_client, "facts")["project"]
    assert facts["repos"] == 2 and facts["members"] == 1 and facts["quota_bytes"] == 12345


# --- since and new --------------------------------------------------------------------------------


def test_new_counts_and_flags_against_since(viewer_client, db, monkeypatch):
    vera = user_of(db, "vera")
    old, fresh = add_run(db, at=T0), add_run(db, at=T0 + timedelta(hours=2))
    add_run(db, at=T0 + timedelta(hours=3), deleted_at=T0 + timedelta(hours=4))
    add_study(db, "old", at=T0)
    study = add_study(db, "fresh", at=T0 + timedelta(hours=2))
    db.add(ProjectVisit(user_id=vera.id, project_id=1, seen_at=T0 + timedelta(hours=1), since=None))
    db.commit()
    # 20 minutes after the last visit: since stays null, nothing is new
    at(T0 + timedelta(hours=1, minutes=20), monkeypatch)
    body = get_home(viewer_client)
    assert body["since"] is None and body["new"] == {"runs": 0, "studies": 0}
    assert body["study"]["new"] is False
    # after a gap: since is the last visit
    at(T0 + timedelta(hours=5), monkeypatch)
    body = get_home(viewer_client)
    assert body["since"].startswith("2026-11-01T10:00:00")
    assert body["new"] == {"runs": 1, "studies": 1}
    assert {r["slug"]: r["new"] for r in body["runs"]} == {fresh.slug: True, old.slug: False}
    assert body["study"]["slug"] == study.slug and body["study"]["new"] is True


def test_home_writes_nothing(viewer_client, db, monkeypatch):
    vera = user_of(db, "vera")
    get_home(viewer_client)
    assert db.scalar(select(func.count()).select_from(ProjectVisit)) == 0
    db.add(ProjectVisit(user_id=vera.id, project_id=1, seen_at=T0, since=None))
    db.commit()
    at(T0 + timedelta(hours=3), monkeypatch)
    assert get_home(viewer_client)["since"] is not None
    db.expire_all()
    row = db.scalars(select(ProjectVisit)).one()
    assert (row.seen_at, row.since) == (T0, None)


# --- HomeStudy ------------------------------------------------------------------------------------


def test_a_ready_study(viewer_client, db, make_user):
    vera = user_of(db, "vera")
    study = add_study(db)
    add_run(db, study_id=study.id, study_role="experiment", study_experiment="exp-1")
    proposed = [
        proposal("C0", rationale="the control"),
        proposal("V1", rationale="x" * 700, status="warned"),
        proposal("V2", rationale=None),  # launched, but no rationale: not tested
        proposal("V3", experiment=None, launch="rejected", status="rejected"),
        proposal("V4", experiment=None),  # proposed, never launched
        proposal("V5", rationale="five"),
        proposal("V6", rationale="six"),
        proposal("V7", rationale="seven"),
    ]
    ledger = {
        "spent_usd": 0.5,
        "budget_usd": 2,
        "l2_by_model": {"a": {"calls": 11}, "b": {"calls": 4}, "c": {}},
    }
    audit = add_audit(
        db,
        study,
        proposed=proposed,
        ledger=ledger,
        manifest={"finished_at": "2026-11-01T12:30:00+00:00"},
        claims=3,
    )
    answer(db, make_user("tess", role="viewer"), study, 1, 2, 3)  # a teammate's answers count for no one else
    begin_blind(db, vera.id, study.id)
    answer(db, vera, study, 1, 3)
    card = get_home(viewer_client)["study"]
    assert card["slug"] == study.slug and card["name"] == "a study" and card["experiment_count"] == 1
    assert card["spent_usd"] == 0.5 and card["budget_usd"] == 2.0
    assert card["audit"] == {"slug": audit.slug, "status": "ready", "stalled": False}
    assert card["ended_at"].startswith("2026-11-01T12:30:00") and card["ready_at"].startswith(
        "2026-11-01T10:00"
    )
    assert card["launches"] == {"total": 7, "rejected": 1}
    assert card["auditor_calls"] == 15
    assert [t["id"] for t in card["tested"]] == ["C0", "V1", "V5", "V6"] and card["more"] == 1
    assert card["tested"][1]["text"] == "x" * 600
    assert card["claims"] == {"total": 3, "answered_by_you": 2} and card["marks"] == [True, False, True]
    assert card["seen"] is False and card["blind"] == "open"
    assert card["has_writeup"] is False and card["new"] is False
    answer(db, vera, study, 2)
    card = get_home(viewer_client)["study"]
    assert card["seen"] is True and card["blind"] == "closed" and card["marks"] == [True, True, True]


@pytest.mark.parametrize(
    ("ledger", "calls"),
    [
        ({}, None),
        ({"l2_by_model": {}}, None),
        ({"l2_by_model": {"a": {"calls": True}}}, None),
        ({"l2_by_model": []}, None),
    ],
)
def test_auditor_calls_null_without_counts(viewer_client, db, ledger, calls):
    add_audit(db, add_study(db), ledger=ledger)
    assert get_home(viewer_client)["study"]["auditor_calls"] is calls


@pytest.mark.parametrize("finished", [None, "", "not a time", 12, "2026-13-01T00:00:00"])
def test_ended_at_null_when_absent_or_malformed(viewer_client, db, finished):
    manifest = {} if finished is None else {"finished_at": finished}
    add_audit(db, add_study(db), manifest=manifest)
    assert get_home(viewer_client)["study"]["ended_at"] is None


def test_a_study_whose_audit_is_not_uploaded(viewer_client, db):
    study = add_study(db, "waiting")
    add_run(db, study_id=study.id, study_role="experiment", study_experiment="exp-1")
    card = get_home(viewer_client)["study"]
    assert card["audit"] is None and card["ended_at"] is None and card["ready_at"] is None
    assert card["tested"] == [] and card["more"] == 0 and card["launches"] == {"total": 0, "rejected": 0}
    assert card["auditor_calls"] is None and card["claims"] == {"total": 0, "answered_by_you": 0}
    assert card["marks"] == [] and card["seen"] is True and card["blind"] == "none"
    assert card["experiment_count"] == 1
    begin_blind(db, user_of(db, "vera").id, study.id)
    card = get_home(viewer_client)["study"]
    assert card["seen"] is False and card["blind"] == "open"


def test_a_study_whose_audit_is_parsing(viewer_client, db):
    study = add_study(db)
    audit = add_audit(
        db,
        study,
        proposed=[proposal("C0")],
        ledger={"l2_by_model": {"a": {"calls": 3}}},
        status="parsing",
        ready_at=None,
    )
    card = get_home(viewer_client)["study"]
    assert card["audit"] == {"slug": audit.slug, "status": "parsing", "stalled": False}
    assert card["tested"] == [] and card["launches"] == {"total": 0, "rejected": 0}
    assert card["auditor_calls"] is None and card["claims"]["total"] == 0 and card["ready_at"] is None


def test_the_newest_study_is_shown(viewer_client, db):
    add_study(db, "older", at=T0)
    newest = add_study(db, "newest", at=T0 + timedelta(days=1))
    add_study(db, "same time, lower id", at=T0)
    assert get_home(viewer_client)["study"]["slug"] == newest.slug


# --- access ---------------------------------------------------------------------------------------


def test_who_may_read_home(new_client, db, make_project, make_user, make_token, bearer, settings):
    make_project("other")
    outsider = new_client("otto", role="viewer", project="other")
    assert outsider.get("/api/projects/default/home").status_code == 404
    assert outsider.get("/api/projects/nosuch/home").status_code == 404
    assert new_client().get("/api/projects/default/home").status_code == 401
    both = make_user("bo", role="viewer")
    make_user("bo", role="viewer", project="other")
    token = make_token(both, project="other")
    assert outsider.get("/api/projects/default/home", headers=bearer(token)).status_code == 404
    assert outsider.get("/api/projects/other/home", headers=bearer(token)).status_code == 200
    # a share link opens no project by slug
    project = make_project("shared")
    caller = share_caller(project, ShareScope(link_id=1, run_id=1))
    with pytest.raises(HTTPException) as refused:
        home.get_home("shared", caller, db, settings)
    assert refused.value.status_code == 404
    # a deleted project is gone
    project.deleted_at = T0
    db.commit()
    admin = new_client("ada", role="admin")
    assert admin.get("/api/projects/shared/home").status_code == 404
    assert admin.get("/api/projects/default/home").status_code == 200
