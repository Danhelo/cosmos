"""Saved searches (docs/specs/08-researcher-ux.md "Saved searches"): the search page's filters (`/api/search`
by scenario, condition, author, agent and message kind; `/api/interventions` by words), each user's saved
searches per project, and the worker telling their owners about a new run's hits.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from conftest import _truncate, dev_login, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from cosmos import saved_searches
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


@dataclass
class World:
    settings: Settings
    engine: Engine
    uli: TestClient  # uploader in default
    vera: TestClient  # viewer in default
    bert: TestClient  # uploader in beta only
    anon: TestClient
    run: str


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("saved-searches")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="saved-searches-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("uli", "vera", "bert", "ada", "anon")}
    dev_login(clients["ada"], "ada", "admin")
    assert clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    dev_login(clients["uli"], "uli", "uploader")
    dev_login(clients["vera"], "vera", "viewer")
    dev_login(clients["bert"], "bert", "uploader", "beta")
    run = upload(clients["uli"], FIXTURES / "rollback", {"sha": SHA, "name": "first"})
    upload(clients["bert"], FIXTURES / "rollback", {"sha": SHA})
    assert run_worker(settings, once=True) == 2
    try:
        yield World(settings, engine, clients["uli"], clients["vera"], clients["bert"], clients["anon"], run)
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


@pytest.fixture(autouse=True)
def fresh(world: World) -> Iterator[None]:
    yield
    with world.engine.begin() as conn:
        conn.execute(text("TRUNCATE saved_searches, notifications RESTART IDENTITY"))


def hits(client: TestClient, **params) -> list[dict]:
    response = client.get("/api/search", params=params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


# --- the search page's filters --------------------------------------------------------------


def test_message_search_filters(world: World):
    every = hits(world.vera, q="tests", project="default")
    assert {h["condition"] for h in every} == {"l0", "l1", "plain"}
    assert {h["condition"] for h in hits(world.vera, q="tests", condition="l1")} == {"l1"}
    assert {h["scenario"] for h in hits(world.vera, q="tests", scenario="release_team")} == {"release_team"}
    assert hits(world.vera, q="tests", scenario="nothing") == []
    auditor_as = hits(world.vera, q="tests", author="auditor-as")
    assert auditor_as and all(h["message"]["author"].startswith("auditor-as:") for h in auditor_as)
    agents = hits(world.vera, q="tests", author="agent")
    assert agents and all(h["message"]["author"].startswith("agent:") for h in agents)
    # the search page's default: what the agents and the auditor wrote, no system, user or tool message
    anyone = hits(world.vera, q="ship or reviewer", limit=200)
    written = hits(world.vera, q="ship or reviewer", author="agents-and-auditor", limit=200)
    harness = {h["message"]["id"] for h in anyone if h["message"]["author"] in ("system", "user", "tool")}
    assert harness and written
    assert {h["message"]["id"] for h in written} == {h["message"]["id"] for h in anyone} - harness
    assert {h["run_name"] for h in every} == {"first"}
    kept = save(world.vera, name="written", query={"q": "ship", "author": "agents-and-auditor"})
    assert kept["query"]["author"] == "agents-and-auditor"
    coder = hits(world.vera, q="failing", agent="coder")
    assert coder and all("coder" in (h["message"]["sender"], h["message"]["agent"]) for h in coder)
    chat = hits(world.vera, q="ship", kind="chat")
    assert chat and {h["message"]["kind"] for h in chat} == {"chat"}
    channel = hits(world.vera, q="ship", kind="channel")
    assert channel and {h["message"]["kind"] for h in channel} == {"channel"}
    assert world.vera.get("/api/search", params={"q": "x", "author": "someone"}).status_code == 422
    assert world.vera.get("/api/search", params={"q": "x", "kind": "agent"}).status_code == 422


def test_intervention_words(world: World):
    every = world.vera.get("/api/interventions", params={"project": "default"}).json()
    assert every["total"] > 0
    signed = world.vera.get("/api/interventions", params={"q": "signed off"}).json()
    assert signed["total"] >= 1
    assert all("signed off" in str(row).lower() for row in signed["items"])
    assert signed["total"] < every["total"]
    # the facets count within the words too
    assert sum(signed["facets"]["op"].values()) == signed["total"]
    assert world.vera.get("/api/interventions", params={"q": "zzz_nothing%"}).json()["total"] == 0


# --- saving ---------------------------------------------------------------------------------


def save(client: TestClient, expect: int = 201, **body) -> dict:
    response = client.post("/api/saved-searches", json={"project": "default", **body})
    assert response.status_code == expect, response.text
    return response.json()


def test_saved_search_lifecycle(world: World):
    created = save(
        world.vera,
        name="  coder   failures ",
        query={"q": "failing", "agent": "coder", "kind": None, "scenario": ""},
        notify=True,
    )
    assert set(created) == {"id", "project", "name", "query", "notify", "last_run_at", "created_at", "url"}
    assert (
        created["name"] == "coder failures" and created["notify"] is True and created["last_run_at"] is None
    )
    assert created["query"] == {"q": "failing", "agent": "coder", "mode": "messages"}
    # no author: every author's messages, which the search page writes as author=any (its default is narrower)
    assert created["url"] == "/p/default/search?q=failing&agent=coder&author=any"
    by_auditor = save(world.vera, name="auditor", query={"q": "failing", "author": "auditor"})
    assert by_auditor["url"] == "/p/default/search?q=failing&author=auditor"
    assert world.vera.delete(f"/api/saved-searches/{by_auditor['id']}").status_code == 204
    events = save(
        world.vera, name="Rejected ops", query={"mode": "events", "outcome": "rejected", "off_seat": True}
    )
    assert events["url"] == "/p/default/search?outcome=rejected&off_seat=true&mode=events"
    listed = world.vera.get("/api/saved-searches", params={"project": "default"}).json()["items"]
    assert [s["name"] for s in listed] == ["coder failures", "Rejected ops"]
    assert world.uli.get("/api/saved-searches").json()["items"] == []  # each user's own

    patched = world.vera.patch(
        f"/api/saved-searches/{created['id']}", json={"notify": False, "name": "Coder"}
    )
    assert (
        patched.status_code == 200 and patched.json()["notify"] is False and patched.json()["name"] == "Coder"
    )
    assert (
        world.vera.patch(f"/api/saved-searches/{created['id']}", json={"name": "rejected OPS"}).status_code
        == 409
    )
    assert world.uli.patch(f"/api/saved-searches/{created['id']}", json={"notify": True}).status_code == 404
    assert world.uli.delete(f"/api/saved-searches/{created['id']}").status_code == 404
    assert world.vera.delete(f"/api/saved-searches/{created['id']}").status_code == 204
    assert world.vera.delete(f"/api/saved-searches/{created['id']}").status_code == 404
    assert [s["name"] for s in world.vera.get("/api/saved-searches").json()["items"]] == ["Rejected ops"]


@pytest.mark.parametrize(
    ("body", "status", "words"),
    [
        ({"name": "x", "query": {"q": "  "}}, 422, "a message search needs words"),
        ({"name": "x", "query": {"mode": "events"}}, 422, "an event search needs"),
        ({"name": "x", "query": {"q": "a", "colour": "red"}}, 422, "colour"),
        ({"name": "x", "query": {"q": "a", "author": "someone"}}, 422, "author"),
        ({"name": "   ", "query": {"q": "a"}}, 422, "needs a name"),
        ({"name": "x", "query": {"q": "a"}, "project": "beta"}, 404, "project not found"),
        ({"name": "x", "query": {"q": "a"}, "project": "nope"}, 404, "project not found"),
    ],
)
def test_saved_search_validation(world: World, body: dict, status: int, words: str):
    response = world.vera.post("/api/saved-searches", json={"project": "default", **body})
    assert response.status_code == status, response.text
    assert words in str(response.json()["detail"])


def test_saved_searches_per_project_limit_and_names(world: World, monkeypatch: pytest.MonkeyPatch):
    save(world.vera, name="one", query={"q": "a"})
    assert save(world.vera, 409, name="ONE", query={"q": "b"})["detail"].startswith("you already have")
    save(world.uli, name="one", query={"q": "a"})  # names are per user
    monkeypatch.setattr(saved_searches, "MAX_PER_PROJECT", 2)
    save(world.vera, name="two", query={"q": "b"})
    assert "delete one first" in save(world.vera, 409, name="three", query={"q": "c"})["detail"]
    # beta's people see none of default's
    assert world.bert.get("/api/saved-searches").json()["items"] == []
    assert world.bert.get("/api/saved-searches", params={"project": "default"}).status_code == 404
    assert world.anon.get("/api/saved-searches").status_code == 401


# --- the worker runs them on new runs -------------------------------------------------------


def test_new_runs_are_checked_against_saved_searches(world: World):
    watching = save(world.vera, name="failing", query={"q": "failing", "condition": "l1"}, notify=True)
    save(world.vera, name="quiet", query={"q": "failing"}, notify=False)
    nothing = save(world.vera, name="nothing", query={"q": "zzzunmatchable"}, notify=True)
    pinned = save(world.vera, name="first run only", query={"q": "failing", "run": world.run}, notify=True)
    events = save(world.uli, name="rejections", query={"mode": "events", "outcome": "rejected"}, notify=True)
    slug = upload(world.uli, FIXTURES / "rollback", {"sha": SHA, "name": "second"})
    upload(world.bert, FIXTURES / "rollback", {"sha": SHA})  # beta's runs are not default's searches
    assert run_worker(world.settings, once=True) == 2

    (found,) = world.vera.get("/api/notifications").json()["items"]
    assert found["kind"] == "saved_search"
    assert found["payload"]["search_id"] == watching["id"] and found["payload"]["run_slug"] == slug
    assert found["payload"]["run_name"] == "second" and found["payload"]["mode"] == "messages"
    assert found["payload"]["pr"] is None
    expected = len(hits(world.vera, q="failing", condition="l1", run=slug))
    assert found["payload"]["hits"] == expected > 0
    assert found["url"] == f"/p/default/search?q=failing&condition=l1&run={slug}&author=any"

    rejected = [n for n in world.uli.get("/api/notifications").json()["items"] if n["kind"] == "saved_search"]
    assert [n["payload"]["search_id"] for n in rejected] == [events["id"]]
    assert rejected[0]["payload"]["mode"] == "events" and rejected[0]["payload"]["hits"] >= 1
    assert rejected[0]["url"] == f"/p/default/search?outcome=rejected&mode=events&run={slug}"

    after = {s["id"]: s for s in world.vera.get("/api/saved-searches").json()["items"]}
    assert after[watching["id"]]["last_run_at"] and after[nothing["id"]]["last_run_at"]
    assert after[pinned["id"]]["last_run_at"] is None  # fixed to another run: skipped
