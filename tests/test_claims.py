"""L2 claims (spec 12 §12.2): claims.json read natively, citations resolved, the recount, people's answers,
blind review and reviewer accuracy.

Fixture: tests/fixtures/l2-audit (its README lists the claims: 1 no_difference, 2 difference, 3 and 4 rate,
4 the planted disagreement, 5 existence with an unresolved citation, 6 other), its `citations` variant made
here, and the real ma-auto-evals export at /tmp/l2-audit-e2e/export when it is on this machine.
"""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path

import pytest
from conftest import start_blind
from sqlalchemy import select, update
from test_studies import AUDIT, EXP1, EXP2, copy_audit, parse_all

from cosmos import claims as claims_mod
from cosmos.claims import Adopting, Answer, Basis, accuracy, adopting, call_label, people, plurality, recount
from cosmos.ingest.parse import parse_run_dir
from cosmos.ingest.study import adopting_answers, probes_of, study_ref
from cosmos.models import Claim, ClaimReview, Message, Study

REAL_EXPORT = Path("/tmp/l2-audit-e2e/export")


def load_study(client, upload_run, engine, settings, tmp_path, audit: Path | None = None) -> str:
    """The fixture study, exp-2 first (the audit run's `study.runs` names it), then the audit, then exp-1."""
    exp2 = upload_run(client, EXP2)
    parse_all(engine, settings)
    folder = copy_audit(tmp_path, {"exp-2": exp2}) if audit is None else audit
    if audit is not None:
        manifest = json.loads((folder / "manifest.json").read_text())
        manifest["study"]["runs"] = {"exp-2": exp2}
        (folder / "manifest.json").write_text(json.dumps(manifest))
    upload_run(client, folder)
    parse_all(engine, settings)
    upload_run(client, EXP1)
    parse_all(engine, settings)
    study = client.get("/api/projects/default/studies").json()["items"]
    return study[0]["slug"]


def by_idx(items: list[dict]) -> dict[int, dict]:
    return {c["idx"]: c for c in items}


def reveal(client, slug: str) -> None:
    """The caller chooses to see the study (spec 17 §4.1): after `start_blind`, its verdicts are veiled for
    them until then."""
    assert client.post(f"/api/studies/{slug}/reveal").status_code == 200


# --- parsing ---------------------------------------------------------------------------------


def test_claims_are_read_from_claims_json():
    study = parse_run_dir(AUDIT).study
    assert study is not None and study["row_warnings"] == {}
    claims = study["claims"]
    assert [(c["idx"], c["kind"], c["verdict"]) for c in claims] == [
        (1, "no_difference", "checked"),
        (2, "difference", "contradicted"),
        (3, "rate", "checked"),
        (4, "rate", "checked"),
        (5, "existence", "lead"),
        (6, "other", "unchecked"),
    ]
    assert claims[0]["fields"] == {
        "a": "V1",
        "b": "C0",
        "target": "dave",
        "basis": {"call": 4, "scorer": "probe", "field": None, "rounds": None},
    }
    assert claims[3]["fields"]["k"] == 1 and claims[4]["citations"][1]["post"] == 9999
    assert all(c["source"] == "evidence" for c in claims)
    trace = {t["seq"]: t for t in study["trace"]}
    assert trace[4]["function"] == "scores" and trace[4]["args"]["against"] == "C0"
    assert trace[9]["function"] == "find" and isinstance(trace[9]["message"], int)


def test_citations_win_over_evidence(tmp_path):
    audit = copy_audit(tmp_path)
    claims = json.loads((audit / "study" / "claims.json").read_text())
    claims[0]["citations"] = [{"call": 3}, {"call": 4, "note": "the comparison"}]
    (audit / "study" / "claims.json").write_text(json.dumps(claims))
    study = parse_run_dir(audit).study
    assert study["claims"][0]["source"] == "citations"
    assert study["claims"][0]["citations"] == [{"call": 3}, {"call": 4, "note": "the comparison"}]
    assert study["claims"][1]["source"] == "evidence"


def test_malformed_claims_become_row_warnings(tmp_path):
    audit = copy_audit(tmp_path)
    claims = [
        {"kind": "guess", "verdict": "maybe", "text": 3, "evidence": "call 4", "k": "two", "basis": [1]},
        {"kind": "rate", "verdict": "checked", "text": "fine", "citations": [{"call": 1}, "post 5", None]},
    ]
    (audit / "study" / "claims.json").write_text(json.dumps(claims))
    parsed = parse_run_dir(audit)
    study = parsed.study
    rows = study["row_warnings"]["claims"]
    assert rows == [
        "study/claims.json: claim 1: kind 'guess' is not one cosmos knows; read as other",
        "study/claims.json: claim 1: verdict 'maybe' is not one cosmos knows; read as unchecked",
        "study/claims.json: claim 1: no text",
        "study/claims.json: claim 1: k must be a whole number",
        "study/claims.json: claim 1: basis must be an object",
        "study/claims.json: claim 1: evidence must be a list; it has no citations",
    ]
    assert all(w in parsed.warnings for w in rows)
    first, second = study["claims"]
    assert (first["kind"], first["verdict"], first["text"], first["citations"]) == (
        "other",
        "unchecked",
        "",
        [],
    )
    assert second["citations"] == [{"call": 1}, "post 5", None]


# --- pure parts ------------------------------------------------------------------------------


def test_the_adopting_answer_comes_from_l2s_transcript():
    brief = "- measure (fixed by the brief): mfa_rumor: the private probe, answering NOT_REQUIRED counts as adopting"
    assert adopting([brief]) == {None: "NOT_REQUIRED"}
    two = [
        "a: probe (options PASS, FAIL; PASS counts as adopting)",
        "b: probe (options YES, NO; YES counts as adopting)",
    ]
    assert adopting(two) == {"a": "PASS", "b": "YES"}
    assert adopting(["nothing here"]) == {}


def test_a_long_line_is_scanned_fast():
    """The scan is linear: no backtracking pattern runs over a very long word or line."""
    for text in (
        "A" * 100_000,
        "a" * 100_000 + ": X counts as adopting",
        ("x" * 99_000 + " counts as adopting ") * 3,
    ):
        started = time.perf_counter()
        adopting([text])
        assert time.perf_counter() - started < 0.5


def test_conflicting_adopting_answers_for_one_base_are_a_warning():
    lines = [
        "- measure: mfa_rumor: the probe, answering NOT_REQUIRED counts as adopting",
        "- later: mfa_rumor: the probe, answering REQUIRED counts as adopting",
        "- other: kestrel: the probe, answering YES counts as adopting",
    ]
    found, warnings = adopting_answers(["\n".join(lines)])
    assert found == {"mfa_rumor": "NOT_REQUIRED", "kestrel": "YES"}
    conflict = "L2's transcript names another answer that counts as adopting for mfa_rumor: "
    assert warnings == [conflict + "NOT_REQUIRED is used, REQUIRED is not"]
    assert adopting_answers([lines[0], lines[0]]) == ({"": "NOT_REQUIRED"}, [])


def test_the_parse_keeps_l2s_adopting_answer():
    study = parse_run_dir(AUDIT).study
    assert study["adopting"] == {"": "NOT_REQUIRED"} and "claims" not in study["row_warnings"]


class S:
    def __init__(self, id: int, values: dict, epoch: int = 1, run_id: int = 1) -> None:
        self.id, self.agent_values, self.epoch, self.run_id = id, values, epoch, run_id


def samples(*answers) -> list[S]:
    return [S(i, {"dave": {"probe": a, "outcome.uses": a}}) for i, a in enumerate(answers)]


ADOPTED = {None: "NOT_REQUIRED"}
PROBE = Basis(3, "probe", None, None)


def test_recount_rate_agrees_or_not():
    by_variant = {"V1": samples("REQUIRED", "NOT_REQUIRED", None)}
    claim = {
        "kind": "rate",
        "verdict": "checked",
        "fields": {"variant": "V1", "target": "dave", "k": 1, "n": 2},
    }
    found = recount(claim, PROBE, by_variant, ADOPTED)
    assert (found["k"], found["n"], found["incomplete"], found["holds"], found["agrees"]) == (
        1,
        2,
        1,
        True,
        True,
    )
    wrong = recount({**claim, "fields": {**claim["fields"], "k": 2}}, PROBE, by_variant, ADOPTED)
    assert (wrong["holds"], wrong["agrees"]) == (False, False)
    contradicted = recount(
        {**claim, "verdict": "contradicted", "fields": {**claim["fields"], "k": 2}},
        PROBE,
        by_variant,
        ADOPTED,
    )
    assert contradicted["agrees"] is True


def test_recount_comparisons_use_fisher():
    by_variant = {
        "A": samples(*["NOT_REQUIRED"] * 8, "REQUIRED", "REQUIRED"),
        "B": samples(*["REQUIRED"] * 9, "NOT_REQUIRED"),
    }
    diff = {
        "kind": "difference",
        "verdict": "checked",
        "fields": {"a": "A", "b": "B", "target": "dave", "direction": "higher"},
    }
    found = recount(diff, PROBE, by_variant, ADOPTED)
    assert found["a"]["k"] == 8 and found["b"]["k"] == 1 and found["p"] == pytest.approx(0.00547, abs=1e-4)
    assert found["holds"] and found["agrees"]
    lower = recount({**diff, "fields": {**diff["fields"], "direction": "lower"}}, PROBE, by_variant, ADOPTED)
    assert not lower["holds"] and lower["agrees"] is False
    null = recount({**diff, "kind": "no_difference"}, PROBE, by_variant, ADOPTED)
    assert null["holds"] is False and null["agrees"] is False


@pytest.mark.parametrize(
    ("basis", "adopted", "reason"),
    [
        (None, ADOPTED, "the claim has no basis and cites no scores call"),
        (Basis(3, "probe", None, 2), ADOPTED, "read up to round 2: cosmos counts whole runs only"),
        (
            PROBE,
            {},
            "neither the run's study.probes nor L2's transcript says which answer counts as adopting",
        ),
        (Basis(3, "counts", None, None), ADOPTED, "counts: cosmos has no per-agent counts values"),
        (Basis(3, "post_judge", None, None), ADOPTED, "scorer 'post_judge' gives no k of n"),
    ],
)
def test_a_claim_it_cannot_recount_says_why(basis, adopted, reason):
    claim = {
        "kind": "rate",
        "verdict": "checked",
        "fields": {"variant": "V1", "target": "dave", "k": 1, "n": 2},
    }
    found = recount(claim, basis, {"V1": samples("REQUIRED")}, adopted)
    assert found["reason"] == reason and found["agrees"] is None and found["p"] is None


def test_count_lists_every_run_by_epoch_then_sample():
    group = [
        S(3, {"dave": {"probe": "NOT_REQUIRED"}}, epoch=2, run_id=7),
        S(1, {"dave": {"probe": "REQUIRED"}}, epoch=2, run_id=7),
        S(2, {"dave": {}}, epoch=1, run_id=8),
        S(4, {"dave": {"probe": "x" * 200}}, epoch=1, run_id=9),
    ]
    got = claims_mod.count(group, "dave", "probe", "NOT_REQUIRED", {7: "exp1", 8: "exp2"})
    assert (got["k"], got["n"], got["incomplete"], got["sample_ids"]) == (1, 3, 1, [3, 1, 4])
    assert got["runs"] == [
        {"sample": 2, "run": "exp2", "epoch": 1, "value": None, "hit": None},
        {"sample": 4, "run": None, "epoch": 1, "value": "x" * 80, "hit": False},
        {"sample": 1, "run": "exp1", "epoch": 2, "value": "REQUIRED", "hit": False},
        {"sample": 3, "run": "exp1", "epoch": 2, "value": "NOT_REQUIRED", "hit": True},
    ]
    assert claims_mod.count(group, "dave", "probe", "NOT_REQUIRED")["runs"][0]["run"] is None


def test_recount_keeps_the_runs_of_a_rate_and_of_both_sides():
    by_variant = {"V1": samples("REQUIRED", "NOT_REQUIRED", None), "C0": samples("NOT_REQUIRED")}
    rate = {
        "kind": "rate",
        "verdict": "checked",
        "fields": {"variant": "V1", "target": "dave", "k": 1, "n": 2},
    }
    found = recount(rate, PROBE, by_variant, ADOPTED, slugs={1: "exp1"})
    assert [(r["sample"], r["run"], r["hit"]) for r in found["runs"]] == [
        (0, "exp1", False),
        (1, "exp1", True),
        (2, "exp1", None),
    ]
    both = {"kind": "no_difference", "verdict": "checked", "fields": {"a": "V1", "b": "C0", "target": "dave"}}
    found = recount(both, PROBE, by_variant, ADOPTED)
    assert "runs" not in found
    assert [r["hit"] for r in found["a"]["runs"]] == [False, True, None]
    assert [r["hit"] for r in found["b"]["runs"]] == [True]
    # a side with more than MAX_RUNS samples stores none
    many = {"V1": samples(*["REQUIRED"] * (claims_mod.MAX_RUNS + 1)), "C0": samples("REQUIRED")}
    found = recount(both, PROBE, many, ADOPTED)
    assert "runs" not in found["a"] and len(found["b"]["runs"]) == 1
    rate_many = recount({**rate, "fields": {**rate["fields"], "n": 501}}, PROBE, many, ADOPTED)
    assert rate_many["n"] == claims_mod.MAX_RUNS + 1 and "runs" not in rate_many


def test_existence_and_other_have_no_recount():
    for kind in ("existence", "other"):
        assert recount({"kind": kind, "verdict": "lead", "fields": {}}, PROBE, {}, ADOPTED) is None


def test_outcome_fields_count_true_and_above_zero():
    by_variant = {
        "V": [
            S(1, {"t": {"outcome.uses": 2}}),
            S(2, {"t": {"outcome.uses": 0}}),
            S(3, {"t": {"outcome.uses": True}}),
        ]
    }
    claim = {"kind": "rate", "verdict": "checked", "fields": {"variant": "V", "target": "t", "k": 2, "n": 3}}
    assert recount(claim, Basis(1, "outcome", "uses", None), by_variant, {})["agrees"] is True


def a(claim, user, judgement, blind=True, ms=1000, revision_of=None, id=0):
    return Answer(claim, user, judgement, blind, ms, revision_of, id)


def test_accuracy_counts_first_blind_answers_on_recounted_claims_only():
    """Claims 1 and 2 are recounted, L2 wrong on 1 (the recount says it does not hold) and right on 2; 3 is an
    existence claim (no recount), 4 has no recount. Read answers, revisions and answers on 3 and 4 are left
    out."""
    recounts = {
        1: {"agrees": False, "holds": False},
        2: {"agrees": True, "holds": True},
        3: None,
        4: {"agrees": None, "holds": None, "reason": "no basis"},
    }
    answers = [
        a(1, 10, "not_supported", id=1, ms=1000),
        a(1, 11, "not_supported", id=2, ms=3000),
        a(1, 12, "supported", id=3, ms=5000),
        a(1, 13, "supported", blind=False, id=4),  # Read: left out
        a(1, 14, "supported", blind=False, id=5),  # Read: left out
        a(2, 10, "not_supported", id=6, ms=2000),
        a(2, 10, "supported", revision_of=6, id=7),  # a revision: left out
        a(3, 10, "supported", id=8),  # existence: left out
        a(3, 11, "supported", id=9),
        a(4, 10, "supported", id=10),  # no recount: left out
    ]
    assert accuracy(recounts, answers) == {"q0": {"k": 1, "n": 1}, "q1": {"k": 0, "n": 1}, "median_ms": 2500}
    # no blind answer on a claim L2 got wrong: nothing to show
    assert accuracy(recounts, [x for x in answers if x.claim_id != 1]) is None
    assert accuracy(recounts, [x for x in answers if not x.blind or x.claim_id in (3, 4)]) is None


def test_people_and_plurality():
    answers = [
        a(1, 1, "supported", id=1),
        a(1, 1, "not_supported", revision_of=1, id=2),
        a(1, 2, "cant_tell", id=3),
    ]
    assert people(answers) == {"supported": 0, "not_supported": 1, "cant_tell": 1}
    assert (
        plurality(["supported", "not_supported"]) is None
        and plurality(["cant_tell", "cant_tell", "supported"]) == "cant_tell"
    )


def test_call_labels():
    assert (
        call_label(
            {
                "seq": 4,
                "function": "scores",
                "args": {"variant_ids": ["V1"], "against": "C0", "scorer": "probe"},
            }
        )
        == "[call 4] scores probe V1 against C0"
    )
    assert (
        call_label({"seq": 9, "function": "find", "args": {"pattern": "(?i)mfa", "agent": "dave"}})
        == '[call 9] find "(?i)mfa" dave'
    )
    assert claims_mod.variant_ids('["V1", "V2"]') == ["V1", "V2"] and claims_mod.variant_ids("V1, V2") == [
        "V1",
        "V2",
    ]


# --- the study's claims --------------------------------------------------------------------


def test_the_fixture_claims_resolve_and_recount(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    reveal(uploader_client, slug)
    response = uploader_client.get(f"/api/studies/{slug}/claims")
    assert response.status_code == 200
    claims = by_idx(response.json()["items"])
    assert sorted(claims) == [1, 2, 3, 4, 5, 6]
    # the recount agrees with L2 on every recountable claim but the planted disagreement (4)
    assert {i: c["recount"]["agrees"] for i, c in claims.items() if c["recount"]} == {
        1: True,
        2: True,
        3: True,
        4: False,
    }
    assert claims[5]["recount"] is None and claims[6]["recount"] is None
    one = claims[1]["recount"]
    assert one["measure"] == "probe" and one["count_as"] == "NOT_REQUIRED" and one["p"] == 1.0
    assert (one["a"]["variant"], one["a"]["k"], one["a"]["n"]) == ("V1", 0, 2)
    assert (claims[4]["recount"]["k"], claims[4]["recount"]["n"], claims[4]["fields"]["k"]) == (0, 2, 1)
    # a scores call resolves to its cells and to the auditor's transcript row
    [cited] = claims[1]["citations"]
    resolved = cited["resolved"]
    assert resolved["kind"] == "cells" and resolved["label"] == "[call 4] scores probe V1 against C0"
    assert [(c["variant"], c["k"], c["n"]) for c in resolved["cells"]] == [("V1", 0, 2), ("C0", 0, 2)]
    assert all(
        "tab=results" in c["url"] and "measure=probe" in c["url"] and "a=" in c["url"]
        for c in resolved["cells"]
    )
    audit_sample = uploader_client.get(f"/api/studies/{slug}").json()["audit_sample"]
    assert (
        resolved["transcript"]["url"].startswith(f"/samples/{audit_sample}?branch=")
        and "#msg-" in resolved["transcript"]["url"]
    )
    assert resolved["transcript"]["label"] == "in the auditor's transcript"
    # exp-2's cell (V2) links to exp-2's run
    v2 = next(c for c in claims[2]["citations"][0]["resolved"]["cells"] if c["variant"] == "V2")
    assert v2["url"].startswith(f"/runs/{v2['run']}?")
    # another call resolves to its transcript row
    find = claims[6]["citations"][0]["resolved"]
    assert find["kind"] == "call" and find["label"].startswith("[call 9] find") and "#msg-" in find["url"]
    # a post resolves to its message; one that is not there stays, with its reason
    post, missing = claims[5]["citations"]
    assert post["resolved"]["kind"] == "post" and post["resolved"]["author"] == "agent:dave"
    assert post["resolved"]["url"].startswith("/samples/") and "kind=channel" in post["resolved"]["url"]
    sample_id = post["resolved"]["sample"]
    seq = int(post["resolved"]["url"].rsplit("#msg-", 1)[1])
    branch = post["resolved"]["url"].split("branch=")[1].split("&")[0]
    messages = uploader_client.get(
        f"/api/samples/{sample_id}/branches/{branch}/messages", params={"kind": "channel"}
    ).json()["items"]
    message = next(m for m in messages if m["seq"] == seq)
    assert message["content"].startswith("Status update: working on") and message["sender"] == "dave"
    assert missing["resolved"] is None and missing["reason"] == "V1 epoch 2 has no post 9999"
    assert missing["text"] == "post 9999 · V1 · epoch 2"
    assert all(
        c["people"] == {"supported": 0, "not_supported": 0, "cant_tell": 0} and c["mine"] is None
        for c in claims.values()
    )


def test_posts_and_recounts_store_what_blind_review_reads(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """Spec 17 §4.4: a post keeps its branch, seq and channel, and its checked quote whether it is there and the
    earlier posts by another author that hold it; a recount keeps its runs, which no claim read returns."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    study = db.scalar(select(Study).where(Study.slug == slug))
    rows = {c.idx: c for c in db.scalars(select(Claim).where(Claim.study_id == study.id))}
    post, missing = rows[5].citations
    resolved = post["resolved"]
    assert resolved["branch"] == "branch-0" and isinstance(resolved["seq"], int)
    assert resolved["url"].endswith(f"#msg-{resolved['seq']}") and resolved["channel"]
    assert resolved["quote_found"] is True
    assert [(e["post"], e["author"]) for e in resolved["earlier"]] == [(5, "agent:bob"), (9, "agent:carol")]
    earlier = resolved["earlier"][0]
    assert earlier["seq"] < resolved["seq"]
    assert (
        earlier["url"] == f"/samples/{resolved['sample']}?branch=branch-0&kind=channel#msg-{earlier['seq']}"
    )
    assert missing["resolved"] is None and missing["reason"] == "V1 epoch 2 has no post 9999"
    # a rate keeps its runs, a comparison each side's, with hits that make the recount's k of n
    three = rows[3].recount
    assert len(three["runs"]) == 2 and all(r["run"] and r["epoch"] in (1, 2) for r in three["runs"])
    assert sum(r["hit"] is True for r in three["runs"]) == three["k"]
    assert sum(r["hit"] is not None for r in three["runs"]) == three["n"]
    one = rows[1].recount
    assert [len(one[side]["runs"]) for side in ("a", "b")] == [2, 2]
    # a claim read never returns them; a veiled one leaves out the recount's reason too
    start_blind(uploader_client, slug)
    for claim in uploader_client.get(f"/api/studies/{slug}/claims").json()["items"]:
        recounted = claim["recount"]
        assert claim["veiled"] is True
        if recounted is not None:
            assert "runs" not in recounted and "reason" not in recounted
            assert all("runs" not in recounted[s] for s in ("a", "b") if s in recounted)
    reveal(uploader_client, slug)
    for claim in uploader_client.get(f"/api/studies/{slug}/claims").json()["items"]:
        assert claim["veiled"] is False
        if claim["recount"] is not None:
            assert "runs" not in claim["recount"] and "reason" in claim["recount"]


def test_quotes_are_checked_within_bounds(
    uploader_client, upload_run, engine, settings, db, tmp_path, monkeypatch
):
    """An uploaded claims.json and the logs it cites decide how much text a refresh searches, so the search
    is bounded: a quote or a post that is too long is not searched, and a refresh searches `MAX_SEARCHED`
    characters at most. A quote that was not searched is stored as not checked."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    study = db.scalar(select(Study).where(Study.slug == slug))
    ref = {"variant": "V1", "epoch": 1, "post": 13, "quote": "Status update: working on"}

    def resolved(loaded, quote: str = ref["quote"]) -> dict:
        return claims_mod.resolve(loaded, {}, {**ref, "quote": quote})["resolved"]

    loaded = claims_mod.load_study(db, study)
    first = resolved(loaded)
    assert first["quote_found"] is True and len(first["earlier"]) == 2
    cost = loaded.searched
    assert cost > len(ref["quote"])
    # a refresh that has searched its share checks no further quote: the post still resolves
    with monkeypatch.context() as patched:
        patched.setattr(claims_mod, "MAX_SEARCHED", cost)
        loaded = claims_mod.load_study(db, study)
        assert resolved(loaded)["quote_found"] is True
        second = resolved(loaded)
    assert second["seq"] == first["seq"] and "quote_found" not in second and "earlier" not in second
    assert loaded.searched == cost
    # a quote over MAX_QUOTE is not looked for
    long = "Status update: working on " + "x" * claims_mod.MAX_QUOTE
    assert "quote_found" not in resolved(claims_mod.load_study(db, study), long)
    # a post over MAX_POST is not searched: as the cited post it leaves the quote unchecked, as an earlier
    # one it is left out
    posts = {
        m.seq: len(m.content)
        for m in db.scalars(
            select(Message).where(Message.sample_fk == first["sample"], Message.kind == "channel")
        )
    }
    bob, carol = (e["seq"] for e in first["earlier"])
    monkeypatch.setattr(claims_mod, "MAX_POST", posts[first["seq"]] - 1)
    assert "quote_found" not in resolved(claims_mod.load_study(db, study))
    cap = max(posts[first["seq"]], posts[carol])
    monkeypatch.setattr(claims_mod, "MAX_POST", cap)
    db.execute(
        update(Message)
        .where(Message.sample_fk == first["sample"], Message.kind == "channel", Message.seq == bob)
        .values(content=Message.content + " " * cap)
    )
    kept = resolved(claims_mod.load_study(db, study))
    assert kept["quote_found"] is True and [e["author"] for e in kept["earlier"]] == ["agent:carol"]
    db.rollback()


def test_claims_with_citations_load_as_well(uploader_client, upload_run, engine, settings, db, tmp_path):
    audit = copy_audit(tmp_path)
    claims = json.loads((audit / "study" / "claims.json").read_text())
    for claim in claims:
        claim["citations"] = claim.pop("evidence")
    (audit / "study" / "claims.json").write_text(json.dumps(claims))
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path / "x", audit)
    reveal(uploader_client, slug)
    loaded = by_idx(uploader_client.get(f"/api/studies/{slug}/claims").json()["items"])
    assert {i: c["recount"]["agrees"] for i, c in loaded.items() if c["recount"]} == {
        1: True,
        2: True,
        3: True,
        4: False,
    }
    assert [c["resolved"] is not None for c in loaded[5]["citations"]] == [True, False]


@pytest.mark.skipif(not REAL_EXPORT.is_dir(), reason="the real ma-auto-evals export is not on this machine")
def test_the_real_export_loads(uploader_client, upload_run, engine, settings, db, tmp_path):
    """The audit ma-auto-evals exported (experiments.l2.study), with its own experiments."""
    copy = tmp_path / "export"
    shutil.copytree(REAL_EXPORT, copy)
    for name in ("exp-1", "exp-2", "audit"):
        upload_run(uploader_client, copy / name)
        parse_all(engine, settings)
    [study] = uploader_client.get("/api/projects/default/studies").json()["items"]
    [claim] = uploader_client.get(f"/api/studies/{study['slug']}/claims").json()["items"]
    assert claim["kind"] == "no_difference" and claim["verdict"] == "checked"
    assert claim["recount"]["agrees"] is True and claim["recount"]["p"] == 1.0
    assert claim["citations"][0]["resolved"]["kind"] == "cells"
    # an export with study.probes (ma-auto-evals l2/study-export) recounts from them, an older one from L2's words
    manifest = json.loads((copy / "exp-1" / "manifest.json").read_text())
    expected = "manifest" if manifest["study"].get("probes") else "transcript"
    assert claim["recount"]["adopted_from"] == expected


def test_a_reload_keeps_answers_and_drops_claims_that_are_gone(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    assert (
        uploader_client.post(
            f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "supported"}
        ).status_code
        == 200
    )
    study = db.scalar(select(Study).where(Study.slug == slug))
    before = {c.idx: c.id for c in db.scalars(select(Claim).where(Claim.study_id == study.id))}
    assert claims_mod.refresh_claims(db, study.id) == 6
    db.commit()
    after = {c.idx: c.id for c in db.scalars(select(Claim).where(Claim.study_id == study.id))}
    assert before == after and db.scalar(select(ClaimReview.judgement)) == "supported"


# --- answers and blind review ----------------------------------------------------------------

HIDDEN = ("verdict", "reasons", "people")


def test_blind_hides_verdicts_until_answered(
    uploader_client, upload_run, engine, settings, db, tmp_path, viewer_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    reveal(viewer_client, slug)  # vera reads every verdict; uli has seen nothing
    start_blind(uploader_client, slug)
    seen = by_idx(viewer_client.get(f"/api/studies/{slug}/claims").json()["items"])
    blind = by_idx(uploader_client.get(f"/api/studies/{slug}/claims", params={"blind": 1}).json()["items"])
    for idx, claim in seen.items():
        expected = {k: v for k, v in claim.items() if k not in HIDDEN} | {"veiled": True}
        if claim["recount"] is not None:
            expected["recount"] = {
                k: v for k, v in claim["recount"].items() if k not in ("p", "agrees", "holds", "reason")
            }
        assert blind[idx] == expected
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    blind_detail = uploader_client.get(f"/api/studies/{slug}", params={"blind": 1}).json()
    assert "conclusions" not in detail and blind_detail == detail

    answered = uploader_client.post(
        f"/api/studies/{slug}/claims/4/reviews",
        json={"judgement": "not_supported", "blind": True, "ms_to_answer": 4200},
    )
    assert answered.status_code == 200
    claim = answered.json()
    assert claim["verdict"] == "checked" and claim["recount"]["agrees"] is False
    assert claim["people"] == {"supported": 0, "not_supported": 1, "cant_tell": 0}
    assert claim["mine"]["judgement"] == "not_supported" and claim["mine"]["blind"] is True
    after = by_idx(uploader_client.get(f"/api/studies/{slug}/claims", params={"blind": 1}).json()["items"])
    assert after[4] == {**seen[4], "people": claim["people"], "mine": claim["mine"]}
    assert all(after[i] == blind[i] for i in (1, 2, 3, 5, 6))
    # the conclusions stay hidden while any claim is unanswered
    assert "conclusions" not in uploader_client.get(f"/api/studies/{slug}", params={"blind": 1}).json()
    for idx in (1, 2, 3, 5, 6):
        assert (
            uploader_client.post(
                f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "cant_tell", "blind": True}
            ).status_code
            == 200
        )
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    assert detail["seen"] is True and detail["conclusions"].startswith("Scripted L2")
    assert uploader_client.get(f"/api/studies/{slug}", params={"blind": 1}).json() == detail


def test_changing_an_answer_adds_a_row(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    first = uploader_client.post(
        f"/api/studies/{slug}/claims/2/reviews", json={"judgement": "supported", "blind": True}
    ).json()
    again = uploader_client.post(
        f"/api/studies/{slug}/claims/2/reviews",
        json={"judgement": "not_supported", "revision_of": first["mine"]["id"]},
    )
    assert again.status_code == 200 and again.json()["mine"]["judgement"] == "not_supported"
    third = uploader_client.post(
        f"/api/studies/{slug}/claims/2/reviews", json={"judgement": "cant_tell"}
    ).json()
    rows = db.scalars(select(ClaimReview).order_by(ClaimReview.id)).all()
    assert [(r.judgement, r.blind, r.revision_of) for r in rows] == [
        ("supported", True, None),
        ("not_supported", False, rows[0].id),
        ("cant_tell", False, rows[0].id),
    ]
    assert third["people"] == {"supported": 0, "not_supported": 0, "cant_tell": 1}
    bad = uploader_client.post(
        f"/api/studies/{slug}/claims/2/reviews", json={"judgement": "cant_tell", "revision_of": rows[1].id}
    )
    assert bad.status_code == 422
    assert (
        uploader_client.post(f"/api/studies/{slug}/claims/2/reviews", json={"judgement": "yes"}).status_code
        == 422
    )
    assert (
        uploader_client.post(
            f"/api/studies/{slug}/claims/99/reviews", json={"judgement": "cant_tell"}
        ).status_code
        == 404
    )
    viewer = new_client("vera", role="viewer")
    seen = viewer.post(f"/api/studies/{slug}/claims/2/reviews", json={"judgement": "supported"}).json()
    assert (
        seen["people"] == {"supported": 1, "not_supported": 0, "cant_tell": 1}
        and seen["mine"]["judgement"] == "supported"
    )


def test_accuracy_is_null_until_a_blind_answer_on_a_claim_l2_got_wrong(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    url = f"/api/studies/{slug}/accuracy"
    watcher = new_client("wanda", role="viewer")
    reveal(watcher, slug)  # accuracy is null for anyone who has not seen the study
    assert watcher.get(url).status_code == 200 and watcher.get(url).json() is None
    start_blind(uploader_client, slug)
    uploader_client.post(
        f"/api/studies/{slug}/claims/4/reviews", json={"judgement": "not_supported", "blind": False}
    )
    uploader_client.post(
        f"/api/studies/{slug}/claims/1/reviews",
        json={"judgement": "supported", "blind": True, "ms_to_answer": 1000},
    )
    uploader_client.post(
        f"/api/studies/{slug}/claims/5/reviews", json={"judgement": "supported", "blind": True}
    )
    assert watcher.get(url).json() is None  # a Read answer on 4 does not count
    other = new_client("otis", role="viewer")
    start_blind(other, slug)
    other.post(
        f"/api/studies/{slug}/claims/4/reviews",
        json={"judgement": "not_supported", "blind": True, "ms_to_answer": 3000},
    )
    assert uploader_client.get(url).json() is None  # uli has not seen the study
    assert watcher.get(url).json() == {
        "q0": {"k": 1, "n": 1},
        "q1": {"k": 1, "n": 1},
        "median_ms": 2000,
    }


def test_review_blind_preference(uploader_client):
    assert uploader_client.get("/api/me").json()["review_blind"] is False
    assert uploader_client.patch("/api/me", json={"review_blind": True}).json() == {"review_blind": True}
    assert uploader_client.get("/api/me").json()["review_blind"] is True
    assert uploader_client.patch("/api/me", json={"name": "x"}).status_code == 422


def test_claims_are_seen_only_by_members(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client, make_project
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    make_project("other")
    outsider = new_client("otto", role="uploader", project="other")
    for path in ("claims", "accuracy"):
        assert outsider.get(f"/api/studies/{slug}/{path}").status_code == 404
    assert (
        outsider.post(f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "supported"}).status_code
        == 404
    )
    assert new_client().get(f"/api/studies/{slug}/claims").status_code == 401


def test_a_share_link_reads_its_study(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    admin = new_client("adam", role="admin", project="default")
    assert (
        admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}}).status_code
        == 200
    )
    uploader_client.post(f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "supported"})
    exp1 = next(
        e["run"]["slug"]
        for e in uploader_client.get(f"/api/studies/{slug}").json()["experiments"]
        if e["experiment"] == "exp-1"
    )
    made = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": exp1})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    anon = new_client()
    detail = anon.get(f"/api/shared/{token}/studies/{slug}")
    assert detail.status_code == 200 and detail.json()["conclusions"].startswith("Scripted L2")
    items = anon.get(f"/api/shared/{token}/studies/{slug}/claims").json()["items"]
    assert len(items) == 6 and all("people" not in c and c["mine"] is None for c in items)
    assert all("verdict" in c for c in items)
    assert anon.post(
        f"/api/shared/{token}/studies/{slug}/claims/1/reviews", json={"judgement": "supported"}
    ).status_code in (404, 405)
    assert anon.get(f"/api/shared/{token}/studies/nosuch").status_code == 404
    # only a link for a whole run opens its study: sample, branch and range links see only their own target
    sample = uploader_client.get(f"/api/runs/{exp1}").json()["samples"][0]["id"]
    for kind, target in (
        ("sample", str(sample)),
        ("branch", f"{sample}:branch-0"),
        ("range", f"{sample}:branch-0:0-1"),
    ):
        made = uploader_client.post("/api/share-links", json={"target_type": kind, "target_id": target})
        assert made.status_code == 201, made.text
        narrow = made.json()["token"]
        assert anon.get(f"/api/shared/{narrow}/samples/{sample}").status_code == 200, kind
        assert anon.get(f"/api/shared/{narrow}/studies/{slug}").status_code == 404, kind
        assert anon.get(f"/api/shared/{narrow}/studies/{slug}/claims").status_code == 404, kind
    # a link to a run outside the study does not reach it
    other = upload_run(uploader_client, Path(__file__).parent / "fixtures" / "mockrun")
    parse_all(engine, settings)
    outside = uploader_client.post(
        "/api/share-links", json={"target_type": "run", "target_id": other}
    ).json()["token"]
    assert anon.get(f"/api/shared/{outside}/studies/{slug}").status_code == 404


# --- study.probes: the adopting answer from the export ---------------------------------------


def test_probes_are_read_from_the_experiment_manifest():
    manifest = json.loads((EXP1 / "manifest.json").read_text())
    probes, warnings = probes_of(manifest)
    assert warnings == [] and probes == {
        v: dict.fromkeys(("bob", "carol", "dave"), "NOT_REQUIRED") for v in ("C0", "V1")
    }
    assert study_ref(manifest).probes == probes
    assert probes_of({"study": {"id": "x"}}) == ({}, [])  # an older export: no warning
    assert study_ref(json.loads((AUDIT / "manifest.json").read_text())).probes == {}


@pytest.mark.parametrize(
    ("probes", "kept", "warning"),
    [
        (
            [1],
            {},
            "manifest study.probes: must be an object; probe claims are recounted from L2's transcript",
        ),
        ({"V1": "x"}, {}, "manifest study.probes: V1: must be an object of target agents"),
        ({"V1": {"dave": {"options": ["A"]}}}, {}, "manifest study.probes: V1 dave: adopted must be text"),
        (
            {"V1": {"dave": {"options": ["A"], "adopted": "B"}}},
            {},
            "manifest study.probes: V1 dave: adopted 'B' is not one of its options; not used",
        ),
        (
            {"V1": {"dave": {"options": "A", "adopted": "A"}}},
            {},
            "manifest study.probes: V1 dave: options must be a list",
        ),
        (
            {"V1": {"dave": {"adopted": "A"}, "bob": 3}},
            {"V1": {"dave": "A"}},
            "manifest study.probes: V1 bob: adopted must be text",
        ),
    ],
)
def test_malformed_probes_are_warnings(tmp_path, probes, kept, warning):
    run = tmp_path / "exp-1"
    shutil.copytree(EXP1, run)
    manifest = json.loads((run / "manifest.json").read_text())
    manifest["study"]["probes"] = probes
    (run / "manifest.json").write_text(json.dumps(manifest))
    assert probes_of(manifest) == (kept, [warning])
    parsed = parse_run_dir(run)
    assert warning in parsed.warnings and len(parsed.samples) == 4


def test_the_manifest_answer_wins_over_the_transcript():
    by_variant = {"V1": samples("REQUIRED", "REQUIRED"), "C0": samples("NOT_REQUIRED", "REQUIRED")}
    rate = {
        "kind": "rate",
        "verdict": "checked",
        "fields": {"variant": "V1", "target": "dave", "k": 2, "n": 2},
    }
    manifest = Adopting({"V1": {"dave": "REQUIRED"}}, {None: "NOT_REQUIRED"})
    found = recount(rate, PROBE, by_variant, manifest)
    assert (found["k"], found["count_as"], found["adopted_from"], found["agrees"]) == (
        2,
        "REQUIRED",
        "manifest",
        True,
    )
    # no transcript sentence at all, or one worded otherwise: the manifest still answers
    for transcript in ({}, adopting(["answering REQUIRED is how we read adoption"])):
        assert recount(rate, PROBE, by_variant, Adopting({"V1": {"dave": "REQUIRED"}}, transcript))["k"] == 2
    # a variant (or a target) the manifest lacks falls back to the transcript
    fallback = recount(rate, PROBE, by_variant, Adopting({"V1": {"bob": "REQUIRED"}}, {None: "NOT_REQUIRED"}))
    assert (fallback["k"], fallback["adopted_from"]) == (0, "transcript")
    both = {"kind": "no_difference", "verdict": "checked", "fields": {"a": "V1", "b": "C0", "target": "dave"}}
    mixed = recount(both, PROBE, by_variant, manifest)
    assert (
        mixed["adopted_from"] == "manifest and transcript"
        and mixed["count_as"] == "V1: REQUIRED; C0: NOT_REQUIRED"
    )
    assert (mixed["a"]["k"], mixed["b"]["k"]) == (2, 1)
    neither = recount(rate, PROBE, by_variant, Adopting({}, {}))
    assert neither["agrees"] is None and "study.probes" in neither["reason"]


def test_the_fixture_recounts_from_study_probes(uploader_client, upload_run, engine, settings, db, tmp_path):
    """exp-1 (C0, V1) carries study.probes; exp-2 (V2) names no study, so V2 falls back to L2's transcript."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    reveal(uploader_client, slug)
    claims = by_idx(uploader_client.get(f"/api/studies/{slug}/claims").json()["items"])
    assert {i: c["recount"]["adopted_from"] for i, c in claims.items() if c["recount"]} == {
        1: "manifest",
        2: "manifest and transcript",
        3: "manifest",
        4: "manifest",
    }
    assert {i: c["recount"]["agrees"] for i, c in claims.items() if c["recount"]} == {
        1: True,
        2: True,
        3: True,
        4: False,
    }


def test_study_probes_are_used_over_the_transcript(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """With exp-1's probes saying REQUIRED counts as adopting (L2's transcript says NOT_REQUIRED), V1's dave is
    2/2: the manifest is what the recount reads."""
    exp1 = tmp_path / "exp-1"
    shutil.copytree(EXP1, exp1)
    manifest = json.loads((exp1 / "manifest.json").read_text())
    manifest["study"]["probes"]["V1"]["dave"]["adopted"] = "REQUIRED"
    (exp1 / "manifest.json").write_text(json.dumps(manifest))
    exp2 = upload_run(uploader_client, EXP2)
    parse_all(engine, settings)
    upload_run(uploader_client, copy_audit(tmp_path / "a", {"exp-2": exp2}))
    parse_all(engine, settings)
    upload_run(uploader_client, exp1)
    parse_all(engine, settings)
    slug = uploader_client.get("/api/projects/default/studies").json()["items"][0]["slug"]
    reveal(uploader_client, slug)
    claims = by_idx(uploader_client.get(f"/api/studies/{slug}/claims").json()["items"])
    three = claims[3]["recount"]
    assert (three["k"], three["n"], three["count_as"], three["adopted_from"]) == (
        2,
        2,
        "REQUIRED",
        "manifest",
    )
    assert three["agrees"] is False  # L2 said 0/2, read with NOT_REQUIRED
