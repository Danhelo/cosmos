"""The test setup itself (tests/conftest.py): without Postgres, the DB tests fail rather than skip, unless
COSMOS_TEST_ALLOW_NO_DB=1 asks for the skip, which then ends the run with a banner."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB_TEST = "tests/test_tags.py::test_tags_go_with_their_run"


def _pytest_without_postgres(**env: str) -> subprocess.CompletedProcess[str]:
    """One DB test in a fresh pytest, with no Postgres to be found."""
    clean = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("PYTEST_", "COSMOS_TEST_")) and k not in ("PG_BIN", "COSMOS_TEST_ALLOW_NO_DB")
    }
    return subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "no:xdist", DB_TEST],
        check=False,
        cwd=ROOT,
        env={**clean, "PG_BIN": str(ROOT / "no-such-postgres"), **env},
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_without_postgres_the_db_tests_fail() -> None:
    result = _pytest_without_postgres()
    assert result.returncode == 1, result.stdout
    assert "1 error" in result.stdout
    assert "set COSMOS_TEST_ALLOW_NO_DB=1 to skip them instead" in result.stdout


def test_allowed_to_skip_the_db_tests_the_run_says_so() -> None:
    result = _pytest_without_postgres(COSMOS_TEST_ALLOW_NO_DB="1")
    assert result.returncode == 0, result.stdout
    assert "1 skipped" in result.stdout
    assert "1 DB tests SKIPPED: no Postgres" in result.stdout
    assert "this run does not show the suite passes" in result.stdout
