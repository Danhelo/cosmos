"""Generic Inspect runs through the API: upload, parse, run and sample shapes, agent conversations, store
values and the run filters (docs/SPEC.md "v2: Inspect ingest and adapters")."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import pytest
from conftest import dev_login
from fastapi.testclient import TestClient
from inspect_ai.log import read_eval_log, write_eval_log
from sqlalchemy import func, select, update

from cosmos.api import samples as samples_api
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.models import Message, Run, Sample
from cosmos.worker import compact, run_worker

FIXTURES = Path(__file__).parent / "fixtures"
SWARM_LOG = next((FIXTURES / "swarm").glob("*.eval"))
MEMBERS = ["react-1", "react-2", "react-3"]
FAKE_KEY = "sk-ant-" + "A1b2C3d4" * 6


@dataclass
class Runs:
    inspect: str
    swarm: str


@pytest.fixture
def runs(uploader_client: TestClient, upload_run, settings: Settings) -> Runs:
    inspect = upload_run(uploader_client, FIXTURES / "inspect", {"sha": "1234abc", "pr": 41})
    swarm = upload_run(uploader_client, SWARM_LOG, {"sha": "5678def", "pr": 42})
    assert run_worker(settings, once=True) == 2
    return Runs(inspect, swarm)


def get(client: TestClient, path: str, expect: int = 200, **params):
    response = client.get(path, params=params)
    assert response.status_code == expect, response.text
    return response.json()


def swarm_sample(client: TestClient, runs: Runs, sample_id: str = "answer") -> dict:
    run = get(client, f"/api/runs/{runs.swarm}")
    summary = next(s for s in run["samples"] if s["sample_id"] == sample_id)
    return get(client, f"/api/samples/{summary['id']}")


def test_generic_inspect_run(uploader_client: TestClient, runs: Runs):
    run = get(uploader_client, f"/api/runs/{runs.inspect}")
    assert run["status"] == "ready" and run["warnings"] == []
    assert run["layout"] == "inspect" and run["adapters"] == {}
    assert run["scenarios"] == ["arithmetic", "capitals"] and run["conditions"] == ["alpha", "beta"]
    assert len(run["samples"]) == 8
    first = run["samples"][0]
    assert first["facets"] == {"task": first["scenario"], "model": f"mockllm/{first['condition']}"}
    assert first["adapters"] == [] and first["limit_hit"] is None
    # the run grid's headline score: the declared scorer's letter grade, with pass or fail read from it
    assert first["score"] == {"name": "match", "value": "C", "passed": True}
    assert sorted((s["score"]["value"], s["score"]["passed"]) for s in run["samples"]) == [
        ("C", True)
    ] * 7 + [("I", False)]
    detail = get(uploader_client, f"/api/samples/{first['id']}")
    assert detail["facets"]["tags"] == ["fixture"] and detail["facets"]["eval_set_id"]
    assert detail["panels"] == [] and detail["metrics"] == {} and detail["agents"] == []
    assert [b["key"] for b in detail["branches"]] == ["branch-0"] and detail["branches"][0]["messages"] > 0


def test_single_log_swarm_run(uploader_client: TestClient, runs: Runs):
    run = get(uploader_client, f"/api/runs/{runs.swarm}")
    assert run["status"] == "ready" and run["warnings"] == []
    assert run["layout"] == "single" and run["adapters"] == {"agents": 2, "inspect_swarm": 2}
    assert [f["path"] for f in run["files"]] == [SWARM_LOG.name]
    slow = next(s for s in run["samples"] if s["sample_id"] == "slow")
    assert slow["limit_hit"]["type"] == "token" and slow["limit_hit"]["limit"] == 3000
    assert slow["adapters"] == [{"name": "inspect_swarm", "version": "1"}, {"name": "agents", "version": "1"}]

    detail = swarm_sample(uploader_client, runs)
    assert [a["name"] for a in detail["agents"]] == MEMBERS
    assert [a["name"] for a in detail["agents"] if a["is_answer"]] == ["react-2"]
    assert [p["key"] for p in detail["panels"]] == ["swarm.ledger", "swarm.metrics"]
    assert detail["metrics"]["swarm.tokens"] == 1100
    assert {a["name"]: a["status"] for a in detail["agents"]} == {
        "react-1": "stopped",
        "react-2": "submitted",
        "react-3": "stopped",
    }
    assert "inspect_swarm:ledger" in detail["store_keys"]
    assert [t["name"] for t in detail["timelines"]] == MEMBERS
    assert detail["facets"]["task"] == "swarm_quiz"


def test_agent_conversations(uploader_client: TestClient, runs: Runs):
    detail = swarm_sample(uploader_client, runs)
    base = f"/api/samples/{detail['id']}/branches/branch-0/messages"
    transcript = get(uploader_client, base)
    assert transcript["total"] == detail["branches"][0]["messages"]
    assert {m["kind"] for m in transcript["items"]} == {"chat"}
    every = get(uploader_client, base, kind="agent")
    assert {m["agent"] for m in every["items"]} == set(MEMBERS)
    one = get(uploader_client, base, kind="agent", agent="react-2")
    assert one["total"] > 0 and {m["agent"] for m in one["items"]} == {"react-2"}
    assert one["items"][0]["role"] == "system" and one["items"][-1]["content"] == "42"
    said = [m for m in one["items"] if m["role"] == "assistant"]
    assert said and {m["author"] for m in said} == {"agent:react-2"}
    assert get(uploader_client, base, kind="agent", agent="nobody")["total"] == 0
    # one message by its place: a branch with no channel posts places it in the chat, and an agent's own
    # conversation is asked for by name
    for m in transcript["items"]:
        assert get(uploader_client, f"{base}/{m['seq']}") == {**m, "truncated": False}
    first = every["items"][0]
    assert get(uploader_client, f"{base}/{first['seq']}", kind="agent") == {**first, "truncated": False}
    get(uploader_client, f"{base}/{first['seq']}", expect=404)
    # search covers transcripts, not the agents' own conversations
    hits = get(uploader_client, "/api/search", q='"You are react-1"', run=runs.swarm)["items"]
    assert hits == []


def test_search_counts_a_plain_logs_assistant_as_an_agent(uploader_client: TestClient, runs: Runs):
    """A model's reply in a log without agents is authored `assistant`: the search's `author=agent` (an
    agent's own words) finds it, and leaves out the questions and the tool output around it."""
    every = get(uploader_client, "/api/search", q="capital", run=runs.inspect)["items"]
    assert {h["message"]["author"] for h in every} == {"user", "tool", "assistant"}
    agents = get(uploader_client, "/api/search", q="capital", run=runs.inspect, author="agent")["items"]
    assert agents and {h["message"]["author"] for h in agents} == {"assistant"}
    assert any("capital of France is" in h["message"]["content"] for h in agents)
    assert get(uploader_client, "/api/search", q="capital", run=runs.inspect, author="auditor")["items"] == []


def test_store_values(uploader_client: TestClient, client: TestClient, runs: Runs):
    detail = swarm_sample(uploader_client, runs)
    path = f"/api/samples/{detail['id']}/store"
    ledger = uploader_client.get(path, params={"key": "inspect_swarm:ledger"})
    assert ledger.status_code == 200 and ledger.headers["content-type"].startswith("application/json")
    assert ledger.json()["stop_reason"] == "submitted" and ledger.json()["total_complete"] is True
    result = uploader_client.get(path, params={"key": "inspect_swarm:result"})
    assert result.status_code == 200 and result.json()["final"]["member"] == "react-2"
    assert uploader_client.get(path, params={"key": "nope"}).status_code == 404
    assert uploader_client.get(path).status_code == 422
    assert client.get(path, params={"key": "inspect_swarm:ledger"}).status_code == 401
    assert uploader_client.get("/api/samples/999999/store", params={"key": "x"}).status_code == 404


def test_store_values_are_capped_and_scanned(
    uploader_client: TestClient, runs: Runs, db, monkeypatch: pytest.MonkeyPatch
):
    detail = swarm_sample(uploader_client, runs)
    path = f"/api/samples/{detail['id']}/store"
    monkeypatch.setattr(samples_api, "MAX_STORE_VALUE_BYTES", 64)
    big = uploader_client.get(path, params={"key": "inspect_swarm:ledger"})
    assert big.status_code == 413 and "at most 1 MB" in big.json()["detail"]
    monkeypatch.undo()

    db.execute(update(Sample).where(Sample.id == detail["id"]).values(store_keys=["leaky"]))
    db.commit()
    monkeypatch.setattr(samples_api, "read_sample_store", lambda *args: {"leaky": {"token": FAKE_KEY}})
    leaky = uploader_client.get(path, params={"key": "leaky"})
    assert leaky.status_code == 403
    assert "sk-ant-" in leaky.json()["detail"] and FAKE_KEY not in leaky.text


def test_run_filters(uploader_client: TestClient, runs: Runs):
    def slugs(**params) -> set[str]:
        return {r["slug"] for r in get(uploader_client, "/api/runs", **params)["items"]}

    assert slugs(adapter="inspect_swarm") == {runs.swarm}
    assert slugs(adapter="orbit_audit") == set()
    assert slugs(task="capitals") == {runs.inspect}
    assert slugs(model="mockllm/swarm") == {runs.swarm}
    assert slugs(model="alpha") == {runs.inspect}
    assert slugs(model="alpha", task="swarm_quiz") == set()


def test_agent_rows_are_stored_on_the_chat_branch(runs: Runs, db):
    kinds = dict(
        db.execute(
            select(Message.kind, Message.branch_key)
            .join(Sample, Sample.id == Message.sample_fk)
            .where(Sample.sample_id == "answer")
            .distinct()
        ).all()
    )
    assert kinds == {"chat": "branch-0", "agent": "branch-0"}


# ------------------------------------------------------------------ .json logs and COSMOS_MAX_LOG_MB
@pytest.fixture
def json_log(tmp_path: Path) -> Path:
    """The swarm log in Inspect's .json format (read whole, so its size is what the log cap measures)."""
    path = tmp_path / "swarm.json"
    write_eval_log(read_eval_log(str(SWARM_LOG)), str(path), format="json")
    return path


def capped_client(make_app, settings: Settings) -> TestClient:
    """An uploader on a server whose COSMOS_MAX_LOG_MB every .json log is over."""
    client = TestClient(make_app(settings.model_copy(update={"max_log_mb": 0})))
    dev_login(client, "uli")
    return client


def test_json_log_over_the_cap_is_refused_at_announce(make_app, settings: Settings, json_log: Path):
    client = capped_client(make_app, settings)
    data = json_log.read_bytes()
    body = {"files": [{"path": json_log.name, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}]}
    response = client.post("/api/uploads", json=body)
    assert response.status_code == 413
    assert "swarm.json" in response.json()["detail"] and "0 MB" in response.json()["detail"]


def test_json_log_over_the_cap_is_not_parsed(
    uploader_client: TestClient, upload_run, settings: Settings, json_log: Path, db
):
    slug = upload_run(uploader_client, json_log, {})
    run_worker(settings.model_copy(update={"max_log_mb": 0}), once=True)
    db.expire_all()
    run = db.scalar(select(Run).where(Run.slug == slug))
    assert run.status == "failed" and "COSMOS_MAX_LOG_MB" in run.error and "swarm.json" in run.error
    assert db.scalar(select(func.count()).select_from(Sample).where(Sample.run_id == run.id)) == 0


def test_json_log_over_the_cap_is_not_read_again_by_the_web_server(
    uploader_client: TestClient, upload_run, make_app, settings: Settings, json_log: Path, db
):
    """A .json log parsed before the cap was lowered: its store and its compacted messages are not read."""
    slug = upload_run(uploader_client, json_log, {})
    run_worker(settings, once=True)
    run = get(uploader_client, f"/api/runs/{slug}")
    assert run["status"] == "ready" and len(run["samples"]) == 2
    sample = next(s for s in run["samples"] if s["sample_id"] == "answer")
    path = f"/api/samples/{sample['id']}/store"
    assert uploader_client.get(path, params={"key": "inspect_swarm:ledger"}).status_code == 200

    capped = capped_client(make_app, settings)
    refused = capped.get(path, params={"key": "inspect_swarm:ledger"})
    assert refused.status_code == 413 and "COSMOS_MAX_LOG_MB" in refused.json()["detail"]

    compact(settings, now=utcnow() + timedelta(days=settings.retention_days + 1))
    detail = capped.get(f"/api/samples/{sample['id']}")
    assert detail.status_code == 200 and detail.json()["compacted"] is True
    messages = capped.get(f"/api/samples/{sample['id']}/branches/branch-0/messages")
    assert messages.status_code == 409 and "COSMOS_MAX_LOG_MB" in messages.json()["detail"]
    restored = uploader_client.get(f"/api/samples/{sample['id']}/branches/branch-0/messages")
    assert restored.status_code == 200 and restored.json()["total"] > 0
