"""Notifications (docs/specs/08-researcher-ux.md "Notifications"): the bell, `/inbox`, emails and project
chat webhooks.

Every source records its notification through `notify`, which applies the user's preferences
(`notification_prefs`, else `DEFAULT_PREFS`). The sources wired here:

- `agent_notifier`, installed as the notifier of `cosmos.agents.notify` by `create_app` and `run_worker`: a
  mention of you (`@login` in a comment, found by `cosmos.agents.mentions`, the one mention parser; by a
  person or an agent) and an agent's answer to a mention you wrote (a `reply` with `mention_id`);
- `comment_posted`: a reply in a thread you wrote in (a comment on a target you commented on before), for the
  people the comment's mentions did not tell already. Each person hears of a comment once, and only people
  who can open the comment's project hear of it;
- `run_finished`: a run you uploaded is ready or failed (kind `run_ready`, `payload.status`); a ready run
  whose comparison with its auto baseline (docs/specs/06-health.md) has `fail` or `notice` regressions
  (kind `regression`); and the project's chat webhook (`settings.notify_webhook_url`), with the run's health
  and its regressions;
- a highlight of yours confirmed by someone else (`cosmos.highlights.confirm_highlight`);
- new hits of a saved search with `notify` (`cosmos.api.saved_searches.check_run`);
- `feedback_status_changed`: a site admin changed the status of your feedback report (docs/specs/07-feedback.md;
  installed with `cosmos.feedback.set_status_notifier` by `create_app`).

CI bot users (`<owner>/<repo>[ci]`, docs/specs/02-github-app.md) and agents get no notifications, so no
emails either: an agent hears of a mention through its inbox (docs/specs/05-agents.md).

Emails (`send_due_mail`, run by the worker every minute when COSMOS_SMTP_URL and COSMOS_MAIL_FROM are set)
are plain text with links: mentions go out within a minute, batched per user, everything else in one digest
a day. They never carry transcript text; the only quoted text is the comment that mentions you.
"""

from __future__ import annotations

import logging
import re
import socket
import time
from collections.abc import Callable, Iterable
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import quote, urlsplit

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from cosmos import mail, threads
from cosmos.agents.notify import Notification as AgentNotification
from cosmos.auth import recheck_access, utcnow
from cosmos.config import Settings
from cosmos.github_app.installations import CI_LOGIN_SUFFIX
from cosmos.health import base_label, comparison
from cosmos.links import message_path, run_path, sample_path
from cosmos.models import (
    NOTIFICATION_CHANNELS,
    NOTIFICATION_KINDS,
    Ask,
    Comment,
    Commit,
    Feedback,
    Message,
    Notification,
    NotificationPref,
    Project,
    ProjectMember,
    Run,
    Sample,
    Study,
    User,
)
from cosmos.oauth import guarded_transport, is_public
from cosmos.projects import Caller, is_site_admin, load_caller, project_roles, project_settings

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
MAX_BODY = 2000
EXCERPT = 280
ZWSP = chr(0x200B)
"""Put after `@` in chat messages, so a run name cannot ping anyone."""
SAMPLE_ID = re.compile(r"[0-9]{1,9}")
SEQS = re.compile(r"([0-9]{1,9})(?:-([0-9]{1,9}))?")
"""A message's seq (`12`) or a range of them (`12-18`, spec 08 part 8.1) in a comment target."""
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

    None when the user turned the kind off for both the web and email, and for a CI bot user (nobody reads
    its notifications). The caller makes sure the user may see what the payload says (they can open
    `project_id`); listing filters by project access again.
    """
    if kind not in NOTIFICATION_KINDS:
        raise ValueError(f"unknown notification kind {kind!r}")
    user = db.get(User, user_id)
    if user is None or is_ci_user(user):
        return None
    prefs = preferences(db, user_id)
    if not any(prefs[(kind, channel)] for channel in NOTIFICATION_CHANNELS):
        return None
    row = Notification(user_id=user_id, project_id=project_id, kind=kind, payload=payload, url=url)
    db.add(row)
    db.flush()
    return row


def is_ci_user(user: User) -> bool:
    """A repository's CI bot user (`<owner>/<repo>[ci]`): it uploads runs, and never signs in to read."""
    return user.login.endswith(CI_LOGIN_SUFFIX)


def can_open(db: Session, settings: Settings, user: User, project_id: int) -> bool:
    """Whether the user may open the project now (what every notification about it requires)."""
    return not user.disabled and project_id in project_roles(db, settings, user)


TEXT_KEYS = ("body", "excerpt")
"""The payload keys that quote a comment: left out of a notification whose thread is veiled for its reader."""


def notification_json(row: Notification, project: str | None, *, held: bool = False) -> dict[str, Any]:
    """`Notification`; with `held` (`held_text`), without its comment's text, as one written veiled."""
    payload = {k: v for k, v in row.payload.items() if k not in TEXT_KEYS} if held else row.payload
    return {
        "id": row.id,
        "kind": row.kind,
        "project": project,
        "payload": payload,
        "url": row.url,
        "created_at": row.created_at,
        "read_at": row.read_at,
    }


# --- comments: mentions and replies ---------------------------------------------------------


def _cut(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _excerpt(text: str, limit: int) -> str:
    """One line of the text, cut at `limit` characters."""
    return _cut(" ".join(text.split()), limit)


def run_pr(run: Run) -> int | None:
    """The run's PR as its summary says it (`cosmos.api.shapes.run_summary`): a GitHub Actions upload's own
    PR, else its commit's, else the manifest's. Run notifications carry it (`payload.pr`), so the inbox can
    show it beside the run's name."""
    source = run.source or {}
    if source.get("via") == "ci":
        return source.get("pr") if isinstance(source.get("pr"), int) else None
    if run.commit is not None and run.commit.pr is not None:
        return run.commit.pr
    value = (run.manifest or {}).get("pr")
    try:
        return int(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


def run_label(name: str | None, slug: str) -> str:
    """`run <name>` (`run release check`), without saying "run" twice for a default name (`run k7q2m4xa`)."""
    name = name or slug
    return name if name.lower().startswith("run ") else f"run {name}"


def comment_place(db: Session, comment: Comment, run: Run | None) -> tuple[str, str]:
    """(where, path): a short description of what the comment is on, and the page that shows it. A target this
    does not know the shape of (a kind of comment added later) is described by what it can tell: its branch,
    its sample, its run, or its study."""
    if run is None:
        return study_place(db, comment)
    fallback = run_label(run.name, run.slug), run_path(run.slug)
    if comment.target_type == "run":
        return fallback
    parts = comment.target_id.split(":")
    sample = db.get(Sample, int(parts[0])) if SAMPLE_ID.fullmatch(parts[0]) else None
    if sample is None:
        return fallback
    cell = f"{sample.scenario} / {sample.condition} / epoch {sample.epoch}"
    if comment.target_type == "sample" or len(parts) < 2:
        return cell, sample_path(sample.id)
    branch = parts[1]
    if comment.target_type == "branch":
        return f"{cell} · {branch}", sample_path(sample.id, branch)
    seqs = SEQS.fullmatch(parts[2]) if len(parts) == 3 else None
    if comment.target_type not in ("message", "range") or seqs is None:
        return f"{cell} · {branch}", sample_path(sample.id, branch)
    low, high = sorted((int(seqs[1]), int(seqs[2] or seqs[1])))
    found = db.execute(
        select(Message.kind, Message.agent).where(
            Message.sample_fk == sample.id, Message.branch_key == branch, Message.seq == low
        )
    ).first()
    kind, agent = found if found else ("chat", None)
    label = f"#{low}" if low == high else f"#{low}–{high}"
    return f"{cell} · {branch} {label}", message_path(sample.id, branch, kind, low, agent, seq_to=high)


def study_place(db: Session, comment: Comment) -> tuple[str, str]:
    """(where, path) of a comment on a study or one of its claims (spec 15 §4.13)."""
    study = db.get(Study, comment.study_id) if comment.study_id is not None else None
    if study is None:
        return "a thread", "/"
    name, path = study.name or study.slug, f"/studies/{quote(study.slug, safe='')}"
    if comment.target_type == "claim":
        idx = comment.target_id.rpartition(":")[2]
        return f"claim {idx} of {name}", f"{path}?tab=claims#claim-{idx}"
    return f"study {name}", path


def veiled_for(db: Session, user_id: int, comment: Comment) -> bool:
    """Whether the comment's thread is veiled for the user now (spec 15 §4.12): its notifications then carry
    no text, only their title and place."""
    if comment.study_id is None:
        return False
    study = db.get(Study, comment.study_id)
    return threads.veiled(db, user_id, comment.target_type, comment.target_id, study)


def held_text(db: Session, caller: Caller, rows: Iterable[Notification]) -> set[int]:
    """The ids of those of `rows` (the caller's own) whose comment the caller may not read now (spec 15
    §4.12): it sits in a thread veiled for them, or in an ask held from them (`cosmos.asks.veiled`). They are
    sent without their text whatever was stored: a notification keeps the text it was written with, and blind
    review of a study can start after that."""
    from cosmos import asks

    about = {
        row.id: row.payload["comment_id"]
        for row in rows
        if row.kind in ("mention", "reply")
        and isinstance(row.payload, dict)
        and isinstance(row.payload.get("comment_id"), int)
        and any(key in row.payload for key in TEXT_KEYS)
    }
    if not about:
        return set()
    comments = db.execute(
        select(Comment.id, Comment.target_type, Comment.target_id, Comment.study_id, Comment.ask_id).where(
            Comment.id.in_(set(about.values())),
            (Comment.study_id.is_not(None)) | (Comment.target_type == "ask"),
        )
    ).all()
    veil = threads.Veil(db, threads.viewer_id(caller))
    hidden: set[int] = set()
    held_asks: dict[int, bool] = {}
    for comment_id, target_type, target_id, study_id, ask_id in comments:
        if target_type != "ask":
            if veil.hides(target_type, target_id, study_id):
                hidden.add(comment_id)
            continue
        if ask_id is not None and ask_id not in held_asks:
            ask = db.get(Ask, ask_id)
            held_asks[ask_id] = ask is not None and asks.veiled(db, caller, ask, veil)
        if ask_id is not None and held_asks[ask_id]:
            hidden.add(comment_id)
    return {row_id for row_id, comment_id in about.items() if comment_id in hidden}


def comment_payload(db: Session, comment: Comment, run: Run | None) -> tuple[dict[str, Any], str]:
    """(payload, path) of a notification about a comment: who wrote it (`author`, a login or an agent's
    handle, with `author_kind` user or agent), where it is and the page that shows it, which opens the
    thread. A comment on a study or a claim has no run (`run_slug`, `run_name` and `pr` null)."""
    if comment.target_type == "ask":  # a private question: the ask's page, which only its asker opens
        from cosmos import asks

        ask = db.get(Ask, comment.ask_id) if comment.ask_id is not None else None
        where, path = "a private question", asks.ask_path(ask) if ask is not None else "/"
    else:
        where, path = comment_place(db, comment, run)
        path = threads.with_thread(path, comment.target_type, comment.target_id)
    agent = comment.author_agent
    payload = {
        "comment_id": comment.id,
        "author": agent.handle if agent is not None else comment.author.login if comment.author else "cosmos",
        "author_kind": "agent" if agent is not None else "user",
        "target_type": comment.target_type,
        "target_id": comment.target_id,
        "run_slug": run.slug if run is not None else None,
        "run_name": (run.name or None) if run is not None else None,
        "pr": run_pr(run) if run is not None else None,
        "where": where,
    }
    return payload, path


def agent_notifier(settings: Settings) -> Callable[[Session, AgentNotification], None]:
    """The notifier `cosmos.agents.notify` hands people's notifications to: a person a comment mentions
    (`mention`, with the comment's text) and the person whose mention an agent answered (`agent_reply`,
    recorded as a `reply` with `mention_id`, so it follows the replies preference). Only people who can open
    the project are told (`notify` skips CI bot users and the kinds a person turned off)."""

    def record(db: Session, note: AgentNotification) -> None:
        comment = db.get(Comment, note.comment_id)
        user = db.get(User, note.user_id)
        run = db.get(Run, comment.run_id) if comment is not None and comment.run_id is not None else None
        if comment is None or user is None or not can_open(db, settings, user, note.project_id):
            return
        payload, path = comment_payload(db, comment, run)
        hidden = veiled_for(db, user.id, comment)
        if note.kind == "mention":
            text = {} if hidden else {"body": _cut(comment.body, MAX_BODY)}
            notify(db, user.id, note.project_id, "mention", {**payload, **text}, path)
            return
        if not hidden:
            payload["excerpt"] = _excerpt(comment.body, EXCERPT)
        payload["mention_id"] = note.extra.get("mention_id")
        notify(db, user.id, note.project_id, "reply", payload, path)

    return record


def comment_posted(
    db: Session, settings: Settings, comment: Comment, run: Run | None, *, told: Iterable[int] = ()
) -> list[Notification]:
    """Tell everyone who wrote in the new comment's thread (the comments on the same target) that someone
    replied, but its author and the people in `told` (those its mentions told already, and the person an
    agent's answer tells itself). Only people who can open the project hear of it. Flushes; the caller
    commits."""
    if comment.author is None and comment.author_agent is None:
        return []  # cosmos's own comment (auto-triage) mentions an agent only
    base, path = comment_payload(db, comment, run)
    done = {*told, *([comment.author_id] if comment.author_id is not None else [])}
    created: list[Notification] = []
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
        hidden = veiled_for(db, user.id, comment)
        payload = base if hidden else {**base, "excerpt": _excerpt(comment.body, EXCERPT)}
        if row := notify(db, user.id, comment.project_id, "reply", payload, path):
            created.append(row)
    return created


def comment_changed(db: Session, comment: Comment) -> None:
    """Keep a comment's old text out of the notifications about it: once it is deleted its mentions and
    replies go (so an email still to go is not sent), and after an edit they carry the new text. Flushes; the
    caller commits."""
    about = (
        Notification.project_id == comment.project_id,
        Notification.kind.in_(("mention", "reply")),
        Notification.payload["comment_id"].as_integer() == comment.id,
    )
    if comment.deleted_at is not None:
        db.execute(delete(Notification).where(*about).execution_options(synchronize_session=False))
        return
    for row in db.scalars(select(Notification).where(*about)):  # a veiled one was written without text
        if row.kind == "mention" and "body" in row.payload:
            row.payload = {**row.payload, "body": _cut(comment.body, MAX_BODY)}
        elif row.kind == "reply" and "excerpt" in row.payload:
            row.payload = {**row.payload, "excerpt": _excerpt(comment.body, EXCERPT)}
    db.flush()


# --- runs -----------------------------------------------------------------------------------


def run_finished(db: Session, settings: Settings, run: Run) -> Notification | None:
    """A run became ready or failed for the first time (not a reindex): tell its uploader, and the project's
    chat webhook. A ready run is also compared with its auto baseline (docs/specs/06-health.md): `fail` or
    `notice` regressions notify its uploader too (kind `regression`, linking the comparison), and the chat
    message names the run's health and the regressions. Comparing commits (the result is cached), so it runs
    before anything is recorded; the rest flushes and the caller commits. Returns the `run_ready`
    notification. A run of a deleted project is not announced (it disappeared with the project)."""
    project = db.get(Project, run.project_id)
    if project is None or project.deleted_at is not None:
        return None
    regressed = run_regressions(db, run) if run.status == "ready" else None
    lines = (run.error or "").strip().splitlines()
    payload = {
        "run_slug": run.slug,
        "run_name": run.name or None,
        "pr": run_pr(run),
        "status": run.status,
        "samples": (run.summary or {}).get("samples", 0),
        "error": lines[0][:300] if lines else None,
    }
    row = None
    uploader = db.get(User, run.uploader_id) if run.uploader_id is not None else None
    if uploader is not None and can_open(db, settings, uploader, run.project_id):
        row = notify(db, uploader.id, run.project_id, "run_ready", payload, run_path(run.slug))
    if regressed is not None:
        base, result = regressed
        for user in regression_recipients(db, settings, run):
            notify(
                db,
                user.id,
                run.project_id,
                "regression",
                {
                    "run_slug": run.slug,
                    "run_name": run.name or None,
                    "pr": run_pr(run),
                    "summary": regression_summary(base, result),
                    "conclusion": result.get("conclusion"),
                    "regressions": len(result.get("regressions") or []),
                    "base_slug": base.slug,
                },
                f"{run_path(run.slug)}/compare",
            )
    health = (run.health or {}).get("level") if run.status == "ready" else None
    if regressed is not None:
        health = "; ".join(filter(None, [health, regression_summary(*regressed)]))
    post_webhook(project, run_webhook_text(settings, run, health))
    return row


def regression_recipients(db: Session, settings: Settings, run: Run) -> list[User]:
    """Who hears of a run's regressions (docs/specs/08-researcher-ux.md, 8.7: "a run on a PR you uploaded
    to"): its uploader, whoever uploaded another run of the project on its pull request (its commit's `pr`),
    and for a CI run the GitHub user whose workflow run uploaded it (`source.actor`, the login cosmos knows
    them by). Only people who can open the project; a CI bot user gets nothing (`notify`)."""
    ids: list[int] = [run.uploader_id] if run.uploader_id is not None else []
    pr = run.commit.pr if run.commit is not None else None
    if pr is not None:
        ids += db.scalars(
            select(Run.uploader_id)
            .join(Commit, Commit.id == Run.commit_id)
            .where(
                Run.project_id == run.project_id,
                Run.deleted_at.is_(None),
                Run.uploader_id.is_not(None),
                Commit.pr == pr,
            )
            .distinct()
        )
    source = run.source or {}
    if source.get("via") == "ci" and isinstance(actor := source.get("actor"), str) and actor:
        ids += db.scalars(select(User.id).where(func.lower(User.login) == actor.lower()))
    users = [db.get(User, user_id) for user_id in sorted(set(ids))]
    return [user for user in users if user is not None and can_open(db, settings, user, run.project_id)]


def run_regressions(db: Session, run: Run) -> tuple[Run, dict[str, Any]] | None:
    """`(baseline, comparison)` of a ready run with its auto baseline when the comparison has regressions
    (`fail` or `notice`), else None. Best effort: a comparison that fails is logged and counts as none.
    Commits."""
    try:
        base, result = comparison(db, run)
    except Exception:
        db.rollback()
        log.exception("comparing run %s with its baseline failed", run.slug)
        return None
    if base is None or not result.get("regressions"):
        return None
    return base, result


def regression_summary(base: Run, result: dict[str, Any]) -> str:
    """One line: how many regressions against which baseline, and the first (worst) of them. Names come from
    the logs (scenario, condition, metric) and are shown as text."""
    regressions = result.get("regressions") or []
    failing = sum(1 for r in regressions if r.get("level") == "fail")
    text = f"{len(regressions)} regression{'' if len(regressions) == 1 else 's'} vs {base_label(base)}"
    if failing:
        text += f" ({failing} failing)"
    if regressions:
        first = regressions[0]
        moved = f"{_number(first.get('base'))} → {_number(first.get('head'))}"
        text += f": {first.get('metric')} {moved} in {first.get('scenario')} / {first.get('condition')}"
    return " ".join(text.split())


def _number(value: Any) -> str:
    return f"{value:.3g}" if isinstance(value, int | float) else "–"


def feedback_status_changed(db: Session, report: Feedback, old_status: str) -> Notification | None:
    """A site admin changed the status of a feedback report (docs/specs/07-feedback.md): tell its reporter
    (kind `feedback_status`, about no project: a report stays its reporter's own). The title is the first line
    of the reporter's own text. Flushes; the request commits."""
    first = (report.body or "").strip().splitlines()
    return notify(
        db,
        report.user_id,
        None,
        "feedback_status",
        {
            "feedback_id": report.id,
            "status": report.status,
            "old_status": old_status,
            "kind": report.kind,
            "title": _cut(first[0], 120) if first else "",
        },
        "/settings/feedback",
    )


def run_webhook_text(settings: Settings, run: Run, health: str | None = None) -> str:
    """The chat message for a finished run: its name, its health when known (with its regressions, whose
    names come from the logs), and its link. User text is escaped."""
    label = _plain(run_label(run.name, run.slug))
    if run.status == "failed":
        state = "failed"
    else:
        samples = (run.summary or {}).get("samples", 0)
        state = f"is ready ({samples} sample{'' if samples == 1 else 's'}" + (
            f", {_plain(health)})" if health else ")"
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
    return bool(addresses) and all(is_public(a) for a in addresses)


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
    # The transport checks the address again as it connects, so a name that resolves elsewhere by then
    # (DNS rebinding) still cannot reach the server's own network.
    transport = guarded_transport(lambda name: _addresses(name), deadline=time.monotonic() + WEBHOOK_TIMEOUT)
    try:
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False) as client:
            response = client.post(url, json=webhook_body(url, text), timeout=WEBHOOK_TIMEOUT)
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
    """One line saying what happened, for emails (no transcript text). Names in it are uploaders' text (a run
    name, a scenario): their line breaks become spaces."""
    return " ".join(_describe(row).split())


def _describe(row: Notification) -> str:
    p = row.payload or {}
    where = p.get("where") or ""
    run = run_label(p.get("run_name"), p.get("run_slug") or "")
    match row.kind:
        case "mention":
            return f"@{p.get('author')} mentioned you on {where}"
        case "reply" if p.get("mention_id") is not None:
            return f"@{p.get('author')} answered you on {where}"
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


def _email_body(
    settings: Settings, rows: list[Notification], intro: str, held: Iterable[int] = frozenset()
) -> str:
    """The email's text; a mention in `held` (`held_text`) is named without its comment's text."""
    lines = [intro, ""]
    for row in rows:
        lines.append(f"- {text_line(row)}")
        if row.kind == "mention" and (row.payload or {}).get("body") and row.id not in held:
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
    kinds the user wants by email, only projects they can still open (`held_projects`), only users with an
    address. Returns the number of emails sent.

    Each user has a transaction of their own: it locks their notifications (another worker skips them) and
    commits what their emails carried. A failed send leaves its notifications for the next pass, and an
    error with one user's mail neither stops nor repeats anyone else's."""
    if not settings.mail_enabled:
        return 0
    now = now or utcnow()
    cutoff = digest_cutoff(settings, now)
    users = db.scalars(
        select(Notification.user_id)
        .join(User, User.id == Notification.user_id)
        .where(*_unsent(now), User.email.is_not(None), User.disabled.is_(False))
        .distinct()
        .order_by(Notification.user_id)
    ).all()
    db.commit()
    sent = 0
    for user_id in users:
        try:
            sent += _mail_user(db, settings, user_id, now, cutoff)
        except Exception:
            db.rollback()
            log.exception("notification emails to user %s failed", user_id)
    return sent


def _unsent(now: datetime) -> tuple[Any, ...]:
    return (
        Notification.emailed_at.is_(None),
        Notification.read_at.is_(None),
        Notification.created_at >= now - DIGEST_WINDOW,
    )


def _mail_user(db: Session, settings: Settings, user_id: int, now: datetime, cutoff: datetime) -> int:
    """Send one user's due emails and mark what they carried (committed). Returns the number sent."""
    user = db.get(User, user_id)
    if user is None or not user.email or user.disabled or is_ci_user(user):
        db.commit()
        return 0
    prefs = preferences(db, user_id)
    mentions, digest = _due(db, user_id, prefs, set(project_roles(db, settings, user)), now, cutoff)
    if not mentions and not digest:
        db.commit()
        return 0
    held = held_projects(db, settings, user, {r.project_id for r in mentions + digest})
    opened = set(project_roles(db, settings, user)) - held
    mentions, digest = _due(db, user_id, prefs, opened, now, cutoff, lock=True)
    quiet = held_text(db, load_caller(db, settings, user), mentions + digest)
    sent = 0
    for batch, is_digest in ((mentions, False), (digest, True)):
        if batch and _mail(settings, user, batch, is_digest, quiet):
            for row in batch:
                row.emailed_at = now
            sent += 1
    db.commit()
    return sent


def _due(
    db: Session,
    user_id: int,
    prefs: dict[tuple[str, str], bool],
    opened: set[int],
    now: datetime,
    cutoff: datetime,
    *,
    lock: bool = False,
) -> tuple[list[Notification], list[Notification]]:
    """The user's notifications to email now: (mentions that go out at once, the digest)."""
    query = (
        select(Notification)
        .where(Notification.user_id == user_id, *_unsent(now))
        .order_by(Notification.created_at, Notification.id)
    )
    if lock:
        query = query.with_for_update(skip_locked=True)
    wanted = [
        r
        for r in db.scalars(query)
        if prefs[(r.kind, "email")] and (r.project_id is None or r.project_id in opened)
    ]
    mentions = [r for r in wanted if r.kind in IMMEDIATE and r.created_at >= now - IMMEDIATE_WINDOW]
    # a mention the worker missed (it was down for longer than IMMEDIATE_WINDOW) waits for the digest
    digest = [r for r in wanted if r not in mentions and r.created_at < cutoff]
    return mentions, digest


def held_projects(db: Session, settings: Settings, user: User, project_ids: Iterable[int | None]) -> set[int]:
    """Those of `project_ids` whose news an email must not carry yet: the user opens them through a linked
    GitHub repo, and their last access check is older than ACCESS_CHECK_MINUTES. A request checks such
    memberships again before it shows anything (`cosmos.auth`); an email, sent while the user is away, does
    the same with their stored token (`recheck_access`), and waits while that cannot be done (no token, or
    GitHub refused it or did not answer). A lost membership is removed by the check."""
    if is_site_admin(settings, user):
        return set()
    repo = set(
        db.scalars(
            select(ProjectMember.project_id).where(
                ProjectMember.user_id == user.id,
                ProjectMember.source == "repo",
                ProjectMember.project_id.in_([p for p in project_ids if p is not None]),
            )
        )
    )
    if not repo or recheck_access(db, settings, user):
        return set()
    return repo


def _mail(
    settings: Settings, user: User, rows: list[Notification], digest: bool, held: Iterable[int] = frozenset()
) -> bool:
    intro = (
        f"Hello {user.login}, here is what happened on cosmos since yesterday's digest:"
        if digest
        else f"Hello {user.login},"
    )
    try:
        message = mail.message(
            settings, user.email or "", _subject(rows, digest), _email_body(settings, rows, intro, held)
        )
    except Exception:  # one notification's text must not stop the rest of the user's mail
        log.exception("a notification email to user %s could not be written", user.login)
        return False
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
