"""Blind review is a choice (docs/specs/redesign/RULINGS.md, sixth round; spec 17 §4.1): a study's conclusions
show to a member unless that member is reviewing it blind, from `POST /api/studies/{slug}/blind` until they
have answered every claim or pressed a reveal. `blind` beside `seen` reads `none`, `open` or `closed`.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study`, its audit run given a write-up, a figure,
an HTML report and findings (`test_study_files_veil.audit_folder`), and hand-made studies from `test_home`.
"""

from __future__ import annotations

import conftest
import pytest
from conftest import bearer, start_blind
from sqlalchemy import func, select
from test_claims import by_idx, load_study
from test_home import add_audit, add_study, user_of
from test_study_files_veil import FINDINGS, RESULT_FILES, audit_folder

from cosmos import filetypes
from cosmos import studies as cosmos_studies
from cosmos.models import ClaimReview, StudyBlind, StudyReveal

VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
HIDDEN = ("verdict", "reasons", "people")


@pytest.fixture(autouse=True)
def every_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    """`upload_run` sends the write-up and the figure too (it takes logs, JSON and HTML by default)."""
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)


@pytest.fixture
def study(uploader_client, upload_run, engine, settings, tmp_path) -> tuple[str, str]:
    """The study's slug and its audit run's slug; no one has started blind review."""
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path, audit=audit_folder(tmp_path))
    return slug, uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]


def rows(db, model) -> int:
    return db.scalar(select(func.count()).select_from(model))


def reads(client, slug: str, audit: str) -> dict[str, object]:
    """What the member routes give of the study's conclusions, one entry per place."""
    claims = client.get(f"/api/studies/{slug}/claims").json()
    detail = client.get(f"/api/studies/{slug}").json()
    run = client.get(f"/api/runs/{audit}").json()
    return {
        "seen": (claims["seen"], claims["blind"], detail["seen"], detail["blind"]),
        "verdicts": all(not set(HIDDEN) - set(c) for c in claims["items"]),
        "recount": any("agrees" in (c["recount"] or {}) for c in claims["items"]),
        "conclusions": "conclusions" in detail,
        "writeup": client.get(f"/api/studies/{slug}/writeup").status_code,
        "view": client.get(f"/api/runs/{audit}/reports/writeup.md").json()["veiled"],
        "frame": client.get(f"/api/runs/{audit}/frame", params={"path": "report.html"}).status_code,
        "files": {client.get(f"/api/runs/{audit}/files/{path}").status_code for path in RESULT_FILES},
        "listed": any(f["veiled"] for f in run["files"]),
        "findings": run["findings"] == FINDINGS,
        "shelf": any(i["veiled"] for i in client.get(f"/api/studies/{slug}/reports").json()["items"]),
    }


SHOWN = {
    "verdicts": True,
    "recount": True,
    "conclusions": True,
    "writeup": 200,
    "view": False,
    "frame": 200,
    "files": {200},
    "listed": False,
    "findings": True,
    "shelf": False,
}
WITHHELD = {
    "verdicts": False,
    "recount": False,
    "conclusions": False,
    "writeup": 409,
    "view": True,
    "frame": 409,
    "files": {409},
    "listed": True,
    "findings": False,
    "shelf": True,
}


def test_a_member_who_never_started_sees_everything_and_nothing_is_written(study, viewer_client, db):
    slug, audit = study
    got = reads(viewer_client, slug, audit)
    assert got.pop("seen") == (True, "none", True, "none")
    assert got == SHOWN
    assert viewer_client.get(f"/api/studies/{slug}/accuracy").status_code == 200
    assert rows(db, StudyReveal) == 0 and rows(db, StudyBlind) == 0


def test_starting_veils_it_all_at_once_and_a_reveal_lifts_it(study, viewer_client, db):
    slug, audit = study
    assert start_blind(viewer_client, slug) == {"seen": False, "blind": "open"}
    got = reads(viewer_client, slug, audit)
    assert got.pop("seen") == (False, "open", False, "open")
    assert got == WITHHELD
    assert viewer_client.get(f"/api/studies/{slug}/accuracy").json() is None
    revealed = viewer_client.post(f"/api/studies/{slug}/reveal").json()
    assert revealed["seen"] is True and revealed["blind"] == "closed" and revealed["via"] == "chose"
    got = reads(viewer_client, slug, audit)
    assert got.pop("seen") == (True, "closed", True, "closed")
    assert got == SHOWN


def test_each_route_asks_the_seen_rule_once(study, viewer_client, monkeypatch: pytest.MonkeyPatch):
    """`seen` is `blind` not open: the detail, claims and blind routes work the rule out once a request."""
    slug, _ = study
    start_blind(viewer_client, slug)
    asked: list[int] = []
    rule = cosmos_studies._seen_since_start
    monkeypatch.setattr(cosmos_studies, "_seen_since_start", lambda *a: asked.append(1) or rule(*a))
    for method, path in (("GET", ""), ("GET", "/claims"), ("POST", "/blind")):
        asked.clear()
        got = viewer_client.request(method, f"/api/studies/{slug}{path}").json()
        assert (got["seen"], got["blind"], len(asked)) == (False, "open", 1), path


def test_answering_every_claim_closes_blind_review(study, viewer_client, db):
    slug, audit = study
    start_blind(viewer_client, slug)
    for idx in range(1, 7):
        answered = viewer_client.post(
            f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "supported", "blind": True}
        )
        assert answered.status_code == 200, answered.text
    got = reads(viewer_client, slug, audit)
    assert got.pop("seen") == (True, "closed", True, "closed")
    assert got == SHOWN
    assert db.scalar(select(StudyReveal.via)) == "answered"


def test_answering_every_claim_without_starting_writes_no_reveal(study, viewer_client, db):
    slug, audit = study
    for idx in range(1, 7):
        viewer_client.post(f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "supported"})
    assert reads(viewer_client, slug, audit)["seen"] == (True, "none", True, "none")
    assert viewer_client.get(f"/api/studies/{slug}").json()["revealed_at"] is None
    assert rows(db, StudyReveal) == 0 and rows(db, StudyBlind) == 0


def test_two_members_are_independent(study, viewer_client, uploader_client, db):
    slug, audit = study
    start_blind(viewer_client, slug)
    assert reads(viewer_client, slug, audit)["conclusions"] is False
    mine = reads(uploader_client, slug, audit)
    assert mine.pop("seen") == (True, "none", True, "none") and mine == SHOWN
    start_blind(uploader_client, slug)
    uploader_client.post(f"/api/studies/{slug}/reveal")
    assert reads(viewer_client, slug, audit)["seen"] == (False, "open", False, "open")
    assert reads(uploader_client, slug, audit)["seen"] == (True, "closed", True, "closed")


def test_post_blind_is_idempotent_and_never_starts_again(study, viewer_client, uploader_client, db):
    slug, _ = study
    first = viewer_client.post(f"/api/studies/{slug}/blind")
    again = viewer_client.post(f"/api/studies/{slug}/blind")
    assert first.status_code == again.status_code == 200 and first.json() == again.json()
    assert rows(db, StudyBlind) == 1
    viewer_client.post(f"/api/studies/{slug}/reveal")
    assert start_blind(viewer_client, slug) == {"seen": True, "blind": "closed"}
    assert rows(db, StudyBlind) == 1
    # uli answers every claim without starting: blind review cannot start after that
    for idx in range(1, 7):
        uploader_client.post(f"/api/studies/{slug}/claims/{idx}/reviews", json={"judgement": "supported"})
    assert start_blind(uploader_client, slug) == {"seen": True, "blind": "none"}
    assert rows(db, StudyBlind) == 1


def test_a_study_without_claims_starts_no_blind_review(viewer_client, db):
    empty = add_study(db, "empty")
    add_audit(db, empty, summary={"study": {"conclusions": "it holds", "ledger": {}, "proposed": []}})
    assert start_blind(viewer_client, empty.slug) == {"seen": True, "blind": "none"}
    detail = viewer_client.get(f"/api/studies/{empty.slug}").json()
    assert detail["conclusions"] == "it holds" and detail["blind"] == "none"
    assert rows(db, StudyBlind) == 0 and rows(db, StudyReveal) == 0  # reading it records nothing either


def test_a_reveal_without_blind_review_writes_nothing(study, viewer_client, db):
    slug, _ = study
    response = viewer_client.post(f"/api/studies/{slug}/reveal")
    assert response.status_code == 200
    assert response.json() == {"seen": True, "blind": "none", "revealed_at": None, "via": None}
    assert rows(db, StudyReveal) == 0
    assert start_blind(viewer_client, slug) == {"seen": False, "blind": "open"}


def test_an_answer_is_blind_only_while_blind_review_is_open(study, viewer_client, uploader_client, db):
    slug, _ = study
    vera = user_of(db, "vera").id
    viewer_client.post(
        f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "supported", "blind": True}
    )
    start_blind(uploader_client, slug)
    uploader_client.post(
        f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "supported", "blind": True}
    )
    uploader_client.post(
        f"/api/studies/{slug}/claims/1/reviews", json={"judgement": "cant_tell", "blind": True}
    )
    stored = db.execute(select(ClaimReview.user_id, ClaimReview.blind).order_by(ClaimReview.id)).all()
    uli = user_of(db, "uli").id
    assert [tuple(r) for r in stored] == [(vera, False), (uli, True), (uli, False)]
    claim = by_idx(viewer_client.get(f"/api/studies/{slug}/claims").json()["items"])[1]
    assert claim["veiled"] is False and claim["mine"]["blind"] is False


def test_a_study_thread_shows_to_a_member_who_never_started(study, viewer_client, uploader_client):
    slug, _ = study
    posted = uploader_client.post(
        "/api/comments", json={"target_type": "study", "target_id": slug, "body": "the study"}
    )
    assert posted.status_code == 201, posted.text
    target = {"target_type": "study", "target_id": slug}
    assert viewer_client.get("/api/comments", params=target).status_code == 200
    start_blind(viewer_client, slug)
    assert viewer_client.get("/api/comments", params=target).status_code == 404


def test_every_kind_of_caller_gets_what_reveal_gives(
    study, uploader_client, new_client, make_user, make_token, make_project, db
):
    slug, audit = study
    otto = make_user("otto", role="uploader")
    full, upload = make_token(otto), make_token(otto, scope="upload")
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    agent = made.json()["token"]
    admin = new_client("adam", role="admin", project="default")
    on = admin.patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200
    link = uploader_client.post("/api/share-links", json={"target_type": "run", "target_id": audit})
    assert link.status_code == 201, link.text
    share = f"/api/shared/{link.json()['token']}"
    make_project("other")
    outsider = new_client("olga", role="uploader", project="other")
    anon = new_client()

    def both(client, prefix: str = "/api", study_slug: str = slug, **headers) -> tuple[int, int]:
        started = client.post(f"{prefix}/studies/{study_slug}/blind", headers=headers).status_code
        revealed = client.post(f"{prefix}/studies/{study_slug}/reveal", headers=headers).status_code
        return started, revealed

    assert both(anon, **bearer(full)) == (200, 200)
    assert db.scalar(select(StudyBlind.user_id)) == otto.id
    for headers in (bearer(upload), bearer(agent)):
        started, revealed = both(anon, **headers)
        assert started == revealed and started in (401, 403, 404), headers
    assert both(anon, share)[0] == both(anon, share)[1] and both(anon, share)[0] in (404, 405)
    assert both(outsider) == (404, 404)
    assert both(anon) == (401, 401)
    assert both(uploader_client, study_slug="nosuchstudy") == (404, 404)
    assert both(uploader_client) == (200, 200)
    assert rows(db, StudyBlind) == 2


def test_one_message_by_its_place_gives_a_blind_member_what_the_list_gives(
    study, viewer_client, uploader_client, new_client
):
    """The transcripts are the evidence, not the conclusions: blind review does not change what the messages
    list gives, and one message by its place gives exactly that item, of the audit's run and the experiments'.
    An agent's token reads neither here: agents read over MCP, and stay out of blind review."""
    slug, _ = study
    made = uploader_client.post("/api/projects/default/agents", json={"handle": "scout", "runner": "bridge"})
    assert made.status_code == 201, made.text
    agent = new_client()
    agent.headers["Authorization"] = f"Bearer {made.json()['token']}"
    start_blind(viewer_client, slug)
    runs = viewer_client.get("/api/runs").json()["items"]
    assert len(runs) == 3
    for run in runs:
        sample = viewer_client.get(f"/api/runs/{run['slug']}").json()["samples"][0]
        key = viewer_client.get(f"/api/samples/{sample['id']}").json()["branches"][0]["key"]
        base = f"/api/samples/{sample['id']}/branches/{key}/messages"
        listed = viewer_client.get(base)
        assert listed.status_code == 200 and listed.json()["items"], run["slug"]
        for m in listed.json()["items"][:3]:
            one = viewer_client.get(f"{base}/{m['seq']}", params={"kind": m["kind"]})
            cut = {"content": m["content"][:4000], "truncated": len(m["content"]) > 4000}
            assert one.status_code == 200 and one.json() == {**m, **cut}
        first = listed.json()["items"][0]["seq"]
        for path in (base, f"{base}/{first}"):
            assert agent.get(path).status_code == 401
    assert viewer_client.get(f"/api/studies/{slug}").json()["blind"] == "open"
