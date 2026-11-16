"""Pages by people and agents (spec 16 §2.6, §4.8): who creates, edits and deletes one, 410 after a delete, the
200 cap, the secret scan, the hourly limit, `version`, the veil on a page on a study, and a share link."""

from __future__ import annotations

from dataclasses import dataclass

import pytest
from conftest import bearer, start_blind
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.orm import Session
from test_home import add_audit, add_run, add_study

from cosmos.models import Page, User
from cosmos.ratelimit import RateLimiter
from cosmos.reports import pages

KEY = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0"


@dataclass
class Team:
    uli: TestClient  # uploader
    otto: TestClient  # another uploader, owns the agent
    vera: TestClient  # viewer
    pam: TestClient  # admin of the project
    agent: TestClient  # @scribe's token
    run: str
    study: str


@pytest.fixture(autouse=True)
def fresh_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(pages, "USER_RATE", RateLimiter(30, 3600.0))
    monkeypatch.setattr(pages, "AGENT_RATE", RateLimiter(10, 3600.0))


@pytest.fixture
def team(db: Session, app, new_client) -> Team:
    run = add_run(db)
    study = add_study(db, "drift")
    add_audit(db, study, claims=2)
    otto = new_client("otto", "uploader")
    made = otto.post("/api/projects/default/agents", json={"handle": "scribe", "runner": "bridge"})
    assert made.status_code == 201, made.text
    agent = TestClient(app, headers=bearer(made.json()["token"]))
    return Team(
        uli=new_client("uli", "uploader"),
        otto=otto,
        vera=new_client("vera", "viewer"),
        pam=new_client("pam", "admin", "default"),
        agent=agent,
        run=run.slug,
        study=study.slug,
    )


def create(client: TestClient, status: int = 201, **body) -> dict:
    response = client.post("/api/pages", json={"title": "Notes", "body": "# Notes\n\nSome text.", **body})
    assert response.status_code == status, response.text
    return response.json()


def test_who_creates_a_page(team: Team):
    made = create(team.uli, run=team.run)
    assert made["target"] == {"kind": "run", "slug": team.run, "name": made["target"]["name"]}
    assert made["author"]["kind"] == "user" and made["author"]["login"] == "uli"
    assert (made["version"], made["seen"], made["can_edit"], made["can_delete"]) == (1, True, True, False)
    assert made["edited_by"] is None and made["project"] == "default"
    assert [b["kind"] for b in made["doc"]["blocks"]] == ["heading", "paragraph"]
    assert made["doc"]["key"] == f"page:{made['id']}" and made["doc"]["source"] == {"page": made["id"]}
    create(team.vera, 403, run=team.run)
    by_agent = create(team.agent, run=team.run, title="From the agent")
    assert by_agent["author"]["kind"] == "agent" and by_agent["author"]["handle"] == "scribe"
    assert by_agent["can_edit"] is True and by_agent["can_delete"] is False
    create(team.uli, 422, run=team.run, study=team.study)
    create(team.uli, 422)
    create(team.uli, 404, run="norun")
    create(team.uli, 422, run=team.run, title="   ")
    create(team.uli, 422, run=team.run, body="bad \x00 byte ![x](a\x00b)")
    extra = {"run": team.run, "title": "t", "body": "b", "anchor": 1}
    assert team.uli.post("/api/pages", json=extra).status_code == 422


def test_who_edits_and_deletes_a_page(team: Team, db: Session):
    made = create(team.uli, run=team.run)
    path = f"/api/pages/{made['id']}"
    edited = team.uli.patch(path, json={"body": "# Notes\n\nNew text."})
    assert edited.status_code == 200, edited.text
    assert edited.json()["version"] == 2 and edited.json()["edited_by"] is None
    assert team.otto.patch(path, json={"title": "Mine now"}).status_code == 403
    assert team.agent.patch(path, json={"title": "Mine now"}).status_code == 403
    by_admin = team.pam.patch(path, json={"title": "Renamed"})
    assert by_admin.status_code == 200, by_admin.text
    assert (by_admin.json()["title"], by_admin.json()["version"]) == ("Renamed", 3)
    assert by_admin.json()["edited_by"] == {"login": "pam"} and by_admin.json()["can_delete"] is True

    assert team.uli.delete(path).status_code == 403
    assert team.agent.delete(path).status_code == 403
    assert team.pam.delete(path).status_code == 204
    gone = team.vera.get(path)
    assert gone.status_code == 410
    assert gone.json() == {"detail": "page deleted", "target": made["target"]}
    assert team.uli.patch(path, json={"title": "x"}).status_code == 410
    assert team.vera.get("/api/pages/999999").status_code == 404
    assert team.vera.get("/api/pages/99999999999").status_code == 404

    mine = create(team.agent, run=team.run)
    assert team.agent.patch(f"/api/pages/{mine['id']}", json={"title": "Better"}).json()["version"] == 2


def test_cap_secret_and_hourly_limit(team: Team, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(pages, "MAX_PAGES", 2)
    create(team.uli, run=team.run)
    create(team.uli, run=team.run)
    capped = create(team.uli, 422, run=team.run)
    assert capped["detail"] == "this run already has 2 pages"

    refused = create(team.uli, 422, study=team.study, body=f"the key ghp_{KEY}")
    assert "ghp_" in refused["detail"] and KEY not in refused["detail"]
    create(team.uli, 422, study=team.study, title=f"ghp_{KEY}")

    monkeypatch.setattr(pages, "USER_RATE", RateLimiter(1, 3600.0))
    create(team.otto, study=team.study)
    limited = team.otto.post("/api/pages", json={"study": team.study, "title": "t", "body": "b"})
    assert limited.status_code == 429 and "Retry-After" in limited.headers


def test_a_heading_has_a_bounded_length(team: Team):
    """Every block under a heading carries the heading's text in the page's document: a heading as long as
    the body over thousands of short blocks would make each read of the page send hundreds of megabytes."""
    most = pages.MAX_HEADING
    paragraphs = "\n\n".join(f"p{i}" for i in range(50))
    made = create(team.uli, run=team.run, body=f"# {'a' * most}\n\n{paragraphs}")
    assert len(team.vera.get(f"/api/pages/{made['id']}").content) < 100_000
    long = f"intro\n\n## {'a' * (most + 1)} ##\n\n{paragraphs}"
    refused = create(team.uli, 422, run=team.run, body=long)
    assert refused["detail"] == f"body: a heading is at most {most} characters"
    assert team.uli.patch(f"/api/pages/{made['id']}", json={"body": long}).status_code == 422
    # a long line that is no heading is text like any other
    create(team.uli, run=team.run, body=f"```\n# {'a' * 5000}\n```\n\n{'b' * 5000}")


def test_a_page_on_a_study_is_veiled_until_seen(team: Team, db: Session):
    shown = create(team.uli, study=team.study, body="# Shown")  # never started blind review: whole
    assert (shown["seen"], shown["blind"], shown["can_edit"]) == (True, "none", True) and shown["doc"]
    start_blind(team.uli, team.study)
    start_blind(team.vera, team.study)
    made = create(team.uli, study=team.study, body="# Verdict\n\nIt holds.")
    assert (
        made["seen"] is False
        and made["blind"] == "open"
        and made["doc"] is None
        and made["can_edit"] is False
    )
    path = f"/api/pages/{made['id']}"
    veiled = team.uli.patch(path, json={"body": "changed"})
    assert veiled.status_code == 409
    assert veiled.json() == {"detail": "shown after you see the study", "reason": "veiled"}
    view = team.vera.get(path).json()
    assert (view["seen"], view["doc"], view["title"]) == (False, None, "Notes")

    assert team.uli.post(f"/api/studies/{team.study}/reveal").status_code == 200
    whole = team.uli.get(path).json()
    assert whole["seen"] is True and whole["can_edit"] is True
    assert [b["source"] for b in whole["doc"]["blocks"]] == ["# Verdict", "It holds."]
    assert team.uli.patch(path, json={"body": "changed"}).status_code == 200
    # an agent is never veiled (spec 17 §4.6), and a page on a run never is
    assert team.agent.get(path).json()["seen"] is True
    on_run = create(team.uli, run=team.run)
    assert team.vera.get(f"/api/pages/{on_run['id']}").json()["seen"] is True
    db.expire_all()
    assert db.get(Page, made["id"]).version == 2


def test_a_share_link_reads_its_runs_pages_with_comments(team: Team, client: TestClient, db: Session):
    sharing = {"settings": {"sharing": {"enabled": True}}}
    assert team.pam.patch("/api/projects/default", json=sharing).status_code == 200
    page = create(team.uli, run=team.run)
    other = study_page(team)
    without = team.uli.post("/api/share-links", json={"target_type": "run", "target_id": team.run})
    with_comments = team.uli.post(
        "/api/share-links", json={"target_type": "run", "target_id": team.run, "include_comments": True}
    )
    assert without.status_code == with_comments.status_code == 201
    plain, full = without.json()["token"], with_comments.json()["token"]
    assert client.get(f"/api/shared/{plain}/pages/{page['id']}").status_code == 404
    shown = client.get(f"/api/shared/{full}/pages/{page['id']}")
    assert shown.status_code == 200, shown.text
    assert shown.json()["can_edit"] is False and shown.json()["doc"] is not None
    # as on shared comments (spec 09), the author's login without the avatar
    db.execute(update(User).where(User.login == "uli").values(avatar_url="https://avatars.example/u/7"))
    db.commit()
    assert team.uli.get(f"/api/pages/{page['id']}").json()["author"]["avatar_url"]
    shown = client.get(f"/api/shared/{full}/pages/{page['id']}")
    assert shown.json()["author"] == {"kind": "user", "login": "uli", "avatar_url": None}
    assert shown.json()["doc"]["author"] == shown.json()["author"]
    assert client.get(f"/api/shared/{full}/pages/{other}").status_code == 404


def study_page(team: Team) -> int:
    """A page on a study the run is not part of."""
    made = team.uli.post("/api/pages", json={"study": team.study, "title": "Elsewhere", "body": "text"})
    assert made.status_code == 201, made.text
    return made.json()["id"]
