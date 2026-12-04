"""The reader style (docs/specs/16-reports.md, 4.2): how cosmos dresses an uploaded HTML page that brings no
styles of its own.

A page such as L2's `report.html` is bare HTML: no `<style>`, no stylesheet link and no `style` attribute.
Left alone, a browser shows it in its defaults (a Times face, black on white, lines as wide as the frame,
tables without rules, code running off to the side). The frames endpoint, asked for a theme, puts this
stylesheet at the top of such a page as it serves it: the app's colours for that theme
(web/src/styles/tokens.css), a measure to read at, rules on tables, boxed code, images that fit. A page with
any style of its own is served as it was uploaded, and so is every page over `MAX_BYTES`. Nothing is
fetched: the frame's CSP allows inline styles and nothing else, so the faces are the system's.

Pure: bytes in, bytes out. `tests/test_reader.py` checks the colours against tokens.css.
"""

from __future__ import annotations

import re
from typing import Literal

Theme = Literal["dark", "light"]

MAX_BYTES = 4 * 1024 * 1024
"""Larger pages are served as uploaded, unread: they are almost always generated with styles of their own."""

# The app's token values for each theme (tokens.css): the frame is drawn on --surface.
DARK = {
    "surface": "#0f1528",
    "surface-2": "#131a30",
    "border": "#1e2742",
    "border-strong": "#313c63",
    "fg": "#eceffa",
    "fg-2": "#b7bfd9",
    "fg-muted": "#8d97b7",
    "accent-fg": "#afc3ff",
    "selection": "#2b3966",
}
LIGHT = {
    "surface": "#ffffff",
    "surface-2": "#eef0f6",
    "border": "#dce0ea",
    "border-strong": "#c3c9d8",
    "fg": "#0e1326",
    "fg-2": "#3d4763",
    "fg-muted": "#5b6582",
    "accent-fg": "#2f47c2",
    "selection": "#cfd9ff",
}
PALETTES: dict[str, dict[str, str]] = {"dark": DARK, "light": LIGHT}

SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
SERIF = '"Instrument Serif", ui-serif, "Iowan Old Style", Charter, Georgia, serif'
MONO = (
    '"IBM Plex Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'
)

STYLE = f"""
*, *::before, *::after {{ box-sizing: border-box; }}
html {{ background: var(--surface); -webkit-text-size-adjust: 100%; }}
body {{ max-width: 78ch; margin: 0 auto; padding: 32px 28px 64px; color: var(--fg-2);
  font: 15px/1.6 {SANS}; -webkit-font-smoothing: antialiased; overflow-wrap: break-word; }}
::selection {{ background: var(--selection); color: var(--fg); }}
h1, h2, h3, h4, h5, h6 {{ margin: 1.8em 0 0.5em; color: var(--fg); font-weight: 600; line-height: 1.3; }}
h1 {{ margin-top: 0; font: 400 34px/1.15 {SERIF}; letter-spacing: -0.01em; }}
h1:not(:first-child) {{ margin-top: 2.2em; padding-top: 1.2em; border-top: 1px solid var(--border); }}
h2 {{ font-size: 20px; }}
h3 {{ font-size: 16px; }}
h4, h5, h6 {{ font-size: 14px; }}
p, ul, ol, dl, blockquote, pre, table, figure {{ margin: 0 0 1em; }}
ul, ol {{ padding-left: 1.5em; }}
li + li, li > ul, li > ol {{ margin-top: 0.25em; }}
li > ul, li > ol {{ margin-bottom: 0; }}
dt {{ color: var(--fg); font-weight: 600; }}
dd {{ margin: 0 0 0.5em 1.5em; }}
a {{ color: var(--accent-fg); text-underline-offset: 2px; }}
strong, b {{ color: var(--fg); font-weight: 600; }}
blockquote {{ padding: 2px 0 2px 16px; border-left: 2px solid var(--border-strong); color: var(--fg-muted); }}
hr {{ margin: 2em 0; border: 0; border-top: 1px solid var(--border); }}
code, kbd, samp {{ padding: 1px 4px; border-radius: 4px; background: var(--surface-2); color: var(--fg);
  font: 0.87em/1.5 {MONO}; }}
pre {{ padding: 12px 14px; overflow-x: auto; border: 1px solid var(--border); border-radius: 10px;
  background: var(--surface-2); color: var(--fg); font: 12.5px/1.55 {MONO}; tab-size: 4; }}
pre code {{ padding: 0; background: none; font: inherit; }}
table {{ display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 13.5px;
  font-variant-numeric: tabular-nums; }}
th, td {{ padding: 6px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }}
th:first-child, td:first-child {{ padding-left: 0; }}
th {{ border-bottom-color: var(--border-strong); color: var(--fg); font-weight: 600; }}
caption {{ padding-bottom: 6px; color: var(--fg-muted); text-align: left; }}
img, svg, video, canvas {{ max-width: 100%; height: auto; }}
figcaption {{ margin-top: 6px; color: var(--fg-muted); font-size: 13px; }}
details {{ margin: 0 0 1em; }}
summary {{ color: var(--fg); cursor: pointer; }}
@media (max-width: 600px) {{
  body {{ padding: 20px 16px 48px; }}
  h1 {{ font-size: 28px; }}
}}
"""

# What gives a page a look of its own. Inline SVG (an embedded figure carries its own style attributes) and
# comments do not count. Every pattern here runs on uploaded bytes, so none may scan past a `<` from where it
# started: a page of a million unclosed `<link`s would otherwise cost each start a scan to the end.
_STYLED = re.compile(rb"<style[\s>]|<link\b[^<>]*\bstylesheet\b|<[a-z][^<>]*\sstyle\s*=", re.IGNORECASE)
_SVG_OPEN = re.compile(rb"<svg\b", re.IGNORECASE)
_SVG_CLOSE = re.compile(rb"</svg\s*>", re.IGNORECASE)
# Where the style goes: after <head>, else after <html>, else after the doctype, else first.
_ANCHORS = (
    re.compile(rb"<head\b[^<>]*>", re.IGNORECASE),
    re.compile(rb"<html\b[^<>]*>", re.IGNORECASE),
    re.compile(rb"<!doctype\b[^<>]*>", re.IGNORECASE),
)


def _unskipped(page: bytes) -> bytes:
    """`page` without its comments and inline SVG, in one pass. An unclosed comment or `<svg` runs to the end
    of the page, as it does in a browser."""
    kept: list[bytes] = []
    at = 0
    comment = page.find(b"<!--")
    svg = _SVG_OPEN.search(page)
    while True:
        if comment != -1 and comment < at:
            comment = page.find(b"<!--", at)
        if svg is not None and svg.start() < at:
            svg = _SVG_OPEN.search(page, at)
        if comment == -1 and svg is None:
            kept.append(page[at:])
            break
        if svg is None or (comment != -1 and comment < svg.start()):
            kept.append(page[at:comment])
            end = page.find(b"-->", comment + 4)
            if end == -1:
                break
            at = end + 3
        else:
            kept.append(page[at : svg.start()])
            close = _SVG_CLOSE.search(page, svg.end())
            if close is None:
                break
            at = close.end()
    return b"".join(kept)


def is_bare(page: bytes) -> bool:
    """True when `page` brings no styles of its own and is small enough to read."""
    if len(page) > MAX_BYTES:
        return False
    return _STYLED.search(_unskipped(page)) is None


def style(theme: Theme) -> str:
    """The stylesheet for `theme`: the theme's colours as custom properties, then the rules."""
    values = " ".join(f"--{name}: {value};" for name, value in PALETTES[theme].items())
    return f":root {{ color-scheme: {theme}; {values} }}{STYLE}"


def dress(page: bytes, theme: Theme) -> bytes:
    """`page` with the reader style for `theme` at the top of its head; unchanged when it is not bare."""
    if not is_bare(page):
        return page
    tag = (
        f'<meta name="viewport" content="width=device-width, initial-scale=1">'
        f'<style data-cosmos="reader">{style(theme)}</style>'
    ).encode()
    for anchor in _ANCHORS:
        found = anchor.search(page)
        if found is not None:
            return page[: found.end()] + tag + page[found.end() :]
    return tag + page
