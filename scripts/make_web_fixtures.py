"""Write the web app's test data from the parser's output of a Python test fixture.

    uv run python scripts/make_web_fixtures.py [web/src/lib/fixtures]

`rollback-l1.json` is the `release_team / l1` sample of `tests/fixtures/rollback` as the API would send it:
the roster's names, and for each branch its channel posts (`Message`) and its interventions, replayed ones
included (`Intervention`). `web/src/lib/exposure.test.ts` reads it. Ids are numbered in order, since the
API's come from the database.

`agents-timelines.json` holds Orbit's `agents` timeline (`GET /api/samples/{id}/timelines`) of two samples,
with their roster and branches: `plain`, the `release_pressure / baseline` sample of `tests/fixtures/schedule`,
and `rollback`, the `release_team / l1` sample of `tests/fixtures/rollback` (two branches, a failed
activation). `web/src/lib/timeline.test.ts` reads it.

`l2-results.json` is `tests/fixtures/l2` (4 variants x 3 epochs) as the Results tab reads it: its samples'
per-agent values and factor values, the run's factors (model x opening, from `cosmos.ingest.factors` as the loader derives
them), `RunDetail.measures`, and the API's results table for the
defaults and for post_judge by opening x model. Sample ids are 701 on, in the parser's order.
`web/src/lib/results.test.ts` and the mock (`web/src/mock/l2.ts`, which counts the same way) read it.

`web/public/mock/l2-report.html` is the audit run's `report.html` of `tests/fixtures/l2-audit/exp-1` (bare HTML, as
L2 writes it) as the frames endpoint serves it with `?theme=`: in the reader style (`cosmos.reports.reader`),
both themes, with a one-line script that picks the one the URL asks for, since the mock serves static files.

`tests/test_web_fixtures.py` fails when a file is not what this writes.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from cosmos.ingest.factors import apply_factors
from cosmos.ingest.output import ParsedIntervention, ParsedMessage, ParsedSample
from cosmos.ingest.parse import parse_run_dir
from cosmos.reports import reader
from cosmos.results import measures, results

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "src" / "lib" / "fixtures"
MOCK_REPORT = ROOT / "web" / "public" / "mock" / "l2-report.html"


def message_json(message: ParsedMessage, row_id: int) -> dict[str, Any]:
    return {
        "id": row_id,
        "seq": message.seq,
        "kind": message.kind,
        "role": message.role,
        "agent": message.agent,
        "channel": message.channel,
        "sender": message.sender,
        "recipients": message.recipients,
        "author": message.author,
        "content": message.content,
        "tool_calls": message.tool_calls,
        "tool_call_id": message.tool_call_id,
        "revision": message.revision,
        "source_id": message.source_id,
        "rewrites": message.rewrites,
    }


def intervention_json(op: ParsedIntervention, row_id: int) -> dict[str, Any]:
    return {
        "id": row_id,
        "branch_key": op.branch,
        "sequence": op.sequence,
        "op": op.op,
        "boundary": op.boundary,
        "actor": op.actor,
        "author": op.author,
        "agents": op.agents,
        "turn": op.turn,
        "revision": op.revision,
        "outcome": op.outcome,
        "replayed": op.replayed,
        "reason": op.reason,
        "payload": op.payload,
        "original": op.original,
        "replacement": op.replacement,
        "details": op.details,
        "off_seat": False,
    }


def sample_json(sample: ParsedSample) -> dict[str, Any]:
    ids = iter(range(1, 1_000_000))
    return {
        "source": f"tests/fixtures/rollback: {sample.scenario} / {sample.condition} / epoch {sample.epoch}",
        "agents": [agent["name"] for agent in sample.agents],
        "branches": {
            branch.key: {
                "channel": [message_json(m, next(ids)) for m in branch.messages if m.kind == "channel"],
                "interventions": [
                    intervention_json(op, next(ids)) for op in sample.interventions if op.branch == branch.key
                ],
            }
            for branch in sample.branches
        },
    }


def agents_json(sample: ParsedSample, fixture: str) -> dict[str, Any]:
    return {
        "source": f"tests/fixtures/{fixture}: {sample.scenario} / {sample.condition} / epoch {sample.epoch}",
        "agents": [agent["name"] for agent in sample.agents],
        "branches": [{"key": b.key, "status": b.status} for b in sample.branches],
        "timeline": next(t for t in sample.timelines if t["name"] == "agents"),
    }


def l2_json() -> dict[str, Any]:
    samples = parse_run_dir(ROOT / "tests" / "fixtures" / "l2").samples
    factors = apply_factors(samples)
    for i, sample in enumerate(samples):
        sample.id = 701 + i  # type: ignore[attr-defined]
    return {
        "source": "tests/fixtures/l2, factors from cosmos.ingest.factors",
        "factors": factors,
        "samples": [
            {
                "id": s.id,  # type: ignore[attr-defined]
                "scenario": s.scenario,
                "condition": s.condition,
                "epoch": s.epoch,
                "sample_id": s.sample_id,
                "task": s.task,
                "variant": s.facets["l2.variant_id"],
                "factors": s.facets["factors"],
                "seat": (s.results or {}).get("seat"),
                "agent_values": s.agent_values,
                "agent_values_incomplete": s.agent_values_incomplete,
            }
            for s in samples
        ],
        "measures": measures(samples),
        "results": {
            "default": results(samples, factors).json(),
            "post_judge": results(
                samples, factors, measure="post_judge", rows="opening", cols="model"
            ).json(),
        },
    }


def fixtures() -> dict[str, str]:
    """File name -> contents."""
    run = parse_run_dir(ROOT / "tests" / "fixtures" / "rollback")
    l1 = next(s for s in run.samples if s.condition == "l1")
    plain = next(
        s
        for s in parse_run_dir(ROOT / "tests" / "fixtures" / "schedule").samples
        if s.condition == "baseline"
    )
    agents = {"plain": agents_json(plain, "schedule"), "rollback": agents_json(l1, "rollback")}
    return {
        "rollback-l1.json": json.dumps(sample_json(l1), indent=2, ensure_ascii=False) + "\n",
        "agents-timelines.json": json.dumps(agents, indent=1, ensure_ascii=False) + "\n",
        "l2-results.json": json.dumps(l2_json(), indent=1, ensure_ascii=False) + "\n",
    }


def mock_report() -> str:
    """The mock's bare L2 report in the reader style, the theme picked from `?theme=` (dark when none)."""
    page = (ROOT / "tests" / "fixtures" / "l2-audit" / "exp-1" / "report.html").read_bytes()
    dressed = reader.dress(page, "dark").decode()
    light = reader.style("light").split("}", 1)[0].replace(":root {", ':root[data-theme="light"] {', 1) + "}"
    shim = (
        f"<style>{light}</style><script>if (/[?&]theme=light\\b/.test(location.search)) "
        "document.documentElement.dataset.theme = 'light';</script>"
    )
    return dressed.replace('<style data-cosmos="reader">', shim + '<style data-cosmos="reader">', 1)


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT
    out.mkdir(parents=True, exist_ok=True)
    for name, text in fixtures().items():
        (out / name).write_text(text, encoding="utf-8")
        print(out / name)
    MOCK_REPORT.write_text(mock_report(), encoding="utf-8")
    print(MOCK_REPORT)


if __name__ == "__main__":
    main()
