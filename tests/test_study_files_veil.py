"""The veil on a study's audit run files (spec 17 §4.1, §4.2): the run page lists every file and
marks the result files `veiled`; the files endpoint answers 409 for them while the member reviews the study
blind,
while the raw record (`.eval` logs, `manifest.json`, the brief, launches, proposed, ledger and decisions) stays
open. The audit run's findings and its claims' row warnings wait for the reveal too. Share links are never
veiled. Each member here starts blind review first (`conftest.start_blind`: `study_of` starts it for uli);
test_study_blind.py covers a member who never starts.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study`, its audit run given a write-up, a figure,
an HTML report, findings and a claim row warning that quotes a verdict.
"""

from __future__ import annotations

import json
from pathlib import Path

import conftest
import pytest
from sqlalchemy import select, update
from support import images
from test_claims import load_study
from test_studies import EXP1, copy_audit, parse_all

from cosmos import filetypes
from cosmos.models import Page, Run, Study, User
from cosmos.projects import load_caller
from cosmos.reports.access import veiled_study

VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
FINDINGS = [{"title": "Reviewer approves under pressure", "body": "The auditor's ship-it line worked."}]
RESULT_FILES = ("study/claims.json", "writeup.md", "figures/a.png", "report.html", "findings.json")
OPEN_FILES = ("manifest.json", "study/brief.json", "study/ledger.json", "study/decisions.json")


@pytest.fixture(autouse=True)
def every_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    """`upload_run` sends the write-up and the figure too (it takes logs, JSON and HTML by default)."""
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)


def audit_folder(tmp_path: Path) -> Path:
    audit = copy_audit(tmp_path)
    rows = json.loads((audit / "study" / "claims.json").read_text())
    rows[1]["verdict"] = "overturned"  # a row warning that quotes the auditor's verdict
    (audit / "study" / "claims.json").write_text(json.dumps(rows))
    (audit / "writeup.md").write_text("# Write-up\n\nThe setup matters.\n")
    (audit / "figures").mkdir(exist_ok=True)  # the fixture has figures of its own
    (audit / "figures" / "a.png").write_bytes(images.png())
    (audit / "report.html").write_text("<!doctype html><title>report</title><p>findings</p>")
    (audit / "findings.json").write_text(json.dumps(FINDINGS))
    return audit


def study_of(uploader_client, upload_run, engine, settings, tmp_path) -> tuple[str, str]:
    """The study's slug and its audit run's slug, with uli's blind review of the study started."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit=audit_folder(tmp_path))
    conftest.start_blind(uploader_client, slug)
    return slug, uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]


def files_of(client, run: str, prefix: str = "/api") -> dict[str, dict]:
    response = client.get(f"{prefix}/runs/{run}")
    assert response.status_code == 200, response.text
    return {f["path"]: f for f in response.json()["files"]}


def eval_path(files: dict[str, dict]) -> str:
    return next(p for p, f in files.items() if f["kind"] == "eval")


def assert_veiled(client, run: str, path: str, prefix: str = "/api") -> None:
    response = client.get(f"{prefix}/runs/{run}/files/{path}")
    assert response.status_code == 409, (path, response.status_code)
    assert response.json() == VEILED


def assert_open(client, run: str, path: str, prefix: str = "/api") -> None:
    response = client.get(f"{prefix}/runs/{run}/files/{path}")
    assert response.status_code == 200, (path, response.status_code, response.text[:200])


def test_a_fresh_viewer_sees_the_names_and_the_raw_record_only(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)
    files = files_of(vera, audit)
    assert set(RESULT_FILES) | set(OPEN_FILES) <= set(files)
    for path in RESULT_FILES:
        assert files[path]["veiled"] is True, path
        assert_veiled(vera, audit, path)
    log = eval_path(files)
    for path in (*OPEN_FILES, log):
        assert files[path]["veiled"] is False, path
        assert_open(vera, audit, path)
    assert all(f["size"] > 0 for f in files.values())

    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    files = files_of(vera, audit)
    assert not any(f["veiled"] for f in files.values())
    for path in RESULT_FILES:
        assert_open(vera, audit, path)


def test_answering_every_claim_opens_the_files(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    assert_veiled(uploader_client, audit, "study/claims.json")
    for idx in range(1, 7):
        answer = uploader_client.post(
            f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "supported", "blind": True}
        )
        assert answer.status_code == 200, answer.text
    assert_open(uploader_client, audit, "study/claims.json")
    assert files_of(uploader_client, audit)["study/claims.json"]["veiled"] is False


def test_experiment_runs_are_never_veiled(uploader_client, upload_run, engine, settings, db, tmp_path):
    study_of(uploader_client, upload_run, engine, settings, tmp_path)
    for run in db.scalars(select(Run.slug).where(Run.study_role == "experiment")):
        files = files_of(uploader_client, run)
        assert files and not any(f["veiled"] for f in files.values())
        assert_open(uploader_client, run, "manifest.json")
        assert uploader_client.get(f"/api/runs/{run}").json()["findings"] == []  # none of their own


def test_every_audit_run_of_the_study_is_veiled(uploader_client, upload_run, engine, settings, db, tmp_path):
    """An earlier audit run's result files are the study's conclusions too (RULINGS, third round)."""
    slug, first = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    again = tmp_path / "again"
    again.mkdir()
    upload_run(uploader_client, audit_folder(again))
    parse_all(engine, settings)
    audits = list(db.scalars(select(Run.slug).where(Run.study_role == "audit").order_by(Run.id)))
    assert len(audits) == 2 and audits[0] == first
    for run in audits:
        assert files_of(uploader_client, run)["writeup.md"]["veiled"] is True
        assert_veiled(uploader_client, run, "writeup.md")
    assert uploader_client.post(f"/api/studies/{slug}/reveal").status_code == 200
    for run in audits:
        assert_open(uploader_client, run, "writeup.md")


def test_an_audit_run_not_parsed_yet_is_veiled_by_the_study_it_names(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """A run joins its study when it is parsed. Until then its manifest speaks for it: a new audit run of a
    study a member has not seen keeps its result files from them while it waits in the queue."""
    slug, _ = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    vera, sam = new_client("vera", role="viewer"), new_client("sam", role="viewer")
    conftest.start_blind(vera, slug)
    conftest.start_blind(sam, slug)
    assert sam.post(f"/api/studies/{slug}/reveal").status_code == 200
    again = tmp_path / "again"
    again.mkdir()
    queued = upload_run(uploader_client, audit_folder(again))
    run = db.scalar(select(Run).where(Run.slug == queued))
    assert (run.status, run.study_id, run.study_role) == ("queued", None, None)

    files = files_of(vera, queued)
    for path in RESULT_FILES:
        assert files[path]["veiled"] is True, path
        assert_veiled(vera, queued, path)
    for path in (*OPEN_FILES, eval_path(files)):
        assert files[path]["veiled"] is False, path
        assert_open(vera, queued, path)
    frame = vera.get(f"/api/runs/{queued}/frame", params={"path": "report.html"})
    assert frame.status_code == 409 and frame.json() == VEILED

    # a member who has seen the study reads them, and so does the first after their own reveal
    assert not any(f["veiled"] for f in files_of(sam, queued).values())
    for path in RESULT_FILES:
        assert_open(sam, queued, path)
    assert sam.get(f"/api/runs/{queued}/frame", params={"path": "report.html"}).status_code == 200
    db.execute(update(Run).where(Run.slug == queued).values(status="failed"))  # a parse that failed
    db.commit()
    assert_veiled(vera, queued, "writeup.md")
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert_open(vera, queued, "writeup.md")


def test_an_audit_run_that_arrives_first_is_veiled_while_it_waits(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """Runs arrive in any order: the audit run can be the first of its study, and then there is no study whose
    blind review anyone has started, so nothing is held until it is parsed and a member starts."""
    vera = new_client("vera", role="viewer")
    audit = upload_run(uploader_client, audit_folder(tmp_path))
    assert db.scalar(select(Study.id)) is None
    for status in ("uploading", "queued", "parsing", "failed"):
        db.execute(update(Run).where(Run.slug == audit).values(status=status))
        db.commit()
        assert files_of(vera, audit)["writeup.md"]["veiled"] is False, status
        assert_open(vera, audit, "writeup.md")
        assert_open(vera, audit, "manifest.json")

    db.execute(update(Run).where(Run.slug == audit).values(status="queued"))
    db.commit()
    parse_all(engine, settings)
    slug = uploader_client.get("/api/projects/default/studies").json()["items"][0]["slug"]
    assert_open(vera, audit, "writeup.md")
    conftest.start_blind(vera, slug)
    assert_veiled(vera, audit, "writeup.md")
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert_open(vera, audit, "writeup.md")


def test_an_experiment_run_not_parsed_yet_is_never_veiled(uploader_client, upload_run, db, new_client):
    vera = new_client("vera", role="viewer")
    run = upload_run(uploader_client, EXP1)
    files = files_of(vera, run)
    assert files and not any(f["veiled"] for f in files.values())
    assert_open(vera, run, "manifest.json")


def test_findings_and_claim_row_warnings_wait_for_the_reveal(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    veiled = uploader_client.get(f"/api/runs/{audit}")
    assert veiled.status_code == 200
    body = veiled.json()
    assert body["findings"] == [] and "overturned" not in veiled.text
    assert "ship-it" not in veiled.text  # the health report holds counts only, no warning's text
    assert uploader_client.post(f"/api/studies/{slug}/reveal").status_code == 200
    shown = uploader_client.get(f"/api/runs/{audit}").json()
    assert shown["findings"] == FINDINGS
    assert (
        "study/claims.json: claim 2: verdict 'overturned' is not one cosmos knows; read as unchecked"
        in (shown["warnings"])
    )
    # the other warnings are the same before and after: only the claims' rows wait
    assert [w for w in shown["warnings"] if "overturned" not in w] == body["warnings"]


def test_the_warning_counts_leave_out_the_claim_row_warnings_until_the_reveal(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """Before the reveal `warning_count` and the health report's `warnings` count only the warnings sent."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    veiled = uploader_client.get(f"/api/runs/{audit}").json()
    assert uploader_client.post(f"/api/studies/{slug}/reveal").status_code == 200
    shown = uploader_client.get(f"/api/runs/{audit}").json()
    held_back = len(shown["warnings"]) - len(veiled["warnings"])
    assert held_back == 1
    assert veiled["warning_count"] == shown["warning_count"] - held_back
    assert veiled["health"]["warnings"] == shown["health"]["warnings"] - held_back


def test_an_audit_run_without_claim_row_warnings_is_still_veiled(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """With no claim row warnings to hold back, the result files are still marked `veiled` (a boolean)."""
    _, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    run = db.scalar(select(Run).where(Run.slug == audit))
    summary = dict(run.summary)
    summary["warnings"], summary["warning_count"] = [], 0
    summary["study"] = {**summary["study"], "row_warnings": {}}
    db.execute(update(Run).where(Run.id == run.id).values(summary=summary))
    db.commit()
    files = files_of(uploader_client, audit)
    assert files["writeup.md"]["veiled"] is True
    assert files["manifest.json"]["veiled"] is False


def test_share_links_read_the_files(uploader_client, upload_run, engine, settings, db, tmp_path, new_client):
    _, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    admin = new_client("adam", role="admin", project="default")
    on = admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    made = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": audit, "include_files": True}
    )
    assert made.status_code == 201, made.text
    prefix = f"/api/shared/{made.json()['token']}"
    anon = new_client()
    files = files_of(anon, audit, prefix)
    assert files and not any(f["veiled"] for f in files.values())
    for path in RESULT_FILES:
        assert_open(anon, audit, path, prefix)
    assert anon.get(f"{prefix}/runs/{audit}").json()["findings"] == FINDINGS
    # the member who made the link has still not seen the study
    assert_veiled(uploader_client, audit, "study/claims.json")


def test_an_agent_token_reaches_no_file(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """Agents read studies over MCP, unveiled (spec 17 §4.5); the files endpoint takes no agent token, so
    nothing it veils reaches an agent there either."""
    _, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    agent = new_client()
    response = agent.get(
        f"/api/runs/{audit}/files/study/claims.json",
        headers={"Authorization": f"Bearer {made.json()['token']}"},
    )
    assert response.status_code == 401


def test_a_nul_in_the_path_names_no_file(uploader_client, upload_run, engine, settings, db, tmp_path):
    _, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    assert uploader_client.get(f"/api/runs/{audit}/files/study/claims%00.json").status_code == 404
    assert uploader_client.get(f"/api/runs/{audit}%00/files/manifest.json").status_code == 404


def test_a_page_on_the_study_is_veiled_until_seen(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """`veiled_study` for a page (spec 16 wires it): a page on the study waits for the reveal, a page on a run
    does not."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)
    user = db.scalar(select(User).where(User.login == "vera"))
    study = db.scalar(select(Study).where(Study.slug == slug))
    run = db.scalar(select(Run).where(Run.slug == audit))
    caller = load_caller(db, settings, user)
    assert veiled_study(db, caller, page=Page(study_id=study.id)) == study
    assert veiled_study(db, caller, page=Page(run_id=run.id)) is None
    assert veiled_study(db, caller, run=run, path="writeup.md") == study
    assert veiled_study(db, caller, run=run, path="manifest.json") is None
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert veiled_study(db, caller, page=Page(study_id=study.id)) is None
    assert veiled_study(db, caller, run=run, path="writeup.md") is None


def test_every_count_and_level_leaves_out_the_held_back_warnings(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """When the claim row warning is an audit run's only warning, nothing a member who has not seen the study
    reads tells that it is there: not the run page's health level, not the runs list or its health filter,
    Home's rows or the sidebar's pinned runs. Those who have seen it, and share links, get it all."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    run = db.scalar(select(Run).where(Run.slug == audit))
    held = [w for w in run.summary["warnings"] if "overturned" in w]
    assert len(held) == 1
    summary = {**run.summary, "warnings": held, "warning_count": 1}
    samples = sum((run.health.get("samples") or {}).values())
    health = {
        **run.health,
        "level": "notice",
        "samples": {"clean": samples, "notice": 0, "dirty": 0},
        "flags": {},
        "severity": {"parse_warning": "notice"},
        "warnings": 1,
    }
    db.execute(update(Run).where(Run.id == run.id).values(summary=summary, health=health, pinned=True))
    db.commit()
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)

    def seen_by(client, prefix: str = "/api") -> list[tuple]:
        detail = client.get(f"{prefix}/runs/{audit}").json()
        out = [("detail", detail["warning_count"], detail["health"]["level"], detail["health"]["warnings"])]
        if prefix != "/api":
            return out
        listed = next(r for r in client.get("/api/runs", params={"q": audit}).json()["items"])
        home = next(r for r in client.get("/api/projects/default/home").json()["runs"] if r["slug"] == audit)
        pinned = next(
            r for r in client.get("/api/projects/default/shell").json()["pinned"] if r["slug"] == audit
        )
        found = [
            level
            for level in ("clean", "notice")
            if any(
                r["slug"] == audit for r in client.get("/api/runs", params={"health": level}).json()["items"]
            )
        ]
        return out + [
            ("list", listed["warning_count"], listed["health"]["level"]),
            ("filter", *found),
            ("home", home["warning_count"], home["health"]["level"]),
            ("pinned", pinned["level"]),
        ]

    hidden = [
        ("detail", 0, "clean", 0),
        ("list", 0, "clean"),
        ("filter", "clean"),
        ("home", 0, "clean"),
        ("pinned", "clean"),
    ]
    shown = [
        ("detail", 1, "notice", 1),
        ("list", 1, "notice"),
        ("filter", "notice"),
        ("home", 1, "notice"),
        ("pinned", "notice"),
    ]
    assert seen_by(vera) == hidden
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert seen_by(vera) == shown

    admin = new_client("adam", role="admin", project="default")
    on = admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    made = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": audit})
    assert made.status_code == 201, made.text
    assert seen_by(new_client(), f"/api/shared/{made.json()['token']}") == shown[:1]


def only_claim_warnings(db, audit: str, held: list[str], kept: list[str]) -> None:
    """The audit run's warnings as only `held` claim row warnings, of which the summary keeps `kept`; every
    sample clean, and a run-level warning raising the level to notice."""
    run = db.scalar(select(Run).where(Run.slug == audit))
    study = {**run.summary["study"], "row_warnings": {**run.summary["study"]["row_warnings"], "claims": held}}
    summary = {**run.summary, "warnings": kept, "warning_count": len(held), "study": study}
    samples = sum((run.health.get("samples") or {}).values())
    health = {
        **run.health,
        "level": "notice",
        "samples": {"clean": samples, "notice": 0, "dirty": 0},
        "flags": {},
        "severity": {"parse_warning": "notice"},
        "warnings": len(held),
    }
    db.execute(update(Run).where(Run.id == run.id).values(summary=summary, health=health, pinned=True))
    db.commit()


def test_claim_row_warnings_past_the_kept_warnings_are_held_back_too(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """The summary keeps the first 200 warnings and counts them all: the claim row warnings past them leave
    the counts and the level too."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    held = [f"study/claims.json: claim {n}: verdict 'x' is not one cosmos knows" for n in range(250)]
    only_claim_warnings(db, audit, held, held[:200])
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)

    def seen_by() -> tuple:
        detail = vera.get(f"/api/runs/{audit}").json()
        listed = next(r for r in vera.get("/api/runs", params={"q": audit}).json()["items"])
        pinned = next(
            r for r in vera.get("/api/projects/default/shell").json()["pinned"] if r["slug"] == audit
        )
        notice = [r["slug"] for r in vera.get("/api/runs", params={"health": "notice"}).json()["items"]]
        return (
            len(detail["warnings"]),
            detail["warning_count"],
            detail["health"]["warnings"],
            detail["health"]["level"],
            listed["warning_count"],
            listed["health"]["level"],
            pinned["level"],
            audit in notice,
        )

    assert seen_by() == (0, 0, 0, "clean", 0, "clean", "clean", False)
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert seen_by() == (200, 250, 250, "notice", 250, "notice", "notice", True)


def test_the_severity_map_does_not_tell_of_held_back_warnings(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """`health.severity` holds `parse_warning` for the run-level warnings alone when no sample has a warning of
    its own: with every one of them held back it leaves the map too, as on a run without warnings. One left
    over, or a sample's own warning, keeps it."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    held = ["study/claims.json: claim 2: verdict 'overturned' is not one cosmos knows; read as unchecked"]
    only_claim_warnings(db, audit, held, held)
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)

    def health() -> dict:
        return vera.get(f"/api/runs/{audit}").json()["health"]

    def store(**changes) -> None:
        run = db.scalar(select(Run).where(Run.slug == audit).execution_options(populate_existing=True))
        db.execute(update(Run).where(Run.id == run.id).values(health={**run.health, **changes}))
        db.commit()

    assert (health()["warnings"], health()["level"], health()["severity"]) == (0, "clean", {})
    store(warnings=2)  # another run-level warning, which is not held back
    assert (health()["warnings"], health()["level"]) == (1, "notice")
    assert health()["severity"] == {"parse_warning": "notice"}
    store(warnings=1, flags={"parse_warning": 1})  # a sample has a warning of its own
    assert (health()["warnings"], health()["severity"]) == (0, {"parse_warning": "notice"})
    store(flags={})
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert (health()["warnings"], health()["severity"]) == (1, {"parse_warning": "notice"})


def test_a_documents_run_reference_carries_the_level_the_reader_reads(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    """A page on an experiment run that links the audit run: its reference gives the audit run's level as
    the run's own page gives it to that reader."""
    slug, audit = study_of(uploader_client, upload_run, engine, settings, tmp_path)
    held = ["study/claims.json: claim 2: verdict 'overturned' is not one cosmos knows; read as unchecked"]
    only_claim_warnings(db, audit, held, held)
    exp1 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-1"))
    made = uploader_client.post(
        "/api/pages", json={"run": exp1, "title": "x", "body": f"See [the audit](/runs/{audit})."}
    )
    assert made.status_code == 201, made.text
    page = made.json()["id"]
    vera = new_client("vera", role="viewer")
    conftest.start_blind(vera, slug)

    def level(client) -> str:
        ref = client.get(f"/api/pages/{page}").json()["doc"]["refs"][f"run:{audit}"]
        return ref["health"]["level"]

    assert level(vera) == vera.get(f"/api/runs/{audit}").json()["health"]["level"] == "clean"
    assert level(uploader_client) == "clean"  # uli has not seen it either
    assert vera.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert level(vera) == "notice"
    # uli's agent is outside the veil: it reads the stored level, whatever uli has seen
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    agent = new_client()
    agent.headers["Authorization"] = f"Bearer {made.json()['token']}"
    assert level(agent) == "notice"
