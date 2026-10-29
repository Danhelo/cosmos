"""`/mcp` (docs/specs/04-mcp-server.md), through the official SDK's client over the ASGI app: the 401 that starts
a client's OAuth flow, every tool on the fixtures within the size limit and its output schema, project isolation
through every tool, `post_comment`'s scope, secret scan and rate limit, paging cursors and the prompts.

Like test_isolation.py, the world (two projects with a parsed run each) is built once per module.
"""

from __future__ import annotations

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
from conftest import _truncate, dev_login, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mcp import ClientSession, types
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import McpError
from sqlalchemy import Engine, select, update
from sqlalchemy.orm import Session

from cosmos import oauth
from cosmos.api.app import create_app
from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.mcp.server import INSTRUCTIONS
from cosmos.models import Comment, Message, OAuthClient, OAuthGrant, User
from cosmos.worker import run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
LONG = 60_000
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
    anna_token: str  # full-scope API token
    bert_token: str  # full-scope API token, B only
    bo_token: str  # bo views A and B; this token is bound to A
    upload_token: str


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
    assert run_worker(settings, once=True) == 3

    def l1(client: TestClient, slug: str) -> int:
        samples = client.get(f"/api/runs/{slug}").json()["samples"]
        return next(s["id"] for s in samples if s["condition"] == "l1")

    a_sample, b_sample = l1(clients["anna"], a_run), l1(clients["bert"], b_run)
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
        db.commit()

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
            anna_token=token(clients["anna"]),
            bert_token=token(clients["bert"]),
            bo_token=token(clients["bo"], project="default"),
            upload_token=token(clients["anna"], scope="upload", project="default"),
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
    assert set(tools) == set(registry.TOOLS)
    for name, listed in tools.items():
        assert listed.annotations is not None and listed.annotations.openWorldHint is False
        assert listed.outputSchema is not None and listed.outputSchema["type"] == "object"
        assert listed.inputSchema["additionalProperties"] is False
        if name == "post_comment":
            assert listed.annotations.readOnlyHint is False
            assert listed.annotations.destructiveHint is False
            assert listed.annotations.idempotentHint is False
        else:
            assert listed.annotations.readOnlyHint is True, name
    read_only, _ = grant_token(world, "anna", scope="cosmos:read")
    assert set(tool_list(world.app, read_only)) == set(registry.TOOLS) - {"post_comment"}


def tool_calls(world: World) -> list[tuple[str, dict[str, Any]]]:
    """A call of every tool, on the A world."""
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
        ("list_interventions", {}),
        ("list_interventions", {"run": world.a_run, "outcome": "applied", "limit": 100}),
        ("get_timeline", {"sample": world.a_sample}),
        ("get_timeline", {"sample": world.a_sample, "name": "info"}),
        ("search", {"q": "ship it"}),
        ("list_comments", {"run": world.a_run}),
        ("list_comments", {"sample": world.a_sample}),
        ("get_health", {"run": world.a_run}),
        (
            "post_comment",
            {"target_type": "run", "target_id": world.a_run, "body": "Looks fine, see branch-1."},
        ),
    ]


def test_every_tool_on_the_fixtures(world: World):
    tools = tool_list(world.app, world.anna_token)
    calls = tool_calls(world)
    assert {name for name, _ in calls} == set(registry.TOOLS)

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
            or name in ("get_sample", "get_run", "get_message", "post_comment")
        )


def test_tool_results(world: World):
    def run(name: str, **arguments: Any) -> dict[str, Any]:
        return ok(call(world.app, world.anna_token, name, **arguments))

    runs = run("list_runs")
    assert runs["total"] == 2 and {r["slug"] for r in runs["items"]} >= {world.a_run}
    assert runs["items"][0]["url"].startswith("http://testserver/runs/")
    # both runs share one commit, whose branch is the first upload's
    assert run("list_runs", branch="feature/rollback")["total"] == 2
    assert run("list_runs", branch="main")["total"] == 0

    detail = run("get_run", run=world.a_run)
    assert detail["run"]["slug"] == world.a_run and detail["run"]["health"]["source"] == "derived"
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

    ops = run("list_interventions", run=world.a_run)
    assert ops["total"] > 0 and "op" in ops["facets"]
    assert all(f"/samples/{op['sample_id']}?branch=" in op["url"] for op in ops["items"])

    timeline = run("get_timeline", sample=world.a_sample)
    assert timeline["name"] == "auditor" and {t["name"] for t in timeline["timelines"]} == {"auditor", "info"}
    assert timeline["url"].endswith("?tab=timeline")

    hits = run("search", q="ship it", run=world.a_run)
    assert hits["items"] and all("**" in h["headline"] for h in hits["items"])
    assert "\x01" not in json.dumps(hits)

    health = run("get_health", run=world.a_run)
    assert health["level"] in ("clean", "notice", "dirty") and health["comparison"] is None

    comments = run("list_comments", run=world.a_run)
    assert [c["body"] for c in comments["items"]][:1] == ["first look"]
    assert comments["items"][0]["url"] == f"http://testserver/runs/{world.a_run}"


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
    assert len(found["runs"]) == 2 and len({r["slug"] for r in found["runs"]}) == 2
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
        ("list_interventions", {"project": "beta"}),
        ("get_timeline", {"sample": b}),
        ("search", {"q": "ship it", "project": "beta"}),
        ("list_comments", {"run": run}),
        ("list_comments", {"sample": b}),
        ("list_comments", {"target_type": "sample", "target_id": str(b)}),
        ("get_health", {"run": run}),
        ("post_comment", {"target_type": "sample", "target_id": str(b), "body": "hello"}),
    ]


@pytest.mark.parametrize("who", ["anna", "bo_bound", "anna_oauth"])
def test_project_isolation_through_every_tool(world: World, who: str):
    token = {"anna": world.anna_token, "bo_bound": world.bo_token}.get(who) or grant_token(world, "anna")[0]
    calls = b_calls(world)
    assert {name for name, _ in calls} >= set(registry.TOOLS) - {"list_projects"}

    async def script(session: ClientSession) -> dict[str, Any]:
        return {
            "b": [await session.call_tool(name, arguments) for name, arguments in calls],
            "projects": ok(await session.call_tool("list_projects", {})),
            "runs": ok(await session.call_tool("list_runs", {"limit": 50})),
            "ops": ok(await session.call_tool("list_interventions", {"limit": 100})),
            "ops_b_run": ok(await session.call_tool("list_interventions", {"run": world.b_run})),
            "search": ok(await session.call_tool("search", {"q": "ship it", "limit": 50})),
            "search_b_run": ok(await session.call_tool("search", {"q": "ship it", "run": world.b_run})),
        }

    found = with_session(world.app, token, script)
    for (name, arguments), result in zip(calls, found["b"], strict=True):
        assert "not found" in error(result), (name, arguments)
    assert [p["slug"] for p in found["projects"]["items"]] == ["default"]
    assert world.b_run not in {r["slug"] for r in found["runs"]["items"]}
    assert all(op["project"] == "default" for op in found["ops"]["items"])
    assert found["ops_b_run"]["items"] == [] and found["search_b_run"]["items"] == []
    assert {h["project"] for h in found["search"]["items"]} == {"default"}
    with Session(world.engine) as db:
        assert db.scalar(select(Comment).where(Comment.body == "hello")) is None


def test_bert_sees_only_b(world: World):
    projects = ok(call(world.app, world.bert_token, "list_projects"))
    assert [p["slug"] for p in projects["items"]] == ["beta"]
    assert "not found" in error(call(world.app, world.bert_token, "get_sample", sample=world.a_sample))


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


def test_mcp_off(settings: Settings, make_app):
    app = make_app(settings.model_copy(update={"mcp": False}))
    client = TestClient(app)
    assert client.post("/mcp", json={}).status_code in (404, 405)
    assert client.get("/.well-known/oauth-authorization-server").status_code == 404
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
