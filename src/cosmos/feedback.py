"""Feedback from the feedback button (docs/specs/07-feedback.md): the page context a report carries, the
GitHub issue a site admin makes from it, and the two seams other specs plug into.

- GitHub issues: `forward(db, settings, report)` opens one on COSMOS_FEEDBACK_REPO through the function
  installed with `set_issue_creator`: the GitHub App's `create_issue(db, repo_full_name, title, body)` of
  docs/specs/02-github-app.md, which can write issues where the App is installed. Without that function or
  without FEEDBACK_REPO forwarding is off: `forward` answers `not_configured`, and the admin's "Create
  GitHub issue" button is hidden.
- Status changes: `notify_status_change(db, report, old_status)` marks the report updated for its reporter
  (counted in `/api/me` and shown on "My feedback") and calls the function installed with
  `set_status_notifier` (the notifications of docs/specs/08-researcher-ux.md), if any.

An issue may be readable by people outside the project, so it carries the reporter's text and the technical
part of the context only: never transcript or comment text, run names or the screenshot, and the project's
slug only when the project allows it (`settings.feedback_share_slug`). The context holds ids, not names,
and nothing here looks a name up.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import inspect
import logging
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Annotated, Any, Literal
from urllib.parse import parse_qsl, urlsplit

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from cosmos.config import Settings
from cosmos.models import Blob, Feedback
from cosmos.projects import project_settings, utcnow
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


def _message_hash(value: Any) -> str | None:
    """Only a message permalink (`#msg-N`) is kept of the page's hash."""
    return value if isinstance(value, str) and re.fullmatch(r"#msg-\d{1,9}", value) else None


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

    path: Annotated[str | None, cut_to(500)] = None
    query: Annotated[str | None, cut_to(2000)] = None
    hash: Annotated[str | None, BeforeValidator(_message_hash)] = None
    project: Annotated[str | None, cut_to(100)] = None
    run: Annotated[str | None, cut_to(64)] = None
    sample: Whole = None
    branch: Annotated[str | None, cut_to(200)] = None
    message: Whole = None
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


# --- GitHub issues --------------------------------------------------------------------------

IssueCreator = Callable[..., "str | None"]
"""`create_issue(db, repo_full_name, title, body) -> issue URL`, or None when GitHub did not create it (spec
02's). One that also takes a `labels` keyword is given the issue's labels: `feedback` and the kind."""

_Opener = Callable[[Session, str, str, str, Sequence[str]], "str | None"]

_issue_creator: _Opener | None = None


def set_issue_creator(creator: IssueCreator | None) -> None:
    """Install the function that opens GitHub issues (the GitHub App's), or None to turn forwarding off."""
    global _issue_creator
    if creator is None:
        _issue_creator = None
        return
    labelled = _takes_labels(creator)

    def opener(db: Session, repo: str, title: str, body: str, labels: Sequence[str]) -> str | None:
        if labelled:
            return creator(db, repo, title, body, labels=list(labels))
        return creator(db, repo, title, body)

    _issue_creator = opener


def _takes_labels(fn: Callable[..., Any]) -> bool:
    try:
        params = inspect.signature(fn).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(p.name == "labels" or p.kind is inspect.Parameter.VAR_KEYWORD for p in params)


def issue_creator(settings: Settings) -> _Opener | None:
    """The function that opens issues on FEEDBACK_REPO, or None while forwarding is off."""
    return _issue_creator if settings.feedback_repo else None


ForwardOutcome = Literal["created", "exists", "not_configured", "failed"]


@dataclass(frozen=True)
class Forwarded:
    outcome: ForwardOutcome
    url: str | None = None


def forward(db: Session, settings: Settings, report: Feedback) -> Forwarded:
    """Open a GitHub issue for the report on FEEDBACK_REPO and remember its URL (flushes)."""
    if report.github_issue_url:
        return Forwarded("exists", report.github_issue_url)
    creator = issue_creator(settings)
    if creator is None:
        return Forwarded("not_configured")
    share = report.project is not None and project_settings(report.project).feedback_share_slug
    title, body = issue_title(report), issue_body(settings, report, share_project=share)
    try:
        url = creator(db, settings.feedback_repo, title, body, issue_labels(report))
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


SHOWN_QUERY_KEYS = frozenset(
    {
        "tab", "kind", "branch", "a", "b", "status", "outcome", "op", "actor", "off_seat",
        "include_replayed", "pinned", "has_rejected", "adapter", "limit", "offset",
    }
)  # fmt: skip
"""Query parameters whose values an issue shows: view switches, never names or search text (the others
appear as `key=…`)."""


def issue_body(settings: Settings, report: Feedback, *, share_project: bool) -> str:
    """The issue text: the report, a "Context" table of its technical details, its errors, and a link to it in
    cosmos. Everything that could name the project is redacted unless `share_project`."""
    context = report.context if isinstance(report.context, dict) else {}
    slugs = {s for s in (context.get("project"), report.project and report.project.slug) if s}
    redact = (lambda text: text) if share_project else _redactor(slugs)

    rows: list[tuple[str, str]] = [("Kind", report.kind)]
    if path := context.get("path"):
        page = _page(str(path), context.get("query"), context.get("hash"), share_project)
        rows.append(("Page", _code(redact(page))))
    if share_project and report.project is not None:
        rows.append(("Project", _code(report.project.slug)))
    for key, label in (("app_version", "App version"), ("server_version", "Server version")):
        if value := context.get(key):
            rows.append((label, _code(str(value))))
    if agent := context.get("user_agent"):
        rows.append(("Browser", _cell(str(agent))))
    if screen := _screen(context):
        rows.append(("Screen", screen))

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


def _redactor(slugs: set[str]) -> Callable[[str], str]:
    if not slugs:
        return lambda text: text
    words = "|".join(re.escape(slug) for slug in sorted(slugs, key=len, reverse=True))
    pattern = re.compile(rf"(?<![\w-])(?:{words})(?![\w-])")
    return lambda text: pattern.sub("<project>", text)


def _page(path: str, query: Any, anchor: Any, share_project: bool) -> str:
    """The page's path, its query reduced to what SHOWN_QUERY_KEYS shows, and its message anchor;
    `/p/<project>` unless shared."""
    if not share_project:
        path = re.sub(r"^/p/[^/?#]+", "/p/<project>", path)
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
    return _cell(", ".join(parts)) if parts else None


def _error_line(error: dict[str, Any], redact: Callable[[str], str]) -> str:
    kind = str(error.get("kind") or "error")
    if kind == "api":
        path = urlsplit(str(error.get("path") or "")).path  # no query: it can hold search text
        status = error.get("status")
        call = f"{error.get('method') or ''} {path} → {status if status else 'no answer'}".strip()
        return f"api: {_code(redact(call))}"
    line = f"{kind}: {_code(redact(str(error.get('message') or '')))}"
    if frame := error.get("frame"):
        line += f" at {_code(redact(str(frame)))}"
    return line


def _code(text: str) -> str:
    """Inline code for a table cell or list item: one line, no backticks or pipes that end it early."""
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
