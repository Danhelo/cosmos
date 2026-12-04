"""The look of the few pages the server writes itself: the share link's 404 (`api/app.py`, `GONE_PAGE`) and
the sign-in, access and OAuth error pages (`api/auth.py`, `html_page`).

They look like the app: its colours per theme (web/src/styles/tokens.css), its brand mark and the layout of
its EmptyState page (an icon in a circle, a title, a muted line and one action button). Everything is
inline, because these pages' CSP allows inline styles and the app's own fonts and nothing else: no
stylesheet, image or script is fetched, and the fonts only from this server's /fonts/. They are dark, as the app is by default. `tests/test_page_style.py` checks the colours against
tokens.css.
"""

from __future__ import annotations

import html

# The app's dark token values (tokens.css): the app is dark first, and these pages cannot know a theme someone
# picked in it (that lives in the browser's storage, and they run no script), so they are always dark.
DARK = {
    "bg": "#070a14",
    "surface": "#0f1528",
    "surface-2": "#131a30",
    "surface-3": "#1a2340",
    "border": "#1e2742",
    "border-strong": "#313c63",
    "fg": "#eceffa",
    "fg-2": "#b7bfd9",
    "fg-muted": "#8d97b7",
    "accent": "#e3e9ff",
    "accent-fg": "#afc3ff",
    "focus": "#c7d6ff",
    "on-accent": "#0a1024",
    "brand-ring": "#c7d6ff",
    "brand-dot": "#ffffff",
}

# The brand mark (decision D7, spec 19 §2.4): a starlight ring filling the box and a white star, as in the
# app's dark theme, without the star's glow.
BRAND_SVG = (
    '<svg class="brand-mark" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">'
    '<circle class="brand-ring" cx="8" cy="8" r="7.45" fill="none" stroke-width="1.1"/>'
    '<circle class="brand-dot" cx="8" cy="8" r="1.8"/></svg>'
)


def button(href: str, label: str, *, primary: bool = False) -> str:
    """The page's action: a button-styled link (`href` and `label` are escaped here); `primary` is the kit's
    primary button (starlight with ink text), for the one step a page is for."""
    cls = "button button-primary" if primary else "button"
    return f'<a class="{cls}" href="{html.escape(href, quote=True)}">{html.escape(label)}</a>'


# The kit's icons (web/src/components/ui/Icon.tsx: a 16px grid, 1.5 stroke) that these pages show.
ICONS = {
    "link": '<path d="M6.75 9.25l2.5-2.5M7.25 4.75l1-1a2.47 2.47 0 0 1 3.5 3.5l-1 1M8.75 11.25l-1 1a2.47 2.47 '
    '0 0 1-3.5-3.5l1-1"/>',
    "user": '<circle cx="8" cy="5.5" r="2.75"/><path d="M2.75 13.5a5.25 5.25 0 0 1 10.5 0"/>',
    "alert": '<path d="M8 2.25l6.25 11H1.75L8 2.25z"/><path d="M8 6.5v3"/>'
    '<circle cx="8" cy="11.4" r="0.85" fill="currentColor" stroke="none"/>',
}

# The brand mark at the size of the sign-in page's hero (the app's welcome page draws it larger too).
HERO_SVG = BRAND_SVG.replace('width="18" height="18"', 'width="40" height="40"', 1).replace(
    'class="brand-mark"', 'class="brand-mark hero-mark"', 1
)


# The app's own faces, which the web app also serves unhashed at /fonts/ (web/public/fonts; their OFL licences
# are in web/public/licenses). When the server runs without the built web app they are missing and the system
# faces after them are used.
FONTS = {
    "Geist": [
        (400, "geist-sans-latin-400-normal"),
        (500, "geist-sans-latin-500-normal"),
        (600, "geist-sans-latin-600-normal"),
    ],
    "IBM Plex Mono": [(400, "ibm-plex-mono-latin-400-normal")],
}
FONT_PATH = "/fonts/"


def _font_faces() -> str:
    return "\n".join(
        f'@font-face {{ font-family: "{family}"; font-style: normal; font-weight: {weight}; font-display: swap;'
        f' src: url("{FONT_PATH}{name}.woff2") format("woff2"); }}'
        for family, faces in FONTS.items()
        for weight, name in faces
    )


def _vars(values: dict[str, str]) -> str:
    return " ".join(f"--{name}: {value};" for name, value in values.items())


STYLE = f"""
{_font_faces()}
:root {{ color-scheme: dark; {_vars(DARK)} }}
* {{ box-sizing: border-box; }}
body {{ margin: 0; min-height: 100vh; background: var(--bg); color: var(--fg);
  font: 14px/1.43 "Geist", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  -webkit-font-smoothing: antialiased; }}
a {{ color: var(--accent-fg); }}
a:focus-visible {{ outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }}
.top {{ display: flex; align-items: center; height: 48px; padding: 0 16px;
  border-bottom: 1px solid var(--border); background: var(--surface); }}
.brand {{ display: inline-flex; align-items: center; gap: 8px; color: var(--fg); font-weight: 600;
  text-decoration: none; }}
.brand-ring {{ stroke: var(--brand-ring); }}
.brand-dot {{ fill: var(--brand-dot); }}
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
  font: 0.92em "IBM Plex Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; }}
.action {{ display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 20px; }}
.button {{ display: inline-flex; align-items: center; min-height: 36px; padding: 0 16px;
  border: 1px solid var(--border-strong); border-radius: 6px; background: var(--surface); color: var(--fg);
  font-weight: 500; text-decoration: none; }}
.button:hover {{ background: var(--surface-2); }}
.button-primary {{ border-color: var(--accent); background: var(--accent); color: var(--on-accent); }}
.button-primary:hover {{ background: var(--fg-2); border-color: var(--fg-2); }}
.button:focus-visible {{ outline: 2px solid var(--focus); outline-offset: 2px; }}
.hero-mark {{ margin-bottom: 12px; }}
.lede {{ font-size: 16px; line-height: 24px; color: var(--fg); }}
.foot {{ margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--border); color: var(--fg-muted);
  font-size: 13px; line-height: 18px; }}
"""


def page(
    title: str,
    body: str,
    *,
    icon: str = "user",
    action: str = "",
    head: str = "",
    tab: str = "",
    foot: str = "",
) -> str:
    """A whole page: the top bar with the brand, then `icon`, the title (escaped here) and `body` (HTML the
    caller escaped), with an optional `action` (HTML: the page's next step, `class="button"` links) under
    it and an optional `foot` (HTML) under a rule. A body with a list is read left-aligned, the whole stack
    with it. `head` adds tags to the <head>; `tab` is a shorter title for the browser tab (escaped here), the
    title when empty. `icon` "brand" shows the brand mark in place of an icon."""
    mark = (
        HERO_SVG
        if icon == "brand"
        else f'<div class="icon"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">'
        f"{ICONS[icon]}</svg></div>"
    )
    action_html = f'<div class="action">{action}</div>' if action else ""
    foot_html = f'<p class="foot">{foot}</p>' if foot else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
{head}<title>{html.escape(tab or title)} · cosmos</title>
<style>{STYLE}</style>
</head>
<body>
<header class="top"><a class="brand" href="/">{BRAND_SVG}<span>cosmos</span></a></header>
<main>
{mark}
<h1>{html.escape(title)}</h1>
<div class="body">{body}</div>
{action_html}
{foot_html}
</main>
</body>
</html>
"""
