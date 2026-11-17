"""A study's current audit run (spec 16 §4.10): the newest ready audit run, which the study's summary, page,
claims, name and brief all follow; and the public study context the write-up's references resolve through
(spec 16 §4.4).

Fixture: tests/fixtures/l2-audit (see tests/test_studies.py).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import conftest
import pytest
from conftest import start_blind
from sqlalchemy import func, select
from test_studies import EXP1, EXP2, copy_audit, parse_all

from cosmos import filetypes, jobs
from cosmos.claims import StudyContext, load_study, refresh_claims, resolve_ref
from cosmos.models import Claim, ClaimReview, Run, Sample, Study
from cosmos.studies import current_audit, link_study

T0 = datetime(2026, 11, 1, tzinfo=UTC)


@pytest.fixture(autouse=True)
def every_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    """`upload_run` sends the write-up and the figures too, as today's CLI does: no `writeup` warning."""
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)


def run(id: int, status: str = "ready", ready: int | None = 0, role: str | None = "audit", **fields) -> Run:
    return Run(
        id=id,
        status=status,
        study_role=role,
        ready_at=None if ready is None else T0 + timedelta(hours=ready),
        **fields,
    )


def test_the_newest_ready_audit_run_is_current():
    assert current_audit([]) is None
    first, second = run(1, ready=0), run(2, ready=5)
    assert current_audit([second, first]) is second
    # by ready_at, then id
    assert current_audit([run(9, ready=1), second, run(3, ready=5)]).id == 3
    # still parsing, failed, deleted, or not an audit run: never current
    assert current_audit([first, run(4, status="parsing", ready=None)]) is first
    assert current_audit([first, run(5, status="failed", ready=None)]) is first
    assert current_audit([first, run(6, ready=9, deleted_at=T0)]) is first
    assert current_audit([first, run(7, ready=9, role="experiment")]) is first
    # a reindex keeps the first ready_at, so a reindexed older audit run stays older
    assert current_audit([run(8, status="parsing", ready=0)]) is None


def audit_copy(tmp_path: Path, name: str, exp2: str, *, name_as: str, brief: str, claims: int) -> Path:
    """The fixture's audit run under `tmp_path/name`, with its study's name, brief and number of claims set."""
    folder = copy_audit(tmp_path / name, {"exp-2": exp2})
    manifest = json.loads((folder / "manifest.json").read_text())
    manifest["study"]["name"] = name_as
    manifest["name"] = f"{name_as} audit"
    (folder / "manifest.json").write_text(json.dumps(manifest))
    (folder / "study" / "brief.json").write_text(json.dumps({"text": brief}))
    kept = json.loads((folder / "study" / "claims.json").read_text())[:claims]
    (folder / "study" / "claims.json").write_text(json.dumps(kept))
    return folder


def by_slug(db, slug: str) -> Run:
    return db.scalar(select(Run).where(Run.slug == slug))


def test_the_study_follows_its_current_audit_run(uploader_client, upload_run, engine, settings, db, tmp_path):
    exp2 = upload_run(uploader_client, EXP2)
    upload_run(uploader_client, EXP1)
    parse_all(engine, settings)
    first = upload_run(
        uploader_client, audit_copy(tmp_path, "a", exp2, name_as="first", brief="first brief", claims=6)
    )
    parse_all(engine, settings)
    study = db.scalar(select(Study))
    assert (study.name, study.brief) == ("first", "first brief")

    second = upload_run(
        uploader_client, audit_copy(tmp_path, "b", exp2, name_as="second", brief="second brief", claims=4)
    )
    parse_all(engine, settings)
    db.expire_all()
    assert db.scalar(select(func.count(Study.id))) == 1
    assert (study.name, study.brief) == ("second", "second brief")
    assert db.scalar(select(func.count(Claim.id))) == 4
    summary = uploader_client.get("/api/projects/default/studies").json()["items"][0]
    assert summary["audit"]["slug"] == second and summary["claim_count"] == 4
    assert summary["name"] == "second"
    detail = uploader_client.get(f"/api/studies/{study.slug}").json()
    assert (
        detail["audit"]["slug"] == second and detail["warnings"] == {} and detail["brief"] == "second brief"
    )
    sample = db.get(Sample, detail["audit_sample"])
    assert sample is not None and sample.run_id == by_slug(db, second).id
    # both audit runs stay linked to the study
    assert {by_slug(db, s).study_id for s in (first, second)} == {study.id}

    # a reindex of the older audit run keeps its first ready_at: the newer one stays current
    jobs.enqueue(db, jobs.PARSE, by_slug(db, first).id)
    db.commit()
    parse_all(engine, settings)
    db.expire_all()
    assert (study.name, study.brief) == ("second", "second brief")
    assert db.scalar(select(func.count(Claim.id))) == 4

    # a newer audit upload that is still parsing replaces nothing, not even while it is being loaded
    third = upload_run(uploader_client, audit_copy(tmp_path, "c", exp2, name_as="third", brief="x", claims=2))
    parsing = by_slug(db, third)
    parsing.status = "parsing"
    assert link_study(db, parsing, {"brief": "third brief"}) == []
    assert parsing.study_id == study.id and (study.name, study.brief) == ("second", "second brief")
    db.commit()
    assert refresh_claims(db, study.id) == 4
    db.commit()
    assert (study.name, study.brief) == ("second", "second brief")
    summary = uploader_client.get("/api/projects/default/studies").json()["items"][0]
    assert summary["audit"]["slug"] == second and summary["claim_count"] == 4
    assert uploader_client.get(f"/api/studies/{study.slug}").json()["warnings"] == {}


def test_a_study_whose_only_audit_run_is_parsing_says_so(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    exp2 = upload_run(uploader_client, EXP2)
    parse_all(engine, settings)
    slug = upload_run(uploader_client, audit_copy(tmp_path, "a", exp2, name_as="only", brief="b", claims=6))
    audit = by_slug(db, slug)
    audit.status = "parsing"
    link_study(db, audit, {"brief": "b"})
    db.commit()
    study = db.scalar(select(Study))
    assert study.name == "only"
    assert refresh_claims(db, study.id) is None
    detail = uploader_client.get(f"/api/studies/{study.slug}").json()
    assert detail["audit"] == {"slug": slug, "name": "only audit", "status": "parsing"}
    assert detail["warnings"]["ledger"] == "The audit run is parsing."
    assert load_study(db, study) is None


def test_load_study_resolves_references_for_every_target(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    exp2 = upload_run(uploader_client, EXP2)
    parse_all(engine, settings)
    upload_run(uploader_client, copy_audit(tmp_path, {"exp-2": exp2}))
    upload_run(uploader_client, EXP1)
    parse_all(engine, settings)
    study = db.scalar(select(Study))
    ctx = load_study(db, study)
    assert isinstance(ctx, StudyContext)
    assert ctx.audit.slug == current_audit(db.scalars(select(Run))).slug
    # a bare `call 4` gets cells for each target, each saying which
    every = resolve_ref(ctx, {"call": 4}, None)["resolved"]
    targets = list(dict.fromkeys(c["target"] for c in every["cells"]))
    assert every["kind"] == "cells" and len(targets) > 1
    for target in targets:
        one = resolve_ref(ctx, {"call": 4}, [target])["resolved"]
        assert one["cells"] == [c for c in every["cells"] if c["target"] == target]
        assert resolve_ref(ctx, {"call": 4}, [target, target])["resolved"]["cells"] == one["cells"]
    # a claim's citation is the same reference with the claim's target
    claim = db.scalar(select(Claim).where(Claim.idx == 1))
    assert (
        claim.citations[0]["resolved"]["cells"]
        == resolve_ref(ctx, {"call": 4}, ["dave"])["resolved"]["cells"]
    )
    assert resolve_ref(ctx, {"call": 4}, [])["resolved"]["cells"] == []
    post = resolve_ref(ctx, {"variant": "V1", "epoch": 2, "post": 9999}, None)
    assert post["resolved"] is None and post["reason"] == "V1 epoch 2 has no post 9999"
    assert resolve_ref(ctx, "call 4", None)["reason"] == "not a call or a post"


def test_an_answer_stays_with_its_claim_only_while_the_claim_reads_the_same(
    uploader_client, viewer_client, upload_run, engine, settings, db, tmp_path
):
    """Answers are kept by idx across audit runs (spec 17 §4.1); a newer audit run whose claim at an answered
    idx says something else drops the answers to it, so no one is shown it as answered or scored on it."""
    exp2 = upload_run(uploader_client, EXP2)
    upload_run(uploader_client, EXP1)
    parse_all(engine, settings)
    upload_run(uploader_client, audit_copy(tmp_path, "a", exp2, name_as="s", brief="b", claims=6))
    parse_all(engine, settings)
    study = db.scalar(select(Study))
    start_blind(viewer_client, study.slug)
    for idx in (1, 3):
        answered = viewer_client.post(
            f"/api/studies/{study.slug}/claims/{idx}/reviews", json={"judgement": "supported", "blind": True}
        )
        assert answered.status_code == 200, answered.text

    newer = audit_copy(tmp_path, "b", exp2, name_as="s", brief="b", claims=6)
    rows = json.loads((newer / "study" / "claims.json").read_text())
    rows[0]["verdict"], rows[0]["reasons"] = "lead", ["read again"]  # same claim, a new verdict
    rows[2] = {**rows[2], "kind": "other", "text": "Something else entirely.", "verdict": "unchecked"}
    (newer / "study" / "claims.json").write_text(json.dumps(rows))
    upload_run(uploader_client, newer)
    parse_all(engine, settings)
    db.expire_all()

    items = {c["idx"]: c for c in viewer_client.get(f"/api/studies/{study.slug}/claims").json()["items"]}
    assert items[3]["veiled"] is True and items[3]["mine"] is None
    assert not {"verdict", "reasons", "people"} & set(items[3])
    assert items[1]["veiled"] is False and items[1]["mine"]["blind"] is True
    assert items[1]["verdict"] == "lead"
    assert viewer_client.get(f"/api/studies/{study.slug}").json()["claims_answered"] == 1
    assert uploader_client.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    for idx in (1, 3):
        posted = uploader_client.post(
            "/api/comments", json={"target_type": "claim", "target_id": f"{study.slug}:{idx}", "body": "x"}
        )
        assert posted.status_code == 201, posted.text
    for idx, status in ((1, 200), (3, 404)):  # a veiled thread is told apart from none by no one
        thread = viewer_client.get(
            "/api/comments", params={"target_type": "claim", "target_id": f"{study.slug}:{idx}"}
        )
        assert thread.status_code == status
    three = db.scalar(select(Claim).where(Claim.study_id == study.id, Claim.idx == 3))
    assert db.scalar(select(func.count(ClaimReview.id)).where(ClaimReview.claim_id == three.id)) == 0
