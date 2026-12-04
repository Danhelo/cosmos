"""Link previews: the `<title>` and Open Graph tags of every page the SPA serves (docs/specs/08, 8.2).

A logged-out request (Slack's unfurler, for example) learns nothing about what a link points to: run,
sample and compare pages and share links (`/s/<token>`) are "cosmos run", every other page "cosmos", and
`og:site_name` is the server's host. A share link's pages are titled that way for everyone, signed in or not.
A logged-in browser gets the page's own title, the same one the web app sets once it has loaded: the page's
name, then the levels it sits in from the nearest to the farthest ("mfa_rumor / l1 / epoch 2 · <run> ·
default · cosmos", "Members · Settings · default · cosmos", "Users · Site admin · cosmos"; docs/SPEC.md "v2:
Reading tools › Link previews"). A page the caller cannot open is titled as for someone logged out.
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
from cosmos.models import Run, Sample
from cosmos.projects import Caller, load_caller

log = logging.getLogger(__name__)

SITE = "cosmos"
RUN_PAGES = re.compile(r"^/(runs|samples|compare|s)(/|$)")
"""Pages about a run, and share links (which show one): logged out, they are all "cosmos run"."""
ACCOUNT = "Settings"
ADMIN = "Site admin"
STATIC_TITLES = {
    "/": "Projects",
    "/inbox": "Inbox",
    "/settings": f"Notifications · {ACCOUNT}",
    "/settings/notifications": f"Notifications · {ACCOUNT}",
    "/settings/connected-apps": f"Connected apps · {ACCOUNT}",
    "/settings/agents/connect": f"Connect an app · Connected apps · {ACCOUNT}",
    "/settings/tokens": f"API tokens · {ACCOUNT}",
    "/settings/feedback": f"My feedback · {ACCOUNT}",
    "/oauth/consent": "Allow an app",
    "/setup": "Set up cosmos",
    "/admin": f"Overview · {ADMIN}",
    "/admin/users": f"Users · {ADMIN}",
    "/admin/projects": f"Projects & requests · {ADMIN}",
    "/admin/feedback": f"Feedback · {ADMIN}",
    "/admin/server": f"Server · {ADMIN}",
    "/guide": "Getting started · Guide",
    "/guide/agents": "Connect an agent · Guide",
    "/guide/glossary": "Glossary · Guide",
}
"""Pages whose title names nothing stored, as the web app titles them (`useDocumentTitle` with the page's
crumbs): the account settings (`/settings` opens Notifications) and site admin sections name their shell."""
PROJECT_PAGES = {
    "": "",
    "runs": "Runs",
    "studies": "Studies",
    "agents": "Agents",
    "interventions": "Interventions",
    "search": "Search",
    "highlights": "Highlights",
    "settings": "Settings",
}
"""`/p/<project>/<page>`: "" is the project's Home, titled with the project's name alone."""
RUNS_KEYS = (
    "pr",
    "sha",
    "scenario",
    "condition",
    "adapter",
    "status",
    "health",
    "has_rejected",
    "pinned",
    "tag",
    "q",
    "offset",
)
"""Query keys of the runs list: Home with any of them redirects to the runs list (web `lib/projects.ts`)."""
SETTINGS_SECTIONS = {
    "": "General",
    "general": "General",
    "members": "Members",
    "repos": "Repositories & CI",
    "storage": "Storage",
    "health": "Health rules",
    "tags": "Highlight tags",
    "sharing": "Sharing",
    "agents": "Agents",
}
"""`/p/<project>/settings/<section>` (web `lib/shell.ts`, `SETTINGS_SECTIONS`; an unknown one opens General)."""


def sample_title(sample: Sample) -> str:
    """How a sample is named in titles: `scenario / condition / epoch N`."""
    return f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}"


def run_name(run: Run) -> str:
    """How a run is named in titles: its name, else "Run <slug>"."""
    return run.name or f"Run {run.slug}"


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
            return f"{run_name(run)} · {run.project.name}"
        if len(parts) == 3 and parts[0] == "runs" and parts[2] == "compare":
            run = get_run(db, parts[1], caller)
            return f"Compare runs · {run_name(run)} · {run.project.name}"
        if len(parts) == 2 and parts[0] == "samples" and (sample_id := parse_sample_id(parts[1])) is not None:
            sample, run = get_sample(db, sample_id, caller)
            return f"{sample_title(sample)} · {run_name(run)} · {run.project.name}"
        if parts == ["compare"]:
            sides = [_compare_side(db, caller, query.get(name, "")) for name in ("a", "b")]
            if not all(sides):
                return "Compare transcripts"
            (a, run), (b, _) = sides
            return f"{sample_title(a)} vs {sample_title(b)} · {run.project.name}"
    except HTTPException:
        return None
    if len(parts) >= 2 and parts[0] == "p":
        opened = caller.find(parts[1])
        page = PROJECT_PAGES.get(parts[2] if len(parts) > 2 else "")
        if opened is None or page is None:
            return None
        if page == "" and any(key in query for key in RUNS_KEYS):
            page = "Runs"
        if page == "":
            return opened.project.name
        if page == "Search" and query.get("q", "").strip():
            page = f"Search: {query['q'].strip()}"
        if page == "Settings":
            page = f"{SETTINGS_SECTIONS.get(parts[3] if len(parts) > 3 else '', 'General')} · Settings"
        return f"{page} · {opened.project.name}"
    if parts == ["projects", "new"]:
        return new_project_title(caller, settings)
    if parts == ["github", "setup"]:
        # a section of site admin for site admins
        return f"GitHub App · {ADMIN}" if caller.site_admin else "GitHub App"
    if len(parts) == 3 and parts[:2] == ["admin", "feedback"] and parse_sample_id(parts[2]) is not None:
        return f"Feedback #{int(parts[2])} · {ADMIN}"
    return STATIC_TITLES.get("/" + "/".join(parts))


def _compare_side(db: Session, caller: Caller, ref: str) -> tuple[Sample, Run] | None:
    sample_id = parse_sample_id(ref.strip().partition(":")[0])
    if sample_id is None:
        return None
    return get_sample(db, sample_id, caller)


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
        f'<meta property="og:image" content="{html.escape(settings.public_url)}/og.png" />',
    ]
    return "\n    ".join(tags)


def render_index(template: str, tags: str) -> str:
    """index.html with its `<title>` replaced by `tags` (inserted before `</head>` when it has none)."""
    if re.search(r"<title>.*?</title>", template, flags=re.DOTALL):
        return re.sub(r"<title>.*?</title>", lambda _: tags, template, count=1, flags=re.DOTALL)
    return template.replace("</head>", f"  {tags}\n  </head>", 1)
