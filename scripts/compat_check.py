"""Parse Inspect logs with cosmos and fail loudly when a format changed (the weekly compat job).

    uv run python scripts/compat_check.py tests/fixtures/mockrun tests/fixtures/rollback \\
        tests/fixtures/inspect --swarm tests/fixtures/swarm --swarm /tmp/fresh-swarm

Each PATH is a run folder or a single log. A run fails when it has no samples or any parse warning (an
unknown record, an adapter that raised, a timeline that could not be read). A ``--swarm`` run must also be
read by the ``inspect_swarm`` adapter: every sample a roster of two members or more, each with a status, a
conversation and a timeline (or a span in one); the ledger and metrics panels; ``swarm.tokens`` above zero; and one answer
member in the run. ``.github/workflows/compat.yml`` runs it with the latest ``inspect_ai`` and
``inspect_swarm`` against the committed fixtures and a log ``scripts/make_swarm_log.py`` has just written.

Exits 1 naming each problem, 0 when everything parsed as expected.
"""

from __future__ import annotations

import argparse
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from cosmos.ingest.parse import ParsedRun, ParsedSample, parse_run_dir

SWARM_PANELS = {"swarm.ledger", "swarm.metrics"}


def _version(package: str) -> str:
    try:
        return version(package)
    except PackageNotFoundError:
        return "not installed"


def check_run(run: ParsedRun) -> list[str]:
    """Problems any run can have: no samples, or parse warnings."""
    problems = [] if run.samples else ["no samples"]
    problems += [f"warning: {w}" for w in run.warnings]
    return problems


def check_swarm_sample(sample: ParsedSample) -> list[str]:
    """What a sample written by inspect_swarm must give: members, panels, metrics, conversations, timelines."""
    where = f"sample {sample.sample_id} epoch {sample.epoch}"
    if "inspect_swarm" not in [a["name"] for a in sample.adapters]:
        return [f"{where}: not read by the inspect_swarm adapter (adapters: {sample.adapters})"]
    problems = []
    members = [a["name"] for a in sample.agents if a.get("source") == "inspect_swarm"]
    if len(members) < 2:
        problems.append(f"{where}: roster has {len(members)} member(s): {sample.agents}")
    if missing := [a["name"] for a in sample.agents if not a.get("status")]:
        problems.append(f"{where}: no status for {missing}")
    if missing := SWARM_PANELS - {p["key"] for p in sample.panels}:
        problems.append(f"{where}: missing panels {sorted(missing)}")
    if not sample.metrics.get("swarm.tokens"):
        problems.append(f"{where}: no swarm.tokens metric ({sample.metrics})")
    talked = {m.agent for m in sample.agent_messages}
    if missing := [name for name in members if name not in talked]:
        problems.append(f"{where}: no conversation for {missing}")
    # a timeline per member (inspect_swarm 0.2), or one timeline with a span per member (0.3 on)
    timelines = {t["name"] for t in sample.timelines} | {
        node["name"] for t in sample.timelines for node in _spans(t["root"])
    }
    if missing := [name for name in members if name not in timelines]:
        problems.append(f"{where}: no timeline for {missing}")
    return problems


def _spans(node: dict) -> list[dict]:
    """The spans below a timeline node, depth first."""
    found = []
    for item in node.get("items", []):
        if item.get("type") == "span":
            found += [item, *_spans(item)]
    return found


def check(path: Path, swarm: bool) -> list[str]:
    try:
        run = parse_run_dir(path)
    except Exception as error:  # noqa: BLE001 - report every path, not just the first that breaks
        return [f"could not parse: {type(error).__name__}: {error}"]
    adapters = sorted({a["name"] for s in run.samples for a in s.adapters})
    print(f"{path}: layout {run.layout}, {len(run.samples)} samples, adapters {adapters or '-'}")
    problems = check_run(run)
    if swarm:
        for sample in run.samples:
            problems += check_swarm_sample(sample)
        if not any(a.get("is_answer") for s in run.samples for a in s.agents):
            problems.append("no sample names an answer member")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("paths", nargs="*", type=Path, help="run folders or logs to parse")
    parser.add_argument(
        "--swarm", action="append", type=Path, default=[], help="a run or log inspect_swarm wrote"
    )
    args = parser.parse_args(argv)
    if not args.paths and not args.swarm:
        parser.error("give at least one path")
    print(f"inspect_ai {_version('inspect_ai')}, inspect_swarm {_version('inspect_swarm')}")
    failed = 0
    for path, swarm in [(p, False) for p in args.paths] + [(p, True) for p in args.swarm]:
        problems = check(path, swarm)
        for problem in problems:
            print(f"  FAIL {path}: {problem}")
        failed += bool(problems)
    if failed:
        print(f"{failed} run(s) did not parse as expected")
        return 1
    print("all runs parsed as expected")
    return 0


if __name__ == "__main__":
    sys.exit(main())
