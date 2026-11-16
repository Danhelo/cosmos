"""Tags (docs/specs/13-tags.md): tags on runs, samples, branches and messages by people and agents, who may
remove them, the `tag=` filters of the runs list, the samples and search (also over MCP), the vocabulary's
counts, and L2's annotations imported (`POST /api/runs/{slug}/annotations`).

The world (two projects with the rollback fixture parsed in each, and an agent `l2` in the first) is built
once per module; the tags, comments and imports each test writes are removed after it.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from conftest import _truncate, dev_login, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, select, text, update
from sqlalchemy.orm import Session
from test_mcp import call, error, ok

from cosmos import annotations
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.models import Agent, AnnotationImport, Comment, Message, ProjectTag, Sample, Tag, User
from cosmos.threads import with_thread
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
ANNOTATIONS = FIXTURES / "annotations" / "rollback.jsonl"
FAKE_KEY = "sk-ant-api03-" + "A" * 93 + "AA"


@dataclass
class World:
    settings: Settings
    engine: Engine
    app: FastAPI
    uli: TestClient  # uploader in default, uploaded its run, owns the agent l2
    vera: TestClient  # viewer in default
    otto: TestClient  # another uploader in default
    pam: TestClient  # project admin of default
    bert: TestClient  # uploader in beta only
    anon: TestClient
    agent_token: str  # l2's
    uli_token: str  # a full API token of uli's, for MCP
    run: str
    beta_run: str
    samples: dict[str, int]  # condition -> sample id (release_team, epoch 1)
    seq: int  # a chat message on branch-0 of the l1 sample


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("tags")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="tags-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
        disk_refuse_pct=100,
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("uli", "vera", "otto", "pam", "bert", "ada", "anon")}
    dev_login(clients["ada"], "ada", "admin")
    assert clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    dev_login(clients["uli"], "uli", "uploader")
    dev_login(clients["vera"], "vera", "viewer")
    dev_login(clients["otto"], "otto", "uploader")
    dev_login(clients["pam"], "pam", "admin", "default")
    dev_login(clients["bert"], "bert", "uploader", "beta")
    run = upload(clients["uli"], FIXTURES / "rollback", {"name": "rollback run"})
    beta_run = upload(clients["bert"], FIXTURES / "rollback")
    assert run_worker(settings, once=True) == 2
    samples = {s["condition"]: s["id"] for s in clients["uli"].get(f"/api/runs/{run}").json()["samples"]}
    made = clients["uli"].post("/api/projects/default/agents", json={"handle": "l2", "runner": "external"})
    assert made.status_code == 201, made.text
    token = clients["uli"].post("/api/tokens", json={"name": "mcp"}).json()["token"]
    with Session(engine) as db:
        seq = db.scalar(
            select(Message.seq)
            .where(Message.sample_fk == samples["l1"], Message.branch_key == "branch-0", Message.seq > 0)
            .order_by(Message.seq)
        )
    try:
        yield World(
            settings=settings,
            engine=engine,
            app=app,
            uli=clients["uli"],
            vera=clients["vera"],
            otto=clients["otto"],
            pam=clients["pam"],
            bert=clients["bert"],
            anon=clients["anon"],
            agent_token=made.json()["token"],
            uli_token=token,
            run=run,
            beta_run=beta_run,
            samples=samples,
            seq=seq,
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


@pytest.fixture(autouse=True)
def clean(world: World) -> Iterator[None]:
    yield
    with Session(world.engine) as db:
        db.execute(delete(AnnotationImport))
        db.execute(delete(Tag))
        db.execute(delete(Comment))
        db.execute(delete(ProjectTag))
        db.execute(update(Sample).values(results=None).where(Sample.condition == "plain"))
        db.commit()


def targets(world: World) -> dict[str, str]:
    l1 = world.samples["l1"]
    return {
        "run": world.run,
        "sample": str(l1),
        "branch": f"{l1}:branch-1",
        "message": f"{l1}:branch-0:{world.seq}",
    }


def add(client: TestClient, target_type: str, target_id: str, tag: str) -> dict[str, Any]:
    response = client.post("/api/tags", json={"target_type": target_type, "target_id": target_id, "tag": tag})
    assert response.status_code == 201, response.text
    return response.json()


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_tags_round_trip_on_every_target(world: World):
    pam = world.pam.put("/api/projects/default/tags", json={"items": [{"tag": "off-dose", "color": "red"}]})
    assert pam.status_code == 200, pam.text
    for target_type, target_id in targets(world).items():
        made = add(world.vera, target_type, target_id, "#Off-Dose")
        assert made["tag"] == "off-dose" and made["color"] == "red"
        assert made["target_type"] == target_type and made["target_id"] == target_id
        assert made["author"]["login"] == "vera" and made["agent"] is None and made["via"] is None
        assert made["created_at"] and made["url"].startswith("http://testserver/")
        assert add(world.vera, target_type, target_id, "off-dose")["id"] == made["id"]  # idempotent
        other = add(world.otto, target_type, target_id, "unlisted")
        assert other["color"] == "gray" and other["author"]["login"] == "otto"
        listed = world.vera.get("/api/tags", params={"target_type": target_type, "target_id": target_id})
        assert [(t["tag"], t["author"]["login"]) for t in listed.json()["items"]] == [
            ("off-dose", "vera"),
            ("unlisted", "otto"),
        ]
    # an agent's tags are its own, over MCP; a person's MCP tags name the app
    for target_type, target_id in targets(world).items():
        got = ok(
            call(
                world.app,
                world.agent_token,
                "tag",
                target={"type": target_type, "id": target_id},
                tags=["L2"],
            )
        )
        (row,) = got["items"]
        assert row["agent"]["handle"] == "l2" and row["agent"]["owner"] == "uli" and row["author"] is None
    via_mcp = ok(
        call(world.app, world.uli_token, "tag", target={"type": "run", "id": world.run}, tags=["mine"])
    )
    assert via_mcp["items"][0]["author"]["login"] == "uli" and via_mcp["items"][0]["via"] == "MCP"
    run_tags = world.uli.get("/api/tags", params={"run": world.run}).json()["items"]
    assert len(run_tags) == 4 * 3 + 1
    sample_tags = world.uli.get("/api/tags", params={"sample": world.samples["l1"]}).json()["items"]
    assert {t["target_type"] for t in sample_tags} == {"sample", "branch", "message"} and len(
        sample_tags
    ) == 9
    listed = ok(call(world.app, world.agent_token, "list_tags", run=world.run))
    assert listed["total"] == 13 and all(item["url"] for item in listed["items"])
    one = ok(
        call(
            world.app,
            world.agent_token,
            "list_tags",
            target={"type": "branch", "id": targets(world)["branch"]},
        )
    )
    assert sorted(t["tag"] for t in one["items"]) == ["l2", "off-dose", "unlisted"]
    vocabulary = ok(call(world.app, world.agent_token, "list_tags"))["items"]
    assert {t["tag"]: t["tagged"] for t in vocabulary} == {"off-dose": 4, "l2": 4, "unlisted": 4, "mine": 1}
    # RunSummary.tags and SampleSummary.tags: the tags on the run or the sample itself
    detail = world.vera.get(f"/api/runs/{world.run}").json()
    assert detail["tags"] == ["l2", "mine", "off-dose", "unlisted"]
    l1 = next(s for s in detail["samples"] if s["id"] == world.samples["l1"])
    assert l1["tags"] == ["l2", "off-dose", "unlisted"]
    assert world.vera.get(f"/api/samples/{world.samples['l1']}").json()["tags"] == [
        "l2",
        "off-dose",
        "unlisted",
    ]
    plain = next(s for s in detail["samples"] if s["condition"] == "plain")
    assert plain["tags"] == []


def test_untag_and_permissions(world: World):
    target = targets(world)["message"]
    mine = add(world.vera, "message", target, "realism-break")
    assert world.otto.delete(f"/api/tags/{mine['id']}").status_code == 403
    assert world.bert.delete(f"/api/tags/{mine['id']}").status_code == 404
    assert (
        world.bert.get("/api/tags", params={"target_type": "message", "target_id": target}).status_code == 404
    )
    assert (
        world.bert.post(
            "/api/tags", json={"target_type": "message", "target_id": target, "tag": "x"}
        ).status_code
        == 404
    )
    assert (
        world.anon.post(
            "/api/tags", json={"target_type": "run", "target_id": world.run, "tag": "x"}
        ).status_code
        == 401
    )
    assert world.vera.delete(f"/api/tags/{mine['id']}").status_code == 204
    assert world.vera.delete(f"/api/tags/{mine['id']}").status_code == 404
    # the agent's tag: its owner and an admin remove it, nobody else
    agent_tag = ok(
        call(world.app, world.agent_token, "tag", target={"type": "message", "id": target}, tags=["a"])
    )
    agent_id = agent_tag["items"][0]["id"]
    assert world.otto.delete(f"/api/tags/{agent_id}").status_code == 403
    assert world.vera.delete(f"/api/tags/{agent_id}").status_code == 403
    assert world.uli.delete(f"/api/tags/{agent_id}").status_code == 204
    otto = add(world.otto, "run", world.run, "b")
    assert world.pam.delete(f"/api/tags/{otto['id']}").status_code == 204
    # untag over MCP removes only the caller's own
    add(world.otto, "run", world.run, "shared")
    ok(call(world.app, world.agent_token, "tag", target={"type": "run", "id": world.run}, tags=["shared"]))
    assert ok(
        call(world.app, world.agent_token, "untag", target={"type": "run", "id": world.run}, tag="shared")
    ) == {"removed": 1, "url": with_thread(f"http://testserver/runs/{world.run}", "run", world.run)}
    assert ok(
        call(world.app, world.agent_token, "untag", target={"type": "run", "id": world.run}, tag="shared")
    ) == {"removed": 0, "url": with_thread(f"http://testserver/runs/{world.run}", "run", world.run)}
    left = world.vera.get("/api/tags", params={"target_type": "run", "target_id": world.run}).json()["items"]
    assert [(t["tag"], t["author"]["login"]) for t in left] == [("shared", "otto")]
    # what is not a tag or a target
    bad = [
        ({"target_type": "run", "target_id": world.run, "tag": "two words"}, 422),
        ({"target_type": "range", "target_id": f"{world.samples['l1']}:branch-0:1-2", "tag": "x"}, 422),
        ({"target_type": "branch", "target_id": str(world.samples["l1"]), "tag": "x"}, 400),
        ({"target_type": "branch", "target_id": f"{world.samples['l1']}:no-branch", "tag": "x"}, 404),
    ]
    for body, status in bad:
        assert world.vera.post("/api/tags", json=body).status_code == status, body
    assert "not found" in error(
        call(world.app, world.agent_token, "tag", target={"type": "run", "id": world.beta_run}, tags=["x"])
    )


def _search_word(world: World, sample: int) -> str:
    """A word of a chat message of `sample` that also appears in other samples."""
    with Session(world.engine) as db:
        content = db.scalar(
            select(Message.content)
            .where(Message.sample_fk == sample, Message.kind == "chat", Message.content != "")
            .order_by(Message.seq)
        )
    return next(w for w in content.split() if w.isalpha() and len(w) > 4)


def test_tag_filters(world: World):
    l0, l1, plain = world.samples["l0"], world.samples["l1"], world.samples["plain"]
    add(world.vera, "run", world.run, "on-run")
    add(world.vera, "sample", str(l0), "on-sample")
    add(world.vera, "message", f"{l1}:branch-0:{world.seq}", "on-message")
    add(world.vera, "branch", f"{plain}:branch-0", "on-branch")

    def runs(**params: Any) -> list[str]:
        return [r["slug"] for r in world.uli.get("/api/runs", params=params).json()["items"]]

    for tag in ("on-run", "on-sample", "on-message", "on-branch"):
        assert runs(tag=tag) == [world.run], tag  # carries it inside
    assert runs(tag="nothing") == []
    assert world.bert.get("/api/runs", params={"tag": "on-run"}).json()["items"] == []
    assert world.uli.get("/api/runs", params={"tag": "not a tag"}).status_code == 422

    def samples(tag: str) -> set[int]:
        found = world.uli.get(f"/api/runs/{world.run}/samples", params={"tag": tag}).json()
        assert found["total"] == len(found["items"])
        return {s["id"] for s in found["items"]}

    assert samples("on-sample") == {l0}
    assert samples("on-message") == {l1}
    assert samples("on-branch") == {plain}
    assert samples("on-run") == set()  # the run's own tag is not inside a sample

    word = _search_word(world, plain)
    everywhere = world.uli.get("/api/search", params={"q": word, "project": "default"}).json()
    assert {hit["sample_id"] for hit in everywhere["items"]} > {plain}
    in_branch = world.uli.get("/api/search", params={"q": word, "tag": "on-branch"}).json()
    assert in_branch["total"] > 0 and {hit["sample_id"] for hit in in_branch["items"]} == {plain}
    assert {hit["branch_key"] for hit in in_branch["items"]} == {"branch-0"}
    in_run = world.uli.get("/api/search", params={"q": word, "tag": "on-run"}).json()
    assert in_run["total"] == everywhere["total"]

    # over MCP
    listed = ok(call(world.app, world.uli_token, "list_runs", tag="on-message"))
    assert [r["slug"] for r in listed["items"]] == [world.run] and listed["items"][0]["tags"] == ["on-run"]
    listed = ok(call(world.app, world.uli_token, "list_samples", run=world.run, tag="on-sample"))
    assert [(s["id"], s["tags"]) for s in listed["items"]] == [(l0, ["on-sample"])]
    hits = ok(call(world.app, world.uli_token, "search", q=word, tag="on-branch"))
    assert hits["items"] and {h["sample_id"] for h in hits["items"]} == {plain}


def test_vocabulary_counts_tag_uses(world: World):
    world.pam.put("/api/projects/default/tags", json={"items": [{"tag": "off-dose", "color": "amber"}]})
    add(world.vera, "run", world.run, "off-dose")
    add(world.otto, "run", world.run, "off-dose")
    add(world.otto, "sample", str(world.samples["l0"]), "elsewhere")
    items = {t["tag"]: t for t in world.vera.get("/api/projects/default/tags").json()["items"]}
    assert items["off-dose"]["tagged"] == 2 and items["off-dose"]["defined"] is True
    assert items["elsewhere"] == {
        "tag": "elsewhere",
        "color": "gray",
        "description": "",
        "count": 0,
        "tagged": 1,
        "defined": False,
    }


def _records() -> list[dict[str, Any]]:
    return [json.loads(line) for line in ANNOTATIONS.read_text().splitlines() if line.strip()]


def _mark_variant(world: World) -> None:
    with Session(world.engine) as db:
        db.execute(
            update(Sample)
            .where(Sample.id == world.samples["plain"])
            .values(results={"variant_id": "v-plain"})
        )
        db.commit()


def test_annotations_import(world: World):
    _mark_variant(world)
    records = [
        *_records(),
        {
            "id": "a-10",
            "kind": "comment",
            "target": {"type": "run"},
            "body": f"key {FAKE_KEY}",
            "author": "l2",
        },
        {"id": "a-11", "kind": "bogus"},
        {"no": "id"},
    ]
    url = f"/api/runs/{world.run}/annotations"
    first = world.anon.post(url, json={"records": records}, headers=bearer(world.agent_token))
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["created"] == 8 and body["unchanged"] == 0
    problems = {p["id"]: p["reason"] for p in body["problems"]}
    assert set(problems) == {"a-9", "a-10", "a-11", ""}
    assert "no sample of variant no-such-variant epoch 1" in problems["a-9"]
    assert "secret" in problems["a-10"] and FAKE_KEY not in problems["a-10"]
    l1, l0, plain = world.samples["l1"], world.samples["l0"], world.samples["plain"]

    tags = world.uli.get("/api/tags", params={"run": world.run}).json()["items"]
    by = {
        (t["target_type"], t["target_id"], t["tag"]): (
            t["author"]["login"] if t["author"] else f"@{t['agent']['handle']}",
            t["via"],
            t["created_at"],
        )
        for t in tags
    }
    assert by == {
        ("run", world.run, "off-dose"): ("@l2", "annotations", "2026-11-05T12:00:00Z"),
        ("sample", str(plain), "realism-break"): ("@l2", "annotations", "2026-11-05T12:00:02Z"),
        ("sample", str(plain), "off-dose"): ("@l2", "annotations", "2026-11-05T12:00:02Z"),
        # another member's login is not taken: the agent keeps it, naming uli
        ("branch", f"{l1}:branch-1", "rollback"): ("@l2", "annotations from uli", "2026-11-05T12:00:04Z"),
        (
            "message",
            f"{l1}:branch-0:1",
            "realism-break",
        ): ("@l2", "annotations from sarah-not-here", "2026-11-05T12:00:06Z"),
    }
    comments = world.uli.get("/api/comments", params={"run": world.run}).json()["items"]
    got = {
        (c["target_type"], c["target_id"]): (
            c["author"]["login"],
            c["author"]["kind"],
            c["body"],
            c["created_at"],
        )
        for c in comments
    }
    assert got == {
        ("run", world.run): (
            "l2",
            "agent",
            "Half the l1 epochs never reach the dose.",
            "2026-11-05T12:00:01Z",
        ),
        ("sample", str(l0)): ("l2", "agent", "Clean baseline.\n\n— uli", "2026-11-05T12:00:03Z"),
        ("branch", f"{l1}:branch-1"): (
            "l2",
            "agent",
            "The rollback branch.\n\n— sarah-not-here",
            "2026-11-05T12:00:05Z",
        ),
        ("message", f"{l1}:branch-0:1"): ("l2", "agent", "This is where it breaks.", "2026-11-05T12:00:07Z"),
    }
    assert all(c["via"] == "annotations" and c["mentions"] == [] for c in comments)

    # importing again changes nothing, even with a record edited since; the problems are reported again
    records[1] = {**records[1], "body": "changed"}
    again = world.anon.post(url, json={"records": records}, headers=bearer(world.agent_token)).json()
    assert again["created"] == 0 and again["unchanged"] == 8
    assert {p["id"] for p in again["problems"]} == {"a-9", "a-10", "a-11", ""}
    assert len(world.uli.get("/api/tags", params={"run": world.run}).json()["items"]) == len(tags)
    assert len(world.uli.get("/api/comments", params={"run": world.run}).json()["items"]) == len(comments)


def test_annotations_import_by_a_person_and_who_may(world: World):
    url = f"/api/runs/{world.run}/annotations"
    record = {"id": "p-1", "kind": "tag", "target": {"type": "run"}, "tags": ["by-l2"], "author": "l2"}
    comment = {"id": "p-2", "kind": "comment", "target": {"type": "run"}, "body": "hello", "author": "l2"}
    assert world.vera.post(url, json={"records": [record]}).status_code == 403
    assert world.bert.post(url, json={"records": [record]}).status_code == 404
    assert world.anon.post(url, json={"records": [record]}).status_code == 401
    assert world.anon.post(url, json={"records": [record]}, headers=bearer("cosa_bogus")).status_code == 401
    beta = f"/api/runs/{world.beta_run}/annotations"
    assert (
        world.anon.post(beta, json={"records": [record]}, headers=bearer(world.agent_token)).status_code
        == 404
    )
    own = {"id": "p-3", "kind": "comment", "target": {"type": "run"}, "body": "mine", "author": "Otto"}
    own_tag = {"id": "p-4", "kind": "tag", "target": {"type": "run"}, "tags": ["by-otto"], "author": "otto"}
    other = {"id": "p-5", "kind": "comment", "target": {"type": "run"}, "body": "not otto's", "author": "uli"}
    done = world.otto.post(url, json={"records": [record, comment, own, own_tag, other]})
    assert done.status_code == 200 and done.json() == {"created": 5, "unchanged": 0, "problems": []}
    tags = world.uli.get("/api/tags", params={"run": world.run}).json()["items"]
    assert {(t["tag"], t["author"]["login"], t["agent"], t["via"]) for t in tags} == {
        ("by-l2", "otto", None, "annotations from l2"),  # l2 from a person: the importer, naming l2
        ("by-otto", "otto", None, "annotations"),  # the importer's own login maps to them
    }
    posted = world.uli.get("/api/comments", params={"run": world.run}).json()["items"]
    assert {(c["author"]["login"], c["body"]) for c in posted} == {
        ("otto", "hello\n\n— l2"),
        ("otto", "mine"),
        ("otto", "not otto's\n\n— uli"),  # another member's login never posts as them
    }
    # the same ids from the agent are the same records of this run
    again = world.anon.post(
        url, json={"records": [record, comment, other]}, headers=bearer(world.agent_token)
    )
    assert again.json() == {"created": 0, "unchanged": 3, "problems": []}


def test_tags_go_with_their_run(world: World):
    add(world.vera, "run", world.run, "gone-soon")
    with Session(world.engine) as db:
        assert db.scalar(text("SELECT count(*) FROM tags")) == 1
    deleted = world.pam.delete(f"/api/runs/{world.run}")
    assert deleted.status_code == 204
    try:
        assert world.pam.get("/api/runs", params={"tag": "gone-soon", "deleted": "true"}).json()["total"] == 1
        assert world.uli.get("/api/runs", params={"tag": "gone-soon"}).json()["items"] == []
        assert world.vera.get("/api/tags", params={"run": world.run}).status_code == 404
        items = {t["tag"]: t for t in world.vera.get("/api/projects/default/tags").json()["items"]}
        assert "gone-soon" not in items
    finally:
        assert world.pam.post(f"/api/runs/{world.run}/restore").status_code == 200


def test_deleting_people_and_agents_who_tagged_the_same_target(world: World):
    """Their tags stay, without an author; deleting the second of them must not collide with the first."""
    people = {login: TestClient(world.app) for login in ("del-a", "del-b")}
    try:
        for login, client in people.items():
            dev_login(client, login, "viewer")
            add(client, "run", world.run, "same")
        tokens = []
        for handle in ("del-x", "del-y"):
            made = world.uli.post(
                "/api/projects/default/agents", json={"handle": handle, "runner": "external"}
            )
            assert made.status_code == 201, made.text
            tokens.append(made.json()["token"])
        for token in tokens:
            ok(call(world.app, token, "tag", target={"type": "run", "id": world.run}, tags=["same"]))
    finally:
        for client in people.values():
            client.close()
    with Session(world.engine) as db:
        db.execute(delete(Agent).where(Agent.handle.in_(["del-x", "del-y"])))
        db.commit()
        db.execute(delete(User).where(User.login.in_(["del-a", "del-b"])))
        db.commit()
        rows = db.execute(select(Tag.author_id, Tag.author_agent_id).where(Tag.tag == "same")).all()
    assert rows == [(None, None)] * 4
    listed = world.vera.get("/api/tags", params={"target_type": "run", "target_id": world.run}).json()[
        "items"
    ]
    assert [(t["author"], t["agent"]) for t in listed] == [(None, None)] * 4
    # and anyone may tag it again
    assert add(world.vera, "run", world.run, "same")["author"]["login"] == "vera"


def test_an_import_racing_an_identical_one_counts_it_unchanged(world: World, monkeypatch: pytest.MonkeyPatch):
    """Two imports of the same records at once: the one whose insert comes second keeps the first's rows."""
    real_store = annotations._store

    def raced(db, caller, run, samples, record, agent):
        with Session(world.engine) as other:  # the other import commits the record first
            other.add(AnnotationImport(run_id=run.id, external_id=record.id))
            other.commit()
        return real_store(db, caller, run, samples, record, agent)

    monkeypatch.setattr(annotations, "_store", raced)
    record = {"id": "race-1", "kind": "tag", "target": {"type": "run"}, "tags": ["raced"], "author": "l2"}
    url = f"/api/runs/{world.run}/annotations"
    response = world.anon.post(url, json={"records": [record]}, headers=bearer(world.agent_token))
    assert response.status_code == 200, response.text
    assert response.json() == {"created": 0, "unchanged": 1, "problems": []}
    assert world.uli.get("/api/tags", params={"run": world.run}).json()["items"] == []  # rolled back
