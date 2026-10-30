"""Link previews: the `<title>` and Open Graph tags of every page the SPA serves (docs/specs/08, 8.2).

A logged-out request (Slack's unfurler, for example) learns nothing about what a link points to: run,
sample and compare pages and share links (`/s/<token>`) are "cosmos run", every other page "cosmos", and
`og:site_name` is the server's host. A share link's pages are titled that way for everyone, signed in or not.
A logged-in browser gets the page's own title ("mfa_rumor / l1 / epoch 2 · cosmos"), the same one the web app
sets once it has loaded; a page the caller cannot open is titled as for someone logged out.
"""

from __future__ import annotations

import html
import logging
import re
from collections.abc import Mapping

from fastapi import HTTPException, Request
from sqlalchemy.orm import Session

from cosmos.api.shapes import get_run, get_sample, parse_sample_id
from cosmos.auth import optional_auth
from cosmos.config import Settings
from cosmos.models import Sample
from cosmos.projects import Caller, load_caller

log = logging.getLogger(__name__)

SITE = "cosmos"
RUN_PAGES = re.compile(r"^/(runs|samples|compare|s)(/|$)")
"""Pages about a run, and share links (which show one): logged out, they are all "cosmos run"."""
STATIC_TITLES = {
    "/": "Projects",
    "/inbox": "Inbox",
    "/settings/tokens": "API tokens",
    "/settings/notifications": "Notification settings",
    "/settings/feedback": "My feedback",
    "/settings/agents/connect": "Connect an agent",
    "/settings/connected-apps": "Connected apps",
    "/oauth/consent": "Allow an app",
    "/github/setup": "GitHub App",
    "/setup": "Set up cosmos",
    "/admin": "Admin",
    "/admin/projects": "Admin · Projects",
    "/admin/feedback": "Feedback",
}
"""Pages whose title names nothing stored, as the web app titles them (`useDocumentTitle`)."""
PROJECT_PAGES = {
    "": "Runs",
    "interventions": "Interventions",
    "search": "Search",
    "highlights": "Highlights",
    "settings": "Settings",
}
"""`/p/<project>/<page>` (every settings tab is "Settings")."""


def sample_title(sample: Sample) -> str:
    """How a sample is named in titles: `scenario / condition / epoch N`."""
    return f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}"


def generic_title(path: str) -> str:
    return f"{SITE} run" if RUN_PAGES.match(path) else SITE


def new_project_title(caller: Caller, settings: Settings) -> str:
    """`/projects/new` as the web app titles it (`RequestProjectPage`): a site admin creates the project, and
    so does anyone when `COSMOS_PROJECT_CREATION=open`; everyone else asks for one."""
    if caller.site_admin:
        return "New project"
    return "Create a project" if settings.project_creation == "open" else "Request a project"


def page_title(
    db: Session, caller: Caller, settings: Settings, path: str, query: Mapping[str, str]
) -> str | None:
    """The page's own title for `caller` (without the " · cosmos" suffix), or None when it has none or the
    caller cannot open what it shows."""
    parts = [p for p in path.split("/") if p]
    try:
        if len(parts) == 2 and parts[0] == "runs":
            run = get_run(db, parts[1], caller)
            return run.name or f"Run {run.slug}"
        if len(parts) == 3 and parts[0] == "runs" and parts[2] == "compare":
            return f"Compare {get_run(db, parts[1], caller).slug}"
        if len(parts) == 2 and parts[0] == "samples" and (sample_id := parse_sample_id(parts[1])) is not None:
            return sample_title(get_sample(db, sample_id, caller)[0])
        if parts == ["compare"]:
            sides = [_compare_side(db, caller, query.get(name, "")) for name in ("a", "b")]
            return " vs ".join(sides) if all(sides) else "Compare"
    except HTTPException:
        return None
    if len(parts) >= 2 and parts[0] == "p":
        opened = caller.find(parts[1])
        page = PROJECT_PAGES.get(parts[2] if len(parts) > 2 else "")
        if opened is None or page is None:
            return None
        if page == "Search" and query.get("q", "").strip():
            return f"Search: {query['q'].strip()}"
        return f"{page} · {opened.project.name}"
    if parts == ["projects", "new"]:
        return new_project_title(caller, settings)
    if len(parts) == 3 and parts[:2] == ["admin", "feedback"] and parse_sample_id(parts[2]) is not None:
        return f"Feedback #{int(parts[2])}"
    return STATIC_TITLES.get("/" + "/".join(parts))


def _compare_side(db: Session, caller: Caller, ref: str) -> str | None:
    sample_id = parse_sample_id(ref.strip().partition(":")[0])
    if sample_id is None:
        return None
    return sample_title(get_sample(db, sample_id, caller)[0])


def caller_of(request: Request, db: Session, settings: Settings) -> Caller | None:
    """Who is asking, as the API would see them; None when logged out (or refused, for any reason)."""
    if not request.cookies and "authorization" not in request.headers:
        return None
    try:
        ctx = optional_auth(request, db, settings)
    except HTTPException:
        return None
    if ctx is None or ctx.scope != "full":
        return None
    return load_caller(db, settings, ctx.user, ctx.project_id)


def head_tags(request: Request, settings: Settings) -> str:
    """The `<title>` and Open Graph tags for the page at `request`."""
    path = request.url.path.rstrip("/") or "/"
    title = None
    try:
        with request.app.state.sessionmaker() as db:
            caller = caller_of(request, db, settings)
            if caller is not None:
                title = page_title(db, caller, settings, path, request.query_params)
    except Exception:  # a preview never breaks the page itself
        log.exception("could not title %s", path)
    return _tags(title, path, settings)


def anonymous_head_tags(path: str, settings: Settings) -> str:
    """The tags someone logged out gets for `path`, whoever asks (a share link's pages)."""
    return _tags(None, path.rstrip("/") or "/", settings)


def _tags(title: str | None, path: str, settings: Settings) -> str:
    og_title = title or generic_title(path)
    full = f"{title} · {SITE}" if title else og_title
    tags = [
        f"<title>{html.escape(full)}</title>",
        f'<meta property="og:title" content="{html.escape(og_title)}" />',
        f'<meta property="og:site_name" content="{html.escape(settings.public_host)}" />',
        '<meta property="og:type" content="website" />',
    ]
    return "\n    ".join(tags)


def render_index(template: str, tags: str) -> str:
    """index.html with its `<title>` replaced by `tags` (inserted before `</head>` when it has none)."""
    if re.search(r"<title>.*?</title>", template, flags=re.DOTALL):
        return re.sub(r"<title>.*?</title>", lambda _: tags, template, count=1, flags=re.DOTALL)
    return template.replace("</head>", f"  {tags}\n  </head>", 1)
