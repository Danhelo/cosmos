"""Generic Inspect ingest and the framework adapters (docs/SPEC.md "v2: Inspect ingest and adapters").

Fixtures: tests/fixtures/inspect (an eval set: two tasks x two mockllm models, no framework records) and
tests/fixtures/swarm (one SYNTHETIC inspect_swarm-shaped log), both from scripts/make_inspect_fixtures.py.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from inspect_ai.event import InfoEvent, TimelineEvent
from inspect_ai.log import read_eval_log, read_eval_log_sample, write_eval_log

from cosmos.ingest import adapters
from cosmos.ingest.adapters.inspect_swarm import InspectSwarmAdapter
from cosmos.ingest.parse import parse_run_dir, parse_sample, read_sample_store

FIXTURES = Path(__file__).parent / "fixtures"
INSPECT = FIXTURES / "inspect"
SWARM = FIXTURES / "swarm"
SWARM_LOG = next(SWARM.glob("*.eval"))
MEMBERS = ["react-1", "react-2", "react-3"]


@pytest.fixture(scope="module")
def inspect_run():
    return parse_run_dir(INSPECT)


@pytest.fixture(scope="module")
def swarm_run():
    return parse_run_dir(SWARM)


def by_id(run, sample_id: str):
    return next(s for s in run.samples if s.sample_id == sample_id)


# ------------------------------------------------------------------ generic Inspect logs
def test_generic_inspect_folder_is_a_task_by_model_grid(inspect_run):
    assert inspect_run.layout == "inspect" and inspect_run.warnings == []
    assert inspect_run.results_rows == [] and inspect_run.findings == []
    grid = {(s.scenario, s.condition) for s in inspect_run.samples}
    assert grid == {(task, model) for task in ("arithmetic", "capitals") for model in ("alpha", "beta")}
    assert len(inspect_run.samples) == 8
    for sample in inspect_run.samples:
        assert sample.adapters == [] and sample.agents == [] and sample.agent_messages == []
        assert sample.panels == [] and sample.metrics == {} and sample.limit is None
        assert sample.facets["task"] == sample.scenario
        assert sample.facets["model"] == f"mockllm/{sample.condition}"
        assert sample.facets["tags"] == ["fixture"] and sample.facets["eval_set_id"]
        assert [b.key for b in sample.branches] == ["branch-0"]
        assert {m.kind for m in sample.branches[0].messages} == {"chat"}
    capitals = by_id(inspect_run, "france")
    assert capitals.facets["solver"] and capitals.scores


def test_eval_set_folder_with_and_without_logs_json(tmp_path, inspect_run):
    bare = tmp_path / "bare"
    bare.mkdir()
    for log in INSPECT.glob("*.eval"):
        shutil.copy(log, bare / log.name)
    run = parse_run_dir(bare)
    assert run.layout == "inspect" and run.warnings == []

    def key(s):
        return (s.scenario, s.condition, s.sample_id)

    assert sorted(map(key, run.samples)) == sorted(map(key, inspect_run.samples))


def test_nested_folders_and_json_logs(tmp_path):
    root = tmp_path / "logs"
    for i, log in enumerate(sorted(INSPECT.glob("*.eval"))):
        dest = root / f"batch-{i % 2}" / "inner"
        dest.mkdir(parents=True, exist_ok=True)
        if i == 0:  # the same log as Inspect's .json format
            write_eval_log(read_eval_log(str(log)), str(dest / f"{log.stem}.json"), format="json")
        else:
            shutil.copy(log, dest / log.name)
    (root / "results.json").write_text(json.dumps({"note": "not a log"}))
    run = parse_run_dir(root)
    assert run.layout == "inspect" and len(run.samples) == 8
    assert any(s.eval_file.endswith(".json") for s in run.samples)
    assert {s.condition for s in run.samples} == {"alpha", "beta"}


def test_metadata_overrides_grid_names(tmp_path):
    log = read_eval_log(str(next(INSPECT.glob("*arithmetic*.eval"))))
    log.eval.metadata = {**(log.eval.metadata or {}), "cosmos": {"scenario": "maths", "condition": "v2"}}
    write_eval_log(log, str(tmp_path / "one.eval"))
    run = parse_run_dir(tmp_path / "one.eval")
    assert {(s.scenario, s.condition) for s in run.samples} == {("maths", "v2")}


def test_single_file(tmp_path):
    log = next(INSPECT.glob("*capitals*.eval"))
    run = parse_run_dir(log)
    assert run.layout == "single" and run.warnings == []
    assert {s.scenario for s in run.samples} == {"capitals"}
    assert {s.eval_file for s in run.samples} == {log.name}


# ------------------------------------------------------------------ inspect_swarm (synthetic)
def test_swarm_roster_answer_and_statuses(swarm_run):
    assert swarm_run.layout == "single" and swarm_run.warnings == []
    answer = by_id(swarm_run, "answer")
    assert [a["name"] for a in answer.adapters] == ["inspect_swarm", "agents"]
    assert [m["name"] for m in answer.agents] == MEMBERS
    assert all(m["role"] == "member" and m["source"] == "inspect_swarm" for m in answer.agents)
    assert {m["name"]: m["status"] for m in answer.agents} == dict.fromkeys(MEMBERS, "completed")
    assert [m["name"] for m in answer.agents if m["is_answer"]] == ["react-2"]
    slow = by_id(swarm_run, "slow")
    assert {m["status"] for m in slow.agents} == {"stopped"} and not any(m["is_answer"] for m in slow.agents)


def test_swarm_panels(swarm_run):
    answer = by_id(swarm_run, "answer")
    panels = {p["key"]: p for p in answer.panels}
    assert set(panels) == {"swarm.ledger", "swarm.metrics"}
    ledger = panels["swarm.ledger"]
    assert ledger["adapter"] == "inspect_swarm" and ledger["title"]
    assert (ledger["data"]["stop_reason"], ledger["data"]["ended_by"]) == ("answer", "react-2")
    assert [m["name"] for m in ledger["data"]["members"]] == MEMBERS
    assert {"status", "bridged", "calls", "tokens", "cost"} <= set(ledger["data"]["members"][0])
    metrics = panels["swarm.metrics"]["data"]
    assert metrics["totals"]["tokens"] == 2400
    assert [m["name"] for m in metrics["members"]] == MEMBERS
    assert {"member", "channel", "records", "reads", "rejections", "waits", "idle_time"} <= set(
        metrics["comm"][0]
    )


def test_swarm_metrics_values(swarm_run):
    answer = by_id(swarm_run, "answer")
    assert answer.metrics == {
        "swarm.tokens": 2400.0,
        "swarm.cost": pytest.approx(0.0048),
        "swarm.running_time": answer.metrics["swarm.running_time"],
        "swarm.steps_to_answer": 5.0,
        "swarm.members_complete": 3.0,
    }
    assert answer.metrics["swarm.running_time"] > 0
    slow = by_id(swarm_run, "slow")
    assert "swarm.steps_to_answer" not in slow.metrics and slow.metrics["swarm.members_complete"] == 0


def test_swarm_member_timelines_and_conversations(swarm_run):
    for sample in swarm_run.samples:
        assert [t["name"] for t in sample.timelines] == MEMBERS
        assert {m.agent for m in sample.agent_messages} == set(MEMBERS)
        assert all(m.kind == "agent" for m in sample.agent_messages)
        last = max(m.seq for m in sample.chat_branch.messages)
        seqs = [m.seq for m in sample.agent_messages]
        assert seqs == list(range(last + 1, last + 1 + len(seqs)))
    answer = by_id(swarm_run, "answer")
    react2 = [m for m in answer.agent_messages if m.agent == "react-2"]
    assert react2[0].role == "system" and react2[0].content == "You are react-2."
    assert react2[-1].role == "assistant" and react2[-1].content == "42"
    assert react2[-1].author == "agent:react-2"
    assert any(m.role == "tool" for m in react2)
    timeline = answer.timelines[0]
    events = [n for n in _walk(timeline["root"]) if n.get("type") == "event"]
    assert {"model", "tool"} <= {n["event"] for n in events}


def test_limit_hit(swarm_run):
    slow = by_id(swarm_run, "slow")
    assert slow.limit == {
        "type": "token",
        "limit": 3000,
        "used": 3200,
        "reason": slow.limit["reason"],
    }
    assert "limit" in slow.limit["reason"].lower()
    assert by_id(swarm_run, "answer").limit is None


def test_store_keys_and_values(swarm_run):
    answer = by_id(swarm_run, "answer")
    assert answer.store_keys == sorted(answer.store_keys)
    assert {"inspect_swarm:result", "inspect_swarm:ledger", "inspect_swarm:metrics"} <= set(answer.store_keys)
    store = read_sample_store(SWARM_LOG, "answer", 1)
    assert store is not None and store["inspect_swarm:ledger"]["ended_by"] == "react-2"
    assert read_sample_store(SWARM_LOG, "nope", 1) is None
    assert read_sample_store(SWARM_LOG, "answer", 2) is None
    numeric = next(INSPECT.glob("*arithmetic*.eval"))
    assert read_sample_store(numeric, "add", 1) == {}


def test_store_from_a_json_log(tmp_path):
    path = tmp_path / "swarm.json"
    write_eval_log(read_eval_log(str(SWARM_LOG)), str(path), format="json")
    assert read_sample_store(path, "slow", 1)["inspect_swarm:ledger"]["stop_reason"] == "token_limit"


# ------------------------------------------------------------------ tolerance
def test_an_adapter_that_raises_is_a_warning(monkeypatch):
    def boom(self, ctx, out):
        raise RuntimeError("boom")

    monkeypatch.setattr(InspectSwarmAdapter, "apply", boom)
    run = parse_run_dir(SWARM)
    assert len(run.samples) == 2
    assert len(run.warnings) == 2
    assert all("adapter inspect_swarm failed: RuntimeError: boom" in w for w in run.warnings)
    for sample in run.samples:
        assert [a["name"] for a in sample.adapters] == ["agents"]
        assert {m.agent for m in sample.agent_messages} == set(MEMBERS)  # from the agent spans
        assert sample.panels == []


def test_unknown_info_sources_are_timeline_events_not_warnings():
    header = read_eval_log(str(SWARM_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_LOG), "answer", 1, resolve_attachments=True)
    event = InfoEvent(source="my_harness", data={"note": "checkpoint", "step": 3})
    sample.events.append(event)
    sample.timelines[0].root.content.append(TimelineEvent(event=event))
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_LOG.name, warnings)
    assert warnings == []
    nodes = [n for n in _walk(parsed.timelines[0]["root"]) if n.get("source") == "my_harness"]
    assert len(nodes) == 1 and "checkpoint" in nodes[0]["summary"]


def test_unknown_swarm_records_are_warnings():
    header = read_eval_log(str(SWARM_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_LOG), "answer", 1, resolve_attachments=True)
    sample.store["inspect_swarm:memory"] = {"records": []}
    sample.events.append(InfoEvent(source="inspect_swarm", data={"event": "inspect_swarm:memory_write"}))
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_LOG.name, warnings)
    assert any("unknown inspect_swarm store key" in w for w in warnings)
    assert any("unknown inspect_swarm event" in w for w in warnings)
    assert [a["name"] for a in parsed.adapters] == ["inspect_swarm", "agents"]


def test_adapter_order():
    assert [a.name for a in adapters.ADAPTERS] == ["orbit", "orbit_audit", "inspect_swarm", "agents"]


# ------------------------------------------------------------------ memory
BIG_SAMPLES = 150
BIG_SAMPLE_BYTES = 2 * 1024 * 1024
MAX_RSS_MB = 1536
RSS_SCRIPT = """
import resource, sys
from cosmos.ingest.parse import parse_run_dir
run = parse_run_dir(sys.argv[1])
assert len(run.samples) == int(sys.argv[2]), (len(run.samples), run.warnings[:3])
print(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024)
"""


def _big_log(dest: Path) -> int:
    """A ~300 MB (uncompressed) log of BIG_SAMPLES copies of a fixture sample, each carrying a 2 MB
    message; returns its uncompressed size."""
    source = next(INSPECT.glob("*arithmetic*.eval"))
    with zipfile.ZipFile(source) as archive:
        header = archive.read("header.json")
        start = archive.read("_journal/start.json")
        summary = json.loads(archive.read("summaries.json"))[0]
        template = json.loads(archive.read(f"samples/{summary['id']}_epoch_1.json"))
    template["id"] = "__ID__"
    template["messages"][0]["content"] = "__FILLER__"
    text = json.dumps(template)
    filler = "".join(f"line {i}: the quick brown fox jumps over the lazy dog. " for i in range(40_000))
    filler = (filler * (BIG_SAMPLE_BYTES // len(filler) + 1))[:BIG_SAMPLE_BYTES]
    total = 0
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
        archive.writestr("_journal/start.json", start)
        summaries = []
        for i in range(BIG_SAMPLES):
            body = text.replace('"__ID__"', json.dumps(f"s{i}")).replace("__FILLER__", f"{i} {filler}")
            archive.writestr(f"samples/s{i}_epoch_1.json", body)
            summaries.append({**summary, "id": f"s{i}"})
            total += len(body)
        archive.writestr("summaries.json", json.dumps(summaries))
        archive.writestr("header.json", header)
    return total


def test_parsing_a_300mb_log_stays_under_1_5gb(tmp_path):
    big = tmp_path / "big"
    big.mkdir()
    assert _big_log(big / "big.eval") > 300 * 1024 * 1024
    out = subprocess.run(
        [sys.executable, "-c", RSS_SCRIPT, str(big), str(BIG_SAMPLES)],
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert out.returncode == 0, out.stderr[-2000:]
    peak = int(out.stdout.strip().splitlines()[-1])
    assert peak < MAX_RSS_MB, f"peak RSS {peak} MB"


def _walk(node):
    yield node
    for child in node.get("items", []) or []:
        yield from _walk(child)
