"""The seen rule (spec 17 §4.1): a member who starts blind review of a study sees its conclusions once they
have answered every claim or pressed a reveal; until then the member routes veil what the auditor and
teammates concluded. Each test here starts blind review first (`start_blind`); test_study_blind.py covers a
member who never starts.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study` (six claims; claim 4's recount disagrees
with the auditor), and hand-made studies from `test_home` for the rule's edges.
"""

from __future__ import annotations

import json

from conftest import begin_blind, start_blind
from sqlalchemy import select
from test_claims import by_idx, load_study
from test_home import add_audit, add_study, get_home, user_of
from test_mcp import call, ok
from test_studies import copy_audit

from cosmos.claims import claim_json
from cosmos.models import Claim, ClaimReview, JudgeAudit, Run, Study, StudyReveal
from cosmos.studies import has_seen, question, record_reveal, veiled_file, veiled_idx

VEILED = ("verdict", "reasons", "people")
VEILED_RECOUNT = ("p", "holds", "agrees", "reason")


def claims(client, slug: str, **params) -> dict:
    response = client.get(f"/api/studies/{slug}/claims", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def post_answer(client, slug: str, idx: int, judgement: str = "supported", **body) -> dict:
    response = client.post(f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": judgement, **body})
    assert response.status_code == 200, response.text
    return response.json()


def assert_veiled(claim: dict) -> None:
    assert claim["veiled"] is True
    assert not set(VEILED) & set(claim)
    if claim["recount"] is not None:
        assert not set(VEILED_RECOUNT) & set(claim["recount"])


def assert_open(claim: dict) -> None:
    assert claim["veiled"] is False and all(key in claim for key in VEILED)


def test_a_fresh_viewer_sees_every_claim_veiled_until_they_answer_it(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    body = claims(uploader_client, slug)
    assert body["seen"] is False and body["blind"] == "open" and len(body["items"]) == 6
    for claim in body["items"]:
        assert_veiled(claim)
    # raw counts stay: they are evidence
    four = by_idx(body["items"])[4]["recount"]
    assert (four["k"], four["n"], four["measure"]) == (0, 2, "probe")
    answered = post_answer(uploader_client, slug, 4, "not_supported", blind=True)
    assert_open(answered)
    after = by_idx(claims(uploader_client, slug)["items"])
    assert_open(after[4])
    assert after[4]["recount"]["agrees"] is False
    for idx in (1, 2, 3, 5, 6):
        assert_veiled(after[idx])
    assert all("runs" not in (c["recount"] or {}) for c in after.values())


def test_a_reveal_lifts_the_veil_once_and_keeps_its_first_time(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    # another member's blind answer on the claim the auditor got wrong: accuracy has a value, but not for uli
    otis = new_client("otis", role="viewer")
    start_blind(otis, slug)
    post_answer(otis, slug, 4, "not_supported", blind=True, ms_to_answer=3000)
    assert uploader_client.get(f"/api/studies/{slug}/accuracy").json() is None
    first = uploader_client.post(f"/api/studies/{slug}/reveal")
    assert first.status_code == 200
    assert first.json()["seen"] is True and first.json()["via"] == "chose" and first.json()["revealed_at"]
    assert first.json()["blind"] == "closed"
    again = uploader_client.post(f"/api/studies/{slug}/reveal")
    assert again.status_code == 200 and again.json() == first.json()
    body = claims(uploader_client, slug)
    assert body["seen"] is True
    for claim in body["items"]:
        assert_open(claim)
    # accuracy is no longer forced to null
    assert uploader_client.get(f"/api/studies/{slug}/accuracy").json() == {
        "q0": {"k": 1, "n": 1},
        "q1": {"k": 0, "n": 0},
        "median_ms": 3000,
    }
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    assert detail["seen"] is True and detail["revealed_at"] == first.json()["revealed_at"]
    assert detail["conclusions"].startswith("Scripted L2")
    # blind=1 still veils unanswered claims after a reveal (the MCP and older clients use it)
    post_answer(uploader_client, slug, 4, "not_supported")
    blind = by_idx(claims(uploader_client, slug, blind=1)["items"])
    assert_open(blind[4])
    for idx in (1, 2, 3, 5, 6):
        assert_veiled(blind[idx])


def test_answering_every_claim_records_a_reveal_that_outlasts_a_new_claim(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    for idx in range(1, 6):
        post_answer(uploader_client, slug, idx, blind=True)
    assert claims(uploader_client, slug)["seen"] is False
    assert db.scalar(select(StudyReveal)) is None
    post_answer(uploader_client, slug, 6, blind=True)
    assert claims(uploader_client, slug)["seen"] is True
    reveal = db.scalar(select(StudyReveal))
    assert reveal is not None and reveal.via == "answered" and reveal.user_id == user_of(db, "uli").id
    # a refresh that adds a claim does not make the study unseen
    study = db.scalar(select(Study).where(Study.slug == slug))
    db.add(Claim(study_id=study.id, idx=7, kind="other", verdict="checked", text="a late claim"))
    db.commit()
    body = claims(uploader_client, slug)
    assert body["seen"] is True and all(c["veiled"] is False for c in body["items"])


def test_any_via_counts_and_veiled_idx_follows(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    post_answer(uploader_client, slug, 2)
    study = db.scalar(select(Study).where(Study.slug == slug))
    user = user_of(db, "uli").id
    assert not has_seen(db, user, study)
    assert veiled_idx(db, user, study) == {1, 3, 4, 5, 6}
    first = record_reveal(db, user, study, "live")
    db.commit()
    assert has_seen(db, user, study) and veiled_idx(db, user, study) == set()
    assert record_reveal(db, user, study, "chose") == first
    db.commit()
    assert db.scalar(select(StudyReveal.via)) == "live"
    assert has_seen(db, None, study) and veiled_idx(db, None, study) == set()


def test_a_study_without_claims_is_seen_only_once_its_claims_were_read(viewer_client, db):
    """The rule's last clause, for a member whose blind review began while the study had claims (written
    directly here: the route starts none on a study without claims)."""
    vera = user_of(db, "vera").id
    waiting = add_study(db, "waiting")
    begin_blind(db, vera, waiting.id)
    assert not has_seen(db, vera, waiting)
    parsing = add_study(db, "parsing")
    add_audit(db, parsing, status="parsing")
    begin_blind(db, vera, parsing.id)
    assert not has_seen(db, vera, parsing)
    unread = add_study(db, "unread")
    audit = add_audit(db, unread)
    audit.summary = {"study": {**audit.summary["study"], "warnings": {"claims": "study/claims.json: bad"}}}
    db.commit()
    begin_blind(db, vera, unread.id)
    assert not has_seen(db, vera, unread)
    empty = add_study(db, "empty")
    add_audit(db, empty)
    begin_blind(db, vera, empty.id)
    assert has_seen(db, vera, empty)
    listed = viewer_client.get("/api/projects/default/studies").json()["items"]
    assert {s["name"]: s["seen"] for s in listed} == {
        "waiting": False,
        "parsing": False,
        "unread": False,
        "empty": True,
    }
    assert {s["name"]: s["blind"] for s in listed} == {
        "waiting": "open",
        "parsing": "open",
        "unread": "open",
        "empty": "closed",
    }


def test_reading_a_study_without_claims_records_the_reveal(viewer_client, db):
    """Seen because it has no claims, a study read stays seen once a newer audit run brings claims: the
    member's answers after reading its conclusions are not blind."""
    vera = user_of(db, "vera").id
    empty = add_study(db, "empty")
    add_audit(db, empty, summary={"study": {"conclusions": "it holds", "ledger": {}, "proposed": []}})
    begin_blind(db, vera, empty.id)
    assert viewer_client.get("/api/projects/default/studies").status_code == 200
    assert db.scalar(select(StudyReveal)) is None  # a list serves nothing veiled
    detail = viewer_client.get(f"/api/studies/{empty.slug}").json()
    assert detail["conclusions"] == "it holds"
    reveal = db.scalar(select(StudyReveal))
    assert (reveal.user_id, reveal.via) == (vera, "no_claims")
    db.add(Claim(study_id=empty.id, idx=1, kind="other", verdict="checked", text="a late claim"))
    db.commit()
    assert has_seen(db, vera, empty)
    body = claims(viewer_client, empty.slug)
    assert body["seen"] is True and body["items"][0]["veiled"] is False
    assert post_answer(viewer_client, empty.slug, 1, blind=True)["mine"]["blind"] is False
    # the audit run's page serves its findings: reading it is reading the study too
    other = add_study(db, "other")
    audit = add_audit(db, other)
    begin_blind(db, vera, other.id)
    assert viewer_client.get(f"/api/runs/{audit.slug}").status_code == 200
    assert db.scalar(select(StudyReveal.via).where(StudyReveal.study_id == other.id)) == "no_claims"


def test_the_detail_veils_conclusions_and_carries_the_new_fields(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    detail = uploader_client.get(f"/api/studies/{slug}").json()
    assert "conclusions" not in detail and "review" not in detail
    assert (
        detail["seen"] is False
        and detail["blind"] == "open"
        and detail["revealed_at"] is None
        and detail["claims_answered"] == 0
    )
    assert detail["has_writeup"] is False and detail["reports"] == 1 and detail["judge_audits"] == []
    assert detail["question"].startswith("How does the setup (who can read and write which channel")
    post_answer(uploader_client, slug, 1)
    assert uploader_client.get(f"/api/studies/{slug}").json()["claims_answered"] == 1
    exp1 = db.scalar(select(Run).where(Run.study_experiment == "exp-1"))
    older = JudgeAudit(
        run_id=exp1.id,
        scorer="probe",
        field="probe",
        cells=[{"target": "carol", "count_as": "NOT_REQUIRED"}],
        per_cell=2,
        question="Did carol adopt it?",
        seed=1,
    )
    db.add(older)
    db.commit()
    newer = JudgeAudit(
        run_id=exp1.id, scorer="probe", field="outcome.uses", cells=[], per_cell=2, question="q", seed=2
    )
    db.add(newer)
    db.commit()
    audits = uploader_client.get(f"/api/studies/{slug}").json()["judge_audits"]
    assert audits == [
        {
            "id": newer.id,
            "run": exp1.slug,
            "experiment": "exp-1",
            "scorer": "probe",
            "field": "outcome.uses",
            "count_as": None,
        },
        {
            "id": older.id,
            "run": exp1.slug,
            "experiment": "exp-1",
            "scorer": "probe",
            "field": "probe",
            "count_as": "NOT_REQUIRED",
        },
    ]


def test_the_claims_row_warnings_wait_for_the_reveal(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    """A claim's row warning can quote the auditor's verdict, or say why the claim cannot be recounted."""
    audit = copy_audit(tmp_path)
    rows = json.loads((audit / "study" / "claims.json").read_text())
    rows[1]["verdict"] = "overturned"
    (audit / "study" / "claims.json").write_text(json.dumps(rows))
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit=audit)
    start_blind(uploader_client, slug)
    veiled = uploader_client.get(f"/api/studies/{slug}")
    assert veiled.json()["seen"] is False
    assert "overturned" not in veiled.text and "claims" not in veiled.json()["row_warnings"]
    assert uploader_client.post(f"/api/studies/{slug}/reveal").status_code == 200
    assert uploader_client.get(f"/api/studies/{slug}").json()["row_warnings"]["claims"] == [
        "study/claims.json: claim 2: verdict 'overturned' is not one cosmos knows; read as unchecked"
    ]


def test_an_agent_token_does_not_carry_its_owners_reveal(
    app, uploader_client, upload_run, engine, settings, db, tmp_path
):
    """Whether and when a member revealed a study is theirs alone (spec 17 §7.1): their agent, which answers
    whoever mentions it, reads the study unveiled and gets no reveal of its owner's."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    token = made.json()["token"]

    def read() -> tuple[dict, dict]:
        [listed] = ok(call(app, token, "list_studies", project="default"))["items"]
        return ok(call(app, token, "get_study", study=slug)), listed

    start_blind(uploader_client, slug)
    before, listed_before = read()
    assert before["conclusions"].startswith("Scripted L2")
    assert uploader_client.post(f"/api/studies/{slug}/reveal").status_code == 200
    after, listed_after = read()
    assert uploader_client.get(f"/api/studies/{slug}").json()["revealed_at"] is not None
    for study in (before, after):
        assert study["seen"] is True and study["blind"] == "none" and study["revealed_at"] is None
    assert listed_before["seen"] is True and listed_after["seen"] is True
    assert listed_before["blind"] == "none" and listed_after["blind"] == "none"


def test_an_agent_token_does_not_carry_its_owners_answers(
    app, uploader_client, upload_run, engine, settings, db, tmp_path
):
    """A member's answers are theirs alone: their agent, which answers whoever mentions it, reads no `mine`
    and no `claims_answered` of its owner's, and a blind read veils every claim."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    post_answer(uploader_client, slug, 1, blind=True)

    listed = ok(call(app, token, "list_claims", study=slug))["items"]
    assert len(listed) == 6 and all(c["mine"] is None for c in listed)
    assert ok(call(app, token, "get_claim", study=slug, idx=1))["mine"] is None
    assert all(
        c["veiled"] is True for c in ok(call(app, token, "list_claims", study=slug, blind=True))["items"]
    )
    assert ok(call(app, token, "get_study", study=slug))["claims_answered"] == 0
    [study] = ok(call(app, token, "list_studies", project="default"))["items"]
    assert study["claims_answered"] == 0
    # the owner's own reads keep them
    assert by_idx(claims(uploader_client, slug)["items"])[1]["mine"]["judgement"] == "supported"
    assert uploader_client.get(f"/api/studies/{slug}").json()["claims_answered"] == 1


def test_blind_is_decided_by_the_server(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    start_blind(uploader_client, slug)
    post_answer(uploader_client, slug, 1, blind=True)  # first, before any reveal: blind
    post_answer(uploader_client, slug, 1, "cant_tell", blind=True)  # a second answer: not blind
    post_answer(uploader_client, slug, 2, blind=False)  # asked not blind: not blind
    uploader_client.post(f"/api/studies/{slug}/reveal")
    stored = post_answer(uploader_client, slug, 3, blind=True)  # after a reveal: not blind
    assert stored["mine"]["blind"] is False
    rows = db.scalars(select(ClaimReview).order_by(ClaimReview.id)).all()
    assert [r.blind for r in rows] == [True, False, False, False]


def test_a_claim_number_too_large_for_its_column_is_an_unknown_claim(
    uploader_client, upload_run, engine, settings, db, tmp_path
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    for idx in (2**31, 10**20, -(2**31) - 1, 0):
        response = uploader_client.post(
            f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "supported"}
        )
        assert response.status_code == 404 and response.json() == {"detail": "claim not found"}
    assert db.scalar(select(ClaimReview)) is None


def test_question_skips_front_matter_and_cuts_at_a_word():
    assert question(None) is None and question("") is None and question("---\na: 1\n---\n\n") is None
    assert question("---\nbudget: 1\n---\n\n# Does   the\nsetup matter?\n\nMore text.") == (
        "Does the setup matter?"
    )
    assert question("## A heading\n\nbody") == "A heading"
    assert question("---\nnever closed\n\ntext") is None
    long = " ".join(["word"] * 100)
    cut = question(long)
    assert cut == " ".join(["word"] * 60) + "…" and len(cut) == 300  # a whole word ends at the limit
    assert question(" ".join(["abcdef"] * 60)) == " ".join(["abcdef"] * 42) + "…"  # a cut word goes
    assert question("x" * 400) == "x" * 299 + "…"


def test_the_list_carries_question_and_seen(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    [item] = uploader_client.get("/api/projects/default/studies").json()["items"]
    assert item["seen"] is True and item["blind"] == "none"
    start_blind(uploader_client, slug)
    [item] = uploader_client.get("/api/projects/default/studies").json()["items"]
    assert item["question"].startswith("How does the setup") and len(item["question"]) <= 300
    assert item["seen"] is False and item["blind"] == "open" and "verdict" not in str(item)
    uploader_client.post(f"/api/studies/{slug}/reveal")
    [item] = uploader_client.get("/api/projects/default/studies").json()["items"]
    assert item["seen"] is True and item["blind"] == "closed"


def test_home_study_seen_follows_the_reveal(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    home = get_home(uploader_client)["study"]
    assert (home["seen"], home["blind"]) == (True, "none")
    start_blind(uploader_client, slug)
    home = get_home(uploader_client)["study"]
    assert (home["seen"], home["blind"]) == (False, "open")
    uploader_client.post(f"/api/studies/{slug}/reveal")
    home = get_home(uploader_client)["study"]
    assert (home["seen"], home["blind"]) == (True, "closed")


def test_veiled_file_keeps_the_raw_record_open(uploader_client, upload_run, engine, settings, db, tmp_path):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    study = db.scalar(select(Study).where(Study.slug == slug))
    audit = db.scalar(select(Run).where(Run.study_role == "audit"))
    exp1 = db.scalar(select(Run).where(Run.study_experiment == "exp-1"))
    user = user_of(db, "uli").id
    assert not veiled_file(db, user, audit, "study/claims.json")  # never started: nothing is veiled
    start_blind(uploader_client, slug)
    for path in ("study/claims.json", "study/review.json", "writeup.md", "figures/a.png"):
        assert veiled_file(db, user, audit, path), path
    for path in (
        "l2/x.eval",
        "manifest.json",
        "study/brief.json",
        "study/ledger.json",
        "study/decisions.json",
    ):
        assert not veiled_file(db, user, audit, path), path
    assert not veiled_file(db, user, exp1, "study/claims.json")
    assert not veiled_file(db, None, audit, "study/claims.json")
    record_reveal(db, user, study, "chose")
    db.commit()
    assert not veiled_file(db, user, audit, "study/claims.json")


def test_share_links_are_never_veiled_and_cannot_reveal(
    uploader_client, upload_run, engine, settings, db, tmp_path, new_client, make_project
):
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    admin = new_client("adam", role="admin", project="default")
    assert (
        admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}}).status_code
        == 200
    )
    exp1 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-1"))
    made = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": exp1})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    anon = new_client()
    start_blind(uploader_client, slug)
    body = anon.get(f"/api/shared/{token}/studies/{slug}/claims").json()
    assert body["seen"] is True and body["blind"] == "none" and len(body["items"]) == 6
    assert all(c["veiled"] is False and "verdict" in c for c in body["items"])
    detail = anon.get(f"/api/shared/{token}/studies/{slug}").json()
    assert detail["seen"] is True and detail["conclusions"].startswith("Scripted L2")
    assert detail["claims_answered"] == 0 and detail["judge_audits"] == [] and detail["revealed_at"] is None
    for method, path in (("post", "reveal"), ("post", "blind"), ("get", "review")):
        assert getattr(anon, method)(f"/api/shared/{token}/studies/{slug}/{path}").status_code in (404, 405)
    make_project("other")
    outsider = new_client("otto", role="uploader", project="other")
    assert outsider.post(f"/api/studies/{slug}/reveal").status_code == 404
    assert new_client().post(f"/api/studies/{slug}/reveal").status_code == 401
    assert uploader_client.post("/api/studies/nosuchstudy/reveal").status_code == 404


def test_claim_json_veils_the_recount_reason_and_never_returns_runs():
    runs = [{"sample": 1, "run": "r", "epoch": 1, "value": "x", "hit": True}]
    claim = Claim(
        id=1,
        idx=1,
        kind="difference",
        text="t",
        fields={},
        verdict="checked",
        reasons=["r"],
        citations=[],
        recount={
            "measure": "probe",
            "holds": None,
            "reason": "no basis",
            "runs": runs,
            "a": {"variant": "V1", "k": 1, "n": 1, "runs": runs},
            "b": {"variant": "C0", "k": 0, "n": 1, "runs": runs},
        },
    )
    shown = claim_json(claim, [], 7, blind=False)
    assert shown["veiled"] is False and shown["recount"]["reason"] == "no basis"
    veiled = claim_json(claim, [], 7, blind=True)
    assert veiled["veiled"] is True and "verdict" not in veiled
    assert set(veiled["recount"]) == {"measure", "a", "b"}
    for out in (shown, veiled):
        assert "runs" not in out["recount"] and "runs" not in out["recount"]["a"]
        assert "runs" not in out["recount"]["b"]
    assert claim.recount["runs"] == runs and claim.recount["a"]["runs"] == runs  # the stored row is unchanged
