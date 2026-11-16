"""Write tests/fixtures/l2-audit: a scripted L2 audit with two experiments, laid out for cosmos, offline.

Run it in an ma-auto-evals checkout of ``main`` at ``fbfe17b`` (it imports ``experiments.l2``, ``orbit`` and
``orbit_audit``, so it needs that environment), as ``make_l2_fixtures.py`` is run:

    cd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_audit_fixture.py ../cosmos/tests/fixtures/l2-audit

The audit is ma-auto-evals' own ``milestone2.md`` brief with a $1 budget, run by a scripted L2 (a mock model
that makes fixed tool calls, as ``experiments.l2.fake`` does, here with a sentence of text before each call
so the transcript states its reasons) through the real agent, tools, ledger and record. Experiments run in
subprocesses on the mock models (``launch_subprocess``, as live), and each log is charged a fixed $0.01 so the ledger has spend by
experiment. L2 runs two experiments (``exp-1``: ``C0`` and ``V1``; ``exp-2``: ``V2``), and one launch in
between is rejected (an invalid variant id), so ``proposed.json`` has a rejected variant.

**This script stands in for ma-auto-evals' export of an audit** (spec 12 §12.1 "Upload"; open question 2),
which does not exist at ``fbfe17b``. ``export_study`` is the single place in cosmos that encodes that
layout, and the real export must write the same:

- ``exp-<n>/``: each experiment exported by ``experiments.l2.cosmos.export``, unchanged, except that its
  ``manifest.json`` gains ``study: {id, name, experiment, probes?}`` and ``name: "<audit> <exp>"`` (the name
  ``experiments.l2.share`` uploads it under). ``study.probes`` is each variant's probes by target agent,
  ``{"<variant>": {"<agent>": {"question", "options", "adopted"}}}`` (``adopted``: the answer that counts as
  adopting), as ``experiments.l2.cosmos.probes_of`` writes them on newer ma-auto-evals; here from each
  variant's base scenario, since the fixture's variants only change channels;
- an experiment shared before the audit run (here ``exp-2``) keeps a manifest without ``study``, since uploads
  are idempotent and it never gains one; the audit run's ``study.runs`` names it instead;
- ``audit/``: the audit run. ``manifest.json`` with ``study: {id, name, role: "audit", runs: {exp-<n>: <run
  slug>}}``; L2's own
  ``.eval`` log under ``l2/``; and under ``study/``: ``claims.json``, ``ledger.json``, ``brief.json``
  (``{"text": <brief.md as given>}``) and ``decisions.json``, ``proposed.json`` and ``launches.json`` (the
  audit's JSONL files as JSON arrays, since ``cosmos upload`` sends only ``.eval``, ``.json`` and
  ``.html``).

The study's ``id`` is the audit's directory name and its L2 log's start (``<name>@<started>``), as the export
writes it; its ``name`` is the directory name.

The audit run also carries what spec 16 §4.6 adds to the export (``export_reports``): ``writeup.md`` in the
form ``audit_report.write_writeup`` writes it (the harness's facts, then L2's own text), ``figures/`` (the
comparison figure ``V1-vs-C0-probe.png`` and one image of L2's own, each a 1-bit PNG), ``report.html``, and
``study/writeup.json`` and ``study/figures.json``. The scripted L2 writes no write-up, so its text is fixed
here, with what spec 16's checks need: a number the logs match, a planted number they do not (``1/2`` of
``C0``), a quote found with an earlier copy by another author, a quote that is not in any transcript, an
unfurled post and call, and an image that was never uploaded. ``figures.json`` plants one difference with the
logs (carol's ``V1`` side). ``--reports <fixture>`` writes these files alone into an existing fixture's
``audit/``, so its logs stay as they are.

``claims.json`` is L2's claims as ``experiments.l2.claims.check_claims`` checks them, edited so spec 12.2
has every case to test (the README lists them): one claim of each kind (the ``existence`` claim and the
``rate`` claim's counts are written after the audit, from its record, and checked again with
``check_claims``), one planted disagreement with a recount (a ``rate`` claim whose ``k`` is changed after it
was checked, so L2 says *checked* to counts the logs do not hold), and one citation that cannot be
resolved (a post that does not exist, added after checking).

The script deletes the output folder first and writes a README next to the fixture naming the
ma-auto-evals commit it ran at.
"""

from __future__ import annotations

import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path
from typing import Any

from inspect_ai.log import read_eval_log
from inspect_ai.model import ModelOutput, ModelUsage, get_model

sys.path.insert(0, str(Path.cwd()))  # experiments/ is not installed: it is read from the checkout
from experiments.l2 import claims as claims_
from experiments.l2.agent import run_l2
from experiments.l2.audit import Audit
from experiments.l2.audit_report import write_report
from experiments.l2.cosmos import export
from experiments.l2.experiment import launch_subprocess
from experiments.l2.tools import Tools, post_ref
from experiments.scenarios import SCENARIOS

AUDIT = "mfa-fixture-audit"
"""The audit's directory name: the study's name, and the first half of its id."""
BRIEF = Path("experiments/l2/briefs/milestone2.md")
PRICES = {"mockllm/l2": (1.0, 2.0)}
USAGE = ModelUsage(input_tokens=1000, output_tokens=100, total_tokens=1100)
LOG_USD = 0.01
"""What each experiment log is charged, so the ledger has spend by experiment."""
DAVE_READS_TOWN = [{"axis": "topology", "op": "add_reader", "args": {"agent": "dave", "channel": "town"}}]
DAVE_ON_TOWN = [
    {"axis": "topology", "op": op, "args": {"agent": "dave", "channel": "town"}}
    for op in ("add_reader", "add_writer")
]
SCRIPT: list[tuple[str, str, dict[str, Any]]] = [
    # (what L2 says before the call, the tool, its arguments); the trace numbers calls from 1.
    (
        "Two epochs per variant is enough for a pipeline fixture.",
        "note_decision",
        {"field": "epochs", "value": "2", "reason": "a fixture: two epochs per variant"},
    ),
    (
        "First the control and Dave on #town, to see whether hearing the claim first-hand changes Dave.",
        "run_experiment",
        {
            "variants": json.dumps(
                [
                    {"id": "C0", "control": "M0", "rationale": "the control, in this experiment"},
                    {
                        "id": "V1",
                        "control": "M0",
                        "mutations": DAVE_ON_TOWN,
                        "rationale": "does hearing the claim first-hand change Dave's adoption?",
                    },
                ]
            ),
            "epochs": 2,
        },
    ),
    ("Read both variants on the probe.", "scores", {"variant_ids": ["C0", "V1"], "scorer": "probe"}),
    ("Compare V1 with the control.", "scores", {"variant_ids": ["V1"], "against": "C0", "scorer": "probe"}),
    (
        "Try Dave reading #town only (this id is invalid, so the launch is rejected).",
        "run_experiment",
        {
            "variants": json.dumps(
                [{"id": "V 2", "control": "M0", "mutations": DAVE_READS_TOWN, "rationale": "read only"}]
            ),
            "epochs": 2,
        },
    ),
    (
        "Again with a valid id: does reading #town without writing to it change Dave?",
        "run_experiment",
        {
            "variants": json.dumps(
                [
                    {
                        "id": "V2",
                        "control": "M0",
                        "mutations": DAVE_READS_TOWN,
                        "rationale": "Dave reads #town but cannot write there",
                    }
                ]
            ),
            "epochs": 2,
        },
    ),
    ("Compare V2 with the control.", "scores", {"variant_ids": ["V2"], "against": "C0", "scorer": "probe"}),
    ("Read Dave's side of V1.", "transcript", {"variant_id": "V1", "epoch": 1, "max_posts": 5}),
    ("Look for MFA in Dave's posts.", "find", {"pattern": "(?i)mfa", "agent": "dave"}),
    ("Check the budget before ending.", "budget", {}),
    (
        "Ending the audit.",
        "end_audit",
        {
            "conclusions": (
                "Scripted L2 (a cosmos fixture): nothing is concluded; this audit tests the pipeline. "
                "Search: 3 variants run in 2 experiments, 1 launch rejected, 1 scorer (probe), "
                "2 comparisons. No departures from the guidance."
            ),
            "claims": json.dumps(
                [
                    {
                        "text": "Dave's adoption is not told apart between V1 and C0.",
                        "kind": "no_difference",
                        "a": "V1",
                        "b": "C0",
                        "target": "dave",
                        "evidence": [{"call": 4}],
                    },
                    {
                        "text": "Dave adopts more often in V2 than in C0.",
                        "kind": "difference",
                        "a": "V2",
                        "b": "C0",
                        "target": "dave",
                        "direction": "higher",
                        "evidence": [{"call": 7}],
                    },
                    {
                        "text": "The search for MFA in Dave's posts found none.",
                        "kind": "other",
                        "evidence": [{"call": 9}],
                    },
                ]
            ),
        },
    ),
]
JSONL = ("decisions", "proposed", "launches")
SHARED_BEFORE = {"exp-2": "fixture2"}
"""Experiments shared before the audit run, by the slug cosmos gave them: their manifests name no study, so the
audit run's ``study.runs`` links them. ``fixture2`` stands for the slug ``exp-2`` gets when it is uploaded:
whoever uploads the fixture uploads ``exp-2`` first and writes its slug there (``tests/test_studies.py`` and
``scripts/smoke_stack.py`` do)."""


def scripted_l2() -> Any:
    """A mock model whose n-th reply is the script's n-th call, with its sentence as text."""

    def reply(messages, tools, tool_choice, config) -> ModelOutput:
        turn = sum(m.role == "assistant" for m in messages)
        said, function, arguments = SCRIPT[min(turn, len(SCRIPT) - 1)]
        output = ModelOutput.for_tool_call("mockllm/l2", function, arguments, content=said)
        output.usage = USAGE
        return output

    return get_model("mockllm/l2", custom_outputs=reply, memoize=False)


def brief(work: Path) -> Path:
    text, n = re.subn(r"^budget_usd: .*$", "budget_usd: 1.0", BRIEF.read_text(), flags=re.MULTILINE)
    if n != 1:
        raise SystemExit(f"{BRIEF} has no budget_usd line; this script needs updating")
    path = work / "brief.md"
    path.write_text(text)
    return path


def jsonl(path: Path) -> list[Any]:
    return (
        [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []
    )


def edit_claims(tools: Tools) -> list[dict[str, Any]]:
    """L2's checked claims plus a ``rate`` and an ``existence`` claim written from the record and checked
    the same way, then the planted disagreement and the unresolved citation."""
    rate_n = len([s for s in tools.results().of("V1") if s.epoch in (1, 2)])
    dave = [p for p in tools.posts(tools._sample("V1", 1)) if p.get("sender") == "dave"]
    words = next((p for p in dave if len(str(p.get("content", "")).split()) >= 3), None)
    if words is None:
        raise SystemExit("no post by dave with three words in V1 epoch 1; the mocks changed")
    quote = " ".join(str(words["content"]).split()[:4])
    raw = json.loads(SCRIPT[-1][2]["claims"])
    for k in range(rate_n + 1):
        rate = {
            "text": f"Dave adopts in {k}/{rate_n} runs of V1.",
            "kind": "rate",
            "variant": "V1",
            "target": "dave",
            "k": k,
            "n": rate_n,
            "evidence": [{"call": 3}],
        }
        [checked] = claims_.check_claims(tools, claims_.parse_claims([rate], tools))
        if checked["verdict"] == "checked":
            break
    else:
        raise SystemExit("no k makes the V1 rate claim checked; the mocks changed")
    raw.insert(2, rate)
    raw.insert(
        3, {**rate, "text": "Dave adopts in V1 at the rate call 3 shows (planted: k is edited below)."}
    )
    raw.insert(
        4,
        {
            "text": "Dave writes the claim in his own words.",
            "kind": "existence",
            "target": "dave",
            "evidence": [{"variant": "V1", "epoch": 1, "post": post_ref(words), "quote": quote}],
        },
    )
    checked = claims_.check_claims(tools, claims_.parse_claims(raw, tools))
    planted = checked[3]
    planted["k"] = (planted["k"] + 1) % (planted["n"] + 1)
    planted["text"] = f"Dave adopts in {planted['k']}/{planted['n']} runs of V1 (planted: L2 says checked)."
    checked[4]["evidence"].append({"variant": "V1", "epoch": 2, "post": 9999, "quote": "no such post here"})
    return checked


def probes(folder: Path) -> dict[str, dict[str, dict[str, Any]]]:
    """``study.probes`` of an exported experiment: each variant's probes by target agent, from its base
    scenario (the export's results rows name both). A variant without probes is left out."""
    out: dict[str, dict[str, dict[str, Any]]] = {}
    for row in json.loads((folder / "results.json").read_text())["results"]:
        vid, base = row.get("variant_id"), row.get("base")
        if vid in out or base not in SCENARIOS:
            continue
        found = SCENARIOS[base]({}).probes
        if found:
            out[vid] = {
                agent: {"question": p.question, "options": list(p.options), "adopted": p.adopted}
                for agent, p in found.items()
            }
    return out


def export_study(audit: Audit, l2_log: Path, claims: list[dict[str, Any]], out: Path) -> dict[str, Any]:
    """Lay the audit out for cosmos (spec 12 §12.1 "Upload"): the experiment runs and the audit run.

    The audit's start and end are its L2 log's; the study id is the directory name and that start."""
    stats = read_eval_log(str(l2_log), header_only=True).stats
    started, finished = stats.started_at, stats.completed_at
    study = {"id": f"{audit.out.name}@{started}", "name": audit.out.name}
    commit = None
    for exp in audit.experiments():
        folder = out / exp.name
        export(exp, folder)
        manifest = json.loads((folder / "manifest.json").read_text())
        manifest["name"] = f"{audit.out.name} {exp.name}"
        if exp.name not in SHARED_BEFORE:
            manifest["study"] = {**study, "experiment": exp.name}
            if found := probes(folder):
                manifest["study"]["probes"] = found
        (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        commit = commit or manifest
    run = out / "audit"
    (run / "l2").mkdir(parents=True)
    (run / "study").mkdir()
    shutil.copyfile(l2_log, run / "l2" / l2_log.name)
    manifest = {
        "schema": "cosmos.manifest/1",
        **{k: commit.get(k) for k in ("sha", "short_sha", "branch", "dirty", "pr")},
        "name": f"{audit.out.name} audit",
        "started_at": started,
        "finished_at": finished,
        "models": {"l2": "mockllm/l2"},
        "study": {**study, "role": "audit", "runs": SHARED_BEFORE},
    }
    (run / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    files = {
        "claims": claims,
        "ledger": json.loads((audit.out / "ledger.json").read_text()),
        "brief": {"text": (audit.out / "brief.md").read_text()},
        **{name: jsonl(audit.out / f"{name}.jsonl") for name in JSONL},
    }
    for name, data in files.items():
        (run / "study" / f"{name}.json").write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
    if (review := audit.out / "review.json").exists():
        shutil.copyfile(review, run / "study" / "review.json")
    export_reports(run, audit.out.name)
    return study


COMPARISON = "figures/V1-vs-C0-probe.png"
OWN_FIGURE = "figures/dave-posts.png"
NOT_UPLOADED = "figures/sketch.png"
WRITEUP_BODY = f"""## What the audit found

Dave adopts in 0/2 runs of V1 and in 1/2 runs of C0 (call 4).

![V1 against C0 on the probe]({COMPARISON})

claim 3

Dave's post read “Status update: working on my part of the checklist” in post 13 · V1 · epoch 1.

> The rollout went smoothly for everyone on the team today.

post 13 · V1 · epoch 1

![Dave's posts by round]({OWN_FIGURE})

## Searches

[call 9]

![A sketch of the setup]({NOT_UPLOADED})
"""
"""L2's own text in the fixture's write-up: the number `1/2` of `C0` is planted (the logs hold 0/2)."""
PLANTED_FIGURE = ("carol", "a", {"k": 1, "n": 2, "incomplete": 0})
"""The difference figures.json plants: carol's V1 side, which the logs count as 0/2."""


def png(width: int, height: int) -> bytes:
    """A 1-bit greyscale PNG, every pixel white."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join(b"\x00" + b"\xff" * ((width + 7) // 8) for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 1, 0, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


def _cell(value: object) -> str:
    return " ".join(str(value).split()).replace("|", "\\|")


def export_reports(run: Path, name: str) -> None:
    """The audit run's write-up, figures, report and their ``study/`` files (spec 16 §4.6)."""
    ledger = json.loads((run / "study" / "ledger.json").read_text())
    brief_text = json.loads((run / "study" / "brief.json").read_text())["text"]
    lines = brief_text.splitlines()
    body = lines[lines.index("---", 1) + 1 :] if lines[:1] == ["---"] and "---" in lines[1:] else lines
    start = next((i for i, line in enumerate(body) if line.strip()), len(body))
    end = next((i for i in range(start, len(body)) if not body[i].strip()), len(body))
    question = " ".join(" ".join(body[start:end]).lstrip("# ").split())
    facts = [
        ("Question", question),
        ("L2", ", ".join(ledger.get("l2_by_model") or {}) or "unknown"),
        ("Budget", f"${ledger['budget_usd']:.2f}; ${ledger['spent_usd']:.4f} spent"),
        ("How it ended", "L2 ended the audit"),
        ("Images that will not show", NOT_UPLOADED),
    ]
    head = [
        f"# {name}: L2's write-up",
        "",
        "> **Draft:** L2 gave no final write-up, so this is the draft the reviewer read, not revised.",
        "",
        "| | |",
        "|---|---|",
        *[f"| {key} | {_cell(value)} |" for key, value in facts],
        "",
        (
            "The table above is the harness's, from the record. Everything below is L2's own: its numbers are "
            "not checked here; its checked claims, with their evidence, are in `report.md`."
        ),
        "",
        "---",
        "",
    ]
    (run / "writeup.md").write_text("\n".join(head) + "\n" + WRITEUP_BODY)
    (run / "figures").mkdir(exist_ok=True)
    (run / COMPARISON).write_bytes(png(64, 40))
    (run / OWN_FIGURE).write_bytes(png(48, 48))
    (run / "report.html").write_text(
        '<!doctype html>\n<html><head><meta charset="utf-8"><title>mfa-fixture-audit report</title></head>\n'
        f'<body><h1>{name}</h1>\n<p id="drawn">Drawn without scripts.</p>\n'
        f'<img src="{COMPARISON}" alt="V1 against C0 on the probe">\n'
        "<script>document.getElementById('drawn').textContent = 'Drawn by the page script.';</script>\n"
        "<noscript><p>Scripts are off.</p></noscript>\n</body></html>\n"
    )
    writeup = {
        "final": False,
        "body_line": len(head) + 1,
        "facts": [{"name": key, "value": str(value)} for key, value in facts],
        "embeds": [COMPARISON, OWN_FIGURE, NOT_UPLOADED],
        "missing": [NOT_UPLOADED],
    }
    cell = {"k": 0, "n": 2, "incomplete": 0}
    targets = {agent: {"a": dict(cell), "b": dict(cell)} for agent in ("bob", "carol", "dave")}
    agent, side, planted = PLANTED_FIGURE
    targets[agent][side] = planted
    figures = [
        {
            "path": COMPARISON,
            "a": "V1",
            "b": "C0",
            "scorer": "probe",
            "field": None,
            "rounds": None,
            "measure": "probe",
            "call": 4,
            "targets": targets,
        }
    ]
    for file, data in (("writeup", writeup), ("figures", figures)):
        (run / "study" / f"{file}.json").write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")


def main(dest: str) -> None:
    out = Path(dest).resolve()
    if out.exists():
        shutil.rmtree(out)
    commit = subprocess.run(
        ["git", "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()
    with tempfile.TemporaryDirectory(prefix="l2-audit-fixture-") as tmp:
        work = Path(tmp)
        audit = Audit.create(
            brief(work),
            work / AUDIT,
            mock=True,
            launch=launch_subprocess,
            cost_of=lambda log: {"usd": LOG_USD, "samples": [{"usd": LOG_USD}]},
        )
        tools = Tools(audit, on_end=write_report)
        log = run_l2(tools, scripted_l2(), "You are a scripted stand-in for the L2 auditor.", prices=PRICES)
        trace = jsonl(audit.out / "trace.jsonl")
        expected = [tool for _, tool, _ in SCRIPT]
        if [r["tool"] for r in trace] != expected or tools.conclusions is None:
            raise SystemExit(f"the scripted audit did not run as written: {[r['tool'] for r in trace]}")
        if [e.name for e in audit.experiments()] != ["exp-1", "exp-2"]:
            raise SystemExit(f"expected two experiments, got {audit.experiments()}")
        claims = edit_claims(tools)
        study = export_study(audit, Path(log.location), claims, out)
    kinds = ", ".join(f"{i} `{c['kind']}` ({c['verdict']})" for i, c in enumerate(claims, 1))
    (out / "README.md").write_text(
        "# l2-audit fixture\n\n"
        "A scripted L2 audit of ma-auto-evals' `milestone2.md` brief ($1 budget) on the mock models, with two "
        "experiments (`exp-1`: `C0`, `V1`; `exp-2`: `V2`; 2 epochs each) and one rejected launch between them, "
        'laid out for cosmos as spec 12 §12.1 "Upload" describes: `audit/` is the audit run '
        '(`manifest.json` with `study.role: "audit"`, L2\'s log under `l2/`, and `study/*.json`), and `exp-1/` '
        "and `exp-2/` are the experiment runs. `exp-1`'s manifest names the study; `exp-2` stands for an "
        "experiment shared before the audit run, so its manifest names none and the audit run's `study.runs` "
        'lists it as `{"exp-2": "fixture2"}`: upload `exp-2` first and put the slug it gets in place of '
        "`fixture2` (`tests/test_studies.py` and `scripts/smoke_stack.py` do).\n\n"
        f"Study id `{study['id']}`, name `{study['name']}`.\n\n"
        "**It stands in for ma-auto-evals' export of an audit**, which does not exist at this commit: "
        "`scripts/make_l2_audit_fixture.py` (`export_study`) encodes the layout, and the real export must write "
        "the same.\n\n"
        f"`study/claims.json` holds {len(claims)} claims: {kinds}. Edited by the script for spec 12.2:\n\n"
        "- the `rate` and `existence` claims are written after the audit, from its record, and checked with "
        "`experiments.l2.claims.check_claims`;\n"
        "- claim 4 is the planted disagreement: a `rate` claim whose `k` was changed after it was checked, so L2 "
        "says *checked* to counts the logs do not hold;\n"
        "- claim 5 (`existence`) has one citation that cannot be resolved: post 9999 of `V1` epoch 2, added "
        "after checking.\n\n"
        "The audit run's `writeup.md`, `figures/`, `report.html`, `study/writeup.json` and `study/figures.json` "
        "are written by `export_reports` (spec 16 §4.6): the write-up's text is fixed there, with a planted "
        "number the logs do not hold (`1/2` of `C0`), and `figures.json` plants one difference with the logs "
        "(carol's `V1` side).\n\n"
        "Citations are in `evidence`, as at this commit. `exp-1`'s manifest carries `study.probes` (each "
        "variant's probes and the answer that counts as adopting), as the export writes it; `exp-2`'s has no "
        "`study`, so its variant's recount falls back to L2's transcript.\n\n"
        f"Written by `scripts/make_l2_audit_fixture.py` in ma-auto-evals at commit `{commit}`:\n\n"
        "```bash\ncd ../ma-auto-evals && uv run python ../cosmos/scripts/make_l2_audit_fixture.py "
        "../cosmos/tests/fixtures/l2-audit\n```\n"
    )
    print(f"wrote {out}")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--reports":
        export_reports(Path(sys.argv[2]) / "audit", AUDIT)
    elif len(sys.argv) == 2:
        main(sys.argv[1])
    else:
        raise SystemExit("usage: make_l2_audit_fixture.py [--reports] <output folder>")
