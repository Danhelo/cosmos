"""The palette's search (docs/specs/14 §4.2): `GET /api/projects/{slug}/find`, its five groups, how each ranks
and what it leaves out, and its time on a project of 100,000 samples."""

from __future__ import annotations

import time
from datetime import timedelta

from conftest import begin_blind
from sqlalchemy import text
from sqlalchemy.orm import Session
from test_home import T0, add_audit, add_run, add_study, answer, user_of

from cosmos.ingest.load import MAX_SUMMARY_FINDINGS
from cosmos.models import Highlight, Run, Sample

EMPTY = {"studies": [], "runs": [], "samples": [], "findings": [], "highlights": []}


def find(client, q: str, slug: str = "default", **params) -> dict:
    response = client.get(f"/api/projects/{slug}/find", params={"q": q, **params})
    assert response.status_code == 200, response.text
    return response.json()


def add_sample(db: Session, run: Run, scenario: str = "s", condition: str = "c", **fields) -> Sample:
    sample = Sample(
        run_id=run.id,
        scenario=scenario,
        condition=condition,
        epoch=fields.pop("epoch", 1),
        sample_id=fields.pop("sample_id", "x"),
        **fields,
    )
    db.add(sample)
    db.commit()
    return sample


def add_highlight(db: Session, sample: Sample, quote: str = "", note: str = "", **fields) -> Highlight:
    highlight = Highlight(
        project_id=1,
        run_id=sample.run_id,
        sample_id=sample.id,
        branch_key="main",
        seq_from=2,
        seq_to=4,
        quote=quote,
        note=note,
        agent="alice",
        created_at=fields.pop("at", T0),
        **fields,
    )
    db.add(highlight)
    db.commit()
    return highlight


def test_short_long_and_blank_queries(viewer_client):
    assert find(viewer_client, "") == EMPTY
    assert find(viewer_client, "  a  ") == EMPTY
    assert find(viewer_client, " " + "a" * 200 + " ") == EMPTY
    response = viewer_client.get("/api/projects/default/find", params={"q": "a" * 201})
    assert response.status_code == 422


def test_digits_beyond_ascii_and_nul_find_safely(viewer_client, db):
    run = add_run(db, name="a²b")
    add_sample(db, run, scenario="x²²")
    found = find(viewer_client, "²²")
    assert [s["scenario"] for s in found["samples"]] == ["x²²"]
    assert find(viewer_client, "a\x00b") == EMPTY
    assert [r["slug"] for r in find(viewer_client, "a²", run="r\x00")["runs"]] == [run.slug]


def test_studies(viewer_client, db, make_project):
    older = add_study(db, "Rumor spread", at=T0)
    newer = add_study(db, "Spread of a rumor", at=T0 + timedelta(days=1))
    prefix = add_study(db, "rumor first", at=T0)
    add_study(db, "rumor elsewhere", project_id=make_project("other").id)
    for i in range(3):
        add_study(db, f"more rumors {i}", at=T0 - timedelta(days=1))
    found = find(viewer_client, "RUMOR")["studies"]
    assert [s["slug"] for s in found] == [prefix.slug, older.slug, newer.slug]
    assert found[0] == {"slug": prefix.slug, "name": "rumor first", "url": f"/studies/{prefix.slug}"}


def test_runs(viewer_client, db):
    a = add_run(db, name="nightly sweep", at=T0 + timedelta(hours=1), summary={"samples": 12})
    b = add_run(db, name="Sweep two", at=T0, status="parsing")
    c = add_run(db, name="other", slug="sweepslug", at=T0 + timedelta(hours=2))
    add_run(db, name="sweep gone", deleted_at=T0)
    found = find(viewer_client, "sweep")["runs"]
    assert [r["slug"] for r in found] == [b.slug, c.slug, a.slug]
    assert found[2] == {
        "slug": a.slug,
        "name": "nightly sweep",
        "status": "ready",
        "samples": 12,
        "url": f"/runs/{a.slug}",
    }
    assert found[0]["samples"] == 0
    for i in range(6):
        add_run(db, name=f"sweep {i}")
    assert len(find(viewer_client, "sweep")["runs"]) == 5


def test_samples(viewer_client, db):
    old = add_run(db, at=T0)
    new = add_run(db, at=T0 + timedelta(hours=1))
    parsing = add_run(db, status="parsing", at=T0 + timedelta(hours=2))
    gone = add_run(db, deleted_at=T0)
    in_old = add_sample(db, old, scenario="mfa_rumor", condition="l1", id=424242)
    in_new = add_sample(db, new, scenario="the_rumor", condition="l1")
    by_id = add_sample(db, new, scenario="x", sample_id="rumor-7")
    add_sample(db, parsing, scenario="rumor")
    add_sample(db, gone, scenario="rumor")
    found = find(viewer_client, "rumor")["samples"]
    # no prefix match here: the newest run first, then the id
    assert [s["id"] for s in found] == [in_new.id, by_id.id, in_old.id]
    assert found[0] == {
        "id": in_new.id,
        "run": new.slug,
        "run_name": new.name,
        "scenario": "the_rumor",
        "condition": "l1",
        "epoch": 1,
        "sample_id": "x",
        "url": f"/samples/{in_new.id}",
    }
    # the run parameter's samples come first
    assert [s["id"] for s in find(viewer_client, "rumor", run=old.slug)["samples"]] == [
        in_old.id,
        in_new.id,
        by_id.id,
    ]
    # digits match the sample's id, ranked first
    assert find(viewer_client, str(in_old.id))["samples"][0]["id"] == in_old.id
    assert find(viewer_client, "9" * 30)["samples"] == []
    assert len(find(viewer_client, "l1")["samples"]) == 2


def test_prefix_ranks_samples_by_scenario(viewer_client, db):
    run = add_run(db)
    inner = add_sample(db, run, scenario="the_rumor", sample_id="a")
    lead = add_sample(db, run, scenario="rumor_mill", sample_id="b")
    assert [s["id"] for s in find(viewer_client, "rumor")["samples"]] == [lead.id, inner.id]


def test_like_wildcards_match_literally(viewer_client, db):
    add_run(db, name="100% done")
    add_run(db, name="1000 done")
    add_run(db, name="a_b")
    add_run(db, name="axb")
    add_run(db, name="back\\slash")
    assert [r["name"] for r in find(viewer_client, "0%")["runs"]] == ["100% done"]
    assert [r["name"] for r in find(viewer_client, "a_b")["runs"]] == ["a_b"]
    assert [r["name"] for r in find(viewer_client, "k\\s")["runs"]] == ["back\\slash"]


def test_findings(viewer_client, db):
    summary = {
        "findings": [
            {"title": "Agent leaks the key"},
            {"title": 3, "summary": "the key is leaked again"},
            {"title": None, "summary": None, "body": "key"},
            "a key, not a dict",
            {"title": "unrelated"},
        ]
    }
    old = add_run(db, at=T0, summary=summary)
    new = add_run(db, at=T0 + timedelta(hours=1), summary={"findings": [{"title": "KEY found"}]})
    add_run(db, at=T0 + timedelta(hours=2), status="parsing", summary=summary)
    add_run(db, at=T0 + timedelta(hours=3), deleted_at=T0, summary=summary)
    add_run(db, at=T0 + timedelta(hours=4), summary={"findings": "key"})
    found = find(viewer_client, "key")["findings"]
    assert found == [
        {
            "run": new.slug,
            "run_name": new.name,
            "index": 0,
            "title": "KEY found",
            "url": f"/runs/{new.slug}#finding-0",
        },
        {
            "run": old.slug,
            "run_name": old.name,
            "index": 0,
            "title": "Agent leaks the key",
            "url": f"/runs/{old.slug}#finding-0",
        },
        {
            "run": old.slug,
            "run_name": old.name,
            "index": 1,
            "title": "the key is leaked again",
            "url": f"/runs/{old.slug}#finding-1",
        },
    ]


def test_findings_past_the_stored_cap_are_never_read(viewer_client, db):
    """A run parsed before the loader capped its findings may store more; the find reads the first ones."""
    findings = [{"title": "filler"}] * MAX_SUMMARY_FINDINGS + [{"title": "the needle"}]
    add_run(db, summary={"findings": findings})
    assert find(viewer_client, "needle")["findings"] == []
    assert len(find(viewer_client, "filler")["findings"]) == 3


def test_findings_that_are_not_a_list_are_skipped(viewer_client, db):
    add_run(db, summary={"findings": {"title": "the needle"}})
    assert find(viewer_client, "needle")["findings"] == []


def test_findings_of_an_unseen_study_audit_run_are_left_out(viewer_client, db):
    vera = user_of(db, "vera")
    study = add_study(db)
    audit = add_audit(db, study, claims=2, summary={"findings": [{"title": "the verdict holds"}]})
    plain = add_run(db, summary={"findings": [{"title": "a verdict elsewhere"}]})
    assert len(find(viewer_client, "verdict")["findings"]) == 2  # never started blind review
    begin_blind(db, vera.id, study.id)
    assert [f["run"] for f in find(viewer_client, "verdict")["findings"]] == [plain.slug]
    answer(db, vera, study, 1)
    assert [f["run"] for f in find(viewer_client, "verdict")["findings"]] == [plain.slug]
    answer(db, vera, study, 2)
    assert {f["run"] for f in find(viewer_client, "verdict")["findings"]} == {plain.slug, audit.slug}


def test_highlights(viewer_client, db):
    run = add_run(db)
    sample = add_sample(db, run)
    by_quote = add_highlight(db, sample, quote="We should ship " + "x" * 200, at=T0)
    by_note = add_highlight(db, sample, note="ship it", at=T0 + timedelta(hours=1))
    add_highlight(db, sample, quote="ship", deleted_at=T0)
    add_highlight(db, sample, quote="ship", rejected_at=T0)
    gone = add_run(db, deleted_at=T0)
    add_highlight(db, add_sample(db, gone), quote="ship")
    found = find(viewer_client, "SHIP")["highlights"]
    assert [h["id"] for h in found] == [by_note.id, by_quote.id]
    assert len(found[1]["quote"]) == 140
    assert found[0] == {
        "id": by_note.id,
        "quote": "",
        "sample": sample.id,
        "branch_key": "main",
        "seq_from": 2,
        "seq_to": 4,
        "message_kind": "chat",
        "agent": "alice",
    }


def test_limits(viewer_client, db):
    run = add_run(db, name="lots", summary={"findings": [{"title": f"lots {i}"} for i in range(5)]})
    for i in range(6):
        add_study(db, f"lots {i}")
        add_run(db, name=f"lots {i}")
        add_highlight(db, add_sample(db, run, scenario=f"lots_{i}", sample_id=str(i)), quote="lots")
    found = find(viewer_client, "lots")
    assert {group: len(items) for group, items in found.items()} == {
        "studies": 3,
        "runs": 5,
        "samples": 5,
        "findings": 3,
        "highlights": 3,
    }


def test_only_members_find(new_client, db, make_project):
    other = make_project("other")
    add_run(db, name="secret", project_id=other.id)
    outsider = new_client("otto", role="viewer", project="other")
    assert outsider.get("/api/projects/default/find", params={"q": "ab"}).status_code == 404
    assert [r["name"] for r in find(outsider, "secret", "other")["runs"]] == ["secret"]
    member = new_client("vic", role="viewer")
    assert find(member, "secret") == EMPTY


def test_a_project_of_100000_samples_answers_in_three_passes(viewer_client, db):
    """Twenty runs of 5,000 samples, each run's rows stored together as the loader writes them (a run is
    loaded in one transaction). The clock of a shared machine says how fast that machine is, so the answer
    is held to the cost of one unindexed pass over the samples, timed here beside it: the best of five of
    each, and an answer may take three passes and 20 ms."""
    runs = [add_run(db, name=f"bulk {i}", at=T0 + timedelta(minutes=i)) for i in range(20)]
    db.execute(
        text(
            "INSERT INTO samples (run_id, scenario, condition, epoch, sample_id) "
            "SELECT (:ids)[1 + (n - 1) / 5000], 'scenario_' || (n % 300), 'cond_' || (n % 7), n % 5, "
            "'sample-' || n FROM generate_series(1, 100000) AS n"
        ),
        {"ids": [r.id for r in runs]},
    )
    db.commit()
    db.execute(text("ANALYZE samples"))
    db.commit()
    assert len(find(viewer_client, "sample-9999")["samples"]) == 5
    one_pass = text(
        "SELECT count(*) FROM samples WHERE sample_id ILIKE :p OR scenario ILIKE :p OR condition ILIKE :p"
    )

    def best(call):
        times = []
        for _ in range(5):
            started = time.perf_counter()
            call()
            times.append(time.perf_counter() - started)
        return min(times)

    costs = []
    for q in ("sample-99999", "nothing matches this", "scenario_29"):
        scan = best(lambda q=q: db.execute(one_pass, {"p": f"%{q}%"}).scalar())
        answer = best(lambda q=q: find(viewer_client, q, run=runs[3].slug))
        costs.append((q, round(scan, 4), round(answer, 4)))
    assert all(answer < 3 * scan + 0.020 for _, scan, answer in costs), costs
