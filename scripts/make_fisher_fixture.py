"""Write tests/fixtures/fisher_grid.json: scipy's two-sided Fisher exact p on a grid of small tables, so
`tests/test_stats.py` can check `cosmos.stats.fisher_p` without scipy being a dependency (spec 11
"Statistics").

Run once, with any Python that has scipy (cosmos does not depend on it):

    python scripts/make_fisher_fixture.py tests/fixtures/fisher_grid.json

Each row is `[k_a, n_a, k_b, n_b, p]` for every k_a of n_a and k_b of n_b with n_a and n_b in `SIZES`.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import scipy
from scipy.stats import fisher_exact

SIZES = (1, 2, 3, 5, 8, 13, 20)


def main(out: Path) -> None:
    rows = []
    for n_a in SIZES:
        for n_b in SIZES:
            for k_a in range(n_a + 1):
                for k_b in range(n_b + 1):
                    _, p = fisher_exact([[k_a, n_a - k_a], [k_b, n_b - k_b]], alternative="two-sided")
                    rows.append([k_a, n_a, k_b, n_b, float(f"{float(p):.12g}")])
    body = {"scipy": scipy.__version__, "sizes": list(SIZES), "rows": rows}
    out.write_text(json.dumps(body, separators=(",", ":")) + "\n")
    print(f"{len(rows)} tables -> {out}")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
