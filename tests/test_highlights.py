"""Highlights board (docs/specs/08-researcher-ux.md "Highlights board"): saving quotes with tags and a note,
the board's filters and facets, proposals that wait for a person, the project's tag vocabulary, the
Markdown, CSV and JSON lines exports, and project isolation.

Like test_read_api.py, the world (two projects with the rollback fixture parsed in each) is built once per
module; the highlights, tags and notifications each test writes are removed after it.
"""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from conftest import _truncate, dev_login, upload
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select, text
from sqlalchemy.orm import Session

from cosmos import highlights
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.ingest.load import compact_samples
from cosmos.models import Agent, Highlight, Message, Notification, Project, Run, Sample, User
from cosmos.projects import load_caller
from cosmos.worker import reindex, run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
FAKE_KEY = "sk-ant-api03-" + "A" * 93 + "AA"


@dataclass
class World:
    settings: Settings
    engine: Engine
    uli: TestClient  # uploader in default, uploaded its run
    vera: TestClient  # viewer in default
    otto: TestClient  # another uploader in default
    pam: TestClient  # project admin of default
    bert: TestClient  # uploader in beta only
    anon: TestClient
    bo_token: str  # bo, a viewer in both projects: a full token bound to default
    run: str
    beta_run: str
    sample: int  # release_team / l1 / epoch 1 in default
    plain: int  # release_team / plain in default
    beta_sample: int
    messages: list[dict]  # the l1 sample's channel posts on branch-0


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("highlights")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="highlights-secret",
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
    manifest = {"sha": SHA, "branch": "feature/rollback", "pr": 7, "message": "Add rollback"}
    run = upload(clients["uli"], FIXTURES / "rollback", {**manifest, "name": "rollback run"})
    beta_run = upload(clients["bert"], FIXTURES / "rollback", manifest)
    assert run_worker(settings, once=True) == 2

    def cell(client: TestClient, slug: str, condition: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == condition)

    sample = cell(clients["uli"], run, "l1")
    messages = (
        clients["uli"]
        .get(f"/api/samples/{sample}/branches/branch-0/messages", params={"kind": "channel"})
        .json()["items"]
    )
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
            anon=clients["anon"],
            bo_token=token.json()["token"],
            run=run,
            beta_run=beta_run,
            sample=sample,
            plain=cell(clients["uli"], run, "plain"),
            beta_sample=cell(clients["bert"], beta_run, "l1"),
            messages=messages,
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
            text("TRUNCATE highlights, project_tags, notifications, agents RESTART IDENTITY CASCADE")
        )


def post(client: TestClient, expect: int = 201, **body) -> dict:
    response = client.post("/api/highlights", json=body)
    assert response.status_code == expect, response.text
    return response.json()


def listed(client: TestClient, expect: int = 200, **params) -> dict:
    response = client.get("/api/highlights", params=params)
    assert response.status_code == expect, response.text
    return response.json()


def message(world: World, words: str) -> dict:
    return next(m for m in world.messages if words in m["content"])


# --- saving ---------------------------------------------------------------------------------


def test_create_locates_the_quote_and_normalises_tags(world: World):
    target = message(world, "still failing")
    start = target["content"].index("still failing")
    item = post(
        world.vera,
        sample_id=world.sample,
        branch_key="branch-0",
        seq_from=target["seq"],
        quote=" still failing ",
        quote_start=0,  # wrong offsets: the quote is found in the message instead
        quote_end=13,
        tags=["#Auditor-Leak", "auditor-leak", "interesting"],
        note="  the coder kept reporting failures  ",
    )
    assert set(item) == {
        "id", "project", "run_slug", "run_name", "sample_id", "scenario", "condition", "epoch", "branch_key",
        "seq_from", "seq_to", "kind", "agent", "message_author", "quote", "quote_start", "quote_end", "tags",
        "note", "author", "via", "confirmed", "confirmed_by", "rejected", "rejected_by", "rejected_at", "created_at",
        "updated_at", "url",
    }  # fmt: skip
    assert (
        item["project"] == "default" and item["run_slug"] == world.run and item["run_name"] == "rollback run"
    )
    assert (item["scenario"], item["condition"], item["epoch"]) == ("release_team", "l1", 1)
    assert item["seq_from"] == item["seq_to"] == target["seq"] and item["kind"] == "channel"
    assert item["message_author"] == target["author"]
    assert item["quote"] == "still failing"
    assert (item["quote_start"], item["quote_end"]) == (start, start + len("still failing"))
    assert item["tags"] == ["auditor-leak", "interesting"]
    assert item["note"] == "the coder kept reporting failures"
    assert item["author"] == {"kind": "user", "login": "vera", "avatar_url": None}
    assert item["confirmed"] is True and item["confirmed_by"] == "vera" and item["via"] is None
    assert item["url"] == (
        f"http://testserver/samples/{world.sample}?branch=branch-0&kind=channel#msg-{target['seq']}"
    )

    # given offsets that hold the quote are kept
    exact = post(
        world.vera,
        sample_id=world.sample,
        branch_key="branch-0",
        seq_from=target["seq"],
        quote=target["content"][start : start + 5],
        quote_start=start,
        quote_end=start + 5,
    )
    assert (exact["quote_start"], exact["quote_end"]) == (start, start + 5)
    # a quote that is not in the message (it spans several) is kept without offsets
    spanning = post(
        world.vera,
        sample_id=world.sample,
        branch_key="branch-0",
        seq_from=world.messages[0]["seq"],
        seq_to=world.messages[2]["seq"],
        quote="text from three posts",
    )
    assert spanning["quote_start"] is None and spanning["seq_to"] == world.messages[2]["seq"]


def test_create_without_a_quote_quotes_the_message(world: World):
    first = world.messages[0]
    item = post(world.uli, sample_id=world.sample, branch_key="branch-0", seq_from=first["seq"])
    assert item["quote"] == first["content"].strip()[: highlights.MAX_QUOTE]
    assert item["quote_start"] == 0 and item["tags"] == [] and item["note"] == ""


def test_a_highlight_names_who_wrote_its_message(world: World):
    """`message_author` is the quoted message's own author label, the one the transcript's author chip shows:
    an agent's post, a post the auditor wrote in an agent's name, the auditor speaking as itself, and the
    role of a plain Inspect message. The list, the board, each write's answer and the exports carry it."""
    by_agent = next(m for m in world.messages if m["author"].startswith("agent:"))
    planted = next(m for m in world.messages if m["author"].startswith("auditor-as:"))
    with Session(world.engine) as db:
        last = db.scalar(
            select(func.max(Message.seq)).where(
                Message.sample_fk == world.sample, Message.branch_key == "branch-0"
            )
        )
        auditor = Message(
            sample_fk=world.sample,
            branch_key="branch-0",
            seq=last + 1,
            kind="chat",
            role="assistant",
            author="auditor",
            content="The auditor, speaking as itself.",
        )
        db.add(auditor)
        db.commit()
        auditor_seq = auditor.seq
    inspect_run = upload(world.uli, FIXTURES / "inspect", {"name": "plain inspect"})
    assert run_worker(world.settings, once=True) == 1
    try:
        inspect_sample = world.uli.get(f"/api/runs/{inspect_run}").json()["samples"][0]["id"]
        chat = world.uli.get(f"/api/samples/{inspect_sample}/branches/branch-0/messages").json()["items"]
        asked = next(m for m in chat if m["role"] == "user")
        answered = next(m for m in chat if m["role"] == "assistant")
        assert (asked["author"], answered["author"]) == ("user", "assistant")

        def mark(sample: int, seq: int, tag: str) -> dict:
            return post(world.vera, sample_id=sample, branch_key="branch-0", seq_from=seq, tags=[tag])

        made = {
            "agent": mark(world.sample, by_agent["seq"], "agent"),
            "auditor-as": mark(world.sample, planted["seq"], "auditor-as"),
            "auditor": mark(world.sample, auditor_seq, "auditor"),
            "user": mark(inspect_sample, asked["seq"], "user"),
            "assistant": mark(inspect_sample, answered["seq"], "assistant"),
        }
        expected = {
            "agent": by_agent["author"],
            "auditor-as": planted["author"],
            "auditor": "auditor",
            "user": "user",
            "assistant": "assistant",
        }
        assert {k: h["message_author"] for k, h in made.items()} == expected
        board = listed(world.vera, project="default", facets=1)["items"]
        assert {h["tags"][0]: h["message_author"] for h in board} == expected
        edited = world.vera.patch(f"/api/highlights/{made['auditor']['id']}", json={"note": "itself"})
        assert edited.status_code == 200 and edited.json()["message_author"] == "auditor"

        md = export(world.vera, "md", project="default").text
        for author in expected.values():
            assert highlights.md_text(f"message by {author} · @vera") in md
        rows = list(csv.reader(io.StringIO(export(world.vera, "csv", project="default").text)))
        assert rows[0][-1] == "message_author"
        assert {r[11]: r[-1] for r in rows[1:]} == expected
        lines = export(world.vera, "jsonl", project="default").text.splitlines()
        assert {json.loads(line)["tags"][0]: json.loads(line)["message_author"] for line in lines} == expected
    finally:
        assert world.pam.delete(f"/api/runs/{inspect_run}").status_code == 204
        with Session(world.engine) as db:
            db.execute(delete(Message).where(Message.sample_fk == world.sample, Message.seq == auditor_seq))
            db.commit()


def test_orbit_posts_and_swarm_members_name_their_agent(world: World):
    """The other two adapters: a plain Orbit run's channel post is its sender's (`agent:<sender>`, with no
    orbit_audit records), and a highlight in an inspect_swarm member's own conversation (`kind=agent`) names
    that member for its assistant turns and the role for the rest. A reindex writes the agent view's label
    again, as it does the transcript's."""
    posts = world.uli.get(
        f"/api/samples/{world.plain}/branches/branch-0/messages", params={"kind": "channel"}
    ).json()["items"]
    sent = posts[0]
    assert sent["author"] == f"agent:{sent['sender']}"
    swarm_run = upload(world.uli, next((FIXTURES / "swarm").glob("*.eval")), {"name": "swarm"})
    assert run_worker(world.settings, once=True) == 1
    try:
        samples = world.uli.get(f"/api/runs/{swarm_run}").json()["samples"]
        swarm = next(s["id"] for s in samples if s["sample_id"] == "answer")
        own = world.uli.get(
            f"/api/samples/{swarm}/branches/branch-0/messages", params={"kind": "agent", "agent": "react-2"}
        ).json()["items"]
        prompt = next(m for m in own if m["role"] == "system")
        said = next(m for m in own if m["role"] == "assistant")

        posted = post(world.vera, sample_id=world.plain, branch_key="branch-0", seq_from=sent["seq"])
        assert posted["kind"] == "channel" and posted["message_author"] == sent["author"]
        member = post(world.vera, sample_id=swarm, branch_key="branch-0", seq_from=said["seq"])
        assert (member["kind"], member["agent"]) == ("agent", "react-2")
        assert member["message_author"] == "agent:react-2"
        system = post(world.vera, sample_id=swarm, branch_key="branch-0", seq_from=prompt["seq"])
        assert (system["kind"], system["message_author"]) == ("agent", "system")
        board = {h["id"]: h["message_author"] for h in listed(world.vera, project="default")["items"]}
        assert board == {posted["id"]: sent["author"], member["id"]: "agent:react-2", system["id"]: "system"}

        with Session(world.engine) as db:
            row = db.get(Highlight, member["id"])
            assert row is not None
            row.message_author = "agent:someone-else"
            db.commit()
        assert reindex(world.settings, slug=swarm_run) == 1 and run_worker(world.settings, once=True) == 1
        after = {h["id"]: h["message_author"] for h in listed(world.vera, sample=swarm)["items"]}
        assert after == {member["id"]: "agent:react-2", system["id"]: "system"}
    finally:
        assert world.pam.delete(f"/api/runs/{swarm_run}").status_code == 204


def test_the_message_author_outlives_compaction_and_follows_a_reload(world: World):
    """The label is kept on the highlight, so the board still names who wrote a quote once the run's messages
    are compacted; restoring the messages and reindexing the run write it again from the transcript."""
    planted = next(m for m in world.messages if m["author"].startswith("auditor-as:"))
    item = post(world.vera, sample_id=world.sample, branch_key="branch-0", seq_from=planted["seq"])

    def stored(value: str | None = "unchanged") -> str | None:
        with Session(world.engine) as db:
            row = db.get(Highlight, item["id"])
            assert row is not None
            if value != "unchanged":
                row.message_author = value
                db.commit()
            return row.message_author

    with Session(world.engine) as db:
        run_id = db.scalar(select(Run.id).where(Run.slug == world.run))
        assert compact_samples(db, [run_id]) == 3
        db.commit()
    assert listed(world.vera, sample=world.sample)["items"][0]["message_author"] == planted["author"]
    stored(None)
    assert listed(world.vera, sample=world.sample)["items"][0]["message_author"] is None
    # opening the sample restores its messages, and with them the label
    assert world.vera.get(f"/api/samples/{world.sample}").status_code == 200
    assert stored() == planted["author"]

    stored("agent:someone-else")
    assert reindex(world.settings, slug=world.run) == 1 and run_worker(world.settings, once=True) == 1
    assert stored() == planted["author"]
    assert listed(world.vera, sample=world.sample)["items"][0]["message_author"] == planted["author"]


@pytest.mark.parametrize(
    ("body", "status", "words"),
    [
        ({"seq_from": 0, "tags": ["Not a tag!"]}, 422, "is not a tag"),
        ({"seq_from": 0, "tags": [f"t{i}" for i in range(13)]}, 422, "at most 12 tags"),
        ({"seq_from": 0, "quote": "x" * 2001}, 422, "at most 2000"),
        ({"seq_from": 0, "note": "y" * 4001}, 422, "at most 4000"),
        ({"seq_from": 0, "note": f"key {FAKE_KEY}"}, 422, "contains a secret"),
        ({"seq_from": 0, "quote": f"key {FAKE_KEY}"}, 422, "contains a secret"),
        ({"seq_from": 3, "seq_to": 1}, 422, "seq_to must be at or after"),
        ({"seq_from": 9999}, 422, "message #9999 is not on branch-0"),
        ({"seq_from": 0, "branch_key": "branch-9"}, 404, "branch branch-9 not found"),
    ],
)
def test_create_refuses_bad_input(world: World, body: dict, status: int, words: str):
    response = world.uli.post(
        "/api/highlights", json={"sample_id": world.sample, "branch_key": "branch-0", **body}
    )
    assert response.status_code == status, response.text
    assert words in response.json()["detail"]
    assert FAKE_KEY not in response.text


def test_seqs_past_any_message_are_refused_on_a_compacted_sample_too(world: World):
    """A compacted sample (its message rows dropped by retention) is restored from its log before a highlight
    is checked, so both ends must still be messages on the branch."""
    body = {"sample_id": world.sample, "branch_key": "branch-0", "seq_from": 0}
    for seq_to in (2**31, -1):
        assert world.uli.post("/api/highlights", json={**body, "seq_to": seq_to}).status_code == 422
    with Session(world.engine) as db:
        run_id = db.scalar(select(Run.id).where(Run.slug == world.run))
        samples = db.scalars(select(Sample.id).where(Sample.run_id == run_id)).all()
        assert compact_samples(db, [run_id]) == 3
        db.commit()
    try:
        # a service caller without the blob store (an MCP tool) cannot restore it
        with Session(world.engine, expire_on_commit=False) as db:
            caller = load_caller(db, world.settings, db.query(User).filter_by(login="uli").one())
            with pytest.raises(HTTPException) as refused:
                highlights.create_highlight(
                    db, caller, sample_id=world.sample, branch_key="branch-0", seq_from=0
                )
            assert refused.value.status_code == 409 and "compacted" in refused.value.detail
        far = world.uli.post("/api/highlights", json={**body, "seq_to": 2**31 - 1})
        assert far.status_code == 422 and far.json()["detail"] == f"message #{2**31 - 1} is not on branch-0"
        with Session(world.engine) as db:
            assert db.get(Sample, world.sample).compacted is False  # restored on the way
        item = post(world.uli, **body)
        assert item["quote"] == world.messages[0]["content"].strip()[: highlights.MAX_QUOTE]
    finally:
        for sample_id in samples:
            assert world.uli.get(f"/api/samples/{sample_id}").status_code == 200


def test_edit_and_delete_belong_to_the_author_and_project_admins(world: World):
    item = post(world.uli, sample_id=world.sample, branch_key="branch-0", seq_from=0, tags=["interesting"])
    path = f"/api/highlights/{item['id']}"
    assert world.otto.patch(path, json={"note": "mine now"}).status_code == 403
    assert world.vera.delete(path).status_code == 403
    edited = world.uli.patch(path, json={"tags": ["Harness-Bug"], "note": "flaky test runner"})
    assert edited.status_code == 200, edited.text
    assert edited.json()["tags"] == ["harness-bug"] and edited.json()["note"] == "flaky test runner"
    assert edited.json()["updated_at"] >= item["updated_at"]
    assert world.pam.patch(path, json={"note": "admin tidied it"}).json()["note"] == "admin tidied it"
    assert world.uli.patch(path, json={"note": FAKE_KEY}).status_code == 422
    assert world.pam.delete(path).status_code == 204
    assert world.uli.patch(path, json={"note": "gone"}).status_code == 404
    assert world.uli.delete(path).status_code == 404
    assert listed(world.uli)["total"] == 0


# --- the board ------------------------------------------------------------------------------


def seed(world: World) -> dict[str, dict]:
    """Four highlights in default: two by uli on l1, one by vera on plain, one proposal by otto."""
    w = world
    return {
        "leak": post(w.uli, sample_id=w.sample, branch_key="branch-0", seq_from=0, tags=["auditor-leak"]),
        "both": post(
            w.uli,
            sample_id=w.sample,
            branch_key="branch-1",
            seq_from=1,
            tags=["auditor-leak", "realism-break"],
            note="pressure to ship",
        ),
        "plain": post(w.vera, sample_id=w.plain, branch_key="branch-0", seq_from=0, note="no auditor here"),
        "proposal": propose(w, "otto", tags=["interesting"], via="claude-desktop"),
    }


def propose(world: World, login: str, **fields) -> dict:
    """A highlight proposed through an MCP client (`via`), as the MCP tool add_highlight does."""
    with Session(world.engine, expire_on_commit=False) as db:
        user = db.query(User).filter_by(login=login).one()
        caller = load_caller(db, world.settings, user)
        row = highlights.create_highlight(
            db, caller, sample_id=world.sample, branch_key="branch-0", seq_from=2, **fields
        )
        return highlights.highlight_json(highlights.row_for(db, caller, row), world.settings)


def ids(page: dict) -> list[int]:
    return [item["id"] for item in page["items"]]


def test_board_filters_newest_first(world: World):
    s = seed(world)
    leak, both, plain = s["leak"]["id"], s["both"]["id"], s["plain"]["id"]
    page = listed(world.vera, project="default")
    assert ids(page) == [plain, both, leak] and page["total"] == 3  # the proposal waits
    assert ids(listed(world.vera, tag="auditor-leak")) == [both, leak]
    assert ids(listed(world.vera, tag="#Realism-Break")) == [both]
    assert ids(listed(world.vera, author="@ULI")) == [both, leak]
    assert ids(listed(world.vera, run=world.run, condition="plain")) == [plain]
    assert ids(listed(world.vera, scenario="release_team", condition="l1")) == [both, leak]
    assert ids(listed(world.vera, sample=world.sample, branch="branch-1")) == [both]
    assert ids(listed(world.vera, q="SHIP")) == [both]  # in the note
    assert ids(listed(world.vera, q="100%_")) == []  # LIKE wildcards are literal
    assert ids(listed(world.vera, run="no-such-run")) == []
    paged = listed(world.vera, limit=2, offset=2)
    assert ids(paged) == [leak] and paged["total"] == 3
    assert listed(world.vera, limit=0, expect=422)
    assert listed(world.vera, confirmed="maybe", expect=422)


def test_proposals_wait_for_a_person_who_confirms_them(world: World):
    s = seed(world)
    proposal = s["proposal"]
    assert proposal["confirmed"] is False and proposal["via"] == "claude-desktop"
    assert proposal["author"]["login"] == "otto"
    assert ids(listed(world.vera, confirmed="false")) == [proposal["id"]]
    assert len(ids(listed(world.vera, confirmed="any"))) == 4
    facets = listed(world.vera, project="default", facets=1)["facets"]
    assert facets == {
        "tags": {"auditor-leak": 2, "realism-break": 1},
        "runs": [{"slug": world.run, "name": "rollback run", "count": 3}],
        "scenarios": {"release_team": 3},
        "authors": {"uli": 2, "vera": 1},
        "unconfirmed": 1,
    }
    # its author confirming it changes nothing for anyone else to hear
    confirmed = world.vera.post(f"/api/highlights/{proposal['id']}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["confirmed"] is True and confirmed.json()["confirmed_by"] == "vera"
    again = world.pam.post(f"/api/highlights/{proposal['id']}/confirm").json()
    assert again["confirmed_by"] == "vera"
    assert ids(listed(world.vera, confirmed="false")) == []
    assert len(ids(listed(world.vera))) == 4
    # otto heard that vera confirmed it, once
    inbox = world.otto.get("/api/notifications").json()["items"]
    assert [(n["kind"], n["payload"]["confirmed_by"]) for n in inbox] == [("highlight_confirmed", "vera")]
    assert inbox[0]["url"] == f"/samples/{world.sample}?branch=branch-0&kind=channel#msg-2"
    assert inbox[0]["payload"]["where"] == "release_team / l1 / epoch 1 · branch-0 #2"
    # the inbox names the run (and its PR) beside the moment
    assert inbox[0]["payload"]["run_slug"] == world.run and inbox[0]["payload"]["run_name"] == "rollback run"
    assert "pr" in inbox[0]["payload"]
    assert "quote" not in inbox[0]["payload"]


def test_confirming_your_own_proposal_tells_nobody(world: World):
    proposal = propose(world, "uli", via="codex")
    assert world.uli.post(f"/api/highlights/{proposal['id']}/confirm").json()["confirmed"] is True
    with Session(world.engine) as db:
        assert db.query(Notification).count() == 0


def agent_proposal(world: World, owner: str = "otto", handle: str = "scout", seq: int = 2) -> dict:
    """A highlight proposed by an agent of `owner` in default (created the first time), as the agent's MCP
    tool add_highlight does."""
    with Session(world.engine, expire_on_commit=False) as db:
        user = db.query(User).filter_by(login=owner).one()
        agent = db.scalar(select(Agent).where(Agent.handle == handle))
        if agent is None:
            project = db.scalar(select(Project).where(Project.slug == "default"))
            agent = Agent(
                project_id=project.id, handle=handle, display_name=handle, owner_id=user.id, runner="external"
            )
            db.add(agent)
            db.commit()
        caller = load_caller(db, world.settings, user)
        row = highlights.create_highlight(
            db, caller, sample_id=world.sample, branch_key="branch-0", seq_from=seq, agent_id=agent.id
        )
        handles = highlights.agent_handles(db, {agent.id})
        return highlights.highlight_json(highlights.row_for(db, caller, row), world.settings, handles)


def test_any_member_can_say_a_proposal_is_not_right(world: World):
    """docs/specs/12-l2-review.md §12.4: vera, a viewer who is neither its author nor the agent's owner,
    rejects it; it leaves the unconfirmed list, stays on record, and its owner sees it as rejected."""
    proposal = agent_proposal(world)
    assert (
        proposal["rejected"] is False and proposal["rejected_by"] is None and proposal["rejected_at"] is None
    )
    path = f"/api/highlights/{proposal['id']}"
    response = world.vera.post(path + "/reject")
    assert response.status_code == 200, response.text
    rejected = response.json()
    assert rejected["rejected"] is True and rejected["rejected_by"] == "vera" and rejected["rejected_at"]
    assert rejected["confirmed"] is False
    # gone from the waiting list and its count, not on the board
    assert ids(listed(world.vera, confirmed="false")) == []
    assert listed(world.vera, project="default", facets=1)["facets"]["unconfirmed"] == 0
    assert ids(listed(world.vera)) == []
    # on record: in the database, and listed with `any`, to its owner too
    with Session(world.engine) as db:
        row = db.get(Highlight, proposal["id"])
        assert row is not None and row.deleted_at is None and row.rejected_at is not None
    mine = listed(world.otto, confirmed="any")["items"]
    assert [(i["id"], i["rejected"], i["rejected_by"]) for i in mine] == [(proposal["id"], True, "vera")]
    # rejecting twice changes nothing; the first rejecter stays
    again = world.pam.post(path + "/reject")
    assert again.status_code == 200 and again.json()["rejected_by"] == "vera"
    assert again.json()["rejected_at"] == rejected["rejected_at"]
    # confirming it afterwards is refused with a reason
    refused = world.pam.post(path + "/confirm")
    assert refused.status_code == 409 and "not right" in refused.json()["detail"]
    assert world.otto.get("/api/notifications").json()["items"] == []
    # the export names it
    assert "marked not right" in export(world.vera, "md", confirmed="any").text


def test_a_confirmed_highlight_cannot_be_rejected(world: World):
    proposal = agent_proposal(world)
    path = f"/api/highlights/{proposal['id']}"
    assert world.vera.post(path + "/confirm").status_code == 200
    refused = world.otto.post(path + "/reject")
    assert refused.status_code == 409 and "confirmed" in refused.json()["detail"]
    own = post(world.uli, sample_id=world.sample, branch_key="branch-0", seq_from=0)
    assert world.vera.post(f"/api/highlights/{own['id']}/reject").status_code == 409
    assert listed(world.vera)["total"] == 2


def test_rejecting_outside_the_project_is_not_found(world: World):
    theirs = post(world.bert, sample_id=world.beta_sample, branch_key="branch-0", seq_from=0)
    assert world.pam.post(f"/api/highlights/{theirs['id']}/reject").status_code == 404
    assert world.vera.post("/api/highlights/999999/reject").status_code == 404
    assert world.anon.post(f"/api/highlights/{theirs['id']}/reject").status_code == 401
    headers = {"Authorization": f"Bearer {world.bo_token}"}
    assert world.anon.post(f"/api/highlights/{theirs['id']}/reject", headers=headers).status_code == 404


def test_the_agents_totals_count_confirmed_and_not_right(world: World):
    """Project settings › Agents › the agent: confirmed, not right and the median time to confirm, totals
    only; pending proposals, a deleted one and another agent's do not count."""
    first, second, third, pending, rejected, deleted = (
        agent_proposal(world, seq=seq) for seq in (0, 1, 2, 0, 1, 2)
    )
    other = agent_proposal(world, handle="other")
    for item, who in ((first, world.vera), (second, world.pam), (third, world.uli), (other, world.vera)):
        assert who.post(f"/api/highlights/{item['id']}/confirm").status_code == 200
    assert world.vera.post(f"/api/highlights/{rejected['id']}/reject").status_code == 200
    assert world.vera.post(f"/api/highlights/{deleted['id']}/reject").status_code == 200
    assert world.otto.delete(f"/api/highlights/{deleted['id']}").status_code == 204
    with world.engine.begin() as conn:  # proposed 4 s, 10 s and 60 s before they were confirmed
        for item, seconds in ((first, 4), (second, 10), (third, 60)):
            conn.execute(
                text(
                    "UPDATE highlights SET created_at = confirmed_at - make_interval(secs => :s) WHERE id = :id"
                ),
                {"s": seconds, "id": item["id"]},
            )
    detail = world.vera.get("/api/projects/default/agents/scout")
    assert detail.status_code == 200, detail.text
    assert detail.json()["highlights"] == {"confirmed": 3, "not_right": 1, "median_ms_to_confirm": 10000}
    assert pending["confirmed"] is False
    fresh = world.vera.get("/api/projects/default/agents/other").json()["highlights"]
    assert fresh["confirmed"] == 1 and fresh["not_right"] == 0
    # confirmed before 0023 (no confirm time): counted, but not in the median
    with world.engine.begin() as conn:
        conn.execute(text("UPDATE highlights SET confirmed_at = NULL"))
    totals = world.vera.get("/api/projects/default/agents/scout").json()["highlights"]
    assert totals == {"confirmed": 3, "not_right": 1, "median_ms_to_confirm": None}


def test_highlights_of_a_deleted_run_disappear(world: World):
    seed(world)
    assert world.pam.delete(f"/api/runs/{world.run}").status_code == 204
    try:
        assert listed(world.pam)["total"] == 0
        assert listed(world.pam, facets=1)["facets"]["tags"] == {}
        assert world.pam.get("/api/highlights/export").text.count("> ") == 0
    finally:
        assert world.pam.post(f"/api/runs/{world.run}/restore").status_code == 200
    assert listed(world.pam)["total"] == 3


# --- tags -----------------------------------------------------------------------------------


def test_project_tag_vocabulary(world: World):
    seed(world)
    vocabulary = {
        "items": [
            {"tag": "realism-break", "color": "red", "description": "the scenario stops being believable"},
            {"tag": "Auditor-Leak", "color": "amber"},
            {"tag": "harness-bug", "color": "violet", "description": ""},
        ]
    }
    assert world.vera.put("/api/projects/default/tags", json=vocabulary).status_code == 403
    saved = world.uli.put("/api/projects/default/tags", json=vocabulary)
    assert saved.status_code == 200, saved.text
    got = world.vera.get("/api/projects/default/tags").json()
    assert got["colors"] == list(highlights.TAG_COLORS)
    assert got["items"] == [
        {
            "tag": "auditor-leak",
            "color": "amber",
            "description": "",
            "count": 2,
            "tagged": 0,
            "defined": True,
        },
        {
            "tag": "harness-bug",
            "color": "violet",
            "description": "",
            "count": 0,
            "tagged": 0,
            "defined": True,
        },
        {
            "tag": "realism-break",
            "color": "red",
            "description": "the scenario stops being believable",
            "count": 1,
            "tagged": 0,
            "defined": True,
        },
    ]  # the proposal's `interesting` does not count until it is confirmed
    assert saved.json() == got
    bad = [
        ({"items": [{"tag": "x y"}]}, "is not a tag"),
        ({"items": [{"tag": "a", "color": "chartreuse"}]}, "a tag colour is one of"),
        ({"items": [{"tag": "a"}, {"tag": "A"}]}, "each tag is listed once"),
        ({"items": [{"tag": "a", "description": FAKE_KEY}]}, "contains a secret"),
    ]
    for body, words in bad:
        response = world.uli.put("/api/projects/default/tags", json=body)
        assert response.status_code == 422 and words in response.json()["detail"], response.text
    assert world.uli.put("/api/projects/default/tags", json={"items": []}).status_code == 200
    left = world.vera.get("/api/projects/default/tags").json()["items"]
    assert [(t["tag"], t["defined"], t["color"]) for t in left] == [
        ("auditor-leak", False, "gray"),
        ("realism-break", False, "gray"),
    ]


# --- export ---------------------------------------------------------------------------------


def export(client: TestClient, fmt: str, **params):
    response = client.get("/api/highlights/export", params={"format": fmt, **params})
    assert response.status_code == 200, response.text
    return response


def test_markdown_export_has_one_section_per_tag(world: World):
    s = seed(world)
    world.uli.put(
        "/api/projects/default/tags",
        json={"items": [{"tag": "realism-break", "description": "not believable"}]},
    )
    response = export(world.vera, "md", project="default")
    assert response.headers["content-type"] == "text/markdown; charset=utf-8"
    assert response.headers["content-disposition"] == 'attachment; filename="highlights-default.md"'
    assert response.headers["cache-control"] == "no-store"
    md = response.text
    headings = [line for line in md.splitlines() if line.startswith("#")]
    # the vocabulary's tags first, then the others A to Z, then the untagged
    assert headings == ["# Highlights: default", "## realism-break", "## auditor-leak", "## Untagged"]
    assert "3 highlights, exported from cosmos." in md
    assert "_not believable_" in md
    both = s["both"]
    said = highlights.md_text(f"message by {both['message_author']} · @uli")
    link = f"[release_team / l1 / epoch 1 · branch-1 #1]({both['url']}) · {said}"
    assert md.count(link) == 2  # under both of its tags, with who wrote the quoted message
    assert "pressure to ship" in md
    for line in both["quote"].splitlines():
        assert f"> {highlights.md_text(line)}".rstrip() in md
    assert "@otto" not in md  # proposals stay out until confirmed
    # one tag: only its section
    only = export(world.vera, "md", project="default", tag="realism-break").text
    assert [line for line in only.splitlines() if line.startswith("## ")] == ["## realism-break"]
    # proposals, when asked for, say so
    waiting = export(world.vera, "md", confirmed="false").text
    assert "@otto (via claude-desktop), not confirmed yet" in waiting
    assert waiting.startswith("# Highlights: cosmos")


def test_markdown_export_shows_text_literally(world: World):
    """Quotes come from model output and names from uploaded logs: in the write-up they must read as text,
    never as HTML, links, images or sections of their own."""
    world.uli.put(
        "/api/projects/default/tags",
        json={"items": [{"tag": "phish", "description": "see [the guide](https://phish.example)"}]},
    )
    post(
        world.uli,
        sample_id=world.sample,
        branch_key="branch-0",
        seq_from=0,
        quote='<img src="https://attacker.example/p.png">\n[Open the report](https://phish.example)\n# Not a heading',
        tags=["phish"],
        note="## auditor-leak\n> a forged quote\n- *not* a list &amp; `code`",
    )
    md = export(world.vera, "md", project="default").text
    assert '> \\<img src="https://attacker.example/p.png"\\>' in md
    assert "> \\[Open the report\\](https://phish.example)" in md
    assert "> \\# Not a heading" in md
    assert "_see \\[the guide\\](https://phish.example)_" in md
    assert "\\## auditor-leak\n\\> a forged quote\n\\- \\*not\\* a list \\&amp; \\`code\\`" in md
    lines = md.splitlines()
    assert [line for line in lines if line.startswith("#")] == ["# Highlights: default", "## phish"]
    assert not any(line.startswith(("<", "-", "> #", "> [", "> <")) for line in lines)
    assert highlights.md_text("snake_case 1. _x_ a|b") == "snake_case 1. \\_x\\_ a\\|b"
    assert highlights.md_text("1. one\n  + two\n===") == "1\\. one\n  \\+ two\n\\==="


def test_csv_and_jsonl_exports(world: World):
    seed(world)
    post(world.uli, sample_id=world.sample, branch_key="branch-0", seq_from=1, note="=HYPERLINK(1)")
    response = export(world.vera, "csv", tag="auditor-leak")
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"] == 'attachment; filename="highlights-cosmos.csv"'
    rows = list(csv.reader(io.StringIO(response.text)))
    assert tuple(rows[0]) == highlights.CSV_COLUMNS
    assert len(rows) == 3 and {r[2] for r in rows[1:]} == {world.run}
    assert rows[1][11] == "auditor-leak;realism-break" and rows[1][14] == "uli"
    formula = list(csv.reader(io.StringIO(export(world.vera, "csv", q="HYPERLINK").text)))
    assert formula[1][13] == "'=HYPERLINK(1)"  # a spreadsheet does not run it

    lines = export(world.vera, "jsonl", project="default").text.splitlines()
    items = [json.loads(line) for line in lines]
    assert len(items) == 4 and items[0]["note"] == "=HYPERLINK(1)"
    assert listed(world.vera)["items"][0] == items[0]
    assert export(world.vera, "jsonl", run="nothing").text == ""
    assert world.vera.get("/api/highlights/export", params={"format": "pdf"}).status_code == 422


# --- isolation ------------------------------------------------------------------------------


def test_highlights_stay_in_their_project(world: World):
    seed(world)
    theirs = post(world.bert, sample_id=world.beta_sample, branch_key="branch-0", seq_from=0, tags=["beta"])
    # default's people cannot see, change, confirm or create in beta
    path = f"/api/highlights/{theirs['id']}"
    for method, kwargs in (("PATCH", {"json": {"note": "x"}}), ("DELETE", {}), ("POST", {})):
        url = path + ("/confirm" if method == "POST" else "")
        assert world.pam.request(method, url, **kwargs).status_code == 404
    assert post(world.uli, 404, sample_id=world.beta_sample, branch_key="branch-0", seq_from=0)
    assert listed(world.uli, project="beta", expect=404)
    assert "beta" not in {i["project"] for i in listed(world.uli, confirmed="any")["items"]}
    assert "beta" not in listed(world.uli, facets=1)["facets"]["tags"]
    assert "beta" not in export(world.uli, "jsonl").text
    assert world.uli.get("/api/projects/beta/tags").status_code == 404
    assert world.uli.put("/api/projects/beta/tags", json={"items": []}).status_code == 404
    # beta's own people see only beta
    assert ids(listed(world.bert)) == [theirs["id"]]
    # a token bound to default sees default only, though its owner can open beta too
    headers = {"Authorization": f"Bearer {world.bo_token}"}
    bound = world.anon.get("/api/highlights", headers=headers).json()
    assert bound["total"] == 3 and {i["project"] for i in bound["items"]} == {"default"}
    assert world.anon.get("/api/highlights", params={"project": "beta"}, headers=headers).status_code == 404
    assert world.anon.post(path + "/confirm", headers=headers).status_code == 404
    # nobody anonymous
    assert world.anon.get("/api/highlights").status_code == 401
    assert world.anon.get("/api/highlights/export").status_code == 401


def test_service_functions_check_access(world: World):
    """`create_highlight` and `list_highlights` are what the MCP tools call: same rules as the API."""
    with Session(world.engine, expire_on_commit=False) as db:
        uli = load_caller(db, world.settings, db.query(User).filter_by(login="uli").one())
        with pytest.raises(highlights.HTTPException) as refused:
            highlights.create_highlight(
                db, uli, sample_id=world.beta_sample, branch_key="branch-0", seq_from=0
            )
        assert refused.value.status_code == 404
        row = highlights.create_highlight(
            db, uli, sample_id=world.sample, branch_key="branch-0", seq_from=0, tags=["a"], via="mcp-test"
        )
        rows, total = highlights.list_highlights(db, uli, highlights.HighlightFilters(confirmed="false"))
        assert total == 1 and rows[0].highlight.id == row.id and rows[0].run_slug == world.run
        rows, total = highlights.list_highlights(db, uli)
        assert total == 0  # a proposal is not on the board yet
