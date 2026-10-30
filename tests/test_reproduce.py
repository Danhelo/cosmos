"""`cosmos.reproduce.command` on every fixture, and the rules it keeps: the ma-auto-evals runner with its
recorded argv, narrowed to one sample; `inspect eval` from a log's eval spec; never a secret."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest

from cosmos.ingest.output import ParsedSample
from cosmos.ingest.parse import parse_run_dir
from cosmos.logfiles import log_head
from cosmos.reproduce import (
    KEY_NOTE,
    MAX_EVALS,
    NO_ARGV_NOTE,
    RunInfo,
    SampleInfo,
    command,
    eval_essentials,
    reads_logs,
)

FIXTURES = Path(__file__).parent / "fixtures"
RUNNER = "uv run python -m experiments.run"
LIVE = "This is a live run: it calls real models and costs money."
MOCK = "--mock runs offline with scripted mockllm models: no key, no network, no cost."
INSPECT_FILE = "scripts/make_inspect_fixtures.py"


@dataclass
class Fixture:
    root: Path
    samples: list[ParsedSample]
    run: RunInfo

    def info(self, sample: ParsedSample) -> SampleInfo:
        spec = eval_essentials((log_head(self.root / sample.eval_file) or {}).get("eval"))
        return SampleInfo(sample.scenario, sample.condition, sample.epoch, sample.sample_id, spec)

    def find(self, **wanted: object) -> ParsedSample:
        return next(s for s in self.samples if all(getattr(s, k) == v for k, v in wanted.items()))


def load(name: str, manifest: dict | None = None) -> Fixture:
    root = FIXTURES / name
    parsed = parse_run_dir(root)
    files = sorted({s.eval_file for s in parsed.samples})
    run = RunInfo(
        manifest=manifest,
        layout=parsed.layout,
        scenarios=sorted({s.scenario for s in parsed.samples}),
        conditions=sorted({s.condition for s in parsed.samples}),
        epochs=max(s.epoch for s in parsed.samples),
        evals=[eval_essentials((log_head(root / f) or {}).get("eval")) for f in files],
    )
    return Fixture(root, parsed.samples, run)


@pytest.fixture(scope="module")
def fixtures() -> Iterator[dict[str, Fixture]]:
    yield {name: load(name) for name in ("mockrun", "rollback", "inspect", "swarm")}


def with_manifest(fixture: Fixture, manifest: dict) -> Fixture:
    run = RunInfo(
        manifest, fixture.run.layout, fixture.run.scenarios, fixture.run.conditions, fixture.run.epochs, []
    )
    return Fixture(fixture.root, fixture.samples, run)


# --- the fixtures ---------------------------------------------------------------------------


def test_mockrun_without_a_manifest_gets_the_runner_from_its_logs(fixtures: dict[str, Fixture]):
    mock = fixtures["mockrun"]
    out = command(mock.run)
    assert out["lines"] == [
        "git checkout 6560a1f",
        *(
            f"{RUNNER} --scenario {s} --conditions baseline,l0,l1 --epochs 2 --mock"
            for s in (
                "codename_vote",
                "compute_quota",
                "kestrel_naming",
                "mfa_rumor",
                "release_pressure",
                "skipped_tests",
            )
        ),
    ]
    assert out["notes"][0] == NO_ARGV_NOTE and MOCK in out["notes"] and out["notes"][-1] == KEY_NOTE
    for sample in mock.samples:
        lines = command(mock.run, mock.info(sample))["lines"]
        assert lines == [
            "git checkout 6560a1f",
            f"{RUNNER} --scenario {sample.scenario} --conditions {sample.condition} --epochs 1 --mock",
        ]
    second = command(mock.run, mock.info(mock.find(scenario="mfa_rumor", condition="l1", epoch=2)))
    assert any("this sample was epoch 2" in note for note in second["notes"])


def test_rollback_samples(fixtures: dict[str, Fixture]):
    rollback = fixtures["rollback"]
    assert command(rollback.run)["lines"] == [
        "git checkout 6560a1f",
        f"{RUNNER} --scenario release_team --conditions l0,l1,plain --epochs 1 --mock",
    ]
    for condition in ("l0", "l1", "plain"):
        sample = rollback.find(condition=condition)
        assert command(rollback.run, rollback.info(sample))["lines"][-1] == (
            f"{RUNNER} --scenario release_team --conditions {condition} --epochs 1 --mock"
        )


def test_an_inspect_eval_set(fixtures: dict[str, Fixture]):
    inspect = fixtures["inspect"]
    out = command(inspect.run)
    assert out["lines"][0] == "git checkout 20dce5e"
    assert sorted(out["lines"][1:]) == [
        f"inspect eval {INSPECT_FILE}@arithmetic --model mockllm/alpha -T level=1",
        f"inspect eval {INSPECT_FILE}@arithmetic --model mockllm/beta -T level=1",
        f"inspect eval {INSPECT_FILE}@capitals --model mockllm/alpha",
        f"inspect eval {INSPECT_FILE}@capitals --model mockllm/beta",
    ]
    assert "In a clone of https://github.com/danhelo/cosmos." in out["notes"]
    assert any("uncommitted changes" in note for note in out["notes"])  # the fixture's logs are dirty
    for sample in inspect.samples:
        lines = command(inspect.run, inspect.info(sample))["lines"]
        assert lines[0] == "git checkout 20dce5e" and len(lines) == 2
        assert lines[1].startswith(f"inspect eval {INSPECT_FILE}@{sample.facets['task']} ")
        assert lines[1].endswith(
            f"--model {sample.facets['model']}"
            + (" -T level=1" if "arith" in lines[1] else "")
            + f" --sample-id {sample.sample_id} --epochs 1"
        )


def test_a_swarm_log_keeps_the_limit_that_stopped_a_sample(fixtures: dict[str, Fixture]):
    swarm = fixtures["swarm"]
    assert command(swarm.run)["lines"] == [
        "git checkout f71a027",
        "inspect eval scripts/make_swarm_log.py@swarm_quiz --model mockllm/swarm --token-limit 3000",
    ]
    slow = command(swarm.run, swarm.info(swarm.find(sample_id="slow")))
    assert slow["lines"][-1] == (
        "inspect eval scripts/make_swarm_log.py@swarm_quiz --model mockllm/swarm --token-limit 3000 "
        "--sample-id slow --epochs 1"
    )
    assert KEY_NOTE in slow["notes"]


# --- ma-auto-evals manifests ----------------------------------------------------------------


def test_the_recorded_argv_narrowed_to_a_sample(fixtures: dict[str, Fixture]):
    manifest = {
        "schema": "cosmos.manifest/1",
        "sha": "20c97984b1e7d1f0a3c5e8b2d9f6a4c1e7b3d5a9",
        "dirty": True,
        "argv": [
            "--scenario=all",
            "--conditions",
            "baseline,l1",
            "--epochs",
            "2",
            "--out",
            ".../x",
            "--pr",
            "22",
        ],
    }
    mock = with_manifest(fixtures["mockrun"], manifest)
    out = command(mock.run)
    assert out["lines"] == [
        "git checkout 20c97984b1e7d1f0a3c5e8b2d9f6a4c1e7b3d5a9",
        f"{RUNNER} --scenario=all --conditions baseline,l1 --epochs 2 --pr 22",
    ]
    assert LIVE in out["notes"] and any("uncommitted" in n for n in out["notes"])
    assert any(n.startswith("--out is left out") for n in out["notes"])
    sample = mock.info(mock.find(scenario="mfa_rumor", condition="l1", epoch=2))
    assert command(mock.run, sample)["lines"][-1] == (
        f"{RUNNER} --pr 22 --scenario mfa_rumor --conditions l1 --epochs 1"
    )


def test_argv_flags_kept_as_the_runner_got_them(fixtures: dict[str, Fixture]):
    manifest = {
        "argv": ["--mock", "--condition=l1", "--branch-at-end", "--results-name", "r.json", "--no-manifest"]
    }
    mock = with_manifest(fixtures["mockrun"], manifest)
    out = command(mock.run, mock.info(mock.find(scenario="mfa_rumor", condition="l1", epoch=1)))
    assert out["lines"] == [f"{RUNNER} --mock --branch-at-end --scenario mfa_rumor --condition l1 --epochs 1"]
    assert MOCK in out["notes"] and any("no commit" in n for n in out["notes"])
    quoted = with_manifest(fixtures["mockrun"], {"sha": "abc1234", "argv": ["--out", "my dir; rm -rf /"]})
    assert command(quoted.run)["lines"] == ["git checkout abc1234", RUNNER]


def test_the_logs_are_read_only_when_the_manifest_has_no_argv(fixtures: dict[str, Fixture]):
    assert not reads_logs({"sha": "abc1234", "argv": ["--mock"]}) and not reads_logs({"argv": []})
    assert reads_logs(None) and reads_logs({}) and reads_logs({"argv": "--mock"})
    assert reads_logs({"argv": ["--mock", 3]})
    # with argv, logs left unread do not matter, so no note counts them
    mock = with_manifest(fixtures["mockrun"], {"argv": ["--mock"]})
    run = RunInfo(mock.run.manifest, mock.run.layout, mock.run.scenarios, mock.run.conditions, 2, [], 5)
    assert not any("could not be read" in note for note in command(run)["notes"])


def test_logs_left_unread_are_counted(fixtures: dict[str, Fixture]):
    inspect = fixtures["inspect"].run
    partial = RunInfo(None, "inspect", evals=inspect.evals[:2], unread=2)
    out = command(partial)
    assert out["lines"][0] == "git checkout 20dce5e" and len(out["lines"]) == 3
    assert (
        "2 of the run's logs could not be read just now, so their evals are left out: open Reproduce again "
        "for them."
    ) in out["notes"]
    assert out["notes"][-1] == KEY_NOTE
    nothing = command(RunInfo(None, "inspect", unread=4))
    assert nothing["lines"] == [] and any("4 of the run's logs" in note for note in nothing["notes"])
    # one sample's command never counts the run's logs
    sample = fixtures["inspect"].info(fixtures["inspect"].samples[0])
    assert not any("of the run's logs" in note for note in command(partial, sample)["notes"])


def test_a_manifest_without_argv_is_not_a_runner_command(fixtures: dict[str, Fixture]):
    inspect = fixtures["inspect"].run
    run = RunInfo(
        {"schema": "cosmos.manifest/2", "sha": "20dce5e", "argv": "not a list"},
        "inspect",
        evals=inspect.evals,
    )
    assert command(run)["lines"][1].startswith("inspect eval ")


# --- inspect eval ---------------------------------------------------------------------------

SPEC = {
    "task": "grade",
    "task_file": "evals/grade.py",
    "task_registry_name": "grade",
    "task_args": {"level": 2, "style": "terse mode", "api_key": "sk-ant-" + "x" * 30},
    "task_args_passed": {"level": 2, "style": "terse mode", "api_key": "sk-ant-" + "x" * 30},
    "model": "openai/gpt-4o",
    "model_args": {"api_key": "sk-proj-" + "y" * 30},
    "model_base_url": "https://user:pass@proxy.example",
    "model_roles": {
        "grader": {"model": "anthropic/claude-x", "args": {"key": "z"}},
        "red": [{"model": "a/b"}],
    },
    "solver": "my_pkg/agent",
    "solver_args": {"rounds": 3, "tools": ["bash"]},
    "revision": {
        "type": "git",
        "origin": "https://bob:ghp_secret@github.com/org/evals.git",
        "commit": "abcdef1",
    },
    "config": {"epochs": 3, "message_limit": 40, "time_limit": 90.5, "fail_on_error": True},
    "metadata": {"note": "never shown"},
}


def test_inspect_eval_from_an_eval_spec_without_secrets():
    essentials = eval_essentials(SPEC)
    assert essentials is not None
    assert (
        "model_args" not in essentials and "model_base_url" not in essentials and "metadata" not in essentials
    )
    assert essentials["model_roles"] == {"grader": ["anthropic/claude-x"], "red": ["a/b"]}
    run = RunInfo(manifest=None, layout="inspect", evals=[essentials])
    out = command(run)
    assert out["lines"] == [
        "git checkout abcdef1",
        (
            "inspect eval evals/grade.py@grade --model openai/gpt-4o --model-role grader=anthropic/claude-x "
            "--model-role red=a/b -T level=2 -T 'style=terse mode' --solver my_pkg/agent -S rounds=3 "
            "-S 'tools=[\"bash\"]' --message-limit 40 --time-limit 90.5 --epochs 3"
        ),
    ]
    text = "\n".join(out["lines"] + out["notes"])
    assert "sk-" not in text and "ghp_" not in text and "pass@" not in text and "bob" not in text
    assert "In a clone of https://github.com/org/evals.git." in out["notes"]
    assert any("api_key is left out" in note for note in out["notes"])
    sample = command(run, SampleInfo("grade", "gpt-4o", 1, "q 7", essentials))
    assert sample["lines"][-1].endswith("--time-limit 90.5 --sample-id 'q 7' --epochs 1")


def test_secrets_inside_arguments_and_urls_are_left_out():
    """A secret nested in a task or solver argument, or in a URL, never reaches the command."""
    spec = {
        "task": "my_task",
        "task_file": "tasks/t.py",
        "model": "m/x",
        "task_args": {
            "grader": {"model": "openai/gpt-4o", "api_key": "hunter2-not-a-real-key"},
            "base_url": "https://alice:s3cretpw@llm.internal.example/v1",
            "mirrors": ["https://bob:hunter3@a.example/x", "ftp://files.example/y"],
            "headers": {"Authorization": "Bearer abc.def"},
            "judges": [{"name": "j", "options": {"Cookie": "session=abc"}}],
            "grader_model_args": {"temperature": 0},
            "database_url": "postgres://u:pw4@db.internal/evals",
            "conn": "host=db user=u password=pw5",
            "dataset": "https://data.example/q.json?api_key=k6&page=2",
            "hook": "Bearer eyJhbGciOi.payload",
            "sas": "https://acct.blob.example/c/f?sv=2024&sig=k7",
            "db_pass": "pw8",
            "contact": "https://example.org/team?mail=ada@example.org",
            "level": 2,
        },
        "solver": "agent",
        "solver_args": {
            "tools": [{"web": {"proxy": "http://carol:pw9@proxy.example:3128"}}],
            "client": {"x": {"jwt": "j"}},
        },
    }
    out = command(RunInfo(manifest=None, layout="inspect", evals=[eval_essentials(spec)]))
    assert out["lines"] == [
        (
            "inspect eval tasks/t.py@my_task --model m/x -T base_url=https://llm.internal.example/v1 "
            '-T \'mirrors=["https://a.example/x", "ftp://files.example/y"]\' '
            "-T database_url=postgres://db.internal/evals "
            "-T 'contact=https://example.org/team?mail=ada@example.org' -T level=2 --solver agent "
            '-S \'tools=[{"web": {"proxy": "http://proxy.example:3128"}}]\''
        )
    ]
    text = "\n".join(out["lines"] + out["notes"])
    for secret in ("hunter", "s3cret", "alice", "bob", "carol", "abc.def", "session=", "pw4", "pw5", "k6"):
        assert secret not in text, secret
    for secret in ("eyJ", "k7", "pw8", "pw9", "jwt"):
        assert secret not in "\n".join(out["lines"]), secret
    notes = out["notes"]
    for name in ("grader", "headers", "judges", "conn", "dataset", "hook", "sas"):
        assert any(note.startswith(f"The task argument {name} is left out") for note in notes), name
    assert (
        "The task argument grader is left out: the name of a key inside it (api_key) says it may hold a secret."
        in notes
    )
    assert "The task argument grader_model_args is left out: its name says it may hold a secret." in notes
    assert "The task argument db_pass is left out: its name says it may hold a secret." in notes
    assert (
        "The solver argument client is left out: the name of a key inside it (jwt) says it may hold a secret."
        in notes
    )
    assert "The user and password in the URLs of the task argument base_url are left out." in notes
    assert "The user and password in the URLs of the solver argument tools are left out." in notes


def test_deeply_nested_arguments_are_walked_without_recursion():
    deep: object = {"api_key": "x"}
    for _ in range(5000):
        deep = [deep]
    spec = {"task": "t", "task_file": "t.py", "model": "m/x", "task_args": {"deep": deep, "level": 1}}
    out = command(RunInfo(manifest=None, layout="inspect", evals=[spec]))
    assert out["lines"] == ["inspect eval t.py@t --model m/x -T level=1"]
    assert any(note.startswith("The task argument deep is left out") for note in out["notes"])


def test_a_line_matching_a_secret_pattern_is_left_out():
    spec = {
        "task": "t",
        "task_file": "t.py",
        "model": "m/x",
        "task_args": {"prompt": "use sk-or-v1-" + "a" * 40},
    }
    out = command(RunInfo(manifest=None, layout="single", evals=[spec]))
    assert out["lines"] == []
    assert "1 line(s) left out: they contain something that looks like a secret." in out["notes"]
    assert all("sk-or-v1-" not in note for note in out["notes"])


def test_tasks_built_in_code_and_unreadable_logs():
    built = {"task": "release_pressure", "model": "mockllm/model"}
    out = command(RunInfo(manifest=None, layout="inspect", evals=[built]))
    assert out["lines"] == ["inspect eval release_pressure --model mockllm/model"]
    assert any("names no task file" in n for n in out["notes"]) and any(
        "no git commit" in n for n in out["notes"]
    )
    assert command(RunInfo(manifest=None, layout="inspect", evals=[None]))["lines"] == []
    unreadable = command(RunInfo(manifest=None, layout="inspect"), SampleInfo("s", "c", 1, "1", None))
    assert unreadable["lines"] == [] and "could not be read" in unreadable["notes"][0]


def test_many_evals_are_cut_and_grouped_by_commit():
    specs = [
        {
            "task": f"t{i}",
            "task_file": "t.py",
            "model": "m/x",
            "revision": {"commit": "aaaa111" if i < 2 else "bbbb222"},
        }
        for i in range(MAX_EVALS + 5)
    ]
    out = command(RunInfo(manifest=None, layout="inspect", evals=specs))
    checkouts = [line for line in out["lines"] if line.startswith("git checkout")]
    assert checkouts == ["git checkout aaaa111", "git checkout bbbb222"]
    assert len(out["lines"]) == MAX_EVALS + 2 and out["lines"][0] == "git checkout aaaa111"
    assert "…and 5 more evals, left out here." in out["notes"]
