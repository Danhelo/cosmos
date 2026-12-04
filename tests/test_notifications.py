"""Notifications (docs/specs/08-researcher-ux.md "Notifications"): mentions and replies in comment threads,
runs that become ready or fail, the bell's list and unread count, preferences, emails (a mention within a
minute, batched per user; everything else in a daily digest) and the project's chat webhook.

Like test_read_api.py, the world (two projects with the rollback fixture parsed in each) is built once per
module; the notifications, preferences and comments each test writes are removed after it.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from email.message import EmailMessage
from pathlib import Path
from typing import ClassVar, Self

import httpx
import pytest
import respx
from conftest import _truncate, dev_login, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select, text, update
from sqlalchemy.orm import Session

from cosmos import mail, notifications, projects
from cosmos.api.app import create_app
from cosmos.auth import encrypt_token, utcnow
from cosmos.config import Settings
from cosmos.github import RepoAccess
from cosmos.models import (
    Comment,
    Commit,
    Intervention,
    Notification,
    Project,
    ProjectMember,
    Run,
    Sample,
    User,
)
from cosmos.threads import with_thread
from cosmos.worker import reindex, run_worker

KEY = "test-secret-key-at-least-32-characters"

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
SLACK = "https://hooks.slack.com/services/T000/B000/fakefakefake"
DISCORD = "https://discord.com/api/webhooks/1/fake"


@dataclass
class World:
    settings: Settings
    engine: Engine
    uli: TestClient  # uploader in default, uploaded its run
    vera: TestClient  # viewer in default
    otto: TestClient  # uploader in default
    pam: TestClient  # admin of default
    bert: TestClient  # uploader in beta only
    bo: TestClient  # viewer in both projects
    anon: TestClient
    bo_token: str  # bound to default
    run: str
    sample: int
    beta_sample: int


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("notifications")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="notifications-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("uli", "vera", "otto", "pam", "bert", "bo", "ada", "anon")}
    dev_login(clients["ada"], "ada", "admin")
    assert clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    dev_login(clients["uli"], "uli", "uploader")
    dev_login(clients["vera"], "vera", "viewer")
    dev_login(clients["otto"], "otto", "uploader")
    dev_login(clients["pam"], "pam", "admin", "default")
    dev_login(clients["bert"], "bert", "uploader", "beta")
    dev_login(clients["bo"], "bo", "viewer")
    dev_login(clients["bo"], "bo", "viewer", "beta")
    manifest = {"sha": SHA, "branch": "main", "name": "release check"}
    run = upload(clients["uli"], FIXTURES / "rollback", manifest)
    beta_run = upload(clients["bert"], FIXTURES / "rollback", manifest)
    assert run_worker(settings, once=True) == 2

    def l1(client: TestClient, slug: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == "l1")

    token = clients["bo"].post("/api/tokens", json={"name": "default-only", "project": "default"})
    try:
        yield World(
            settings=settings,
            engine=engine,
            uli=clients["uli"],
            vera=clients["vera"],
            otto=clients["otto"],
            pam=clients["pam"],
            bert=clients["bert"],
            bo=clients["bo"],
            anon=clients["anon"],
            bo_token=token.json()["token"],
            run=run,
            sample=l1(clients["uli"], run),
            beta_sample=l1(clients["bert"], beta_run),
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


@pytest.fixture(autouse=True)
def fresh(world: World) -> Iterator[None]:
    with world.engine.begin() as conn:
        conn.execute(text("TRUNCATE notifications, notification_prefs, comments RESTART IDENTITY CASCADE"))
        conn.execute(text("UPDATE users SET email = NULL"))
    yield


def comment(client: TestClient, target_type: str, target_id: str, body: str) -> dict:
    response = client.post(
        "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": body}
    )
    assert response.status_code == 201, response.text
    return response.json()


def inbox(client: TestClient, **params) -> dict:
    response = client.get("/api/notifications", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def kinds(client: TestClient) -> list[str]:
    return [n["kind"] for n in inbox(client)["items"]]


# --- mentions and replies -------------------------------------------------------------------


def test_mentions_and_replies(world: World):
    target = f"{world.sample}:branch-0:1"
    comment(world.uli, "message", target, "first look")
    assert kinds(world.uli) == []
    posted = comment(
        world.otto,
        "message",
        target,
        "@vera @Uli @bert @nobody @otto see this; mail ops@vera.example or /p/@vera, not @vera_x",
    )
    # vera is mentioned; uli is mentioned and wrote in the thread (one notification); bert cannot open the
    # project, nobody does not exist, and otto wrote it
    assert kinds(world.vera) == ["mention"] and kinds(world.uli) == ["mention"]
    assert kinds(world.bert) == [] and kinds(world.otto) == []
    item = inbox(world.vera)["items"][0]
    assert set(item) == {"id", "kind", "project", "payload", "url", "created_at", "read_at"}
    assert item["project"] == "default" and item["read_at"] is None
    target = f"{world.sample}:branch-0:1"
    assert item["url"] == with_thread(
        f"/samples/{world.sample}?branch=branch-0&kind=channel#msg-1", "message", target
    )
    assert item["payload"] == {
        "comment_id": posted["id"],
        "author": "otto",
        "author_kind": "user",
        "target_type": "message",
        "target_id": target,
        "run_slug": world.run,
        "run_name": "release check",
        "pr": None,
        "where": "release_team / l1 / epoch 1 · branch-0 #1",
        "body": posted["body"],
    }
    # a reply tells everyone else who wrote in the thread
    comment(world.vera, "message", target, "agreed, the rewrite hid it")
    assert kinds(world.uli) == ["reply", "mention"] and kinds(world.otto) == ["reply"]
    reply = inbox(world.otto)["items"][0]["payload"]
    assert reply["author"] == "vera" and reply["excerpt"] == "agreed, the rewrite hid it"
    assert "body" not in reply


def test_mentions_and_replies_on_a_range_link_to_the_range(world: World):
    """Spec 08 part 8.1 comments on a range of messages: the mention and the reply open the range."""
    first = comment(world.uli, "range", f"{world.sample}:branch-0:3-1", "@vera these three")
    assert first["target_id"] == f"{world.sample}:branch-0:1-3"
    (mention,) = inbox(world.vera)["items"]
    url = with_thread(
        f"/samples/{world.sample}?branch=branch-0&kind=channel#msg-1-3",
        "range",
        f"{world.sample}:branch-0:1-3",
    )
    assert mention["kind"] == "mention" and mention["url"] == url
    assert mention["payload"]["where"] == "release_team / l1 / epoch 1 · branch-0 #1–3"
    # the same range written the other way round is the same thread
    comment(world.vera, "range", f"{world.sample}:branch-0:1-3", "agreed")
    (reply,) = inbox(world.uli)["items"]
    assert reply["kind"] == "reply" and reply["url"] == url


@pytest.mark.parametrize(
    ("target_type", "target", "where", "url"),
    [
        ("run", "{run}", "run release check", "/runs/{run}"),
        ("sample", "{sample}", "release_team / l1 / epoch 1", "/samples/{sample}"),
        ("branch", "{sample}:branch-1", "release_team / l1 / epoch 1 · branch-1", "/samples/{sample}?branch=branch-1"),
    ],
)  # fmt: skip
def test_mentions_name_where_the_comment_is(
    world: World, target_type: str, target: str, where: str, url: str
):
    fill = {"run": world.run, "sample": world.sample}
    comment(world.uli, target_type, target.format(**fill), "@vera have a look")
    (item,) = inbox(world.vera)["items"]
    opens = with_thread(url.format(**fill), target_type, target.format(**fill))
    assert item["payload"]["where"] == where and item["url"] == opens


@pytest.mark.parametrize(
    ("target_type", "target", "where", "url"),
    [
        # spec 08 part 8.1 adds comments on a range of messages
        ("range", "{sample}:branch-0:1-3", "release_team / l1 / epoch 1 · branch-0 #1–3", "/samples/{sample}?branch=branch-0&kind=channel#msg-1-3"),
        ("range", "{sample}:branch-0:3-1", "release_team / l1 / epoch 1 · branch-0 #1–3", "/samples/{sample}?branch=branch-0&kind=channel#msg-1-3"),
        ("range", "{sample}:branch-0:2-2", "release_team / l1 / epoch 1 · branch-0 #2", "/samples/{sample}?branch=branch-0&kind=channel#msg-2"),
        # shapes it does not know name the sample, the branch or the run instead of failing the comment
        ("range", "{sample}:branch-0:a-b", "release_team / l1 / epoch 1 · branch-0", "/samples/{sample}?branch=branch-0"),
        ("annotation", "{sample}:branch-0:2", "release_team / l1 / epoch 1 · branch-0", "/samples/{sample}?branch=branch-0"),
        ("message", "{sample}", "release_team / l1 / epoch 1", "/samples/{sample}"),
        ("message", "x:branch-0:1", "run release check", "/runs/{run}"),
        ("message", "99999999999:branch-0:1", "run release check", "/runs/{run}"),
    ],
)  # fmt: skip
def test_comment_places_of_other_targets(world: World, target_type: str, target: str, where: str, url: str):
    fill = {"run": world.run, "sample": world.sample}
    with Session(world.engine) as db:
        run = db.scalar(select(Run).where(Run.slug == world.run))
        comment = Comment(project_id=run.project_id, target_type=target_type, target_id=target.format(**fill))
        assert notifications.comment_place(db, comment, run) == (where, url.format(**fill))


def test_a_long_mention_is_cut(world: World):
    comment(world.uli, "sample", str(world.sample), "@vera " + "word " * 1000)
    body = inbox(world.vera)["items"][0]["payload"]["body"]
    assert len(body) == notifications.MAX_BODY and body.endswith("…")


# --- the bell -------------------------------------------------------------------------------


def test_list_mark_read_and_unread_counts(world: World):
    for n in range(3):
        comment(world.uli, "sample", str(world.sample), f"@vera number {n}")
    comment(world.uli, "run", world.run, "the run")
    comment(world.vera, "run", world.run, "a reply to uli")
    page = inbox(world.vera)
    assert page["total"] == 3 and page["unread"] == 3
    newest, middle, oldest = (n["id"] for n in page["items"])
    assert [n["payload"]["body"] for n in page["items"]] == [
        "@vera number 2",
        "@vera number 1",
        "@vera number 0",
    ]
    assert inbox(world.vera, limit=1, offset=1)["items"][0]["id"] == middle
    assert inbox(world.vera, kind="reply")["total"] == 0
    assert inbox(world.uli, kind="reply")["total"] == 1

    read = world.vera.post("/api/notifications/read", json={"ids": [oldest]})
    assert read.status_code == 200 and read.json() == {"unread": 2}
    unread = inbox(world.vera, unread=1)
    assert [n["id"] for n in unread["items"]] == [newest, middle] and unread["total"] == 2
    assert inbox(world.vera)["items"][2]["read_at"] is not None
    # someone else's ids are not touched
    other = inbox(world.uli)["items"][0]["id"]
    assert world.vera.post("/api/notifications/read", json={"ids": [other]}).json() == {"unread": 2}
    assert inbox(world.uli)["unread"] == 1
    assert world.vera.post("/api/notifications/read", json={"all": True}).json() == {"unread": 0}
    assert world.vera.post("/api/notifications/read", json={}).status_code == 400
    assert world.vera.post("/api/notifications/read", json={"ids": []}).status_code == 400
    assert world.anon.get("/api/notifications").status_code == 401
    assert world.vera.get("/api/notifications", params={"kind": "gossip"}).status_code == 422


def test_notifications_follow_project_access(world: World):
    """bo hears about both projects in a session, about default only with a token bound to it."""
    comment(world.bert, "sample", str(world.beta_sample), "@bo in beta")
    comment(world.uli, "sample", str(world.sample), "@bo in default")
    assert [n["project"] for n in inbox(world.bo)["items"]] == ["default", "beta"]
    headers = {"Authorization": f"Bearer {world.bo_token}"}
    bound = world.anon.get("/api/notifications", headers=headers).json()
    assert [n["project"] for n in bound["items"]] == ["default"] and bound["unread"] == 1
    # marking all read with the bound token leaves beta's unread
    assert world.anon.post("/api/notifications/read", json={"all": True}, headers=headers).json() == {
        "unread": 0
    }
    assert inbox(world.bo)["unread"] == 1
    assert world.anon.put("/api/notifications/prefs", json={"items": []}, headers=headers).status_code == 403
    # a notification about a project the user can no longer open stays out of sight
    with Session(world.engine) as db:
        beta = db.scalar(select(Project.id).where(Project.slug == "beta"))
        uli = db.scalar(select(User.id).where(User.login == "uli"))
        notifications.notify(db, uli, beta, "run_ready", {"run_slug": "x"}, "/runs/x")
        db.commit()
    assert [n["project"] for n in inbox(world.uli)["items"]] == []


def test_marking_read_leaves_kinds_kept_off_the_web(world: World, outbox: list[EmailMessage]):
    """A kind the user gets by email only is not in the bell, so "Mark all read" cannot mark it: its email
    still goes out with the digest."""
    world.uli.put(
        "/api/notifications/prefs",
        json={"email": "uli@example.org", "items": [{"kind": "run_ready", "web": False, "email": True}]},
    )
    with Session(world.engine) as db:
        row = notifications.notify(
            db, _id(db, "uli"), 1, "run_ready", {"run_slug": world.run, "status": "ready"}, "/runs/x"
        )
        db.commit()
        hidden = row.id
    comment(world.vera, "sample", str(world.sample), "@uli a mention to read")
    assert [n["kind"] for n in inbox(world.uli)["items"]] == ["mention"]
    assert world.uli.post("/api/notifications/read", json={"ids": [hidden]}).json() == {"unread": 1}
    assert world.uli.post("/api/notifications/read", json={"all": True}).json() == {"unread": 0}
    with Session(world.engine) as db:
        assert db.get(Notification, hidden).read_at is None
    later = (utcnow() + timedelta(days=1)).replace(hour=world.settings.mail_digest_hour + 1)
    assert send(world, later) == 1
    (digest,) = outbox
    assert digest["To"] == "uli@example.org" and f"Your run {world.run} is ready" in digest.get_content()


# --- preferences ----------------------------------------------------------------------------


def test_preferences(world: World):
    prefs = world.vera.get("/api/notifications/prefs").json()
    assert prefs["email"] is None and prefs["email_available"] is False
    assert [i["kind"] for i in prefs["items"]] == list(notifications.NOTIFICATION_KINDS)
    assert prefs["items"][0] == {"kind": "mention", "web": True, "email": True}
    assert next(i for i in prefs["items"] if i["kind"] == "run_ready") == {
        "kind": "run_ready",
        "web": True,
        "email": False,
    }

    changed = world.vera.put(
        "/api/notifications/prefs",
        json={
            "email": " vera@example.org ",
            "items": [{"kind": "reply", "web": False}, {"kind": "run_ready", "email": True}],
        },
    )
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert body["email"] == "vera@example.org"
    assert next(i for i in body["items"] if i["kind"] == "reply") == {
        "kind": "reply",
        "web": False,
        "email": True,
    }
    assert next(i for i in body["items"] if i["kind"] == "run_ready")["email"] is True
    # a reply is still recorded (for email) but stays out of the bell
    comment(world.vera, "run", world.run, "vera first")
    comment(world.uli, "run", world.run, "uli replies")
    assert inbox(world.vera) == {"items": [], "total": 0, "unread": 0}
    with Session(world.engine) as db:
        assert db.scalar(select(Notification.kind).where(Notification.user_id == _id(db, "vera"))) == "reply"
    # off on both channels: not recorded at all
    world.vera.put(
        "/api/notifications/prefs", json={"items": [{"kind": "mention", "web": False, "email": False}]}
    )
    comment(world.uli, "run", world.run, "@vera hello")
    with Session(world.engine) as db:
        assert db.scalar(select(Notification.id).where(Notification.kind == "mention")) is None
    # the address can be forgotten; a bad one is refused
    assert world.vera.put("/api/notifications/prefs", json={"email": ""}).json()["email"] is None
    assert world.vera.put("/api/notifications/prefs", json={"email": "not an address"}).status_code == 422
    assert (
        world.vera.put(
            "/api/notifications/prefs", json={"items": [{"kind": "gossip", "web": True}]}
        ).status_code
        == 422
    )


def _id(db: Session, login: str) -> int:
    return db.scalar(select(User.id).where(User.login == login))


def test_notify_refuses_unknown_kinds_and_accepts_other_specs_kinds(world: World):
    with Session(world.engine) as db:
        uli = _id(db, "uli")
        with pytest.raises(ValueError, match="unknown notification kind"):
            notifications.notify(db, uli, 1, "gossip", {}, "/")
        regression = notifications.notify(
            db, uli, 1, "regression", {"run_slug": "r", "summary": "3 newly dirty"}, "/runs/r"
        )
        feedback = notifications.notify(
            db, uli, None, "feedback_status", {"status": "fixed", "title": "Typo"}, "/feedback"
        )
        db.commit()
        assert notifications.text_line(regression) == "Run r has a regression: 3 newly dirty"
        assert notifications.text_line(feedback) == "Your feedback is now fixed: Typo"
    # a notification about no project (feedback) shows in a session, not to a bound token
    assert kinds(world.uli) == ["feedback_status", "regression"]


# --- runs ready or failed, and the project's chat webhook -----------------------------------


@pytest.fixture
def webhook(world: World, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """default's chat webhook, its host resolving to a public address."""
    monkeypatch.setattr(
        notifications,
        "_addresses",
        lambda host: ["203.0.113.7"] if host == "evil.internal" else ["93.184.216.34"],
    )
    saved = world.pam.patch("/api/projects/default", json={"settings": {"notify_webhook_url": SLACK}})
    assert saved.status_code == 200, saved.text
    yield SLACK
    world.pam.patch("/api/projects/default", json={"settings": {"notify_webhook_url": None}})


def test_webhook_url_is_for_project_admins_only(world: World, webhook: str):
    assert world.pam.get("/api/projects/default").json()["settings"]["notify_webhook_url"] == webhook
    assert world.uli.get("/api/projects/default").json()["settings"]["notify_webhook_url"] is None
    assert (
        world.uli.patch(
            "/api/projects/default", json={"settings": {"notify_webhook_url": DISCORD}}
        ).status_code
        == 403
    )
    for bad in ("http://hooks.slack.com/x", "https://user@hooks.slack.com/x", "https://hooks slack/x"):
        response = world.pam.patch("/api/projects/default", json={"settings": {"notify_webhook_url": bad}})
        assert response.status_code == 422, bad


def test_run_ready_tells_its_uploader_and_the_chat(world: World, webhook: str):
    with respx.mock(assert_all_called=True) as router:
        route = router.post(webhook).respond(200)
        slug = upload(world.otto, FIXTURES / "rollback", {"sha": SHA, "name": "<b>@here</b> run"})
        assert run_worker(world.settings, once=True) == 1
    (item,) = inbox(world.otto)["items"]
    assert item["kind"] == "run_ready" and item["url"] == f"/runs/{slug}"
    assert item["payload"] == {
        "run_slug": slug,
        "run_name": "<b>@here</b> run",
        "pr": None,
        "status": "ready",
        "samples": 3,
        "error": None,
    }
    assert kinds(world.uli) == []  # only the uploader
    sent = route.calls.last.request
    text_ = httpx.Response(200, content=sent.content).json()["text"]
    assert text_ == (
        "cosmos: run &lt;b&gt;@\u200bhere&lt;/b&gt; run is ready (3 samples, notice): "
        f"http://testserver/runs/{slug}"
    )
    # a reindex announces nothing again
    with respx.mock(assert_all_called=False) as router:
        again = router.post(webhook).respond(200)
        assert reindex(world.settings, slug=slug) == 1
        run_worker(world.settings, once=True)
    assert not again.called and len(inbox(world.otto)["items"]) == 1


def test_the_worker_logs_no_webhook_url(world: World, webhook: str, caplog: pytest.LogCaptureFixture):
    """A chat webhook's URL is its secret, and httpx logs every request's URL at INFO, the level `cosmos
    worker` logs at: the worker keeps httpx to warnings."""
    quiet = {name: logging.getLogger(name).level for name in ("httpx", "httpcore")}
    for name in quiet:
        logging.getLogger(name).setLevel(logging.NOTSET)  # as in a fresh `cosmos worker` process
    try:
        caplog.set_level(logging.INFO)  # what `cosmos worker` sets with logging.basicConfig
        with respx.mock(assert_all_called=True) as router:
            route = router.post(webhook).respond(200)
            upload(world.otto, FIXTURES / "rollback", {"sha": SHA})
            assert run_worker(world.settings, once=True) == 1
        assert route.called
        assert caplog.records  # the worker does log at INFO
        secret = webhook.split("/services/", 1)[1]
        assert not [r.name for r in caplog.records if secret in r.getMessage()]
    finally:
        for name, level in quiet.items():
            logging.getLogger(name).setLevel(level)


def test_run_notifications_name_the_pr_as_the_run_summary_does():
    """`payload.pr` beside the run's name in the inbox: a CI upload's own PR, else its commit's, else the
    manifest's."""
    assert notifications.run_pr(Run(manifest={"pr": "12"})) == 12
    assert notifications.run_pr(Run(manifest={"pr": "next"})) is None
    assert notifications.run_pr(Run(manifest={})) is None
    assert notifications.run_pr(Run(commit=Commit(pr=4), manifest={"pr": 12})) == 4
    assert notifications.run_pr(Run(source={"via": "ci", "pr": 9}, commit=Commit(pr=4))) == 9
    assert notifications.run_pr(Run(source={"via": "ci"}, commit=Commit(pr=4))) is None


def test_a_regression_tells_the_uploader_and_the_chat(world: World, webhook: str):
    """A run whose comparison with its auto baseline has regressions (docs/specs/06-health.md): its uploader
    gets a `regression` notification linking the comparison, besides `run_ready`, and the chat message names
    the run's health and the regressions."""
    manifest = {"sha": SHA, "branch": "main", "name": "nightly"}
    with respx.mock(assert_all_called=False) as router:
        router.post(webhook).respond(200)
        base = upload(world.otto, FIXTURES / "rollback", manifest)
        assert run_worker(world.settings, once=True) == 1
    assert kinds(world.otto) == ["run_ready"]  # the first nightly has no baseline
    with Session(world.engine) as db:  # the baseline had no off-seat ops: the head's are new
        samples = select(Sample.id).join(Run, Run.id == Sample.run_id).where(Run.slug == base)
        db.execute(update(Intervention).where(Intervention.sample_fk.in_(samples)).values(off_seat=False))
        db.commit()
    with respx.mock(assert_all_called=True) as router:
        route = router.post(webhook).respond(200)
        head = upload(world.otto, FIXTURES / "rollback", manifest)
        assert run_worker(world.settings, once=True) == 1
    regression, ready = inbox(world.otto)["items"][:2]
    assert ready["kind"] == "run_ready" and ready["payload"]["run_slug"] == head
    assert regression["kind"] == "regression" and regression["url"] == f"/runs/{head}/compare"
    summary = "1 regression vs main: interventions.off_seat 0 → 2 in release_team / l1"
    assert regression["payload"] == {
        "run_slug": head,
        "run_name": "nightly",
        "pr": None,
        "summary": summary,
        "conclusion": "notice",
        "regressions": 1,
        "base_slug": base,
    }
    with Session(world.engine) as db:
        row = db.get(Notification, regression["id"])
        assert notifications.text_line(row) == f"Run nightly has a regression: {summary}"
    sent = httpx.Response(200, content=route.calls.last.request.content).json()["text"]
    assert (
        sent == f"cosmos: run nightly is ready (3 samples, notice; {summary}): http://testserver/runs/{head}"
    )
    assert kinds(world.uli) == []  # only the uploader


def test_regression_text_in_the_chat_is_escaped(world: World):
    """Scenario, condition and metric names come from the logs: in the chat they cannot ping or link."""
    run = Run(slug="esc12345", name="nightly", status="ready", summary={"samples": 1})
    text_ = notifications.run_webhook_text(
        world.settings, run, "dirty; 1 regression vs main: score.<!channel> 1 → 0 in @here / <b>"
    )
    assert "<!channel>" not in text_ and "@here" not in text_ and "<b>" not in text_
    assert "score.&lt;!channel&gt;" in text_ and "@\u200bhere" in text_


def test_a_comparison_that_fails_still_announces_the_run(
    world: World, webhook: str, monkeypatch: pytest.MonkeyPatch
):
    def broken(db: Session, run: Run) -> None:
        raise RuntimeError("comparison exploded")

    monkeypatch.setattr(notifications, "comparison", broken)
    with respx.mock(assert_all_called=True) as router:
        router.post(webhook).respond(200)
        upload(world.otto, FIXTURES / "rollback", {"sha": SHA, "branch": "main", "name": "nightly"})
        assert run_worker(world.settings, once=True) == 1
    assert kinds(world.otto) == ["run_ready"]


def test_ci_bot_users_get_no_notifications(world: World, outbox: list[EmailMessage]):
    """A repository's CI uploads as its bot user (`<owner>/<repo>[ci]`, docs/specs/02-github-app.md): nobody
    reads its notifications, so none are recorded and none are emailed."""
    with Session(world.engine) as db:
        bot = User(login="acme/evals[ci]", name="GitHub Actions (acme/evals)", email="ci@example.org")
        db.add(bot)
        db.flush()
        assert notifications.is_ci_user(bot)
        for kind in ("run_ready", "regression", "mention"):
            assert notifications.notify(db, bot.id, 1, kind, {"run_slug": "x"}, "/runs/x") is None
        # a row written some other way is not emailed either
        db.add(Notification(user_id=bot.id, project_id=1, kind="mention", payload={}, url="/"))
        db.commit()
        bot_id = bot.id
    try:
        assert send(world) == 0 and outbox == []
    finally:
        with Session(world.engine) as db:
            db.execute(delete(Notification).where(Notification.user_id == bot_id))
            db.execute(delete(User).where(User.id == bot_id))
            db.commit()


def test_failed_run_tells_its_uploader(world: World, tmp_path: Path):
    broken = tmp_path / "broken"
    (broken / "s" / "c").mkdir(parents=True)
    (broken / "s" / "c" / "x.eval").write_bytes(b"garbage")
    slug = upload(world.otto, broken, {})
    with respx.mock(assert_all_called=False) as router:
        router.post(SLACK).respond(200)  # no webhook configured: never called
        run_worker(world.settings, once=True)
        assert not router.calls
    (item,) = inbox(world.otto)["items"]
    assert item["payload"]["status"] == "failed" and "could be parsed" in item["payload"]["error"]
    with Session(world.engine) as db:
        row = db.get(Notification, item["id"])
        assert notifications.text_line(row) == f"Your run {slug} failed"


def test_a_run_whose_job_keeps_killing_the_worker_is_announced(world: World, webhook: str):
    """A run fails without its parse ever finishing when its job outlives MAX_ATTEMPTS workers (out of memory
    on a huge log): the stale-job check fails it, and its uploader and the chat hear of it like any failure."""
    slug = upload(world.otto, FIXTURES / "rollback", {"sha": SHA, "name": "huge"})
    with Session(world.engine) as db:
        run = db.scalar(select(Run).where(Run.slug == slug))
        run.status = "parsing"
        db.execute(
            text(
                "UPDATE jobs SET status = 'running', attempts = 3, started_at = now() - interval '2 hours'"
                " WHERE run_id = :run"
            ),
            {"run": run.id},
        )
        db.commit()
    with respx.mock(assert_all_called=True) as router:
        route = router.post(webhook).respond(200)
        assert run_worker(world.settings, once=True) == 0
    (item,) = inbox(world.otto)["items"]
    assert item["kind"] == "run_ready" and item["payload"]["status"] == "failed"
    assert "worker died while processing this job (3 attempts)" in item["payload"]["error"]
    text_ = httpx.Response(200, content=route.calls.last.request.content).json()["text"]
    assert text_ == f"cosmos: run huge failed: http://testserver/runs/{slug}"
    # announced once: the next check finds nothing stale
    with respx.mock(assert_all_called=False) as router:
        again = router.post(webhook).respond(200)
        run_worker(world.settings, once=True)
    assert not again.called and len(inbox(world.otto)["items"]) == 1


def test_webhook_targets_must_be_public(world: World, webhook: str, monkeypatch: pytest.MonkeyPatch):
    with Session(world.engine) as db:
        project = db.scalar(select(Project).where(Project.slug == "default"))
        with respx.mock(assert_all_called=False) as router:
            ok = router.post(SLACK).respond(200)
            assert notifications.post_webhook(project, "hello")
            assert ok.calls.last.request.content == b'{"text":"hello"}'
            # a host that resolves into a private network is not called
            monkeypatch.setattr(notifications, "_addresses", lambda host: ["10.0.0.5"])
            assert not notifications.post_webhook(project, "hello")
            monkeypatch.setattr(notifications, "_addresses", lambda host: ["93.184.216.34"])
            router.post(SLACK).respond(500)
            assert not notifications.post_webhook(project, "a failure is logged, not raised")
            router.post(SLACK).mock(side_effect=httpx.ConnectError("down"))
            assert not notifications.post_webhook(project, "neither is this one")
    # a name that resolves elsewhere by the time the webhook connects (DNS rebinding) is refused then
    answers = iter([["93.184.216.34"], ["10.0.0.5"]])
    monkeypatch.setattr(notifications, "_addresses", lambda host: next(answers))
    assert not notifications.post_webhook(project, "rebound")
    assert next(answers, None) is None  # checked before, and again as it connected
    assert notifications.webhook_body(DISCORD, "hi") == {"content": "hi"}
    assert notifications.webhook_body(SLACK, "hi") == {"text": "hi"}


# --- email ----------------------------------------------------------------------------------


@pytest.fixture
def outbox(world: World, monkeypatch: pytest.MonkeyPatch) -> list[EmailMessage]:
    sent: list[EmailMessage] = []

    def send(settings: Settings, mails) -> int:
        mails = list(mails)
        sent.extend(mails)
        return len(mails)

    monkeypatch.setattr(mail, "send", send)
    return sent


def mail_settings(world: World) -> Settings:
    return world.settings.model_copy(
        update={
            "smtp_url": "smtps://cosmos:hunter2@mail.example.org",
            "mail_from": "cosmos <cosmos@example.org>",
        }
    )


def send(world: World, now=None) -> int:
    with Session(world.engine) as db:
        return notifications.send_due_mail(db, mail_settings(world), now)


def test_mentions_are_emailed_at_once_batched_per_user(world: World, outbox: list[EmailMessage]):
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    world.otto.put("/api/notifications/prefs", json={"email": "otto@example.org"})
    comment(world.uli, "message", f"{world.sample}:branch-0:1", "@vera @otto look:\nthe coder kept failing")
    comment(world.uli, "sample", str(world.sample), "@vera and here")
    comment(world.otto, "sample", str(world.sample), "a reply (digest)")
    assert send(world) == 2
    otto, vera = sorted(outbox, key=lambda m: m["To"])
    assert (otto["To"], vera["To"]) == ("otto@example.org", "vera@example.org")
    assert vera["From"] == "cosmos <cosmos@example.org>" and vera["Auto-Submitted"] == "auto-generated"
    assert vera["Subject"] == "cosmos: 2 new mentions"
    assert otto["Subject"] == "cosmos: @uli mentioned you on release_team / l1 / epoch 1 · branch-0 #1"
    body = vera.get_content()
    assert "@uli mentioned you on release_team / l1 / epoch 1 · branch-0 #1" in body
    assert "    > @vera @otto look:\n    > the coder kept failing" in body
    page = f"http://testserver/samples/{world.sample}?branch=branch-0&kind=channel#msg-1"
    assert with_thread(page, "message", f"{world.sample}:branch-0:1") in body
    assert "http://testserver/settings/notifications" in body
    assert vera.get_content_type() == "text/plain"
    # sent once; the reply waits for the digest
    assert send(world) == 0
    with Session(world.engine) as db:
        emailed = db.scalars(select(Notification.kind).where(Notification.emailed_at.is_not(None))).all()
        assert sorted(emailed) == ["mention", "mention", "mention"]


def test_comments_with_a_secret_are_refused(world: World):
    """Every comment write scans its text, as MCP's post_comment and highlights do: the text would go on into
    mentions, emails and shared pages."""
    key = "sk-ant-api03-" + "F" * 40
    target = {"target_type": "run", "target_id": world.run}
    refused = world.uli.post("/api/comments", json={**target, "body": f"@vera the key is {key}"})
    assert refused.status_code == 422 and "pattern sk-ant-" in refused.json()["detail"]
    assert key not in refused.text
    own = world.uli.post("/api/tokens", json={"name": "mine"}).json()["token"]
    as_token = world.anon.post(
        "/api/comments",
        json={**target, "body": f"my token:\n{own}"},
        headers={"Authorization": f"Bearer {own}"},
    )
    assert as_token.status_code == 422 and "pattern cos_" in as_token.json()["detail"]
    posted = comment(world.uli, "run", world.run, "@vera fine")
    edited = world.uli.patch(f"/api/comments/{posted['id']}", json={"body": f"@vera the key is {key}"})
    assert edited.status_code == 422 and key not in edited.text
    assert (
        world.uli.get("/api/comments", params={"run": world.run}).json()["items"][0]["body"] == "@vera fine"
    )
    assert inbox(world.vera)["items"][0]["payload"]["body"] == "@vera fine"
    with Session(world.engine) as db:
        assert db.scalar(select(Comment.id).where(Comment.body.contains(key))) is None


def test_deleting_or_editing_a_comment_takes_its_text_out_of_notifications(
    world: World, outbox: list[EmailMessage]
):
    """A deleted comment's mentions and replies go (the unsent email with them); an edit's notifications
    carry the new text, so the old one stays neither in the inbox nor in an email still to go."""
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    target = f"{world.sample}:branch-0:1"
    comment(world.otto, "message", target, "first look")
    gone = comment(world.uli, "message", target, "@vera the password is hunter2, sorry")
    kept = comment(world.uli, "message", target, "@vera old words")
    assert kinds(world.vera) == ["mention", "mention"] and kinds(world.otto) == ["reply", "reply"]
    assert world.uli.delete(f"/api/comments/{gone['id']}").status_code == 204
    edited = world.uli.patch(f"/api/comments/{kept['id']}", json={"body": "@vera new words"})
    assert edited.status_code == 200
    for client in (world.vera, world.otto):
        items = inbox(client)["items"]
        assert [n["payload"]["comment_id"] for n in items] == [kept["id"]]
        assert "hunter2" not in str(items) and "old words" not in str(items)
    assert inbox(world.vera)["items"][0]["payload"]["body"] == "@vera new words"
    assert inbox(world.otto)["items"][0]["payload"]["excerpt"] == "@vera new words"
    assert send(world) == 1
    (sent,) = outbox
    assert "new words" in sent.get_content() and "hunter2" not in sent.get_content()
    assert "old words" not in sent.get_content()


def test_daily_digest(world: World, outbox: list[EmailMessage]):
    world.uli.put(
        "/api/notifications/prefs",
        json={"email": "uli@example.org", "items": [{"kind": "run_ready", "email": True}]},
    )
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    comment(world.uli, "run", world.run, "uli first")
    comment(world.vera, "run", world.run, "vera replies")
    comment(world.otto, "run", world.run, "otto too")
    with Session(world.engine) as db:
        notifications.notify(
            db, _id(db, "uli"), 1, "run_ready", {"run_slug": world.run, "status": "ready"}, "/runs/x"
        )
        notifications.notify(
            db, _id(db, "uli"), 1, "highlight_confirmed", {"confirmed_by": "otto", "where": "w"}, "/h"
        )
        db.commit()
    assert send(world) == 0  # not digest time yet for today's news
    later = (utcnow() + timedelta(days=1)).replace(hour=world.settings.mail_digest_hour + 1)
    assert send(world, later) == 2
    by_to = {m["To"]: m for m in outbox}
    digest = by_to["uli@example.org"]
    assert (
        digest["Subject"] == "cosmos: your daily digest (3)"
    )  # highlight_confirmed is not emailed by default
    body = digest.get_content()
    assert "@vera replied in a thread you wrote in, on run release check" in body
    assert "@otto replied in a thread you wrote in" in body
    assert f"Your run {world.run} is ready" in body
    assert "confirmed your highlight" not in body
    assert "vera replies" not in body  # no comment text but a mention's
    assert by_to["vera@example.org"]["Subject"] == "cosmos: your daily digest (1)"
    assert send(world, later) == 0


def test_no_email_without_an_address_a_wish_or_access(world: World, outbox: list[EmailMessage]):
    comment(world.uli, "sample", str(world.sample), "@vera no address")
    world.otto.put(
        "/api/notifications/prefs",
        json={"email": "otto@example.org", "items": [{"kind": "mention", "email": False}]},
    )
    comment(world.uli, "sample", str(world.sample), "@otto not by email")
    world.pam.put("/api/notifications/prefs", json={"email": "pam@example.org"})
    comment(world.uli, "sample", str(world.sample), "@pam already read")
    world.pam.post("/api/notifications/read", json={"all": True})
    world.bo.put("/api/notifications/prefs", json={"email": "bo@example.org"})
    comment(world.bert, "sample", str(world.beta_sample), "@bo in beta")
    with Session(world.engine) as db:
        bo = db.scalar(select(User).where(User.login == "bo"))
        bo.disabled = True
        db.commit()
    try:
        assert send(world) == 0 and outbox == []
    finally:
        with Session(world.engine) as db:
            db.scalar(select(User).where(User.login == "bo")).disabled = False
            db.commit()
    with Session(world.engine) as db:  # mail off: nothing to do
        assert notifications.send_due_mail(db, world.settings) == 0


def test_a_failed_send_keeps_the_mail_for_the_next_pass(world: World, monkeypatch: pytest.MonkeyPatch):
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    comment(world.uli, "sample", str(world.sample), "@vera retry me")

    def down(settings: Settings, mails) -> int:
        raise mail.MailError("sending mail through mail.example.org:465 failed: ConnectionRefusedError")

    monkeypatch.setattr(mail, "send", down)
    assert send(world) == 0
    sent: list = []
    monkeypatch.setattr(mail, "send", lambda settings, mails: sent.extend(mails) or 1)
    assert send(world) == 1 and sent[0]["To"] == "vera@example.org"


@pytest.fixture
def renamed(world: World) -> Iterator[str]:
    """The world's run, renamed by its manifest to a name with a line break and a header in it."""
    name = "nightly\nBcc: x@evil.example"
    with Session(world.engine) as db:
        db.scalar(select(Run).where(Run.slug == world.run)).name = name
        db.commit()
    yield name
    with Session(world.engine) as db:
        db.scalar(select(Run).where(Run.slug == world.run)).name = "release check"
        db.commit()


def test_a_line_break_in_a_name_stays_out_of_the_subject(
    world: World, outbox: list[EmailMessage], renamed: str
):
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    world.otto.put("/api/notifications/prefs", json={"email": "otto@example.org"})
    comment(world.uli, "sample", str(world.sample), "@vera on the sample")
    comment(world.uli, "run", world.run, "@otto on the renamed run")
    assert send(world) == 2
    assert send(world) == 0  # each sent once
    by_to = {m["To"]: m for m in outbox}
    otto = by_to["otto@example.org"]
    assert otto["Subject"] == "cosmos: @uli mentioned you on run nightly Bcc: x@evil.example"
    assert otto["Bcc"] is None and "\nBcc:" not in otto.as_string().split("\n\n", 1)[0]
    assert "- @uli mentioned you on run nightly Bcc: x@evil.example\n" in otto.get_content()
    assert by_to["vera@example.org"]["Subject"].startswith("cosmos: @uli mentioned you on release_team")


def test_one_users_failure_neither_stops_nor_repeats_anothers_mail(
    world: World, monkeypatch: pytest.MonkeyPatch
):
    """Users are mailed in turn, each committed on their own: vera (mailed first) is not mailed again when
    otto's mail fails with an unexpected error, and otto's waits for the next pass."""
    for client, name in ((world.vera, "vera"), (world.otto, "otto"), (world.pam, "pam")):
        client.put("/api/notifications/prefs", json={"email": f"{name}@example.org"})
    comment(world.uli, "sample", str(world.sample), "@vera @otto @pam all three")
    sent: list[str] = []

    def flaky(settings: Settings, mails) -> int:
        for message in mails:
            if message["To"] == "otto@example.org":
                raise RuntimeError("the SMTP library broke")
            sent.append(message["To"])
        return 1

    monkeypatch.setattr(mail, "send", flaky)
    assert send(world) == 2
    assert sorted(sent) == ["pam@example.org", "vera@example.org"]
    monkeypatch.setattr(mail, "send", lambda settings, mails: sent.extend(m["To"] for m in mails) or 1)
    assert send(world) == 1
    assert sent[2:] == ["otto@example.org"]


@pytest.fixture
def rita(world: World) -> Iterator[int]:
    """A viewer of default through its linked GitHub repo, whose access was last checked two hours ago and
    who has no stored GitHub token."""
    with Session(world.engine) as db:
        user = User(
            login="rita",
            email="rita@example.org",
            disabled=False,
            access_checked_at=utcnow() - timedelta(hours=2),
        )
        db.add(user)
        db.flush()
        db.add(ProjectMember(project_id=1, user_id=user.id, role="viewer", source="repo"))
        db.commit()
        user_id = user.id
    yield user_id
    with Session(world.engine) as db:
        db.delete(db.get(User, user_id))
        db.commit()


def test_mail_waits_for_a_fresh_check_of_a_repo_membership(
    world: World, outbox: list[EmailMessage], rita: int, monkeypatch: pytest.MonkeyPatch
):
    """A request re-checks a repo-derived membership every ACCESS_CHECK_MINUTES before it shows anything; an
    email does the same with the stored token, so someone who lost the repo never gets the project's news."""
    asked: list[str] = []

    def github(settings: Settings, token: str, links) -> dict[int, RepoAccess]:
        asked.append(token)
        return {1: RepoAccess("acme/evals")} if still_reads else {}

    monkeypatch.setattr(projects, "check_repos", github)
    still_reads = True
    comment(world.uli, "sample", str(world.sample), "@rita see this")
    # no token to check with: the email waits
    assert send(world) == 0 and outbox == [] and asked == []
    with Session(world.engine) as db:
        db.get(User, rita).gh_token_enc = encrypt_token(world.settings, "gho_fake_token")
        db.commit()
    # checked again with the stored token: still a reader, so it goes out (and the check is fresh)
    assert send(world) == 1 and asked == ["gho_fake_token"]
    assert outbox[0]["To"] == "rita@example.org"
    comment(world.uli, "sample", str(world.sample), "@rita once more")
    assert send(world) == 1 and asked == ["gho_fake_token"]  # fresh now: GitHub is not asked again
    # an hour later she has lost the repo: the check removes her membership, and nothing is sent
    with Session(world.engine) as db:
        db.get(User, rita).access_checked_at = utcnow() - timedelta(hours=2)
        db.commit()
    still_reads = False
    comment(world.uli, "sample", str(world.sample), "@rita are you there")
    assert send(world) == 0 and len(asked) == 2 and len(outbox) == 2
    with Session(world.engine) as db:
        assert db.get(ProjectMember, (1, rita)) is None


# --- SMTP -----------------------------------------------------------------------------------


class FakeSMTP:
    """Records what cosmos.mail asks of an SMTP server."""

    instances: ClassVar[list[FakeSMTP]] = []
    starttls_offered: ClassVar[bool] = True
    fail_login: ClassVar[bool] = False

    def __init__(self, host: str, port: int, timeout: float = 0, context=None) -> None:
        self.host, self.port, self.calls = host, port, []
        self.implicit_tls = context is not None
        FakeSMTP.instances.append(self)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc) -> None:
        self.calls.append("quit")

    def ehlo(self) -> None:
        self.calls.append("ehlo")

    def has_extn(self, name: str) -> bool:
        return name == "starttls" and self.starttls_offered

    def starttls(self, context=None) -> None:
        self.calls.append("starttls")

    def login(self, user: str, password: str) -> None:
        if self.fail_login:
            import smtplib

            raise smtplib.SMTPAuthenticationError(535, b"bad credentials for " + password.encode())
        self.calls.append(("login", user, password))

    def send_message(self, message: EmailMessage) -> None:
        self.calls.append(("send", message["To"]))


@pytest.fixture
def fake_smtp(monkeypatch: pytest.MonkeyPatch) -> type[FakeSMTP]:
    FakeSMTP.instances = []
    FakeSMTP.starttls_offered, FakeSMTP.fail_login = True, False
    monkeypatch.setattr(mail.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", FakeSMTP)
    return FakeSMTP


def smtp_settings(url: str) -> Settings:
    return Settings(
        smtp_url=url, mail_from="cosmos@example.org", public_url="https://cosmos.example.org", secret_key=KEY
    )


def test_smtp_urls():
    server = mail.parse_smtp_url("smtps://me%40example.org:p%40ss@mail.example.org")
    assert (server.host, server.port, server.implicit_tls) == ("mail.example.org", 465, True)
    assert (server.username, server.password) == ("me@example.org", "p@ss")
    assert "p@ss" not in repr(server)
    plain = mail.parse_smtp_url("smtp://relay.local:2525")
    assert (plain.port, plain.implicit_tls, plain.username) == (2525, False, None)
    for bad in ("http://user:hunter2@x", "smtps://", "smtp://user:hunter2@host:99999"):
        with pytest.raises(mail.MailError) as error:
            mail.parse_smtp_url(bad)
        assert "hunter2" not in str(error.value)


def test_smtp_send(fake_smtp: type[FakeSMTP]):
    settings = smtp_settings("smtps://cosmos:hunter2@mail.example.org:465")
    message = mail.message(settings, "vera@example.org", "Hi", "hello\n")
    assert message["Message-ID"].endswith("@cosmos.example.org>")
    assert mail.send(settings, [message, message]) == 2
    (server,) = fake_smtp.instances
    assert server.implicit_tls and server.calls == [("login", "cosmos", "hunter2"), ("send", "vera@example.org"), ("send", "vera@example.org"), "quit"]  # fmt: skip
    assert mail.send(settings, []) == 0

    starttls = smtp_settings("smtp://cosmos:hunter2@mail.example.org")
    mail.send(starttls, [message])
    assert fake_smtp.instances[-1].calls[:4] == ["ehlo", "starttls", "ehlo", ("login", "cosmos", "hunter2")]
    # no STARTTLS: the password is never sent in clear
    fake_smtp.starttls_offered = False
    with pytest.raises(mail.MailError, match="offers no STARTTLS"):
        mail.send(starttls, [message])
    assert not any(isinstance(c, tuple) and c[0] == "login" for c in fake_smtp.instances[-1].calls)
    # without a user an open relay is fine
    mail.send(smtp_settings("smtp://relay.local:25"), [message])
    assert ("send", "vera@example.org") in fake_smtp.instances[-1].calls
    # a refused login names the server, never the password
    fake_smtp.starttls_offered, fake_smtp.fail_login = True, True
    with pytest.raises(mail.MailError) as error:
        mail.send(settings, [message])
    assert "hunter2" not in str(error.value) and "SMTPAuthenticationError" in str(error.value)


def test_the_worker_sends_due_mail(world: World, outbox: list[EmailMessage]):
    world.vera.put("/api/notifications/prefs", json={"email": "vera@example.org"})
    comment(world.uli, "sample", str(world.sample), "@vera from the worker")
    assert run_worker(mail_settings(world), once=True) == 0
    assert [m["To"] for m in outbox] == ["vera@example.org"]
