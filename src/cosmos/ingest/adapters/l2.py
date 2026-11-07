"""L2 (ma-auto-evals' experiment runner): which variant of which base scenario a sample ran.

Checked against ma-auto-evals ``main`` at ``fbfe17b`` (tests/fixtures/l2, written by
scripts/make_l2_fixtures.py). Every log of an L2 experiment carries, in its eval metadata (``log.eval.metadata``):

- ``l2``: ``{variant_id, base, mutations: [{axis, op, args, at}], inner: {condition, brief, opening:
  [[channel, text], ...], scope, limits}, condition, rationale, epoch, scenario_sha256?}``; the epoch is L2's
  own (the export also writes it into ``sample.epoch``).

This adapter adds the facets ``l2.variant_id``, ``l2.base``, ``l2.condition`` and ``l2.epoch`` and the
``l2.variant`` panel (``{variant_id, base, rationale, condition, mutations: [{axis, op, line}], opening:
[{channel, text}], scenario_sha256}``), each mutation as one line (``set_model bob →
openrouter/z-ai/glm-5.2``). An ``l2`` record that is not an object, or a field of the wrong shape, is a warning
and the field is left out, never an exception. The scores (``post_judge``, ``probe``, ...) are read by
`cosmos.ingest.values`, as for any per-agent score.
"""

from __future__ import annotations

import json
from typing import Any

from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.context import SampleContext
from cosmos.ingest.output import ParsedSample, as_dict, opt_int

KEY = "l2"
FACETS = ("variant_id", "base", "condition", "epoch")
MAX_ARG = 200
"""Characters of one mutation argument kept in its line."""


def record(log: EvalLog) -> Any:
    return as_dict(log.eval.metadata).get(KEY)


def mutation_line(mutation: dict[str, Any]) -> str:
    """``set_model bob → openrouter/z-ai/glm-5.2``: the op, the agent it acts on, then its other arguments
    (one alone after an arrow, several as ``name=value``)."""
    args = dict(as_dict(mutation.get("args")))
    words = [str(mutation.get("op") or "?")]
    if isinstance(args.get("agent"), str):
        words.append(args.pop("agent"))
    if len(args) == 1:
        words += ["→", _arg(next(iter(args.values())))]
    else:
        words += [f"{name}={_arg(value)}" for name, value in args.items()]
    return " ".join(words)


def _arg(value: Any) -> str:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return text if len(text) <= MAX_ARG else f"{text[: MAX_ARG - 1]}…"


class L2Adapter:
    name = KEY
    version = "1"

    def detect(self, log: EvalLog, sample: EvalSample) -> bool:
        return KEY in as_dict(log.eval.metadata)

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        found = record(ctx.log)
        if not isinstance(found, dict):
            ctx.warn(f"l2: the l2 record is {type(found).__name__}, not an object; the variant is unknown")
            return
        out.l2_record = found
        data: dict[str, Any] = {}
        for field in ("variant_id", "base", "rationale", "condition", "scenario_sha256"):
            value = found.get(field)
            if isinstance(value, str):
                data[field] = value
            elif value is not None or field in ("variant_id", "base"):
                ctx.warn(f"l2: {field} is {_kind(value)}, not text; left out")
        epoch = opt_int(found.get("epoch"))
        if epoch is None and found.get("epoch") is not None:
            ctx.warn(f"l2: epoch is {_kind(found.get('epoch'))}, not a number; left out")
        for field in FACETS:
            value = epoch if field == "epoch" else data.get(field)
            if value is not None:
                out.facets[f"{KEY}.{field}"] = value
        data["mutations"] = self._mutations(ctx, found.get("mutations"))
        inner = found.get("inner")
        if inner is not None and not isinstance(inner, dict):
            ctx.warn(f"l2: inner is {_kind(inner)}, not an object; left out")
        data["opening"] = self._opening(ctx, as_dict(inner).get("opening"))
        out.panels.append({"adapter": self.name, "key": "l2.variant", "title": "Variant", "data": data})

    def _mutations(self, ctx: SampleContext, mutations: Any) -> list[dict[str, Any]]:
        if mutations is None:
            return []
        if not isinstance(mutations, list):
            ctx.warn(f"l2: mutations is {_kind(mutations)}, not a list; left out")
            return []
        lines = []
        for mutation in mutations:
            if not isinstance(mutation, dict) or not isinstance(mutation.get("op"), str):
                ctx.warn(f"l2: skipped a mutation without an op ({_kind(mutation)})")
                continue
            lines.append(
                {"axis": mutation.get("axis"), "op": mutation["op"], "line": mutation_line(mutation)}
            )
        return lines

    def _opening(self, ctx: SampleContext, opening: Any) -> list[dict[str, str]]:
        if opening is None:
            return []
        if not isinstance(opening, list):
            ctx.warn(f"l2: the opening is {_kind(opening)}, not a list; left out")
            return []
        messages = []
        for message in opening:
            if (
                isinstance(message, list | tuple)
                and len(message) == 2
                and all(isinstance(m, str) for m in message)
            ):
                messages.append({"channel": message[0], "text": message[1]})
            else:
                ctx.warn("l2: skipped an opening message that is not [channel, text]")
        return messages


def _kind(value: Any) -> str:
    return "missing" if value is None else type(value).__name__
