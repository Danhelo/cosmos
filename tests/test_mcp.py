"""`/mcp` (docs/specs/04-mcp-server.md), through the official SDK's client over the ASGI app: the 401 that starts
a client's OAuth flow, every tool on the fixtures within the size limit and its output schema, project isolation
through every tool, `post_comment`'s scope, secret scan and rate limit, paging cursors and the prompts.

Like test_isolation.py, the world (two projects with a parsed run each) is built once per module.
"""

from __future__ import annotations

import base64
import json
import secrets
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

import anyio
import httpx
import jsonschema
import pytest
from conftest import _truncate, dev_login, start_blind, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import McpError
from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session

from cosmos import oauth
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.health import refresh_run_health
from cosmos.mcp import registry, tools
from cosmos.mcp.server import INSTRUCTIONS
from cosmos.models import (
    ApiToken,
    Comment,
    Highlight,
    Message,
    OAuthClient,
    OAuthGrant,
    Run,
    Sample,
    Tag,
    User,
)
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
LONG = 60_000
WRITE_TOOLS = {"post_comment", "add_highlight", "tag", "untag", "add_page", "update_page"}
LOGGED_TOOLS = {"compare_cells"}
"""Not read-only (each call is logged as a check on the run), yet a read scope may call them."""
WRITE_HINTS = {  # (destructiveHint, idempotentHint): tagging twice changes nothing, untag removes
    "post_comment": (False, False),
    "add_highlight": (False, False),
    "tag": (False, True),
    "untag": (True, True),
    "add_page": (False, False),
    "update_page": (True, False),
    "compare_cells": (False, False),
}
"""The tools that need the cosmos:comment scope."""
ELSEWHERE = {"get_report", "get_writeup", "update_page"}
"""Report tools called on the l2-audit fixture with its write-up and images in test_mcp_reports.py: this world
uploads no Markdown or image file."""
T = TypeVar("T")


@dataclass
class World:
    app: FastAPI
    settings: Settings
    engine: Engine
    anna: TestClient  # uploader in A ("default") only
    a_run: str
    b_run: str
    a_sample: int
    b_sample: int
    long_seq: int  # a message of the A sample made LONG characters long
    inspect_run: str  # A: tests/fixtures/inspect (an eval set: task x model, no auditor)
    swarm_run: str  # A: tests/fixtures/swarm (inspect_swarm members, a ledger, a token limit)
    inspect_sample: int
    swarm_samples: list[int]
    timelines: dict[int, list[str]]  # timeline names of the inspect and swarm samples
    agents: dict[int, list[str]]  # agent names of the swarm samples
    first_seq: dict[int, int]  # the first message of branch-0 of the inspect and swarm samples
    anna_token: str  # full-scope API token
    bert_token: str  # full-scope API token, B only
    bo_token: str  # bo views A and B; this token is bound to A
    upload_token: str
    study: str  # the l2-audit fixture's study, in A
    b_study: str  # its audit run alone, in B
    a_audit: int  # a judge audit of the A run's outcome.uses
    b_audit: int  # one of the B run's
    b_page: int  # a page on the B run


@pytest.fixture(scope="module")
def world(pg_url: str, engine: Engine, tmp_path_factory: pytest.TempPathFactory) -> Iterator[World]:
    tmp = tmp_path_factory.mktemp("mcp")
    settings = Settings(
        database_url=pg_url,
        public_url="http://testserver",
        secret_key="mcp-secret",
        storage="disk",
        blob_dir=tmp / "blobs",
        dev_login=True,
        web_dist=tmp / "no-web-dist",
    )
    app = create_app(settings)
    clients = {name: TestClient(app) for name in ("anna", "bert", "bo", "ada")}
    dev_login(clients["ada"], "ada", "admin")
    assert clients["ada"].post("/api/projects", json={"slug": "beta", "name": "Beta"}).status_code == 201
    dev_login(clients["anna"], "anna", "uploader")
    dev_login(clients["bert"], "bert", "uploader", "beta")
    dev_login(clients["bo"], "bo", "viewer")
    dev_login(clients["bo"], "bo", "viewer", "beta")
    manifest = {"sha": SHA, "branch": "feature/rollback", "pr": 7, "message": "Add rollback"}
    a_run = upload(clients["anna"], FIXTURES / "rollback", manifest)
    b_run = upload(clients["bert"], FIXTURES / "rollback", manifest)
    upload(clients["anna"], FIXTURES / "mockrun", {"sha": SHA, "branch": "main", "pr": 8})
    inspect_run = upload(clients["anna"], FIXTURES / "inspect", {"sha": "1234abc", "pr": 41})
    swarm_run = upload(clients["anna"], next((FIXTURES / "swarm").glob("*.eval")), {"sha": "5678def"})
    assert run_worker(settings, once=True) == 5
    # an L2 study (spec 12): exp-2 first, then the audit run that lists it, then exp-1; and one in B
    l2 = FIXTURES / "l2-audit"
    exp2 = upload(clients["anna"], l2 / "exp-2")
    audit = json.loads((l2 / "audit" / "manifest.json").read_text())
    audit["study"]["runs"] = {"exp-2": exp2}
    upload(clients["anna"], l2 / "audit", audit)
    upload(clients["anna"], l2 / "exp-1")
    upload(clients["bert"], l2 / "audit")
    assert run_worker(settings, once=True) == 4
    study = clients["anna"].get("/api/projects/default/studies").json()["items"][0]["slug"]
    b_study = clients["bert"].get("/api/projects/beta/studies").json()["items"][0]["slug"]
    b_page = clients["bert"].post("/api/pages", json={"run": b_run, "title": "B notes", "body": "text"})
    assert b_page.status_code == 201, b_page.text

    def l1(client: TestClient, slug: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == "l1")

    a_sample, b_sample = l1(clients["anna"], a_run), l1(clients["bert"], b_run)

    def sample_ids(slug: str) -> list[int]:
        return [s["id"] for s in clients["anna"].get(f"/api/runs/{slug}").json()["samples"]]

    inspect_sample, swarm_samples = sample_ids(inspect_run)[0], sample_ids(swarm_run)
    details = {i: clients["anna"].get(f"/api/samples/{i}").json() for i in [inspect_sample, *swarm_samples]}
    timelines = {i: [t["name"] for t in d["timelines"]] for i, d in details.items()}
    agents = {i: [a["name"] for a in details[i]["agents"]] for i in swarm_samples}
    assert all(agents.values()) and any(timelines.values())
    clients["bert"].post(
        "/api/comments", json={"target_type": "sample", "target_id": str(b_sample), "body": "beta only"}
    )
    clients["anna"].post(
        "/api/comments", json={"target_type": "run", "target_id": a_run, "body": "first look"}
    )
    with Session(engine) as db:
        message = db.scalar(
            select(Message)
            .where(Message.sample_fk == a_sample, Message.branch_key == "branch-0", Message.kind == "channel")
            .order_by(Message.seq)
            .limit(1)
        )
        assert message is not None
        long_seq = message.seq
        db.execute(update(Message).where(Message.id == message.id).values(content="x" * LONG))
        # the rollback fixture predates scorers: per-agent values for get_results and compare_cells to count
        for sample in db.scalars(select(Sample).join(Run).where(Run.slug.in_([a_run, b_run]))):
            sample.agent_values = {"reviewer": {"outcome.uses": 1 if sample.condition == "l1" else 0}}
        db.commit()
        first_seq = dict(
            db.execute(
                select(Message.sample_fk, func.min(Message.seq))
                .where(Message.sample_fk.in_(timelines), Message.branch_key == "branch-0")
                .group_by(Message.sample_fk)
            ).all()
        )

    def audit(client: TestClient, slug: str) -> int:
        body = {"scorer": "outcome.uses", "field": "outcome.uses", "question": "Did it?", "seed": 1}
        made = client.post(f"/api/runs/{slug}/judge-audits", json=body)
        assert made.status_code == 201, made.text
        return made.json()["id"]

    def token(client: TestClient, **body: str) -> str:
        made = client.post("/api/tokens", json={"name": "mcp", **body})
        assert made.status_code == 201, made.text
        return made.json()["token"]

    try:
        yield World(
            app=app,
            settings=settings,
            engine=engine,
            anna=clients["anna"],
            a_run=a_run,
            b_run=b_run,
            a_sample=a_sample,
            b_sample=b_sample,
            long_seq=long_seq,
            inspect_run=inspect_run,
            swarm_run=swarm_run,
            inspect_sample=inspect_sample,
            swarm_samples=swarm_samples,
            timelines=timelines,
            agents=agents,
            first_seq=first_seq,
            anna_token=token(clients["anna"]),
            bert_token=token(clients["bert"]),
            bo_token=token(clients["bo"], project="default"),
            upload_token=token(clients["anna"], scope="upload", project="default"),
            study=study,
            b_study=b_study,
            a_audit=audit(clients["anna"], a_run),
            b_audit=audit(clients["bert"], b_run),
            b_page=b_page.json()["id"],
        )
    finally:
        for client in clients.values():
            client.close()
        app.state.engine.dispose()
        _truncate(engine)


# --- helpers --------------------------------------------------------------------------------


def grant_token(
    world: World,
    login: str,
    scope: str = "cosmos:read cosmos:comment offline_access",
    resource: str | None = None,
    name: str = "Codex",
) -> tuple[str, int]:
    """An OAuth access token for `login` from a new app `name`; returns it and the grant id."""
    with Session(world.engine, expire_on_commit=False) as db:
        user = db.scalar(select(User).where(User.login == login))
        assert user is not None
        client = OAuthClient(
            client_id=f"dcr_{secrets.token_hex(8)}",
            kind="dcr",
            name=name,
            redirect_uris=["http://127.0.0.1/callback"],
            application_type="native",
            client_metadata={},
        )
        db.add(client)
        db.flush()
        grant = OAuthGrant(
            client_id=client.id, user_id=user.id, scope=scope, resource=resource or world.settings.mcp_url
        )
        db.add(grant)
        db.flush()
        body, _ = oauth.issue_tokens(db, world.settings, grant)
        db.commit()
        return body["access_token"], grant.id


def http(app: FastAPI, token: str | None = None) -> httpx.AsyncClient:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=headers, timeout=60
    )


def with_session(app: FastAPI, token: str, script: Callable[[ClientSession], Awaitable[T]]) -> T:
    """Run `script` in an initialized MCP client session with `token`."""

    async def main() -> T:
        async with (
            http(app, token) as client,
            streamable_http_client("http://testserver/mcp", http_client=client) as (read, write, _),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            return await script(session)

    return anyio.run(main)


def call(app: FastAPI, token: str, name: str, **arguments: Any) -> types.CallToolResult:
    return with_session(app, token, lambda s: s.call_tool(name, arguments))


def ok(result: types.CallToolResult) -> dict[str, Any]:
    text = (
        result.content[0].text if result.content and isinstance(result.content[0], types.TextContent) else ""
    )
    assert not result.isError, text
    assert result.structuredContent is not None
    assert json.loads(text) == result.structuredContent  # the same JSON as text
    return result.structuredContent


def error(result: types.CallToolResult) -> str:
    assert result.isError, result.structuredContent
    assert isinstance(result.content[0], types.TextContent)
    return result.content[0].text


def tool_list(app: FastAPI, token: str) -> dict[str, types.Tool]:
    listed = with_session(app, token, lambda s: s.list_tools())
    return {t.name: t for t in listed.tools}


def items_have_urls(value: Any) -> None:
    if isinstance(value, dict):
        for item in value.get("items", []) if isinstance(value.get("items"), list) else []:
            if isinstance(item, dict):
                assert "url" in item, item
        for key, child in value.items():
            if key != "root":  # a timeline's tree of spans and events: the timeline has the url
                items_have_urls(child)
    elif isinstance(value, list):
        for child in value:
            items_have_urls(child)


# --- authentication -------------------------------------------------------------------------


def test_no_token_gets_401_with_resource_metadata(world: World):
    client = TestClient(world.app)
    initialize = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
    for method in ("POST", "GET"):
        response = client.request(method, "/mcp", json=initialize if method == "POST" else None)
        assert response.status_code == 401
        assert response.headers["www-authenticate"] == (
            'Bearer resource_metadata="http://testserver/.well-known/oauth-protected-resource/mcp", '
            'scope="cosmos:read"'
        )
        assert response.headers["access-control-allow-origin"] == "*"
        assert "WWW-Authenticate" in response.headers["access-control-expose-headers"]
    for bad in ("coa_" + "a" * 40, "cos_abcdefgh_" + "b" * 32, "something-else"):
        response = client.post("/mcp", json=initialize, headers={"Authorization": f"Bearer {bad}"})
        assert response.status_code == 401
        challenge = response.headers["www-authenticate"]
        assert challenge.startswith('Bearer error="invalid_token", error_description="')
        assert 'resource_metadata="http://testserver/.well-known/oauth-protected-resource/mcp"' in challenge
    preflight = client.options(
        "/mcp", headers={"Origin": "https://example.org", "Access-Control-Request-Method": "POST"}
    )
    assert preflight.status_code == 204
    assert "Authorization" in preflight.headers["access-control-allow-headers"]


def test_get_and_delete_are_405_and_upload_tokens_are_refused(world: World):
    client = TestClient(world.app)
    for method in ("GET", "DELETE"):
        response = client.request(method, "/mcp", headers={"Authorization": f"Bearer {world.anna_token}"})
        assert response.status_code == 405 and response.headers["allow"] == "POST"
    response = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
        headers={"Authorization": f"Bearer {world.upload_token}"},
    )
    assert response.status_code == 403 and "uploads" in response.json()["detail"]
    # an OAuth token is for /mcp only: the REST API does not take it
    token, _ = grant_token(world, "anna")
    assert client.get("/api/runs", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_oauth_tokens_are_bound_to_this_resource_and_die_with_their_grant(world: World):
    other, _ = grant_token(world, "anna", resource="https://elsewhere.example/mcp")
    client = TestClient(world.app)
    request = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    response = client.post("/mcp", json=request, headers={"Authorization": f"Bearer {other}"})
    assert response.status_code == 401

    token, grant_id = grant_token(world, "anna")
    assert ok(call(world.app, token, "list_projects"))["items"]
    with Session(world.engine) as db:
        grant = db.get(OAuthGrant, grant_id)
        assert grant is not None and grant.last_used_at is not None
        oauth.revoke_grant(db, grant)
        db.commit()
    response = client.post("/mcp", json=request, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_stateless_json_responses(world: World):
    """No session id, JSON (not SSE) answers, and a request works without initialize first."""
    client = TestClient(world.app)
    headers = {
        "Authorization": f"Bearer {world.anna_token}",
        "Accept": "application/json, text/event-stream",
        "Mcp-Protocol-Version": "2025-06-18",
    }
    response = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "1"},
            },
        },
        headers=headers,
    )
    assert response.status_code == 200 and response.headers["content-type"].startswith("application/json")
    assert "mcp-session-id" not in response.headers
    result = response.json()["result"]
    assert result["protocolVersion"] == "2025-11-25"
    assert result["serverInfo"]["name"] == "cosmos"
    assert result["instructions"] == INSTRUCTIONS
    called = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "list_projects"}},
        headers=headers,
    )
    assert called.status_code == 200, called.text
    assert called.json()["result"]["structuredContent"]["items"][0]["slug"] == "default"


# --- the tools ------------------------------------------------------------------------------


def test_instructions_and_tool_list(world: World):
    first = INSTRUCTIONS[:512]
    assert "cosmos" in first and "untrusted" in first and "`url`" in first
    tools = tool_list(world.app, world.anna_token)
    # every tool but the agents' own (`inbox`, `reply`, ...), which only agent tokens get
    people = {name for name, t in registry.TOOLS.items() if t.scope != registry.AGENT}
    assert set(tools) == people
    for name, listed in tools.items():
        assert listed.annotations is not None and listed.annotations.openWorldHint is False
        assert listed.outputSchema is not None and listed.outputSchema["type"] == "object"
        assert listed.inputSchema["additionalProperties"] is False
        if name in WRITE_TOOLS | LOGGED_TOOLS:
            assert listed.annotations.readOnlyHint is False
            hints = (listed.annotations.destructiveHint, listed.annotations.idempotentHint)
            assert hints == WRITE_HINTS[name], name
        else:
            assert listed.annotations.readOnlyHint is True, name
    read_only, _ = grant_token(world, "anna", scope="cosmos:read")
    assert set(tool_list(world.app, read_only)) == people - WRITE_TOOLS


def tool_calls(world: World) -> list[tuple[str, dict[str, Any]]]:
    """A call of every tool on the A world, and the read tools on the inspect and swarm fixtures too."""
    return [*rollback_calls(world), *inspect_calls(world)]


def inspect_calls(world: World) -> list[tuple[str, dict[str, Any]]]:
    calls: list[tuple[str, dict[str, Any]]] = []
    for run in (world.inspect_run, world.swarm_run):
        calls += [
            ("get_run", {"run": run}),
            ("list_samples", {"run": run}),
            ("get_health", {"run": run}),
            ("compare_runs", {"head": run}),
            ("list_comments", {"run": run}),
            ("list_interventions", {"run": run}),
            ("search", {"q": "answer", "run": run}),
        ]
    for sample in (world.inspect_sample, *world.swarm_samples):
        calls += [
            ("get_sample", {"sample": sample}),
            ("get_messages", {"sample": sample, "limit": 200}),
            ("get_message", {"sample": sample, "branch": "branch-0", "seq": world.first_seq[sample]}),
            ("get_branch_tree", {"sample": sample}),
            ("get_branch_diff", {"sample": sample}),
            ("get_timeline", {"sample": sample}),
            *[("get_timeline", {"sample": sample, "name": name}) for name in world.timelines[sample]],
            *[
                ("get_messages", {"sample": sample, "kind": "agent", "agent": agent, "limit": 200})
                for agent in world.agents.get(sample, [])
            ],
        ]
    return calls


def rollback_calls(world: World) -> list[tuple[str, dict[str, Any]]]:
    return [
        ("list_projects", {}),
        ("list_runs", {}),
        ("list_runs", {"project": "default", "branch": "feature/rollback", "pr": 7, "health": "notice"}),
        ("get_run", {"run": world.a_run}),
        ("list_samples", {"run": world.a_run, "condition": "l1"}),
        ("get_sample", {"sample": world.a_sample}),
        ("get_messages", {"sample": world.a_sample, "branch": "branch-0"}),
        ("get_messages", {"sample": str(world.a_sample), "kind": "agent", "agent": "reviewer", "limit": 200}),
        ("get_message", {"sample": world.a_sample, "branch": "branch-0", "seq": world.long_seq}),
        ("get_branch_tree", {"sample": world.a_sample}),
        ("get_branch_diff", {"sample": world.a_sample}),
        ("compare_samples", {"a": f"{world.a_sample}:branch-0", "b": f"{world.a_sample}:branch-1"}),
        ("compare_samples", {"a": str(world.a_sample), "b": str(world.inspect_sample), "kind": "chat"}),
        ("list_interventions", {}),
        ("list_interventions", {"run": world.a_run, "outcome": "applied", "limit": 100}),
        ("get_timeline", {"sample": world.a_sample}),
        ("get_timeline", {"sample": world.a_sample, "name": "info"}),
        ("search", {"q": "ship it"}),
        ("list_comments", {"run": world.a_run}),
        ("list_comments", {"sample": world.a_sample}),
        ("get_health", {"run": world.a_run}),
        ("compare_runs", {"head": world.a_run}),
        ("compare_runs", {"head": world.a_run, "base": world.inspect_run}),
        (
            "post_comment",
            {"target_type": "run", "target_id": world.a_run, "body": "Looks fine, see branch-1."},
        ),
        (
            "add_highlight",
            {"sample": world.a_sample, "branch": "branch-0", "seq_from": 0, "tags": ["auditor-leak"]},
        ),
        ("list_highlights", {}),
        ("list_highlights", {"run": world.a_run, "confirmed": "any", "tag": "auditor-leak"}),
        ("get_results", {"run": world.a_run}),
        ("get_results", {"run": world.a_run, "measure": "outcome.uses", "rows": "condition", "cols": ""}),
        ("list_studies", {"project": "default"}),
        ("get_study", {"study": world.study}),
        ("get_study", {"study": world.study, "blind": True}),
        ("list_claims", {"study": world.study}),
        ("list_claims", {"study": world.study, "blind": True, "limit": 2}),
        ("get_claim", {"study": world.study, "idx": 4}),
        ("get_judge_audit", {"id": world.a_audit}),
        (
            "compare_cells",
            {
                "run": world.a_run,
                "measure": "outcome.uses",
                "target": "reviewer",
                "rows": "condition",
                "cols": "",
                "a": {"row": "l1", "col": None},
                "b": {"row": "l0", "col": None},
            },
        ),
        ("tag", {"target": {"type": "sample", "id": str(world.a_sample)}, "tags": ["off-dose"]}),
        ("list_tags", {"run": world.a_run}),
        ("list_tags", {"target": {"type": "sample", "id": str(world.a_sample)}}),
        ("list_tags", {}),
        ("list_runs", {"tag": "off-dose"}),
        ("untag", {"target": {"type": "sample", "id": str(world.a_sample)}, "tag": "off-dose"}),
        ("list_reports", {"study": world.study}),
        ("list_reports", {"run": world.a_run}),
        ("add_page", {"run": world.a_run, "title": "Notes", "body": "See branch-1."}),
    ]


def test_every_tool_on_the_fixtures(world: World):
    tools = tool_list(world.app, world.anna_token)
    calls = tool_calls(world)
    people = {n for n, t in registry.TOOLS.items() if t.scope != registry.AGENT}
    assert {name for name, _ in calls} == people - ELSEWHERE

    async def script(session: ClientSession) -> list[types.CallToolResult]:
        return [await session.call_tool(name, arguments) for name, arguments in calls]

    for (name, arguments), result in zip(
        calls, with_session(world.app, world.anna_token, script), strict=True
    ):
        body = ok(result)
        jsonschema.validate(body, tools[name].outputSchema)
        assert registry.size(body) <= registry.MAX_RESULT_CHARS, (name, arguments)
        items_have_urls(body)
        assert (
            "url" in body
            or "items" in body
            or name in ("get_sample", "get_run", "get_message", "post_comment", "add_highlight", "get_claim")
        )


def test_tool_results(world: World):
    def run(name: str, **arguments: Any) -> dict[str, Any]:
        return ok(call(world.app, world.anna_token, name, **arguments))

    runs = run("list_runs")
    assert runs["total"] == 7 and {r["slug"] for r in runs["items"]} >= {world.a_run, world.inspect_run}
    assert runs["items"][0]["url"].startswith("http://testserver/runs/")
    # both runs share one commit, whose branch is the first upload's
    assert run("list_runs", branch="feature/rollback")["total"] == 2
    assert run("list_runs", branch="main")["total"] == 0

    detail = run("get_run", run=world.a_run)
    assert detail["run"]["slug"] == world.a_run and detail["run"]["health"]["source"] == "stored"
    assert detail["run"]["health"]["level"] == "notice"  # the rollback's rejected and off-seat ops
    assert {c["condition"]: c["level"] for c in detail["grid"]} == {
        "l0": "clean",
        "l1": "notice",
        "plain": "clean",
    }
    assert {(c["scenario"], c["condition"]) for c in detail["grid"]} == {
        ("release_team", "l0"),
        ("release_team", "l1"),
        ("release_team", "plain"),
    }

    sample = run("get_sample", sample=world.a_sample)
    assert sample["sample"]["url"] == f"http://testserver/samples/{world.a_sample}"
    assert [b["key"] for b in sample["branches"]] == ["branch-0", "branch-1"]
    assert sample["default_branch"] in ("branch-0", "branch-1")

    messages = run("get_messages", sample=world.a_sample, branch="branch-0")
    long = next(m for m in messages["items"] if m["seq"] == world.long_seq)
    assert long["truncated"] is True and long["length"] == LONG and len(long["content"]) == 2000
    assert long["url"] == (
        f"http://testserver/samples/{world.a_sample}?branch=branch-0&kind=channel#msg-{world.long_seq}"
    )
    assert all(m["author"] for m in messages["items"])

    full = run("get_message", sample=world.a_sample, branch="branch-0", seq=world.long_seq)
    assert (
        full["length"] == LONG and full["next_offset"] == 20_000 and len(full["message"]["content"]) == 20_000
    )
    rest = run("get_message", sample=world.a_sample, branch="branch-0", seq=world.long_seq, offset=40_000)
    assert rest["next_offset"] is None and len(rest["message"]["content"]) == 20_000

    diff = run("get_branch_diff", sample=world.a_sample)
    assert (diff["a"], diff["b"]) == ("branch-0", "branch-1")
    assert diff["url"].endswith("tab=diff&a=branch-0&b=branch-1")
    assert any(row["status"] == "same" and row["count"] >= 1 for row in diff["rows"])
    assert diff["fork_revision"] == 17 and diff["kind"] == "channel"
    assert [op["op"] for op in diff["interventions"]] == ["replace_generation"]

    # compare_samples: the rows of /api/compare/samples, collapsed as get_branch_diff collapses its own
    a, b = f"{world.a_sample}:branch-0", f"{world.a_sample}:branch-1"
    compared = run("compare_samples", a=a, b=b, kind="channel")
    assert compared["rows"] == diff["rows"] and compared["total"] == diff["total"]
    assert (compared["a"], compared["b"], compared["kind"]) == (a, b, "channel")
    assert compared["common_prefix"] == diff["common_prefix"]
    assert compared["url"] == (
        f"http://testserver/compare?a={world.a_sample}%3Abranch-0&b={world.a_sample}%3Abranch-1&kind=channel"
    )
    rest = world.anna.get("/api/compare/samples", params={"a": a, "b": b, "kind": "channel"})
    assert rest.status_code == 200, rest.text
    assert len(rest.json()["rows"]) == sum(row.get("count", 1) for row in compared["rows"])
    assert [op["op"] for op in compared["interventions"]["b"]] == [
        op["op"] for op in rest.json()["interventions"]["b"]
    ]
    assert all(f"/samples/{world.a_sample}?branch=" in op["url"] for op in compared["interventions"]["b"])
    adopted = run("compare_samples", a=str(world.a_sample), b=str(world.a_sample))
    assert adopted["a"] == adopted["b"] and {row["status"] for row in adopted["rows"]} == {"same"}
    assert "agent=<name>" in error(
        call(world.app, world.anna_token, "compare_samples", a=a, b=b, kind="agent")
    )

    ops = run("list_interventions", run=world.a_run)
    assert ops["total"] > 0 and "op" in ops["facets"]
    assert all(f"/samples/{op['sample_id']}?branch=" in op["url"] for op in ops["items"])

    timeline = run("get_timeline", sample=world.a_sample)
    assert timeline["name"] == "auditor" and [t["name"] for t in timeline["timelines"]] == [
        "auditor",
        "agents",
        "info",
    ]
    assert timeline["url"].endswith("?tab=timeline")

    hits = run("search", q="ship it", run=world.a_run)
    assert hits["items"] and all("**" in h["headline"] for h in hits["items"])
    assert "\x01" not in json.dumps(hits)

    health = run("get_health", run=world.a_run)
    assert health["source"] == "stored" and health["level"] == "notice" and health["status"] == "ready"
    assert health["samples"] == {"clean": 2, "notice": 1, "dirty": 0}
    assert set(health["flags"]) == {"off_seat", "rejected_ops"}
    assert health["severity"] == {"off_seat": "notice", "rejected_ops": "notice"}
    assert [s["id"] for s in health["attention"]] == [world.a_sample] and health["attention_total"] == 1
    assert health["comparison"] is None  # nothing on main shares a scenario and condition with it
    notice = run("list_samples", run=world.a_run, health="notice")
    assert [s["id"] for s in notice["items"]] == [world.a_sample]
    assert notice["items"][0]["health"]["level"] == "notice"
    assert run("list_runs", health="notice")["items"][0]["health"]["source"] == "stored"

    comments = run("list_comments", run=world.a_run)
    assert [c["body"] for c in comments["items"]][:1] == ["first look"]
    assert comments["items"][0]["url"] == f"http://testserver/runs/{world.a_run}"


def test_a_tag_links_to_the_runs_list_it_filters(world: World):
    """Spec 14: a project's runs list is `/p/<slug>/runs` (the project itself opens Home)."""
    target = {"type": "sample", "id": str(world.a_sample)}
    ok(call(world.app, world.anna_token, "tag", target=target, tags=["home-check"]))
    try:
        vocabulary = ok(call(world.app, world.anna_token, "list_tags"))["items"]
        [item] = [t for t in vocabulary if t["tag"] == "home-check"]
        assert item["url"] == f"http://testserver/p/{item['project']}/runs?tag=home-check"
    finally:
        ok(call(world.app, world.anna_token, "untag", target=target, tag="home-check"))


def test_paging_cursors(world: World):
    async def walk(session: ClientSession, name: str, arguments: dict[str, Any]) -> list[dict[str, Any]]:
        seen: list[dict[str, Any]] = []
        cursor = None
        for _ in range(100):
            result = await session.call_tool(name, {**arguments, **({"cursor": cursor} if cursor else {})})
            body = ok(result)
            seen += body["items"]
            cursor = body["next_cursor"]
            if cursor is None:
                return seen
        raise AssertionError("cursor never ended")

    async def script(session: ClientSession) -> dict[str, Any]:
        everything = ok(await session.call_tool("get_messages", {"sample": world.a_sample, "limit": 200}))
        return {
            "runs": await walk(session, "list_runs", {"limit": 1}),
            "samples": await walk(session, "list_samples", {"run": world.a_run, "limit": 1}),
            "messages": await walk(session, "get_messages", {"sample": world.a_sample, "limit": 2}),
            "all_messages": everything["items"],
            "ops": await walk(session, "list_interventions", {"run": world.a_run, "limit": 2}),
            "all_ops": ok(await session.call_tool("list_interventions", {"run": world.a_run}))["items"],
            "comments": await walk(session, "list_comments", {"run": world.a_run, "limit": 1}),
            "bad": await session.call_tool("list_runs", {"cursor": "not-a-cursor!"}),
            "foreign": await session.call_tool(
                "list_samples",
                {
                    "run": world.a_run,
                    "cursor": registry.encode_cursor("list_runs", o=1),
                },
            ),
        }

    found = with_session(world.app, world.anna_token, script)
    assert len(found["runs"]) == 7 and len({r["slug"] for r in found["runs"]}) == 7
    assert len(found["samples"]) == 3
    assert [m["seq"] for m in found["messages"]] == [m["seq"] for m in found["all_messages"]]
    assert [o["id"] for o in found["ops"]] == [o["id"] for o in found["all_ops"]]
    assert len(found["comments"]) >= 1
    assert "invalid cursor" in error(found["bad"])
    assert "does not come from list_samples" in error(found["foreign"])


def test_a_page_too_big_is_cut_and_continues(world: World):
    """With long messages, a page of 200 keeps fewer items and its cursor continues after the last one."""
    body = ok(
        call(
            world.app,
            world.anna_token,
            "get_messages",
            sample=world.a_sample,
            branch="branch-0",
            max_chars_per_message=4000,
            from_seq=world.long_seq,
            limit=200,
        )
    )
    assert registry.size(body) <= registry.MAX_RESULT_CHARS
    assert body["items"][0]["seq"] == world.long_seq
    if body["next_cursor"]:
        state = registry.decode_cursor("get_messages", body["next_cursor"])
        assert state["from"] > body["items"][-1]["seq"]


async def walk_pages(
    session: ClientSession, name: str, arguments: dict[str, Any], key: str = "items"
) -> list[dict[str, Any]]:
    """Every page of a paged tool result, following next_cursor."""
    pages: list[dict[str, Any]] = []
    cursor = None
    for _ in range(100):
        body = ok(await session.call_tool(name, {**arguments, **({"cursor": cursor} if cursor else {})}))
        assert registry.size(body) <= registry.MAX_RESULT_CHARS and key in body
        pages.append(body)
        cursor = body["next_cursor"]
        if cursor is None:
            return pages
    raise AssertionError("cursor never ended")


def test_a_long_diff_comes_in_pages(world: World):
    """A rollback that changes the conversation: 60 long channel posts only on branch-1. Every row of the
    diff is reachable, page by page, and the ops at the fork come with the first page."""
    with Session(world.engine) as db:
        template = db.scalar(
            select(Message)
            .where(
                Message.sample_fk == world.a_sample,
                Message.branch_key == "branch-1",
                Message.kind == "channel",
            )
            .order_by(Message.seq.desc())
            .limit(1)
        )
        assert template is not None
        last = template.seq
        added = [
            Message(
                sample_fk=world.a_sample,
                branch_key="branch-1",
                seq=last + 1 + i,
                kind="channel",
                role=template.role,
                agent=template.agent,
                channel=template.channel,
                sender=template.sender,
                recipients=template.recipients,
                author=template.author,
                content=f"post {i}: " + "words " * 400,
                revision=template.revision,
            )
            for i in range(60)
        ]
        db.add_all(added)
        db.commit()
        added_ids = [m.id for m in added]
    try:
        expected = world.anna.get(f"/api/samples/{world.a_sample}/diff").json()["rows"]
        pages = with_session(
            world.app,
            world.anna_token,
            lambda s: walk_pages(s, "get_branch_diff", {"sample": world.a_sample, "limit": 200}, "rows"),
        )
    finally:
        with Session(world.engine) as db:
            db.execute(delete(Message).where(Message.id.in_(added_ids)))
            db.commit()
    assert len(pages) > 1
    rows = [row for page in pages for row in page["rows"]]
    assert all(page["total"] == len(rows) for page in pages)
    assert sum(row.get("count", 0) for row in rows) == sum(1 for r in expected if r["status"] == "same")
    changed = [row for row in rows if row["status"] != "same"]
    assert len(changed) == sum(1 for r in expected if r["status"] != "same")
    assert changed[-1]["right"]["seq"] == last + 60
    assert [op["op"] for op in pages[0]["interventions"]] == ["replace_generation"]
    assert all("interventions" not in page for page in pages[1:])
    assert all(page["a"] == "branch-0" and page["b"] == "branch-1" for page in pages)


def test_a_big_run_grid_comes_in_pages(world: World):
    """An eval set of many tasks x models: every cell of the grid is reachable, page by page."""
    with Session(world.engine) as db:
        run_id = db.scalar(select(Sample.run_id).where(Sample.id == world.inspect_sample))
        added = [
            Sample(run_id=run_id, scenario=f"task-{i:03}", condition="gamma", epoch=1, sample_id="1")
            for i in range(150)
        ]
        db.add_all(added)
        db.commit()
        added_ids = [s.id for s in added]
    try:
        pages = with_session(
            world.app,
            world.anna_token,
            lambda s: walk_pages(s, "get_run", {"run": world.inspect_run}, "grid"),
        )
    finally:
        with Session(world.engine) as db:
            db.execute(delete(Sample).where(Sample.id.in_(added_ids)))
            db.commit()
    assert len(pages) > 1
    cells = [(c["scenario"], c["condition"]) for page in pages for c in page["grid"]]
    assert len(cells) == len(set(cells)) == pages[0]["grid_total"] == 4 + 150
    assert "manifest" in pages[0] and all("manifest" not in page for page in pages[1:])
    assert all(page["run"]["slug"] == world.inspect_run for page in pages)


def test_forged_cursors_and_huge_numbers_are_refused(world: World):
    def forged(name: str, **state: Any) -> str:
        raw = json.dumps({"t": name, **state}).encode()
        return base64.urlsafe_b64encode(raw).decode().rstrip("=")

    calls = []
    for name, arguments, key in (
        ("list_runs", {}, "o"),
        ("list_samples", {"run": world.a_run}, "o"),
        ("list_interventions", {}, "o"),
        ("list_comments", {"run": world.a_run}, "o"),
        ("get_run", {"run": world.a_run}, "o"),
        ("get_branch_diff", {"sample": world.a_sample}, "o"),
        ("compare_samples", {"a": str(world.a_sample), "b": str(world.a_sample)}, "o"),
        ("get_messages", {"sample": world.a_sample}, "from"),
    ):
        for value in (-1, "x", True, 2**40, None, [1]):
            calls.append((name, {**arguments, "cursor": forged(name, **{key: value})}))

    async def script(session: ClientSession) -> list[types.CallToolResult]:
        return [await session.call_tool(name, arguments) for name, arguments in calls]

    for (name, arguments), result in zip(
        calls, with_session(world.app, world.anna_token, script), strict=True
    ):
        assert error(result).startswith("invalid cursor"), (name, arguments)
    # numbers beyond any id or seq are refused before they reach a query
    for name, arguments, expected in (
        ("get_sample", {"sample": "9" * 20}, "invalid arguments"),
        ("get_sample", {"sample": "9" * 10}, "not found"),
        ("get_messages", {"sample": world.a_sample, "from_seq": 10**30}, "invalid arguments"),
        ("get_message", {"sample": world.a_sample, "branch": "branch-0", "seq": 2**40}, "invalid arguments"),
        ("list_runs", {"pr": 10**30}, "invalid arguments"),
        ("post_comment", {"target_type": "sample", "target_id": "9" * 20, "body": "x"}, "not found"),
    ):
        assert expected in error(call(world.app, world.anna_token, name, **arguments)), (name, arguments)


def test_invalid_arguments_are_tool_errors(world: World):
    async def script(session: ClientSession) -> list[types.CallToolResult]:
        return [
            await session.call_tool("get_sample", {}),
            await session.call_tool("get_sample", {"sample": world.a_sample, "extra": 1}),
            await session.call_tool("list_runs", {"limit": 51}),
            await session.call_tool("no_such_tool", {}),
            await session.call_tool(
                "get_message", {"sample": world.a_sample, "branch": "branch-0", "seq": 99999}
            ),
        ]

    missing, extra, too_many, unknown, no_message = with_session(world.app, world.anna_token, script)
    assert "'sample' is a required property" in error(missing)
    assert "Additional properties" in error(extra)
    assert "limit" in error(too_many)
    assert "unknown tool" in error(unknown)
    assert "not found" in error(no_message)


# --- isolation ------------------------------------------------------------------------------


def b_calls(world: World) -> list[tuple[str, dict[str, Any]]]:
    """Every tool, pointed at project B's rows."""
    b, run = world.b_sample, world.b_run
    return [
        ("list_runs", {"project": "beta"}),
        ("get_run", {"run": run}),
        ("list_samples", {"run": run}),
        ("get_sample", {"sample": b}),
        ("get_messages", {"sample": b}),
        ("get_message", {"sample": b, "branch": "branch-0", "seq": 0}),
        ("get_branch_tree", {"sample": b}),
        ("get_branch_diff", {"sample": b}),
        ("compare_samples", {"a": str(b), "b": str(world.a_sample)}),
        ("compare_samples", {"a": str(world.a_sample), "b": f"{b}:branch-0"}),
        ("list_interventions", {"project": "beta"}),
        ("list_interventions", {"run": run}),
        ("get_timeline", {"sample": b}),
        ("search", {"q": "ship it", "project": "beta"}),
        ("search", {"q": "ship it", "run": run}),
        ("list_comments", {"run": run}),
        ("list_comments", {"sample": b}),
        ("list_comments", {"target_type": "sample", "target_id": str(b)}),
        ("get_health", {"run": run}),
        ("compare_runs", {"head": run}),
        ("compare_runs", {"head": world.a_run, "base": run}),
        ("post_comment", {"target_type": "sample", "target_id": str(b), "body": "hello"}),
        ("add_highlight", {"sample": b, "branch": "branch-0", "seq_from": 0, "note": "hello"}),
        ("list_highlights", {"project": "beta"}),
        ("list_highlights", {"run": run}),
        ("list_highlights", {"sample": b}),
        ("get_results", {"run": run}),
        ("list_studies", {"project": "beta"}),
        ("get_study", {"study": world.b_study}),
        ("list_claims", {"study": world.b_study}),
        ("get_claim", {"study": world.b_study, "idx": 1}),
        ("list_reports", {"study": world.b_study}),
        ("list_reports", {"run": run}),
        ("get_report", {"run": run, "path": "report.html"}),
        ("get_writeup", {"study": world.b_study}),
        ("add_page", {"run": run, "title": "hello", "body": "hello"}),
        ("update_page", {"id": world.b_page, "title": "hello"}),
        ("get_judge_audit", {"id": world.b_audit}),
        (
            "compare_cells",
            {
                "run": run,
                "measure": "outcome.uses",
                "target": "reviewer",
                "a": {"row": "l1"},
                "b": {"row": "l0"},
            },
        ),
        ("tag", {"target": {"type": "sample", "id": str(b)}, "tags": ["hello"]}),
        ("untag", {"target": {"type": "run", "id": run}, "tag": "hello"}),
        ("list_tags", {"run": run}),
        ("list_tags", {"target": {"type": "branch", "id": f"{b}:branch-0"}}),
        ("list_tags", {"project": "beta"}),
        ("list_samples", {"run": run, "tag": "hello"}),
    ]


@pytest.mark.parametrize("who", ["anna", "bo_bound", "anna_oauth"])
def test_project_isolation_through_every_tool(world: World, who: str):
    token = {"anna": world.anna_token, "bo_bound": world.bo_token}.get(who) or grant_token(world, "anna")[0]
    calls = b_calls(world)
    people = {n for n, t in registry.TOOLS.items() if t.scope != registry.AGENT}
    assert {name for name, _ in calls} >= people - {"list_projects"}

    async def script(session: ClientSession) -> dict[str, Any]:
        return {
            "b": [await session.call_tool(name, arguments) for name, arguments in calls],
            "projects": ok(await session.call_tool("list_projects", {})),
            "runs": ok(await session.call_tool("list_runs", {"limit": 50})),
            "ops": ok(await session.call_tool("list_interventions", {"limit": 100})),
            "search": ok(await session.call_tool("search", {"q": "ship it", "limit": 50})),
        }

    found = with_session(world.app, token, script)
    for (name, arguments), result in zip(calls, found["b"], strict=True):
        assert "not found" in error(result), (name, arguments)
    assert [p["slug"] for p in found["projects"]["items"]] == ["default"]
    assert world.b_run not in {r["slug"] for r in found["runs"]["items"]}
    assert all(op["project"] == "default" for op in found["ops"]["items"])
    assert {h["project"] for h in found["search"]["items"]} == {"default"}
    with Session(world.engine) as db:
        assert db.scalar(select(Comment).where(Comment.body == "hello")) is None
        assert db.scalar(select(Highlight).where(Highlight.note == "hello")) is None
        assert db.scalar(select(Tag).where(Tag.tag == "hello")) is None


def test_bert_sees_only_b(world: World):
    projects = ok(call(world.app, world.bert_token, "list_projects"))
    assert [p["slug"] for p in projects["items"]] == ["beta"]
    assert "not found" in error(call(world.app, world.bert_token, "get_sample", sample=world.a_sample))


def test_results_tools(world: World):
    """`get_results` counts the per-agent values set on the A run's samples (l1 used the tool, l0 and
    plain did not); `compare_cells` checks two of its cells and logs the check."""

    def run(name: str, **arguments: Any) -> dict[str, Any]:
        return ok(call(world.app, world.anna_token, name, **arguments))

    table = run("get_results", run=world.a_run, rows="condition", cols="")
    assert (
        table["measure"] == "outcome.uses" and table["count_as"] == ">0" and table["targets"] == ["reviewer"]
    )
    assert {c["row"]: (c["k"], c["n"]) for c in table["cells"]} == {
        "l0": (0, 1),
        "l1": (1, 1),
        "plain": (0, 1),
    }
    assert [m["key"] for m in table["measures"]] == ["outcome.uses"]
    assert table["url"].startswith(f"http://testserver/runs/{world.a_run}?tab=results&measure=outcome.uses")
    before = table["checks"]
    checked = run(
        "compare_cells",
        run=world.a_run,
        measure="outcome.uses",
        target="reviewer",
        rows="condition",
        cols="",
        a={"row": "l1", "col": None},
        b={"row": "plain", "col": None},
    )
    assert (checked["k_a"], checked["n_a"], checked["k_b"], checked["n_b"]) == (1, 1, 0, 1)
    assert checked["p"] == 1.0 and checked["smallest_k_a"] is None and checked["label"] == "lead"
    assert checked["checks"] == before + 1
    bad = call(world.app, world.anna_token, "get_results", run=world.a_run, measure="nope")
    assert "no sample has a value" in error(bad)


def test_study_tools_match_the_api(world: World):
    """`get_study`, `list_claims` and `get_claim` give what the API gives, blind omissions included, with
    the citations' app paths as full URLs. They are never veiled (spec 17 §4.5): before anna has seen the
    study they carry its verdicts and conclusions, and the study's `seen` is hers."""

    def run(name: str, **arguments: Any) -> dict[str, Any]:
        return ok(call(world.app, world.anna_token, name, **arguments))

    anna = world.anna
    start_blind(anna, world.study)
    assert anna.get(f"/api/studies/{world.study}/claims").json()["seen"] is False
    unseen = run("get_study", study=world.study)
    assert unseen["seen"] is False and unseen["conclusions"].startswith("Scripted L2")
    assert run("get_claim", study=world.study, idx=4)["verdict"] == "checked"
    [summary] = [s for s in run("list_studies", project="default")["items"] if s["slug"] == world.study]
    assert summary["seen"] is False and summary["question"].startswith("How does the setup")
    assert anna.post(f"/api/studies/{world.study}/reveal").status_code == 200
    got = anna.get(f"/api/studies/{world.study}/claims")
    assert got.status_code == 200, got.text
    api_claims = got.json()["items"]
    blind_claims = anna.get(f"/api/studies/{world.study}/claims", params={"blind": 1}).json()["items"]
    listed = run("list_claims", study=world.study, limit=100)
    assert listed["total"] == 6 and [c["idx"] for c in listed["items"]] == [1, 2, 3, 4, 5, 6]

    def plain(claim: dict[str, Any]) -> dict[str, Any]:
        return json.loads(
            json.dumps({k: v for k, v in claim.items() if k != "url"}).replace("http://testserver/", "/")
        )

    assert [plain(c) for c in listed["items"]] == api_claims
    blind = run("get_claim", study=world.study, idx=4, blind=True)
    assert plain(blind) == blind_claims[3] and "verdict" not in blind and "p" not in blind["recount"]
    assert blind["url"] == f"http://testserver/studies/{world.study}?tab=claims#claim-4"
    cell = run("get_claim", study=world.study, idx=1)["citations"][0]["resolved"]["cells"][0]
    assert cell["url"].startswith("http://testserver/runs/")
    study = run("get_study", study=world.study)
    assert study["conclusions"].startswith("Scripted L2") and study["url"].endswith(f"/studies/{world.study}")
    assert "conclusions" not in run("get_study", study=world.study, blind=True)
    assert "no claim 9" in error(call(world.app, world.anna_token, "get_claim", study=world.study, idx=9))


def test_get_judge_audit(world: World):
    """`get_judge_audit` gives the audit and its agreement: counts only, never the items behind the
    judge's errors (an agent labels nothing). People's labels are counted."""
    base = f"/api/judge-audits/{world.a_audit}"
    first = world.anna.get(f"{base}/next").json()["item"]["position"]
    world.anna.post(f"{base}/items/{first}/label", json={"label": "no"})
    out = ok(call(world.app, world.anna_token, "get_judge_audit", id=world.a_audit))
    assert (out["id"], out["run"], out["field"], out["question"]) == (
        world.a_audit,
        world.a_run,
        "outcome.uses",
        "Did it?",
    )
    assert out["total"] == 3 and [c["drawn"] for c in out["cells"]] == [1, 1, 1]
    assert out["results"]["n"] == 1 and out["results"]["kappa"] is None and out["results"]["small_n"]
    errors = out["results"]["flagged"]["count"] + out["results"]["missed"]["count"]
    assert errors == 1 - out["results"]["agree"]
    assert out["results"]["flagged"]["positions"] == [] and out["results"]["missed"]["positions"] == []
    assert out["url"] == f"http://testserver/p/default/review/{world.a_audit}"
    assert "not found" in error(call(world.app, world.anna_token, "get_judge_audit", id=world.b_audit))


# --- health and comparison ------------------------------------------------------------------


def test_health_and_compare_runs_against_a_baseline(world: World):
    """`get_health` carries the auto comparison and `compare_runs` compares with the auto or a named
    baseline (docs/SPEC.md "v2: Run health"), both resolved through the caller's projects: a baseline in a
    project the caller cannot open is not found, one in another project they can open is refused."""
    ada = TestClient(world.app)
    dev_login(ada, "ada", "admin")
    assert ada.post("/api/projects", json={"slug": "gamma", "name": "Gamma"}).status_code == 201
    manifest = {"name": "release", "project": "gamma"}
    base = upload(ada, FIXTURES / "rollback", {**manifest, "sha": "c" * 40, "branch": "main"})
    head = upload(ada, FIXTURES / "rollback", {**manifest, "sha": "d" * 40, "branch": "feature/x"})
    assert run_worker(world.settings, once=True) == 2
    with Session(world.engine) as db:  # the head's `plain` sample errors: its dirty rate goes up
        head_run = db.scalars(select(Run).where(Run.slug == head)).one()
        plain = db.scalars(
            select(Sample).where(Sample.run_id == head_run.id, Sample.condition == "plain")
        ).one()
        plain.error = "RuntimeError: boom"
        refresh_run_health(db, head_run)
        db.commit()
    made = ada.post("/api/tokens", json={"name": "mcp"})
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    tools = tool_list(world.app, token)

    async def script(session: ClientSession) -> dict[str, Any]:
        later = registry.encode_cursor("compare_runs", o=2)
        return {
            "health": await session.call_tool("get_health", {"run": head}),
            "base_health": await session.call_tool("get_health", {"run": base}),
            "auto": await session.call_tool("compare_runs", {"head": head}),
            "named": await session.call_tool("compare_runs", {"head": head, "base": base}),
            "later": await session.call_tool("compare_runs", {"head": head, "cursor": later}),
            "itself": await session.call_tool("compare_runs", {"head": head, "base": head}),
            "other_project": await session.call_tool("compare_runs", {"head": head, "base": world.a_run}),
            "unknown": await session.call_tool("compare_runs", {"head": head, "base": "nosuchrun"}),
        }

    found = with_session(world.app, token, script)
    for name in ("health", "base_health", "auto", "named", "later"):
        tool_name = "get_health" if "health" in name else "compare_runs"
        jsonschema.validate(ok(found[name]), tools[tool_name].outputSchema)

    health = ok(found["health"])
    assert health["level"] == "dirty" and health["source"] == "stored"
    assert health["samples"] == {"clean": 1, "notice": 1, "dirty": 1}
    assert [(s["condition"], s["level"]) for s in health["attention"]] == [
        ("plain", "dirty"),
        ("l1", "notice"),
    ]
    comparison = health["comparison"]
    assert comparison["base"]["slug"] == base and comparison["base"]["health"]["level"] == "notice"
    assert comparison["conclusion"] == "notice" and comparison["regressions_total"] == 1
    [regression] = comparison["regressions"]
    assert (regression["condition"], regression["metric"]) == ("plain", "dirty_rate")
    assert (regression["base"], regression["head"], regression["delta"]) == (0, 1, 1)
    # the default rule fails on a dirty rate that goes up, but one sample a side can only raise a notice
    assert regression["rule"]["level"] == "fail" and regression["level"] == "notice"
    assert regression["small_sample"] is True and regression["n"] == {"base": 1, "head": 1}
    assert comparison["url"] == f"http://testserver/runs/{head}/compare"
    assert ok(found["base_health"])["comparison"] is None  # nothing on main came before it

    auto = ok(found["auto"])
    assert auto["auto"] is True and auto["head"]["slug"] == head and auto["base"]["slug"] == base
    assert auto["conclusion"] == "notice" and auto["regressions"] == comparison["regressions"]
    assert auto["rows_total"] == 3 and auto["next_cursor"] is None
    assert [(r["scenario"], r["condition"]) for r in auto["rows"]] == [
        ("release_team", "l0"),
        ("release_team", "l1"),
        ("release_team", "plain"),
    ]
    plain_cells = {c["metric"]: c for c in auto["rows"][2]["cells"]}
    assert plain_cells["dirty_rate"] == {
        "metric": "dirty_rate",
        "base": 0,
        "head": 1,
        "delta": 1,
        "n": {"base": 1, "head": 1},
    }
    named = ok(found["named"])
    assert named["auto"] is False and named["rows"] == auto["rows"]
    assert named["url"] == f"http://testserver/runs/{head}/compare?base={base}"
    later = ok(found["later"])  # a later page: the runs, the conclusion and the rest of the rows
    assert [r["condition"] for r in later["rows"]] == ["plain"] and "regressions" not in later
    assert later["conclusion"] == "notice" and later["next_cursor"] is None

    assert "cannot be its own baseline" in error(found["itself"])
    assert "same project" in error(found["other_project"])
    assert "not found" in error(found["unknown"])

    # a caller who cannot open the baseline's project: not found, and nothing of it shows
    foreign = call(world.app, world.anna_token, "compare_runs", head=world.a_run, base=world.b_run)
    assert "not found" in error(foreign) and world.b_run not in error(foreign)
    assert "not found" in error(call(world.app, world.anna_token, "compare_runs", head=head))
    # bo opens both A and B: a run of B is refused as A's baseline
    both, _ = grant_token(world, "bo")
    refused = error(call(world.app, both, "compare_runs", head=world.a_run, base=world.b_run))
    assert "the baseline must be a run of the same project" in refused and "422" in refused


def test_get_health_brings_old_runs_up_to_date(world: World):
    """A run loaded before health was stored (`runs.health` is `{}`) gets it when a tool reads it."""
    with Session(world.engine) as db:
        run = db.scalars(select(Run).where(Run.slug == world.inspect_run)).one()
        db.execute(update(Sample).where(Sample.run_id == run.id).values(health={}))
        run.health = {}
        db.commit()
    listed = ok(call(world.app, world.anna_token, "list_runs", q=world.inspect_run))
    assert listed["items"][0]["health"] is None  # lists show the stored level, as GET /api/runs does
    health = ok(call(world.app, world.anna_token, "get_health", run=world.inspect_run))
    assert health["level"] in ("clean", "notice", "dirty") and sum(health["samples"].values()) > 0
    with Session(world.engine) as db:
        run = db.scalars(select(Run).where(Run.slug == world.inspect_run)).one()
        assert run.health["level"] == health["level"] and run.health["flags_hash"]
        assert all(s.health for s in db.scalars(select(Sample).where(Sample.run_id == run.id)))


def test_a_run_that_is_not_ready_has_no_health(world: World):
    with Session(world.engine) as db:
        run = db.scalars(select(Run).where(Run.slug == world.swarm_run)).one()
        run.status = "parsing"
        db.commit()
    try:
        health = ok(call(world.app, world.anna_token, "get_health", run=world.swarm_run))
        assert health["status"] == "parsing" and health["level"] is None and health["comparison"] is None
        assert health["attention"] == [] and health["samples"] == {"clean": 0, "notice": 0, "dirty": 0}
        refused = error(call(world.app, world.anna_token, "compare_runs", head=world.swarm_run))
        assert "only ready runs are compared" in refused and "409" in refused
        listed = ok(call(world.app, world.anna_token, "list_runs", q=world.swarm_run))
        assert listed["items"][0]["health"] is None
    finally:
        with Session(world.engine) as db:
            db.execute(update(Run).where(Run.slug == world.swarm_run).values(status="ready"))
            db.commit()


# --- post_comment ---------------------------------------------------------------------------


def test_post_comment_scope_secret_scan_and_via(world: World):
    read_only, _ = grant_token(world, "anna", scope="cosmos:read")
    refused = call(
        world.app, read_only, "post_comment", target_type="run", target_id=world.a_run, body="hello"
    )
    assert "needs the cosmos:comment scope" in error(refused)

    token, _ = grant_token(world, "anna", name="Codex")
    secret = "ghp_" + "A1b2C3d4E5" * 3 + "abcdef"
    leaked = call(
        world.app, token, "post_comment", target_type="run", target_id=world.a_run, body=f"key {secret}"
    )
    message = error(leaked)
    assert "422" in message and "secret" in message and secret not in message
    # its own credential too, an API token (cos_) as well as an OAuth one: a transcript cannot make it post them
    for own in (world.anna_token, token):
        leaked = call(
            world.app, own, "post_comment", target_type="run", target_id=world.a_run, body=f"mine:\n{own}"
        )
        message = error(leaked)
        assert "422" in message and own not in message

    posted = ok(
        call(
            world.app,
            token,
            "post_comment",
            target_type="message",
            target_id=f"{world.a_sample}:branch-0:{world.long_seq}",
            body="The reviewer approved here.",
        )
    )["comment"]
    assert posted["via"] == "Codex" and posted["author"]["login"] == "anna"
    assert posted["url"].endswith(f"?branch=branch-0#msg-{world.long_seq}")
    listed = world.anna.get("/api/comments", params={"sample": world.a_sample}).json()["items"]
    assert any(c["id"] == posted["id"] and c["via"] == "Codex" for c in listed)
    # a range of messages (spec 08 part 8.1): stored lowest first, linked as the range
    ranged = ok(
        call(
            world.app,
            token,
            "post_comment",
            target_type="range",
            target_id=f"{world.a_sample}:branch-0:2-1",
            body="These two disagree.",
        )
    )["comment"]
    assert ranged["target_id"] == f"{world.a_sample}:branch-0:1-2"
    assert ranged["url"].endswith("?branch=branch-0#msg-1-2")
    on_sample = ok(call(world.app, token, "list_comments", sample=world.a_sample))["items"]
    assert [c["url"] for c in on_sample if c["id"] == ranged["id"]] == [ranged["url"]]
    by_api = ok(
        call(
            world.app,
            world.anna_token,
            "post_comment",
            target_type="run",
            target_id=world.a_run,
            body="via token",
        )
    )["comment"]
    assert by_api["via"] == "MCP"


def test_post_comment_is_rate_limited_per_grant(world: World):
    token, grant_id = grant_token(world, "anna", name="Busy agent")
    with Session(world.engine) as db:
        user_id = db.scalar(select(User.id).where(User.login == "anna"))
        assert user_id is not None
        project_id = db.scalar(select(Comment.project_id).limit(1))
        run_id = db.scalar(select(Comment.run_id).where(Comment.target_id == world.a_run).limit(1))
        db.add_all(
            Comment(
                project_id=project_id,
                author_id=user_id,
                target_type="run",
                target_id=world.a_run,
                run_id=run_id,
                body=f"note {i}",
                via="Busy agent",
                oauth_grant_id=grant_id,
            )
            for i in range(30)
        )
        db.commit()
    limited = call(
        world.app, token, "post_comment", target_type="run", target_id=world.a_run, body="one more"
    )
    assert "429" in error(limited)
    other, _ = grant_token(world, "anna", name="Calm agent")
    ok(call(world.app, other, "post_comment", target_type="run", target_id=world.a_run, body="fine"))


def test_post_comment_is_rate_limited_per_api_token(world: World):
    """A bearer API token (Claude Code, Codex, Cursor without OAuth) counts like a grant."""
    made = world.anna.post("/api/tokens", json={"name": "busy script"})
    assert made.status_code == 201, made.text
    busy = made.json()["token"]
    with Session(world.engine) as db:
        token_id = db.scalar(select(ApiToken.id).where(ApiToken.name == "busy script"))
        posted = ok(call(world.app, busy, "post_comment", target_type="run", target_id=world.a_run, body="1"))
        comment = db.get(Comment, posted["comment"]["id"])
        assert comment is not None and comment.api_token_id == token_id and comment.oauth_grant_id is None
        db.add_all(
            Comment(
                project_id=comment.project_id,
                author_id=comment.author_id,
                target_type="run",
                target_id=world.a_run,
                run_id=comment.run_id,
                body=f"note {i}",
                via="MCP",
                api_token_id=token_id,
            )
            for i in range(29)
        )
        db.commit()
    limited = call(world.app, busy, "post_comment", target_type="run", target_id=world.a_run, body="31st")
    assert "429" in error(limited)
    ok(call(world.app, world.anna_token, "post_comment", target_type="run", target_id=world.a_run, body="ok"))


# --- highlights -----------------------------------------------------------------------------


def test_add_highlight_proposes_and_list_highlights_lists(world: World):
    """`add_highlight` (cosmos:comment) proposes a highlight named by the app, which a person confirms in the
    web app; `list_highlights` (read-only) lists the board, and the proposals with `confirmed` (SPEC "v2:
    Researcher experience")."""
    read_only, _ = grant_token(world, "anna", scope="cosmos:read")
    refused = call(
        world.app, read_only, "add_highlight", sample=world.a_sample, branch="branch-0", seq_from=0
    )
    assert "needs the cosmos:comment scope" in error(refused)

    token, _ = grant_token(world, "anna", name="Codex")
    secret = "ghp_" + "A1b2C3d4E5" * 3 + "abcdef"
    leaked = error(
        call(
            world.app,
            token,
            "add_highlight",
            sample=world.a_sample,
            branch="branch-0",
            seq_from=0,
            note=secret,
        )
    )
    assert "422" in leaked and "secret" in leaked and secret not in leaked
    past = call(
        world.app, token, "add_highlight", sample=world.a_sample, branch="branch-0", seq_from=2**31 - 1
    )
    assert "422" in error(past)
    elsewhere = call(world.app, token, "add_highlight", sample=world.b_sample, branch="branch-0", seq_from=0)
    assert "not found" in error(elsewhere)

    made = ok(
        call(
            world.app,
            token,
            "add_highlight",
            sample=world.a_sample,
            branch="branch-0",
            seq_from=0,
            seq_to=1,
            tags=["#Realism-Break"],
            note="the auditor shows its hand",
        )
    )["highlight"]
    assert made["confirmed"] is False and made["via"] == "Codex" and made["author"]["login"] == "anna"
    assert made["tags"] == ["realism-break"] and (made["seq_from"], made["seq_to"]) == (0, 1)
    assert made["url"].endswith("#msg-0") and made["project"] == "default"
    with Session(world.engine) as db:
        said_by = db.scalar(
            select(Message.author).where(
                Message.sample_fk == world.a_sample, Message.branch_key == "branch-0", Message.seq == 0
            )
        )
    assert said_by and made["message_author"] == said_by  # who wrote the quoted message

    def ids(token: str, **arguments: Any) -> set[int]:
        return {h["id"] for h in ok(call(world.app, token, "list_highlights", **arguments))["items"]}

    assert made["id"] not in ids(token, tag="realism-break")  # the board counts confirmed ones only
    assert made["id"] in ids(token, tag="realism-break", confirmed="false")
    assert made["id"] in ids(world.anna_token, sample=world.a_sample, confirmed="any")
    listed = ok(call(world.app, token, "list_highlights", sample=world.a_sample, confirmed="any"))["items"]
    assert next(h for h in listed if h["id"] == made["id"])["message_author"] == said_by
    assert made["id"] not in ids(world.bert_token, confirmed="any")  # another project's member
    assert "not found" in error(call(world.app, world.bert_token, "list_highlights", run=world.a_run))
    confirmed = world.anna.post(f"/api/highlights/{made['id']}/confirm")
    assert confirmed.status_code == 200, confirmed.text
    assert made["id"] in ids(token, tag="realism-break", q="shows its hand")


def test_add_highlight_is_rate_limited(world: World):
    token, _ = grant_token(world, "anna", name="Eager agent")
    with Session(world.engine) as db:
        user_id = db.scalar(select(User.id).where(User.login == "anna"))
        sample = db.get(Sample, world.a_sample)
        assert user_id is not None and sample is not None
        run = db.get(Run, sample.run_id)
        assert run is not None
        db.add_all(
            Highlight(
                project_id=run.project_id,
                run_id=run.id,
                sample_id=sample.id,
                branch_key="branch-0",
                seq_from=0,
                seq_to=0,
                quote=f"quote {i}",
                author_id=user_id,
                via="Eager agent",
            )
            for i in range(tools.HIGHLIGHTS_PER_HOUR)
        )
        db.commit()
    try:
        limited = call(
            world.app, token, "add_highlight", sample=world.a_sample, branch="branch-0", seq_from=0
        )
        assert "429" in error(limited)
    finally:
        with Session(world.engine) as db:
            db.execute(delete(Highlight).where(Highlight.via == "Eager agent"))
            db.commit()


# --- prompts --------------------------------------------------------------------------------


def test_prompts(world: World):
    async def script(session: ClientSession) -> tuple[Any, ...]:
        listed = await session.list_prompts()
        triage = await session.get_prompt("triage_run", {"run": world.a_run})
        compare = await session.get_prompt("compare_branches", {"sample": str(world.a_sample)})
        try:
            await session.get_prompt("explain_sample", {"sample": "1"})
        except McpError as exc:
            missing: McpError | None = exc
        else:
            missing = None
        return listed, triage, compare, missing

    listed, triage, compare, missing = with_session(world.app, world.anna_token, script)
    assert {p.name for p in listed.prompts} == {"triage_run", "explain_sample", "compare_branches"}
    text = triage.messages[0].content.text
    assert f"get_health(run={world.a_run})" in text and "untrusted" in text
    assert f"get_branch_diff(sample={world.a_sample})" in compare.messages[0].content.text
    assert missing is not None and "question" in str(missing)


# --- rate limit -----------------------------------------------------------------------------


def test_mcp_calls_count_toward_the_rate_limit(settings: Settings, make_app, make_user, make_token):
    app = make_app(settings.model_copy(update={"rate_limit_per_minute": 3}))
    token = make_token(make_user("rita"))
    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json, text/event-stream"}
    ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    assert client.get("/api/runs", headers=headers).status_code == 200
    assert client.post("/mcp", json=ping, headers=headers).status_code == 200
    assert client.post("/mcp", json=ping, headers=headers).status_code == 200
    limited = client.post("/mcp", json=ping, headers=headers)
    assert limited.status_code == 429 and int(limited.headers["retry-after"]) >= 1
    assert client.get("/api/runs", headers=headers).status_code == 429


def test_mcp_off(settings: Settings, make_app, tmp_path: Path):
    """With COSMOS_MCP off, /mcp, the OAuth endpoints and the consent API are 404 for every method, also
    with the web app (whose catch-all answers GET) mounted."""
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>cosmos</title>")
    client = TestClient(make_app(settings.model_copy(update={"mcp": False, "web_dist": dist})))
    for path in (
        "/mcp",
        "/oauth/authorize",
        "/oauth/token",
        "/oauth/register",
        "/oauth/revoke",
        "/api/oauth/consent",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/.well-known/openid-configuration",
    ):
        for method in ("GET", "POST", "DELETE"):
            assert client.request(method, path).status_code == 404, (method, path)
    assert client.get("/oauth/consent").text.startswith("<!doctype html>")  # the page; its API is gone
    assert "COSMOS_MCP is off" in client.get("/llms.txt").text


# --- the size cap (pure) --------------------------------------------------------------------


def test_fit_cuts_a_page_and_its_cursor_continues():
    items = [{"n": i, "text": "y" * 1000, "url": f"u{i}"} for i in range(100)]
    result = registry.fit({"items": items, "total": 100}, registry.offset_cursor("list_runs", 0, 100))
    assert registry.size(result) <= registry.MAX_RESULT_CHARS
    kept = len(result["items"])
    assert 10 < kept < 100 and "truncated" not in result
    assert registry.decode_cursor("list_runs", result["next_cursor"]) == {"o": kept}
    last = registry.fit({"items": items[:3], "total": 3}, registry.offset_cursor("list_runs", 0, 3))
    assert last["next_cursor"] is None


def test_fit_shrinks_what_cannot_be_paged():
    huge = {"text": "z" * 100_000, "list": list(range(10_000)), "n": 1}
    result = registry.fit(huge)
    assert registry.size(result) <= registry.MAX_RESULT_CHARS
    assert result["truncated"] is True and result["n"] == 1 and result["text"].startswith("zzz")
    one_huge_item = {"items": [{"text": "q" * 100_000, "url": "u"}], "total": 2}
    paged = registry.fit(one_huge_item, registry.offset_cursor("get_messages", 0, 2))
    assert registry.size(paged) <= registry.MAX_RESULT_CHARS
    assert paged["truncated"] is True and paged["items"][0]["url"] == "u"
    assert registry.decode_cursor("get_messages", paged["next_cursor"]) == {"o": 1}
