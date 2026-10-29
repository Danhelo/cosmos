"""Notifications (docs/specs/08-researcher-ux.md "Notifications"): the bell, `/inbox`, emails and project
chat webhooks.

Every source records its notification through `notify`, which applies the user's preferences
(`notification_prefs`, else `DEFAULT_PREFS`). The sources wired here:

- `comment_posted`: a mention of you (`@login` in a comment) and a reply in a thread you wrote in (a comment
  on a target you commented on before), for people who can open the comment's project;
- `run_finished`: a run you uploaded is ready or failed (kind `run_ready`, `payload.status`), and the
  project's chat webhook (`settings.notify_webhook_url`);
- a highlight of yours confirmed by someone else (`cosmos.highlights.confirm_highlight`);
- new hits of a saved search with `notify` (`cosmos.api.saved_searches.check_run`).

Run health regressions (docs/specs/06-health.md) and feedback status changes (docs/specs/07-feedback.md)
call `notify` with kinds `regression` and `feedback_status`; `post_webhook` sends a regression to the
project's chat.

Emails (`send_due_mail`, run by the worker every minute when COSMOS_SMTP_URL and COSMOS_MAIL_FROM are set)
are plain text with links: mentions go out within a minute, batched per user, everything else in one digest
a day. They never carry transcript text; the only quoted text is the comment that mentions you.
"""

from __future__ import annotations

import ipaddress
import logging
import re
import socket
from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from cosmos import mail
from cosmos.auth import utcnow
from cosmos.config import Settings
from cosmos.links import message_path, run_path, sample_path
from cosmos.models import (
    NOTIFICATION_CHANNELS,
    NOTIFICATION_KINDS,
    Comment,
    Message,
    Notification,
    NotificationPref,
    Project,
    Run,
    Sample,
    User,
)
from cosmos.projects import project_roles, project_settings

log = logging.getLogger(__name__)

DEFAULT_PREFS: dict[tuple[str, str], bool] = {
    **{(kind, "web"): True for kind in NOTIFICATION_KINDS},
    ("mention", "email"): True,
    ("reply", "email"): True,
    ("run_ready", "email"): False,
    ("regression", "email"): True,
    ("feedback_status", "email"): True,
    ("highlight_confirmed", "email"): False,
    ("saved_search", "email"): True,
}
"""Every kind shows in the bell; emails for what someone asked of you or what went wrong, not for routine
news (your runs, confirmed highlights)."""
IMMEDIATE = frozenset({"mention"})
"""Emailed within a minute; the other kinds wait for the daily digest."""
IMMEDIATE_WINDOW = timedelta(hours=1)
"""A mention older than this when the worker gets to it goes in the digest instead."""
DIGEST_WINDOW = timedelta(days=7)
"""How far back emails reach: a worker that was down, or emails just turned on, do not mail old news."""
MENTION = re.compile(r"(?<![A-Za-z0-9_@./+-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![A-Za-z0-9-])")
"""`@login` in a comment (GitHub logins), not inside an email address or a path."""
MAX_BODY = 2000
EXCERPT = 280
ZWSP = chr(0x200B)
"""Put after `@` in chat messages, so a run name cannot ping anyone."""
WEBHOOK_TIMEOUT = 10


# --- preferences ----------------------------------------------------------------------------


def preferences(db: Session, user_id: int) -> dict[tuple[str, str], bool]:
    """The user's choice for every (kind, channel): their own rows over `DEFAULT_PREFS`."""
    prefs = dict(DEFAULT_PREFS)
    rows = db.execute(
        select(NotificationPref.kind, NotificationPref.channel, NotificationPref.enabled).where(
            NotificationPref.user_id == user_id
        )
    )
    prefs.update({(kind, channel): enabled for kind, channel, enabled in rows})
    return prefs


def web_kinds(db: Session, user_id: int) -> list[str]:
    """The kinds the user wants in the bell and the inbox."""
    prefs = preferences(db, user_id)
    return [kind for kind in NOTIFICATION_KINDS if prefs[(kind, "web")]]


def prefs_json(db: Session, settings: Settings, user: User) -> dict[str, Any]:
    prefs = preferences(db, user.id)
    return {
        "email": user.email,
        "email_available": settings.mail_enabled,
        "items": [
            {"kind": kind, **{channel: prefs[(kind, channel)] for channel in NOTIFICATION_CHANNELS}}
            for kind in NOTIFICATION_KINDS
        ],
    }


def set_preference(db: Session, user_id: int, kind: str, channel: str, enabled: bool) -> None:
    row = db.get(NotificationPref, (user_id, kind, channel))
    if row is None:
        db.add(NotificationPref(user_id=user_id, kind=kind, channel=channel, enabled=enabled))
    else:
        row.enabled = enabled


# --- recording ------------------------------------------------------------------------------


def notify(
    db: Session,
    user_id: int,
    project_id: int | None,
    kind: str,
    payload: dict[str, Any],
    url: str,
) -> Notification | None:
    """Record a notification for the user (flushed; the caller commits). `url` is a path in the web app.

    None when the user turned the kind off for both the web and email. The caller makes sure the user may
    see what the payload says (they can open `project_id`); listing filters by project access again.
    """
    if kind not in NOTIFICATION_KINDS:
        raise ValueError(f"unknown notification kind {kind!r}")
    prefs = preferences(db, user_id)
    if not any(prefs[(kind, channel)] for channel in NOTIFICATION_CHANNELS):
        return None
    row = Notification(user_id=user_id, project_id=project_id, kind=kind, payload=payload, url=url)
    db.add(row)
    db.flush()
    return row


def can_open(db: Session, settings: Settings, user: User, project_id: int) -> bool:
    """Whether the user may open the project now (what every notification about it requires)."""
    return not user.disabled and project_id in project_roles(db, settings, user)


def notification_json(row: Notification, project: str | None) -> dict[str, Any]:
    return {
        "id": row.id,
        "kind": row.kind,
        "project": project,
        "payload": row.payload,
        "url": row.url,
        "created_at": row.created_at,
        "read_at": row.read_at,
    }


# --- comments: mentions and replies ---------------------------------------------------------


def mentioned_logins(body: str) -> list[str]:
    """The `@login`s a comment names, lower-cased, first mention first."""
    seen: dict[str, None] = {}
    for match in MENTION.finditer(body):
        seen.setdefault(match.group(1).lower(), None)
    return list(seen)


def _cut(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _excerpt(text: str, limit: int) -> str:
    """One line of the text, cut at `limit` characters."""
    return _cut(" ".join(text.split()), limit)


def run_label(name: str | None, slug: str) -> str:
    """`run <name>` (`run release check`), without saying "run" twice for a default name (`run k7q2m4xa`)."""
    name = name or slug
    return name if name.lower().startswith("run ") else f"run {name}"


def comment_place(db: Session, comment: Comment, run: Run) -> tuple[str, str]:
    """(where, path): a short description of what the comment is on, and the page that shows it."""
    if comment.target_type == "run":
        return run_label(run.name, run.slug), run_path(run.slug)
    parts = comment.target_id.split(":")
    sample = db.get(Sample, int(parts[0]))
    if sample is None:
        return run_label(run.name, run.slug), run_path(run.slug)
    cell = f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}"
    if comment.target_type == "sample":
        return cell, sample_path(sample.id)
    branch = parts[1]
    if comment.target_type == "branch":
        return f"{cell} · {branch}", sample_path(sample.id, branch)
    seq = int(parts[2])
    found = db.execute(
        select(Message.kind, Message.agent).where(
            Message.sample_fk == sample.id, Message.branch_key == branch, Message.seq == seq
        )
    ).first()
    kind, agent = found if found else ("chat", None)
    return f"{cell} · {branch} #{seq}", message_path(sample.id, branch, kind, seq, agent)


def comment_posted(db: Session, settings: Settings, comment: Comment, run: Run) -> list[Notification]:
    """Notify the people a new comment mentions, then everyone else who wrote in its thread (the comments on
    the same target) that someone replied. Only people who can open the project hear of it, and never the
    author. Flushes; the caller commits."""
    author = comment.author
    if author is None:
        return []
    where, path = comment_place(db, comment, run)
    base = {
        "comment_id": comment.id,
        "author": author.login,
        "target_type": comment.target_type,
        "target_id": comment.target_id,
        "run_slug": run.slug,
        "run_name": run.name or None,
        "where": where,
    }
    done = {author.id}
    created: list[Notification] = []
    logins = mentioned_logins(comment.body)
    if logins:
        users = db.scalars(select(User).where(func.lower(User.login).in_(logins))).all()
        for user in sorted(users, key=lambda u: logins.index(u.login.lower())):
            if user.id in done or not can_open(db, settings, user, comment.project_id):
                continue
            done.add(user.id)
            payload = {**base, "body": _cut(comment.body, MAX_BODY)}
            if row := notify(db, user.id, comment.project_id, "mention", payload, path):
                created.append(row)
    earlier = db.scalars(
        select(User)
        .join(Comment, Comment.author_id == User.id)
        .where(
            Comment.project_id == comment.project_id,
            Comment.target_type == comment.target_type,
            Comment.target_id == comment.target_id,
            Comment.deleted_at.is_(None),
            Comment.id != comment.id,
        )
        .distinct()
    ).all()
    for user in sorted(earlier, key=lambda u: u.id):
        if user.id in done or not can_open(db, settings, user, comment.project_id):
            continue
        done.add(user.id)
        payload = {**base, "excerpt": _excerpt(comment.body, EXCERPT)}
        if row := notify(db, user.id, comment.project_id, "reply", payload, path):
            created.append(row)
    return created


# --- runs -----------------------------------------------------------------------------------


def run_finished(db: Session, settings: Settings, run: Run) -> Notification | None:
    """A run became ready or failed for the first time (not a reindex): tell its uploader, and the project's
    chat webhook. Flushes; the caller commits."""
    lines = (run.error or "").strip().splitlines()
    payload = {
        "run_slug": run.slug,
        "run_name": run.name or None,
        "status": run.status,
        "samples": (run.summary or {}).get("samples", 0),
        "error": lines[0][:300] if lines else None,
    }
    row = None
    uploader = db.get(User, run.uploader_id) if run.uploader_id is not None else None
    if uploader is not None and can_open(db, settings, uploader, run.project_id):
        row = notify(db, uploader.id, run.project_id, "run_ready", payload, run_path(run.slug))
    project = db.get(Project, run.project_id)
    if project is not None:
        post_webhook(project, run_webhook_text(settings, run))
    return row


def run_webhook_text(settings: Settings, run: Run, health: str | None = None) -> str:
    """The chat message for a finished run: its name, its health when known, and its link."""
    label = _plain(run_label(run.name, run.slug))
    if run.status == "failed":
        state = "failed"
    else:
        samples = (run.summary or {}).get("samples", 0)
        state = f"is ready ({samples} sample{'' if samples == 1 else 's'}" + (
            f", {health})" if health else ")"
        )
    return f"cosmos: {label} {state}: {settings.run_url(run.slug)}"


def _plain(text: str) -> str:
    """User text for a chat webhook: no `<...>` mentions or links, no Discord pings."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("@", "@" + ZWSP)


def _addresses(host: str) -> list[str]:
    return [info[4][0] for info in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)]


def public_host(host: str) -> bool:
    """Whether every address `host` resolves to is on the public internet (a webhook may not reach the
    server's own network)."""
    try:
        addresses = _addresses(host)
    except OSError:
        return False
    return bool(addresses) and all(ipaddress.ip_address(a.split("%")[0]).is_global for a in addresses)


def webhook_body(url: str, text: str) -> dict[str, str]:
    """Discord reads `content`, Slack (and Slack-compatible chats) `text`."""
    host = (urlsplit(url).hostname or "").lower()
    if host in ("discord.com", "discordapp.com") or host.endswith((".discord.com", ".discordapp.com")):
        return {"content": text}
    return {"text": text}


def post_webhook(project: Project, text: str) -> bool:
    """POST `text` to the project's chat webhook, if it has one; best effort. Returns whether it was sent."""
    url = project_settings(project).notify_webhook_url
    if not url:
        return False
    host = urlsplit(url).hostname or ""
    if urlsplit(url).scheme != "https" or not public_host(host):
        log.warning("project %s: notify webhook skipped, its host is not a public https server", project.slug)
        return False
    try:
        response = httpx.post(
            url, json=webhook_body(url, text), timeout=WEBHOOK_TIMEOUT, follow_redirects=False
        )
    except httpx.HTTPError as exc:
        log.warning("project %s: notify webhook failed: %s", project.slug, type(exc).__name__)
        return False
    if response.status_code >= 300:
        log.warning("project %s: notify webhook answered %d", project.slug, response.status_code)
        return False
    return True


# --- email ----------------------------------------------------------------------------------


def digest_cutoff(settings: Settings, now: datetime) -> datetime:
    """The latest digest time at or before `now`: today at MAIL_DIGEST_HOUR (UTC), else yesterday's."""
    today = now.replace(hour=settings.mail_digest_hour, minute=0, second=0, microsecond=0)
    return today if today <= now else today - timedelta(days=1)


def text_line(row: Notification) -> str:
    """One line saying what happened, for emails (no transcript text)."""
    p = row.payload or {}
    where = p.get("where") or ""
    run = run_label(p.get("run_name"), p.get("run_slug") or "")
    match row.kind:
        case "mention":
            return f"@{p.get('author')} mentioned you on {where}"
        case "reply":
            return f"@{p.get('author')} replied in a thread you wrote in, on {where}"
        case "run_ready":
            return f"Your {run} failed" if p.get("status") == "failed" else f"Your {run} is ready"
        case "highlight_confirmed":
            return f"@{p.get('confirmed_by')} confirmed your highlight on {where}"
        case "saved_search":
            hits = p.get("hits", 0)
            return (
                f"Your saved search “{p.get('name')}” has {hits} new hit{'' if hits == 1 else 's'} in {run}"
            )
        case "regression":
            return f"{run[:1].upper()}{run[1:]} has a regression" + (
                f": {p['summary']}" if p.get("summary") else ""
            )
        case "feedback_status":
            return f"Your feedback is now {p.get('status', 'updated')}" + (
                f": {p['title']}" if p.get("title") else ""
            )
    return row.kind


def _email_body(settings: Settings, rows: list[Notification], intro: str) -> str:
    lines = [intro, ""]
    for row in rows:
        lines.append(f"- {text_line(row)}")
        if row.kind == "mention" and (row.payload or {}).get("body"):
            lines.extend(
                f"    > {line}" if line else "    >" for line in str(row.payload["body"]).splitlines()
            )
        lines.append(f"  {settings.public_url}{row.url}")
    lines += [
        "",
        f"All your notifications: {settings.public_url}/inbox",
        f"Choose what cosmos emails you: {settings.public_url}/settings/notifications",
    ]
    return "\n".join(lines) + "\n"


def _subject(rows: list[Notification], digest: bool) -> str:
    if digest:
        return f"cosmos: your daily digest ({len(rows)})"
    if len(rows) == 1:
        return f"cosmos: {text_line(rows[0])}"
    return f"cosmos: {len(rows)} new mentions"


def send_due_mail(db: Session, settings: Settings, now: datetime | None = None) -> int:
    """Email what is due and mark it emailed: each user's unread mentions (one email per user per pass), and
    once a day after MAIL_DIGEST_HOUR the digest of their other unread notifications from before it. Only
    kinds the user wants by email, only projects they can still open, only users with an address. Returns
    the number of emails sent; a failed send leaves its notifications for the next pass."""
    if not settings.mail_enabled:
        return 0
    now = now or utcnow()
    cutoff = digest_cutoff(settings, now)
    rows = db.scalars(
        select(Notification)
        .join(User, User.id == Notification.user_id)
        .where(
            Notification.emailed_at.is_(None),
            Notification.read_at.is_(None),
            Notification.created_at >= now - DIGEST_WINDOW,
            User.email.is_not(None),
            User.disabled.is_(False),
        )
        .order_by(Notification.user_id, Notification.created_at, Notification.id)
        .with_for_update(of=Notification, skip_locked=True)
    ).all()
    by_user: dict[int, list[Notification]] = defaultdict(list)
    for row in rows:
        by_user[row.user_id].append(row)
    sent = 0
    for user_id, pending in by_user.items():
        user = db.get(User, user_id)
        if user is None or not user.email:
            continue
        prefs = preferences(db, user_id)
        opened = project_roles(db, settings, user)
        wanted = [
            r
            for r in pending
            if prefs[(r.kind, "email")] and (r.project_id is None or r.project_id in opened)
        ]
        now_due = [r for r in wanted if r.kind in IMMEDIATE and r.created_at >= now - IMMEDIATE_WINDOW]
        # a mention the worker missed (it was down for longer than IMMEDIATE_WINDOW) waits for the digest
        digest = [r for r in wanted if r not in now_due and r.created_at < cutoff]
        for batch, is_digest in ((now_due, False), (digest, True)):
            if batch and _mail(settings, user, batch, is_digest):
                for row in batch:
                    row.emailed_at = now
                sent += 1
    db.commit()
    return sent


def _mail(settings: Settings, user: User, rows: list[Notification], digest: bool) -> bool:
    intro = (
        f"Hello {user.login}, here is what happened on cosmos since yesterday's digest:"
        if digest
        else f"Hello {user.login},"
    )
    message = mail.message(
        settings, user.email or "", _subject(rows, digest), _email_body(settings, rows, intro)
    )
    try:
        mail.send(settings, [message])
    except mail.MailError as exc:
        log.warning("notification email to user %s not sent: %s", user.login, exc)
        return False
    return True


def unread_count(db: Session, user_id: int, kinds: Iterable[str], visible: Any) -> int:
    """Unread notifications of `kinds` the `visible` clause lets the user see."""
    return db.scalar(
        select(func.count(Notification.id)).where(
            Notification.user_id == user_id,
            Notification.read_at.is_(None),
            Notification.kind.in_(list(kinds)),
            visible,
        )
    )
