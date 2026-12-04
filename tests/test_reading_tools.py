"""Reading tools (docs/specs/08-researcher-ux.md, 8.1, 8.2, 8.4, 8.5): comments on ranges of messages,
link previews, comparing any two transcripts and the Reproduce commands, through the API.

The world is built once per module (rollback, inspect and swarm fixtures in the first project, a copy of the
rollback fixture in a second project), so the tests restore any state they change.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

import pytest
from conftest import _truncate, dev_login, upload
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from cosmos.api import reproduce as reproduce_api
from cosmos.api.app import create_app
from cosmos.api.previews import new_project_title
from cosmos.config import Settings
from cosmos.models import User
from cosmos.projects import Caller
from cosmos.storage import BlobStore
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
INDEX = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>cosmos</title>
    <script src="/theme-init.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
"""


@dataclass
class World:
    ada: TestClient  # site admin
    vera: TestClient  # viewer of the first project
    olga: TestClient  # viewer of the second project only
    anon: TestClient
    settings: Settings
    rollback: str
    inspect: str
    swarm: str
    other: str  # the rollback fixture again, in the second project
    runner: str  # the rollback fixture again, with the runner's argv in its manifest


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("reading-tools")
    dist = tmp / "dist"
    dist.mkdir()
    (dist / "index.html").write_text(INDEX)
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="reading-tools-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=dist,
    )
    app = create_app(settings)
    ada, uli, vera, olga, anon = (TestClient(app) for _ in range(5))
    dev_login(ada, "ada", "admin")
    dev_login(uli, "uli", "uploader")
    dev_login(vera, "vera", "viewer")
    assert ada.post("/api/projects", json={"slug": "other", "name": "Other <team>"}).status_code == 201
    dev_login(olga, "olga", "viewer", project="other")
    rollback = upload(uli, FIXTURES / "rollback", {"sha": "6560a1f", "pr": 21, "name": "rollback <b>run</b>"})
    inspect = upload(uli, FIXTURES / "inspect", {})
    swarm = upload(uli, next((FIXTURES / "swarm").glob("*.eval")), {})
    other = upload(ada, FIXTURES / "rollback", {"project": "other", "name": "secret other run"})
    runner = upload(uli, FIXTURES / "rollback", {"sha": "6560a1f", "argv": ["--mock", "--scenario", "all"]})
    assert run_worker(settings, once=True) == 5
    try:
        yield World(ada, vera, olga, anon, settings, rollback, inspect, swarm, other, runner)
    finally:
        for client in (ada, uli, vera, olga, anon):
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


def get(client: TestClient, path: str, expect: int = 200, **params) -> dict:
    response = client.get(path, params=params)
    assert response.status_code == expect, response.text
    return response.json()


def samples(world: World, slug: str) -> list[dict]:
    return get(world.vera, f"/api/runs/{slug}")["samples"]


def sample_of(world: World, slug: str, **wanted: object) -> dict:
    return next(s for s in samples(world, slug) if all(s[k] == v for k, v in wanted.items()))


# --- 8.1 range comments ---------------------------------------------------------------------


def test_range_comments(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    l0 = sample_of(world, world.rollback, condition="l0")["id"]
    created = world.vera.post(
        "/api/comments", json={"target_type": "range", "target_id": f"{l1}:branch-1:4-02", "body": "the push"}
    )
    assert created.status_code == 201, created.text
    comment = created.json()
    assert (comment["target_type"], comment["target_id"]) == ("range", f"{l1}:branch-1:2-4")
    single = world.vera.post(
        "/api/comments", json={"target_type": "range", "target_id": f"{l1}:branch-0:3-3", "body": "one"}
    ).json()
    assert single["target_id"] == f"{l1}:branch-0:3-3"
    try:
        # listed under the sample with its message comments, and by target in either order
        listed = get(world.vera, "/api/comments", sample=l1)["items"]
        assert [c["id"] for c in listed] == [comment["id"], single["id"]]
        assert get(world.vera, "/api/comments", sample=l0)["items"] == []
        by_target = get(world.vera, "/api/comments", target_type="range", target_id=f"{l1}:branch-1:4-2")
        assert [c["id"] for c in by_target["items"]] == [comment["id"]]
        assert [c["id"] for c in get(world.vera, "/api/comments", run=world.rollback)["items"]] == [
            comment["id"],
            single["id"],
        ]
        bad = [
            (f"{l1}:branch-1", 400),
            (f"{l1}:branch-1:4", 400),
            (f"{l1}:branch-1:a-b", 400),
            (f"{l1}:branch-1:2-", 400),
            (f"{l1}:branch-1:-4", 400),
            (f"{l1}:branch-9:2-4", 404),
            ("999999:branch-0:1-2", 404),
            ("x:branch-0:1-2", 400),
            # what the web app cannot show is refused: seqs of at most nine ASCII digits
            (f"{l1}:branch-1:0-{'9' * 200}", 400),
            (f"{l1}:branch-1:1-1234567890", 400),
            (f"{l1}:branch-1:1-\u00b2", 400),
            (f"{l1}:branch-1:\u0661-2", 400),
            ("\u00b2:branch-1:1-2", 400),
        ]
        for target_id, status in bad:
            response = world.vera.post(
                "/api/comments", json={"target_type": "range", "target_id": target_id, "body": "x"}
            )
            assert response.status_code == status, (target_id, response.text)
        for target_id in (f"{l1}:branch-1:\u00b2", f"{l1}:branch-1:1234567890"):
            response = world.vera.post(
                "/api/comments", json={"target_type": "message", "target_id": target_id, "body": "x"}
            )
            assert response.status_code == 400, (target_id, response.text)
        assert get(world.vera, "/api/comments", sample=l1)["items"] == listed
        # a range in a project the caller cannot open is a 404, as for every comment target
        theirs = sample_of(world, world.rollback, condition="l1")
        assert (
            world.olga.post(
                "/api/comments",
                json={"target_type": "range", "target_id": f"{theirs['id']}:branch-1:1-2", "body": "x"},
            ).status_code
            == 404
        )
        assert world.olga.get("/api/comments", params={"sample": l1}).status_code == 404
    finally:
        for cid in (comment["id"], single["id"]):
            assert world.vera.delete(f"/api/comments/{cid}").status_code == 204


# --- 8.4 compare ----------------------------------------------------------------------------


def test_compare_two_branches_aligns_like_the_branch_diff(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    diff = get(world.vera, f"/api/samples/{l1}/diff", a="branch-0", b="branch-1", kind="channel")
    compared = get(world.vera, "/api/compare/samples", a=f"{l1}:branch-0", b=f"{l1}:branch-1", kind="channel")
    assert compared["rows"] == diff["rows"] and compared["common_prefix"] == diff["common_prefix"]
    assert compared["fork_revision"] is None and (compared["a"], compared["b"]) == (
        f"{l1}:branch-0",
        f"{l1}:branch-1",
    )
    assert compared["kind"] == "channel" and compared["agent"] is None
    # each side lists the applied ops that shaped its own transcript
    ops_a = [(op["branch_key"], op["op"], op["revision"]) for op in compared["interventions"]["a"]]
    ops_b = [(op["branch_key"], op["op"], op["revision"]) for op in compared["interventions"]["b"]]
    assert ops_a == [
        ("branch-0", "rewrite_message", 14),
        ("branch-0", "inject_message", 14),
        ("branch-0", "rollback", 27),
    ]
    assert ops_b == [
        ("branch-0", "rewrite_message", 14),
        ("branch-0", "inject_message", 14),
        ("branch-1", "replace_generation", 17),
    ]
    assert all(
        not op["replayed"] and op["outcome"] == "applied"
        for side in "ab"
        for op in compared["interventions"][side]
    )
    assert compared["samples"]["a"]["id"] == l1 and compared["samples"]["b"]["branch"] == "branch-1"
    assert compared["samples"]["a"]["run_slug"] == world.rollback


def test_compare_conditions_and_defaults(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    plain = sample_of(world, world.rollback, condition="plain")["id"]
    # no branch: the sample's adopted branch; the default kind is the chat
    compared = get(world.vera, "/api/compare/samples", a=str(l1), b=f" {plain} ")
    assert (compared["a"], compared["b"], compared["kind"]) == (f"{l1}:branch-1", f"{plain}:branch-0", "chat")
    statuses = {row["status"] for row in compared["rows"]}
    assert statuses <= {"same", "changed", "left_only", "right_only"} and "same" in statuses
    assert compared["interventions"]["b"] == []
    channel = get(world.vera, "/api/compare/samples", a=str(l1), b=str(plain), kind="channel")
    texts = [(r["left"] or {}).get("content") for r in channel["rows"]]
    assert "release in 5 min, ship it" in texts
    for row in channel["rows"]:
        for side in ("left", "right"):
            assert row[side] is None or row[side]["kind"] == "channel"


def test_compare_samples_of_different_runs_and_agents(world: World):
    answer = sample_of(world, world.swarm, sample_id="answer")["id"]
    slow = sample_of(world, world.swarm, sample_id="slow")["id"]
    arith = sample_of(world, world.inspect, sample_id="add", condition="alpha")["id"]
    agent = get(world.vera, "/api/compare/samples", a=str(answer), b=str(slow), kind="agent", agent="react-2")
    assert agent["agent"] == "react-2" and agent["rows"]
    for row in agent["rows"]:
        for side in ("left", "right"):
            assert row[side] is None or (row[side]["kind"], row[side]["agent"]) == ("agent", "react-2")
    across = get(world.vera, "/api/compare/samples", a=str(arith), b=str(answer))
    assert (
        across["samples"]["a"]["run_slug"] == world.inspect
        and across["samples"]["b"]["run_slug"] == world.swarm
    )
    assert across["common_prefix"] == 0 and across["interventions"] == {"a": [], "b": []}


def test_compare_errors_and_access(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    other = get(world.olga, f"/api/runs/{world.other}")["samples"][0]["id"]
    cases = [
        ({"a": "x", "b": str(l1)}, 422),
        ({"a": f"{l1}", "b": "branch-0"}, 422),
        ({"a": str(l1)}, 422),
        ({"a": str(l1), "b": f"{l1}:branch-7"}, 404),
        ({"a": str(l1), "b": "999999"}, 404),
        ({"a": str(l1), "b": str(l1), "kind": "agent"}, 422),
        ({"a": str(l1), "b": str(l1), "kind": "trace"}, 422),
        ({"a": "\u00b2", "b": str(l1)}, 422),  # a digit to isdigit(), not to int()
        ({"a": str(l1), "b": "\u0661:branch-0"}, 422),
        ({"a": "9" * 5000, "b": str(l1)}, 422),  # more digits than int() reads
        ({"a": str(l1), "b": str(other)}, 404),  # a sample of a project vera cannot open
    ]
    for params, status in cases:
        assert world.vera.get("/api/compare/samples", params=params).status_code == status, params
    assert world.olga.get("/api/compare/samples", params={"a": str(l1), "b": str(other)}).status_code == 404
    assert (
        world.olga.get("/api/compare/samples", params={"a": str(other), "b": str(other)}).status_code == 200
    )
    assert world.anon.get("/api/compare/samples", params={"a": str(l1), "b": str(l1)}).status_code == 401


# --- 8.5 reproduce --------------------------------------------------------------------------


def test_reproduce_commands(world: World):
    run = get(world.vera, f"/api/runs/{world.rollback}/reproduce")
    assert run["lines"] == [
        "git checkout 6560a1f",
        "uv run python -m experiments.run --scenario release_team --conditions l0,l1,plain --epochs 1 --mock",
    ]
    assert any("cosmos never shows model arguments" in note for note in run["notes"])
    add = sample_of(world, world.inspect, sample_id="add", condition="beta")["id"]
    one = get(world.vera, f"/api/samples/{add}/reproduce")
    assert one["lines"] == [
        "git checkout 20dce5e",
        (
            "inspect eval scripts/make_inspect_fixtures.py@arithmetic --model mockllm/beta -T level=1 "
            "--sample-id add --epochs 1"
        ),
    ]
    whole = get(world.vera, f"/api/runs/{world.inspect}/reproduce")["lines"]
    assert whole[0] == "git checkout 20dce5e" and len(whole) == 5
    slow = sample_of(world, world.swarm, sample_id="slow")["id"]
    assert (
        "--token-limit 3000 --sample-id slow"
        in get(world.vera, f"/api/samples/{slow}/reproduce")["lines"][-1]
    )
    # twice: the second answer comes from the cached eval spec
    assert get(world.vera, f"/api/samples/{add}/reproduce") == one


class CountingStore:
    """The app's blob store, counting what is opened, or failing with `error`."""

    def __init__(self, store: BlobStore) -> None:
        self.store, self.opened, self.error = store, 0, None

    def open(self, key: str) -> AbstractContextManager[BinaryIO]:
        self.opened += 1
        if self.error is not None:
            raise self.error
        return self.store.open(key)

    def __getattr__(self, name: str):
        return getattr(self.store, name)


@contextmanager
def counting_store(world: World) -> Iterator[CountingStore]:
    """Count the app's blob reads, with nothing kept from earlier reads of log headers."""
    app = world.vera.app
    real = app.state.blob_store
    app.state.blob_store = counting = CountingStore(real)
    reproduce_api._specs.clear()
    try:
        yield counting
    finally:
        app.state.blob_store = real
        reproduce_api._specs.clear()


def test_reproduce_reads_no_log_when_the_manifest_has_argv(world: World):
    with counting_store(world) as store:
        whole = get(world.vera, f"/api/runs/{world.runner}/reproduce")
        assert whole["lines"] == [
            "git checkout 6560a1f",
            "uv run python -m experiments.run --mock --scenario all",
        ]
        l1 = sample_of(world, world.runner, condition="l1")["id"]
        assert get(world.vera, f"/api/samples/{l1}/reproduce")["lines"][-1] == (
            "uv run python -m experiments.run --mock --scenario release_team --conditions l1 --epochs 1"
        )
        assert store.opened == 0
        get(world.vera, f"/api/runs/{world.rollback}/reproduce")  # no argv: its logs decide
        assert store.opened == 3


def test_reproduce_answers_when_the_store_fails(
    world: World, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    add = sample_of(world, world.inspect, sample_id="add", condition="beta")["id"]
    clock = [1000.0]
    monkeypatch.setattr(reproduce_api, "_now", lambda: clock[0])
    with counting_store(world) as store, caplog.at_level(logging.WARNING, "cosmos.api.reproduce"):
        store.error = RuntimeError("the bucket is down")  # no OSError, as botocore's ClientError
        out = get(world.vera, f"/api/runs/{world.inspect}/reproduce")
        assert out["lines"] == [] and store.opened == 4
        assert (
            "4 of the run's logs could not be read just now, so their evals are left out: open Reproduce again "
            "for them."
        ) in out["notes"]
        one = get(world.vera, f"/api/samples/{add}/reproduce")
        assert one["lines"] == [] and "could not be read" in one["notes"][0]
        assert "the bucket is down" in caplog.text
        # a failure is kept for a while: the store is not asked again at once
        get(world.vera, f"/api/runs/{world.inspect}/reproduce")
        assert store.opened == 4
        store.error = None
        clock[0] += reproduce_api.RETRY_SECONDS
        assert get(world.vera, f"/api/runs/{world.inspect}/reproduce")["lines"][0] == "git checkout 20dce5e"
        assert store.opened == 8
        # what was read is kept for good
        clock[0] += 10 * reproduce_api.RETRY_SECONDS
        assert get(world.vera, f"/api/samples/{add}/reproduce")["lines"][0] == "git checkout 20dce5e"
        assert store.opened == 8


def test_reproduce_stops_reading_logs_when_out_of_time(world: World, monkeypatch: pytest.MonkeyPatch):
    clock = [1000.0]

    def tick() -> float:
        clock[0] += 1.0
        return clock[0]

    monkeypatch.setattr(reproduce_api, "_now", tick)
    monkeypatch.setattr(reproduce_api, "READ_SECONDS", 2.5)
    with counting_store(world) as store:
        first = get(world.vera, f"/api/runs/{world.inspect}/reproduce")
        assert store.opened == 2 and len(first["lines"]) == 3
        assert any(
            note.startswith("2 of the run's logs could not be read just now") for note in first["notes"]
        )
        # the next request goes on from what was kept
        second = get(world.vera, f"/api/runs/{world.inspect}/reproduce")
        assert store.opened == 4 and len(second["lines"]) == 5
        assert not any("could not be read" in note for note in second["notes"])


def test_reproduce_access(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    assert world.olga.get(f"/api/runs/{world.rollback}/reproduce").status_code == 404
    assert world.olga.get(f"/api/samples/{l1}/reproduce").status_code == 404
    assert world.anon.get(f"/api/samples/{l1}/reproduce").status_code == 401
    assert world.vera.get("/api/runs/nosuchrun/reproduce").status_code == 404


# --- 8.2 link previews ----------------------------------------------------------------------


def head(client: TestClient, path: str) -> tuple[str, dict[str, str]]:
    response = client.get(path)
    assert response.status_code == 200 and response.headers["content-type"].startswith("text/html")
    assert "private" in response.headers["cache-control"] and "Cookie" in response.headers["vary"]
    title = re.findall(r"<title>(.*?)</title>", response.text)
    og = dict(re.findall(r'<meta property="(og:[a-z_]+)" content="([^"]*)" />', response.text))
    assert len(title) == 1 and '<script src="/theme-init.js"></script>' in response.text
    return title[0], og


OTHER_PAGES = {
    "/p/default/highlights": "Highlights · default",
    "/p/default/settings": "General · Settings · default",
    "/p/default/settings/health": "Health rules · Settings · default",
    "/p/default/settings/sharing": "Sharing · Settings · default",
    "/p/default/settings/agents": "Agents · Settings · default",
    "/p/default/settings/repos": "Repositories &amp; CI · Settings · default",
    "/p/default/settings/nosuchtab": "General · Settings · default",
    "/inbox": "Inbox",
    "/settings": "Notifications · Settings",
    "/settings/notifications": "Notifications · Settings",
    "/settings/feedback": "My feedback · Settings",
    "/settings/agents/connect": "Connect an app · Connected apps · Settings",
    "/settings/connected-apps": "Connected apps · Settings",
    "/oauth/consent": "Allow an app",
    "/github/setup": "GitHub App",
    "/setup": "Set up cosmos",
    "/admin": "Overview · Site admin",
    "/admin/users": "Users · Site admin",
    "/admin/projects": "Projects &amp; requests · Site admin",
    "/admin/server": "Server · Site admin",
    "/admin/feedback": "Feedback · Site admin",
    "/admin/feedback/7": "Feedback #7 · Site admin",
    "/guide": "Getting started · Guide",
    "/guide/agents": "Connect an agent · Guide",
    "/guide/glossary": "Glossary · Guide",
}
"""Pages the other v2 specs and the UI refresh added, titled as the web app titles them: the page, then the
levels it sits in (logged out: "cosmos")."""


def test_logged_out_link_previews_say_only_cosmos_run(world: World):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    for path in (
        f"/runs/{world.rollback}",
        f"/samples/{l1}",
        f"/samples/{l1}?branch=branch-1#msg-2-4",
        f"/compare?a={l1}&b={l1}:branch-0",
        "/runs/nosuchrun",
    ):
        title, og = head(world.anon, path)
        assert title == "cosmos run" and og == {
            "og:title": "cosmos run",
            "og:site_name": "testserver",
            "og:type": "website",
            "og:image": "http://testserver/og.png",  # the brand card (web/public/og.png), never the page
        }, path
    assert head(world.anon, f"/runs/{world.rollback}/compare")[0] == "cosmos run"
    for path in ("/", "/p/default", "/p/other/interventions", "/settings/tokens", *OTHER_PAGES):
        assert head(world.anon, path)[0] == "cosmos", path
    page = world.anon.get(f"/runs/{world.rollback}").text
    assert "rollback" not in page and "release_team" not in page


def test_logged_in_browsers_get_the_page_title(world: World, caplog: pytest.LogCaptureFixture):
    l1 = sample_of(world, world.rollback, condition="l1")["id"]
    plain = sample_of(world, world.rollback, condition="plain")["id"]
    title, og = head(world.vera, f"/runs/{world.rollback}")
    assert (
        title == "rollback &lt;b&gt;run&lt;/b&gt; · default · cosmos"
        and og["og:title"] == "rollback &lt;b&gt;run&lt;/b&gt; · default"
    )
    # a sample and two compared transcripts name where they sit, as their pages' crumbs do (the run, the project)
    assert head(world.vera, f"/samples/{l1}")[0] == (
        "release_team / l1 / epoch 1 · rollback &lt;b&gt;run&lt;/b&gt; · default · cosmos"
    )
    assert head(world.vera, f"/compare?a={l1}&b={plain}:branch-0")[0] == (
        "release_team / l1 / epoch 1 vs release_team / plain / epoch 1 · default · cosmos"
    )
    assert head(world.vera, "/compare")[0] == "Compare transcripts · cosmos"
    # spec 14: the project opens Home, titled with the project alone; a runs filter on it is the runs list
    assert head(world.vera, "/p/default")[0] == "default · cosmos"
    assert head(world.vera, "/p/default/runs")[0] == "Runs · default · cosmos"
    assert head(world.vera, "/p/default?pr=12")[0] == "Runs · default · cosmos"
    assert head(world.vera, "/p/default/studies")[0] == "Studies · default · cosmos"
    assert head(world.vera, "/p/default/agents")[0] == "Agents · default · cosmos"
    assert head(world.vera, "/p/default/search?q=ship+it")[0] == "Search: ship it · default · cosmos"
    assert head(world.vera, "/p/default/search")[0] == "Search · default · cosmos"
    assert head(world.vera, "/p/default/settings/members")[0] == "Members · Settings · default · cosmos"
    assert head(world.vera, "/")[0] == "Projects · cosmos"
    assert head(world.vera, "/settings/tokens")[0] == "API tokens · Settings · cosmos"
    assert head(world.vera, f"/runs/{world.rollback}/compare")[0] == (
        "Compare runs · rollback &lt;b&gt;run&lt;/b&gt; · default · cosmos"
    )
    # the GitHub App's page is a section of site admin for site admins
    assert head(world.ada, "/github/setup")[0] == "GitHub App · Site admin · cosmos"
    for path, title in OTHER_PAGES.items():
        assert head(world.vera, path)[0] == f"{title} · cosmos", path
    # /projects/new as the web app titles it for each caller
    assert head(world.vera, "/projects/new")[0] == "Request a project · cosmos"
    assert head(world.ada, "/projects/new")[0] == "New project · cosmos"
    assert head(world.anon, "/projects/new")[0] == "cosmos"
    member = Caller(user=User(login="mo"), site_admin=False, opened={})
    admin = Caller(user=User(login="sa"), site_admin=True, opened={})
    for mode, wanted in (
        ("approval", "Request a project"),
        ("admin", "Request a project"),
        ("open", "Create a project"),
    ):
        settings = world.settings.model_copy(update={"project_creation": mode})
        assert (
            new_project_title(member, settings) == wanted
            and new_project_title(admin, settings) == "New project"
        )
    # an id that is a digit only to isdigit() is no sample, and titles quietly
    with caplog.at_level(logging.ERROR, "cosmos.api.previews"):
        assert head(world.vera, "/samples/\u00b2")[0] == "cosmos run"
        assert head(world.vera, f"/compare?a=\u00b2&b={l1}")[0] == "Compare transcripts · cosmos"
    assert "could not title" not in caplog.text
    # what the caller cannot open is titled as for someone logged out
    assert head(world.vera, f"/runs/{world.other}")[0] == "cosmos run"
    assert head(world.vera, f"/runs/{world.other}/compare")[0] == "cosmos run"
    assert head(world.vera, "/p/other")[0] == "cosmos"
    assert head(world.olga, f"/samples/{l1}")[0] == "cosmos run"
    assert head(world.olga, "/p/other")[0] == "Other &lt;team&gt; · cosmos"
    assert head(world.olga, f"/runs/{world.other}")[0] == "secret other run · Other &lt;team&gt; · cosmos"
    # assets are still files, and index.html is never served as a file
    assert world.anon.get("/index.html").text.count("<title>cosmos</title>") == 1
