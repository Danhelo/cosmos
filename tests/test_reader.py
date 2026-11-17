"""The reader style (`cosmos.reports.reader`, docs/specs/16-reports.md 4.2): which uploaded pages it dresses,
where the style goes, and that its colours are the app's."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from cosmos.reports import reader

ROOT = Path(__file__).resolve().parents[1]
TOKENS = ROOT / "web" / "src" / "styles" / "tokens.css"
L2_REPORT = ROOT / "tests" / "fixtures" / "l2-audit" / "exp-1" / "report.html"


def _block(css: str, selector: str) -> dict[str, str]:
    """The custom properties of the first `selector { ... }` block that sets --bg."""
    for match in re.finditer(re.escape(selector) + r"\s*\{([^}]*)\}", css):
        values = dict(re.findall(r"--([\w-]+):\s*([^;]+);", match.group(1)))
        if "bg" in values:
            return values
    raise AssertionError(f"no {selector} block with --bg in tokens.css")


@pytest.mark.parametrize(("theme", "selector"), [("dark", ':root[data-theme="dark"]'), ("light", ":root")])
def test_colours_are_the_apps_tokens(theme: str, selector: str):
    tokens = _block(TOKENS.read_text(encoding="utf-8"), selector)
    for name, value in reader.PALETTES[theme].items():
        assert tokens[name].strip().lower() == value, f"--{name} differs from tokens.css's {theme} value"


def test_l2_report_is_bare_and_dressed_in_its_head():
    page = L2_REPORT.read_bytes()
    assert reader.is_bare(page)
    dressed = reader.dress(page, "dark")
    head = dressed.index(b"<head>") + len(b"<head>")
    assert dressed[head:].startswith(b'<meta name="viewport"')
    assert b'<style data-cosmos="reader">:root { color-scheme: dark; --surface: #0f1528;' in dressed
    assert dressed.replace(dressed[head : dressed.index(b"</style>") + len(b"</style>")], b"") == page
    assert b"color-scheme: light; --surface: #ffffff;" in reader.dress(page, "light")


@pytest.mark.parametrize(
    "page",
    [
        b"<!doctype html><html><head><style>body{color:red}</style></head><body>x</body></html>",
        b"<html><head><STYLE type='text/css'>p{}</STYLE></head></html>",
        b'<html><head><link rel="stylesheet" href="a.css"></head></html>',
        b"<html><head><link href='a.css' rel=stylesheet></head></html>",
        b'<body><div style="color: red">x</div></body>',
        b"<body><p STYLE = 'margin:0'>x</p></body>",
    ],
)
def test_pages_with_styles_of_their_own_are_left_alone(page: bytes):
    assert not reader.is_bare(page)
    assert reader.dress(page, "dark") == page


@pytest.mark.parametrize(
    "page",
    [
        b"<!doctype html><title>r</title><p>bare</p>",
        b"<!-- <style>old</style> --><p>a comment does not count</p>",
        b'<p>a figure</p><svg viewBox="0 0 1 1"><rect style="fill:red"/><style>.a{}</style></svg>',
        b"<pre>plt.plot(x, style=&quot;-&quot;) and &lt;style&gt; as text</pre>",
        b"<p>The style = plain words, not an attribute.</p>",
    ],
)
def test_bare_pages(page: bytes):
    assert reader.is_bare(page)


def test_where_the_style_goes():
    tag = b'<meta name="viewport"'
    assert reader.dress(b"<html lang='en'><body>x</body></html>", "dark").startswith(
        b"<html lang='en'>" + tag
    )
    assert reader.dress(b"<!DOCTYPE html><p>x</p>", "dark").startswith(b"<!DOCTYPE html>" + tag)
    assert reader.dress(b"<p>x</p>", "dark").startswith(tag)
    assert reader.dress(b"<!doctype html><html><HEAD lang=x><title>t</title>", "dark").startswith(
        b"<!doctype html><html><HEAD lang=x>" + tag
    )


def test_large_pages_are_not_read(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(reader, "MAX_BYTES", 10)
    page = b"<p>bare but long</p>"
    assert not reader.is_bare(page) and reader.dress(page, "dark") == page


def test_nothing_is_fetched():
    for theme in ("dark", "light"):
        css = reader.style(theme)  # type: ignore[arg-type]
        assert "url(" not in css and "@import" not in css and "@font-face" not in css
