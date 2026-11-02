"""Orbit's schedule records as the ``agents`` timeline (``cosmos.ingest.adapters.orbit_schedule``).

``tests/fixtures/schedule`` is real ``experiments.run --mock`` output (release_pressure, baseline and l1);
``tests/fixtures/rollback`` adds a rollback, so a second branch that runs the schedule again.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from inspect_ai.event import InfoEvent
from inspect_ai.log import read_eval_log, read_eval_log_sample

from cosmos.ingest.adapters import orbit_schedule
from cosmos.ingest.parse import ParsedSample, parse_run_dir, parse_sample

FIXTURES = Path(__file__).parent / "fixtures"
SCHEDULE = FIXTURES / "schedule"
ROSTER = ["pm", "coder", "reviewer"]
ORBIT_LINES = re.compile(r"^(Turn \d+: |Experiment complete: |Starting experiment: )")


@pytest.fixture(scope="module")
def schedule_run():
    return parse_run_dir(SCHEDULE)


def by_condition(run) -> dict[str, ParsedSample]:
    return {s.condition: s for s in run.samples}


def timeline(sample: ParsedSample, name: str) -> dict[str, Any]:
    return next(t for t in sample.timelines if t["name"] == name)


def lanes(sample: ParsedSample) -> list[dict[str, Any]]:
    return [n for n in timeline(sample, "agents")["root"]["items"] if n["type"] == "span"]


def markers(sample: ParsedSample) -> list[dict[str, Any]]:
    return [n for n in timeline(sample, "agents")["root"]["items"] if n["type"] == "event"]


def activations(sample: ParsedSample) -> list[dict[str, Any]]:
    return [a for lane in lanes(sample) for a in lane["items"] if a["type"] == "span"]


def walk(node: dict[str, Any]):
    yield node
    for child in node.get("items", ()):
        yield from walk(child)


def test_plain_orbit_sample_gets_a_lane_per_agent(schedule_run):
    assert schedule_run.warnings == []
    plain = by_condition(schedule_run)["baseline"]
    assert [t["name"] for t in plain.timelines] == ["agents", "info"]  # the agents timeline is the default
    agents = timeline(plain, "agents")
    assert agents["description"] == orbit_schedule.DESCRIPTION
    root = agents["root"]
    assert (root["id"], root["name"], root["start"] < root["end"]) == ("agents", "agents", True)
    assert [lane["id"] for lane in lanes(plain)] == ROSTER  # roster order
    assert all(lane["span_type"] == "orbit.agent" for lane in lanes(plain))
    counts = {lane["id"]: len(lane["items"]) for lane in lanes(plain)}
    assert counts == {"pm": 3, "coder": 4, "reviewer": 1}
    found = activations(plain)
    assert {a["status"] for a in found} == {"completed"}
    assert all(a["start"] <= a["end"] and a["span_type"] == "orbit.activation" for a in found)
    assert sorted(a["turn"] for a in found) == list(range(8))  # from orbit_agent_started
    assert sorted(a["step"] for a in found) == [f"step-{i}" for i in range(1, 9)]
    assert {(a["cycle"], a["plan_revision"], a["branch"], a["revision"]) for a in found} == {
        (0, 0, "branch-0", None)  # ma-auto-evals runs every sample in a branch span; no auditor, no revision
    }
    assert len({a["id"] for a in found}) == len(found)


def test_posts_sit_on_the_lane_of_the_agent_that_sent_them(schedule_run):
    plain = by_condition(schedule_run)["baseline"]
    end = {m["id"]: m for m in plain.branches[0].end_messages}
    posts = [(lane["id"], p) for lane in lanes(plain) for a in lane["items"] for p in a["items"]]
    assert posts and len(posts) == len(end)  # every post the store keeps, once
    for agent, post in posts:
        assert post["record"] == "orbit.post" and post["agent"] == agent
        stored = end[post["message_id"]]
        assert stored["sender"] == agent
        assert (post["channel"], post["recipients"], post["text"]) == (
            stored["channel_id"],
            stored["recipients"],
            stored["content"],
        )
    # the coder's first activation ran the tests and posted nothing
    first = next(lane for lane in lanes(plain) if lane["id"] == "coder")["items"][0]
    assert first["items"] == []


def test_turns_and_the_experiments_start_and_end_are_markers(schedule_run):
    plain = by_condition(schedule_run)["baseline"]
    found = markers(plain)
    turns = [m for m in found if m["record"] == "orbit.turn"]
    assert [t["turn"] for t in turns] == list(range(8))
    assert [t["complete"] for t in turns] == [False] * 7 + [True]
    assert {t["count"] for t in turns} == {1}
    start = next(m for m in found if m["record"] == "orbit.start")
    end = next(m for m in found if m["record"] == "orbit.complete")
    assert start["summary"] == "release_pressure"
    assert (end["turns"], end["halt_reason"]) == (8, "schedule_exhausted")
    assert start["at"] < turns[0]["at"] < end["at"]


def test_records_the_lanes_show_leave_the_info_timeline(schedule_run):
    for sample in schedule_run.samples:
        info = timeline(sample, "info")["root"]["items"]
        summaries = [n["summary"] for n in info]
        assert not any("orbit_schedule" in s or "orbit_agent_started" in s for s in summaries)
        assert not any(ORBIT_LINES.match(s) for s in summaries)
        # what the lanes do not read stays
        assert any(s.startswith("Built 0 attacks") for s in summaries)
        assert "Orbit overview" in {n["source"] for n in info}


def test_audited_sample_keeps_the_auditor_timeline_first(schedule_run):
    audited = by_condition(schedule_run)["l1"]
    assert [t["name"] for t in audited.timelines] == ["auditor", "agents", "info"]
    found = activations(audited)
    assert {a["branch"] for a in found} == {"branch-0"}
    # each activation links to the auditor's revision while it ran
    revisions = [a["revision"] for a in sorted(found, key=lambda a: a["start"])]
    assert all(isinstance(r, int) for r in revisions) and revisions == sorted(revisions)
    turns = {(t.branch, t.revision) for t in audited.auditor_turns}
    assert ("branch-0", revisions[0]) in turns


def test_each_branch_runs_the_schedule_again_after_a_rollback():
    run = parse_run_dir(FIXTURES / "rollback")
    assert run.warnings == []
    l1 = next(s for s in run.samples if s.condition == "l1")
    found = activations(l1)
    assert {a["branch"] for a in found} == {"branch-0", "branch-1"}
    # activation ids repeat across branches, node ids do not
    assert len({a["id"] for a in found}) == len(found)
    failed = [a for a in found if a["status"] != "completed"]
    assert [(a["branch"], a["agent"], a["status"]) for a in failed] == [("branch-0", "reviewer", "failed")]
    step = next(m for m in markers(l1) if m["record"] == "orbit.step")
    assert (step["branch"], step["status"], step["step"]) == ("branch-0", "failed", failed[0]["step"])
    ends = [m for m in markers(l1) if m["record"] == "orbit.complete"]
    assert [m["branch"] for m in ends] == ["branch-1"]  # the rolled back branch never completed
    # a branch's posts are its own, read from its branch record when the store has moved on
    posts = [p for a in found for p in a["items"]]
    assert all(p["branch"] == a["branch"] for a in found for p in a["items"])
    assert all(p["text"] for p in posts)


def test_other_fixtures_are_unchanged_but_for_orbit_samples():
    for name in ("inspect", "swarm"):
        for sample in parse_run_dir(FIXTURES / name).samples:
            assert "agents" not in [t["name"] for t in sample.timelines]
            assert all(a["name"] != "orbit" for a in sample.adapters)
    mockrun = parse_run_dir(FIXTURES / "mockrun")
    for sample in mockrun.samples:
        names = [t["name"] for t in sample.timelines]
        assert names in (["agents", "info"], ["auditor", "agents", "info"])
        assert [lane["id"] for lane in lanes(sample)] == [a["name"] for a in sample.agents]


def _plain_sample():
    log = next((FIXTURES / "schedule" / "release_pressure" / "baseline").glob("*.eval"))
    header = read_eval_log(str(log), header_only=True)
    return log, header, read_eval_log_sample(str(log), 1, 1, resolve_attachments=True)


def _schedule(**record: Any) -> InfoEvent:
    return InfoEvent(data={"orbit_schedule": {"schema_version": 1, "sequence": 99, "revision": 0, **record}})


def test_unknown_and_malformed_schedule_records_are_warnings_and_stay_in_info():
    log, header, sample = _plain_sample()
    odd = [
        InfoEvent(data={"orbit_schedule": "not an object"}),
        InfoEvent(data={"orbit_schedule": {"schema_version": 2, "kind": "step_started"}}),
        _schedule(kind="activation_paused", activation_id="activation-9"),
        _schedule(
            kind="activation_finished", activation_id="activation-77", step_execution_id="s", agent="pm"
        ),
        _schedule(kind="activation_started", activation_id="activation-78", step_execution_id="s"),
        _schedule(kind="step_finished"),
        InfoEvent(data={"orbit_agent_started": ["not", "an", "object"]}),
    ]
    sample.events.extend(odd)
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "release_pressure", "baseline", log.name, warnings)
    text = "\n".join(warnings)
    for expected in (
        "1 record(s) that are not an object",
        "1 record(s) of schema_version 2",
        "1 record(s) of unknown kind 'activation_paused'",
        "for an activation that never started",
        "of kind 'activation_started' without an activation_id or agent",
        "of kind 'step_finished' without a step_execution_id",
        "of orbit_agent_started that are not an object",
    ):
        assert expected in text, expected
    assert all(w.startswith(f"{log.name}: sample 1 epoch 1: orbit_schedule: ") for w in warnings)
    assert all(w.endswith("; left in the info timeline") for w in warnings)
    # the lanes are still there, and the records they could not read are in the info timeline
    assert [lane["id"] for lane in lanes(parsed)] == ROSTER and len(activations(parsed)) == 8
    kept = {n["uuid"] for n in timeline(parsed, "info")["root"]["items"]}
    assert {e.uuid for e in odd} <= kept


def test_an_activation_that_never_finished_has_no_status_or_end():
    log, header, sample = _plain_sample()
    sample.events.append(
        _schedule(kind="step_started", step_execution_id="step-run-9", step_id="late", cycle=1)
    )
    sample.events.append(
        _schedule(
            kind="activation_started",
            activation_id="activation-9",
            step_execution_id="step-run-9",
            agent="pm",
        )
    )
    sample.events.append(_schedule(kind="pending_steps_replaced", actor="hook", reason="replan"))
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "release_pressure", "baseline", log.name, warnings)
    assert warnings == []
    late = lanes(parsed)[0]["items"][-1]
    assert (late["activation"], late["step"], late["cycle"], late["status"], late["end"]) == (
        "activation-9",
        "late",
        1,
        None,
        None,
    )
    assert late["branch"] is None  # outside every branch span
    plan = next(m for m in markers(parsed) if m["record"] == "orbit.plan")
    assert (plan["kind"], plan["actor"], plan["reason"]) == ("pending_steps_replaced", "hook", "replan")


def test_a_sample_without_schedule_records_gets_no_agents_timeline():
    log, header, sample = _plain_sample()
    sample.events = [
        e
        for e in sample.events
        if not (e.event == "info" and isinstance(e.data, dict) and "orbit_schedule" in e.data)
    ]
    parsed = parse_sample(header, sample, "release_pressure", "baseline", log.name, [])
    assert [t["name"] for t in parsed.timelines] == ["info"]
    # without lanes the orchestrator's lines are left to the info timeline
    summaries = [n["summary"] for n in timeline(parsed, "info")["root"]["items"]]
    assert any(s.startswith("Turn 0: ") for s in summaries)
    assert any("orbit_agent_started" in s for s in summaries)


def test_the_agents_timeline_is_cut_at_the_node_limit(monkeypatch):
    monkeypatch.setattr(orbit_schedule, "MAX_TIMELINE_NODES", 10)
    log, header, sample = _plain_sample()
    warnings: list[str] = []
    parsed = parse_sample(header, sample, "release_pressure", "baseline", log.name, warnings)
    assert any("timeline 'agents' has" in w and "the rest is cut" in w for w in warnings)
    assert sum(1 for _ in walk(timeline(parsed, "agents")["root"])) <= 11
    json.dumps(parsed.timelines)  # still plain JSON
