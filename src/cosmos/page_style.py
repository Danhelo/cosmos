"""The look of the few pages the server writes itself: the share link's 404 (`api/app.py`, `GONE_PAGE`) and
the sign-in, access and OAuth error pages (`api/auth.py`, `html_page`).

They look like the app: its colours per theme (web/src/styles/tokens.css), its brand mark and the layout of
its EmptyState page (an icon in a circle, a title, a muted line and one action button). Everything is
inline, because these pages' CSP allows inline styles and nothing else: no stylesheet, font, image or script
is fetched, and the theme follows the system setting. `tests/test_page_style.py` checks the colours against
tokens.css.
"""

from __future__ import annotations

import html

# The app's token values (tokens.css), light then dark.
LIGHT = {
    "bg": "#f6f7f9",
    "surface": "#ffffff",
    "surface-2": "#f0f2f5",
    "surface-3": "#e6e9ee",
    "border": "#dde1e7",
    "border-strong": "#c5cbd4",
    "fg": "#1c2129",
    "fg-2": "#4a5361",
    "fg-muted": "#5f6977",
    "accent": "#3b5bdb",
    "accent-fg": "#2459c2",
    "focus": "#3b6fe0",
}
DARK = {
    "bg": "#111418",
    "surface": "#171b21",
    "surface-2": "#1d222a",
    "surface-3": "#262c35",
    "border": "#2a313b",
    "border-strong": "#3a434f",
    "fg": "#e3e7ed",
    "fg-2": "#b9c1cc",
    "fg-muted": "#9099a6",
    "accent": "#4a67e8",
    "accent-fg": "#8db1ff",
    "focus": "#7aa2ff",
}

# The brand mark (decision D7): a ring in the text colour and a dot in the accent.
BRAND_SVG = (
    '<svg class="brand-mark" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">'
    '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/>'
    '<circle class="brand-dot" cx="8" cy="8" r="1.8"/></svg>'
)


def button(href: str, label: str) -> str:
    """The page's action: a button-styled link (`href` and `label` are escaped here)."""
    return f'<a class="button" href="{html.escape(href, quote=True)}">{html.escape(label)}</a>'


# The kit's icons (web/src/components/ui/Icon.tsx: a 16px grid, 1.5 stroke) that these pages show.
ICONS = {
    "link": '<path d="M6.75 9.25l2.5-2.5M7.25 4.75l1-1a2.47 2.47 0 0 1 3.5 3.5l-1 1M8.75 11.25l-1 1a2.47 2.47 '
    '0 0 1-3.5-3.5l1-1"/>',
    "user": '<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 13.5a5.25 5.25 0 0 1 10.5 0"/>',
    "alert": '<path d="M8 2.25l6.25 11H1.75L8 2.25z"/><path d="M8 6.5v3"/>'
    '<circle cx="8" cy="11.4" r="0.85" fill="currentColor" stroke="none"/>',
}


def _vars(values: dict[str, str]) -> str:
    return " ".join(f"--{name}: {value};" for name, value in values.items())


STYLE = f"""
:root {{ color-scheme: light dark; {_vars(LIGHT)} }}
@media (prefers-color-scheme: dark) {{ :root {{ {_vars(DARK)} }} }}
* {{ box-sizing: border-box; }}
body {{ margin: 0; min-height: 100vh; background: var(--bg); color: var(--fg);
  font: 14px/1.43 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  -webkit-font-smoothing: antialiased; }}
a {{ color: var(--accent-fg); }}
a:focus-visible {{ outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }}
.top {{ display: flex; align-items: center; height: 48px; padding: 0 16px;
  border-bottom: 1px solid var(--border); background: var(--surface); }}
.brand {{ display: inline-flex; align-items: center; gap: 8px; color: var(--fg); font-weight: 600;
  text-decoration: none; }}
.brand-dot {{ fill: var(--accent); }}
main {{ max-width: 480px; margin: 0 auto; padding: 48px 16px; text-align: center; }}
main:has(.body ul) {{ text-align: left; }}
.icon {{ display: inline-grid; place-items: center; width: 40px; height: 40px; margin-bottom: 12px;
  border-radius: 50%; background: var(--surface-2); color: var(--fg-muted); }}
.icon svg {{ fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round;
  stroke-linejoin: round; }}
h1 {{ margin: 0 0 8px; font-size: 20px; line-height: 28px; font-weight: 600; }}
.body {{ color: var(--fg-2); }}
.body p {{ margin: 8px 0 0; }}
.body ul {{ margin: 8px 0 0; padding-left: 20px; }}
.body li + li {{ margin-top: 4px; }}
code {{ padding: 0 4px; border-radius: 4px; background: var(--surface-3); color: var(--fg);
  font: 0.92em ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; }}
.action {{ margin-top: 20px; }}
.button {{ display: inline-flex; align-items: center; min-height: 36px; padding: 0 16px;
  border: 1px solid var(--border-strong); border-radius: 6px; background: var(--surface); color: var(--fg);
  font-weight: 500; text-decoration: none; }}
.button:hover {{ background: var(--surface-2); }}
"""


def page(
    title: str, body: str, *, icon: str = "user", action: str = "", head: str = "", tab: str = ""
) -> str:
    """A whole page: the top bar with the brand, then `icon`, the title (escaped here) and `body` (HTML the
    caller escaped), with an optional `action` (HTML: the page's one next step, a `class="button"` link)
    under it. A body with a list is read left-aligned, the whole stack with it. `head` adds tags to the
    <head>; `tab` is a shorter title for the browser tab (escaped here), the title when empty."""
    paths = ICONS[icon]
    action_html = f'<div class="action">{action}</div>' if action else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
{head}<title>{html.escape(tab or title)} · cosmos</title>
<style>{STYLE}</style>
</head>
<body>
<header class="top"><a class="brand" href="/">{BRAND_SVG}<span>cosmos</span></a></header>
<main>
<div class="icon"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">{paths}</svg></div>
<h1>{html.escape(title)}</h1>
<div class="body">{body}</div>
{action_html}
</main>
</body>
</html>
"""
