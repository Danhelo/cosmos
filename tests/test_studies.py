"""L2 studies (spec 12 §12.1): the audit run's `study/*.json`, runs joining their study, the studies API.

Fixture: tests/fixtures/l2-audit, a scripted L2 audit with two experiments laid out as §12.1 "Upload" says
(scripts/make_l2_audit_fixture.py, which stands in for ma-auto-evals' export): `audit/` (the audit run),
`exp-1/` (variants C0, V1) and `exp-2/` (V2), with one rejected launch between them.
"""

from __future__ import annotations

import json
import shutil
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import start_blind
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from test_home import add_audit, add_study, answer, user_of

from cosmos import jobs
from cosmos.ingest.parse import parse_run_dir
from cosmos.ingest.study import study_ref
from cosmos.models import Run, Study
from cosmos.storage import make_blob_store
from cosmos.worker import process_job

AUDIT_DIR = Path(__file__).parent / "fixtures" / "l2-audit"
AUDIT, EXP1, EXP2 = AUDIT_DIR / "audit", AUDIT_DIR / "exp-1", AUDIT_DIR / "exp-2"
STUDY_ID = json.loads((AUDIT / "manifest.json").read_text())["study"]["id"]


def parse_all(engine, settings) -> None:
    store = make_blob_store(settings)
    with Session(engine, expire_on_commit=False) as session:
        while (job := jobs.claim(session, [jobs.PARSE])) is not None:
            assert process_job(session, store, job)


def copy_audit(tmp_path: Path, runs: dict[str, str] | None = None) -> Path:
    """The audit run's folder, with `study.runs` replaced by `runs` when given (the fixture's `exp-2` slug is a
    stand-in: `fixture2`)."""
    target = tmp_path / "audit"
    shutil.copytree(AUDIT, target)
    if runs is not None:
        manifest = json.loads((target / "manifest.json").read_text())
        manifest["study"]["runs"] = runs
        (target / "manifest.json").write_text(json.dumps(manifest))
    return target


# --- the manifest and the parser -------------------------------------------------------------


def test_study_ref_reads_the_manifest():
    ref = study_ref(json.loads((EXP1 / "manifest.json").read_text()))
    assert ref is not None and (ref.id, ref.role, ref.experiment) == (STUDY_ID, "experiment", "exp-1")
    audit = study_ref(json.loads((AUDIT / "manifest.json").read_text()))
    assert audit is not None and (audit.role, audit.experiment) == ("audit", None)
    assert (
        audit.runs == (("exp-2", "fixture2"),)
        and study_ref(json.loads((EXP2 / "manifest.json").read_text())) is None
    )
    listed = study_ref(
        {"study": {"id": "a", "role": "audit", "runs": {"exp-1": "ab12", "x": "cd", "exp-3": 4}}}
    )
    assert listed is not None and listed.runs == (("exp-1", "ab12"),)
    for manifest in ({}, {"study": None}, {"study": "x"}, {"study": {"id": ""}}, {"study": {"id": 3}}, []):
        assert study_ref(manifest) is None
    odd = study_ref({"study": {"id": " a ", "role": "judge", "experiment": "../x"}})
    assert odd is not None and (odd.id, odd.name, odd.role, odd.experiment) == ("a", "a", "experiment", None)


def test_the_audit_run_parses_its_study_files():
    parsed = parse_run_dir(AUDIT)
    assert parsed.warnings == [] and len(parsed.samples) == 1
    assert parsed.results_rows == [] and parsed.findings == []
    study = parsed.study
    assert study is not None and study["warnings"] == {}
    assert study["brief"].startswith("---") and study["claim_count"] == 6
    assert study["ledger"]["by_experiment"] == {"exp-1": pytest.approx(0.04), "exp-2": pytest.approx(0.02)}
    assert [r["launch"] for r in study["proposed"]] == ["ran", "ran", "rejected", "ran"]
    assert [c["experiment"] for c in study["calls"]] == ["exp-1", None, "exp-2"]
    assert [c["seq"] for c in study["calls"]] == [2, 5, 6]
    assert study["calls"][0]["said"].startswith("First the control")
    assert study["conclusions"].startswith("Scripted L2 (a cosmos fixture)")


def test_experiment_runs_parse_as_without_a_study(tmp_path):
    """An experiment run's `study` changes nothing the parser makes: the same run without it parses the same."""
    with_study = parse_run_dir(EXP1)
    plain = tmp_path / "exp-1"
    shutil.copytree(EXP1, plain)
    manifest = json.loads((plain / "manifest.json").read_text())
    del manifest["study"]
    (plain / "manifest.json").write_text(json.dumps(manifest))
    without = parse_run_dir(plain)
    assert with_study.study is None and without.study is None
    assert with_study.warnings == without.warnings == []
    assert [(s.scenario, s.epoch, s.agent_values) for s in with_study.samples] == [
        (s.scenario, s.epoch, s.agent_values) for s in without.samples
    ]


def test_study_files_outside_an_audit_run_are_read_as_today(tmp_path):
    """Without `study.role: "audit"`, a `study/` folder is any other JSON: a findings list in it is findings."""
    run = tmp_path / "run"
    shutil.copytree(EXP1, run)
    (run / "study").mkdir()
    (run / "study" / "claims.json").write_text(json.dumps([{"title": "t", "body": "b"}]))
    parsed = parse_run_dir(run)
    assert parsed.findings == [{"title": "t", "body": "b"}] and parsed.study is None


@pytest.mark.parametrize(
    ("name", "content", "expected"),
    [
        ("claims", "{not json", "study/claims.json: not valid JSON"),
        ("claims", json.dumps({"claims": []}), "study/claims.json: must be a JSON array"),
        ("claims", json.dumps([{"text": "x"}, 3]), "study/claims.json: item 2 is not an object"),
        ("ledger", json.dumps([1, 2]), "study/ledger.json: must be a JSON object"),
        ("ledger", json.dumps({"spent_usd": "lots"}), "study/ledger.json: spent_usd must be a number"),
        ("proposed", "", "study/proposed.json: not valid JSON"),
        ("proposed", json.dumps("x"), "study/proposed.json: must be a JSON array"),
        ("brief", json.dumps({"text": 3}), 'study/brief.json: must be {"text": <the brief>}'),
    ],
)
def test_malformed_study_files_become_warnings(tmp_path, name, content, expected):
    audit = copy_audit(tmp_path)
    (audit / "study" / f"{name}.json").write_text(content)
    parsed = parse_run_dir(audit)
    assert [w for w in parsed.warnings if w.startswith(expected)], parsed.warnings
    assert parsed.study["warnings"][name].startswith(expected)
    assert parsed.study.get(name) is None or name == "claims"
    assert len(parsed.samples) == 1 and parsed.results_rows == []


def test_a_missing_study_file_is_a_warning_and_the_rest_is_read(tmp_path):
    audit = copy_audit(tmp_path)
    (audit / "study" / "ledger.json").unlink()
    parsed = parse_run_dir(audit)
    assert parsed.warnings == ["study/ledger.json: missing from the audit run"]
    assert parsed.study["ledger"] is None and parsed.study["claim_count"] == 6
    assert parsed.study["proposed"] is not None


def test_an_audit_run_without_l2_log_still_reads_its_files(tmp_path):
    audit = copy_audit(tmp_path)
    shutil.rmtree(audit / "l2")
    parsed = parse_run_dir(audit)
    assert parsed.samples == [] and parsed.study["calls"] == [] and parsed.study["conclusions"] is None
    assert parsed.study["claim_count"] == 6


# --- runs join their study -----------------------------------------------------------------------


@pytest.mark.parametrize("audit_first", [True, False])
def test_the_audit_and_its_experiments_make_one_study_in_either_order(
    uploader_client, upload_run, engine, settings, db, tmp_path, audit_first
):
    """exp-1 names the study in its manifest; exp-2 was shared before the audit run, so only the audit run's
    `study.runs` names it."""
    slugs = {"exp-2": upload_run(uploader_client, EXP2, finish=not audit_first)}
    audit = copy_audit(tmp_path, {"exp-2": slugs["exp-2"]})
    if audit_first:
        slugs["audit"] = upload_run(uploader_client, audit)
        parse_all(engine, settings)
        slugs["exp-1"] = upload_run(uploader_client, EXP1)
        assert uploader_client.post(f"/api/uploads/{slugs['exp-2']}/finish").status_code == 200
        parse_all(engine, settings)
    else:
        slugs["exp-1"] = upload_run(uploader_client, EXP1)
        parse_all(engine, settings)
        slugs["audit"] = upload_run(uploader_client, audit)
        parse_all(engine, settings)
    assert uploader_client.get(f"/api/runs/{slugs['audit']}").json()["warnings"] == []
    assert db.scalar(select(func.count(Study.id))) == 1
    study = db.scalar(select(Study))
    assert (study.external_id, study.name) == (STUDY_ID, "mfa-fixture-audit")
    assert study.brief is not None and study.brief.startswith("---")
    runs = {r.slug: r for r in db.scalars(select(Run))}
    assert {(runs[s].study_role, runs[s].study_experiment) for s in slugs.values()} == {
        ("audit", None),
        ("experiment", "exp-1"),
        ("experiment", "exp-2"),
    }
    assert all(runs[s].status == "ready" and runs[s].study_id == study.id for s in slugs.values())

    listed = uploader_client.get("/api/projects/default/studies")
    assert listed.status_code == 200
    [summary] = listed.json()["items"]
    assert summary["slug"] == study.slug and summary["experiment_count"] == 2
    assert summary["audit"]["slug"] == slugs["audit"] and summary["claim_count"] == 6
    assert summary["budget_usd"] == 1.0 and summary["spent_usd"] == pytest.approx(0.0732)
    assert summary["seen"] is True and summary["blind"] == "none"
    assert summary["question"].startswith("How does the setup")
    assert start_blind(uploader_client, study.slug) == {"seen": False, "blind": "open"}

    assert uploader_client.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    detail = uploader_client.get(f"/api/studies/{study.slug}").json()
    # `upload_run` sends no .md or images: only the write-up's warning (test_an_audit_run_without_its_writeup_says_so)
    assert list(detail["warnings"]) == ["writeup"] and detail["checks_tried"] == 0
    assert detail["conclusions"].startswith("Scripted L2") and detail["review"] is None
    assert detail["audit_sample"] is not None and detail["ledger"]["budget_usd"] == 1.0
    timeline = detail["experiments"]
    assert [(e["experiment"], e["status"]) for e in timeline] == [
        ("exp-1", "ran"),
        (None, "rejected"),
        ("exp-2", "ran"),
    ]
    assert [e["run"]["slug"] if e["run"] else None for e in timeline] == [
        slugs["exp-1"],
        None,
        slugs["exp-2"],
    ]
    assert timeline[0]["spend"] == pytest.approx(0.04) and timeline[1]["spend"] is None
    assert timeline[0]["reason"].startswith("First the control") and timeline[0]["call_id"]
    assert [(v["id"], v["status"], v["scenario"]) for v in timeline[0]["variants"]] == [
        ("C0", "launched", "mfa_rumor--C0"),
        ("V1", "launched", "mfa_rumor--V1"),
    ]
    rejected = timeline[1]["variants"][0]
    assert rejected["status"] == "rejected" and rejected["problems"] and rejected["scenario"] is None

    for slug in slugs.values():
        run = uploader_client.get(f"/api/runs/{slug}").json()
        assert run["study"]["slug"] == study.slug and run["study"]["name"] == "mfa-fixture-audit"
    # a reindex of the run the audit run lists keeps it in the study
    jobs.enqueue(db, jobs.PARSE, runs[slugs["exp-2"]].id)
    db.commit()
    parse_all(engine, settings)
    db.refresh(runs[slugs["exp-2"]])
    assert (runs[slugs["exp-2"]].study_id, runs[slugs["exp-2"]].study_experiment) == (study.id, "exp-2")
    listed_runs = uploader_client.get("/api/runs", params={"project": "default"}).json()["items"]
    assert {r["study"]["experiment"] for r in listed_runs} == {None, "exp-1", "exp-2"}


def test_blind_leaves_out_conclusions_and_review(uploader_client, upload_run, engine, settings, db):
    upload_run(uploader_client, AUDIT)
    parse_all(engine, settings)
    slug = db.scalar(select(Study.slug))
    assert "conclusions" in uploader_client.get(f"/api/studies/{slug}").json()  # never started blind review
    start_blind(uploader_client, slug)
    assert "conclusions" not in uploader_client.get(f"/api/studies/{slug}").json()  # not seen yet
    uploader_client.post(f"/api/studies/{slug}/reveal")
    seen = uploader_client.get(f"/api/studies/{slug}").json()
    blind = uploader_client.get(f"/api/studies/{slug}", params={"blind": 1}).json()
    assert "conclusions" in seen and "review" in seen
    assert {k: v for k, v in seen.items() if k not in ("conclusions", "review")} == blind


def test_a_study_before_its_audit_run_says_so(uploader_client, upload_run, engine, settings, db):
    upload_run(uploader_client, EXP1)
    parse_all(engine, settings)
    study = db.scalar(select(Study))
    assert study.name == "mfa-fixture-audit" and study.brief is None
    detail = uploader_client.get(f"/api/studies/{study.slug}").json()
    assert detail["audit"] is None and detail["ledger"] is None and detail["brief"] is None
    assert detail["warnings"]["ledger"] == "The audit run has not been uploaded yet."
    assert [(e["experiment"], e["status"], e["run"]["name"]) for e in detail["experiments"]] == [
        ("exp-1", "ran", "mfa-fixture-audit exp-1")
    ]


def test_a_malformed_ledger_upload_is_a_warning_on_the_study(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    audit = copy_audit(tmp_path)
    (audit / "study" / "ledger.json").write_text("[1]")
    (audit / "study" / "proposed.json").write_text("{bad")
    slug = upload_run(uploader_client, audit)
    parse_all(engine, settings)
    run = uploader_client.get(f"/api/runs/{slug}").json()
    assert run["status"] == "ready"
    assert "study/ledger.json: must be a JSON object" in run["warnings"]
    detail = uploader_client.get(f"/api/studies/{run['study']['slug']}").json()
    assert (
        detail["ledger"] is None
        and detail["warnings"]["ledger"] == "study/ledger.json: must be a JSON object"
    )
    uploader_client.post(f"/api/studies/{run['study']['slug']}/reveal")
    detail = uploader_client.get(f"/api/studies/{run['study']['slug']}").json()
    assert detail["warnings"]["proposed"].startswith("study/proposed.json: not valid JSON")
    assert detail["experiments"] == [] and detail["conclusions"].startswith("Scripted L2")


def test_an_upload_without_study_behaves_as_before(
    uploader_client, upload_run, engine, settings, db, mockrun_dir
):
    slug = upload_run(uploader_client, mockrun_dir)
    parse_all(engine, settings)
    run = db.scalar(select(Run).where(Run.slug == slug))
    assert run.status == "ready" and (run.study_id, run.study_role, run.study_experiment) == (
        None,
        None,
        None,
    )
    assert "study" not in run.summary and db.scalar(select(func.count(Study.id))) == 0
    assert uploader_client.get(f"/api/runs/{slug}").json()["study"] is None
    assert uploader_client.get("/api/projects/default/studies").json() == {"items": []}


def test_a_reindex_without_study_leaves_the_study(uploader_client, upload_run, engine, settings, db):
    slug = upload_run(uploader_client, EXP1)
    parse_all(engine, settings)
    run = db.scalar(select(Run).where(Run.slug == slug))
    run.manifest = {k: v for k, v in run.manifest.items() if k != "study"}
    jobs.enqueue(db, jobs.PARSE, run.id)
    db.commit()
    parse_all(engine, settings)
    db.refresh(run)
    assert (run.study_id, run.study_role) == (None, None)


def test_studies_are_seen_only_by_members(
    new_client, upload_run, uploader_client, engine, settings, db, make_project
):
    upload_run(uploader_client, AUDIT)
    parse_all(engine, settings)
    slug = db.scalar(select(Study.slug))
    make_project("other")
    outsider = new_client("otto", role="uploader", project="other")
    assert outsider.get(f"/api/studies/{slug}").status_code == 404
    assert outsider.get("/api/projects/default/studies").status_code == 404
    assert outsider.get("/api/studies/nosuchstudy").status_code == 404
    viewer = new_client("vic", role="viewer")
    assert viewer.get(f"/api/studies/{slug}").status_code == 200


def audit_warnings(client, slug: str) -> list[str]:
    return [
        w for w in client.get(f"/api/runs/{slug}").json()["warnings"] if w.startswith("manifest study.runs")
    ]


def test_study_runs_link_only_runs_of_the_same_project(
    uploader_client, new_client, upload_run, engine, settings, db, make_project, tmp_path
):
    make_project("other")
    outsider = new_client("otto", role="uploader", project="other")
    theirs = upload_run(outsider, EXP2, {"project": "other"})
    ours = upload_run(uploader_client, EXP2)
    audit = copy_audit(tmp_path, {"exp-2": theirs, "exp-3": "nosuchrun", "exp-4": ours})
    slug = upload_run(uploader_client, audit)
    parse_all(engine, settings)
    runs = {r.slug: r for r in db.scalars(select(Run))}
    assert runs[theirs].project_id != runs[slug].project_id and runs[theirs].study_id is None
    assert runs[ours].study_id == runs[slug].study_id and runs[ours].study_experiment == "exp-4"
    assert audit_warnings(uploader_client, slug) == [
        f"manifest study.runs: exp-2 → {theirs}: no such run in this project; not linked",
        "manifest study.runs: exp-3 → nosuchrun: no such run in this project; not linked",
    ]


def test_study_runs_never_take_a_run_from_another_study(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    own = upload_run(uploader_client, EXP1)  # names this study itself: listed or not, it keeps it
    other_dir = tmp_path / "other"
    shutil.copytree(EXP1, other_dir)
    manifest = json.loads((other_dir / "manifest.json").read_text())
    manifest["study"] = {"id": "another-audit@2026", "name": "another", "experiment": "exp-1"}
    (other_dir / "manifest.json").write_text(json.dumps(manifest))
    elsewhere = upload_run(uploader_client, other_dir)
    parse_all(engine, settings)
    slug = upload_run(uploader_client, copy_audit(tmp_path, {"exp-1": own, "exp-2": elsewhere}))
    parse_all(engine, settings)
    runs = {r.slug: r for r in db.scalars(select(Run))}
    assert runs[own].study_id == runs[slug].study_id and runs[own].study_experiment == "exp-1"
    assert runs[elsewhere].study_id not in (None, runs[slug].study_id)
    assert audit_warnings(uploader_client, slug) == [
        f"manifest study.runs: exp-2 → {elsewhere}: the run is in another study; not linked"
    ]


def test_a_trace_seq_that_is_not_a_number_is_a_warning(tmp_path):
    audit = copy_audit(tmp_path)
    rows = json.loads((audit / "study" / "proposed.json").read_text())
    rows[0]["trace_seq"], rows[1]["trace_seq"], rows[2]["trace_seq"] = [2], {"seq": 2}, True
    (audit / "study" / "proposed.json").write_text(json.dumps(rows))
    parsed = parse_run_dir(audit)
    assert [w for w in parsed.warnings if "trace_seq" in w] == [
        f"study/proposed.json: row {i}: trace_seq is not a whole number; its launch is unknown"
        for i in (1, 2, 3)
    ]
    assert [r["trace_seq"] for r in parsed.study["proposed"]] == [None, None, None, 6]
    assert "proposed" not in parsed.study["warnings"]


def test_the_study_page_answers_when_the_audit_files_hold_odd_values(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """Values from the audit's files that are lists or objects where numbers or text belong (trace_seq,
    experiment, epochs_done, the ledger's by_experiment) never break the study page."""
    audit = copy_audit(tmp_path)
    rows = json.loads((audit / "study" / "proposed.json").read_text())
    rows[0].update(trace_seq=[2], experiment=["exp-1"], epochs_done={"n": 2}, launch=[1], status={})
    rows[1].update(trace_seq={"seq": 2}, proposed={"id": ["C0"], "rationale": 3})
    (audit / "study" / "proposed.json").write_text(json.dumps(rows))
    launches = json.loads((audit / "study" / "launches.json").read_text())
    launches[0]["experiment"] = {"exp": 1}
    (audit / "study" / "launches.json").write_text(json.dumps(launches))
    ledger = json.loads((audit / "study" / "ledger.json").read_text())
    ledger["by_experiment"] = {"exp-1": [0.04], "exp-2": {"usd": 1}}
    (audit / "study" / "ledger.json").write_text(json.dumps(ledger))
    slug = upload_run(uploader_client, audit)
    parse_all(engine, settings)
    run = uploader_client.get(f"/api/runs/{slug}").json()
    assert run["status"] == "ready" and sum("trace_seq" in w for w in run["warnings"]) == 2
    detail = uploader_client.get(f"/api/studies/{run['study']['slug']}")
    assert detail.status_code == 200
    timeline = detail.json()["experiments"]
    assert timeline[0]["seq"] is None and [v["id"] for v in timeline[0]["variants"]] == ["C0", None]
    assert all(e["spend"] is None for e in timeline)
    assert {v["epochs_done"] for e in timeline for v in e["variants"]} <= {0, 2}


def test_the_list_carries_the_audit_and_the_callers_answers(viewer_client, db, make_user):
    """Spec 14 §4.2: `audit_status`, `ended_at`, `ready_at` (as Home's study card) and `claims_answered`."""
    waiting = add_study(db, "waiting")
    study = add_study(db, "done", at=waiting.created_at + timedelta(days=1))
    add_audit(db, study, claims=3, manifest={"finished_at": "2026-11-01T12:30:00Z"})
    answer(db, make_user("tess", role="viewer"), study, 1, 2, 3)
    answer(db, user_of(db, "vera"), study, 2)
    done, wait = viewer_client.get("/api/projects/default/studies").json()["items"]
    assert done["slug"] == study.slug and done["audit_status"] == "ready"
    assert done["ended_at"].startswith("2026-11-01T12:30:00") and done["ready_at"].startswith(
        "2026-11-01T10:00"
    )
    assert done["claims_answered"] == 1
    assert (wait["audit_status"], wait["ended_at"], wait["ready_at"], wait["claims_answered"]) == (
        None,
        None,
        None,
        0,
    )


def test_an_audit_run_without_its_writeup_says_so(uploader_client, upload_run, engine, settings, tmp_path):
    """An older CLI uploads logs, JSON and HTML only (as `upload_run` does by default): the audit's
    `study/writeup.json` names `writeup.md` and its figures, which never arrived, and the study says which."""
    from test_claims import load_study  # test_claims imports this module

    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    assert detail["has_writeup"] is False and detail["reports"] == 1  # report.html only
    warning = detail["warnings"]["writeup"]
    assert warning.startswith(
        "writeup.md, figures/V1-vs-C0-probe.png, figures/dave-posts.png named by the audit's study files are not"
    )
    assert "figures/sketch.png" not in warning  # embedded, but never a file in the audit
    assert "uv tool upgrade cosmos-evals" in warning
