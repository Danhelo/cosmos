"""An agent's steps, stop and ask again (spec 15 §4.3, §4.8 to §4.10): steps a runner posts, the reads cosmos
records from an agent's MCP calls, the trace's totals, stopping a mention (and the runner hearing of it), asking
again, and what the Agents page and mention rows say of an agent at work.

The world is test_agents.py's team (a bare run in two projects) for the inbox paths, and test_hosted.py's
parsed rollback run for the tools that read samples and messages.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import anyio
import httpx
import pytest
from conftest import bearer, project_id, start_blind, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from test_agents import Team, _events, _result, bare_run
from test_home import add_audit, add_study
from test_hosted import KEY, Provider, anthropic, text, use

from cosmos.agents import hosted, inbox, service, steps
from cosmos.api import agents as agents_api
from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.models import (
    Agent,
    AgentProgress,
    AgentStep,
    AgentUsage,
    Ask,
    Comment,
    Job,
    LiveEvent,
    LiveStream,
    Mention,
    User,
)
from cosmos.oauth import COMMENT, READ
from cosmos.ratelimit import RateLimiter
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SECRET = "sk-ant-api03-" + "Zq7" * 15


@pytest.fixture
def team(
    app: FastAPI, settings: Settings, db: Session, new_client: Callable[..., TestClient]
) -> Iterator[Team]:
    admin = new_client("ada", "admin")
    assert admin.post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    team = Team(
        app=app,
        settings=settings,
        db=db,
        uli=new_client("uli", "uploader"),
        vera=new_client("vera", "viewer"),
        pat=new_client("pat", "admin", "default"),
        bob=new_client("bob", "uploader", "beta"),
        run=bare_run(db, "run-a"),
        beta_run=bare_run(db, "run-b", "beta"),
        clients=[],
    )
    yield team
    for client in team.clients:
        client.close()


@pytest.fixture(autouse=True)
def fast_steps(monkeypatch: pytest.MonkeyPatch) -> None:
    """No rate limit on steps unless a test sets one."""
    monkeypatch.setattr(steps, "RATE", RateLimiter(0, 1.0))


def woken(team: Team, handle: str = "runner", body: str | None = None) -> tuple[TestClient, int]:
    """A bridge agent, mentioned by vera and handed the mention (delivered): its client and the mention."""
    _, token = team.make_agent(handle)
    assert token is not None
    mention_id = team.comment(team.vera, body or f"@{handle} what happened?")["mention_states"][0]["id"]
    agent = team.agent_client(token)
    assert [i["id"] for i in agent.get("/api/agent/inbox").json()["items"]] == [mention_id]
    return agent, mention_id


def step(key: str, kind: str = "think", label: str = "Model call", status: str = "running", **tokens: int):
    return {"key": key, "kind": kind, "label": label, "status": status, **tokens}


def post_steps(agent: TestClient, mention_id: int, *posted: dict[str, Any]) -> httpx.Response:
    return agent.post(f"/api/agent/mentions/{mention_id}/steps", json={"steps": list(posted)})


def rows(team: Team, mention_id: int) -> list[AgentStep]:
    team.db.expire_all()
    return list(
        team.db.scalars(select(AgentStep).where(AgentStep.mention_id == mention_id).order_by(AgentStep.idx))
    )


def thread(team: Team) -> list[dict[str, Any]]:
    return team.vera.get("/api/comments", params={"run": team.run}).json()["items"]


# --- steps a runner posts -------------------------------------------------------------------


def test_steps_append_update_by_key_and_retry_safely(team: Team):
    agent, mention_id = woken(team)
    first = post_steps(agent, mention_id, step("call-1"), step("t1", "tool", "  Run   tests ", "done"))
    assert first.status_code == 200, first.text
    state = first.json()["mention"]
    assert state["status"] == "working" and state["steps"] == 2
    assert state["step"]["key"] == "call-1" and state["step"]["status"] == "running"  # the running one
    assert [(s.idx, s.key, s.kind, s.source, s.label, s.status) for s in rows(team, mention_id)] == [
        (1, "call-1", "think", "runner", "Model call", "running"),
        (2, "t1", "tool", "runner", "Run tests", "done"),
    ]
    finished = rows(team, mention_id)[1].finished_at
    assert finished is not None and rows(team, mention_id)[0].finished_at is None
    # the same request again changes nothing
    again = post_steps(agent, mention_id, step("call-1"), step("t1", "tool", "Run tests", "done"))
    assert again.status_code == 200
    assert [(s.idx, s.status) for s in rows(team, mention_id)] == [(1, "running"), (2, "done")]
    assert rows(team, mention_id)[1].finished_at == finished
    # a key updates its step: status, tokens, finished_at
    done = post_steps(agent, mention_id, step("call-1", status="done", input_tokens=1200, output_tokens=80))
    assert done.json()["mention"]["steps"] == 2
    call = rows(team, mention_id)[0]
    assert (call.status, call.input_tokens, call.output_tokens) == ("done", 1200, 80)
    assert call.finished_at is not None
    post_steps(agent, mention_id, step("call-2", status="done", input_tokens=300, output_tokens=20))
    # people read them in order
    trace = team.vera.get(f"/api/mentions/{mention_id}/steps")
    assert trace.status_code == 200, trace.text
    assert [s["key"] for s in trace.json()["items"]] == ["call-1", "t1", "call-2"]
    assert trace.json()["mention"]["status"] == "working"
    # a reply without usage: the totals are the steps' sum, and the day's use counts no tokens
    reply = agent.post(f"/api/agent/mentions/{mention_id}/reply", json={"body": "Done."})
    assert reply.status_code == 201, reply.text
    row = team.mention(mention_id)
    assert (row.status, row.input_tokens, row.output_tokens) == ("answered", 1500, 100)
    assert row.finished_at is not None
    usage = team.uli.get("/api/projects/default/agents/runner").json()["usage_today"]
    assert usage == {"replies": 1, "input_tokens": 0, "output_tokens": 0}
    answer = thread(team)[-1]
    assert answer["turn"]["mention_id"] == mention_id
    assert answer["turn"]["steps"] == 3 and answer["turn"]["input_tokens"] == 1500
    assert thread(team)[0]["turn"] is None


def test_step_limits(team: Team, monkeypatch: pytest.MonkeyPatch):
    agent, mention_id = woken(team)
    too_many = post_steps(agent, mention_id, *[step(f"s{i}", "note", "x", "done") for i in range(21)])
    assert too_many.status_code == 422
    assert post_steps(agent, mention_id, step("long", "note", "x" * 201, "done")).status_code == 422
    assert post_steps(agent, mention_id, step("blank", "note", "   ", "done")).status_code == 422
    assert post_steps(agent, mention_id, step("bad key!", "note", "x", "done")).status_code == 422
    assert post_steps(agent, mention_id, step("read", "read", "x", "done")).status_code == 422  # cosmos's
    taken = post_steps(agent, mention_id, step("cosmos-1", "note", "x", "done"))  # cosmos's own keys
    assert taken.status_code == 422 and "cosmos's own" in taken.json()["detail"]
    huge = post_steps(agent, mention_id, step("big", input_tokens=10_000_001))
    assert huge.status_code == 422
    for batch in range(10):
        posted = [step(f"s{batch}-{i}", "note", "x", "done") for i in range(20)]
        assert post_steps(agent, mention_id, *posted).status_code == 200
    over = post_steps(agent, mention_id, step("one-more", "note", "x", "done"))
    assert over.status_code == 422 and "200 steps" in over.json()["detail"]
    assert post_steps(agent, mention_id, step("s0-0", "note", "y", "done")).status_code == 200  # an update
    assert len(rows(team, mention_id)) == 200
    # at most 5 requests a second for one mention
    monkeypatch.setattr(steps, "RATE", RateLimiter(5, 1.0, clock=lambda: 0.0))  # no refill
    codes = [post_steps(agent, mention_id, step("s0-0", "note", "x", "done")).status_code for _ in range(6)]
    assert codes == [200] * 5 + [429]


def test_a_label_that_looks_like_a_secret_refuses_the_request(team: Team):
    agent, mention_id = woken(team)
    refused = post_steps(agent, mention_id, step("ok", "note", "fine", "done"), step("k1", "tool", SECRET))
    assert refused.status_code == 422
    detail = refused.json()["detail"]
    assert "step k1" in detail and "pattern" in detail and SECRET not in detail
    assert rows(team, mention_id) == []


def test_a_long_line_is_scanned_whole_before_it_is_cut(team: Team, settings: Settings):
    """A secret that the cut would shorten by a character reads as no secret afterwards, and all but that
    character of it would be stored and shown."""
    agent, mention_id = woken(team)
    token = "coa_" + "a1b2c3d4e5" * 4
    line = "x" * (inbox.MAX_PROGRESS - len(token)) + " " + token  # cut one character short of the token
    refused = agent.post(f"/api/agent/mentions/{mention_id}/progress", json={"text": line})
    assert refused.status_code == 422 and "pattern coa_" in refused.json()["detail"]
    assert rows(team, mention_id) == [] and team.db.scalar(select(AgentProgress)) is None
    query = "z" * (steps.MAX_QUERY - len(token)) + " " + token
    assert steps.target_of(settings, "search", {"q": query}, {"items": []}) == {
        "type": "search",
        "id": "search",
        "label": "search",
    }
    note = "y" * (inbox.MAX_NOTE - len(token)) + " " + token
    refused = agent.post(f"/api/agent/mentions/{mention_id}/fail", json={"note": note})
    assert refused.status_code == 422 and "pattern coa_" in refused.json()["detail"]
    assert team.mention(mention_id).status == "delivered" and team.mention(mention_id).note is None


def test_another_agent_cannot_use_up_a_mentions_step_rate(team: Team, monkeypatch: pytest.MonkeyPatch):
    agent, mention_id = woken(team)
    _, token = team.make_agent("other")
    assert token is not None
    other = team.agent_client(token)
    monkeypatch.setattr(steps, "RATE", RateLimiter(5, 1.0, clock=lambda: 0.0))  # no refill
    codes = [post_steps(other, mention_id, step("s", "note", "x", "done")).status_code for _ in range(8)]
    assert codes == [404] * 8  # not its mention, however often it asks
    assert post_steps(agent, mention_id, step("call-1")).status_code == 200
    assert steps.RATE._buckets.keys() == {mention_id}


def test_a_mention_id_no_row_can_have_is_not_found(team: Team):
    agent, _ = woken(team)
    for mention_id in (2**31, 10**30):
        assert post_steps(agent, mention_id, step("call-1")).status_code == 404
        gone = agent.post(f"/api/agent/mentions/{mention_id}/progress", json={"text": "Reading"})
        assert gone.status_code == 404


def test_a_finished_or_stopped_mention_is_409_with_its_status(team: Team):
    agent, mention_id = woken(team)
    assert agent.post(f"/api/agent/mentions/{mention_id}/ack", json={"note": "not for me"}).status_code == 200
    closed = post_steps(agent, mention_id, step("late"))
    assert closed.status_code == 409
    assert closed.json() == {"detail": "the mention is acked already", "status": "acked"}
    mention_id = team.comment(team.vera, "@runner again")["mention_states"][0]["id"]
    post_steps(agent, mention_id, step("call-1"))
    assert team.vera.post(f"/api/mentions/{mention_id}/stop").status_code == 200
    for path, body in (
        ("progress", {"text": "still here"}),
        ("reply", {"body": "late answer"}),
        ("steps", {"steps": [step("call-1", status="done")]}),
        ("fail", {"note": "gave up"}),
    ):
        response = agent.post(f"/api/agent/mentions/{mention_id}/{path}", json=body)
        assert response.status_code == 409, path
        assert response.json()["status"] == "stopped"
    assert [s.status for s in rows(team, mention_id)] == ["stopped"]


def test_progress_still_writes_its_line_and_a_note_step(team: Team):
    agent, mention_id = woken(team)
    for line in ("Waking Claude Code", "Waking Claude Code", "Reading the run"):
        assert (
            agent.post(f"/api/agent/mentions/{mention_id}/progress", json={"text": line}).status_code == 200
        )
    assert [(s.kind, s.label) for s in rows(team, mention_id)] == [
        ("note", "Waking Claude Code"),
        ("note", "Reading the run"),
    ]
    progress = team.db.get(AgentProgress, mention_id)
    assert progress is not None and progress.text == "Reading the run"


def test_reply_usage_is_the_turns_tokens_and_the_days_use(team: Team):
    agent, mention_id = woken(team)
    post_steps(agent, mention_id, step("call-1", status="done", input_tokens=10, output_tokens=1))
    body = {"body": "Answer.", "usage": {"input_tokens": 5000, "output_tokens": 400}, "via": "Claude Code"}
    assert agent.post(f"/api/agent/mentions/{mention_id}/reply", json=body).status_code == 201
    row = team.mention(mention_id)
    assert (row.input_tokens, row.output_tokens) == (5000, 400)
    listed = team.uli.get("/api/projects/default/agents/runner").json()
    assert listed["usage_today"] == {"replies": 1, "input_tokens": 5000, "output_tokens": 400}
    assert listed["via"] == "Claude Code"
    assert listed["last_answer"]["comment_id"] == row.answered_comment_id
    assert listed["last_answer"]["thread"]["label"] == f"run {team.run}"


def test_whoami_lists_the_features(team: Team):
    agent, _ = woken(team)
    assert agent.get("/api/agent/me").json()["features"] == ["steps", "stop", "asks"]


# --- stop -----------------------------------------------------------------------------------


def test_who_may_stop_and_what_stopping_does(team: Team, new_client: Callable[..., TestClient]):
    agent, mention_id = woken(team)
    post_steps(agent, mention_id, step("call-1"), step("t1", "tool", "Run tests", "done"))
    wes = new_client("wes", "viewer")
    assert wes.post(f"/api/mentions/{mention_id}/stop").status_code == 403  # not theirs
    assert team.bob.post(f"/api/mentions/{mention_id}/stop").status_code == 404  # another project
    states = {s["id"]: s for s in thread(team)[0]["mention_states"]}
    assert states[mention_id]["can_stop"] is True and states[mention_id]["can_again"] is False
    seen_by_wes = wes.get("/api/comments", params={"run": team.run}).json()["items"][0]["mention_states"][0]
    assert seen_by_wes["can_stop"] is False
    stopped = team.vera.post(f"/api/mentions/{mention_id}/stop")
    assert stopped.status_code == 200, stopped.text
    body = stopped.json()
    assert body["status"] == "stopped" and body["stopped_by"] == {"login": "vera"}
    assert body["note"] == "stopped by vera" and body["finished_at"] is not None
    assert body["can_stop"] is False and body["can_again"] is True
    assert [s.status for s in rows(team, mention_id)] == ["stopped", "done"]
    assert team.vera.post(f"/api/mentions/{mention_id}/stop").status_code == 409
    # the owner and a project admin may stop too
    for who in (team.uli, team.pat):
        other = team.comment(team.vera, "@runner once more")["mention_states"][0]["id"]
        assert who.post(f"/api/mentions/{other}/stop").status_code == 200
    # the mention's stream has its status; the project's says the agent moved
    team.db.expire_all()
    stream = team.db.scalar(
        select(LiveStream).where(LiveStream.kind == "mention", LiveStream.key == str(mention_id))
    )
    assert stream is not None
    events = [e.data for e in team.db.scalars(select(LiveEvent).where(LiveEvent.stream_id == stream.id))]
    assert any(e["type"] == "step" for e in events) and events[-1]["type"] == "status"
    assert events[-1]["status"] == "stopped" and events[-1]["stopped_by"] == {"login": "vera"}


def test_a_stop_reaches_the_runners_event_stream_once(team: Team, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(agents_api, "POLL_SECONDS", 0.05)
    monkeypatch.setattr(agents_api, "STREAM_SECONDS", 0.4)
    agent, mention_id = woken(team)
    waiting = team.comment(team.vera, "@runner and this?")["mention_states"][0]["id"]
    assert team.vera.post(f"/api/mentions/{mention_id}/stop").status_code == 200
    text = agent.get("/api/agent/events").text
    events = _events(text)
    assert [(kind, data) for kind, data, _ in events if kind == "stop"] == [
        ("stop", {"mention_id": mention_id, "by": "vera"})
    ]
    assert [(kind, event_id) for kind, _, event_id in events if kind in ("stop", "mention")] == [
        ("mention", str(waiting)),
        ("stop", None),
    ]
    # a reconnect within ten minutes hears of it again, once; an older stop is not sent
    assert len([1 for kind, _, _ in _events(agent.get("/api/agent/events").text) if kind == "stop"]) == 1
    team.db.execute(
        update(Mention)
        .where(Mention.id == mention_id)
        .values(finished_at=service.utcnow() - timedelta(minutes=11))
    )
    team.db.commit()
    assert all(kind != "stop" for kind, _, _ in _events(agent.get("/api/agent/events").text))


# --- ask again ------------------------------------------------------------------------------


def test_ask_again(team: Team, new_client: Callable[..., TestClient]):
    agent, mention_id = woken(team)
    assert team.vera.post(f"/api/mentions/{mention_id}/again").status_code == 409  # still open
    assert agent.post(f"/api/agent/mentions/{mention_id}/fail", json={"note": "no access"}).status_code == 200
    assert team.bob.post(f"/api/mentions/{mention_id}/again").status_code == 404
    wes = new_client("wes", "viewer")  # any member who may comment
    again = wes.post(f"/api/mentions/{mention_id}/again")
    assert again.status_code == 201, again.text
    body = again.json()
    assert body["again_of"] == mention_id and body["status"] == "pending" and body["id"] != mention_id
    assert wes.post(f"/api/mentions/{mention_id}/again").status_code == 409  # the new one is open
    states = thread(team)[0]["mention_states"]
    assert [(s["id"], s["status"]) for s in states] == [(mention_id, "failed"), (body["id"], "pending")]
    # the new one is in the inbox as a new mention
    assert [i["id"] for i in agent.get("/api/agent/inbox").json()["items"]] == [body["id"]]
    assert agent.post(f"/api/agent/mentions/{body['id']}/ack", json={}).status_code == 200
    # the loop guards apply: over its open-mention limit the new mention expires with the note
    assert (
        team.uli.patch(
            "/api/projects/default/agents/runner", json={"settings": {"max_pending": 1}}
        ).status_code
        == 200
    )
    team.comment(team.vera, "@runner hold this")
    guarded = team.vera.post(f"/api/mentions/{body['id']}/again").json()
    assert guarded["status"] == "expired" and "open mentions" in guarded["note"]
    # a switched-off agent cannot be asked again
    assert team.uli.patch("/api/projects/default/agents/runner", json={"disabled": True}).status_code == 200
    assert team.vera.post(f"/api/mentions/{guarded['id']}/again").status_code == 422


def test_asking_a_hosted_agent_again_queues_its_job(team: Team):
    team.make_agent("hoster", runner="hosted")
    mention_id = team.comment(team.vera, "@hoster look")["mention_states"][0]["id"]
    team.db.execute(update(Mention).where(Mention.id == mention_id).values(status="failed"))
    team.db.commit()
    again = team.vera.post(f"/api/mentions/{mention_id}/again").json()
    team.db.expire_all()
    queued = [j.mention_id for j in team.db.scalars(select(Job).where(Job.kind == "agent_reply"))]
    assert queued == [mention_id, again["id"]]


# --- the Agents page and mention rows -------------------------------------------------------


def test_activity_now_and_last_answer(team: Team):
    team.make_agent("hoster", runner="hosted")
    agents = {a["handle"]: a for a in team.vera.get("/api/projects/default/agents").json()["items"]}
    assert agents["hoster"]["activity"] == "needs_key" and agents["hoster"]["now"] is None
    agent, mention_id = woken(team)
    post_steps(agent, mention_id, step("t1", "tool", "Run tests"))
    agents = {a["handle"]: a for a in team.vera.get("/api/projects/default/agents").json()["items"]}
    runner = agents["runner"]
    assert runner["activity"] == "working"
    assert runner["now"]["mention_id"] == mention_id and runner["now"]["private"] is False
    assert runner["now"]["thread"]["target_type"] == "run" and runner["now"]["thread"]["label"] == "run run-a"
    assert runner["now"]["step"]["label"] == "Run tests"
    assert runner["last_answer"] is None
    shell = {
        a["handle"]: a["activity"] for a in team.vera.get("/api/projects/default/shell").json()["agents"]
    }
    assert shell == {"hoster": "needs_key", "runner": "working"}
    # an old delivery with nothing since is not work
    old = service.utcnow() - timedelta(minutes=6)
    team.db.execute(update(Mention).where(Mention.id == mention_id).values(delivered_at=old))
    team.db.execute(update(AgentStep).where(AgentStep.mention_id == mention_id).values(started_at=old))
    team.db.execute(update(Agent).where(Agent.handle == "runner").values(last_seen_at=old))
    team.db.commit()
    runner = team.vera.get("/api/projects/default/agents/runner").json()
    assert runner["activity"] == "away" and runner["now"] is None
    team.db.execute(update(Agent).where(Agent.handle == "runner").values(last_seen_at=service.utcnow()))
    team.db.commit()
    assert team.vera.get("/api/projects/default/agents/runner").json()["activity"] == "ready"
    assert team.uli.patch("/api/projects/default/agents/runner", json={"disabled": True}).status_code == 200
    assert team.vera.get("/api/projects/default/agents/runner").json()["activity"] == "off"


def private_question(team: Team) -> tuple[Ask, Mention, str]:
    """vera's private question to a bridge agent of uli's, at work on it: the ask, its mention and the
    agent's token."""
    _, token = team.make_agent("runner")
    assert token is not None
    vera = team.db.scalar(select(User).where(User.login == "vera"))
    runner = team.db.scalar(select(Agent).where(Agent.handle == "runner"))
    assert vera is not None and runner is not None
    ask = Ask(
        project_id=project_id(team.db),
        user_id=vera.id,
        agent_id=runner.id,
        context_type="project",
        context_id="default",
        context_url="/p/default",
    )
    team.db.add(ask)
    team.db.flush()
    comment = Comment(
        project_id=ask.project_id,
        author_id=vera.id,
        target_type="ask",
        target_id=str(ask.id),
        ask_id=ask.id,
        body="@runner is this run fine?",
    )
    team.db.add(comment)
    team.db.flush()
    mention = Mention(
        project_id=ask.project_id,
        comment_id=comment.id,
        agent_id=runner.id,
        depth=0,
        status="working",
        delivered_at=service.utcnow(),
    )
    team.db.add(mention)
    team.db.commit()
    return ask, mention, token


def test_now_shows_a_private_question_to_its_asker_only(team: Team):
    ask, mention, _ = private_question(team)
    for who, mine in ((team.vera, True), (team.uli, False), (team.pat, False)):
        now = who.get("/api/projects/default/agents/runner").json()["now"]
        assert now["mention_id"] == mention.id and now["private"] is True
        if mine:
            assert now["thread"] == {
                "target_type": "ask",
                "target_id": str(ask.id),
                "url": f"http://testserver/p/default?panel=ask&ask={ask.id}",
                "label": "a private question",
            }
        else:
            assert now["thread"] is None and now["step"] is None
        (row,) = who.get("/api/projects/default/mentions").json()["items"]
        assert row["private"] is True
        assert (row["comment"]["body"] is None, row["comment"]["author"] is None) == (not mine, not mine)
        assert who.get(f"/api/mentions/{mention.id}/steps").status_code == (200 if mine else 404)


def test_now_shows_nothing_of_a_private_question_held_from_its_asker(team: Team):
    """An ask about a study its asker started reviewing blind after asking (spec 15 §4.12)."""
    study = add_study(team.db, "drift")
    add_audit(team.db, study, claims=2)
    ask, mention, token = private_question(team)
    ask.context_type, ask.context_id, ask.context_url = "study", study.slug, f"/studies/{study.slug}"
    team.db.commit()
    post_steps(team.agent_client(token), mention.id, step("t1", "tool", "Read the verdicts"))
    now = team.vera.get("/api/projects/default/agents/runner").json()["now"]
    assert now["thread"]["target_id"] == str(ask.id) and now["step"]["label"] == "Read the verdicts"
    start_blind(team.vera, study.slug)
    now = team.vera.get("/api/projects/default/agents/runner").json()["now"]
    assert now["mention_id"] == mention.id and now["private"] is True
    assert now["thread"] is None and now["step"] is None
    assert team.vera.get(f"/api/mentions/{mention.id}/steps").status_code == 404
    assert team.vera.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    assert team.vera.get("/api/projects/default/agents/runner").json()["now"]["step"] is not None


def test_a_mention_row_links_a_private_question_to_its_asker_only(team: Team):
    ask, _, _ = private_question(team)
    url = f"http://testserver/p/default?panel=ask&ask={ask.id}"
    for who, mine in ((team.vera, True), (team.uli, False), (team.pat, False)):
        (row,) = who.get("/api/projects/default/mentions").json()["items"]
        if mine:
            assert row["thread"] == {"target_type": "ask", "target_id": str(ask.id), "url": url}
        else:
            assert row["thread"] == {"target_type": "ask", "target_id": None, "url": None}


def test_a_veiled_thread_is_redacted_in_now_and_mention_rows(team: Team):
    study = add_study(team.db, "drift")
    add_audit(team.db, study, claims=2)
    _, token = team.make_agent("runner")
    start_blind(team.vera, study.slug)
    assert team.uli.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    mention_id = team.comment(team.uli, "@runner is the study right?", ("study", study.slug))[
        "mention_states"
    ][0]["id"]
    agent = team.agent_client(token)
    assert agent.get("/api/agent/inbox").status_code == 200
    post_steps(agent, mention_id, step("t1", "tool", "Run tests"))
    for who, hidden in ((team.uli, False), (team.vera, True)):
        now = who.get("/api/projects/default/agents/runner").json()["now"]
        assert now["mention_id"] == mention_id
        assert (now["thread"] is None, now["step"] is None) == (hidden, hidden)
        (row,) = who.get("/api/projects/default/mentions").json()["items"]
        assert row["hidden"] is hidden
        assert (row["comment"]["body"] is None, row["thread"]["url"] is None) == (hidden, hidden)
        assert row["steps"] == 1 and row["private"] is False
        trace = who.get(f"/api/mentions/{mention_id}/steps")
        assert trace.status_code == (404 if hidden else 200)
    assert agent.post(f"/api/agent/mentions/{mention_id}/reply", json={"body": "Yes."}).status_code == 201
    assert team.uli.get("/api/projects/default/agents/runner").json()["last_answer"] is not None
    assert team.vera.get("/api/projects/default/agents/runner").json()["last_answer"] is None


def test_mention_rows_keep_the_agents_words_on_a_private_question_to_its_asker(team: Team):
    _, mention, token = private_question(team)
    agent = team.agent_client(token)
    line = "Checking the leak vera asked about"
    assert agent.post(f"/api/agent/mentions/{mention.id}/progress", json={"text": line}).status_code == 200
    assert team.vera.post(f"/api/mentions/{mention.id}/stop").status_code == 200
    # the owner of the agent and a project admin see that there was a question: not the agent's words about
    # it, nor (in who stopped it) who asked
    for who, mine in ((team.vera, True), (team.uli, False), (team.pat, False)):
        (row,) = who.get("/api/projects/default/mentions").json()["items"]
        assert row["private"] is True and row["status"] == "stopped" and row["steps"] == 1
        assert row["progress"] == (line if mine else None)
        assert row["note"] == ("stopped by vera" if mine else None)
        assert row["stopped_by"] == ({"login": "vera"} if mine else None)
        assert "vera" not in str(row) or mine


def test_mention_rows_keep_the_agents_words_on_a_veiled_thread(team: Team):
    study = add_study(team.db, "drift")
    add_audit(team.db, study, claims=2)
    _, token = team.make_agent("runner")
    start_blind(team.vera, study.slug)
    assert team.uli.post(f"/api/studies/{study.slug}/reveal").status_code == 200
    mention_id = team.comment(team.uli, "@runner does claim 2 hold?", ("study", study.slug))[
        "mention_states"
    ][0]["id"]
    agent = team.agent_client(token)
    assert agent.get("/api/agent/inbox").status_code == 200
    line, note = "Claim 2 fails in sample 4", "claim 2 does not hold: the recount is 1 of 6"
    assert agent.post(f"/api/agent/mentions/{mention_id}/progress", json={"text": line}).status_code == 200
    assert agent.post(f"/api/agent/mentions/{mention_id}/ack", json={"note": note}).status_code == 200
    for who, hidden in ((team.uli, False), (team.vera, True)):
        (row,) = who.get("/api/projects/default/mentions").json()["items"]
        assert row["hidden"] is hidden and row["status"] == "acked"
        assert (row["progress"], row["note"]) == ((None, None) if hidden else (line, note))


# --- reads cosmos records -------------------------------------------------------------------


@pytest.fixture
def parsed(team: Team) -> tuple[str, int]:
    """The rollback run, parsed: its slug and the l1 sample (two branches)."""
    slug = upload(team.uli, FIXTURES / "rollback", {"sha": "a1b2c3d", "branch": "feature/x"})
    run_worker(team.settings, once=True)
    sample = next(
        s["id"] for s in team.uli.get(f"/api/runs/{slug}").json()["samples"] if s["condition"] == "l1"
    )
    return slug, sample


def _call(team: Team, mention_id: int, name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
    agent = team.db.get(Mention, mention_id).agent  # type: ignore[union-attr]
    ctx = registry.ToolContext(
        db=team.db,
        settings=team.settings,
        store=team.app.state.blob_store,
        caller=service.agent_caller(team.db, team.settings, agent),
        scopes=frozenset({READ, COMMENT}),
        agent_id=agent.id,
        mention_id=mention_id,
    )
    try:
        return registry.call_tool(ctx, name, arguments)
    except registry.ToolError:
        return None


def test_each_tool_call_is_a_step_with_its_target(team: Team, parsed: tuple[str, int]):
    slug, sample = parsed
    _, mention_id = woken(team)
    study = add_study(team.db, "drift")
    add_audit(team.db, study, claims=2)
    calls: list[tuple[str, dict[str, Any], tuple[str, str | None, str] | None]] = [
        ("get_run", {"run": slug}, ("run", slug, slug)),
        ("get_health", {"run": slug}, ("run", slug, slug)),
        ("get_results", {"run": slug}, ("run", slug, slug)),
        ("list_samples", {"run": slug}, ("run", slug, slug)),
        ("list_interventions", {"run": slug}, ("run", slug, slug)),
        ("get_sample", {"sample": sample}, ("sample", str(sample), f"sample {sample}")),
        ("get_branch_tree", {"sample": sample}, ("sample", str(sample), f"sample {sample}")),
        ("get_timeline", {"sample": sample}, ("sample", str(sample), f"sample {sample}")),
        (
            "get_message",
            {"sample": sample, "branch": "branch-0", "seq": 1},
            ("message", f"{sample}:branch-0:1", "#1"),
        ),
        ("get_branch_diff", {"sample": sample}, ("branch", f"{sample}:branch-0", "branch-0 and branch-1")),
        ("compare_samples", {"a": str(sample), "b": str(sample)}, ("sample", str(sample), None)),
        ("compare_runs", {"head": slug}, ("run", slug, slug)),
        ("search", {"q": "release"}, ("search", "release", "release")),
        ("list_comments", {"run": slug}, ("comments", f"run:{slug}", "comments")),
        ("get_study", {"study": study.slug}, ("study", study.slug, study.slug)),
        ("get_claim", {"study": study.slug, "idx": 1}, ("claim", f"{study.slug}:1", "claim 1")),
        ("list_highlights", {"run": slug}, ("highlights", f"run:{slug}", "highlights")),
        ("list_projects", {}, None),
    ]
    for name, arguments, _ in calls:
        _call(team, mention_id, name, arguments)
    recorded = rows(team, mention_id)
    assert [s.label for s in recorded] == [registry.TOOLS[name].title for name, _, _ in calls]
    for (name, _, expected), row in zip(calls, recorded, strict=True):
        assert row.kind == "read" and row.source == "cosmos", name
        if name == "get_results":
            assert row.status == "failed" and row.target is None  # this run has no measures
            continue
        assert row.status == "done", name
        if expected is None:
            assert row.target is None, name
            continue
        kind, ident, label = expected
        assert (row.target["type"], row.target["id"]) == (kind, ident), name
        if label is not None:
            assert row.target["label"] == label, name
    assert recorded[9].target["ids"] == [f"{sample}:branch-0", f"{sample}:branch-1"]
    assert team.mention(mention_id).reads == {
        "runs": 1,
        "samples": 1,
        "branches": 2,
        "messages": 1,
        "studies": 1,
        "claims": 1,
        "highlights": 1,
        "comments": 1,
        "searches": 1,
    }


def test_writes_and_failed_calls(team: Team, parsed: tuple[str, int]):
    slug, sample = parsed
    _, mention_id = woken(team)
    posted = _call(team, mention_id, "post_comment", {"target_type": "run", "target_id": slug, "body": "fyi"})
    assert posted is not None
    _call(team, mention_id, "add_highlight", {"sample": sample, "branch": "branch-0", "seq_from": 1})
    _call(team, mention_id, "tag", {"target": {"type": "run", "id": slug}, "tags": ["look"]})
    assert _call(team, mention_id, "get_run", {"run": "nope"}) is None
    recorded = rows(team, mention_id)
    assert [(s.kind, s.status) for s in recorded] == [
        ("write", "done"),
        ("write", "done"),
        ("write", "done"),
        ("read", "failed"),
    ]
    assert recorded[0].target["type"] == "run" and recorded[0].target["id"] == slug
    assert recorded[1].target["type"] == "highlights"
    assert recorded[3].label == "Get a run" and recorded[3].target is None
    assert team.mention(mention_id).reads == {}


def test_reads_count_distinct_messages_across_overlapping_pages(team: Team, parsed: tuple[str, int]):
    _, sample = parsed
    _, mention_id = woken(team)
    first = _call(team, mention_id, "get_messages", {"sample": sample, "branch": "branch-0", "limit": 3})
    second = _call(
        team, mention_id, "get_messages", {"sample": sample, "branch": "branch-0", "limit": 3, "from_seq": 2}
    )
    assert first is not None and second is not None
    seqs = {m["seq"] for m in first["items"]} | {m["seq"] for m in second["items"]}
    (page, _) = rows(team, mention_id)
    low, high = min(m["seq"] for m in first["items"]), max(m["seq"] for m in first["items"])
    assert page.target["type"] == "messages" and page.target["id"] == f"{sample}:branch-0:{low}-{high}"
    assert page.target["label"] == "branch-0" and page.target["count"] == len(first["items"])
    assert team.mention(mention_id).reads == {"messages": len(seqs)}


def _mcp(app: FastAPI, token: str, headers: dict[str, str], script: Callable[[ClientSession], Any]) -> Any:
    async def main() -> Any:
        async with (
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
                headers={**bearer(token), **headers},
                timeout=60,
            ) as client,
            streamable_http_client("http://testserver/mcp", http_client=client) as (read, write, _),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            return await script(session)

    return anyio.run(main)


def test_mcp_calls_count_towards_the_named_or_only_open_mention(team: Team):
    _, token = team.make_agent("runner")
    _, other_token = team.make_agent("other")
    assert token is not None and other_token is not None
    first = team.comment(team.vera, "@runner one")["mention_states"][0]["id"]
    theirs = team.comment(team.vera, "@other mine")["mention_states"][0]["id"]

    async def read_run(session: ClientSession) -> dict[str, Any]:
        return _result(await session.call_tool("get_run", {"run": team.run}))

    # pending only: no mention is being worked on
    _mcp(team.app, token, {}, read_run)
    assert rows(team, first) == []
    team.agent_client(token).get("/api/agent/inbox")
    team.agent_client(other_token).get("/api/agent/inbox")
    # one delivered mention: the calls are its steps; another agent's mention in the header is ignored
    _mcp(team.app, token, {"X-Cosmos-Mention": str(theirs)}, read_run)
    assert [(s.kind, s.label, s.target["id"]) for s in rows(team, first)] == [("read", "Get a run", team.run)]
    assert team.mention(first).status == "working"  # and its streams say so
    stream = team.db.scalar(
        select(LiveStream).where(LiveStream.kind == "mention", LiveStream.key == str(first))
    )
    assert stream is not None
    events = [e.data for e in team.db.scalars(select(LiveEvent).where(LiveEvent.stream_id == stream.id))]
    assert events[-1]["type"] == "status" and events[-1]["status"] == "working"
    assert rows(team, theirs) == []
    # two open mentions: only the one the header names
    second = team.comment(team.vera, "@runner two")["mention_states"][0]["id"]
    team.agent_client(token).get("/api/agent/inbox")
    _mcp(team.app, token, {}, read_run)
    assert len(rows(team, first)) == 1 and rows(team, second) == []
    _mcp(team.app, token, {"X-Cosmos-Mention": str(second)}, read_run)
    assert len(rows(team, second)) == 1

    # the agent's own tools are not steps
    async def progress(session: ClientSession) -> dict[str, Any]:
        return _result(await session.call_tool("progress", {"mention": second, "text": "Looking"}))

    _mcp(team.app, token, {"X-Cosmos-Mention": str(second)}, progress)
    assert [s.kind for s in rows(team, second)] == ["read", "note"]

    async def mcp_step(session: ClientSession) -> dict[str, Any]:
        return _result(
            await session.call_tool(
                "step",
                {"mention": second, "key": "c1", "kind": "think", "label": "Model call", "status": "done"},
            )
        )

    out = _mcp(team.app, token, {}, mcp_step)
    assert out["mention"]["steps"] == 3


# --- the hosted runner ----------------------------------------------------------------------


def hosted_agent(team: Team, handle: str = "triage") -> None:
    team.make_agent(handle, runner="hosted")
    body = {"provider": "anthropic", "model": "claude-sonnet-4-5", "api_key": KEY}
    assert team.uli.put(f"/api/projects/default/agents/{handle}/key", json=body).status_code == 200


def test_a_hosted_answer_is_model_call_steps_and_reads(team: Team, monkeypatch: pytest.MonkeyPatch):
    hosted_agent(team)
    fake = Provider(
        [
            anthropic(text("Let me look."), use("get_run", {"run": team.run}), tokens=(1000, 50)),
            anthropic(text("Clean."), tokens=(1500, 70)),
        ]
    )
    monkeypatch.setattr(service, "OUTBOUND_TRANSPORT", httpx.MockTransport(fake))
    monkeypatch.setattr(hosted, "RETRY_AFTER", (0.0, 0.0))
    mention_id = team.comment(team.vera, "@triage check")["mention_states"][0]["id"]
    assert run_worker(team.settings, once=True) == 1
    assert [(s.key, s.kind, s.label, s.status, s.input_tokens) for s in rows(team, mention_id)] == [
        ("call-1", "think", "Model call", "done", 1000),
        ("cosmos-2", "read", "Get a run", "done", None),
        ("call-2", "think", "Model call", "done", 1500),
    ]
    row = team.mention(mention_id)
    assert (row.status, row.input_tokens, row.output_tokens) == ("answered", 2500, 120)
    assert row.reads == {"runs": 1}
    agent = team.db.scalar(select(Agent).where(Agent.handle == "triage"))
    assert agent is not None
    usage = team.db.get(AgentUsage, (agent.id, service.today()))
    assert usage is not None and (usage.replies, usage.input_tokens, usage.output_tokens) == (1, 2500, 120)
    assert team.db.get(AgentProgress, mention_id) is None  # no progress lines any more


def test_a_hosted_answer_stops_between_calls(team: Team, monkeypatch: pytest.MonkeyPatch):
    hosted_agent(team)
    holder: dict[str, int] = {}

    def stop_then_answer(request: httpx.Request) -> httpx.Response:
        assert team.vera.post(f"/api/mentions/{holder['id']}/stop").status_code == 200
        body = anthropic(text("Looking."), use("get_run", {"run": team.run}), tokens=(800, 40))
        return httpx.Response(200, json=body)

    monkeypatch.setattr(service, "OUTBOUND_TRANSPORT", httpx.MockTransport(stop_then_answer))
    holder["id"] = mention_id = team.comment(team.vera, "@triage check")["mention_states"][0]["id"]
    run_worker(team.settings, once=True)
    row = team.mention(mention_id)
    assert row.status == "stopped" and row.answered_comment_id is None
    assert [(s.key, s.status) for s in rows(team, mention_id)] == [("call-1", "stopped")]
    agent = team.db.scalar(select(Agent).where(Agent.handle == "triage"))
    assert agent is not None
    usage = team.db.get(AgentUsage, (agent.id, service.today()))
    assert usage is not None and (usage.replies, usage.input_tokens) == (0, 800)  # the call still counts


def test_report_reads_and_page_writes(team: Team, parsed: tuple[str, int]):
    """The report tools are recorded as the other tools are: their reads with the run or the study they read,
    an agent's pages as writes."""
    slug, _ = parsed
    _, mention_id = woken(team)
    study = add_study(team.db, "drift")
    add_audit(team.db, study, claims=1)
    assert _call(team, mention_id, "list_reports", {"run": slug}) is not None
    assert _call(team, mention_id, "list_reports", {"study": study.slug}) is not None
    page = _call(team, mention_id, "add_page", {"run": slug, "title": "Notes", "body": "It holds."})
    assert page is not None
    assert _call(team, mention_id, "update_page", {"id": page["id"], "body": "It still holds."}) is not None
    recorded = rows(team, mention_id)
    assert [(s.kind, s.status) for s in recorded] == [
        ("read", "done"),
        ("read", "done"),
        ("write", "done"),
        ("write", "done"),
    ]
    assert (recorded[0].target["type"], recorded[0].target["id"]) == ("run", slug)
    assert (recorded[1].target["type"], recorded[1].target["id"]) == ("study", study.slug)
    for row in recorded[2:]:
        assert row.target == {"type": "page", "id": str(page["id"]), "label": "page", "url": page["url"]}
    assert team.mention(mention_id).reads == {"runs": 1, "studies": 1}

    # the documents' reads, from their results (the shapes `report_tools._doc_page` gives)
    settings = team.settings
    url = f"{settings.public_url}/runs/{slug}/reports/notes/findings.md"
    report = {"path": "notes/findings.md", "url": url, "blocks": []}
    assert steps.target_of(settings, "get_report", {"run": slug, "path": "notes/findings.md"}, report) == {
        "type": "run",
        "id": slug,
        "label": "findings.md",
        "url": url,
    }
    writeup = {"path": "writeup.md", "url": f"{settings.public_url}/studies/{study.slug}?tab=writeup"}
    assert steps.target_of(settings, "get_writeup", {"study": study.slug}, writeup) == {
        "type": "study",
        "id": study.slug,
        "label": "Write-up",
        "url": writeup["url"],
    }
