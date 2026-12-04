"""Threads (spec 15 §4.1, §2.5, §4.12, §4.13): comments on studies and claims, resolving and reopening a
thread, `GET /api/threads` per scope and in the server's order, the veil on study-bound threads, the
notifications of study and claim threads, the threads of a share link and the live streams a comment writes.

Like test_notifications.py, the world (the rollback fixture parsed once, a study with three claims and its
audit run, an agent) is built once per module; what each test writes is removed after it.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from conftest import _truncate, bearer, dev_login, start_blind, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session
from test_home import add_audit, add_run, add_study

from cosmos import mail, notifications, threads
from cosmos.agents.inbox import _anchor
from cosmos.api.app import create_app
from cosmos.api.comments import thread_label, thread_url
from cosmos.auth import create_api_token
from cosmos.config import Settings
from cosmos.models import (
    Comment,
    LiveEvent,
    LiveStream,
    Notification,
    Page,
    ProjectMember,
    Run,
    Study,
    StudyReveal,
    User,
)
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


@dataclass
class World:
    settings: Settings
    engine: Engine
    app: object
    uli: TestClient  # uploader in default, uploaded the run
    vera: TestClient  # viewer in default
    otto: TestClient  # uploader in default, owns the agent
    pam: TestClient  # admin of default
    anon: TestClient
    bot_token: str  # a CI bot user's token
    agent_token: str  # @helper, owned by otto
    run: str
    sample: int
    study: str  # three claims
    audit: str  # the study's audit run


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("threads")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="threads-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("uli", "vera", "otto", "pam", "anon")}
    dev_login(clients["uli"], "uli", "uploader")
    dev_login(clients["vera"], "vera", "viewer")
    dev_login(clients["otto"], "otto", "uploader")
    dev_login(clients["pam"], "pam", "admin", "default")
    run = upload(clients["uli"], FIXTURES / "rollback", {"sha": SHA, "branch": "main", "name": "release"})
    assert run_worker(settings, once=True) == 1
    sample = next(
        s["id"] for s in clients["uli"].get(f"/api/runs/{run}").json()["samples"] if s["condition"] == "l1"
    )
    on = clients["pam"].patch("/api/projects/default", json={"settings": {"sharing": {"enabled": True}}})
    assert on.status_code == 200, on.text
    made = clients["otto"].post(
        "/api/projects/default/agents",
        json={"handle": "helper", "runner": "bridge", "settings": {"who_can_mention": "project"}},
    )
    assert made.status_code == 201, made.text
    with Session(engine) as db:
        study = add_study(db, "drift")
        audit = add_audit(db, study, claims=3)
        bot = User(login="acme/evals[ci]")
        db.add(bot)
        db.flush()
        db.add(ProjectMember(project_id=1, user_id=bot.id, role="uploader", source="invite"))
        _, bot_token = create_api_token(db, bot, "ci", "full")
        db.commit()
        slugs = (study.slug, audit.slug)
    try:
        yield World(
            settings=settings,
            engine=engine,
            app=app,
            **clients,
            bot_token=bot_token,
            agent_token=made.json()["token"],
            run=run,
            sample=sample,
            study=slugs[0],
            audit=slugs[1],
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


@pytest.fixture(autouse=True)
def fresh(world: World) -> Iterator[None]:
    yield
    with world.engine.begin() as conn:
        conn.execute(
            text(
                "TRUNCATE comments, thread_states, thread_marks, live_streams, live_events, notifications, "
                "study_blinds, study_reveals, claim_reviews, share_links, pages RESTART IDENTITY CASCADE"
            )
        )


def post(client: TestClient, target_type: str, target_id: str, body: str = "a comment", **extra) -> dict:
    response = client.post(
        "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": body, **extra}
    )
    assert response.status_code == 201, response.text
    return response.json()


def listed(client: TestClient, **params) -> dict:
    response = client.get("/api/threads", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def keys(body: dict) -> list[tuple[str, str]]:
    return [(t["target_type"], t["target_id"]) for t in body["items"]]


def change(client: TestClient, action: str, target_type: str, target_id: str):
    return client.post(f"/api/threads/{action}", json={"target_type": target_type, "target_id": target_id})


def reveal(client: TestClient, study: str) -> None:
    assert client.post(f"/api/studies/{study}/reveal").status_code == 200


def answer(client: TestClient, study: str, *idxs: int) -> None:
    for idx in idxs:
        response = client.post(
            f"/api/studies/{study}/claims/{idx}/reviews", json={"judgement": "supported", "blind": True}
        )
        assert response.status_code == 200, response.text


def notes(world: World, login: str) -> list[Notification]:
    with Session(world.engine) as db:
        user = db.scalar(select(User).where(User.login == login))
        return list(
            db.scalars(select(Notification).where(Notification.user_id == user.id).order_by(Notification.id))
        )


# --- targets, links and labels ----------------------------------------------------------------


def test_comments_on_studies_and_claims(world: World):
    reveal(world.uli, world.study)
    own = post(world.uli, "study", world.study, "what drives the drift?")
    claim = post(world.uli, "claim", f"{world.study}:02", "is this one right?")
    assert (own["study_slug"], own["run_slug"], own["thread_status"]) == (world.study, None, "open")
    assert claim["target_id"] == f"{world.study}:2" and claim["study_slug"] == world.study
    assert (
        world.uli.post(
            "/api/comments", json={"target_type": "claim", "target_id": f"{world.study}:9", "body": "x"}
        ).status_code
        == 404
    )
    for bad in (f"{world.study}:0", f"{world.study}", f"{world.study}:x"):
        refused = world.uli.post(
            "/api/comments", json={"target_type": "claim", "target_id": bad, "body": "x"}
        )
        assert refused.status_code == 400, bad
    assert (
        world.uli.post(
            "/api/comments", json={"target_type": "study", "target_id": "nostudy", "body": "x"}
        ).status_code
        == 404
    )
    body = world.uli.get("/api/comments", params={"study": world.study}).json()["items"]
    assert [c["id"] for c in body] == [own["id"], claim["id"]]
    # an ask's messages go through the asks API
    asked = world.uli.post("/api/comments", json={"target_type": "ask", "target_id": "1", "body": "x"})
    assert asked.status_code == 422 and "POST /api/asks/{id}/messages" in asked.json()["detail"]
    got = world.uli.get("/api/comments", params={"target_type": "ask", "target_id": "1"})
    assert got.status_code == 422


def test_thread_urls_open_the_thread_and_labels_name_it(world: World):
    s, base = world.settings, "http://testserver"
    assert thread_url(s, "run", "abc") == f"{base}/runs/abc?panel=threads&thread=run%3Aabc"
    assert thread_url(s, "sample", "12") == f"{base}/samples/12?panel=threads&thread=sample%3A12"
    assert thread_url(s, "branch", "12:branch-1") == (
        f"{base}/samples/12?branch=branch-1&panel=threads&thread=branch%3A12%3Abranch-1"
    )
    assert thread_url(s, "message", "12:branch-1:4") == (
        f"{base}/samples/12?branch=branch-1&panel=threads&thread=message%3A12%3Abranch-1%3A4#msg-4"
    )
    assert thread_url(s, "range", "12:branch-1:4-6") == (
        f"{base}/samples/12?branch=branch-1&panel=threads&thread=range%3A12%3Abranch-1%3A4-6#msg-4-6"
    )
    assert thread_url(s, "study", "st1") == f"{base}/studies/st1?panel=threads&thread=study%3Ast1"
    assert thread_url(s, "claim", "st1:3") == (
        f"{base}/studies/st1?tab=claims&panel=threads&thread=claim%3Ast1%3A3#claim-3"
    )
    assert thread_label("study", "st1") == "study st1"
    assert thread_label("claim", "st1:3") == "claim 3 of st1"
    assert thread_label("run", "abc") == "run abc"
    assert thread_label("range", "12:branch-1:4-6") == "messages #4–6 on branch-1 of sample 12"


def test_inbox_anchors_only_sample_targets():
    none = {"sample": None, "branch": None, "seq": None, "seq_to": None}
    assert _anchor("run", "abc") == none
    assert _anchor("study", "st1") == none
    assert _anchor("claim", "st1:3") == none
    assert _anchor("range", "12:branch-1:4-6") == {"sample": 12, "branch": "branch-1", "seq": 4, "seq_to": 6}


# --- resolve and reopen -----------------------------------------------------------------------


def test_resolve_and_reopen_by_a_viewer_are_idempotent(world: World):
    post(world.uli, "run", world.run, "is the rewrite real?")
    first = change(world.vera, "resolve", "run", world.run)
    assert first.status_code == 200, first.text
    state = first.json()
    assert (
        state["status"] == "resolved" and state["resolved_by"] == {"login": "vera"} and state["resolved_at"]
    )
    assert [(m["action"], m["by"], m["comment_id"]) for m in state["marks"]] == [
        ("resolved", {"login": "vera"}, None)
    ]
    again = change(world.uli, "resolve", "run", world.run).json()
    assert again["resolved_by"] == {"login": "vera"} and len(again["marks"]) == 1
    reopened = change(world.uli, "reopen", "run", world.run).json()
    assert (
        reopened["status"] == "open" and reopened["resolved_at"] is None and reopened["resolved_by"] is None
    )
    assert [m["action"] for m in reopened["marks"]] == ["resolved", "reopened"]
    assert len(change(world.uli, "reopen", "run", world.run).json()["marks"]) == 2
    # nothing to resolve where nobody wrote
    empty = change(world.vera, "resolve", "sample", str(world.sample))
    assert empty.status_code == 422 and empty.json()["detail"] == "nothing to resolve"


def test_resolving_is_refused_to_ci_bots_agents_and_visitors(world: World):
    post(world.uli, "run", world.run)
    with TestClient(world.app, headers=bearer(world.bot_token)) as bot:
        assert change(bot, "resolve", "run", world.run).status_code == 403
        assert change(bot, "reopen", "run", world.run).status_code == 403
    with TestClient(world.app, headers=bearer(world.agent_token)) as agent:
        assert change(agent, "resolve", "run", world.run).status_code in (401, 403)
    assert change(world.anon, "resolve", "run", world.run).status_code == 401
    assert change(world.uli, "resolve", "run", "nosuchrun").status_code == 404


def test_a_reply_reopens_a_resolved_thread_with_a_mark(world: World):
    first = post(world.uli, "message", f"{world.sample}:branch-0:2", "odd")
    change(world.vera, "resolve", "message", f"{world.sample}:branch-0:2")
    reply = post(world.otto, "message", f"{world.sample}:branch-0:2", "still odd", parent_id=first["id"])
    assert reply["thread_status"] == "open"
    state = change(world.uli, "reopen", "message", f"{world.sample}:branch-0:2").json()
    assert [(m["action"], m["by"], m["comment_id"]) for m in state["marks"]] == [
        ("resolved", {"login": "vera"}, None),
        ("reopened", {"login": "otto"}, reply["id"]),
    ]
    listed_now = world.uli.get("/api/comments", params={"sample": world.sample}).json()["items"]
    assert {c["thread_status"] for c in listed_now} == {"open"}


# --- listing ----------------------------------------------------------------------------------


def test_threads_per_scope_with_status_and_counts(world: World):
    s = world.sample
    post(world.uli, "run", world.run, "run thread")
    post(world.uli, "sample", str(s), "sample thread")
    post(world.uli, "branch", f"{s}:branch-1", "branch thread")
    post(world.uli, "range", f"{s}:branch-0:3-1", "range thread")
    post(world.uli, "message", f"{s}:branch-0:2", "message thread")
    post(world.vera, "message", f"{s}:branch-0:2", "second")
    change(world.vera, "resolve", "branch", f"{s}:branch-1")

    run_scope = listed(world.vera, run=world.run)
    assert run_scope["counts"] == {"open": 4, "resolved": 1} and run_scope["total"] == 4
    assert run_scope["truncated"] is False
    # by place: the run, the sample, then per branch its messages and ranges by first seq
    assert keys(run_scope) == [
        ("run", world.run),
        ("sample", str(s)),
        ("range", f"{s}:branch-0:1-3"),
        ("message", f"{s}:branch-0:2"),
    ]
    resolved = listed(world.vera, run=world.run, status="resolved")
    assert keys(resolved) == [("branch", f"{s}:branch-1")] and resolved["items"][0]["status"] == "resolved"
    assert resolved["items"][0]["resolved_by"] == {"login": "vera"}
    assert len(listed(world.vera, run=world.run, status="all")["items"]) == 5
    assert keys(listed(world.vera, sample=s)) == keys(run_scope)[1:]
    one = listed(world.vera, target_type="message", target_id=f"{s}:branch-0:2")["items"]
    assert len(one) == 1
    summary = one[0]
    assert summary["comments"] == 2 and summary["project"] == "default" and summary["run_slug"] == world.run
    assert summary["sample_id"] == s and summary["study_slug"] is None and summary["block"] is None
    assert summary["first"]["body"] == "message thread" and summary["first"]["author"]["login"] == "uli"
    assert [p["login"] for p in summary["participants"]] == ["vera", "uli"]
    assert summary["anchor"]["sample"] == s and summary["anchor"]["branch"] == "branch-0"
    assert (summary["anchor"]["seq"], summary["anchor"]["seq_to"]) == (2, 2)
    assert summary["url"].endswith(f"thread=message%3A{s}%3Abranch-0%3A2#msg-2")
    assert summary["label"] == f"message #2 on branch-0 of sample {s}"
    assert summary["live"] == [] and summary["mentions_me"] is False
    # one scope, exactly
    assert world.vera.get("/api/threads").status_code == 400
    assert world.vera.get("/api/threads", params={"run": world.run, "sample": s}).status_code == 400
    assert world.vera.get("/api/threads", params={"run": "nosuchrun"}).status_code == 404
    assert world.vera.get("/api/threads", params={"project": "nosuch"}).status_code == 404


def test_the_order_puts_agents_at_work_then_mentions_of_you_first(world: World):
    s = world.sample
    post(world.uli, "run", world.run, "run thread")
    post(world.uli, "sample", str(s), "@vera a look?")
    post(world.uli, "message", f"{s}:branch-0:2", "@helper what happened here?")
    post(world.vera, "range", f"{s}:branch-0:1-3", "a range")
    order = keys(listed(world.vera, run=world.run))
    assert order == [
        ("message", f"{s}:branch-0:2"),
        ("sample", str(s)),
        ("run", world.run),
        ("range", f"{s}:branch-0:1-3"),
    ]
    items = listed(world.vera, run=world.run)["items"]
    assert items[0]["live"][0]["handle"] == "helper" and items[0]["live"][0]["status"] == "pending"
    assert items[1]["mentions_me"] is True
    # once vera answers, the mention is no longer news
    post(world.vera, "sample", str(s), "done")
    assert listed(world.vera, run=world.run)["items"][1]["mentions_me"] is False


def test_project_scope_is_newest_first_paged_and_leaves_deleted_runs_out(world: World):
    with Session(world.engine) as db:
        other = add_run(db).slug
    post(world.uli, "run", world.run, "one")
    post(world.uli, "sample", str(world.sample), "two")
    post(world.uli, "run", other, "three")
    body = listed(world.vera, project="default", limit=2)
    assert keys(body) == [("run", other), ("sample", str(world.sample))] and body["total"] == 3
    assert keys(listed(world.vera, project="default", limit=2, offset=2)) == [("run", world.run)]
    with Session(world.engine) as db:
        db.execute(update(Run).where(Run.slug == other).values(deleted_at=text("now()")))
        db.commit()
    assert ("run", other) not in keys(listed(world.vera, project="default"))
    assert listed(world.vera, project="default")["total"] == 2


def test_a_page_lists_at_most_the_newest_threads(world: World, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(threads, "MAX_PAGE_THREADS", 2)
    post(world.uli, "run", world.run, "old")
    post(world.uli, "sample", str(world.sample), "newer")
    post(world.uli, "message", f"{world.sample}:branch-0:2", "newest")
    body = listed(world.vera, run=world.run)
    assert body["truncated"] is True and body["total"] == 3
    assert keys(body) == [("sample", str(world.sample)), ("message", f"{world.sample}:branch-0:2")]


def test_the_doc_scope_needs_a_document_the_caller_reaches(world: World):
    assert world.vera.get("/api/threads", params={"doc": f"run:{world.run}:nothing.html"}).status_code == 404
    assert world.vera.get("/api/threads", params={"doc": "page:999999"}).status_code == 404


def test_block_threads_list_by_their_document_and_carry_their_anchor(world: World):
    with Session(world.engine) as db:
        run = db.scalar(select(Run).where(Run.slug == world.run))
        page = Page(project_id=1, run_id=run.id, title="Notes", body="# Notes\n\ntext")
        db.add(page)
        db.flush()
        doc = f"page:{page.id}"
        for anchor in ("b2", "b1"):
            db.add(
                Comment(
                    project_id=1,
                    author_id=db.scalar(select(User.id).where(User.login == "uli")),
                    target_type="block",
                    target_id=f"{doc}#{anchor}",
                    run_id=run.id,
                    body=f"on {anchor}",
                    anchor={"doc": doc, "key": anchor, "kind": "p", "heading": None, "excerpt": ""},
                )
            )
        db.commit()
    body = world.vera.get("/api/threads", params={"doc": doc})
    assert body.status_code == 200, body.text
    items = body.json()["items"]
    assert {t["target_type"] for t in items} == {"block"}
    assert all("block" in t and t["anchor"]["doc"] == doc for t in items)


# --- the veil ---------------------------------------------------------------------------------


def test_study_bound_threads_are_veiled_until_seen(world: World):
    st = world.study
    reveal(world.uli, st)
    start_blind(world.vera, st)
    start_blind(world.otto, st)
    post(world.uli, "study", st, "the study")
    post(world.uli, "claim", f"{st}:1", "claim one")
    post(world.uli, "claim", f"{st}:2", "claim two")
    every = [("study", st), ("claim", f"{st}:1"), ("claim", f"{st}:2")]
    assert keys(listed(world.uli, study=st)) == every

    # vera reviews it blind and has seen nothing: no scope lists them, and each is 404 by target
    assert listed(world.vera, study=st)["items"] == []
    assert listed(world.vera, project="default")["items"] == []
    assert world.vera.get("/api/comments", params={"study": st}).json()["items"] == []
    for target_type, target_id in every:
        assert (
            world.vera.get(
                "/api/threads", params={"target_type": target_type, "target_id": target_id}
            ).status_code
            == 404
        )
        assert (
            world.vera.get(
                "/api/comments", params={"target_type": target_type, "target_id": target_id}
            ).status_code
            == 404
        )
        assert (
            world.vera.post(
                "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": "x"}
            ).status_code
            == 404
        )
        assert change(world.vera, "resolve", target_type, target_id).status_code == 404
        assert change(world.vera, "reopen", target_type, target_id).status_code == 404

    # answering claim 1 shows its thread only
    answer(world.vera, st, 1)
    assert keys(listed(world.vera, study=st)) == [("claim", f"{st}:1")]
    assert keys(listed(world.vera, project="default")) == [("claim", f"{st}:1")]
    assert [
        c["target_id"] for c in world.vera.get("/api/comments", params={"study": st}).json()["items"]
    ] == [f"{st}:1"]
    assert change(world.vera, "resolve", "claim", f"{st}:1").status_code == 200

    # answering every claim blind is seeing it: all of them appear
    answer(world.vera, st, 2, 3)
    with Session(world.engine) as db:
        vias = {r.via for r in db.scalars(select(StudyReveal))}
    assert "answered" in vias
    assert keys(listed(world.vera, study=st, status="all")) == every

    # a reveal does the same
    assert listed(world.otto, study=st)["items"] == []
    reveal(world.otto, st)
    assert keys(listed(world.otto, study=st, status="all")) == every


def test_the_thread_of_a_claim_a_newer_audit_dropped_stays_veiled(world: World):
    st = world.study
    reveal(world.uli, st)
    post(world.uli, "claim", f"{st}:3", "on a claim that is gone")
    with Session(world.engine) as db:  # as after an audit with fewer claims: the thread's idx is no claim's
        db.execute(update(Comment).values(target_id=f"{st}:9"))
        db.commit()
    assert keys(listed(world.uli, study=st)) == [("claim", f"{st}:9")]

    start_blind(world.vera, st)
    answer(world.vera, st, 1)  # vera has not seen the study, whatever she answered
    for scope in ({"study": st}, {"project": "default"}):
        found = listed(world.vera, **scope)
        assert found["items"] == [] and found["counts"] == {"open": 0, "resolved": 0}
    assert world.vera.get("/api/comments", params={"study": st}).json()["items"] == []
    with Session(world.engine) as db:
        study, vera = db.scalar(select(Study)), db.scalar(select(User).where(User.login == "vera"))
        assert threads.veiled(db, vera.id, "claim", f"{st}:9", study)  # what her notifications ask

    answer(world.vera, st, 2, 3)
    assert keys(listed(world.vera, study=st)) == [("claim", f"{st}:9")]


def test_a_comment_in_a_veiled_thread_cannot_be_changed_or_told_apart_from_none(world: World):
    st = world.study
    reveal(world.uli, st)
    hidden = post(world.uli, "study", st, "the study")
    path = f"/api/comments/{hidden['id']}"

    def reply_to(client: TestClient, parent_id: int):
        return client.post(
            "/api/comments",
            json={"target_type": "run", "target_id": world.run, "body": "x", "parent_id": parent_id},
        )

    # pam (an admin) and vera review the study blind: the comment is as one that does not exist
    start_blind(world.pam, st)
    start_blind(world.vera, st)
    for client in (world.pam, world.vera):
        for response in (client.patch(path, json={"body": "changed"}), client.delete(path)):
            assert response.status_code == 404, response.text
            assert response.json() == client.delete("/api/comments/999999").json()
        there, nowhere = reply_to(client, hidden["id"]), reply_to(client, 999999)
        assert there.status_code == nowhere.status_code == 404, there.text
        assert there.json() == nowhere.json()
    thread = world.uli.get("/api/comments", params={"target_type": "study", "target_id": st})
    assert [c["body"] for c in thread.json()["items"]] == ["the study"]
    assert listed(world.uli, run=world.run)["items"] == []

    # once they have seen it, the usual rules hold
    reveal(world.vera, st)
    assert world.vera.patch(path, json={"body": "changed"}).status_code == 403
    assert reply_to(world.vera, hidden["id"]).status_code == 422
    reveal(world.pam, st)
    assert world.pam.patch(path, json={"body": "changed"}).status_code == 200
    assert world.pam.delete(path).status_code == 204


def test_a_share_link_of_the_audit_run_sees_the_study_threads(world: World):
    reveal(world.uli, world.study)
    post(world.uli, "study", world.study, "the study")
    made = world.uli.post(
        "/api/share-links", json={"target_type": "run", "target_id": world.audit, "include_comments": True}
    )
    assert made.status_code == 201, made.text
    shared = world.anon.get(
        f"/api/shared/{made.json()['token']}/comments",
        params={"target_type": "study", "target_id": world.study},
    )
    assert shared.status_code == 200, shared.text
    body = shared.json()
    assert [c["body"] for c in body["items"]] == ["the study"]
    assert body["threads"] == [
        {"target_type": "study", "target_id": world.study, "status": "open", "resolved_at": None}
    ]


def test_an_agent_answers_in_a_study_bound_thread_its_owner_has_not_seen(world: World):
    reveal(world.uli, world.study)
    asked = post(world.uli, "claim", f"{world.study}:3", "@helper is claim 3 right?")
    with TestClient(world.app, headers=bearer(world.agent_token)) as agent:
        (item,) = agent.get("/api/agent/inbox").json()["items"]
        assert item["thread"]["target_type"] == "claim" and item["run"] is None and item["sample"] is None
        answered = agent.post(f"/api/agent/mentions/{item['id']}/reply", json={"body": "it holds"})
        assert answered.status_code in (200, 201), answered.text
    thread = world.uli.get("/api/comments", params={"target_type": "claim", "target_id": f"{world.study}:3"})
    assert [c["parent_id"] for c in thread.json()["items"]] == [None, asked["id"]]
    # the agent's answer tells the person it answered
    (reply,) = [n for n in notes(world, "uli") if n.kind == "reply"]
    assert reply.payload["mention_id"] == item["id"] and reply.payload["excerpt"] == "it holds"
    assert reply.payload["where"] == "claim 3 of drift" and reply.payload["run_slug"] is None


# --- notifications ----------------------------------------------------------------------------


def test_mentions_in_study_threads_carry_text_only_once_seen(world: World):
    st = world.study
    reveal(world.uli, st)
    start_blind(world.vera, st)
    post(world.uli, "study", st, "@vera what do you make of this?")
    (veiled,) = notes(world, "vera")
    assert veiled.kind == "mention" and "body" not in veiled.payload
    assert veiled.payload["where"] == "study drift" and veiled.payload["run_slug"] is None
    assert veiled.url.startswith(f"/studies/{st}?panel=threads&thread=study%3A{st}")
    reveal(world.vera, st)
    post(world.uli, "claim", f"{st}:1", "@vera and this one?")
    seen = notes(world, "vera")[-1]
    assert seen.kind == "mention" and seen.payload["body"] == "@vera and this one?"
    assert seen.payload["where"] == "claim 1 of drift"
    assert seen.url == f"/studies/{st}?tab=claims&panel=threads&thread=claim%3A{st}%3A1#claim-1"
    post(world.vera, "claim", f"{st}:1", "a reply")
    (reply,) = [n for n in notes(world, "uli") if n.kind == "reply"]
    assert reply.payload["excerpt"] == "a reply"


def test_a_reply_in_a_veiled_thread_carries_no_excerpt(world: World):
    st = world.study
    start_blind(world.otto, st)
    answer(world.otto, st, 2)  # otto sees claim 2's thread, not the study
    reveal(world.uli, st)
    post(world.otto, "claim", f"{st}:2", "my view")
    with Session(world.engine) as db:  # his answer withdrawn, claim 2 is veiled for him again
        db.execute(text("DELETE FROM claim_reviews"))
        db.commit()
    post(world.uli, "claim", f"{st}:2", "a reply")
    (reply,) = [n for n in notes(world, "otto") if n.kind == "reply"]
    assert "excerpt" not in reply.payload and reply.payload["where"] == "claim 2 of drift"


def test_a_notification_loses_its_text_while_its_reader_reviews_the_study_blind(
    world: World, monkeypatch: pytest.MonkeyPatch
):
    """Blind review can start after a notification was written with its text (RULINGS sixth round): until the
    member has seen the study the server sends it as one written veiled, on the web and by email."""
    st = world.study
    sent: list = []
    monkeypatch.setattr(mail, "send", lambda settings, mails: sent.extend(mails))
    mailing = world.settings.model_copy(
        update={"smtp_url": "smtps://cosmos:hunter2@mail.example.org", "mail_from": "cosmos@example.org"}
    )
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    post(world.vera, "claim", f"{st}:1", "my view")  # vera never started blind review: she reads and writes
    post(world.uli, "study", st, "@vera claim 2 does not hold")
    post(world.uli, "claim", f"{st}:1", "it is refuted")
    post(world.uli, "run", world.run, "@vera and the run?")

    def texts() -> dict[str, str | None]:
        items = world.vera.get("/api/notifications").json()["items"]
        return {n["payload"]["where"]: n["payload"].get("body") or n["payload"].get("excerpt") for n in items}

    shown = {
        "study drift": "@vera claim 2 does not hold",
        "claim 1 of drift": "it is refuted",
        "run release": "@vera and the run?",
    }
    assert texts() == shown
    start_blind(world.vera, st)
    assert texts() == {**shown, "study drift": None, "claim 1 of drift": None}
    with Session(world.engine) as db:
        assert notifications.send_due_mail(db, mailing) == 1
    (message,) = sent
    body = message.get_content()
    assert "@uli mentioned you on study drift" in body and "> @vera and the run?" in body
    assert "claim 2 does not hold" not in body
    answer(world.vera, st, 1)  # claim 1's thread shows again, the study's own stays veiled
    assert texts() == {**shown, "study drift": None}
    reveal(world.vera, st)
    assert texts() == shown
    world.vera.put("/api/notifications/prefs", json={"email": ""})


# --- the live streams -------------------------------------------------------------------------


def test_comments_and_states_write_the_live_streams(world: World):
    posted = post(world.uli, "run", world.run, "hello")
    change(world.vera, "resolve", "run", world.run)
    reveal(world.uli, world.study)
    post(world.uli, "study", world.study, "on the study")
    with Session(world.engine) as db:

        def events(kind: str, key: str) -> list[dict]:
            stream = db.scalar(select(LiveStream).where(LiveStream.kind == kind, LiveStream.key == key))
            assert stream is not None
            return [
                e.data
                for e in db.scalars(
                    select(LiveEvent).where(LiveEvent.stream_id == stream.id).order_by(LiveEvent.seq)
                )
            ]

        assert events("thread", f"run:{world.run}") == [
            {"type": "comment", "id": posted["id"], "action": "posted"},
            {"type": "state", "status": "resolved"},
        ]
        assert events("project", "1") == [
            {"type": "thread", "target_type": "run", "target_id": world.run},
            {"type": "thread", "target_type": "run", "target_id": world.run},
            {"type": "thread"},
        ]
        study_stream = db.scalar(select(LiveStream).where(LiveStream.key == f"study:{world.study}"))
        assert study_stream is not None and study_stream.study_id is not None and study_stream.run_id is None
        run_stream = db.scalar(select(LiveStream).where(LiveStream.key == f"run:{world.run}"))
        assert run_stream is not None and run_stream.run_id is not None
