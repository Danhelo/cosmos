"""Chance checks on counts (spec 11 "Statistics"): pure, the standard library only.

- `fisher_p`: Fisher's exact test, two-sided, on k_a of n_a against k_b of n_b. It sums the hypergeometric
  probabilities of every table with the same margins that is no more likely than the observed one, with a
  relative tolerance of 1e-9 (ma-auto-evals' `experiments.l2.tools.fisher_p`; `scipy.stats.fisher_exact`
  agrees).
- `holm`: Holm's step-down adjustment of a family of p values, in the order given.
- `smallest_k`: the smallest count in the first cell, above the second cell's, that would have reached
  p < alpha given the second (the board study's "smallest detectable effect").
"""

from __future__ import annotations

import math
from collections.abc import Sequence

ALPHA = 0.05
TOLERANCE = 1e-9


def fisher_p(k_a: int, n_a: int, k_b: int, n_b: int) -> float:
    """Two-sided Fisher exact p of k_a of n_a against k_b of n_b (1 when either side is empty)."""
    if not (0 <= k_a <= n_a and 0 <= k_b <= n_b):
        raise ValueError("a count must be between 0 and its total")
    total, hits = n_a + n_b, k_a + k_b
    whole = math.comb(total, hits)

    def prob(x: int) -> float:
        return math.comb(n_a, x) * math.comb(n_b, hits - x) / whole

    observed = prob(k_a)
    low, high = max(0, hits - n_b), min(n_a, hits)
    p = sum(q for x in range(low, high + 1) if (q := prob(x)) <= observed * (1 + TOLERANCE))
    return min(1.0, p)


def holm(ps: Sequence[float]) -> list[float]:
    """Holm-adjusted p values, in the order given: the i-th smallest times (m - i), never below the one
    before it, at most 1."""
    order = sorted(range(len(ps)), key=lambda i: ps[i])
    adjusted, running = [0.0] * len(ps), 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (len(ps) - rank) * ps[i]))
        adjusted[i] = running
    return adjusted


def smallest_k(k_b: int, n_b: int, n_a: int, alpha: float = ALPHA) -> int | None:
    """The smallest k above `k_b` (of `n_a`) whose Fisher p against k_b of n_b is below `alpha`; None when
    no count of n_a would have reached it."""
    return next((k for k in range(k_b + 1, n_a + 1) if fisher_p(k, n_a, k_b, n_b) < alpha), None)
