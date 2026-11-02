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

`tests/test_web_fixtures.py` fails when a file is not what this writes.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from cosmos.ingest.output import ParsedIntervention, ParsedMessage, ParsedSample
from cosmos.ingest.parse import parse_run_dir

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "src" / "lib" / "fixtures"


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
    }


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT
    out.mkdir(parents=True, exist_ok=True)
    for name, text in fixtures().items():
        (out / name).write_text(text, encoding="utf-8")
        print(out / name)


if __name__ == "__main__":
    main()
