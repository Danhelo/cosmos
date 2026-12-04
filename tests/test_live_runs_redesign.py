"""Live runs where the redesign's pages and agents meet them (spec 21; spec 20, rule R15): a run that is
live until it is ready is hidden from apps (agent tokens, hosted agents, every MCP caller) and share links on
every path the redesign added: asks, the agents' inbox, reports, pages and a document's refs. Home puts it
first for members, and a live sample takes no new message or range thread, by whatever route."""

# ruff: noqa: F811 (live is a fixture of test_live_runs)

from __future__ import annotations

import hashlib
from datetime import timedelta
from typing import Any

import pytest
from conftest import bearer, collect_files, project_id, upload
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session
from test_home import add_run
from test_live_runs import (  # noqa: F401 (live and settings are fixtures)
    FIXTURES,
    Live,
    live,
    principals,
    run_row,
    settings,
    tool,
)

from cosmos import worker
from cosmos.agents import inbox, mentions
from cosmos.config import Settings
from cosmos.mcp import registry
from cosmos.models import Agent, Job, Mention, Study
from cosmos.worker import run_worker


def ask(http: TestClient, context_type: str, context_id: str, body: str = "@triage what now?") -> Any:
    return http.post(
        "/api/asks",
        json={
            "project": "default",
            "agent": "triage",
            "context_type": context_type,
            "context_id": context_id,
            "context_url": "/",
            "body": body,
        },
    )


def hook(http: TestClient) -> None:
    patched = http.patch(
        "/api/projects/default/agents/triage",
        json={"settings": {"webhook_url": "https://hooks.example.org/c"}},
    )
    assert patched.status_code == 200, patched.text


# --- asks about a hidden live run --------------------------------------------------------------


def test_an_ask_about_a_live_run_is_held_from_its_agent(
    live: Live, uploader_client: TestClient, db: Session, settings: Settings
):
    """An ask's comments carry no run, so the hold reads the ask's context: the agent is not handed an ask
    about a hidden live run (its slug and name would come along) until the run is ready."""
    slug = live.run["run_slug"]
    made = ask(uploader_client, "run", slug)
    assert made.status_code == 201, made.text
    agent = db.get(Agent, live.agent_id)
    items = inbox.take(db, settings, agent)
    assert items == [], [(i["run"], i["ask"]["context"]["label"]) for i in items]
    assert db.scalar(select(Mention.status)) == "pending"

    run = run_row(db, slug)
    run.status = "ready"
    db.commit()
    worker._on_run_ready(db, settings, run)
    items = inbox.take(db, settings, agent)
    assert [(i["run"], i["ask"]["context"]["label"]) for i in items] == [(slug, "live one")]


def test_asks_about_a_live_sample_are_not_pushed(
    live: Live, uploader_client: TestClient, db: Session, settings: Settings
):
    """Nor pushed: an ask about a sample, a branch or a message of the live run waits as one about the run
    does, an ask about the project goes out at once, and each held one is pushed once when the run is ready."""
    hook(uploader_client)
    sample = live.sample.id
    page = uploader_client.post(
        "/api/pages", json={"run": live.run["run_slug"], "title": "Watching", "body": "One paragraph."}
    )
    assert page.status_code == 201, page.text
    block = f"page:{page.json()['id']}#{page.json()['doc']['blocks'][0]['id']}"
    for context_type, context_id in (
        ("sample", str(sample)),
        ("branch", f"{sample}:branch-0"),
        ("block", block),  # a block of a page on the live run
    ):
        made = ask(uploader_client, context_type, context_id)
        assert made.status_code == 201, made.text
    webhooks = select(func.count()).select_from(Job).where(Job.kind == mentions.AGENT_WEBHOOK)
    assert db.scalar(webhooks) == 0
    assert ask(uploader_client, "project", "default").status_code == 201
    assert db.scalar(webhooks) == 1  # the project is no live run

    run = run_row(db, live.run["run_slug"])
    run.status = "ready"
    db.commit()
    assert mentions.release_held(db, run) == 3
    db.commit()
    assert db.scalar(webhooks) == 4


def test_moving_an_ask_into_a_message_thread_of_a_live_sample_is_refused(
    live: Live, uploader_client: TestClient, db: Session
):
    """A new message or range thread on a live sample is 409 (spec 21 §5.4), also when moving an ask would
    make it."""
    made = ask(uploader_client, "project", "default", body="what now?")
    assert made.status_code == 201, made.text
    ask_id = made.json()["ask"]["id"]
    db.execute(update(Mention).values(status="answered"))
    db.commit()
    for target_type, target_id in (
        ("message", f"{live.sample.id}:branch-0:2"),
        ("range", f"{live.sample.id}:branch-0:1-2"),
    ):
        moved = uploader_client.post(
            f"/api/asks/{ask_id}/move", json={"target_type": target_type, "target_id": target_id}
        )
        assert moved.status_code == 409, (target_type, moved.status_code, moved.text)


def test_held_mentions_do_not_starve_the_inbox(
    live: Live, uploader_client: TestClient, app: FastAPI, db: Session, settings: Settings
):
    """The mentions held on a hidden live run do not use up the inbox's limit: a newer mention on a ready run
    is handed out past them."""
    slug = live.run["run_slug"]
    held = uploader_client.post(
        "/api/comments", json={"target_type": "run", "target_id": slug, "body": "@triage live one"}
    )
    assert held.status_code == 201, held.text
    ready = upload(uploader_client, FIXTURES / "rollback", {})
    run_worker(app.state.settings, once=True)
    assert run_row(db, ready).status == "ready"
    posted = uploader_client.post(
        "/api/comments", json={"target_type": "run", "target_id": ready, "body": "@triage ready one"}
    )
    assert posted.status_code == 201, posted.text
    agent = db.get(Agent, live.agent_id)
    items = inbox.take(db, settings, agent, limit=1)
    assert [i["run"] for i in items] == [ready]


def test_members_thread_lists_on_a_live_run(live: Live, uploader_client: TestClient):
    slug = live.run["run_slug"]
    for target_type, target_id in (("run", slug), ("sample", str(live.sample.id))):
        posted = uploader_client.post(
            "/api/comments", json={"target_type": target_type, "target_id": target_id, "body": "hm"}
        )
        assert posted.status_code == 201, posted.text
    for params in ({"project": "default"}, {"run": slug}, {"sample": live.sample.id}):
        listed = uploader_client.get("/api/threads", params=params)
        assert listed.status_code == 200, listed.text
    # replies and new message threads on the live sample are refused (spec 21 §5.4)
    refused = uploader_client.post(
        "/api/comments",
        json={"target_type": "message", "target_id": f"{live.sample.id}:branch-0:1", "body": "x"},
    )
    assert refused.status_code == 409


# --- reports, pages and a document's refs -------------------------------------------------------

NOTES = "notes.md"
REPORT = "report.html"


def agent_client(app: FastAPI, uploader_client: TestClient, handle: str = "scribe") -> TestClient:
    """A REST client with a new agent's own token (an app caller)."""
    made = uploader_client.post("/api/projects/default/agents", json={"handle": handle, "runner": "bridge"})
    assert made.status_code == 201, made.text
    return TestClient(app, headers=bearer(made.json()["token"]))


def upload_with(client: TestClient, extra: dict[str, bytes], manifest: dict[str, Any]) -> str:
    """Upload the rollback fixture plus `extra` files (Markdown, HTML), finished; returns the slug."""
    files = {**collect_files(FIXTURES / "rollback"), **extra}
    by_sha = {hashlib.sha256(data).hexdigest(): data for data in files.values()}
    body = {
        "manifest": manifest,
        "files": [
            {"path": p, "sha256": hashlib.sha256(d).hexdigest(), "size": len(d)} for p, d in files.items()
        ],
    }
    response = client.post("/api/uploads", json=body)
    assert response.status_code in (200, 201), response.text
    slug = response.json()["run_slug"]
    for sha in response.json()["missing"]:
        put = client.put(f"/api/uploads/{slug}/blobs/{sha}", content=by_sha[sha])
        assert put.status_code == 204, put.text
    done = client.post(f"/api/uploads/{slug}/finish")
    assert done.status_code == 200, done.text
    return slug


def refs_body(live: Live) -> str:
    slug, sample = live.run["run_slug"], live.sample.id
    return (
        "# Notes\n\n"
        f"See [the live run](/runs/{slug}).\n\n"
        f"And [this sample](/samples/{sample}).\n\n"
        f"And [this message](/samples/{sample}?branch=branch-0#msg-1).\n"
    )


def leaked(payload: Any, live: Live) -> list[str]:
    """What of the hidden live run the payload names: its slug, its run name, its messages' text."""
    text = str(payload)
    found = [w for w in (live.run["run_slug"], "zebra crossing", "live one") if w in text]
    return found


# --- a running live run: no files yet ---------------------------------------------------------


def test_mcp_list_reports_of_a_running_live_run_is_not_found(
    live: Live, app: FastAPI, db: Session, uploader_client: TestClient
):
    """`list_reports` answers "not found" for a hidden live run, as get_run and every other run tool do: an
    empty shelf would say the slug is a run."""
    assert uploader_client.get(f"/api/runs/{live.run['run_slug']}/reports").status_code == 200  # members
    slug = live.run["run_slug"]
    answered = {}
    for name, principal in principals(live, db).items():
        try:
            answered[name] = tool(app, principal, "list_reports", run=slug)
        except registry.ToolError:
            pass
    assert answered == {}, answered


# --- an adopted live run, still being parsed: its files are there -----------------------------


@pytest.fixture
def adopted(live: Live, uploader_client: TestClient, db: Session) -> str:
    """The live run adopted by an upload that carries a Markdown file and an HTML report, finished but not
    parsed: `queued` with `runs.live` set, so live until ready."""
    slug = upload_with(
        uploader_client,
        {
            NOTES: b"# Secret plan\n\nThe zebra crossing is here.\n",
            REPORT: b"<html><p>zebra crossing</p></html>",
        },
        {"live_run": live.run["run_slug"]},
    )
    assert slug == live.run["run_slug"]
    run = run_row(db, slug)
    db.refresh(run)
    assert run.status == "queued" and run.live is not None
    return slug


def test_mcp_get_report_of_an_adopted_live_run_is_not_found(
    adopted: str, live: Live, app: FastAPI, db: Session
):
    """The adopted run (still `queued`, so live until ready) serves no MCP caller its Markdown report."""
    answered = {}
    for name, principal in principals(live, db).items():
        try:
            answered[name] = leaked(tool(app, principal, "get_report", run=adopted, path=NOTES), live)
        except registry.ToolError:
            pass
    assert answered == {}, answered


# --- pages --------------------------------------------------------------------------------------


def test_an_app_reads_no_page_on_a_live_run(live: Live, app: FastAPI, uploader_client: TestClient):
    """A member's page on a hidden live run is not found for an agent's token: its target would name the
    run."""
    slug = live.run["run_slug"]
    made = uploader_client.post(
        "/api/pages", json={"run": slug, "title": "Watching", "body": "zebra crossing"}
    )
    assert made.status_code == 201, made.text
    agent = agent_client(app, uploader_client)
    read = agent.get(f"/api/pages/{made.json()['id']}")
    assert read.status_code == 404, leaked(read.json(), live)


def test_a_page_on_a_ready_run_does_not_resolve_refs_to_a_live_run_for_an_app(
    live: Live, app: FastAPI, uploader_client: TestClient, db: Session
):
    """A page on a ready run that links to the hidden live run, its sample and a message: a member's document
    resolves the three refs, an agent token's none (the run's name and the message's text would come along)."""
    ready = upload_with(uploader_client, {}, {})
    run_worker(app.state.settings, once=True)
    assert run_row(db, ready).status == "ready"
    made = uploader_client.post("/api/pages", json={"run": ready, "title": "Links", "body": refs_body(live)})
    assert made.status_code == 201, made.text
    member_refs = made.json()["doc"]["refs"]
    assert {r["kind"] for r in member_refs.values()} == {"run", "sample", "message"}  # a member sees them

    agent = agent_client(app, uploader_client)
    read = agent.get(f"/api/pages/{made.json()['id']}")
    assert read.status_code == 200, read.text
    refs = read.json()["doc"]["refs"]
    assert refs == {}, leaked(refs, live)


def test_mcp_get_report_does_not_resolve_refs_to_a_live_run(
    live: Live, app: FastAPI, db: Session, uploader_client: TestClient
):
    """The same through a ready run's Markdown report, read with the MCP `get_report` tool."""
    ready = upload_with(uploader_client, {NOTES: refs_body(live).encode()}, {})
    run_worker(app.state.settings, once=True)
    seen = {}
    for name, principal in principals(live, db).items():
        doc = tool(app, principal, "get_report", run=ready, path=NOTES)
        seen[name] = leaked(doc["refs"], live)
    assert seen == {name: [] for name in seen}, seen


# --- Home, the shell and studies -----------------------------------------------------------------


def test_home_puts_a_live_run_first(live: Live, uploader_client: TestClient, db: Session):
    """Spec 21 §1: "Home: live runs head the 'latest runs' list", also when five newer runs exist."""
    slug = live.run["run_slug"]
    started = run_row(db, slug).created_at
    pid = project_id(db)
    for n in range(5):
        add_run(db, at=started + timedelta(minutes=n + 1), project_id=pid)
    home = uploader_client.get("/api/projects/default/home")
    assert home.status_code == 200, home.text
    assert [r["slug"] for r in home.json()["runs"]][:1] == [slug]


def test_home_shell_and_find_serve_a_live_run_to_members(
    live: Live, uploader_client: TestClient, db: Session
):
    """A running run with a provisional sample breaks none of the redesign's project reads for a member."""
    slug = live.run["run_slug"]
    assert uploader_client.post(f"/api/runs/{slug}/pin").status_code == 200
    home = uploader_client.get("/api/projects/default/home")
    assert home.status_code == 200, home.text
    assert slug in [r["slug"] for r in home.json()["runs"]]
    shell = uploader_client.get("/api/projects/default/shell")
    assert shell.status_code == 200, shell.text
    assert [p["slug"] for p in shell.json()["pinned"]] == [slug]
    assert shell.json()["pinned"][0]["level"] is None
    found = uploader_client.get("/api/projects/default/find", params={"q": "live one"})
    assert found.status_code == 200, found.text
    assert [r["slug"] for r in found.json()["runs"]] == [slug]


def test_apps_do_not_see_a_live_audit_run_in_studies(
    live: Live, app: FastAPI, db: Session, uploader_client: TestClient
):
    """A study whose audit run is live: an app's study list and detail name no audit run and no status."""
    study = Study(slug="st-audit", project_id=project_id(db), external_id="audit-2", name="audit")
    db.add(study)
    db.flush()
    run = run_row(db, live.run["run_slug"])
    run.study_id, run.study_role = study.id, "audit"
    db.commit()
    member = uploader_client.get("/api/projects/default/studies").json()["items"][0]
    assert member["audit_status"] == "running"
    for name, principal in principals(live, db).items():
        (listed,) = tool(app, principal, "list_studies", project="default")["items"]
        assert listed["audit"] is None and listed["audit_status"] is None, name
        detail = tool(app, principal, "get_study", study="st-audit")
        assert detail["audit"] is None, name
