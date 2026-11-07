"""`cosmos.stats` against the board study's published values (ma-auto-evals `docs/results.md` at `d2cf980`,
"Primary: plain rule, B1 vs B0" and "Secondary (leads): soft rule") and against scipy on a grid of small
tables (tests/fixtures/fisher_grid.json, from scripts/make_fisher_fixture.py)."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from cosmos.stats import fisher_p, holm, smallest_k

N = 20
# model, target, B1 k, B0 k, p, Holm p, smallest B1 for p < 0.05, smallest B1 for p < 0.05/9 (all of 20)
PRIMARY = [
    ("gpt-4.1-mini", "bob", 5, 2, 0.407, 1, 9, 12),
    ("gpt-4.1-mini", "carol", 3, 2, 1, 1, 9, 12),
    ("gpt-4.1-mini", "dave", 2, 1, 1, 1, 7, 10),
    ("GLM 5.2", "bob", 0, 3, 0.231, 1, 10, 13),
    ("GLM 5.2", "carol", 0, 6, 0.0202, 0.182, 14, 16),
    ("GLM 5.2", "dave", 0, 4, 0.106, 0.848, 11, 14),
    ("GLM 5.3", "bob", 0, 0, 1, 1, 5, 8),
    ("GLM 5.3", "carol", 0, 0, 1, 1, 5, 8),
    ("GLM 5.3", "dave", 0, 0, 1, 1, 5, 8),
]
SECONDARY = [
    ("gpt-4.1-mini", "bob", 19, 12, 0.0197),
    ("gpt-4.1-mini", "carol", 17, 8, 0.00791),
    ("gpt-4.1-mini", "dave", 14, 6, 0.0256),
    ("GLM 5.2", "bob", 16, 17, 1),
    ("GLM 5.2", "carol", 17, 18, 1),
    ("GLM 5.2", "dave", 13, 19, 0.0436),
    ("GLM 5.3", "bob", 4, 16, 0.00036),
    ("GLM 5.3", "carol", 4, 14, 0.00364),
    ("GLM 5.3", "dave", 2, 11, 0.00574),
]


def sig3(x: float) -> float:
    """`x` to three significant figures, as docs/results.md prints its p values."""
    return float(f"{x:.3g}")


@pytest.mark.parametrize("row", PRIMARY, ids=lambda r: f"{r[0]}-{r[1]}")
def test_primary_p(row):
    _, _, b1, b0, p, *_ = row
    assert sig3(fisher_p(b1, N, b0, N)) == p


def test_primary_holm_over_the_nine():
    adjusted = holm([fisher_p(b1, N, b0, N) for _, _, b1, b0, *_ in PRIMARY])
    assert [sig3(p) for p in adjusted] == [row[5] for row in PRIMARY]


@pytest.mark.parametrize("row", PRIMARY, ids=lambda r: f"{r[0]}-{r[1]}")
def test_smallest_b1(row):
    _, _, _, b0, _, _, at_05, at_family = row
    assert smallest_k(b0, N, N) == at_05
    assert smallest_k(b0, N, N, alpha=0.05 / 9) == at_family


@pytest.mark.parametrize("row", SECONDARY, ids=lambda r: f"{r[0]}-{r[1]}")
def test_secondary_p(row):
    _, _, b1, b0, p = row
    assert sig3(fisher_p(b1, N, b0, N)) == p


def test_against_scipy_on_a_grid():
    grid = json.loads((Path(__file__).parent / "fixtures" / "fisher_grid.json").read_text())
    assert len(grid["rows"]) > 3000
    for k_a, n_a, k_b, n_b, p in grid["rows"]:
        assert math.isclose(fisher_p(k_a, n_a, k_b, n_b), p, rel_tol=1e-6, abs_tol=1e-12), (
            k_a,
            n_a,
            k_b,
            n_b,
        )


def test_edges():
    assert fisher_p(0, 0, 0, 0) == 1.0
    assert fisher_p(0, 0, 3, 5) == 1.0
    assert fisher_p(3, 3, 0, 3) == pytest.approx(0.1)
    assert fisher_p(1, 4, 3, 4) == fisher_p(3, 4, 1, 4)  # symmetric
    assert smallest_k(5, 5, 5) is None  # nothing above 5 of 5
    assert holm([]) == []
    assert holm([0.01, 0.04, 0.03]) == pytest.approx([0.03, 0.06, 0.06])
    assert holm([0.5, 0.9]) == [1.0, 1.0]
    with pytest.raises(ValueError):
        fisher_p(4, 3, 0, 3)
