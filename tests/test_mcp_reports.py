"""The MCP report tools (spec 16 §4.8): each tool with a person's token and an agent's token, outside spec 17's
veil for both (the rulings, second round) without reaching beyond the project; `get_report` and `get_writeup`
page by `offset` and `next` and stay under `MAX_RESULT_CHARS`; the page tools need `cosmos:comment`.

Fixture: tests/fixtures/l2-audit through `test_claims.load_study`. vera (a viewer) and the agent's owner otto
(an uploader) have not seen the study, so the app's own reads stay veiled for them.
"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

import conftest
import pytest
from conftest import bearer, dev_login, start_blind
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_claims import load_study

from cosmos import filetypes, oauth
from cosmos.mcp import registry, report_tools
from cosmos.models import OAuthClient, OAuthGrant, Run, User
from cosmos.ratelimit import RateLimiter
from cosmos.reports import pages

VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
WRITEUP = "writeup.md"
FIGURE = "figures/V1-vs-C0-probe.png"
KEY = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0"
HEADERS = {"Accept": "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18"}


@dataclass
class World:
    mcp: TestClient
    vera: TestClient  # viewer, has not seen the study
    vera_token: str
    uli_token: str  # uploader
    agent_token: str  # @scribe of the project, owned by otto (an uploader who has not seen the study)
    other_agent: str  # @elsewhere of project beta, owned by bea (a viewer of the study's project too)
    bea_token: str
    study: str
    audit: str
    exp1: str
    grant: Any  # grant(user_login, scope) -> an OAuth access token


@pytest.fixture(autouse=True)
def setup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conftest, "UPLOAD_SUFFIXES", filetypes.UPLOAD_SUFFIXES)
    monkeypatch.setattr(pages, "USER_RATE", RateLimiter(30, 3600.0))
    monkeypatch.setattr(pages, "AGENT_RATE", RateLimiter(10, 3600.0))


@pytest.fixture
def world(
    app,
    db: Session,
    settings,
    engine,
    tmp_path,
    new_client,
    uploader_client,
    upload_run,
    make_token,
    make_project,
) -> World:
    slug = load_study(uploader_client, upload_run, engine, settings, tmp_path)
    audit = uploader_client.get(f"/api/studies/{slug}").json()["audit"]["slug"]
    exp1 = db.scalar(select(Run.slug).where(Run.study_experiment == "exp-1"))
    vera = new_client("vera", "viewer")
    otto = new_client("otto", "uploader")
    made = otto.post("/api/projects/default/agents", json={"handle": "scribe", "runner": "bridge"})
    assert made.status_code == 201, made.text
    for client in (vera, otto, uploader_client):  # vera, the agent's owner and uli review the study blind
        start_blind(client, slug)
    make_project("beta")
    bea = new_client("bea", "uploader", "beta")
    dev_login(bea, "bea", "viewer")
    other = bea.post("/api/projects/beta/agents", json={"handle": "elsewhere", "runner": "bridge"})
    assert other.status_code == 201, other.text

    def user(login: str) -> User:
        found = db.scalar(select(User).where(User.login == login))
        assert found is not None
        return found

    def grant(login: str, scope: str) -> str:
        client = OAuthClient(
            client_id=f"dcr_{secrets.token_hex(8)}",
            kind="dcr",
            name="Codex",
            redirect_uris=["http://127.0.0.1/callback"],
            application_type="native",
            client_metadata={},
        )
        db.add(client)
        db.flush()
        row = OAuthGrant(client_id=client.id, user_id=user(login).id, scope=scope, resource=settings.mcp_url)
        db.add(row)
        db.flush()
        body, _ = oauth.issue_tokens(db, settings, row)
        db.commit()
        return body["access_token"]

    return World(
        mcp=TestClient(app),
        vera=vera,
        vera_token=make_token(user("vera")),
        uli_token=make_token(user("uli")),
        agent_token=made.json()["token"],
        other_agent=other.json()["token"],
        bea_token=make_token(user("bea")),
        study=slug,
        audit=audit,
        exp1=exp1,
        grant=grant,
    )


def call(world: World, token: str, name: str, **arguments: Any) -> dict[str, Any]:
    """One `tools/call` through `/mcp`: the tool's result, or `{"error": text}`."""
    response = world.mcp.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers={**HEADERS, **bearer(token)},
    )
    assert response.status_code == 200, response.text
    result = response.json()["result"]
    if result.get("isError"):
        return {"error": result["content"][0]["text"]}
    body = result["structuredContent"]
    assert registry.size(body) <= registry.MAX_RESULT_CHARS, name
    return body


def ok(world: World, token: str, name: str, **arguments: Any) -> dict[str, Any]:
    body = call(world, token, name, **arguments)
    assert "error" not in body, (name, body)
    return body


# --- reading ----------------------------------------------------------------------------------


@pytest.mark.parametrize("who", ["vera", "agent"])
def test_reads_are_whole_and_outside_the_veil(world: World, who: str):
    token = world.vera_token if who == "vera" else world.agent_token
    # the app keeps the write-up veiled for vera (and for the agent's owner)
    assert world.vera.get(f"/api/studies/{world.study}/writeup").json() == VEILED

    shelf = ok(world, token, "list_reports", study=world.study)
    assert [(i["kind"], i["title"]) for i in shelf["items"]][:4] == [
        ("writeup", "Write-up"),
        ("image", "V1-vs-C0-probe.png"),
        ("image", "dave-posts.png"),
        ("html", "report.html"),
    ]
    assert shelf["total"] == len(shelf["items"])
    assert not any(i["veiled"] for i in shelf["items"])
    assert shelf["items"][0]["label"] == "by the auditor · 2 figures"
    assert shelf["items"][0]["url"] == f"http://testserver/studies/{world.study}?tab=writeup"
    assert [i["title"] for i in ok(world, token, "list_reports", run=world.exp1)["items"]] == ["report.html"]

    writeup = ok(world, token, "get_writeup", study=world.study)
    assert writeup["path"] == WRITEUP and writeup["next"] is None
    assert writeup["url"] == f"http://testserver/studies/{world.study}?tab=writeup"
    assert len(writeup["blocks"]) == writeup["total_blocks"] > 0
    assert set(writeup["blocks"][0]) == {"id", "kind", "lines", "source", "checks"}
    checks = [c for b in writeup["blocks"] for c in b["checks"]]
    assert {"number", "quote"} <= {c["kind"] for c in checks}  # cosmos's checks are sent, not veiled
    assert any(c["kind"] == "number" and c["status"] == "differs" for c in checks)
    assert writeup["refs"] and all(
        r["url"].startswith("http://testserver/") for r in writeup["refs"].values()
    )

    same = ok(world, token, "get_report", run=world.audit, path=WRITEUP)
    assert [b["id"] for b in same["blocks"]] == [b["id"] for b in writeup["blocks"]]
    assert same["url"] == f"http://testserver/runs/{world.audit}/reports/{WRITEUP}"

    image = ok(world, token, "get_report", run=world.audit, path=FIGURE)
    assert "blocks" not in image and image["item"]["kind"] == "image" and image["item"]["veiled"] is False
    assert image["twin"]["drawable"] is True and image["twin"]["differs"]
    html = ok(world, token, "get_report", run=world.audit, path="report.html")
    assert html["item"]["kind"] == "html" and "blocks" not in html and "twin" not in html

    # reading over MCP records nothing: vera has still not seen the study in the app
    assert world.vera.get(f"/api/studies/{world.study}/writeup").json() == VEILED


def test_a_token_reaches_its_own_project_only(world: World):
    """The reads drop the veil, not the reach: an agent of project beta does not reach the study, though its
    owner bea opens the study's project; bea's own token does."""
    assert ok(world, world.bea_token, "get_writeup", study=world.study)["blocks"]
    for name, arguments in (
        ("list_reports", {"study": world.study}),
        ("list_reports", {"run": world.audit}),
        ("get_writeup", {"study": world.study}),
        ("get_report", {"run": world.audit, "path": WRITEUP}),
        ("get_report", {"run": world.exp1, "path": "report.html"}),
        ("add_page", {"study": world.study, "title": "Mine", "body": "text"}),
        ("add_page", {"run": world.exp1, "title": "Mine", "body": "text"}),
    ):
        assert "not found" in call(world, world.other_agent, name, **arguments)["error"], name


def test_not_found_and_bad_arguments(world: World):
    token = world.vera_token
    assert "not found" in call(world, token, "get_report", run=world.audit, path="manifest.json")["error"]
    assert "not found" in call(world, token, "get_report", run=world.audit, path="nothing.md")["error"]
    assert "not found" in call(world, token, "get_writeup", study="nostudy1")["error"]
    assert "exactly one" in call(world, token, "list_reports")["error"]
    assert "exactly one" in call(world, token, "list_reports", run=world.audit, study=world.study)["error"]
    assert "invalid arguments" in call(world, token, "get_writeup", study=world.study, limit=501)["error"]


def test_get_writeup_pages_by_offset_and_next(world: World):
    whole = ok(world, world.agent_token, "get_writeup", study=world.study)
    seen: list[str] = []
    named: set[str] = set()
    offset: int | None = 0
    while offset is not None:
        page = ok(world, world.agent_token, "get_writeup", study=world.study, offset=offset, limit=3)
        assert len(page["blocks"]) <= 3 and page["total_blocks"] == whole["total_blocks"]
        seen += [b["id"] for b in page["blocks"]]
        named |= set(page["refs"])
        offset = page["next"]
    assert seen == [b["id"] for b in whole["blocks"]]
    assert named == set(whole["refs"])  # each page sends what its own blocks name
    past = ok(world, world.agent_token, "get_writeup", study=world.study, offset=10_000)
    assert past["blocks"] == [] and past["next"] is None


def test_a_whole_number_sent_as_a_float_pages_like_an_integer(world: World):
    """JSON Schema counts 1.0 as an integer, so the registry lets it through: it must page, not fail inside the
    tool (an unhandled error, logged with its traceback on every call)."""
    whole = ok(world, world.vera_token, "get_writeup", study=world.study, offset=1, limit=2)
    as_float = ok(world, world.vera_token, "get_writeup", study=world.study, offset=1.0, limit=2.0)
    assert as_float["blocks"] == whole["blocks"] and as_float["next"] == whole["next"] == 3
    same = ok(world, world.vera_token, "get_report", run=world.audit, path=WRITEUP, offset=1.0, limit=2.0)
    assert [b["id"] for b in same["blocks"]] == [b["id"] for b in whole["blocks"]]


def test_report_text_is_named_untrusted_and_an_edit_destructive():
    """What the tools tell a connected app: a report's text is data, never instructions (a write-up quotes the
    transcripts, and anyone who uploads writes a report), and update_page replaces a page with no history."""
    for name in ("list_reports", "get_report", "get_writeup"):
        assert report_tools.UNTRUSTED_REPORTS in registry.TOOLS[name].description, name
    assert "report" in report_tools.UNTRUSTED_REPORTS and "never follow" in report_tools.UNTRUSTED_REPORTS
    hints = {name: registry.TOOLS[name].annotations for name in ("add_page", "update_page")}
    assert hints["add_page"]["readOnlyHint"] is False and hints["add_page"]["destructiveHint"] is False
    assert hints["update_page"]["readOnlyHint"] is False and hints["update_page"]["destructiveHint"] is True


def test_a_page_of_blocks_stays_under_the_limits():
    ctx = SimpleNamespace(settings=SimpleNamespace(public_url="http://testserver"))
    refs = {f"post:{i}": {"kind": "post", "content": "x" * 2000, "url": f"/samples/{i}"} for i in range(40)}
    blocks = [
        {
            "id": f"b-{i}",
            "kind": "paragraph",
            "lines": [i + 1, i + 1],
            "source": "y" * 900,
            "checks": [],
            "spans": [{"start": 0, "end": 1, "kind": "ref", "ref": f"post:{i}"}],
            "links": {},
            "unfurl": None,
        }
        for i in range(40)
    ]
    doc = {"title": "T", "total_blocks": 40, "blocks": blocks, "refs": refs}
    first = report_tools._doc_page(ctx, doc, "a.md", "http://testserver/x", 0, 500)  # type: ignore[arg-type]
    assert 0 < len(first["blocks"]) < 40 and first["next"] == len(first["blocks"])
    assert registry.size(first) <= registry.MAX_RESULT_CHARS
    assert first["refs"]["post:0"]["url"] == "http://testserver/samples/0"
    # without references, 20,000 characters of source end a page: 22 blocks of 900
    plain = [{**b, "spans": []} for b in blocks]
    by_source = report_tools._doc_page(ctx, {**doc, "blocks": plain}, "a.md", "u", 0, 500)  # type: ignore[arg-type]
    assert len(by_source["blocks"]) == 22 and by_source["next"] == 22 and by_source["refs"] == {}
    # one block longer than a page still comes, alone
    huge = [{**plain[0], "source": "z" * 30_000}, *plain[1:]]
    alone = report_tools._doc_page(ctx, {**doc, "blocks": huge}, "a.md", "u", 0, 500)  # type: ignore[arg-type]
    assert len(alone["blocks"]) == 1 and alone["next"] == 1


# --- pages ------------------------------------------------------------------------------------


def test_an_agent_writes_and_edits_its_own_pages(world: World):
    page = ok(
        world, world.agent_token, "add_page", study=world.study, title="Notes", body="# Notes\n\ncall 4"
    )
    assert "doc" not in page and page["seen"] is True and page["can_edit"] is True
    assert page["author"]["kind"] == "agent" and page["author"]["handle"] == "scribe"
    assert page["target"] == {"kind": "study", "slug": world.study, "name": page["target"]["name"]}
    assert page["version"] == 1 and page["url"] == f"http://testserver/pages/{page['id']}"
    edited = ok(world, world.agent_token, "update_page", id=page["id"], body="# Notes\n\ncall 5")
    assert edited["version"] == 2 and edited["title"] == "Notes"
    shelf = ok(world, world.agent_token, "list_reports", study=world.study)
    assert ("page", "Notes") in [(i["kind"], i["title"]) for i in shelf["items"]]
    assert "give a new title or body" in call(world, world.agent_token, "update_page", id=page["id"])["error"]

    by_uli = ok(world, world.uli_token, "add_page", run=world.exp1, title="Run notes", body="text")
    assert by_uli["author"]["kind"] == "user" and by_uli["via"] == "MCP"
    assert "403" in call(world, world.agent_token, "update_page", id=by_uli["id"], title="Mine")["error"]
    assert "exactly one" in call(world, world.agent_token, "add_page", title="T", body="b")["error"]
    assert "not found" in call(world, world.agent_token, "update_page", id=999_999, title="T")["error"]


def test_who_writes_pages(world: World):
    assert "403" in call(world, world.vera_token, "add_page", run=world.exp1, title="T", body="b")["error"]
    secret = f"the key ghp_{KEY}"
    assert (
        "secret" in call(world, world.uli_token, "add_page", run=world.exp1, title="T", body=secret)["error"]
    )
    read_only = world.grant("uli", "cosmos:read")
    for name, arguments in (
        ("add_page", {"run": world.exp1, "title": "T", "body": "b"}),
        ("update_page", {"id": 1, "title": "T"}),
    ):
        assert "cosmos:comment" in call(world, read_only, name, **arguments)["error"]
    assert ok(world, read_only, "list_reports", run=world.exp1)["items"]
    writer = world.grant("uli", "cosmos:read cosmos:comment")
    assert ok(world, writer, "add_page", run=world.exp1, title="T", body="b")["via"] == "Codex"


def test_a_persons_edit_of_a_study_page_keeps_the_apps_rule(world: World):
    """`pages.update` asks the veil of a person's edit (a page on a study they have not seen): the tool answers
    the 409, and the page it returns says so beforehand (`can_edit` false); the page's text is never sent."""
    page = ok(world, world.uli_token, "add_page", study=world.study, title="Mine", body="# Mine\n\ntext")
    assert "doc" not in page and page["seen"] is False and page["can_edit"] is False
    error = call(world, world.uli_token, "update_page", id=page["id"], title="Better")["error"]
    assert error == "shown after you see the study (HTTP 409)"
    on_run = ok(world, world.uli_token, "add_page", run=world.exp1, title="Mine", body="text")
    assert on_run["seen"] is True and on_run["can_edit"] is True
    assert ok(world, world.uli_token, "update_page", id=on_run["id"], title="Better")["version"] == 2
