"""Feedback from the feedback button (docs/specs/07-feedback.md): the page context a report carries, the
GitHub issue a site admin makes from it, and the two seams other specs plug into.

- GitHub issues: `forward(db, settings, report)` opens one on COSMOS_FEEDBACK_REPO through the function
  installed with `set_issue_creator`: the GitHub App's `create_issue(db, settings, repo_full_name, title,
  body, labels)` of docs/specs/02-github-app.md as it is, with a check that the App is configured and
  installed on the repo (`available`). Without FEEDBACK_REPO, without that function, or while the check says
  no, forwarding is off: `forward` answers `not_configured`, and the admin's "Create GitHub issue" button is
  hidden.
- Status changes: `notify_status_change(db, report, old_status)` marks the report updated for its reporter
  (counted in `/api/me` and shown on "My feedback") and calls the function installed with
  `set_status_notifier` (the notifications of docs/specs/08-researcher-ux.md), if any.

An issue may be readable by people outside the project, so it carries the reporter's text and the technical
part of the context only: never transcript or comment text, run names or the screenshot, and no project's
slug but the report's own, and that one only when the project allows it (`settings.feedback_share_slug`).
The context holds ids, not names, and nothing here looks a name up.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import logging
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Annotated, Any, Literal
from urllib.parse import parse_qsl, urlsplit

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field
from sqlalchemy import ColumnElement, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.models import Blob, Feedback, Project
from cosmos.projects import Caller, project_settings, utcnow
from cosmos.storage import BlobStore, blob_key

log = logging.getLogger(__name__)

MAX_BODY = 5000
MAX_ERRORS = 5
"""Client errors a report keeps: the browser's ring buffer holds this many, the newest last."""
ERROR_TEXT = 300
"""Error messages and stack frames are cut to this many characters."""
MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
ISSUE_TITLE_CHARS = 80
ISSUE_LABEL = "feedback"


# --- the context ----------------------------------------------------------------------------


def cut_to(limit: int) -> BeforeValidator:
    """Validator of an optional string field: any value as text, cut to `limit` characters."""

    def cut(value: Any) -> str | None:
        if value is None:
            return None
        text = value if isinstance(value, str) else str(value)
        return text if len(text) <= limit else text[: limit - 1] + "…"

    return BeforeValidator(cut)


def _whole(value: Any) -> int | None:
    """A non-negative integer, or None for anything else (a report is never refused for its context)."""
    if isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 0 else None


APP_PATH = re.compile(r"/(?![/\\])[^\\\s\x00-\x1f\x7f]*")
"""A path on this site. Not `//host` or `/\\host`, which browsers read as another site, and no backslash,
space or control character anywhere (browsers drop tabs and newlines, so `/<tab>/host` is `//host`)."""


def _app_path(value: Any) -> str | None:
    """The page's path when it is one of this site's (`APP_PATH`), cut to 500 characters; else None, so the
    inbox never links to another site."""
    if not isinstance(value, str) or not APP_PATH.fullmatch(value):
        return None
    return value if len(value) <= 500 else value[:499] + "…"


def _message_hash(value: Any) -> str | None:
    """Only a message permalink is kept of the page's hash: one message (`#msg-N`) or a range of them
    (`#msg-N-M`, docs/specs/08-researcher-ux.md 8.1)."""
    return value if isinstance(value, str) and re.fullmatch(r"#msg-\d{1,9}(?:-\d{1,9})?", value) else None


def _ratio(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if 0 < value <= 16 else None


def _object(value: Any) -> Any:
    return value if isinstance(value, dict) else None


def _newest(value: Any) -> list[Any]:
    """The last MAX_ERRORS entries that are objects."""
    return [item for item in value if isinstance(item, dict)][-MAX_ERRORS:] if isinstance(value, list) else []


Whole = Annotated[int | None, BeforeValidator(_whole)]


class ClientError(BaseModel):
    """One entry of the browser's error ring buffer: a JavaScript error or rejection, or a failed API call."""

    model_config = ConfigDict(extra="ignore")

    kind: Annotated[str | None, cut_to(20)] = None
    """`error` (window.onerror), `rejection` (unhandledrejection) or `api` (a failed API call)."""
    message: Annotated[str | None, cut_to(ERROR_TEXT)] = None
    frame: Annotated[str | None, cut_to(ERROR_TEXT)] = None
    """The first frame of the stack."""
    method: Annotated[str | None, cut_to(10)] = None
    path: Annotated[str | None, cut_to(500)] = None
    status: Whole = None
    at: Annotated[str | None, cut_to(40)] = None


class Viewport(BaseModel):
    model_config = ConfigDict(extra="ignore")

    width: Whole = None
    height: Whole = None


class FeedbackContext(BaseModel):
    """What a report says about where it was sent from; every part is optional (the reporter may remove any).

    Unknown keys are dropped and long values cut, so a page from an older or newer build can always send.
    """

    model_config = ConfigDict(extra="ignore")

    path: Annotated[str | None, BeforeValidator(_app_path)] = None
    query: Annotated[str | None, cut_to(2000)] = None
    hash: Annotated[str | None, BeforeValidator(_message_hash)] = None
    project: Annotated[str | None, cut_to(100)] = None
    run: Annotated[str | None, cut_to(64)] = None
    sample: Whole = None
    branch: Annotated[str | None, cut_to(200)] = None
    message: Whole = None
    """The message's seq; the first one of a range."""
    message_to: Whole = None
    """The last message's seq, when the page shows a range of them."""
    tab: Annotated[str | None, cut_to(40)] = None
    app_version: Annotated[str | None, cut_to(80)] = None
    server_version: Annotated[str | None, cut_to(80)] = None
    user_agent: Annotated[str | None, cut_to(500)] = None
    viewport: Annotated[Viewport | None, BeforeValidator(_object)] = None
    pixel_ratio: Annotated[float | None, BeforeValidator(_ratio)] = None
    theme: Annotated[str | None, cut_to(20)] = None
    errors: Annotated[list[ClientError], BeforeValidator(_newest)] = Field(default_factory=list)

    def stored(self) -> dict[str, Any]:
        """The JSON kept in `feedback.context`: the parts that were sent."""
        data = self.model_dump(exclude_none=True)
        if not data.get("errors"):
            data.pop("errors", None)
        if data.get("viewport") == {}:
            data.pop("viewport")
        return data


# --- screenshots ----------------------------------------------------------------------------


class ScreenshotError(ValueError):
    """The screenshot is not a base64 PNG."""


class ScreenshotTooLarge(ValueError):
    """The screenshot is over MAX_SCREENSHOT_BYTES."""


def decode_screenshot(data: str) -> bytes:
    """The PNG bytes of a base64 screenshot (a `data:image/png;base64,` URL works too)."""
    payload = data.strip()
    if payload.startswith("data:"):
        header, _, payload = payload.partition(",")
        if header != "data:image/png;base64":
            raise ScreenshotError("the screenshot must be a PNG")
    if len(payload) > (MAX_SCREENSHOT_BYTES + 2) // 3 * 4:
        raise ScreenshotTooLarge(f"the screenshot is over {MAX_SCREENSHOT_BYTES // 1024 // 1024} MB")
    try:
        png = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        raise ScreenshotError("the screenshot is not valid base64") from None
    if len(png) > MAX_SCREENSHOT_BYTES:
        raise ScreenshotTooLarge(f"the screenshot is over {MAX_SCREENSHOT_BYTES // 1024 // 1024} MB")
    if not png.startswith(PNG_MAGIC):
        raise ScreenshotError("the screenshot must be a PNG")
    return png


def store_screenshot(db: Session, store: BlobStore, png: bytes) -> str:
    """Store a screenshot as a blob (deduplicated like run files); returns its sha256. Flushes. The caller
    scanned the bytes for secrets, so the blob counts as scanned."""
    sha256 = hashlib.sha256(png).hexdigest()
    db.execute(
        insert(Blob)
        .values(sha256=sha256, size=len(png), content_type="image/png")
        .on_conflict_do_nothing(index_elements=["sha256"])
    )
    blob = db.get(Blob, sha256, populate_existing=True)
    assert blob is not None
    if blob.storage_key is None:  # new, or announced by an upload that never sent it
        key = blob_key(sha256)
        store.put_bytes(key, png)
        blob.storage_key, blob.size = key, len(png)
    if blob.scanned_at is None:
        blob.scanned_at = utcnow()
    db.flush()
    return sha256


# --- the reporter's reports -----------------------------------------------------------------


def own_reports(caller: Caller) -> list[ColumnElement[bool]]:
    """Where-clauses of the caller's own reports: all of them, or with a token bound to a project only those
    sent from that project (a bound token sees nothing of its user's other projects)."""
    clauses = [Feedback.user_id == caller.user.id]
    if caller.token_project_id is not None:
        clauses.append(Feedback.project_id == caller.token_project_id)
    return clauses


# --- GitHub issues --------------------------------------------------------------------------

IssueCreator = Callable[[Session, Settings, str, str, str, Sequence[str]], "str | None"]
"""`create_issue(db, settings, repo_full_name, title, body, labels) -> issue URL`, or None when GitHub did not
create it: spec 02's `cosmos.github_app.issues.create_issue` as it is."""

IssueCheck = Callable[[Session, Settings, str], bool]
"""`(db, settings, repo_full_name) -> bool`: whether issues can be opened on the repo now, that is the GitHub
App is configured and installed there. It may raise when GitHub does not answer."""

_issue_creator: IssueCreator | None = None
_issue_check: IssueCheck | None = None


def set_issue_creator(creator: IssueCreator | None, available: IssueCheck | None = None) -> None:
    """Install the function that opens GitHub issues (the GitHub App's) and the check that it can, or None to
    turn forwarding off. Without a check an installed creator is taken to be able to."""
    global _issue_creator, _issue_check
    _issue_creator = creator
    _issue_check = available if creator is not None else None


def issue_creator_installed() -> bool:
    """Whether a function that opens GitHub issues is installed (`set_issue_creator`)."""
    return _issue_creator is not None


def forwarding_configured(settings: Settings) -> bool:
    """FEEDBACK_REPO is set and an issue creator is installed. Asks nobody: `forwarding_available` asks the
    creator's check too."""
    return bool(settings.feedback_repo) and _issue_creator is not None


def forwarding_available(db: Session, settings: Settings) -> bool:
    """Whether reports can become issues now: forwarding is configured and the check says the App can open
    issues on FEEDBACK_REPO. A check that raises (GitHub did not answer) counts as yes, so the attempt is made,
    ends `failed` and can be retried."""
    if not forwarding_configured(settings):
        return False
    if _issue_check is None:
        return True
    try:
        return bool(_issue_check(db, settings, settings.feedback_repo))
    except Exception as exc:  # noqa: BLE001 - the check asks GitHub: down, rate-limited
        repo = settings.feedback_repo
        log.warning("could not check whether issues can be opened on %s: %s", repo, type(exc).__name__)
        return True


ForwardOutcome = Literal["created", "exists", "not_configured", "failed"]


@dataclass(frozen=True)
class Forwarded:
    outcome: ForwardOutcome
    url: str | None = None


def forward(db: Session, settings: Settings, report: Feedback) -> Forwarded:
    """Open a GitHub issue for the report on FEEDBACK_REPO and remember its URL (flushes). The report's row
    stays locked until the caller's transaction ends, so a second forward of it (another site admin, or the
    automatic one) waits and then finds the issue instead of opening another."""
    db.scalar(
        select(Feedback)
        .where(Feedback.id == report.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if report.github_issue_url:
        return Forwarded("exists", report.github_issue_url)
    creator = _issue_creator
    if creator is None or not forwarding_available(db, settings):
        return Forwarded("not_configured")
    title, body = issue_title(report), issue_body(settings, report, projects=slug_sharing(db))
    try:
        url = creator(db, settings, settings.feedback_repo, title, body, issue_labels(report))
    except Exception as exc:  # noqa: BLE001 - the creator talks to GitHub: down, rate-limited, no App
        log.warning("feedback %s: the GitHub issue was not created: %s", report.id, type(exc).__name__)
        return Forwarded("failed")
    if not url:
        return Forwarded("failed")
    report.github_issue_url = url
    report.updated_at = utcnow()
    db.flush()
    return Forwarded("created", url)


def issue_labels(report: Feedback) -> list[str]:
    return [ISSUE_LABEL, report.kind]


def issue_title(report: Feedback) -> str:
    """The first line of the report, at most ISSUE_TITLE_CHARS characters."""
    first = next((line.strip() for line in report.body.splitlines() if line.strip()), "")
    if not first:
        return f"{report.kind.capitalize()} report"
    return first if len(first) <= ISSUE_TITLE_CHARS else first[: ISSUE_TITLE_CHARS - 1].rstrip() + "…"


def shares_slug(project: Project) -> bool:
    """Whether issues made from feedback may name the project (`settings.feedback_share_slug`)."""
    return project_settings(project).feedback_share_slug


def slug_sharing(db: Session) -> dict[str, bool]:
    """Every project's slug, deleted projects' too, and whether issues may name it."""
    return {project.slug: shares_slug(project) for project in db.scalars(select(Project))}


SHOWN_QUERY_KEYS = frozenset(
    {
        "tab", "kind", "branch", "a", "b", "status", "outcome", "op", "actor", "off_seat",
        "include_replayed", "pinned", "has_rejected", "adapter", "limit", "offset",
    }
)  # fmt: skip
"""Query parameters whose values an issue shows: view switches, never names or search text (the others
appear as `key=…`)."""

PROJECT_AT = re.compile(r"(/api/projects/|/p/|[?&]project=)([\w.~%-]+)")
"""Where a path or a query names a project, whatever the name: the error ring buffer outlives page changes,
so a report's errors can come from any project's pages, even one that no longer exists."""


def issue_body(settings: Settings, report: Feedback, *, projects: Mapping[str, bool] | None = None) -> str:
    """The issue text: the report, a "Context" table of its technical details, its errors, and a link to it in
    cosmos. `projects` is `slug_sharing`. A slug is in it only when its project shares it: any other is
    `<project>` where a path or query names a project (`PROJECT_AT`), and the slugs of the projects that do
    not share it (the context's project among them) are `<project>` wherever they appear."""
    context = report.context if isinstance(report.context, dict) else {}
    own = report.project if report.project is not None and shares_slug(report.project) else None
    projects = {**(projects or {}), **({own.slug: True} if own else {})}
    shared = {slug for slug, shares in projects.items() if shares}
    hidden = {slug for slug in (*projects, context.get("project")) if slug and slug not in shared}
    redact = _redactor({str(slug) for slug in hidden}, shared)

    rows: list[tuple[str, str]] = [("Kind", report.kind)]
    if path := context.get("path"):
        rows.append(("Page", _code(redact(_page(str(path), context.get("query"), context.get("hash"))))))
    if own:
        rows.append(("Project", _code(own.slug)))
    for key, label in (("app_version", "App version"), ("server_version", "Server version")):
        if value := context.get(key):
            rows.append((label, _code(str(value))))
    if agent := context.get("user_agent"):
        rows.append(("Browser", _code(str(agent))))
    if screen := _screen(context):
        rows.append(("Screen", _code(screen)))

    lines = [_defuse(report.body.strip()), "", "### Context", "", "| | |", "| --- | --- |"]
    lines += [f"| {label} | {value} |" for label, value in rows]
    errors = [e for e in context.get("errors") or [] if isinstance(e, dict)]
    if errors:
        lines += ["", "#### Errors", ""]
        lines += [f"- {_error_line(error, redact)}" for error in errors]
    lines += [
        "",
        "---",
        f"Sent from cosmos: [feedback #{report.id}]({settings.public_url}/admin/feedback/{report.id})",
    ]
    return "\n".join(lines) + "\n"


def _redactor(hidden: set[str], shared: set[str]) -> Callable[[str], str]:
    """`<project>` for each project a path or query names but those in `shared`, then for the `hidden` slugs
    wherever they stand alone (not as part of a longer name, nor the `<project>` already put in)."""
    words = "|".join(re.escape(slug) for slug in sorted(hidden, key=len, reverse=True))
    pattern = re.compile(rf"(?<![\w<-])(?:{words})(?![\w>-])") if words else None

    def redact(text: str) -> str:
        text = PROJECT_AT.sub(lambda m: m[0] if m[2] in shared else m[1] + "<project>", text)
        return pattern.sub("<project>", text) if pattern else text

    return redact


def _page(path: str, query: Any, anchor: Any) -> str:
    """The page's path, its query reduced to what SHOWN_QUERY_KEYS shows, and its message anchor."""
    params = parse_qsl(str(query or "").lstrip("?"), keep_blank_values=True)
    shown = [f"{key}={value}" if key in SHOWN_QUERY_KEYS else f"{key}=…" for key, value in params]
    return path + ("?" + "&".join(shown) if shown else "") + (anchor if isinstance(anchor, str) else "")


def _screen(context: dict[str, Any]) -> str | None:
    viewport = context.get("viewport") if isinstance(context.get("viewport"), dict) else {}
    parts = []
    if viewport.get("width") and viewport.get("height"):
        size = f"{viewport['width']}×{viewport['height']}"
        if ratio := context.get("pixel_ratio"):
            size += f" @{ratio:g}x"
        parts.append(size)
    if theme := context.get("theme"):
        parts.append(f"{theme} theme")
    return ", ".join(parts) if parts else None


def _error_line(error: dict[str, Any], redact: Callable[[str], str]) -> str:
    kind = error.get("kind")
    if kind == "api":
        path = urlsplit(str(error.get("path") or "")).path  # no query: it can hold search text
        status = error.get("status")
        call = f"{error.get('method') or ''} {path} → {status if status else 'no answer'}".strip()
        return f"api: {_code(redact(call))}"
    label = kind if kind in ("error", "rejection") else "error"  # the kind is the browser's text too
    line = f"{label}: {_code(redact(str(error.get('message') or '')))}"
    if frame := error.get("frame"):
        line += f" at {_code(redact(str(frame)))}"
    return line


def _code(text: str) -> str:
    """Inline code for a table cell or list item: one line, no backticks or pipes that end it early. Inside
    it GitHub neither links nor mentions anyone, so it holds every value the browser sent."""
    return "`" + _cell(text.replace("`", "'")) + "`"


def _cell(text: str) -> str:
    return re.sub(r"\s+", " ", text).replace("|", "\\|").strip()


def _defuse(text: str) -> str:
    """The reporter's text without GitHub @-mentions (a zero-width space after `@`): a report must not ping
    people on GitHub."""
    return re.sub(r"@(?=[A-Za-z0-9])", "@\u200b", text)


# --- status changes -------------------------------------------------------------------------

StatusNotifier = Callable[[Session, Feedback, str], None]
"""`(db, report, old_status)`: tells the reporter their report's status changed; runs in the request's
transaction."""

_status_notifier: StatusNotifier | None = None


def set_status_notifier(notifier: StatusNotifier | None) -> None:
    """Install the function that notifies reporters (spec 08's bell), or None."""
    global _status_notifier
    _status_notifier = notifier


def notify_status_change(db: Session, report: Feedback, old_status: str, actor_id: int | None = None) -> None:
    """The report's status changed: show it as updated to its reporter and notify them, unless the reporter
    is the site admin who changed it."""
    if actor_id is not None and actor_id == report.user_id:
        return
    report.reporter_unread = True
    if _status_notifier is not None:
        _status_notifier(db, report, old_status)
