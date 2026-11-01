"""Feedback (docs/specs/07-feedback.md): sending reports, the reporter's own list, the site admins' inbox,
status notifications, GitHub issues through a fake issue creator, screenshots and their blobs."""

from __future__ import annotations

import base64
import re
import struct
import threading
import zlib
from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import dev_login, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, func, make_url, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from cosmos import feedback, migrations
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.feedback import FeedbackContext, issue_title
from cosmos.models import Blob, Feedback, Message, Run, Sample
from cosmos.projects import grant
from cosmos.worker import compact, run_worker

FIXTURES = Path(__file__).parent / "fixtures"
FAKE_KEY = "sk-or-v1-" + "0123456789abcdef" * 4
REPO = "Danhelo/cosmos"
ISSUE_URL = "https://github.com/Danhelo/cosmos/issues/42"


def png(width: int = 2, height: int = 2, comment: bytes = b"") -> bytes:
    """A small valid PNG (grey pixels), with a tEXt comment when given."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join(b"\x00" + b"\x80" * width for _ in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (
        feedback.PNG_MAGIC
        + chunk(b"IHDR", header)
        + (chunk(b"tEXt", b"Comment\0" + comment) if comment else b"")
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def send(client: TestClient, body: str = "The diff tab is empty", kind: str = "bug", **extra) -> dict:
    response = client.post("/api/feedback", json={"kind": kind, "body": body, **extra})
    assert response.status_code == 201, response.text
    return response.json()


class FakeGitHub:
    """Stands in for the GitHub App's issue creator and its check (docs/specs/02-github-app.md)."""

    def __init__(self, answer: str | None = ISSUE_URL, fail: bool = False) -> None:
        self.calls: list[dict] = []
        self.answer, self.fail = answer, fail
        self.installed: bool | None = True
        """What the check answers; None: it raises, as when GitHub does not answer."""

    def __call__(
        self, db: Session, settings: Settings, repo: str, title: str, body: str, labels: list[str]
    ) -> str | None:
        self.calls.append({"repo": repo, "title": title, "body": body, "labels": list(labels)})
        if self.fail:
            raise ConnectionError("GitHub is down")
        return self.answer

    def check(self, db: Session, settings: Settings, repo: str) -> bool:
        if self.installed is None:
            raise ConnectionError("GitHub is down")
        return self.installed


@pytest.fixture
def github(monkeypatch: pytest.MonkeyPatch) -> FakeGitHub:
    fake = FakeGitHub()
    monkeypatch.setattr(feedback, "_issue_creator", fake)
    monkeypatch.setattr(feedback, "_issue_check", fake.check)
    return fake


@pytest.fixture
def forwarding(settings: Settings, make_app: Callable[..., FastAPI]) -> Iterator[Callable[..., TestClient]]:
    """Factory: client(login, role="uploader", project=None, **settings) on an app with FEEDBACK_REPO set."""
    clients: list[TestClient] = []
    apps: dict[tuple, FastAPI] = {}

    def factory(login: str, role: str = "uploader", project: str | None = None, **updates) -> TestClient:
        key = tuple(sorted(updates.items()))
        if key not in apps:
            apps[key] = make_app(settings.model_copy(update={"feedback_repo": REPO, **updates}))
        client = TestClient(apps[key])
        clients.append(client)
        dev_login(client, login, role, project)
        return client

    yield factory
    for client in clients:
        client.close()


# --- sending --------------------------------------------------------------------------------


def test_send_feedback_keeps_the_context(uploader_client: TestClient, db: Session):
    context = {
        "path": "/samples/12",
        "query": "?branch=branch-1",
        "hash": "#msg-4",
        "project": "default",
        "sample": 12,
        "branch": "branch-1",
        "message": 4,
        "tab": "transcript",
        "viewport": {"width": 1280, "height": 800},
        "pixel_ratio": 2,
        "theme": "dark",
        "secret_extra_key": {"nested": True},
        "errors": [{"kind": "error", "message": f"boom {i}" + "x" * 400} for i in range(7)],
    }
    created = send(uploader_client, "  The diff tab is empty\n\nIt shows nothing.  ", context=context)
    report = db.get(Feedback, created["id"])
    assert set(created) == {"id"}
    assert report.body == "The diff tab is empty\n\nIt shows nothing."
    assert report.kind == "bug" and report.status == "new" and report.project_id == 1
    stored = report.context
    assert "secret_extra_key" not in stored
    assert (
        stored["hash"] == "#msg-4"
        and stored["sample"] == 12
        and stored["viewport"] == {"width": 1280, "height": 800}
    )
    assert [e["message"][:6] for e in stored["errors"]] == [f"boom {i}" for i in range(2, 7)]
    assert all(
        len(e["message"]) == feedback.ERROR_TEXT and e["message"].endswith("…") for e in stored["errors"]
    )

    mine = uploader_client.get("/api/feedback/mine").json()
    assert mine["total"] == 1 and mine["unread"] == 0
    (item,) = mine["items"]
    assert item["id"] == created["id"] and item["status"] == "new" and item["project"] == "default"
    assert item["context"] == stored and item["screenshot_url"] is None and item["unread"] is False
    assert "admin_note" not in item and "user" not in item


def test_the_body_limit_counts_the_trimmed_text(uploader_client: TestClient, db: Session):
    created = send(uploader_client, "  " + "x" * feedback.MAX_BODY + "\n\n")
    assert db.get(Feedback, created["id"]).body == "x" * feedback.MAX_BODY
    over = uploader_client.post(
        "/api/feedback", json={"kind": "bug", "body": " " + "x" * (feedback.MAX_BODY + 1)}
    )
    assert over.status_code == 422
    assert (
        over.json()["detail"]
        == f"body: at most {feedback.MAX_BODY} characters, this is {feedback.MAX_BODY + 1}"
    )


@pytest.mark.parametrize(
    "path",
    [
        "/\\evil.example/login",
        "//evil.example/login",
        "/\t/evil.example",
        "/a\\b",
        "/a b",
        "https://evil.example/",
        "",
        7,
    ],
)
def test_a_page_path_that_could_leave_the_site_is_dropped(path):
    """The inbox links to the page a report came from; a path browsers would read as another site's is not
    kept (`/\\host` and `/<tab>/host` are `//host` to them)."""
    assert "path" not in FeedbackContext.model_validate({"path": path}).stored()


def test_a_page_path_of_the_site_is_kept():
    assert FeedbackContext.model_validate({"path": "/p/default/search"}).stored() == {
        "path": "/p/default/search"
    }
    long = FeedbackContext.model_validate({"path": "/runs/" + "a" * 600}).stored()["path"]
    assert len(long) == 500 and long.endswith("…")


def test_hash_other_than_a_message_and_bad_values_are_dropped():
    context = FeedbackContext.model_validate(
        {
            "hash": "#top",
            "sample": "abc",
            "message": -3,
            "pixel_ratio": "big",
            "viewport": "1280x800",
            "errors": "x",
        }
    )
    assert context.stored() == {}
    assert FeedbackContext.model_validate({"sample": "17", "pixel_ratio": 1.5}).stored() == {
        "sample": 17,
        "pixel_ratio": 1.5,
    }


def test_a_range_permalink_is_kept():
    """A report sent from a range link (`#msg-12-18`, spec 08's range permalinks) keeps the range, so the
    inbox opens the selection the reporter was looking at."""
    context = FeedbackContext.model_validate({"hash": "#msg-12-18", "message": 12, "message_to": 18})
    assert context.stored() == {"hash": "#msg-12-18", "message": 12, "message_to": 18}
    for bad in ("#msg-12-", "#msg-12-18-20", "#msg--3", "#msg-1234567890-2"):
        assert FeedbackContext.model_validate({"hash": bad}).stored() == {}, bad


def test_a_project_the_reporter_cannot_open_is_not_linked(
    uploader_client: TestClient, make_project, db: Session
):
    make_project("hidden")
    created = send(uploader_client, context={"project": "hidden", "path": "/p/hidden"})
    report = db.get(Feedback, created["id"])
    assert report.project_id is None and report.context["project"] == "hidden"
    assert uploader_client.get("/api/feedback/mine").json()["items"][0]["project"] is None


def test_who_can_send(
    client: TestClient, viewer_client: TestClient, make_user, make_token, bearer, new_client
):
    assert client.post("/api/feedback", json={"kind": "bug", "body": "x"}).status_code == 401
    upload_token = make_token(make_user("ci"), scope="upload")
    response = client.post("/api/feedback", json={"kind": "bug", "body": "x"}, headers=bearer(upload_token))
    assert response.status_code == 403
    send(viewer_client, "viewers send feedback too", kind="question")
    nobody = make_token(make_user("newcomer", role="user"))  # in no project at all
    response = client.post(
        "/api/feedback", json={"kind": "question", "body": "Where is my project?"}, headers=bearer(nobody)
    )
    assert response.status_code == 201


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "bug", "body": ""},
        {"kind": "bug", "body": "   \n "},
        {"kind": "bug", "body": "x" * 5001},
        {"kind": "praise", "body": "nice"},
        {"kind": "bug"},
        {"kind": "bug", "body": "x", "context": ["not", "an", "object"]},
    ],
)
def test_invalid_reports_are_422(uploader_client: TestClient, body: dict):
    assert uploader_client.post("/api/feedback", json=body).status_code == 422


def test_rate_limit(uploader_client: TestClient, viewer_client: TestClient, db: Session):
    for i in range(10):
        send(uploader_client, f"report {i}")
    limited = uploader_client.post("/api/feedback", json={"kind": "idea", "body": "one more"})
    assert limited.status_code == 429
    assert "10 reports in the last hour" in limited.json()["detail"]
    assert 1 <= int(limited.headers["retry-after"]) <= 3600
    send(viewer_client, "someone else is not limited")
    db.execute(update(Feedback).values(created_at=Feedback.created_at - timedelta(minutes=61)))
    db.commit()
    send(uploader_client, "an hour later")


def test_secrets_in_the_text_or_the_context_are_refused(uploader_client: TestClient, db: Session):
    in_body = uploader_client.post("/api/feedback", json={"kind": "bug", "body": f"my key {FAKE_KEY} leaked"})
    assert in_body.status_code == 422
    assert "pattern sk-or-v1-" in in_body.json()["detail"] and FAKE_KEY not in in_body.text
    errors = [{"kind": "api", "message": f"Authorization: Bearer {FAKE_KEY}"}]
    in_context = uploader_client.post(
        "/api/feedback", json={"kind": "bug", "body": "it broke", "context": {"errors": errors}}
    )
    assert in_context.status_code == 422
    assert in_context.json()["detail"].startswith("context:") and FAKE_KEY not in in_context.text
    in_query = uploader_client.post(
        "/api/feedback", json={"kind": "bug", "body": "it broke", "context": {"query": f"?q={FAKE_KEY}"}}
    )
    assert in_query.status_code == 422
    cosmos_token = "cos_abcd1234_" + "t" * 32  # cosmos's own API tokens too: an issue may be public
    with_token = uploader_client.post(
        "/api/feedback", json={"kind": "bug", "body": f"cosmos upload --token {cosmos_token} run/"}
    )
    assert with_token.status_code == 422
    assert "pattern cos_" in with_token.json()["detail"] and cosmos_token not in with_token.text
    assert db.scalar(select(func.count()).select_from(Feedback)) == 0


# --- screenshots ----------------------------------------------------------------------------


def test_screenshot_is_stored_and_shown_to_reporter_and_site_admins(
    uploader_client: TestClient, admin_client: TestClient, viewer_client: TestClient, db: Session
):
    image = png()
    created = send(uploader_client, screenshot=b64(image))
    report = db.get(Feedback, created["id"])
    blob = db.get(Blob, report.screenshot_sha256)
    assert blob.content_type == "image/png" and blob.size == len(image) and blob.storage_key
    assert blob.scanned_at is not None
    url = uploader_client.get("/api/feedback/mine").json()["items"][0]["screenshot_url"]
    assert url == f"/api/feedback/{created['id']}/screenshot"
    for client in (uploader_client, admin_client):
        shot = client.get(url)
        assert shot.status_code == 200 and shot.content == image
        assert shot.headers["content-type"] == "image/png"
        assert shot.headers["x-content-type-options"] == "nosniff"
    assert viewer_client.get(url).status_code == 404
    plain = send(uploader_client, "no picture")
    assert uploader_client.get(f"/api/feedback/{plain['id']}/screenshot").status_code == 404

    again = send(
        uploader_client, "same picture, as a data URL", screenshot="data:image/png;base64," + b64(image)
    )
    assert db.get(Feedback, again["id"]).screenshot_sha256 == report.screenshot_sha256
    assert db.scalar(select(func.count()).select_from(Blob)) == 1


@pytest.mark.parametrize(
    ("screenshot", "status"),
    [
        (b64(b"GIF89a not a png"), 422),
        ("data:image/jpeg;base64," + b64(png()), 422),
        ("not base64 at all!", 422),
        (b64(feedback.PNG_MAGIC + b"\0" * feedback.MAX_SCREENSHOT_BYTES), 413),
        (b64(png(comment=FAKE_KEY.encode())), 422),
    ],
)
def test_bad_screenshots_are_refused(uploader_client: TestClient, db: Session, screenshot: str, status: int):
    response = uploader_client.post(
        "/api/feedback", json={"kind": "bug", "body": "x", "screenshot": screenshot}
    )
    assert response.status_code == status, response.text
    assert db.scalar(select(func.count()).select_from(Feedback)) == 0


def test_compact_keeps_screenshots_that_reports_use(
    settings: Settings, uploader_client: TestClient, db: Session
):
    created = send(uploader_client, screenshot=b64(png()))
    sha = db.get(Feedback, created["id"]).screenshot_sha256
    db.execute(update(Blob).values(created_at=utcnow() - timedelta(days=3)))
    db.commit()
    assert compact(settings).blobs_deleted == 0
    assert db.get(Blob, sha, populate_existing=True) is not None
    db.execute(text("DELETE FROM feedback"))
    db.commit()
    assert compact(settings).blobs_deleted == 1


# --- the reporter's list and notifications ---------------------------------------------------


def test_status_change_notifies_the_reporter(
    uploader_client: TestClient, admin_client: TestClient, monkeypatch: pytest.MonkeyPatch, db: Session
):
    notified: list[tuple[int, str, str]] = []
    monkeypatch.setattr(
        feedback,
        "_status_notifier",
        lambda _db, report, old: notified.append((report.id, old, report.status)),
    )
    first = send(uploader_client, "first")["id"]
    second = send(uploader_client, "second", kind="idea")["id"]
    assert admin_client.get("/api/me").json()["new_feedback"] == 2
    assert uploader_client.get("/api/me").json()["new_feedback"] is None

    noted = admin_client.patch(f"/api/admin/feedback/{first}", json={"admin_note": "  repro on Safari  "})
    assert noted.status_code == 200 and noted.json()["admin_note"] == "repro on Safari"
    assert notified == [] and uploader_client.get("/api/me").json()["feedback_updates"] == 0

    triaged = admin_client.patch(f"/api/admin/feedback/{first}", json={"status": "triaged"}).json()
    assert triaged["status"] == "triaged" and triaged["admin_note"] == "repro on Safari"
    assert notified == [(first, "new", "triaged")]
    admin_client.patch(f"/api/admin/feedback/{first}", json={"status": "triaged"})  # unchanged: no notice
    admin_client.patch(f"/api/admin/feedback/{second}", json={"status": "planned"})
    assert len(notified) == 2

    me = uploader_client.get("/api/me").json()
    assert me["feedback_updates"] == 2 and admin_client.get("/api/me").json()["new_feedback"] == 0
    mine = uploader_client.get("/api/feedback/mine").json()
    assert mine["unread"] == 2 and all(item["unread"] for item in mine["items"])
    assert all("admin_note" not in item for item in mine["items"])
    assert "repro on Safari" not in uploader_client.get("/api/feedback/mine").text

    assert uploader_client.post("/api/feedback/mine/read", json={"ids": [first]}).status_code == 204
    assert uploader_client.get("/api/me").json()["feedback_updates"] == 1
    assert admin_client.post("/api/feedback/mine/read", json={}).status_code == 204  # not theirs
    assert uploader_client.get("/api/me").json()["feedback_updates"] == 1
    uploader_client.post("/api/feedback/mine/read", json={})
    assert uploader_client.get("/api/feedback/mine").json()["unread"] == 0

    own = send(admin_client, "an admin's own report")["id"]
    admin_client.patch(f"/api/admin/feedback/{own}", json={"status": "done"})
    assert len(notified) == 2, "nobody is told about their own change"
    assert admin_client.get("/api/me").json()["feedback_updates"] == 0


def test_a_status_change_lands_in_the_reporters_bell(uploader_client: TestClient, admin_client: TestClient):
    """The notifier `create_app` installs is spec 08's: the reporter gets a `feedback_status` notification about
    no project, linking My feedback; an admin changing their own report's status is told nothing."""
    report = send(uploader_client, "  The export button\nis greyed out  ")["id"]
    admin_client.patch(f"/api/admin/feedback/{report}", json={"status": "planned"})
    (item,) = uploader_client.get("/api/notifications").json()["items"]
    assert item["kind"] == "feedback_status" and item["project"] is None
    assert item["url"] == "/settings/feedback"
    assert item["payload"] == {
        "feedback_id": report,
        "status": "planned",
        "old_status": "new",
        "kind": "bug",
        "title": "The export button",
    }
    own = send(admin_client, "an admin's own report")["id"]
    admin_client.patch(f"/api/admin/feedback/{own}", json={"status": "done"})
    assert admin_client.get("/api/notifications").json()["items"] == []


def test_a_bound_token_sees_only_its_projects_reports(
    client: TestClient, admin_client: TestClient, make_project, make_user, make_token, bearer, db: Session
):
    """A token bound to a project reaches only its user's reports sent from that project: not the reports,
    page details or screenshots of their other projects (docs/specs/01-projects.md)."""
    beta = make_project("beta")
    bo = make_user("bo")  # an uploader in the first project
    grant(db, beta.id, bo.id, "viewer")
    db.commit()
    unbound, bound = bearer(make_token(bo)), bearer(make_token(bo, project="default"))

    def report(body: str, context: dict) -> int:
        response = client.post(
            "/api/feedback",
            json={"kind": "bug", "body": body, "context": context, "screenshot": b64(png())},
            headers=unbound,
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    in_beta = report(
        "the beta plan", {"project": "beta", "path": "/p/beta/search", "query": "?q=secret+plan"}
    )
    in_default = report("a bug in default", {"project": "default"})
    nowhere = report("no page details", {})
    for report_id in (in_beta, in_default, nowhere):
        admin_client.patch(f"/api/admin/feedback/{report_id}", json={"status": "triaged"})

    assert client.get("/api/projects/beta", headers=bound).status_code == 404
    mine = client.get("/api/feedback/mine", headers=bound)
    assert [item["id"] for item in mine.json()["items"]] == [in_default]
    assert mine.json()["total"] == 1 and mine.json()["unread"] == 1
    assert "beta" not in mine.text and "secret" not in mine.text
    assert client.get("/api/me", headers=bound).json()["feedback_updates"] == 1
    assert client.get(f"/api/feedback/{in_default}/screenshot", headers=bound).status_code == 200
    for other in (in_beta, nowhere):
        assert client.get(f"/api/feedback/{other}/screenshot", headers=bound).status_code == 404
    admin_bound = bearer(make_token(make_user("root", "site_admin"), project="default"))
    assert client.get(f"/api/feedback/{in_default}/screenshot", headers=admin_bound).status_code == 404

    assert client.post("/api/feedback/mine/read", json={"ids": [in_beta]}, headers=bound).status_code == 204
    assert client.post("/api/feedback/mine/read", json={}, headers=bound).status_code == 204
    assert client.get("/api/me", headers=bound).json()["feedback_updates"] == 0
    assert client.get("/api/me", headers=unbound).json()["feedback_updates"] == 2
    assert client.get("/api/feedback/mine", headers=unbound).json()["total"] == 3


def test_reporters_see_only_their_own(uploader_client: TestClient, viewer_client: TestClient):
    send(uploader_client, "mine")
    send(viewer_client, "theirs")
    mine = uploader_client.get("/api/feedback/mine").json()
    assert [item["body"] for item in mine["items"]] == ["mine"] and mine["total"] == 1
    assert uploader_client.get("/api/admin/feedback").status_code == 403
    assert uploader_client.patch("/api/admin/feedback/1", json={"status": "done"}).status_code == 403
    assert uploader_client.post("/api/admin/feedback/1/issue").status_code == 403


# --- the inbox ------------------------------------------------------------------------------


def test_inbox_filters_and_facets(
    uploader_client: TestClient, viewer_client: TestClient, admin_client: TestClient, make_project, new_client
):
    make_project("beta")
    send(uploader_client, "a bug in default", context={"project": "default"})
    send(uploader_client, "an idea in default", kind="idea", context={"project": "default"})
    send(viewer_client, "a question, no project", kind="question")
    bea = new_client("bea", "admin", "beta")
    beta = send(bea, "a bug in beta", context={"project": "beta"})["id"]
    admin_client.patch(f"/api/admin/feedback/{beta}", json={"status": "done"})

    inbox = admin_client.get("/api/admin/feedback").json()
    assert inbox["total"] == 4
    assert inbox["items"][0]["body"] == "a bug in beta"  # newest first
    assert inbox["facets"]["status"] == {"new": 3, "triaged": 0, "planned": 0, "done": 1, "wontfix": 0}
    assert inbox["facets"]["kind"] == {"bug": 2, "idea": 1, "question": 1}
    assert inbox["facets"]["project"] == {"default": 2, "beta": 1}
    assert inbox["forwarding"] == {"repo": None, "available": False, "auto": False}
    item = inbox["items"][0]
    assert item["user"]["login"] == "bea" and item["project"] == "beta" and item["admin_note"] is None

    bugs = admin_client.get("/api/admin/feedback", params={"kind": "bug"}).json()
    assert bugs["total"] == 2
    assert bugs["facets"]["kind"] == {"bug": 2, "idea": 1, "question": 1}  # its own filter left out
    assert bugs["facets"]["project"] == {"default": 1, "beta": 1}
    new_in_default = admin_client.get(
        "/api/admin/feedback", params={"status": "new", "project": "default"}
    ).json()
    assert [i["body"] for i in new_in_default["items"]] == ["an idea in default", "a bug in default"]
    paged = admin_client.get("/api/admin/feedback", params={"limit": 1, "offset": 1}).json()
    assert paged["total"] == 4 and len(paged["items"]) == 1
    assert admin_client.get("/api/admin/feedback", params={"status": "maybe"}).status_code == 422
    assert admin_client.get(f"/api/admin/feedback/{beta}").json()["status"] == "done"
    assert admin_client.get("/api/admin/feedback/9999").status_code == 404
    assert admin_client.patch("/api/admin/feedback/9999", json={"status": "done"}).status_code == 404


# --- GitHub issues --------------------------------------------------------------------------


def test_issue_needs_the_github_app(
    uploader_client: TestClient, admin_client: TestClient, forwarding, github: FakeGitHub, monkeypatch
):
    report = send(uploader_client)["id"]
    # No FEEDBACK_REPO: even with an issue creator, forwarding is off.
    response = admin_client.post(f"/api/admin/feedback/{report}/issue")
    assert response.status_code == 409 and "COSMOS_FEEDBACK_REPO" in response.json()["detail"]
    # FEEDBACK_REPO and the App's issue creator, but the App is not configured or not installed there.
    ada = forwarding("ada", "admin")
    github.installed = False
    unavailable = {"repo": REPO, "available": False, "auto": False}
    assert ada.get("/api/admin/feedback").json()["forwarding"] == unavailable
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 409
    assert github.calls == []
    # GitHub does not answer the check: the button stays, and the attempt is a 502 to retry.
    github.installed, github.answer = None, None
    assert ada.get("/api/admin/feedback").json()["forwarding"]["available"] is True
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 502
    assert len(github.calls) == 1
    # FEEDBACK_REPO but no App to create issues with.
    feedback.set_issue_creator(None, available=github.check)
    assert ada.get("/api/admin/feedback").json()["forwarding"] == unavailable
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 409
    assert len(github.calls) == 1


def test_issue_through_a_fake_github_has_no_transcript_text(
    forwarding, github: FakeGitHub, settings: Settings, db: Session
):
    uli = forwarding("uli")
    ada = forwarding("ada", "admin")
    run_slug = upload(uli, FIXTURES / "rollback", {"name": "Secret rollback study", "sha": "abcdef1"})
    assert run_worker(settings, once=True) == 1
    run = db.scalar(select(Run).where(Run.slug == run_slug))
    sample = db.scalar(select(Sample).where(Sample.run_id == run.id, Sample.condition == "l1"))
    contents = [
        c for c in db.scalars(select(Message.content).where(Message.sample_fk == sample.id)) if len(c) > 20
    ]
    assert contents

    context = {
        "path": f"/samples/{sample.id}",
        "query": "?branch=branch-1&q=release+blocker&tab=transcript",
        "hash": "#msg-4",
        "project": "default",
        "run": run_slug,
        "sample": sample.id,
        "branch": "branch-1",
        "message": 4,
        "tab": "transcript",
        "app_version": "9e98af1",
        "server_version": "0.1.0",
        "user_agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0",
        "viewport": {"width": 1280, "height": 800},
        "pixel_ratio": 2,
        "theme": "dark",
        "errors": [
            {
                "kind": "error",
                "message": "TypeError: x is undefined",
                "frame": "render (http://testserver/a.js:1:2)",
            },
            {"kind": "api", "method": "GET", "path": "/api/search?q=release&project=default", "status": 500},
            {"kind": "rejection", "message": "project default not found"},
        ],
    }
    body = "The diff tab | breaks for @octocat\n\nSteps: open the sample, click Diff."
    report = send(uli, body, context=context, screenshot=b64(png()))["id"]

    response = ada.post(f"/api/admin/feedback/{report}/issue")
    assert response.status_code == 201 and response.json() == {"url": ISSUE_URL}
    (call,) = github.calls
    assert call["repo"] == REPO
    assert call["title"] == "The diff tab | breaks for @octocat"
    assert call["labels"] == ["feedback", "bug"]
    assert call["body"] == (
        "The diff tab | breaks for @\u200boctocat\n"
        "\n"
        "Steps: open the sample, click Diff.\n"
        "\n"
        "### Context\n"
        "\n"
        "| | |\n"
        "| --- | --- |\n"
        "| Kind | bug |\n"
        f"| Page | `/samples/{sample.id}?branch=branch-1&q=…&tab=transcript#msg-4` |\n"
        "| App version | `9e98af1` |\n"
        "| Server version | `0.1.0` |\n"
        "| Browser | `Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0` |\n"
        "| Screen | `1280×800 @2x, dark theme` |\n"
        "\n"
        "#### Errors\n"
        "\n"
        "- error: `TypeError: x is undefined` at `render (http://testserver/a.js:1:2)`\n"
        "- api: `GET /api/search → 500`\n"
        "- rejection: `project <project> not found`\n"
        "\n"
        "---\n"
        f"Sent from cosmos: [feedback #{report}](http://testserver/admin/feedback/{report})\n"
    )
    for secret in ["Secret rollback study", "release blocker", "default", *contents]:
        assert secret not in call["body"], secret
    assert "screenshot" not in call["body"].lower()

    item = ada.get(f"/api/admin/feedback/{report}").json()
    assert item["github_issue_url"] == ISSUE_URL
    assert uli.get("/api/feedback/mine").json()["items"][0]["github_issue_url"] == ISSUE_URL
    again = ada.post(f"/api/admin/feedback/{report}/issue")
    assert again.status_code == 409 and ISSUE_URL in again.json()["detail"]
    assert len(github.calls) == 1


def test_issue_names_the_project_only_when_it_allows_it(forwarding, github: FakeGitHub):
    uli = forwarding("uli")
    ada = forwarding("ada", "admin")
    context = {"path": "/p/default/interventions", "query": "?op=rollback&scenario=mfa", "project": "default"}
    hidden = send(uli, "x" * 100 + " tail", kind="idea", context=context)["id"]
    ada.post(f"/api/admin/feedback/{hidden}/issue")
    assert (
        ada.patch("/api/projects/default", json={"settings": {"feedback_share_slug": True}}).status_code
        == 200
    )
    assert ada.get("/api/projects/default").json()["settings"]["feedback_share_slug"] is True
    shared = send(uli, "Interventions page is slow", kind="idea", context=context)["id"]
    ada.post(f"/api/admin/feedback/{shared}/issue")

    first, second = github.calls
    assert first["title"] == "x" * 79 + "…" and len(first["title"]) == 80
    assert first["labels"] == ["feedback", "idea"]
    assert "| Page | `/p/<project>/interventions?op=rollback&scenario=…` |" in first["body"]
    assert "Project" not in first["body"]
    assert "| Page | `/p/default/interventions?op=rollback&scenario=…` |" in second["body"]
    assert "| Project | `default` |" in second["body"]


def test_issue_names_no_project_that_does_not_share_its_slug(
    forwarding, github: FakeGitHub, make_project, db: Session
):
    """The browser's error buffer outlives page changes, so a report's errors can come from any project's
    pages: an issue names a project only when that project shares its slug, wherever the slug appears."""
    make_project("secret-team")
    team = make_project("team")
    make_project("open").settings = {"feedback_share_slug": True}
    db.commit()
    uli = forwarding("uli", "uploader", "team")
    ada = forwarding("ada", "admin")
    elsewhere = [
        {"kind": "api", "method": "GET", "path": "/api/projects/secret-team/members?x=1", "status": 500},
        {"kind": "api", "method": "PATCH", "path": "/api/projects/gone-team", "status": 404},  # not a project
        {"kind": "rejection", "message": "ApiError: project secret-team not found"},
        {"kind": "error", "message": "TypeError: x", "frame": "f (http://testserver/p/secret-team/x.js:1:2)"},
        {"kind": "api", "method": "GET", "path": "/api/projects/open/members", "status": 403},
    ]
    in_team = {"path": "/p/team/search", "query": "?q=plan", "project": "team", "errors": elsewhere}
    # "Looking at" removed: no project, but the page and an error still name it.
    removed = {
        "path": "/p/team/settings",
        "errors": [{"kind": "api", "method": "GET", "path": "/api/projects/team/members", "status": 403}],
    }

    def issue(body: str, context: dict) -> str:
        report = send(uli, body, context=context)["id"]
        assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 201
        return github.calls[-1]["body"]

    home = issue("sent from home", {"path": "/", "errors": elsewhere})
    hidden = issue("sent from team", in_team)
    settings_page = issue("sent from team's settings", removed)
    team.settings = {"feedback_share_slug": True}
    db.commit()
    shared = issue("sent from team, which shares its slug now", in_team)

    for body in (home, hidden, shared):
        assert "secret-team" not in body and "gone-team" not in body
        assert "- api: `GET /api/projects/<project>/members → 500`" in body
        assert "- api: `PATCH /api/projects/<project> → 404`" in body
        assert "- rejection: `ApiError: project <project> not found`" in body
        assert "- error: `TypeError: x` at `f (http://testserver/p/<project>/x.js:1:2)`" in body
        assert "- api: `GET /api/projects/open/members → 403`" in body  # open shares its slug
    assert "| Page | `/p/<project>/search?q=…` |" in hidden and "| Project |" not in hidden
    assert "| Page | `/p/<project>/settings` |" in settings_page
    assert "- api: `GET /api/projects/<project>/members → 403`" in settings_page
    for body in (hidden, settings_page):
        assert "team" not in body.partition("### Context")[2]
    assert "| Page | `/p/team/search?q=…` |" in shared and "| Project | `team` |" in shared


def test_issue_failures_keep_the_report_open(forwarding, github: FakeGitHub, db: Session):
    uli = forwarding("uli")
    ada = forwarding("ada", "admin")
    report = send(uli)["id"]
    github.fail = True
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 502
    github.fail, github.answer = False, None
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 502
    assert db.get(Feedback, report).github_issue_url is None
    github.answer = ISSUE_URL
    assert ada.post(f"/api/admin/feedback/{report}/issue").status_code == 201


def test_bugs_become_issues_automatically_when_configured(forwarding, github: FakeGitHub, db: Session):
    uli = forwarding("uli", feedback_auto_issue=True)
    ada = forwarding("ada", "admin", feedback_auto_issue=True)
    assert ada.get("/api/admin/feedback").json()["forwarding"]["auto"] is True
    bug = send(uli, "it crashed")["id"]
    send(uli, "an idea", kind="idea")
    assert [call["title"] for call in github.calls] == ["it crashed"]
    assert db.get(Feedback, bug).github_issue_url == ISSUE_URL
    # Without auto issues a bug waits for a site admin.
    manual = forwarding("uli")
    send(manual, "another crash")
    assert len(github.calls) == 1


def test_issue_creator_seam(uploader_client: TestClient, db: Session, settings: Settings):
    """Spec 02's `create_issue(db, settings, repo_full_name, title, body, labels=())` plugs in as it is, with
    a check that the App is configured and installed on the repo."""
    report = db.get(Feedback, send(uploader_client, "Dark mode for the diff\nplease", kind="idea")["id"])
    settings = settings.model_copy(update={"feedback_repo": REPO})
    opened: list[tuple] = []
    installed = {REPO: False}

    def create_issue(db, settings, repo_full_name, title, body, labels=()):
        opened.append((repo_full_name, title, list(labels)))
        return f"https://github.com/{repo_full_name}/issues/{len(opened)}"

    def app_installed(db, settings, repo_full_name):
        return installed[repo_full_name]

    try:
        feedback.set_issue_creator(create_issue, available=app_installed)
        assert feedback.forwarding_configured(settings)
        assert not feedback.forwarding_available(db, settings)
        assert feedback.forward(db, settings, report) == feedback.Forwarded("not_configured")
        installed[REPO] = True
        assert feedback.forward(db, settings, report) == feedback.Forwarded(
            "created", f"https://github.com/{REPO}/issues/1"
        )
        assert opened == [(REPO, issue_title(report), ["feedback", "idea"])]
        report.github_issue_url = None
        feedback.set_issue_creator(create_issue)  # without a check, the creator is enough
        assert feedback.forward(db, settings, report).outcome == "created"
        feedback.set_issue_creator(None, available=app_installed)
        report.github_issue_url = None
        assert not feedback.forwarding_configured(settings)
        assert feedback.forward(db, settings, report) == feedback.Forwarded("not_configured")
    finally:
        feedback.set_issue_creator(None)


def test_mentions_and_links_in_the_page_details_stay_inert(settings: Settings):
    """Every value the browser sent is inline code in the issue, where GitHub neither mentions nor links."""
    report = Feedback(
        id=7,
        kind="bug",
        body="cc @octocat",
        context={
            "user_agent": "Mozilla/5.0 cc @octocat @github/security [details](https://evil.example)",
            "theme": "@torvalds",
            "viewport": {"width": 1, "height": 1},
            "errors": [{"kind": "@kind-person", "message": "@someone broke it"}],
        },
    )
    body = feedback.issue_body(settings, report)
    assert "| Browser | `Mozilla/5.0 cc @octocat @github/security [details](https://evil.example)` |" in body
    assert "| Screen | `1×1, @torvalds theme` |" in body
    assert "- error: `@someone broke it`" in body
    outside_code = re.sub(r"`[^`]*`", "", body)
    assert re.search(r"@[A-Za-z0-9]", outside_code) is None
    assert outside_code.count("](") == 1  # the link back to the report in cosmos


def test_two_forwards_of_one_report_open_one_issue(
    uploader_client: TestClient, engine: Engine, settings: Settings, monkeypatch: pytest.MonkeyPatch
):
    """Two site admins (or one and the automatic forward) at once: the second waits for the first's issue."""
    report_id = send(uploader_client)["id"]
    settings = settings.model_copy(update={"feedback_repo": REPO})
    started, release = threading.Event(), threading.Event()
    opened: list[str] = []

    def slow_github(db, settings, repo, title, body, labels):
        opened.append(title)
        started.set()
        release.wait(10)
        return ISSUE_URL

    monkeypatch.setattr(feedback, "_issue_creator", slow_github)
    monkeypatch.setattr(feedback, "_issue_check", None)  # create_app's check would find no GitHub App
    sessions = sessionmaker(engine, expire_on_commit=False)
    outcomes: dict[str, feedback.Forwarded] = {}

    def forward(name: str) -> None:
        with sessions() as db:
            outcomes[name] = feedback.forward(db, settings, db.get(Feedback, report_id))
            db.commit()

    first = threading.Thread(target=forward, args=("first",))
    first.start()
    assert started.wait(10)
    second = threading.Thread(target=forward, args=("second",))
    second.start()
    second.join(0.5)
    assert second.is_alive() and opened == ["The diff tab is empty"]  # waiting for the first's lock
    release.set()
    first.join(10)
    second.join(10)
    assert outcomes == {
        "first": feedback.Forwarded("created", ISSUE_URL),
        "second": feedback.Forwarded("exists", ISSUE_URL),
    }
    assert opened == ["The diff tab is empty"]


def test_issue_title():
    report = Feedback(kind="question", body="\n\n   \n")
    assert issue_title(report) == "Question report"
    report.body = "\n  How do I upload?  \nmore"
    assert issue_title(report) == "How do I upload?"
    report.body = "y" * 80
    assert issue_title(report) == "y" * 80


# --- the migration --------------------------------------------------------------------------


def test_feedback_migration_round_trip(engine: Engine, pg_url: str):
    name = "cosmos_migration_0010"
    admin = engine.execution_options(isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
            conn.execute(text(f"CREATE DATABASE {name}"))
    except DBAPIError as exc:
        pytest.skip(f"cannot create a scratch database: {type(exc.orig).__name__}")
    url = make_url(pg_url).set(database=name).render_as_string(hide_password=False)
    scratch = create_engine(url)

    def tables() -> set[str]:
        with scratch.connect() as conn:
            found = conn.execute(
                text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
            ).scalars()
            types = conn.execute(
                text("SELECT typname FROM pg_type WHERE typname LIKE 'feedback_%'")
            ).scalars()
            return set(found) | set(types)

    try:
        migrations.upgrade(url)
        assert {"feedback", "feedback_kind", "feedback_status"} <= tables()
        migrations.downgrade(url, "0009")
        assert not {"feedback", "feedback_kind", "feedback_status"} & tables()
        migrations.upgrade(url)
        assert "feedback" in tables()
    finally:
        scratch.dispose()
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {name}"))
