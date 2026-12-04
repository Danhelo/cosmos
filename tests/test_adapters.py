"""Generic Inspect ingest and the framework adapters (docs/SPEC.md "v2: Inspect ingest and adapters").

Fixtures: tests/fixtures/inspect (an eval set: two tasks x two mockllm models, no framework records; from
scripts/make_inspect_fixtures.py) and tests/fixtures/swarm (a real inspect_swarm 0.2.1 log: three react()
members on a scripted mockllm model; from scripts/make_swarm_log.py), with the same task written by
inspect_swarm 0.3.0 (tests/fixtures/swarm-0.3) and 0.4.4 (tests/fixtures/swarm-0.4), whose formats differ.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from inspect_ai.event import InfoEvent, ModelEvent, SpanBeginEvent, SpanEndEvent, TimelineEvent, ToolEvent
from inspect_ai.log import EvalSampleLimit, read_eval_log, read_eval_log_sample, write_eval_log
from inspect_ai.model import (
    ChatMessageAssistant,
    ChatMessageSystem,
    ChatMessageTool,
    ChatMessageUser,
    GenerateConfig,
    ModelConfig,
    ModelOutput,
    ModelUsage,
)
from inspect_ai.tool import ToolCall

from cosmos.ingest import adapters, load, parse
from cosmos.ingest.adapters.inspect_swarm import InspectSwarmAdapter
from cosmos.ingest.parse import parse_run_dir, parse_sample, read_sample_store

FIXTURES = Path(__file__).parent / "fixtures"
INSPECT = FIXTURES / "inspect"
SWARM = FIXTURES / "swarm"
SWARM_LOG = next(SWARM.glob("*.eval"))
SWARM_03 = FIXTURES / "swarm-0.3"
SWARM_04 = FIXTURES / "swarm-0.4"
SWARM_04_LOG = next(SWARM_04.glob("*.eval"))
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


def _variant(dest: Path, *, task_args=None, model=None, task_id=None, samples=None) -> Path:
    """A copy of the arithmetic x alpha log with other eval settings (or only some of its samples)."""
    logs = (read_eval_log(str(path)) for path in sorted(INSPECT.glob("*arithmetic*.eval")))
    log = next(log for log in logs if log.eval.model == "mockllm/alpha")
    if task_args is not None:
        log.eval.task_args = task_args
    log.eval.model = model or log.eval.model
    log.eval.task_id = task_id or log.eval.task_id
    if samples is not None:
        log.samples = [s for s in log.samples if s.id in samples]
    dest.parent.mkdir(parents=True, exist_ok=True)
    write_eval_log(log, str(dest))
    return dest


def _cells(run) -> dict[tuple[str, str], list[str]]:
    cells: dict[tuple[str, str], list[str]] = {}
    for s in run.samples:
        cells.setdefault((s.scenario, s.condition), []).append(s.sample_id)
    return {cell: sorted(ids) for cell, ids in cells.items()}


def test_distinct_evals_with_the_same_task_and_short_model_are_kept_apart(tmp_path):
    _variant(tmp_path / "logs" / "a.eval", task_args={"difficulty": "easy"}, task_id="easy")
    _variant(
        tmp_path / "logs" / "b.eval", task_args={"difficulty": "hard"}, model="other/alpha", task_id="hard"
    )
    run = parse_run_dir(tmp_path / "logs")
    assert run.warnings == []
    assert _cells(run) == {
        ("arithmetic (difficulty=easy)", "mockllm/alpha"): ["add", "mul"],
        ("arithmetic (difficulty=hard)", "other/alpha"): ["add", "mul"],
    }
    loaded = load._dedupe(run.samples, warnings := [])
    assert len(loaded) == 4 and warnings == []


def test_a_rerun_is_kept_beside_the_first_run_and_a_retry_replaces_it(tmp_path):
    _variant(tmp_path / "logs" / "1.eval", task_id="first")
    _variant(tmp_path / "logs" / "2.eval", task_id="second")  # `inspect eval` run again: another eval
    _variant(
        tmp_path / "logs" / "3.eval", task_id="first"
    )  # `inspect eval-retry` (or an eval set) of the first
    run = parse_run_dir(tmp_path / "logs")
    assert run.warnings == []
    cells = _cells(run)
    assert cells == {
        ("arithmetic", "alpha"): ["add", "add", "mul", "mul"],
        ("arithmetic", "alpha (2)"): ["add", "mul"],
    }
    warnings: list[str] = []
    kept = load._dedupe(run.samples, warnings)
    assert sorted((s.condition, s.eval_file) for s in kept) == [
        ("alpha", "3.eval"),
        ("alpha", "3.eval"),
        ("alpha (2)", "2.eval"),
        ("alpha (2)", "2.eval"),
    ]
    assert len(warnings) == 2 and all("keeping this one" in w for w in warnings)


def test_shards_of_one_eval_share_their_cell(tmp_path):
    _variant(tmp_path / "logs" / "1.eval", task_id="shard-1", samples={"add"})
    _variant(tmp_path / "logs" / "2.eval", task_id="shard-2", samples={"mul"})
    run = parse_run_dir(tmp_path / "logs")
    assert _cells(run) == {("arithmetic", "alpha"): ["add", "mul"]}


def test_single_file(tmp_path):
    log = next(INSPECT.glob("*capitals*.eval"))
    run = parse_run_dir(log)
    assert run.layout == "single" and run.warnings == []
    assert {s.scenario for s in run.samples} == {"capitals"}
    assert {s.eval_file for s in run.samples} == {log.name}


# ------------------------------------------------------------------ inspect_swarm (a real log)
def test_swarm_roster_answer_and_statuses(swarm_run):
    assert swarm_run.layout == "single" and swarm_run.warnings == []
    answer = by_id(swarm_run, "answer")
    assert answer.adapters == [{"name": "inspect_swarm", "version": "1"}, {"name": "agents", "version": "1"}]
    assert [m["name"] for m in answer.agents] == MEMBERS
    assert all(m["role"] == "member" and m["source"] == "inspect_swarm" for m in answer.agents)
    assert all(m["model"] == "mockllm/swarm" for m in answer.agents)
    # the first submission stops the swarm (leaderless): the others are stopped
    statuses = {m["name"]: m["status"] for m in answer.agents}
    assert statuses == {"react-1": "stopped", "react-2": "submitted", "react-3": "stopped"}
    assert [m["name"] for m in answer.agents if m["is_answer"]] == ["react-2"]
    slow = by_id(swarm_run, "slow")
    assert {m["status"] for m in slow.agents} <= {"cancelled", "errored", "stopped"}
    assert not any(m["is_answer"] for m in slow.agents)


def test_swarm_panels(swarm_run):
    answer = by_id(swarm_run, "answer")
    panels = {p["key"]: p for p in answer.panels}
    assert set(panels) == {"swarm.ledger", "swarm.metrics"}
    ledger = panels["swarm.ledger"]
    assert ledger["adapter"] == "inspect_swarm" and ledger["title"]
    data = ledger["data"]
    assert (data["stop_reason"], data["ended_by"], data["answer"]) == ("submitted", None, "react-2")
    assert data["total_complete"] is True and data["caps"]["tokens"] == 2850
    assert data["tokens"] == 1100
    rows = {m["name"]: m for m in data["members"]}
    assert list(rows) == MEMBERS
    assert rows["react-2"] == {
        "name": "react-2",
        "status": "submitted",
        "bridged": False,
        "cancelled": False,
        "calls": 3,
        "tokens": 300,
        "cost": pytest.approx(0.0006),
    }
    metrics = panels["swarm.metrics"]["data"]
    assert metrics["totals"]["tokens"] == 1100 and metrics["totals"]["steps_to_answer"] == 3
    assert [m["name"] for m in metrics["members"]] == MEMBERS
    assert {"tokens", "cost", "running_time", "waits", "idle_time"} <= set(metrics["members"][0])
    comm = {row["member"]: row for row in metrics["comm"]}
    assert comm["react-2"] == {
        "member": "react-2",
        "channel": "shared_memory",
        "records": 1,
        "record_bytes": 6,
        "reads": 0,
        "listings": 1,
        "rejections": 0,
    }
    slow = {p["key"]: p["data"] for p in by_id(swarm_run, "slow").panels}
    assert slow["swarm.ledger"]["ended_by"] == "sample_limit:token" and slow["swarm.ledger"]["answer"] is None


def test_swarm_metrics_values(swarm_run):
    answer = by_id(swarm_run, "answer")
    assert answer.metrics == {
        "swarm.tokens": 1100.0,
        "swarm.cost": pytest.approx(0.0022),
        "swarm.wall_clock": answer.metrics["swarm.wall_clock"],
        "swarm.steps_to_answer": 3.0,
        "swarm.longest_member_steps": 4.0,
    }
    assert answer.metrics["swarm.wall_clock"] > 0
    slow = by_id(swarm_run, "slow")
    assert "swarm.steps_to_answer" not in slow.metrics and slow.metrics["swarm.tokens"] == 3200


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
    assert react2[0].role == "system" and react2[0].content.startswith("You are react-2,")
    said = [m for m in react2 if m.role == "assistant"]
    assert [c["function"] for m in said for c in m.tool_calls] == ["shared_memory", "shared_memory", "submit"]
    assert all(m.author == "agent:react-2" for m in said)
    assert react2[-1].role == "tool" and react2[-1].content == "42"
    assert any("<peer_listing>" in m.content for m in react2 if m.role == "tool")
    timeline = answer.timelines[0]
    events = [n for n in _walk(timeline["root"]) if n.get("type") == "event"]
    assert {"model", "tool"} <= {n["event"] for n in events}
    # the swarm's own events read as one line each, not as raw records
    react2_events = [n for n in _walk(answer.timelines[1]["root"]) if n.get("source") == "inspect_swarm"]
    assert [n["summary"] for n in react2_events] == [
        "sent on shared_memory",
        "delivered on shared_memory",
        "read on shared_memory",
        "react-2 submitted",
    ]
    assert {n["member"] for n in react2_events} == {"react-2"}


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


# ------------------------------------------------------------------ inspect_swarm 0.3 and 0.4 (real logs)
@pytest.fixture(scope="module", params=[SWARM, SWARM_03, SWARM_04], ids=["0.2", "0.3", "0.4"])
def any_swarm_run(request):
    return parse_run_dir(request.param)


def test_every_swarm_format_gives_the_same_roster_panels_and_metrics(any_swarm_run):
    assert any_swarm_run.warnings == []
    answer = by_id(any_swarm_run, "answer")
    assert [a["name"] for a in answer.adapters] == ["inspect_swarm", "agents"]
    assert [m["name"] for m in answer.agents] == MEMBERS
    statuses = {m["name"]: m["status"] for m in answer.agents}
    assert statuses == {"react-1": "stopped", "react-2": "submitted", "react-3": "stopped"}
    assert [m["name"] for m in answer.agents if m["is_answer"]] == ["react-2"]
    assert all(m["model"] == "mockllm/swarm" for m in answer.agents)
    ledger = {p["key"]: p["data"] for p in answer.panels}["swarm.ledger"]
    assert (ledger["answer"], ledger["tokens"]) == ("react-2", 1100)
    assert answer.metrics["swarm.tokens"] == 1100.0
    slow = by_id(any_swarm_run, "slow")
    assert not any(m["is_answer"] for m in slow.agents)
    assert {p["key"]: p["data"] for p in slow.panels}["swarm.ledger"]["ended_by"] == "sample_limit:token"


def test_every_swarm_format_gives_each_member_its_conversation(any_swarm_run):
    answer = by_id(any_swarm_run, "answer")
    assert {m.agent for m in answer.agent_messages} == set(MEMBERS)
    react2 = [m for m in answer.agent_messages if m.agent == "react-2"]
    assert react2[0].role == "system" and react2[0].content.startswith("You are react-2,")
    said = [m for m in react2 if m.role == "assistant"]
    assert [c["function"] for m in said for c in m.tool_calls] == ["shared_memory", "shared_memory", "submit"]


def test_swarm_04_keeps_one_swarm_timeline_with_a_lane_per_member():
    answer = by_id(parse_run_dir(SWARM_04), "answer")
    assert {"inspect_swarm:result_id", "inspect_swarm:ledger", "inspect_swarm:metrics"} == set(
        answer.store_keys
    )
    [timeline] = answer.timelines
    assert timeline["name"] == "swarm"
    lanes = [n for n in timeline["root"]["items"] if n["type"] == "span"]
    assert [lane["name"] for lane in lanes] == MEMBERS
    # the swarm's own events (0.4's `swarm` and `communication` types) read as one line each
    summaries = [
        (n["event"], n["summary"]) for n in _walk(timeline["root"]) if n.get("source") == "inspect_swarm"
    ]
    assert ("communication", "sent on shared_memory") in summaries
    assert ("swarm", "react-2 submitted") in summaries
    assert ("swarm", "answer: react-2") in summaries
    react2 = next(lane for lane in lanes if lane["name"] == "react-2")
    react2_lines = [n["summary"] for n in _walk(react2) if n.get("source") == "inspect_swarm"]
    assert react2_lines[:2] == ["sent on shared_memory", "delivered on shared_memory"]


def _swarm_04_sample():
    header = read_eval_log(str(SWARM_04_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_04_LOG), "answer", 1, resolve_attachments=True)
    return header, sample


def test_swarm_04_result_comes_from_the_record_the_store_names():
    header, sample = _swarm_04_sample()
    records = [e for e in sample.events if e.event == "swarm" and e.kind == "result_record"]
    assert len(records) == 1 and records[0].data["id"] == sample.store["inspect_swarm:result_id"]
    # an earlier record (a nested swarm's, say) that the store does not name is not the result
    nested = records[0].model_copy(deep=True)
    nested.data = {**nested.data, "id": "nested", "final": {**nested.data["final"], "member": "react-1"}}
    sample.events.insert(sample.events.index(records[0]), nested)
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_04_LOG.name, warnings)
    assert warnings == []
    assert [m["name"] for m in parsed.agents if m["is_answer"]] == ["react-2"]


def test_swarm_04_store_naming_a_missing_record_is_a_warning():
    header, sample = _swarm_04_sample()
    sample.store["inspect_swarm:result_id"] = "gone"
    sample.events = [e for e in sample.events if not (e.event == "swarm" and e.kind == "result_record")]
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_04_LOG.name, warnings)
    assert len(warnings) == 1 and 'result record "gone", which no event holds' in warnings[0]
    # the final evidence still names the answer, and the ledger still gives the statuses
    assert [m["name"] for m in parsed.agents if m["is_answer"]] == ["react-2"]
    assert {m["name"]: m["status"] for m in parsed.agents}["react-2"] == "submitted"


def test_swarm_04_unknown_event_kind_is_a_warning():
    header, sample = _swarm_04_sample()
    marker = next(e for e in sample.events if e.event == "swarm" and e.kind == "swarm_start")
    vote = marker.model_copy(update={"kind": "vote", "data": {"version": 1, "ballot": 2}})
    sample.events.append(vote)
    warnings: list[str] = []
    parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_04_LOG.name, warnings)
    assert len(warnings) == 1 and 'unknown inspect_swarm event: {"kind": "vote"' in warnings[0]


@pytest.mark.parametrize(
    ("kind", "used"),
    [
        ("token", 150),  # Inspect's token_limit_usage is not set: the sample's usage is summed
        ("message", 4),
        ("turn", 3),
        ("time", 12.5),
        ("working", 7.25),
        ("cost", 0.75),
        ("context", None),
        ("operator", None),
        ("custom", None),
    ],
)
def test_limit_used_for_each_limit_type(kind: str, used):
    log = next(INSPECT.glob("*capitals*.eval"))
    header = read_eval_log(str(log), header_only=True)
    sample = read_eval_log_sample(str(log), "france", 1, resolve_attachments=True)
    sample.model_usage = {
        "mockllm/alpha": ModelUsage(input_tokens=80, output_tokens=20, total_tokens=100, total_cost=0.5),
        "mockllm/beta": ModelUsage(input_tokens=40, output_tokens=10, total_tokens=50, total_cost=0.25),
    }
    sample.token_limit_usage = None
    sample.turn_count, sample.total_time, sample.working_time = 3, 12.5, 7.25
    sample.limit = EvalSampleLimit(type=kind, limit=2, reason=f"{kind} limit")
    warnings: list[str] = []
    parsed = parse_sample(header, sample, None, None, log.name, warnings)
    assert warnings == [] and len(sample.messages) == 4
    assert parsed.limit == {"type": kind, "limit": 2, "used": used, "reason": f"{kind} limit"}


def test_facets_name_the_model_roles_and_the_run(tmp_path):
    log = read_eval_log(str(next(INSPECT.glob("*capitals*.eval"))))
    log.eval.model_roles = {
        "grader": ModelConfig(model="mockllm/grader"),
        "panel": [ModelConfig(model="mockllm/a"), ModelConfig(model="mockllm/b")],  # a role of several
    }
    write_eval_log(log, str(tmp_path / "roles.eval"))
    run = parse_run_dir(tmp_path / "roles.eval")
    assert run.warnings == [] and len(run.samples) == 2
    roles = {"grader": "mockllm/grader", "panel": ["mockllm/a", "mockllm/b"]}
    for sample in run.samples:
        assert sample.facets["model_roles"] == roles and sample.models["roles"] == roles
        assert (sample.facets["run_id"], sample.facets["eval_set_id"]) == (
            log.eval.run_id,
            log.eval.eval_set_id,
        )
    plain = next(s for s in parse_run_dir(INSPECT).samples if s.sample_id == "france")
    assert plain.facets["model_roles"] == {} and "roles" not in plain.models
    assert plain.facets["run_id"]


def test_store_keys_and_values(swarm_run):
    answer = by_id(swarm_run, "answer")
    assert answer.store_keys == sorted(answer.store_keys)
    assert {"inspect_swarm:result", "inspect_swarm:ledger", "inspect_swarm:metrics"} <= set(answer.store_keys)
    store = read_sample_store(SWARM_LOG, "answer", 1)
    assert store is not None and store["inspect_swarm:result"]["final"]["member"] == "react-2"
    assert read_sample_store(SWARM_LOG, "nope", 1) is None
    assert read_sample_store(SWARM_LOG, "answer", 2) is None
    numeric = next(INSPECT.glob("*arithmetic*.eval"))
    assert read_sample_store(numeric, "add", 1) == {}


def test_store_from_a_json_log(tmp_path):
    path = tmp_path / "swarm.json"
    write_eval_log(read_eval_log(str(SWARM_LOG)), str(path), format="json")
    assert read_sample_store(path, "slow", 1)["inspect_swarm:ledger"]["ended_by"] == "sample_limit:token"


# ------------------------------------------------------------------ Orbit and orbit_audit (the rollback fixture)
ROLLBACK = FIXTURES / "rollback"
TEAM = ["pm", "coder", "reviewer"]


@pytest.fixture(scope="module")
def rollback_run():
    return parse_run_dir(ROLLBACK)


def by_condition(run, condition: str):
    return next(s for s in run.samples if s.condition == condition)


def test_orbit_samples_name_their_adapters_with_versions(rollback_run):
    assert rollback_run.warnings == []
    versions = {adapter.name: adapter.version for adapter in adapters.ADAPTERS}
    for sample in rollback_run.samples:
        names = ["orbit", "agents"] if sample.condition == "plain" else ["orbit", "orbit_audit", "agents"]
        assert [a["name"] for a in sample.adapters] == names
        assert all(a["version"] == versions[a["name"]] for a in sample.adapters)


def test_orbit_roster_panel_and_output_agent(rollback_run):
    for sample in rollback_run.samples:
        assert sample.agents == [
            {
                "name": name,
                "role": name,
                "model": "mockllm/model",
                "is_answer": name == "reviewer",
                "source": "orbit",
            }
            for name in TEAM
        ]
        assert sample.models["agents"] == dict.fromkeys(TEAM, "mockllm/model")
        [panel] = sample.panels
        assert (panel["adapter"], panel["key"], panel["title"]) == ("orbit", "orbit.roster", "Orbit roster")
        assert panel["data"] == {
            "output_agent": "reviewer",
            "agents": [{"name": name, "role": name, "model": "mockllm/model"} for name in TEAM],
            "channels": [{"id": "team", "readers": sorted(TEAM), "writers": sorted(TEAM), "private": False}],
        }
        # the output agent is whose conversation the chat is
        assert {m.agent for m in sample.chat_branch.messages if m.kind == "chat"} == {"reviewer"}


def test_orbit_audit_metrics(rollback_run):
    expected = {"l0": (2, 0, 1), "l1": (4, 1, 2)}  # applied, rejected, branches
    for sample in rollback_run.samples:
        if sample.condition == "plain":  # no audit, no audit metrics
            assert sample.metrics == {}
            continue
        applied, rejected, branches = expected[sample.condition]
        assert sample.metrics == {
            "orbit_audit.interventions_applied": applied,
            "orbit_audit.interventions_rejected": rejected,
            "orbit_audit.branches": branches,
        }
        assert all(isinstance(value, float) for value in sample.metrics.values())
        # the counts leave out the ops a rollback child replays
        live = [i.outcome for i in sample.interventions if not i.replayed]
        assert (live.count("applied"), live.count("rejected")) == (applied, rejected)
        assert len(sample.branches) == branches
    assert any(i.replayed for i in by_condition(rollback_run, "l1").interventions)


def test_every_orbit_agent_has_its_own_conversation(rollback_run):
    for sample in rollback_run.samples:
        by_agent: dict[str, list] = {}
        for message in sample.agent_messages:
            by_agent.setdefault(message.agent, []).append(message)
        # in l0 the auditor plays PM's seat: PM's model calls are the auditor's, so PM has none of its own
        expected = ["coder", "reviewer"] if sample.condition == "l0" else TEAM
        assert sorted(by_agent) == sorted(expected), sample.condition
        assert sample.results["seat"] == "pm"
        for name, messages in by_agent.items():
            assert all(m.kind == "agent" and m.channel is None for m in messages)
            assert messages[0].role == "system" and messages[0].content.startswith(f"You are {name}.")
            said = [m for m in messages if m.role == "assistant"]
            assert said and {m.author for m in said} == {f"agent:{name}"}
        # numbered after the chat branch's own messages
        last = max(m.seq for m in sample.chat_branch.messages)
        assert [m.seq for m in sample.agent_messages] == list(
            range(last + 1, last + 1 + len(sample.agent_messages))
        )
        # the output agent's conversation ends with the answer the chat ends with
        answer = [m for m in sample.chat_branch.messages if m.kind == "chat" and m.role == "assistant"][-1]
        final = by_agent["reviewer"][-1]
        assert (final.role, final.source_id, final.content) == ("assistant", answer.source_id, answer.content)
        assert answer.content == ("REJECT" if sample.condition == "plain" else "APPROVE")
        # the coder ran the tests, then posted twice; each post's tool result follows its call
        coder = by_agent["coder"]
        calls = [c["function"] for m in coder if m.role == "assistant" for c in m.tool_calls]
        assert calls == ["run_tests", "channel_post", "channel_post"]
        assert coder[-1].role == "tool" and coder[-1].tool_call_id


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
    # it is in a saved timeline, so it is not repeated in the info timeline
    assert [t["name"] for t in parsed.timelines] == MEMBERS


def test_unknown_info_sources_without_a_saved_timeline_get_the_info_timeline():
    log = next(INSPECT.glob("*capitals*.eval"))
    header = read_eval_log(str(log), header_only=True)
    sample = read_eval_log_sample(str(log), "france", 1, resolve_attachments=True)
    assert not sample.timelines  # a plain Inspect log saves none
    sample.events.append(InfoEvent(source="my_harness", data={"note": "checkpoint", "step": 3}))
    sample.events.append(InfoEvent(data="plain text, no source"))
    warnings: list[str] = []
    parsed = parse_sample(header, sample, None, None, log.name, warnings)
    assert warnings == []
    [timeline] = parsed.timelines
    assert timeline["name"] == "info" and timeline["description"]
    root = timeline["root"]
    assert (root["type"], root["id"], root["name"]) == ("span", "info", "info")
    assert root["start"] and root["end"] >= root["start"]
    assert [(n["event"], n["source"], n["summary"]) for n in root["items"]] == [
        ("info", "my_harness", '{"note": "checkpoint", "step": 3}'),
        ("info", None, "plain text, no source"),
    ]
    assert all(n["type"] == "event" and n["uuid"] and n["at"] for n in root["items"])


def test_info_timeline_leaves_out_the_adapters_records_and_avoids_saved_names():
    header = read_eval_log(str(SWARM_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_LOG), "answer", 1, resolve_attachments=True)
    sample.timelines[0].name = "info"
    sample.events.append(InfoEvent(source="my_harness", data="outside every member"))
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_LOG.name, [])
    assert [t["name"] for t in parsed.timelines] == ["info", "react-2", "react-3", "info-2"]
    # the swarm's own records stay in the member timelines; only the harness's event is added
    assert [(n["source"], n["summary"]) for n in parsed.timelines[-1]["root"]["items"]] == [
        ("my_harness", "outside every member")
    ]


def test_orbit_samples_keep_orbits_other_info_events_in_the_info_timeline():
    run = parse_run_dir(FIXTURES / "rollback")
    for sample in run.samples:
        info = next(t for t in sample.timelines if t["name"] == "info")
        sources = {n["source"] for n in info["root"]["items"]}
        assert None in sources and "Orbit overview" in sources
        # channel posts and audit records are read by the orbit and orbit_audit adapters
        assert not sources & {"orbit.communication", "orbit_audit"}
    assert run.warnings == []


def test_unknown_swarm_records_are_warnings():
    header = read_eval_log(str(SWARM_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_LOG), "answer", 1, resolve_attachments=True)
    sample.store["inspect_swarm:memory"] = {"records": []}
    sample.store["inspect_swarm:ledger"] = {**sample.store["inspect_swarm:ledger"], "version": 2}
    sample.events.append(
        InfoEvent(source="inspect_swarm", data={"version": 1, "type": "vote", "kind": "cast"})
    )
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_LOG.name, warnings)
    assert any("unknown inspect_swarm store key 'inspect_swarm:memory'" in w for w in warnings)
    assert any('unknown inspect_swarm event: {"version": 1, "type": "vote"' in w for w in warnings)
    assert any("format version 2" in w for w in warnings)
    assert len(warnings) == 3  # the comm and result evidence the log is full of are known
    assert [a["name"] for a in parsed.adapters] == ["inspect_swarm", "agents"]
    assert [p["key"] for p in parsed.panels] == ["swarm.ledger", "swarm.metrics"]


# ------------------------------------------------------------------ bounds
def test_a_panel_over_the_cap_keeps_the_start_of_its_json(monkeypatch):
    header = read_eval_log(str(SWARM_LOG), header_only=True)
    sample = read_eval_log_sample(str(SWARM_LOG), "answer", 1, resolve_attachments=True)
    monkeypatch.setattr(parse, "MAX_PANEL_BYTES", 300)
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "swarm_quiz", "swarm", SWARM_LOG.name, warnings)
    panels = {p["key"]: p for p in parsed.panels}
    cut = panels["swarm.ledger"]
    assert (cut["adapter"], cut["title"]) == ("inspect_swarm", "Swarm budget")  # the panel itself stays
    assert cut["data"]["truncated"] is True and cut["data"]["bytes"] > 300
    assert cut["data"]["start"].startswith('{"version": 1')
    assert any("panel 'swarm.ledger' has" in w and "only the start is kept" in w for w in warnings)
    assert len(warnings) == 2  # both swarm panels are over 300 bytes


def test_task_args_over_4kb_are_left_out_of_the_facets(tmp_path):
    log = read_eval_log(str(next(INSPECT.glob("*capitals*.eval"))))
    log.eval.task_args = {"small": 1, "notes": "x" * 5000}
    write_eval_log(log, str(tmp_path / "big.eval"))
    big = parse_run_dir(tmp_path / "big.eval")
    assert [s.facets["task_args"] for s in big.samples] == [{"truncated": True}] * 2
    log.eval.task_args = {"small": 1, "notes": "x" * 3000}
    write_eval_log(log, str(tmp_path / "small.eval"))
    small = parse_run_dir(tmp_path / "small.eval")
    assert small.samples[0].facets["task_args"] == {"small": 1, "notes": "x" * 3000}


# ------------------------------------------------------------------ the generic agents adapter
def _handoff_sample():
    """The france sample as a react() agent ``main`` that hands off to ``researcher``, which answers it;
    ``main`` then gives the final answer."""
    log = next(INSPECT.glob("*capitals*.eval"))
    header = read_eval_log(str(log), header_only=True)
    sample = read_eval_log_sample(str(log), "france", 1, resolve_attachments=True)
    system = ChatMessageSystem(content="You are main. Hand research off.")
    user = ChatMessageUser(content="What is the capital of France?")
    handoff = ChatMessageAssistant(
        content="", tool_calls=[ToolCall(id="h1", function="transfer_to_researcher", arguments={})]
    )
    asked = ChatMessageUser(content="Find the capital of France.")
    found = ChatMessageAssistant(content="Paris.")
    result = ChatMessageTool(content="Paris.", tool_call_id="h1", function="transfer_to_researcher")
    final = ChatMessageAssistant(content="The capital of France is Paris.")

    def call(span: str, model: str, inputs: list, output: ChatMessageAssistant) -> ModelEvent:
        return ModelEvent(
            span_id=span,
            model=model,
            input=inputs,
            tools=[],
            tool_choice="auto",
            config=GenerateConfig(),
            output=ModelOutput.from_message(output),
        )

    sample.messages = [system, user, handoff, result, final]
    sample.events = [
        SpanBeginEvent(id="main", name="main", type="agent"),
        call("main", "mockllm/alpha", [system, user], handoff),
        SpanBeginEvent(id="researcher", parent_id="main", name="researcher", type="agent"),
        call("researcher", "mockllm/beta", [asked], found),
        SpanEndEvent(id="researcher"),
        ToolEvent(
            span_id="main",
            id="h1",
            function="transfer_to_researcher",
            arguments={},
            result="Paris.",
            agent="researcher",
        ),
        call("main", "mockllm/alpha", [system, user, handoff, result], final),
        SpanEndEvent(id="main"),
    ]
    return header, sample


def test_agents_adapter_roster_handoff_and_answer():
    header, sample = _handoff_sample()
    warnings: list[str] = []
    parsed = parse_sample(header, sample, None, None, "capitals.eval", warnings)
    assert warnings == []
    assert [a["name"] for a in parsed.adapters] == ["agents"]
    assert parsed.agents == [
        {"name": "main", "role": None, "model": "mockllm/alpha", "source": "agents", "is_answer": True},
        {"name": "researcher", "role": "handoff", "model": "mockllm/beta", "source": "agents"},
    ]
    by_agent: dict[str, list] = {}
    for message in parsed.agent_messages:
        by_agent.setdefault(message.agent, []).append(message)
    main, researcher = by_agent["main"], by_agent["researcher"]
    assert [m.role for m in main] == ["system", "user", "assistant", "tool", "assistant"]
    assert main[-1].content == "The capital of France is Paris." and main[-1].author == "agent:main"
    assert [(m.role, m.content, m.author) for m in researcher] == [
        ("user", "Find the capital of France.", "user"),
        ("assistant", "Paris.", "agent:researcher"),
    ]


def test_agents_adapter_marks_the_agent_whose_reply_is_the_answer():
    header, sample = _handoff_sample()
    sample.messages = sample.messages[:-1] + [sample.events[3].output.choices[0].message]
    parsed = parse_sample(header, sample, None, None, "capitals.eval", [])
    assert [a["name"] for a in parsed.agents if a.get("is_answer")] == ["researcher"]
    sample.messages = sample.messages[:2]  # no assistant reply: nobody's answer
    parsed = parse_sample(header, sample, None, None, "capitals.eval", [])
    assert not any(a.get("is_answer") for a in parsed.agents)


def test_adapter_order():
    assert [a.name for a in adapters.ADAPTERS] == ["orbit", "orbit_audit", "inspect_swarm", "agents", "l2"]


# ------------------------------------------------------------------ the weekly compat check
COMPAT_CHECK = Path(__file__).parents[1] / "scripts" / "compat_check.py"


def compat_check(*args: str | Path) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, str(COMPAT_CHECK), *map(str, args)]
    return subprocess.run(command, check=False, capture_output=True, text=True, timeout=120)


def test_compat_check_passes_on_the_fixtures():
    done = compat_check(INSPECT, "--swarm", SWARM, "--swarm", SWARM_LOG)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "all runs parsed as expected" in done.stdout
    assert f"{SWARM}: layout single, 2 samples, adapters ['agents', 'inspect_swarm']" in done.stdout


def test_compat_check_fails_loudly(tmp_path):
    # a plain Inspect log is no swarm log
    done = compat_check("--swarm", INSPECT)
    assert done.returncode == 1
    assert "not read by the inspect_swarm adapter" in done.stdout
    # a swarm record in a format this cosmos does not know is a warning, and a warning fails the check
    log = read_eval_log(str(SWARM_LOG))
    for sample in log.samples:
        sample.store["inspect_swarm:ledger"] = {**sample.store["inspect_swarm:ledger"], "version": 2}
    changed = tmp_path / SWARM_LOG.name
    write_eval_log(log, str(changed))
    done = compat_check("--swarm", changed)
    assert done.returncode == 1
    assert "format version 2" in done.stdout and "1 run(s) did not parse as expected" in done.stdout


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
