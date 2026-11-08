"""Judge audits (spec 12 §12.3): check one scorer field against people's blind labels.

Pure: the draw, each person's order, the judge's yes or no, and the agreement figures. `cosmos.api.judge_audits`
stores and serves them, and the MCP tool `get_judge_audit` reads them.

- **Draw**: from each results cell (`cosmos.results`: a target's samples with a value, for one row and column
  value), `per_cell` samples at random, or all of them when the cell has fewer; then the drawn items are
  shuffled and numbered 1..N, so an item's number says nothing about its cell. One seed gives one draw.
- **Order**: each person walks the items in their own order, seeded by the audit's seed and their user id.
- **The judge's label**: yes when the field's value counts as a hit under the audit's count rule (the Results
  tab's "Count as"), no when it does not, none when the value is missing.
- **Agreement**: every yes or no label against the judge's (can't tell is left out): `n` such labels, how many
  agree, Cohen's kappa (`cosmos.stats`, none when undefined), the judge's errors by direction (flagged: the
  judge says yes where the person says no; missed: the judge says no where the person says yes), and how often
  people agreed with each other on items more than one of them labelled. Under `SMALL_N` labels it is a small n.
"""

from __future__ import annotations

import random
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from cosmos import stats
from cosmos.results import Kind, hit_rule

LABELS = ("yes", "no", "cant_tell")
SMALL_N = 20
DEFAULT_PER_CELL = 6
MAX_PER_CELL = 50
MAX_ITEMS = 1000


def draw(cells: Sequence[Sequence[int]], per_cell: int, seed: int) -> list[tuple[int, int]]:
    """The audit's items in position order (position = index + 1): `(cell index, sample id)`, `per_cell` of
    each cell's sample ids at random (all of them when it has fewer), shuffled across cells."""
    rng = random.Random(seed)
    picks: list[tuple[int, int]] = []
    for index, ids in enumerate(cells):
        pool = sorted(set(ids))
        picks.extend((index, sample) for sample in rng.sample(pool, min(per_cell, len(pool))))
    rng.shuffle(picks)
    return picks


def order(positions: Iterable[int], seed: int, user_id: int) -> list[int]:
    """One person's order of the audit's items: the same every time they come back."""
    out = sorted(positions)
    random.Random(f"{seed}:{user_id}").shuffle(out)
    return out


def next_position(positions: Sequence[int], done: set[int], after: int | None) -> int | None:
    """The first item of `positions` (a person's order) not in `done`, starting after `after` (a skipped
    item; wrapping round, so a skipped item comes back last); None when every item is done."""
    start = positions.index(after) + 1 if after in positions else 0
    rotated = list(positions[start:]) + list(positions[:start])
    return next((p for p in rotated if p not in done), None)


def judge_says(kind: Kind, count_as: str, value: Any) -> bool | None:
    """The judge's yes (True) or no (False) for `value` under the count rule; None for a missing value."""
    if value is None:
        return None
    return bool(hit_rule(kind, count_as)(value))


@dataclass(frozen=True)
class Label:
    position: int
    user_id: int
    label: str
    judge: bool | None


def summary(labels: Sequence[Label], visible: set[int] | None = None) -> dict[str, Any]:
    """`JudgeAuditResults`: the agreement of `labels` with the judge. The errors list their item positions
    only for the items in `visible` (all with None); their counts are always whole."""
    pairs = [(item.label == "yes", item.judge) for item in labels if item.label != "cant_tell"]
    pairs = [(person, judge) for person, judge in pairs if judge is not None]
    agree = sum(1 for person, judge in pairs if person == judge)
    kappa = stats.cohen_kappa([(person, bool(judge)) for person, judge in pairs])

    def errors(person: bool, judge: bool) -> dict[str, Any]:
        hits = [
            item.position
            for item in labels
            if item.label != "cant_tell" and item.judge is judge and (item.label == "yes") is person
        ]
        found = sorted(set(hits))
        shown = found if visible is None else [p for p in found if p in visible]
        return {"count": len(hits), "items": len(found), "positions": shown}

    by_item: dict[int, set[str]] = defaultdict(set)
    counts: dict[int, int] = defaultdict(int)
    for item in labels:
        if item.label != "cant_tell":
            by_item[item.position].add(item.label)
            counts[item.position] += 1
    repeated = [p for p, n in counts.items() if n > 1]
    return {
        "n": len(pairs),
        "agree": agree,
        "kappa": kappa,
        "small_n": len(pairs) < SMALL_N,
        "cant_tell": sum(1 for item in labels if item.label == "cant_tell"),
        "flagged": errors(person=False, judge=True),
        "missed": errors(person=True, judge=False),
        "reviewers": {"agree": sum(1 for p in repeated if len(by_item[p]) == 1), "items": len(repeated)},
        "people": len({item.user_id for item in labels}),
    }
