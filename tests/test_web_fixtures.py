"""The web app's test data (`web/src/lib/fixtures`) is what `scripts/make_web_fixtures.py` writes from the
parser's output today, so the vitest tests of the exposure view run on what the API would send."""

from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "make_web_fixtures.py"


def test_web_fixtures_are_current():
    spec = importlib.util.spec_from_file_location("make_web_fixtures", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for name, text in module.fixtures().items():
        path = module.OUT / name
        assert path.read_text(encoding="utf-8") == text, (
            f"{path} is out of date: run `uv run python scripts/make_web_fixtures.py`"
        )


def test_mock_reader_report_is_current():
    spec = importlib.util.spec_from_file_location("make_web_fixtures", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.MOCK_REPORT.read_text(encoding="utf-8") == module.mock_report(), (
        f"{module.MOCK_REPORT} is out of date: run `uv run python scripts/make_web_fixtures.py`"
    )
