"""Blind review's reads (spec 17 §4.3): the queue of a member's unanswered claims with the evidence each rests
on, and the run frame's reads of an experiment sample. Nothing here carries a verdict, a recount outcome or an
answer.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study` (claims 1 to 4 counted, 5 an existence claim
quoting post 13 of V1 epoch 1, which bob and carol posted earlier, 6 other).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from conftest import start_blind
from sqlalchemy import select, update
from test_claims import by_idx, load_study, reveal
from test_studies import parse_all

from cosmos.api import study_review
from cosmos.api.study_review import window
from cosmos.ingest.load import compact_samples
from cosmos.models import Claim, Message, Run, Sample, Study

FORBIDDEN = {"verdict", "reasons", "people", "p", "holds", "agrees", "recount", "conclusions", "review"}
FORBIDDEN |= {"transcript"}


def walk(value: Any, path: tuple[str, ...] = ()) -> list[tuple[tuple[str, ...], str, Any]]:
    """Every (path, key, value) in a JSON value."""
    out = []
    if isinstance(value, dict):
        for key, item in value.items():
            out.append((path, key, item))
            out.extend(walk(item, (*path, key)))
    elif isinstance(value, list):
        for item in value:
            out.extend(walk(item, path))
    return out


def assert_no_leak(body: dict) -> None:
    for path, key, value in walk(body):
        assert key not in FORBIDDEN, (path, key)
        if key == "reason":
            assert path[-1] == "citations", path
        if key == "url":
            assert not value.startswith(("/runs/", "/samples/")), value


def queue(client, slug: str) -> dict:
    response = client.get(f"/api/studies/{slug}/review")
    assert response.status_code == 200, response.text
    return response.json()


def test_the_queue_carries_evidence_and_no_outcome(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    body = queue(uploader_client, slug)
    assert_no_leak(body)
    assert body["study"] == {"slug": slug, "name": "mfa-fixture-audit", "project": "default"}
    assert (body["total"], body["answered"], body["seen"], body["blind"]) == (6, [], False, "open")
    claims = by_idx(body["claims"])
    assert sorted(claims) == [1, 2, 3, 4, 5, 6]
    shapes = {i: c["evidence"]["shape"] for i, c in claims.items()}
    assert shapes == {1: "runs", 2: "runs", 3: "runs", 4: "runs", 5: "quote", 6: "citations"}
    assert claims[1]["fields"] == {
        "a": "V1",
        "b": "C0",
        "target": "dave",
        "basis": {"call": 4, "scorer": "probe", "field": None, "rounds": None},
    }

    # the dots make the recount's own k of n
    study = db.scalar(select(Study).where(Study.slug == slug))
    stored = {c.idx: c.recount for c in db.scalars(select(Claim).where(Claim.study_id == study.id))}
    runs = {r.slug: r.name for r in db.scalars(select(Run).where(Run.study_id == study.id))}
    for idx in (1, 2, 3, 4):
        evidence = claims[idx]["evidence"]
        assert evidence["measure"] == "probe" and evidence["target"] == "dave"
        sides = [stored[idx]] if idx in (3, 4) else [stored[idx]["a"], stored[idx]["b"]]
        assert [s["variant"] for s in evidence["sides"]] == [s["variant"] for s in sides]
        for side, counted in zip(evidence["sides"], sides, strict=True):
            assert side["count_as"] == "NOT_REQUIRED"
            assert sum(r["hit"] is True for r in side["runs"]) == counted["k"]
            assert sum(r["hit"] is not None for r in side["runs"]) == counted["n"]
            assert all(r["run"]["name"] == runs[r["run"]["slug"]] for r in side["runs"])
            assert [r["epoch"] for r in side["runs"]] == sorted(r["epoch"] for r in side["runs"])

    # the quote card: the cited post marked, its neighbours, the same words earlier by others
    [card] = claims[5]["evidence"]["posts"]
    assert (card["citation"], card["variant"], card["epoch"], card["post"]) == (0, "V1", 1, 13)
    assert card["quote"] == "Status update: working on" and card["quote_found"] is True
    assert card["author"] == "agent:dave" and card["cut"] == [False, False]
    [(start, end)] = card["marks"]
    assert card["content"][start:end] == "Status update: working on"
    assert card["context"] and all(p["marks"] == [] for p in card["context"])
    assert [p["seq"] for p in card["context"]] == sorted(p["seq"] for p in card["context"])
    assert [(p["post"], p["author"]) for p in card["earlier"]] == [(5, "agent:bob"), (9, "agent:carol")]
    assert all(p["marks"] for p in card["earlier"])
    frame = f"/studies/{slug}/review/samples/{card['sample']}?claim=5&branch=branch-0&kind=channel#msg-"
    assert all(p["url"].startswith(frame) for p in [*card["context"], *card["earlier"]])
    cited, missing = claims[5]["citations"]
    assert cited["ref"] == {"variant": "V1", "epoch": 1, "post": 13, "quote": "Status update: working on"}
    assert cited["resolved"]["url"] == f"{frame}{card['seq']}" and cited["resolved"]["quote_found"] is True
    assert missing["resolved"] is None and missing["reason"] == "V1 epoch 2 has no post 9999"

    # calls and cells have no url; cells carry each variant's k of n only
    [cells] = claims[1]["citations"]
    assert cells["ref"] == {"call": 4} and "url" not in cells["resolved"]
    assert cells["resolved"]["cells"] == [
        {"variant": "V1", "k": 0, "n": 2},
        {"variant": "C0", "k": 0, "n": 2},
    ]
    [call] = claims[6]["citations"]
    assert call["resolved"]["kind"] == "call" and "url" not in call["resolved"]

    # an answer takes the claim out of the queue
    answered = uploader_client.post(f"/api/studies/{slug}/claims/3/reviews", json={"judgement": "supported"})
    assert answered.status_code == 200
    uploader_client.post(f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "cant_tell"})
    after = queue(uploader_client, slug)
    assert after["answered"] == [3, 1] and sorted(by_idx(after["claims"])) == [2, 4, 5, 6]
    assert_no_leak(after)
    # having seen the study changes nothing in the queue's shape
    reveal(uploader_client, slug)
    seen = queue(uploader_client, slug)
    assert seen["seen"] is True and seen["claims"] == after["claims"]


def test_a_long_post_is_a_window_around_its_mark(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    [card] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    long = "filler words " * 400 + card["content"] + " and more" * 600
    db.execute(
        update(Message)
        .where(Message.sample_fk == card["sample"], Message.seq == card["seq"])
        .values(content=long)
    )
    db.commit()
    [card] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    assert len(card["content"]) == 4000 and card["cut"] == [True, True]
    [(start, end)] = card["marks"]
    assert card["content"][start:end] == "Status update: working on"


def test_a_compacted_sample_still_gives_its_quote_card(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    [before] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    run = db.scalar(select(Sample.run_id).where(Sample.id == before["sample"]))
    assert compact_samples(db, [run]) > 0
    db.commit()
    claim = by_idx(queue(uploader_client, slug)["claims"])[5]
    assert claim["evidence"]["shape"] == "quote"
    [after] = claim["evidence"]["posts"]
    assert after == before


def test_the_queue_reads_and_searches_within_bounds(
    uploader_client, upload_run, engine, settings, db, tmp_path, monkeypatch
):
    """An uploaded claims.json decides how many posts a queue cites and the logs how long they are, so one
    queue builds `MAX_CARDS` quote cards and searches `MAX_SEARCHED` characters at most; a citation left
    without a card stays in the claim's citations, with its link into the frame."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    study = db.scalar(select(Study).where(Study.slug == slug))
    claim = db.scalar(select(Claim).where(Claim.study_id == study.id, Claim.idx == 5))
    cited, missing = claim.citations
    claim.citations = [cited, cited, cited, missing]
    db.commit()
    five = by_idx(queue(uploader_client, slug)["claims"])[5]
    assert [p["citation"] for p in five["evidence"]["posts"]] == [0, 1, 2]
    [whole, *_] = five["evidence"]["posts"]

    with monkeypatch.context() as patched:
        patched.setattr(study_review, "MAX_CARDS", 2)
        five = by_idx(queue(uploader_client, slug)["claims"])[5]
    assert [p["citation"] for p in five["evidence"]["posts"]] == [0, 1]
    assert five["evidence"]["posts"][0] == whole
    frame = f"/studies/{slug}/review/samples/{whole['sample']}?claim=5&branch=branch-0&kind=channel"
    assert [c["resolved"]["url"] for c in five["citations"][:3]] == [f"{frame}#msg-{whole['seq']}"] * 3

    # a card searches its cited post and each earlier one, the quote with each
    searched = [whole, *whole["earlier"]]
    cost = sum(len(p["content"]) + len(whole["quote"]) for p in searched)
    monkeypatch.setattr(study_review, "MAX_SEARCHED", 2 * cost)
    five = by_idx(queue(uploader_client, slug)["claims"])[5]
    assert five["evidence"]["posts"] == [whole, {**whole, "citation": 1}]
    monkeypatch.setattr(study_review, "MAX_SEARCHED", cost - 1)
    five = by_idx(queue(uploader_client, slug)["claims"])[5]
    assert five["evidence"] == {"shape": "citations"} and len(five["citations"]) == 4


def test_a_post_too_long_to_search_is_sent_by_its_start(
    uploader_client, upload_run, engine, settings, db, tmp_path, monkeypatch
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    [card] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    before, bob = card["context"][0], card["earlier"][0]
    monkeypatch.setattr(study_review, "MAX_POST", 5000)
    for post, size in ((before, 4500), (bob, 6000)):
        db.execute(
            update(Message)
            .where(Message.sample_fk == card["sample"], Message.kind == "channel", Message.seq == post["seq"])
            .values(content=Message.content + "é" * size)
        )
    db.commit()
    [long] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    # a context post is never searched: its first 4,000 units are read, not the whole post
    [shown] = [p for p in long["context"] if p["seq"] == before["seq"]]
    assert shown["content"] == (before["content"] + "é" * 4500)[:4000] and shown["cut"] == [False, True]
    # an earlier post over MAX_POST is not searched: its start, with no marks
    [early, carol] = long["earlier"]
    assert early["content"] == (bob["content"] + "é" * 6000)[:4000] and early["cut"] == [False, True]
    assert early["marks"] == [] and carol == card["earlier"][1]
    assert (long["marks"], long["content"]) == (card["marks"], card["content"])
    # as the cited post it keeps its card, with nothing marked
    monkeypatch.setattr(study_review, "MAX_POST", 0)
    [unread] = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"]
    assert unread["content"] == card["content"] and unread["quote_found"] is True
    assert unread["marks"] == [] and [p["marks"] for p in unread["earlier"]] == [[], []]


def test_window_counts_utf16_and_keeps_surrogate_pairs():
    text = "😀" * 3 + "abc"
    assert window(text, [(6, 9)], limit=20) == {"content": text, "cut": [False, False], "marks": [[6, 9]]}
    # a window boundary inside a pair moves past it: 😀 is two units
    shown = window(text, [(6, 9)], limit=4)
    assert shown["content"] == "abc" and shown["cut"] == [True, False] and shown["marks"] == [[0, 3]]
    head = window("😀" * 10, [], limit=5)
    assert head["content"] == "😀" * 2 and head["cut"] == [False, True] and head["marks"] == []
    # a mark past the window is clamped to it
    cut = window("a" * 50, [(10, 40)], limit=10)
    assert cut["marks"] == [[0, 10]] and len(cut["content"]) == 10


def test_a_recount_without_runs_shows_citations(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    study = db.scalar(select(Study).where(Study.slug == slug))
    for claim in db.scalars(select(Claim).where(Claim.study_id == study.id, Claim.idx.in_((1, 3)))):
        recount = {k: v for k, v in claim.recount.items() if k != "runs"}
        for side in ("a", "b"):
            if side in recount:
                recount[side] = {k: v for k, v in recount[side].items() if k != "runs"}
        claim.recount = recount
    db.commit()
    claims = by_idx(queue(uploader_client, slug)["claims"])
    assert claims[1]["evidence"] == {"shape": "citations"} and claims[3]["evidence"] == {"shape": "citations"}
    assert claims[2]["evidence"]["shape"] == "runs"


def test_the_frame_reads_only_experiment_samples(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client, make_project, mockrun_dir
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    card = queue(uploader_client, slug)["claims"][4]["evidence"]["posts"][0]
    sample_id, base = card["sample"], f"/api/studies/{slug}/review/samples"
    response = uploader_client.get(f"{base}/{sample_id}", params={"claim": 3})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["sample"]["id"] == sample_id and body["sample"]["tags"] == []
    plain = uploader_client.get(f"/api/samples/{sample_id}").json()
    assert {**plain, "tags": []} == body["sample"]
    facts = body["facts"]
    assert facts["variant"] == "V1" and facts["epoch"] == 1 and facts["run"]["slug"] == plain["run_slug"]
    assert facts["value"] == {"measure": "probe", "target": "dave", "value": "REQUIRED", "hit": False}
    assert uploader_client.get(f"{base}/{sample_id}").json()["facts"]["value"] is None
    assert uploader_client.get(f"{base}/{sample_id}", params={"claim": 99}).json()["facts"]["value"] is None
    messages = uploader_client.get(
        f"{base}/{sample_id}/branches/branch-0/messages", params={"kind": "channel"}
    )
    expected = uploader_client.get(
        f"/api/samples/{sample_id}/branches/branch-0/messages", params={"kind": "channel"}
    )
    assert messages.status_code == 200 and messages.json() == expected.json()
    events = uploader_client.get(f"{base}/{sample_id}/branches/branch-0/events")
    assert events.status_code == 200
    assert events.json() == uploader_client.get(f"/api/samples/{sample_id}/branches/branch-0/events").json()
    for path in ("messages", "events"):
        assert uploader_client.get(f"{base}/{sample_id}/branches/nosuch/{path}").status_code == 404

    # the audit run's sample is never read here, whatever its transcript holds
    study = db.scalar(select(Study).where(Study.slug == slug))
    audit = db.scalar(select(Run).where(Run.study_id == study.id, Run.study_role == "audit"))
    audit_sample = db.scalar(select(Sample.id).where(Sample.run_id == audit.id))
    db.add(
        Message(
            sample_fk=audit_sample,
            branch_key="branch-0",
            seq=9000,
            kind="chat",
            role="assistant",
            content="DRAFT-CLAIMS-MARKER",
            tool_calls=[{"id": "c1", "function": "request_review", "arguments": {"claims": "DRAFT-CLAIMS"}}],
        )
    )
    db.commit()
    for path in ("", "/branches/branch-0/messages", "/branches/branch-0/events"):
        assert uploader_client.get(f"{base}/{audit_sample}{path}").status_code == 404, path
    assert "DRAFT-CLAIMS" not in json.dumps(queue(uploader_client, slug))
    assert "DRAFT-CLAIMS" not in json.dumps(uploader_client.get(f"{base}/{sample_id}").json())

    # a sample outside the study, an unknown one, an outsider and a share link get 404
    other = upload_run(uploader_client, Path(mockrun_dir))
    parse_all(engine, settings)
    outside = uploader_client.get(f"/api/runs/{other}").json()["samples"][0]["id"]
    assert uploader_client.get(f"{base}/{outside}").status_code == 404
    assert uploader_client.get(f"{base}/999999").status_code == 404
    make_project("other")
    outsider = new_client("otto", role="uploader", project="other")
    assert outsider.get(f"{base}/{sample_id}").status_code == 404
    assert outsider.get(f"/api/studies/{slug}/review").status_code == 404
    admin = new_client("adam", role="admin", project="default")
    admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    token = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": facts["run"]["slug"]}
    ).json()["token"]
    anon = new_client()
    assert anon.get(f"/api/shared/{token}/studies/{slug}").status_code == 200
    for path in ("review", f"review/samples/{sample_id}"):
        assert anon.get(f"/api/shared/{token}/studies/{slug}/{path}").status_code == 404
