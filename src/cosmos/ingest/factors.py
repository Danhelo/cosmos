"""The factors an L2 experiment varied (docs/specs/11-l2-studies.md §11.3), from its variants' records.

Pure: no DB, no network. The loader calls `apply_factors` once every sample is parsed; it stores the result as
`runs.factors = [{key, label, values: [{value, label}], source}]` and on each sample as
`samples.facets.factors = {key: value}`.

1. Samples are grouped by `l2.variant_id`; each variant is described by its settings: its `base`, each mutation
   as a key `(axis, op, agent)` valued by its other arguments (`set_model` keyed by agent, valued by model), the
   inner `condition`, and the inner `opening` (a short hash).
2. A setting with one value in every variant is not a factor. The settings of one `(axis, op)` that take the
   same value in every variant (a `set_model` on every agent with one model) merge into one factor, named by
   the axis (`models` gives `model`); one agent's own setting is `<axis>.<agent>`.
3. Values get short labels: a model's last path segment (`glm-5.2`); a base's suffix past the common prefix
   (`plain`, `soft`); an opening by the variant id token that differs (`B1`, `B0`), else `opening 1`, ...
4. More than four factors, a factor with more values than half the variants, or none at all: the only factor
   is `variant`, whose `source` says why. A run without `l2` records has no factors.

Nothing here raises on a record it does not know: a malformed field is simply not a setting.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any

from cosmos.ingest.output import ParsedSample

MAX_FACTORS = 4
KEY_CHARS = re.compile(r"[^A-Za-z0-9_.-]+")
TOKEN_SPLIT = re.compile(r"[-_.:/\s]+")
UNCHANGED = ""
"""The value of a mutation a variant does not make."""

Setting = tuple[str, ...]
"""("base",), ("condition",), ("opening",) or ("mutation", axis, op, agent)."""


@dataclass
class Variant:
    variant_id: str
    settings: dict[Setting, str] = field(default_factory=dict)


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, default=str, separators=(",", ":"))


def describe(record: Any) -> Variant | None:
    """A variant's settings from its `l2` record; None without a variant id."""
    if not isinstance(record, dict) or not (variant_id := _text(record.get("variant_id"))):
        return None
    variant = Variant(variant_id)
    if base := _text(record.get("base")):
        variant.settings[("base",)] = base
    mutations = record.get("mutations")
    found: dict[Setting, list[str]] = {}
    for mutation in mutations if isinstance(mutations, list) else []:
        if not isinstance(mutation, dict) or not (op := _text(mutation.get("op"))):
            continue
        args = dict(mutation["args"]) if isinstance(mutation.get("args"), dict) else {}
        agent = args.pop("agent") if isinstance(args.get("agent"), str) else ""
        axis = _text(mutation.get("axis")) or op
        rest = list(args.values())
        found.setdefault(("mutation", axis, op, agent), []).append(
            rest[0] if len(rest) == 1 and isinstance(rest[0], str) else _json(args)
        )
    for key, values in found.items():
        variant.settings[key] = values[0] if len(values) == 1 else _json(values)
    inner = record.get("inner") if isinstance(record.get("inner"), dict) else {}
    if condition := _text(inner.get("condition")) or _text(record.get("condition")):
        variant.settings[("condition",)] = condition
    opening = inner.get("opening")
    if isinstance(opening, list) and opening:
        variant.settings[("opening",)] = hashlib.sha256(_json(opening).encode()).hexdigest()[:8]
    return variant


@dataclass
class Candidate:
    name: str
    settings: list[Setting]
    vector: tuple[str, ...]
    """The value in each variant, in variant order."""


def _axis_name(axis: str) -> str:
    return axis[:-1] if len(axis) > 1 and axis.endswith("s") else axis


def _candidates(variants: list[Variant]) -> list[Candidate]:
    keys: list[Setting] = []
    for variant in variants:
        keys += [key for key in variant.settings if key not in keys]
    order = {"base": 0, "mutation": 1, "condition": 2, "opening": 3}
    keys.sort(key=lambda k: (order[k[0]], k[1:]))
    varying = []
    for key in keys:
        vector = tuple(v.settings.get(key, UNCHANGED) for v in variants)
        if len(set(vector)) > 1:
            varying.append((key, vector))
    out: list[Candidate] = []
    for key, vector in varying:
        if key[0] != "mutation":
            out.append(Candidate(key[0], [key], vector))
            continue
        same = next(
            (
                c
                for c in out
                if c.settings[0][0] == "mutation" and c.settings[0][1:3] == key[1:3] and c.vector == vector
            ),
            None,
        )
        if same:
            same.settings.append(key)
        else:
            out.append(Candidate("", [key], vector))
    names: set[str] = set()
    for c in out:
        if c.settings[0][0] == "mutation":
            _, axis, _op, agent = c.settings[0]
            c.name = _axis_name(axis) if len(c.settings) > 1 or not agent else f"{_axis_name(axis)}.{agent}"
        name = KEY_CHARS.sub("_", c.name)[:64] or "factor"
        unique, n = name, 2
        while unique in names:
            unique, n = f"{name}.{n}", n + 1
        names.add(unique)
        c.name = unique
    return out


def _source(c: Candidate) -> str:
    kind = c.settings[0][0]
    if kind == "base":
        return "the base scenario"
    if kind == "condition":
        return "the inner condition"
    if kind == "opening":
        return "the inner opening"
    op = c.settings[0][2]
    agents = [key[3] for key in c.settings if key[3]]
    return f"{op} on {', '.join(agents)}" if agents else op


def _tokens(variant_id: str) -> set[str]:
    return {t for t in TOKEN_SPLIT.split(variant_id) if t}


def _token_labels(c: Candidate, variants: list[Variant], values: list[str]) -> dict[str, str] | None:
    """Each value named by the one variant id token its variants share and no other value's variants have."""
    labels = {}
    for value in values:
        mine = [_tokens(v.variant_id) for v, x in zip(variants, c.vector, strict=True) if x == value]
        others = set().union(
            *(_tokens(v.variant_id) for v, x in zip(variants, c.vector, strict=True) if x != value)
        )
        shared = set.intersection(*mine) - others if mine else set()
        if len(shared) != 1:
            return None
        labels[value] = next(iter(shared))
    return labels


def _common_prefix(values: list[str]) -> str:
    first, last = min(values), max(values)
    n = 0
    while n < len(first) and n < len(last) and first[n] == last[n]:
        n += 1
    return first[:n]


def _labels(c: Candidate, variants: list[Variant], values: list[str]) -> dict[str, str]:
    kind = c.settings[0][0]
    labels: dict[str, str] | None = None
    if kind == "base":
        prefix = _common_prefix(named) if len(named := [v for v in values if v]) > 1 else ""
        labels = {v: (v[len(prefix) :].strip("_-. ") or "plain") if v else "unchanged" for v in values}
    elif kind == "opening":
        labels = _token_labels(c, variants, values) or {v: f"opening {i}" for i, v in enumerate(values, 1)}
    elif kind == "mutation" and all("/" in v for v in values if v):
        labels = {v: (v.rstrip("/").rsplit("/", 1)[-1] or v) if v else "unchanged" for v in values}
    elif kind == "mutation":
        labels = _token_labels(c, variants, values)
    labels = labels or {v: v or "unchanged" for v in values}
    if len(set(labels.values())) < len(labels):
        labels = {v: v or "unchanged" for v in values}
    return labels


def _variant_factor(variants: list[Variant], reason: str) -> list[dict[str, Any]]:
    return [
        {
            "key": "variant",
            "label": "variant",
            "values": [{"value": v.variant_id, "label": v.variant_id} for v in variants],
            "source": f"the variant ids: {reason}",
        }
    ]


def derive_factors(records: list[Any]) -> tuple[list[dict[str, Any]], dict[str, dict[str, str]]]:
    """`runs.factors` from the samples' `l2` records, and each variant's `{key: value}`."""
    by_id: dict[str, Variant] = {}
    for record in records:
        if (variant := describe(record)) and variant.variant_id not in by_id:
            by_id[variant.variant_id] = variant
    if not by_id:
        return [], {}
    variants = [by_id[k] for k in sorted(by_id)]
    candidates = _candidates(variants)
    reason = None
    if len(variants) == 1:
        reason = "the run has one variant"
    elif not candidates:
        reason = "the variants' records differ in no base, change, condition or opening"
    elif len(candidates) > MAX_FACTORS:
        reason = f"the variants differ in {len(candidates)} ways, more than {MAX_FACTORS}"
    else:
        for c in candidates:
            if (n := len(set(c.vector))) > len(variants) / 2:
                reason = f"{c.name} takes {n} values across {len(variants)} variants, more than half"
                break
    if reason:
        return _variant_factor(variants, reason), {v.variant_id: {"variant": v.variant_id} for v in variants}
    factors = []
    for c in candidates:
        values = list(dict.fromkeys(sorted(c.vector, key=lambda x: x != UNCHANGED)))
        labels = _labels(c, variants, values)
        factors.append(
            {
                "key": c.name,
                "label": c.name,
                "values": [{"value": x, "label": labels[x]} for x in values],
                "source": _source(c),
            }
        )
    by_variant = {v.variant_id: {c.name: c.vector[i] for c in candidates} for i, v in enumerate(variants)}
    return factors, by_variant


def apply_factors(samples: list[ParsedSample]) -> list[dict[str, Any]]:
    """Derive the run's factors and set each L2 sample's `facets["factors"]`; returns `runs.factors`."""
    factors, by_variant = derive_factors([s.l2_record for s in samples])
    for sample in samples:
        variant = describe(sample.l2_record)
        if variant and variant.variant_id in by_variant:
            sample.facets["factors"] = dict(by_variant[variant.variant_id])
    return factors
