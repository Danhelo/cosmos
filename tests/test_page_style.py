"""The pages the server writes itself (`cosmos.page_style`): the app's colours and brand, nothing fetched."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient
from starlette.requests import Request

from cosmos import page_style
from cosmos.api.app import GONE_PAGE
from cosmos.api.auth import PAGE_CSP, _no_access, html_page
from cosmos.sharing import GONE

TOKENS = Path(__file__).resolve().parents[1] / "web" / "src" / "styles" / "tokens.css"


def _block(css: str, selector: str) -> dict[str, str]:
    """The custom properties of the first `selector { ... }` block that sets --bg."""
    for match in re.finditer(re.escape(selector) + r"\s*\{([^}]*)\}", css):
        values = dict(re.findall(r"--([\w-]+):\s*([^;]+);", match.group(1)))
        if "bg" in values:
            return values
    raise AssertionError(f"no {selector} block with --bg in tokens.css")


def _hex(value: str) -> str:
    value = value.strip().lower()
    if re.fullmatch(r"#[0-9a-f]{3}", value):
        value = "#" + "".join(c * 2 for c in value[1:])
    return value


def _fetches(page: str) -> list[str]:
    """Whatever in `page` would make a browser fetch something, or run something."""
    found = re.findall(r"""(?:src|srcset)\s*=\s*["'][^"']*""", page, re.IGNORECASE)
    found += re.findall(r"""href\s*=\s*["'](?:[a-z][a-z0-9+.-]*:|//)[^"']*""", page, re.IGNORECASE)
    found += re.findall(r"@import|<script|<link|<img|<iframe", page, re.IGNORECASE)
    found += [u for u in re.findall(r"url\(([^)]*)\)", page) if not u.startswith(f'"{page_style.FONT_PATH}')]
    return found


def test_colours_are_the_apps_dark_tokens():
    """The pages are dark, as the app is by default (they cannot read a theme picked in the app)."""
    tokens = _block(TOKENS.read_text(encoding="utf-8"), ':root[data-theme="dark"]')
    for name, value in page_style.DARK.items():
        assert _hex(tokens[name]) == _hex(value), f"--{name} differs from tokens.css's dark value"


def test_brand_mark_is_the_apps():
    """The ring fills the box in starlight and the star is white, as the app's BrandMark draws them; no glow."""
    svg = page_style.BRAND_SVG
    assert 'class="brand-ring" cx="8" cy="8" r="7.45" fill="none" stroke-width="1.1"' in svg
    assert 'class="brand-dot" cx="8" cy="8" r="1.8"' in svg
    assert ".brand-ring { stroke: var(--brand-ring); }" in page_style.STYLE
    assert ".brand-dot { fill: var(--brand-dot); }" in page_style.STYLE
    assert "filter" not in page_style.STYLE and "drop-shadow" not in page_style.STYLE


def test_gone_page_has_the_brand_and_fetches_nothing():
    assert page_style.BRAND_SVG in GONE_PAGE and ">cosmos</span>" in GONE_PAGE
    assert f"<h1>{GONE}</h1>" in GONE_PAGE and GONE_PAGE.count(GONE) == 1
    assert "<title>Link not available · cosmos</title>" in GONE_PAGE
    assert 'href="/auth/login?next=/">Sign in to cosmos</a>' in GONE_PAGE
    assert '<meta name="robots" content="noindex, nofollow">' in GONE_PAGE
    assert "color-scheme: dark;" in GONE_PAGE and "prefers-color-scheme" not in GONE_PAGE
    assert _fetches(GONE_PAGE) == []


def test_auth_pages_have_the_brand_and_fetch_nothing():
    page = html_page("Can't <sign> in", "<p>Body <code>x</code></p>", 503)
    text = page.body.decode()
    assert page.headers["content-security-policy"] == PAGE_CSP
    assert page_style.BRAND_SVG in text
    assert (
        "<h1>Can&#x27;t &lt;sign&gt; in</h1>" in text and "<title>Can&#x27;t &lt;sign&gt; in · cosmos" in text
    )
    assert "<p>Body <code>x</code></p>" in text
    assert _fetches(text) == []


def test_signed_out_page_in_the_apps_look(make_app, settings, make_user):
    make_user("root", "site_admin")
    with TestClient(make_app(settings.model_copy(update={"github_client_id": ""}))) as client:
        page = client.get("/auth/signed-out")
    assert page.status_code == 200 and page.headers["content-security-policy"] == PAGE_CSP
    assert page_style.BRAND_SVG in page.text and "<h1>Signed out</h1>" in page.text
    # no GitHub sign-in: the dev login hint is text, with no action button
    assert "/auth/dev-login" in page.text and 'class="action"' not in page.text
    assert _fetches(page.text) == []


def test_auth_pages_end_with_one_action_button(make_app, settings, make_user):
    """Signed out and no access end like the share link's gone page: the next step is a button under the text,
    not a link inside it."""
    make_user("root", "site_admin")
    with TestClient(make_app(settings)) as client:
        signed_out = client.get("/auth/signed-out").text
    button = '<div class="action"><a class="button" href="/auth/login?next=/">Sign in again</a></div>'
    assert button in signed_out and signed_out.count("/auth/login") == 1
    request = Request(
        {"type": "http", "method": "GET", "path": "/auth/callback", "headers": [(b"accept", b"text/html")]}
    )
    no_access = _no_access(request, "ada<x>").body.decode()
    assert button in no_access and no_access.count("/auth/login") == 1
    assert "ada&lt;x&gt;" in no_access and "<ul>" in no_access
    # a page with a list is read left-aligned, the whole stack with it
    assert "main:has(.body ul) { text-align: left; }" in no_access
    assert _fetches(no_access) == []


def test_action_button_escapes():
    assert (
        page_style.button('/x?a=1&b="2"', "<Go>")
        == '<a class="button" href="/x?a=1&amp;b=&quot;2&quot;">&lt;Go&gt;</a>'
    )


def test_fetch_check_finds_external_references():
    assert _fetches('<img src="https://x.test/a.png">')
    assert _fetches('<a href="https://x.test/">x</a>')
    assert _fetches('<a href="//x.test/">x</a>')
    assert _fetches("<style>body { background: url(x.png) }</style>")
    assert _fetches('<a href="/auth/login?next=/">x</a>') == []


def test_fonts_are_the_apps_own_from_this_server():
    """The pages use the app's faces, served by the web app at /fonts/ (web/public), and fall back to the
    system faces when the server runs without it; the CSP lets fonts come from this server only."""
    public = TOKENS.parents[2] / "public"
    for faces in page_style.FONTS.values():
        for _, name in faces:
            assert f'url("/fonts/{name}.woff2")' in page_style.STYLE
            built = TOKENS.parents[1] / "assets" / "fonts" / f"{name}.woff2"
            assert (public / "fonts" / f"{name}.woff2").read_bytes() == built.read_bytes()
    assert '"Geist", system-ui' in page_style.STYLE
    assert "font-src 'self';" in PAGE_CSP


def test_sign_in_page_fetches_nothing_but_the_fonts(client: TestClient):
    page = client.get("/auth/sign-in", params={"next": '/"><script>'})
    assert page.headers["content-security-policy"] == PAGE_CSP
    assert page_style.HERO_SVG in page.text and "<script>" not in page.text
    # its one link out is the README, a link to follow, not something the page loads
    assert _fetches(page.text) == ['href="https://github.com/Danhelo/cosmos#readme']
