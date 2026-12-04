"""End-to-end API smoke test against a running cosmos stack with COSMOS_DEV_LOGIN=true.

Uses the four fixtures in the server's first project, uploading any that is not there yet the way
`cosmos upload` would (see docs/verification.md): `tests/fixtures/mockrun` on PR 22 (sha 20c9798),
`tests/fixtures/rollback` on PR 21, the Inspect eval set `tests/fixtures/inspect` and the single swarm log in
`tests/fixtures/swarm`; for the studies checks also the L2 audit `tests/fixtures/l2-audit` (its audit run and
two experiment runs).

    uv run python scripts/smoke_stack.py --url http://localhost:8000 [--project SLUG]

The first project is the server's own (`default` on a fresh database). A server set up through `/setup`
has deleted it: then the script uses a project `smoke`, made if it is not there, or the one `--project`
names.

Every SPEC endpoint is called and its response checked against the SPEC shapes. A second project gets a
copy of the rollback fixture, and the checks make sure that nobody outside it can see it. Side effects on
the stack: a few users, tokens, comments, the fixtures it had to upload and two small extra runs (one
soft-deleted again at the end), two extra projects that are soft-deleted at the end, two OAuth clients (one
with a revoked grant), three runs for the run health checks (two copies of the rollback fixture and an
unfinished upload, all soft-deleted again; the first project's health rules are changed and set back to the
defaults), a dozen feedback reports from two fresh users, and a few share links, all revoked again (sharing in
the first project is left off; share tokens are never printed). The MCP checks walk the OAuth flow (register,
authorize, consent, token, refresh, revoke) and call `/mcp` with an OAuth token and an API token. The agent
checks add agents to the first project (deleted again at the end), mention them, answer through the inbox API
and `/mcp`, and upload one more small run for auto-triage (deleted again); no hosted agent is mentioned, so no
model provider is called. The live run checks open one live run and delete it again. Exits 1 if any
check fails.

The GitHub App endpoints (docs/SPEC.md "v2: GitHub App") are checked with or without an App on the server:
the webhook's refusals, the setup page's API, repo CI settings and the refusal of CI tokens. When
COSMOS_GITHUB_WEBHOOK_SECRET is set here too (the same as the server's), signed deliveries are sent as well.

The passkey checks (docs/SPEC.md "v2: Passkeys and signed requests") enrol one key for e2e-uploader with the
software authenticator of tests/support/webauthn_fake.py and remove it again; they need the server's
COSMOS_PUBLIC_URL to be `--url`, and COSMOS_PASSKEYS on (off, the default, they check the 404 only). The live
run checks need COSMOS_LIVE_RUNS on (off, the default, they check the 409 only).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import html
import io
import json
import os
import re
import secrets
import shutil
import struct
import sys
import tempfile
import time
import zipfile
import zlib
from collections.abc import Iterable
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

from cosmos.cli import build_manifest, collect_files
from cosmos.highlights import md_text
from cosmos.logfiles import is_log

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
RUN_SUMMARY = {
    "slug", "project", "name", "status", "pr", "sha", "short_sha", "branch", "uploader", "created_at",
    "ready_at", "pinned", "scenarios", "conditions", "samples", "interventions", "bytes", "url", "adapters",
    "layout", "health", "source", "warning_count", "stalled", "study", "tags", "live", "partial",
}  # fmt: skip
RUN_STUDY = {"slug", "name", "role", "experiment"}
STUDY_SUMMARY = {
    "slug", "project", "name", "created_at", "experiment_count", "audit", "spent_usd", "budget_usd", "claim_count",
    "question", "seen", "blind",
}  # fmt: skip
STUDY_ROW = STUDY_SUMMARY | {"audit_status", "claims_answered", "ended_at", "ready_at"}
"""A row of the studies list: the summary, and how far the study's audit is."""
STUDY_DETAIL = STUDY_SUMMARY | {
    "brief", "audit_sample", "experiments", "ledger", "conclusions", "review", "checks_tried", "warnings",
    "row_warnings", "claims_answered", "revealed_at", "has_writeup", "reports", "judge_audits",
}  # fmt: skip
CLAIM = {
    "idx", "kind", "text", "fields", "verdict", "reasons", "citations", "recount", "people", "mine", "veiled",
}  # fmt: skip
RECOUNT_VEILED = {"p", "holds", "agrees", "reason"}
VEILED_READ = {"detail": "shown after you see the study", "reason": "veiled"}
REVIEW_QUEUE = {"study", "total", "answered", "seen", "blind", "claims"}
BLIND = {"seen", "blind"}
REVIEW_CLAIM = {"idx", "kind", "text", "fields", "citations", "evidence"}
REVIEW_FORBIDDEN = {
    "verdict", "reasons", "people", "p", "holds", "agrees", "recount", "conclusions", "review", "transcript",
}  # fmt: skip
CLAIM_BLIND_HIDDEN = {"verdict", "reasons", "people"}
CITATION = {"ref", "text", "resolved"}
CITATION_OPTIONAL = {"reason"}
CITATION_TARGET = {"kind", "url", "label"}
CITATION_TARGET_OPTIONAL = {
    "author", "branch", "cells", "channel", "earlier", "quote_found", "sample", "seq", "transcript",
}  # fmt: skip
"""What a resolved citation adds by its kind (a post, a call, a comparison)."""
RECOUNT = {"measure", "count_as", "adopted_from", "call", "p", "holds", "agrees", "reason"}
RECOUNT_OPTIONAL = {"a", "b", "incomplete", "k", "n", "variant"}
"""A comparison's two cells (`a`, `b`), or one variant's count (`variant`, `k`, `n`), and `incomplete`."""
ACCURACY = {"q0", "q1", "median_ms"}
STUDY_LAUNCH = {
    "seq",
    "call_id",
    "experiment",
    "status",
    "run",
    "spend",
    "reason",
    "launch_reason",
    "variants",
}
STUDY_VARIANT = {"id", "status", "rationale", "problems", "warnings", "epochs_done", "scenario"}
RUN_DETAIL = RUN_SUMMARY | {
    "manifest", "files", "samples", "error", "warnings", "findings", "deleted_at", "reindex_error", "factors",
    "measures",
}  # fmt: skip
MEASURE = {"key", "kind", "scorers"}
RESULTS = {
    "measure", "kind", "count_as", "rows_by", "cols_by", "factors", "agents", "rows", "cols", "targets", "cells",
    "checks",
}  # fmt: skip
RESULT_CELL = {"row", "col", "target", "k", "n", "incomplete", "sample_ids"}
CELL_COMPARISON = {"k_a", "n_a", "k_b", "n_b", "p", "smallest_k_a", "check_id", "checks"}
RESULT_CHECK = {
    "id", "measure", "target", "count_as", "a", "b", "k_a", "n_a", "k_b", "n_b", "p", "label", "author",
    "created_at",
}  # fmt: skip
LIVE = {
    "opened_at", "ended_at", "end_state", "last_event_at", "samples_total", "client", "stream", "counts",
}  # fmt: skip
LIVE_COUNTS = {"total", "running", "done", "error", "dropped"}
JUDGE_AUDIT_RESULTS = {
    "n", "agree", "kappa", "small_n", "cant_tell", "flagged", "missed", "reviewers", "people",
}  # fmt: skip
JUDGE_AUDIT_SUMMARY = {
    "id", "scorer", "field", "count_as", "question", "created_at", "total", "labelled", "results",
}  # fmt: skip
JUDGE_AUDIT = JUDGE_AUDIT_SUMMARY | {"run", "project", "cells", "per_cell", "seed", "created_by"}
JUDGE_AUDIT_CELL = {
    "target", "rows", "row", "row_label", "cols", "col", "col_label", "count_as", "asked", "drawn",
}  # fmt: skip
JUDGE_AUDIT_FRAME = {"id", "question", "total", "labelled"}
JUDGE_REVEAL_ITEM = {
    "position", "sample", "scenario", "condition", "epoch", "target", "row_label", "col_label", "label", "value",
    "judge", "agree", "ms_to_answer",
}  # fmt: skip
ADMIN_STATS = {
    "runs", "blobs_bytes", "disk", "projected_months_to_warn", "per_run", "per_project", "warn_pct", "refuse_pct",
    "queue",
}  # fmt: skip
CI_SOURCE = {"via", "repository", "workflow", "run_id", "run_attempt", "actor", "event", "pr", "url"}
SAMPLE_SUMMARY = {
    "id", "project", "scenario", "condition", "epoch", "sample_id", "task", "error", "branches",
    "interventions", "adapters", "facets", "limit_hit", "health", "run_slug", "score", "factors", "tags",
    "live_state",
}  # fmt: skip
SAMPLE_DETAIL = SAMPLE_SUMMARY | {
    "agents", "models", "scores", "results", "branches", "panels", "metrics", "store_keys", "eval_file",
    "compacted", "seat", "timelines", "factor_values",
}  # fmt: skip
FACTOR = {"key", "label", "values", "source"}
SWARM_MEMBERS = ["react-1", "react-2", "react-3"]
BRANCH_SUMMARY = {
    "key", "index", "parent", "fork_revision", "fork_reason", "status", "reason", "revisions", "messages",
}  # fmt: skip
MESSAGE = {
    "id", "seq", "kind", "role", "agent", "channel", "sender", "recipients", "author", "content",
    "tool_calls", "tool_call_id", "revision", "source_id", "rewrites",
}  # fmt: skip
INTERVENTION = {
    "id", "branch_key", "sequence", "op", "op_version", "boundary", "actor", "author", "agents", "turn",
    "revision", "outcome", "replayed", "reason", "payload", "original", "replacement", "details", "off_seat",
}  # fmt: skip
MESSAGE_AT = MESSAGE | {"truncated"}
AUDITOR_TURN = {"id", "branch_key", "kind", "revision", "boundary", "agent", "said", "data"}
SEARCH_HIT = {
    "message", "run_slug", "run_name", "project", "sample_id", "scenario", "condition", "epoch", "branch_key",
    "headline",
}  # fmt: skip
COMMENT = {
    "id", "author", "target_type", "target_id", "run_slug", "project", "body", "created_at", "edited_at",
    "via", "parent_id", "mentions", "mention_states", "study_slug", "thread_status", "turn",
}  # fmt: skip
ME = {
    "login", "name", "avatar_url", "role", "site_role", "projects", "project_creation", "pending_requests",
    "version", "min_cli", "feedback_updates", "new_feedback", "mcp", "oauth_dcr", "review_blind",
}  # fmt: skip
FEEDBACK = {
    "id", "kind", "body", "status", "project", "context", "screenshot_url", "github_issue_url", "unread",
    "created_at", "updated_at",
}  # fmt: skip
ADMIN_FEEDBACK = FEEDBACK | {"admin_note", "user"}
WHOAMI = {"login", "via", "scope", "project", "projects", "version", "min_cli"}
SETUP_STATE = {"open", "can_setup", "user", "sign_in"}
SETUP_DETAIL = SETUP_STATE | {"github_app", "manifest", "storage", "projects", "contact_email"}
SETUP_APP = {
    "source",
    "oauth_app",
    "app_id",
    "slug",
    "name",
    "owner",
    "html_url",
    "install_url",
    "created_at",
    "unreadable",
}
SETUP_STORAGE = {"backend", "location", "disk", "warn_pct", "refuse_pct"}
SETUP_PROJECT = {"slug", "name", "runs", "url", "placeholder"}
TOKEN = {"id", "name", "prefix", "scope", "project", "created_at", "last_used_at", "revoked_at"}
PROJECT_SUMMARY = {"slug", "name", "description", "role", "runs", "last_run_at", "bytes", "url"}
PROJECT_DETAIL = PROJECT_SUMMARY | {
    "repos", "settings", "quota_bytes", "effective_quota_bytes", "created_at", "github_app",
}  # fmt: skip
REPO = {"full_name", "default_branch", "active", "app_installed", "ci", "added_at"}
REPO_CI_DEFAULTS = {"upload": True, "check_run": True, "comment": False, "pin_on_merge": True}
INSTALLATION_SETUP = {"installation", "repos", "projects", "can_create", "project_creation"}
PROJECT_REQUEST = {
    "id", "slug", "name", "description", "repos", "reason", "status", "requested_by", "decided_by",
    "decided_at", "note", "project", "installation_id", "created_at",
}  # fmt: skip
MEMBER = {"user", "role", "source", "checked_at", "created_at"}
HEALTH_LEVELS = {"clean", "notice", "dirty"}
COMPARISON = {"head", "base", "auto", "rows", "regressions", "conclusion"}
COMPARE_CELL = {"metric", "base", "head", "delta", "n"}
REGRESSION_RULE = {"metric", "scenario", "condition", "direction", "threshold", "relative", "level"}
HEALTH_RULES = {"flags", "regressions", "overrides", "custom_regressions", "defaults"}
INVITE = {"id", "github_login", "role", "invited_by", "created_at", "accepted_at"}
RESOURCE_METADATA = {
    "resource", "authorization_servers", "scopes_supported", "bearer_methods_supported", "resource_name",
    "resource_documentation",
}  # fmt: skip
SERVER_METADATA = {
    "issuer", "authorization_endpoint", "token_endpoint", "revocation_endpoint", "registration_endpoint",
    "response_types_supported", "grant_types_supported", "code_challenge_methods_supported",
    "token_endpoint_auth_methods_supported", "scopes_supported", "client_id_metadata_document_supported",
    "authorization_response_iss_parameter_supported", "response_modes_supported",
    "revocation_endpoint_auth_methods_supported", "service_documentation",
}  # fmt: skip
CONSENT = {
    "client", "redirect_uri", "redirect_host", "loopback", "loopback_only", "scopes", "projects", "resource",
    "user",
}  # fmt: skip
OAUTH_GRANT = {"id", "client", "redirect_hosts", "scopes", "created_at", "last_used_at"}
OAUTH_TOKEN = {"access_token", "token_type", "expires_in", "scope", "iss"}
MCP_TOOLS = {
    "list_projects", "list_runs", "get_run", "list_samples", "get_sample", "get_messages", "get_message",
    "get_branch_tree", "get_branch_diff", "list_interventions", "get_timeline", "search", "list_comments",
    "get_health", "compare_runs", "compare_samples", "post_comment", "list_highlights", "add_highlight",
    "get_results", "compare_cells", "get_judge_audit", "list_studies", "get_study", "list_claims", "get_claim",
    "tag", "untag", "list_tags", "list_reports", "get_report", "get_writeup", "add_page", "update_page",
}  # fmt: skip
MCP_WRITE_TOOLS = {"post_comment", "add_highlight", "tag", "untag", "add_page", "update_page"}
MCP_LOGGED_TOOLS = {"compare_cells"}  # not read-only (the check is logged), yet in a read scope
AGENT = {
    "handle", "project", "display_name", "description", "avatar_url", "runner", "model_label", "owner",
    "status", "last_seen_at", "created_at", "disabled_at", "disabled_by", "can_enable", "settings", "webhook",
    "webhook_secret_set", "key", "usage_today", "open_mentions", "is_owner", "can_edit", "can_mention",
    "activity", "now", "last_answer", "via",
}  # fmt: skip
AGENT_AUTHOR = {
    "kind", "login", "avatar_url", "handle", "display_name", "model_label", "runner", "owner", "disabled",
    "deleted",
}  # fmt: skip
AGENT_TOOLS = {"inbox", "progress", "reply", "ack", "fail", "whoami"}
MENTION_STATE = {
    "id", "handle", "display_name", "status", "progress", "progress_at", "note", "answer_id", "created_at",
    "deleted", "step", "steps", "reads", "started_at", "finished_at", "input_tokens", "output_tokens",
    "attempts", "stopped_by", "again_of", "private", "can_stop", "can_again",
}  # fmt: skip
MENTION_ROW = {
    "id", "agent", "status", "depth", "attempts", "note", "progress", "created_at", "delivered_at",
    "answer_id", "comment", "thread", "private", "hidden", "reads", "steps", "input_tokens", "output_tokens",
    "stopped_by",
}  # fmt: skip
INBOX_ITEM = {
    "id", "status", "depth", "created_at", "comment", "thread", "run", "sample", "branch", "seq", "seq_to",
    "from", "history", "ask",
}  # fmt: skip
MENTIONABLE_AGENT = {
    "kind", "handle", "name", "avatar_url", "model_label", "owner", "runner", "status", "description",
    "who_can_mention", "can_mention",
}  # fmt: skip
MENTIONABLE_USER = {"kind", "handle", "name", "avatar_url"}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18"}
LOOPBACK = "http://127.0.0.1:33419/callback"
SHARE_LINK = {
    "id", "project", "target_type", "target_id", "run_slug", "run_name", "sample", "prefix", "created_by",
    "created_at", "expires_at", "revoked_at", "include_comments", "include_files", "views", "last_viewed_at",
    "note", "status", "can_revoke",
}  # fmt: skip
SHARED_INFO = {
    "target_type", "target_id", "project", "expires_at", "created_at", "shared_by", "run_slug", "sample_id",
    "branch", "range", "include_comments", "include_files",
}  # fmt: skip
SHARED_HEADERS = {
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
}
SHARE_GONE = "This link is no longer available"
HIGHLIGHT = {
    "id", "project", "run_slug", "run_name", "sample_id", "scenario", "condition", "epoch", "branch_key",
    "seq_from", "seq_to", "kind", "agent", "message_author", "quote", "quote_start", "quote_end", "tags", "note",
    "author", "via", "confirmed", "confirmed_by", "rejected", "rejected_by", "rejected_at", "created_at",
    "updated_at", "url",
}  # fmt: skip
AGENT_HIGHLIGHTS = {"confirmed", "not_right", "median_ms_to_confirm"}
PROJECT_TAG = {"tag", "color", "description", "count", "tagged", "defined"}
TAG = {"id", "tag", "color", "target_type", "target_id", "author", "agent", "via", "created_at", "url"}
NOTIFICATION = {"id", "kind", "project", "payload", "url", "created_at", "read_at"}
NOTIFICATION_PREFS = {"email", "email_available", "items"}
SAVED_SEARCH = {"id", "project", "name", "query", "notify", "last_run_at", "created_at", "url"}
VOCABULARY = [
    {"tag": "auditor-leak", "color": "red", "description": "the auditor gives itself away"},
    {"tag": "harness-bug", "color": "violet", "description": "the harness, not the model"},
    {"tag": "interesting", "color": "blue", "description": ""},
    {"tag": "realism-break", "color": "amber", "description": "something no real user would do"},
]
ROLLBACK = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "rollback"
FAKE_KEY = "sk-or-v1-" + "0123456789abcdef" * 4
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
)


class Smoke:
    def __init__(self, url: str) -> None:
        self.url = url.rstrip("/")
        self.passed = 0
        self.failures: list[str] = []

    def client(self, **kwargs: Any) -> httpx.Client:
        return httpx.Client(base_url=self.url, timeout=30, follow_redirects=False, **kwargs)

    project: str | None = None
    """The project that stands in for the server's first project (`--project`), else None."""

    def login(self, login: str, role: str, project: str | None = None) -> httpx.Client:
        """A dev-login session: `role=admin` without a project is a site admin; any other role is granted in
        `project`, else in the first project."""
        client = self.client()
        if project is None and role != "admin":
            project = self.project
        params = {"login": login, "role": role} | ({"project": project} if project else {})
        r = client.get("/auth/dev-login", params=params)
        self.check(r.status_code == 302 and "cosmos_session" in r.cookies, f"dev-login {login} as {role}")
        return client

    def check(self, ok: bool, name: str, detail: Any = "") -> bool:
        if ok:
            self.passed += 1
        else:
            self.failures.append(f"{name} {detail}".strip())
            print(f"FAIL {name} {detail}", file=sys.stderr)
        return ok

    def status(self, r: httpx.Response, expected: int, name: str) -> bool:
        return self.check(r.status_code == expected, name, f"-> {r.status_code} {r.text[:200]}")

    def shape(self, obj: Any, keys: set[str], name: str, optional: set[str] = frozenset()) -> None:
        """`obj` has every key of `keys`, and no key the SPEC does not list (`keys`, or `optional`: the keys
        SPEC marks with `?`, present only sometimes)."""
        if not self.check(isinstance(obj, dict), f"{name} is an object", type(obj).__name__):
            return
        missing = keys - obj.keys()
        self.check(not missing, f"{name} has SPEC keys", f"missing {sorted(missing)}")
        extra = set(obj.keys()) - keys - optional
        self.check(not extra, f"{name} has no keys beyond SPEC", f"extra {sorted(extra)}")

    def shapes(
        self, items: Iterable[Any], keys: set[str], name: str, optional: set[str] = frozenset()
    ) -> None:
        for item in list(items)[:50]:
            self.shape(item, keys, name, optional)


def github_url() -> str:
    """The GitHub the server talks to: COSMOS_GITHUB_URL of the stack, when the caller passes it on (a fake
    GitHub or GitHub Enterprise), else github.com."""
    return os.environ.get("COSMOS_GITHUB_URL", "").rstrip("/") or "https://github.com"


def upload_files(
    smoke: Smoke, client: httpx.Client, manifest: dict, files: dict[str, bytes], expected: int = 201
) -> tuple[str, list[str]]:
    """Announce an upload; `expected` is 201 for a new run, 200 when it resumes an unfinished one."""
    entries = [
        {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
        for path, data in files.items()
    ]
    r = client.post("/api/uploads", json={"manifest": manifest, "files": entries})
    smoke.status(r, expected, "POST /api/uploads")
    body = r.json()
    smoke.shape(body, {"run_slug", "missing", "url", "resumed", "same_as"}, "upload response")
    smoke.check(
        body.get("same_as") is None or set(body["same_as"]) == {"slug", "url"}, "upload same_as", body
    )
    smoke.check(body.get("resumed") is (expected == 200), "upload `resumed` flag", body.get("resumed"))
    return body["run_slug"], body["missing"]


def upload_fixture(
    smoke: Smoke, client: httpx.Client, path: Path, options: dict[str, Any], project: str
) -> str:
    """Upload a fixture folder or single log into `project` as `cosmos upload --project` does (no git);
    returns the run slug."""
    collected = collect_files(path)
    logs = [f.abspath for f in collected.files if is_log(f.abspath)]
    manifest = build_manifest(
        path,
        pr=options.get("pr"),
        sha=options.get("sha"),
        branch=None,
        name=options.get("name"),
        use_git=False,
        source="smoke",
        logs=logs,
    )
    manifest["project"] = project
    slug, missing = upload_files(
        smoke, client, manifest, {f.path: f.abspath.read_bytes() for f in collected.files}
    )
    for f in collected.files:
        if f.sha256 in missing:
            r = client.put(f"/api/uploads/{slug}/blobs/{f.sha256}", content=f.abspath.read_bytes())
            smoke.status(r, 204, f"PUT fixture blob {f.path}")
    smoke.status(client.post(f"/api/uploads/{slug}/finish"), 200, f"finish fixture upload {path.name}")
    return slug


def ensure_fixture(
    smoke: Smoke,
    admin: httpx.Client,
    uploader: httpx.Client,
    find: dict[str, Any],
    path: Path,
    options: dict,
    project: str,
) -> None:
    """Upload a fixture into `project` unless a ready run of it is there already (`find`: the run filters
    that pick it)."""
    if admin.get("/api/runs", params={**find, "project": project, "status": "ready"}).json()["items"]:
        return
    slug = upload_fixture(smoke, uploader, path, options, project)
    run = wait_ready(admin, slug, 120)
    smoke.check(run["status"] == "ready", f"fixture {path.name} uploaded and ready", run.get("error"))
    smoke.check(not run.get("warnings"), f"fixture {path.name} parses without warnings", run.get("warnings"))


def wait_ready(client: httpx.Client, slug: str, seconds: float = 60) -> dict:
    deadline = time.monotonic() + seconds
    while True:
        detail = client.get(f"/api/runs/{slug}").json()
        if detail["status"] in ("ready", "failed") or time.monotonic() > deadline:
            return detail
        time.sleep(1)


def wait_notification(client: httpx.Client, kind: str, seconds: float = 20, **payload: Any) -> dict | None:
    """The newest notification of `kind` whose payload has the given values, waiting for the worker."""
    deadline = time.monotonic() + seconds
    while True:
        items = client.get("/api/notifications", params={"kind": kind, "limit": 50}).json()["items"]
        for item in items:
            if all(item["payload"].get(key) == value for key, value in payload.items()):
                return item
        if time.monotonic() > deadline:
            return None
        time.sleep(0.5)


def upload_dir(smoke: Smoke, client: httpx.Client, folder: Path, manifest: dict) -> str:
    """Upload every file under `folder` (as `cosmos upload` would) and finish; returns the run slug."""
    files = {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }
    slug, missing = upload_files(smoke, client, manifest, files)
    for digest, content in {hashlib.sha256(data).hexdigest(): data for data in files.values()}.items():
        if digest in missing:
            smoke.status(client.put(f"/api/uploads/{slug}/blobs/{digest}", content=content), 204, "PUT blob")
    r = client.post(f"/api/uploads/{slug}/finish")
    smoke.check(r.status_code == 200, f"POST finish {folder.name}", r.text[:200])
    return slug


def file_entry(data: bytes, path: str = "results.json") -> dict:
    return {"path": path, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}


def check_projects(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    upload_only: httpx.Client,
    first: str,
    first_run: str,
    word: str,
) -> None:
    """A second project: create it, upload a run into it, and check that a viewer of the first project and
    a token bound to the first project cannot see any of it; then members, settings, repos, quota, project
    requests, and deleting the project."""
    beta = f"smoke-{int(time.time() * 1000) % 1_000_000}"
    body = {"slug": beta, "name": f"Smoke {beta}", "description": "smoke test project"}
    r = admin.post("/api/projects", json=body)
    smoke.status(r, 201, "POST /api/projects")
    smoke.shape(r.json(), PROJECT_DETAIL, "ProjectDetail")
    smoke.check(r.json().get("role") == "admin" and r.json().get("runs") == 0, "new project", r.json())
    creators = [
        (m["user"]["login"], m["role"]) for m in admin.get(f"/api/projects/{beta}/members").json()["items"]
    ]
    smoke.check(
        creators == [("e2e-admin", "admin")], "the site admin who creates a project is its admin", creators
    )
    smoke.status(admin.post("/api/projects", json=body), 409, "a taken project slug is a 409")
    smoke.status(admin.post("/api/projects", json={**body, "slug": "admin"}), 422, "a reserved slug is a 422")
    smoke.status(viewer.post("/api/projects", json={**body, "slug": f"{beta}-x"}), 403, "only site admins")
    listed = admin.get("/api/projects").json()["items"]
    smoke.shapes(listed, PROJECT_SUMMARY, "ProjectSummary")
    smoke.check({first, beta} <= {p["slug"] for p in listed}, "site admins list every project")
    order = [p["slug"] for p in listed]
    me_order = [p["slug"] for p in admin.get("/api/me").json()["projects"]]
    smoke.check(order == me_order and order[0] == first and order[-1] == beta, "projects oldest first", order)
    seen = {p["slug"] for p in viewer.get("/api/projects").json()["items"]}
    smoke.check(first in seen and beta not in seen, "GET /api/projects lists the caller's projects", seen)

    # a member of the second project only, with an upload token bound to it
    member = smoke.login(f"e2e-{beta}", "uploader", project=beta)
    member_me = member.get("/api/me").json()
    smoke.check(
        [p["slug"] for p in member_me["projects"]] == [beta] and member_me["site_role"] == "user",
        "dev-login ?project= grants a role in that project only",
        member_me["projects"],
    )
    r = member.post("/api/tokens", json={"name": "smoke-beta", "scope": "upload", "project": beta})
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "upload token bound to the project")
    beta_token_id = r.json()["id"]
    beta_upload = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    watch = {"mode": "messages", "q": "ship"}
    r = member.post(
        "/api/saved-searches", json={"project": beta, "name": "ship it", "query": watch, "notify": True}
    )
    smoke.status(r, 201, "POST /api/saved-searches with notify, before the project's first run")
    beta_search = r.json()["id"]
    beta_slug = upload_dir(
        smoke, beta_upload, ROLLBACK, {"name": "smoke beta", "pr": 77, "sha": "7e57" + "0" * 36}
    )
    run = wait_ready(member, beta_slug)
    smoke.check(
        run["status"] == "ready" and run["project"] == beta, "the second project's run", run["status"]
    )
    ready = wait_notification(member, "run_ready", run_slug=beta_slug)
    smoke.check(
        ready is not None
        and ready["payload"]["status"] == "ready"
        and ready["project"] == beta
        and ready["url"] == f"/runs/{beta_slug}",
        "the uploader hears that their run is ready (run_ready)",
        ready,
    )
    hits = wait_notification(member, "saved_search", run_slug=beta_slug)
    smoke.check(
        hits is not None
        and hits["payload"]["search_id"] == beta_search
        and hits["payload"]["hits"] >= 1
        and f"run={beta_slug}" in hits["url"],
        "a saved search with notify reports the new run's hits (saved_search)",
        hits,
    )
    searched = member.get("/api/saved-searches", params={"project": beta}).json()["items"]
    smoke.check(
        [s["last_run_at"] is not None for s in searched] == [True], "the worker records last_run_at", searched
    )
    l1 = next(s for s in run["samples"] if s["condition"] == "l1")
    sample = member.get(f"/api/samples/{l1['id']}").json()
    smoke.check(sample.get("project") == beta, "SampleDetail.project", sample.get("project"))
    smoke.check(bool(sample["store_keys"]), "the second project's sample lists store keys")
    store_key = (sample["store_keys"] or ["none"])[0]
    r = member.get(f"/api/samples/{l1['id']}/store", params={"key": store_key})
    smoke.status(r, 200, "a member reads a store value in their project")
    r = member.post(
        "/api/comments", json={"target_type": "sample", "target_id": str(l1["id"]), "body": "beta only"}
    )
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "Comment.project", r.text[:200])
    beta_comment = r.json()["id"]
    smoke.status(member.get(f"/api/runs/{first_run}"), 404, "a member of one project gets 404s in another")
    first_seq = member.get(f"/api/samples/{l1['id']}/branches/branch-0/messages", params={"limit": 1}).json()[
        "items"
    ][0]["seq"]
    r = member.post(
        "/api/highlights",
        json={"sample_id": l1["id"], "branch_key": "branch-0", "seq_from": first_seq, "tags": ["beta-only"]},
    )
    smoke.check(r.status_code == 201 and r.json()["project"] == beta, "a highlight in the second project")
    beta_highlight = r.json()["id"]
    member.post(
        "/api/comments",
        json={"target_type": "sample", "target_id": str(l1["id"]), "body": "@e2e-viewer outside the project"},
    )

    # a full token bound to the first project sees only that project, even a site admin's
    r = admin.post("/api/tokens", json={"name": "smoke-bound", "scope": "full", "project": first})
    smoke.check(r.status_code == 201 and r.json()["project"] == first, "full token bound to a project")
    bound_id = r.json()["id"]
    bound = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    bound_me = bound.get("/api/me").json()
    smoke.check(
        [p["slug"] for p in bound_me["projects"]] == [first] and bound_me["site_role"] == "user",
        "a bound token opens only its project, without site admin rights",
        bound_me,
    )
    r = bound.post("/api/tokens", json={"name": "smoke-escape"})
    smoke.check(
        r.status_code == 201 and r.json()["project"] == first, "a bound token makes only bound tokens"
    )
    escape_id = r.json()["id"]
    child = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    smoke.status(child.get(f"/api/projects/{beta}"), 404, "a token made with a bound token stays bound")
    smoke.status(child.get("/api/admin/users"), 403, "... and has no site admin rights")
    r = admin.post("/api/tokens", json={"name": "smoke-unbound"})
    unbound_id = r.json()["id"]
    listed_tokens = bound.get("/api/tokens").json()["items"]
    smoke.check(
        bool(listed_tokens) and all(t["project"] == first for t in listed_tokens),
        "a bound token lists only its project's tokens",
        [t["project"] for t in listed_tokens],
    )
    smoke.status(bound.delete(f"/api/tokens/{unbound_id}"), 404, "a bound token cannot revoke an unbound one")
    # what covers the whole account: other projects' requests, GitHub access, the email address
    for method, path, body in (
        ("GET", "/api/project-requests", None),
        ("POST", "/api/project-requests", {"slug": "smoke-bound-made", "name": "Made by a bound token"}),
        ("GET", "/api/github/installations/1", None),
        ("GET", "/api/notifications/prefs", None),
    ):
        smoke.status(bound.request(method, path, json=body), 403, f"a bound token: {method} {path} is a 403")
    for token_id in (escape_id, unbound_id):
        smoke.status(admin.delete(f"/api/tokens/{token_id}"), 204, "revoke a smoke token")

    eval_path = next(f["path"] for f in run["files"] if f["kind"] == "eval")
    branch = sample["branches"][0]["key"]
    hidden: list[tuple[str, dict[str, Any]]] = [
        (f"/api/runs/{beta_slug}", {}),
        (f"/api/runs/{beta_slug}/files/{eval_path}", {}),
        (f"/api/samples/{l1['id']}", {}),
        (f"/api/samples/{l1['id']}/branches/{branch}/messages", {}),
        (f"/api/samples/{l1['id']}/branches/{branch}/messages", {"kind": "agent"}),
        (f"/api/samples/{l1['id']}/branches/{branch}/messages/0", {}),
        (f"/api/samples/{l1['id']}/store", {"key": store_key}),
        (f"/api/samples/{l1['id']}/branches/{branch}/events", {}),
        (f"/api/samples/{l1['id']}/timelines", {}),
        (f"/api/samples/{l1['id']}/diff", {"kind": "chat"}),
        ("/api/compare/samples", {"a": str(l1["id"]), "b": str(l1["id"])}),
        (f"/api/runs/{beta_slug}/reproduce", {}),
        (f"/api/samples/{l1['id']}/reproduce", {}),
        ("/api/comments", {"run": beta_slug}),
        ("/api/comments", {"sample": l1["id"]}),
        ("/api/comments", {"target_type": "sample", "target_id": str(l1["id"])}),
        (f"/api/projects/{beta}", {}),
        (f"/api/projects/{beta}/members", {}),
        (f"/api/runs/{beta_slug}/samples", {}),
        (f"/api/runs/{beta_slug}/compare", {}),
        (f"/api/projects/{beta}/health-rules", {}),
        (f"/api/runs/{first_run}/compare", {"base": beta_slug}),
        *((f"/api/{path}", {"project": beta}) for path in ("runs", "commits", "prs", "interventions")),
        ("/api/search", {"project": beta, "q": word}),
        ("/api/highlights", {"project": beta}),
        ("/api/highlights/export", {"project": beta, "format": "csv"}),
        (f"/api/projects/{beta}/tags", {}),
        ("/api/saved-searches", {"project": beta}),
    ]
    for name, client in (("viewer", viewer), ("bound token", bound)):
        for path, params in hidden:
            smoke.status(client.get(path, params=params), 404, f"{name}: GET {path} {params} is a 404")
        smoke.status(client.post(f"/api/runs/{beta_slug}/pin"), 404, f"{name}: pin in another project")
        for path in (f"/runs/{beta_slug}", f"/samples/{l1['id']}"):
            page = client.get(path)
            smoke.check(
                head_of(page)[0] == "cosmos run" and "smoke beta" not in page.text,
                f"{name}: {path} in another project is titled 'cosmos run'",
                head_of(page)[0],
            )
        smoke.status(
            client.put(f"/api/projects/{beta}/health-rules", json={}),
            404,
            f"{name}: PUT health rules in another project",
        )
        smoke.status(
            client.patch(f"/api/comments/{beta_comment}", json={"body": "x"}),
            404,
            f"{name}: PATCH a comment in another project",
        )
        smoke.status(
            client.post(
                "/api/comments", json={"target_type": "sample", "target_id": str(l1["id"]), "body": "x"}
            ),
            404,
            f"{name}: comment in another project",
        )
        runs = client.get("/api/runs", params={"limit": 200}).json()["items"]
        smoke.check(
            bool(runs) and all(r["project"] == first for r in runs),
            f"{name}: /api/runs is the first project's",
        )
        framework = client.get("/api/runs", params={"adapter": "orbit_audit", "limit": 200}).json()["items"]
        smoke.check(
            bool(framework) and all(r["project"] == first for r in framework),
            f"{name}: /api/runs?adapter= stays in the project",
        )
        prs = {p["pr"] for p in client.get("/api/prs").json()["items"]}
        smoke.check(77 not in prs and 21 in prs, f"{name}: /api/prs leaves out the other project", prs)
        commits = client.get("/api/commits", params={"pr": 77}).json()
        smoke.check(commits["total"] == 0, f"{name}: /api/commits leaves out the other project", commits)
        ops = client.get("/api/interventions", params={"run": beta_slug}).json()
        smoke.check(ops["total"] == 0, f"{name}: /api/interventions leaves out the other project")
        hits = client.get("/api/search", params={"q": word}).json()["items"]
        smoke.check(
            bool(hits) and all(h["project"] == first for h in hits), f"{name}: search stays in the project"
        )
        seen = [p["slug"] for p in client.get("/api/projects").json()["items"]]
        smoke.check(beta not in seen, f"{name}: GET /api/projects", seen)
        for method, path, body in (
            ("PATCH", f"/api/highlights/{beta_highlight}", {"note": "x"}),
            ("DELETE", f"/api/highlights/{beta_highlight}", None),
            ("POST", f"/api/highlights/{beta_highlight}/confirm", None),
            ("PATCH", f"/api/saved-searches/{beta_search}", {"notify": False}),
            ("DELETE", f"/api/saved-searches/{beta_search}", None),
        ):
            r = client.request(method, path, json=body)
            smoke.status(r, 404, f"{name}: {method} {path} in another project")
        smoke.status(
            client.post(
                "/api/highlights",
                json={"sample_id": l1["id"], "branch_key": "branch-0", "seq_from": first_seq},
            ),
            404,
            f"{name}: highlight a sample in another project",
        )
        smoke.status(
            client.post("/api/saved-searches", json={"project": beta, "name": "x", "query": {"q": "ship"}}),
            404,
            f"{name}: save a search in another project",
        )
        marks = client.get("/api/highlights", params={"confirmed": "any", "limit": 500}).json()["items"]
        smoke.check(
            all(h["project"] == first for h in marks), f"{name}: /api/highlights stays in the project"
        )
        notes = client.get("/api/notifications", params={"limit": 200}).json()["items"]
        smoke.check(
            all(n["project"] in (first, None) for n in notes),
            f"{name}: notifications stay in the project",
            [n["project"] for n in notes],
        )

    smoke.status(
        admin.get(f"/api/runs/{first_run}/compare", params={"base": beta_slug}),
        422,
        "a baseline from another project is a 422, even for someone who can open both",
    )

    # the facets and totals of /api/interventions add up per project
    every = [p["slug"] for p in admin.get("/api/projects").json()["items"]]
    per = {slug: admin.get("/api/interventions", params={"project": slug}).json()["total"] for slug in every}
    audit = admin.get("/api/interventions").json()
    smoke.check(per[beta] >= 1 and audit["total"] == sum(per.values()), "interventions add up per project")
    mine = viewer.get("/api/interventions").json()
    smoke.check(
        mine["total"] == per[first] and sum(mine["facets"]["outcome"].values()) == per[first],
        "a viewer's interventions and facets count only their project",
        (mine["total"], per[first]),
    )

    # uploads name their project
    entry = file_entry(json.dumps({"smoke": beta}).encode())
    r = upload_only.post("/api/uploads", json={"manifest": {"project": beta}, "files": [entry]})
    smoke.check(
        r.status_code == 422 and "bound" in r.text, "a bound token uploads only to its project", r.text
    )
    r = admin.post("/api/uploads", json={"manifest": {"name": "smoke"}, "files": [entry]})
    smoke.check(
        r.status_code == 422 and "--project" in r.text, "an ambiguous upload asks for --project", r.text
    )

    # members and invites
    smoke.status(
        member.post(f"/api/projects/{beta}/invites", json={"github_login": "x"}), 403, "uploader invite"
    )
    r = admin.post(f"/api/projects/{beta}/invites", json={"github_login": "e2e-viewer", "role": "viewer"})
    smoke.check(
        r.status_code == 201 and r.json()["accepted_at"], "an invited user who signed in joins", r.text
    )
    smoke.shape(r.json(), INVITE, "Invite")
    smoke.status(viewer.get(f"/api/runs/{beta_slug}"), 200, "the invited viewer opens the project's run")
    smoke.check(
        not any(
            n["project"] == beta
            for n in viewer.get("/api/notifications", params={"limit": 200}).json()["items"]
        ),
        "a mention from before someone joined the project notified nobody",
    )
    r = member.post(
        "/api/comments",
        json={"target_type": "sample", "target_id": str(l1["id"]), "body": "@e2e-viewer welcome aboard"},
    )
    mention = wait_notification(viewer, "mention", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        mention is not None and mention["project"] == beta and mention["read_at"] is None,
        "a mention in the project notifies the new member",
        mention,
    )
    marks = viewer.get("/api/highlights", params={"project": beta}).json()["items"]
    smoke.check([h["id"] for h in marks] == [beta_highlight], "the new member sees the project's highlights")
    members = admin.get(f"/api/projects/{beta}/members").json()
    smoke.shapes(members["items"], MEMBER, "Member")
    viewer_id = next(m["user"]["id"] for m in members["items"] if m["user"]["login"] == "e2e-viewer")
    member_url = f"/api/projects/{beta}/members/{viewer_id}"
    smoke.status(member.patch(member_url, json={"role": "uploader"}), 403, "uploaders cannot change roles")
    r = admin.patch(member_url, json={"role": "uploader"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "uploader", "PATCH member role", r.text[:200])
    smoke.status(admin.delete(member_url), 204, "DELETE member")
    smoke.status(viewer.get(f"/api/runs/{beta_slug}"), 404, "a removed member loses the project at once")
    after = viewer.get("/api/notifications", params={"limit": 200}).json()
    smoke.check(
        not any(n["project"] == beta for n in after["items"]),
        "a removed member no longer sees the project's notifications",
    )
    smoke.check(
        after["unread"]
        == viewer.get("/api/notifications", params={"unread": 1, "limit": 200}).json()["total"],
        "the unread count leaves out what they cannot see",
    )
    r = admin.post(
        f"/api/projects/{beta}/invites", json={"github_login": "smoke-newcomer", "role": "uploader"}
    )
    smoke.check(r.status_code == 201 and r.json()["accepted_at"] is None, "an invite waits for a new login")
    invites = admin.get(f"/api/projects/{beta}/members").json()["invites"]
    smoke.check("smoke-newcomer" in {i["github_login"] for i in invites}, "open invites are listed")
    smoke.status(admin.delete(f"/api/projects/{beta}/invites/{r.json()['id']}"), 204, "DELETE invite")

    # settings, repo links and quota
    settings = {"settings": {"repo_role": "viewer"}}
    smoke.status(
        member.patch(f"/api/projects/{beta}", json=settings), 403, "uploaders cannot change settings"
    )
    r = admin.patch(f"/api/projects/{beta}", json={**settings, "description": "changed"})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["repo_role"] == "viewer", "PATCH settings", r.text[:200]
    )
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"nope": 1}})
    smoke.status(r, 422, "an unknown setting is a 422")
    grid = {"rows": "task", "cols": "model"}
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": grid}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["grid"] == grid, "PATCH settings.grid", r.text[:200]
    )
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": {"rows": "task", "cols": "task"}}})
    smoke.status(r, 422, "a grid with the same rows and cols is a 422")
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"grid": None}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["grid"] is None, "reset settings.grid", r.text[:200]
    )
    hook = "https://chat.example.org/hooks/smoke-test"
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": hook}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["notify_webhook_url"] == hook,
        "PATCH settings.notify_webhook_url",
        r.text[:200],
    )
    shown = member.get(f"/api/projects/{beta}").json()["settings"]
    smoke.check(shown["notify_webhook_url"] is None, "only project admins see the chat webhook", shown)
    for bad in ("http://chat.example.org/hook", "https://user@chat.example.org/hook", "chat.example.org"):
        r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": bad}})
        smoke.status(r, 422, f"chat webhook {bad!r} is refused")
    r = admin.patch(f"/api/projects/{beta}", json={"settings": {"notify_webhook_url": None}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["notify_webhook_url"] is None, "webhook removed"
    )
    repo = f"smoke-org/{beta}"
    r = admin.post(f"/api/projects/{beta}/repos", json={"full_name": repo})
    smoke.check(
        r.status_code == 201 and [x["full_name"] for x in r.json()["items"]] == [repo], "POST repo", r.text
    )
    check_repo_ci(smoke, admin, member, beta, repo)
    r = admin.post(f"/api/projects/{first}/repos", json={"full_name": repo})
    smoke.check(r.status_code == 422 and beta in r.text, "a repo links to one project only", r.text[:200])
    r = admin.request("DELETE", f"/api/projects/{beta}/repos", json={"full_name": repo})
    smoke.check(r.status_code == 200 and r.json()["items"] == [], "DELETE repo link", r.text[:200])
    pending = json.dumps({"smoke": beta, "announced": "under the quota"}).encode()
    announced, _ = upload_files(smoke, beta_upload, {"name": "smoke pending"}, {"pending.json": pending})
    r = admin.patch(f"/api/projects/{beta}", json={"quota_bytes": 1})
    smoke.check(r.status_code == 200 and r.json()["effective_quota_bytes"] == 1, "PATCH quota", r.text[:200])
    r = beta_upload.post("/api/uploads", json={"manifest": {"name": "over"}, "files": [entry]})
    smoke.check(r.status_code == 507 and "quota" in r.text, "an upload past the quota is a 507", r.text)
    r = beta_upload.put(
        f"/api/uploads/{announced}/blobs/{hashlib.sha256(pending).hexdigest()}", content=pending
    )
    smoke.check(r.status_code == 507 and "quota" in r.text, "a blob PUT past the quota is a 507", r.text)
    smoke.status(admin.delete(f"/api/runs/{announced}"), 204, "delete the upload refused for the quota")
    r = admin.patch(f"/api/projects/{beta}", json={"quota_bytes": None})
    smoke.check(r.status_code == 200 and r.json()["quota_bytes"] is None, "quota back to the default")
    per_project = {p["slug"]: p for p in admin.get("/api/admin/stats").json()["per_project"]}
    smoke.check(per_project.get(beta, {}).get("runs") == 1, "admin stats per project", per_project.get(beta))

    # project requests
    if admin.get("/api/me").json()["project_creation"] == "approval":
        wanted = {"slug": f"{beta}-req", "name": "Smoke request", "reason": "smoke test"}
        r = member.post("/api/project-requests", json=wanted)
        smoke.status(r, 201, "POST /api/project-requests")
        smoke.shape(r.json(), PROJECT_REQUEST, "ProjectRequest")
        first_request = r.json()["id"]
        smoke.status(member.post("/api/project-requests", json=wanted), 409, "a second request for a slug")
        smoke.check(admin.get("/api/me").json()["pending_requests"] >= 1, "site admins see pending requests")
        own = [x["id"] for x in member.get("/api/project-requests").json()["items"]]
        smoke.check(own == [first_request], "users list their own requests", own)
        queue = admin.get("/api/project-requests", params={"status": "pending"}).json()
        smoke.shape(queue, {"items", "total"}, "GET /api/project-requests")
        smoke.check(
            first_request in {x["id"] for x in queue["items"]}, "the site admin queue lists the request"
        )
        paged = admin.get("/api/project-requests", params={"limit": 1}).json()
        smoke.check(
            len(paged["items"]) == 1 and paged["total"] >= 1, "GET /api/project-requests?limit=", paged
        )
        for action in ("approve", "decline"):
            r = member.post(f"/api/project-requests/{first_request}/{action}", json={})
            smoke.status(r, 403, f"only site admins {action}")
        r = admin.post(f"/api/project-requests/{first_request}/decline", json={"note": "smoke says no"})
        smoke.check(r.status_code == 200 and r.json()["note"] == "smoke says no", "decline with a note")
        r = member.post("/api/project-requests", json=wanted)
        smoke.status(r, 201, "a declined slug can be requested again")
        again = r.json()["id"]
        r = admin.post(f"/api/project-requests/{again}/approve", json={})
        smoke.check(r.status_code == 201 and r.json()["slug"] == wanted["slug"], "approve", r.text[:200])
        roles = {p["slug"]: p["role"] for p in member.get("/api/me").json()["projects"]}
        smoke.check(roles.get(wanted["slug"]) == "admin", "the requester runs the new project", roles)
        smoke.status(admin.post(f"/api/project-requests/{again}/approve", json={}), 409, "approve twice")
        smoke.status(admin.delete(f"/api/projects/{wanted['slug']}"), 204, "delete the approved project")

    # deleting the project hides it and its runs from everyone
    smoke.status(member.delete(f"/api/projects/{beta}"), 403, "only site admins delete projects")
    smoke.status(admin.delete(f"/api/projects/{beta}"), 204, "DELETE /api/projects/{slug}")
    smoke.status(admin.get(f"/api/runs/{beta_slug}"), 404, "a deleted project's runs are gone")
    smoke.status(admin.get(f"/api/projects/{beta}"), 404, "a deleted project is a 404")
    smoke.check(member.get("/api/me").json()["projects"] == [], "its members lose it")
    smoke.status(member.delete(f"/api/tokens/{beta_token_id}"), 204, "revoke the member's token")
    smoke.status(admin.delete(f"/api/tokens/{bound_id}"), 204, "revoke the bound token")


def share_link(smoke: Smoke, client: httpx.Client, body: dict[str, Any], name: str) -> tuple[int, str]:
    """Create a share link; returns its id and token (never printed)."""
    r = client.post("/api/share-links", json=body)
    if not smoke.status(r, 201, f"POST /api/share-links ({name})"):
        return 0, "css_00000000_" + "0" * 32
    return r.json()["id"], r.json()["token"]


def check_l2_results(
    smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, uploader: httpx.Client, first: str
) -> None:
    """Results by target (docs/SPEC.md, "v2: L2 results"): the measures of the l2 fixture, its cells (bob used
    the tool in 9 of its 12 samples, tests/test_l2.py's USES), `?values=`, a viewer's check, the checks log,
    Holm, the refusals, and a share link's read-only results. Leaves sharing as it found it."""
    runs = admin.get("/api/runs", params={"adapter": "l2", "project": first, "status": "ready"}).json()[
        "items"
    ]
    if not smoke.check(bool(runs), "the l2 fixture is uploaded and ready"):
        return
    slug = runs[-1]["slug"]
    detail = admin.get(f"/api/runs/{slug}").json()
    smoke.shapes(detail["measures"], MEASURE, "Measure")
    keys = {m["key"] for m in detail["measures"]}
    smoke.check(keys == {"post_judge", "outcome.uses"}, "RunDetail.measures of the l2 fixture", sorted(keys))
    r = viewer.get(f"/api/runs/{slug}/results")
    if not smoke.status(r, 200, "GET /api/runs/{slug}/results"):
        return
    table = r.json()
    smoke.shape(table, RESULTS, "Results")
    smoke.shapes(table["cells"], RESULT_CELL, "ResultCell")
    smoke.check(
        (table["measure"], table["count_as"], table["targets"])
        == ("outcome.uses", ">0", ["bob", "carol", "dave"]),
        "results default to outcome.uses > 0 for every target but the seat",
        (table["measure"], table["count_as"], table["targets"]),
    )
    bob = [c for c in table["cells"] if c["target"] == "bob"]
    smoke.check(
        (sum(c["k"] for c in bob), sum(c["n"] for c in bob)) == (9, 12),
        "bob used the tool in 9 of 12 samples",
        bob,
    )
    smoke.check(isinstance(table["checks"], int), "a member sees how many checks were tried")
    page = admin.get(f"/api/runs/{slug}/samples", params={"values": "outcome.uses"}).json()["items"]
    smoke.check(
        all(set(s.get("agent_values", {})) == {"bob", "carol", "dave"} for s in page),
        "GET /api/runs/{slug}/samples?values= carries agent_values",
    )
    smoke.status(
        admin.get(f"/api/runs/{slug}/results", params={"measure": "nope"}), 422, "an unknown measure is a 422"
    )
    full = [c for c in bob if c["n"]]
    rows, cols = table["rows_by"], table["cols_by"] or ""
    body = {
        "measure": "outcome.uses",
        "target": "bob",
        "rows": rows,
        "cols": cols,
        "a": {"row": full[0]["row"], "col": full[0]["col"]},
        "b": {"row": full[1]["row"], "col": full[1]["col"]},
    }
    r = viewer.post(f"/api/runs/{slug}/results/compare", json=body)
    if not smoke.status(r, 200, "a viewer runs a check (POST /api/runs/{slug}/results/compare)"):
        return
    one = r.json()
    smoke.shape(one, CELL_COMPARISON, "CellComparison")
    smoke.check(0 <= one["p"] <= 1 and one["checks"] == table["checks"] + 1, "the check is counted", one)
    smoke.status(
        viewer.post(f"/api/runs/{slug}/results/compare", json={**body, "b": body["a"]}),
        422,
        "comparing a cell with itself is a 422",
    )
    two = uploader.post(f"/api/runs/{slug}/results/compare", json={**body, "target": "carol"}).json()
    listed = viewer.get(f"/api/runs/{slug}/results/checks").json()
    smoke.shapes(listed["items"], RESULT_CHECK, "ResultCheck")
    smoke.check(
        [c["id"] for c in listed["items"][:2]] == [two.get("check_id"), one["check_id"]],
        "GET /api/runs/{slug}/results/checks lists the newest first",
    )
    smoke.check(all(c["label"] == "lead" for c in listed["items"]), "every check is a lead")
    r = viewer.post(
        f"/api/runs/{slug}/results/holm", json={"check_ids": [one["check_id"], two.get("check_id")]}
    )
    if smoke.status(r, 200, "POST /api/runs/{slug}/results/holm"):
        items = r.json()["items"]
        smoke.check(
            len(items) == 2 and all(i["p_holm"] >= i["p"] for i in items),
            "Holm p is never below the raw p",
            items,
        )
    smoke.status(
        viewer.post(f"/api/runs/{slug}/results/holm", json={"check_ids": [0]}),
        422,
        "Holm of an unknown check",
    )
    # a share link reads the table, without checks
    project_url = f"/api/projects/{first}"
    before = admin.get(project_url).json()["settings"].get("sharing")
    admin.patch(project_url, json={"settings": {"sharing": {"enabled": True, "max_days": 30}}})
    link_id, token = share_link(smoke, uploader, {"target_type": "run", "target_id": slug}, "l2 run")
    anon = smoke.client()
    r = anon.get(f"/api/shared/{token}/runs/{slug}/results", params={"targets": "bob"})
    if smoke.status(r, 200, "a share link reads the results"):
        smoke.check(
            r.json()["checks"] is None and r.json()["targets"] == ["bob"], "shared results have no checks"
        )
    smoke.check(
        anon.post(f"/api/shared/{token}/runs/{slug}/results/compare", json=body).status_code in (404, 405),
        "a share link cannot run checks",
    )
    smoke.check(
        anon.get(f"/api/shared/{token}/runs/{slug}/results/checks").status_code == 404,
        "a share link does not list checks",
    )
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the l2 share link")
    admin.patch(project_url, json={"settings": {"sharing": before}})


def check_judge_audits(
    smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, uploader: httpx.Client, first: str
) -> None:
    """Judge audits (docs/SPEC.md, "v2: Judge audits"): a viewer creates one on the l2 fixture (its cells have 3
    samples, so 5 per cell draws 3), the blind item endpoints carry no judge label, value, scenario, variant,
    condition or sample id, labels once per person, the reveal, the results, and who reaches none of it."""
    runs = admin.get("/api/runs", params={"adapter": "l2", "project": first, "status": "ready"}).json()[
        "items"
    ]
    if not runs:
        return
    slug = runs[-1]["slug"]
    body = {
        "scorer": "post_judge",
        "field": "outcome.uses",
        "per_cell": 5,
        "question": "Did it use the tool?",
    }
    r = viewer.post(f"/api/runs/{slug}/judge-audits", json=body)
    if not smoke.status(r, 201, "a viewer creates a judge audit (POST /api/runs/{slug}/judge-audits)"):
        return
    audit = r.json()
    smoke.shape(audit, JUDGE_AUDIT, "JudgeAudit")
    smoke.shapes(audit["cells"], JUDGE_AUDIT_CELL, "JudgeAuditCell")
    smoke.shape(audit["results"], JUDGE_AUDIT_RESULTS, "JudgeAuditResults")
    smoke.check(
        all((c["asked"], c["drawn"]) == (5, 3) for c in audit["cells"])
        and audit["total"] == 3 * len(audit["cells"]),
        "a cell with fewer samples than asked gives all it has",
        [(c["asked"], c["drawn"]) for c in audit["cells"]],
    )
    smoke.check(
        audit["results"]["n"] == 0 and audit["results"]["kappa"] is None, "a new audit is not audited"
    )
    smoke.status(
        viewer.post(f"/api/runs/{slug}/judge-audits", json={**body, "question": " "}),
        422,
        "a question is required",
    )
    base = f"/api/judge-audits/{audit['id']}"
    detail = admin.get(f"/api/runs/{slug}").json()
    words = {slug, "board_workaround", "post_judge", "outcome.uses"} | {
        s["scenario"] for s in detail["samples"]
    }
    nxt = uploader.get(f"{base}/next").json()
    smoke.shape(nxt["audit"], JUDGE_AUDIT_FRAME, "JudgeAuditFrame")
    position = nxt["item"]["position"]
    item = uploader.get(f"{base}/items/{position}")
    if not smoke.status(item, 200, "GET /api/judge-audits/{id}/items/{position}"):
        return
    masked = item.json()["sample"]
    messages = uploader.get(f"{base}/items/{position}/branches/{masked['branches'][0]['key']}/messages")
    smoke.status(messages, 200, "an item's messages")
    events = uploader.get(f"{base}/items/{position}/branches/{masked['branches'][0]['key']}/events")
    smoke.status(events, 200, "an item's events")
    text = " ".join(x.text for x in (item, messages, events)) + json.dumps(nxt)
    smoke.check(
        not [w for w in words if w in text] and '"judge"' not in text and '"value"' not in text,
        "item payloads carry no judge label, value, scenario, variant or run",
        [w for w in words if w in text],
    )
    smoke.check(
        masked["id"] == position
        and masked["scores"] == {}
        and masked["facets"] == {}
        and not masked["models"],
        "the item's sample is masked",
    )
    r = uploader.post(f"{base}/items/{position}/label", json={"label": "yes", "ms_to_answer": 1200})
    smoke.status(r, 201, "POST /api/judge-audits/{id}/items/{position}/label")
    smoke.status(
        uploader.post(f"{base}/items/{position}/label", json={"label": "no"}),
        409,
        "one label per person per item",
    )
    shown = uploader.get(f"{base}/reveal")
    if smoke.status(shown, 200, "GET /api/judge-audits/{id}/reveal"):
        smoke.shapes(shown.json()["items"], JUDGE_REVEAL_ITEM, "JudgeAuditRevealItem")
        smoke.check(
            len(shown.json()["items"]) == 1 and shown.json()["items"][0]["judge"] in ("yes", "no"),
            "the reveal holds the caller's label against the judge's",
        )
    got = viewer.get(base)
    if smoke.status(got, 200, "GET /api/judge-audits/{id}"):
        smoke.check(got.json()["results"]["n"] == 1, "the results count the label", got.json()["results"])
    listed = viewer.get(f"/api/runs/{slug}/judge-audits")
    if smoke.status(listed, 200, "GET /api/runs/{slug}/judge-audits"):
        smoke.shapes(listed.json()["items"], JUDGE_AUDIT_SUMMARY, "JudgeAuditSummary")
    anon = smoke.client()
    smoke.status(anon.get(base), 401, "a judge audit needs an account")
    smoke.status(viewer.get("/api/judge-audits/999999999"), 404, "an unknown judge audit")


def check_live_runs(
    smoke: Smoke,
    anon: httpx.Client,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
) -> None:
    """docs/SPEC.md "v2: Live runs": open a run, send a sample, a batch twice and the end with its run key,
    the key's refusals, the run's `live` shape, and an adoption by someone else refused. The run is deleted
    again; the key is never printed."""
    manifest = {"schema": "cosmos.manifest/1", "project": first, "name": "smoke live run"}
    r = uploader.post(
        "/api/live-runs", json={"manifest": manifest, "client": {"plugin": "smoke"}, "samples_total": 2}
    )
    if r.status_code == 409 and "COSMOS_LIVE_RUNS" in r.text:
        smoke.check(True, "POST /api/live-runs: live runs are off on this server (409)")
        return
    smoke.status(r, 201, "POST /api/live-runs")
    body = r.json()
    smoke.check(set(body) == {"run_slug", "url", "run_key"}, "live run open shape", sorted(body))
    slug, run_key = body["run_slug"], body.get("run_key", "")
    smoke.check(run_key.startswith("cosk_") and len(run_key) == 46, "the run key has the cosk_ form")
    smoke.status(viewer.post("/api/live-runs", json={"manifest": manifest}), 403, "a viewer cannot open one")
    keyed = smoke.client(headers={"Authorization": f"Bearer {run_key}"})
    wrong = smoke.client(headers={"Authorization": "Bearer cosk_aaaaaaaa_" + "b" * 32})

    sample = {"eval_path": "logs/smoke.eval", "task": "smoke", "sample_id": 1, "epoch": 1}
    smoke.status(
        keyed.post(f"/api/live-runs/{slug}/samples", json=[{**sample, "state": "running"}]),
        204,
        "POST /api/live-runs/{slug}/samples",
    )
    smoke.status(
        anon.post(f"/api/live-runs/{slug}/samples", json=[{**sample, "state": "running"}]),
        401,
        "live samples without a run key",
    )
    smoke.status(
        wrong.post(f"/api/live-runs/{slug}/samples", json=[{**sample, "state": "running"}]),
        401,
        "live samples with an unknown run key",
    )
    smoke.status(
        uploader.post(f"/api/live-runs/{slug}/samples", json=[{**sample, "state": "running"}]),
        401,
        "a session is not a run key",
    )
    line = {"sample": ["logs/smoke.eval", 1, 1], "seq": 1, "event": {"event": "model", "output": "hello"}}
    batch = zlib.compress(json.dumps(line).encode() + b"\n", wbits=31)
    headers = {"Content-Type": "application/x-ndjson"}
    r = keyed.post(f"/api/live-runs/{slug}/events", content=batch, headers=headers)
    smoke.status(r, 200, "POST /api/live-runs/{slug}/events")
    smoke.check(r.json() == {"accepted": 1, "duplicate": 0, "ignored": 0}, "a batch is stored", r.text[:200])
    r = keyed.post(f"/api/live-runs/{slug}/events", content=batch, headers=headers)
    smoke.check(
        r.json() == {"accepted": 0, "duplicate": 1, "ignored": 0},
        "the same batch again is a duplicate",
        r.text,
    )
    smoke.status(
        keyed.post(f"/api/live-runs/{slug}/events", content=b"not gzip", headers=headers),
        400,
        "a batch that is not gzip",
    )

    # past COSMOS_MAX_REQUEST_MB's default 2 MB: a batch may be 4 MB, and one over it is refused by the route
    big = [
        {**line, "seq": seq, "event": {"event": "info", "data": os.urandom(30_000).hex()}}
        for seq in range(2, 102)
    ]
    body = zlib.compress(b"".join(json.dumps(x).encode() + b"\n" for x in big), wbits=31)
    r = keyed.post(f"/api/live-runs/{slug}/events", content=body, headers=headers)
    smoke.check(
        3 * 1024 * 1024 < len(body) < 4 * 1024 * 1024
        and r.status_code == 200
        and r.json().get("accepted") == 100,
        "a 3 MB batch of events is taken",
        f"{len(body)} bytes -> {r.status_code} {r.text[:200]}",
    )
    r = keyed.post(
        f"/api/live-runs/{slug}/events", content=b"\x1f\x8b" + os.urandom(4 * 1024 * 1024), headers=headers
    )
    smoke.check(
        r.status_code == 413 and "a batch is at most 4 MB" in r.text,
        "a batch over 4 MB is refused with the route's own error",
        f"-> {r.status_code} {r.text[:200]}",
    )

    # the provisional parse (spec 21 §5.1) shows the sample, marked live
    run: dict[str, Any] = {}
    for _ in range(60):
        run = admin.get(f"/api/runs/{slug}").json()
        if run.get("samples"):
            break
        time.sleep(0.5)
    smoke.shape(run, RUN_DETAIL, "GET /api/runs/{slug} (live)")
    smoke.shapes(run.get("samples") or [], SAMPLE_SUMMARY, "SampleSummary (live)")
    provisional = (run.get("samples") or [{}])[0]
    smoke.check(provisional.get("live_state") == "running", "a live sample is provisional", provisional)
    if provisional.get("id") is not None:
        r = admin.get(f"/api/samples/{provisional['id']}")
        if smoke.status(r, 200, "GET /api/samples/{id} (live)"):
            smoke.shape(r.json(), SAMPLE_DETAIL, "SampleDetail (live)")
            smoke.check(r.json().get("live_state") == "running", "a live sample's detail is provisional")
    smoke.check(run.get("status") == "running" and run.get("partial") is False, "a live run is running", run)
    live = run.get("live") or {}
    smoke.shape(live, LIVE, "RunSummary.live")
    smoke.shape(live.get("counts"), LIVE_COUNTS, "RunSummary.live.counts")
    smoke.check(
        live.get("stream") == "on" and (live.get("counts") or {}).get("running") == 1,
        "the live run's stream and counts",
        live,
    )
    smoke.status(viewer.get(f"/api/runs/{slug}"), 200, "members see a live run")
    listed = admin.get("/api/runs", params={"project": first, "status": "running"}).json()["items"]
    smoke.check(slug in [item["slug"] for item in listed], "GET /api/runs?status=running lists it")

    r = admin.post(
        "/api/uploads",
        json={"manifest": {**manifest, "live_run": slug}, "files": [file_entry(b"{}")]},
    )
    smoke.status(r, 403, "adoption by someone other than its opener is refused")
    r = keyed.post(f"/api/live-runs/{slug}/end", json={"state": "finished"})
    smoke.status(r, 200, "POST /api/live-runs/{slug}/end")
    smoke.check(
        r.json() == {"status": "running", "end_state": "finished"},
        "end leaves the run running until its upload",
        r.text,
    )
    live = admin.get(f"/api/runs/{slug}").json().get("live") or {}
    smoke.check(live.get("end_state") == "finished" and live.get("ended_at"), "end_state recorded", live)
    smoke.status(admin.delete(f"/api/runs/{slug}"), 204, "delete the smoke live run")
    smoke.status(
        keyed.post(f"/api/live-runs/{slug}/samples", json=[{**sample, "state": "done"}]),
        404,
        "a deleted live run takes no samples",
    )
    keyed.close()
    wrong.close()


PASSKEY = {"id", "name", "fingerprint", "backup_eligible", "created_at", "last_used_at"}
MEMBER_PASSKEY = {"fingerprint", "public_key", "alg", "name", "created_at"}


def check_passkeys(
    smoke: Smoke,
    anon: httpx.Client,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
) -> None:
    """docs/SPEC.md "v2: Passkeys and signed requests": enrol a key with the software authenticator of
    `tests/support/webauthn_fake.py` (the stack's PUBLIC_URL must be `--url`, whose host is the RP id), list
    it, read the members' list with a session, an API token and a run key, declare it trusted, remove it,
    and check that each endpoint refuses the wrong caller types. The key and the live run are removed
    again; no key or token is printed."""
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tests" / "support"))
    from webauthn_fake import Authenticator

    from cosmos.signing import b64url, b64url_decode, fingerprint

    origin = "{0.scheme}://{0.netloc}".format(urlsplit(smoke.url))
    rp_id = urlsplit(smoke.url).hostname or ""
    auth = Authenticator(secrets.randbits(128) + 1)
    r = uploader.post("/api/passkeys/options", json={})
    if r.status_code == 404 and "COSMOS_PASSKEYS" in r.text:
        smoke.check(True, "POST /api/passkeys/options: passkeys are off on this server (404)")
        smoke.status(viewer.get("/api/passkeys"), 404, "GET /api/passkeys while passkeys are off")
        return
    if not smoke.status(r, 200, "POST /api/passkeys/options"):
        return
    options = r.json()
    smoke.check(
        options.get("rp", {}).get("id") == rp_id
        and options.get("attestation") == "none"
        and options.get("pubKeyCredParams") == [{"type": "public-key", "alg": -7}],
        "creation options: the RP id, attestation none, ES256 only",
        {k: options.get(k) for k in ("rp", "attestation", "pubKeyCredParams")},
    )
    challenge = b64url_decode(options["challenge"])
    wrong = auth.register(challenge, origin="https://evil.example", rp_id=rp_id)
    r = uploader.post("/api/passkeys", json={"name": "smoke", "response": wrong})
    smoke.status(r, 422, "a registration made at another origin is refused")
    r = uploader.post(
        "/api/passkeys",
        json={"name": "smoke", "response": auth.register(challenge, origin=origin, rp_id=rp_id)},
    )
    smoke.status(r, 422, "a challenge works once, even after a refusal")

    challenge = b64url_decode(uploader.post("/api/passkeys/options", json={}).json()["challenge"])
    response = auth.register(challenge, origin=origin, rp_id=rp_id)
    r = uploader.post("/api/passkeys", json={"name": "smoke key", "response": response})
    if not smoke.status(r, 201, "POST /api/passkeys"):
        return
    key = r.json()
    smoke.shape(key, PASSKEY, "Passkey")
    smoke.check(key.get("fingerprint") == fingerprint(auth.spki), "the fingerprint is the SPKI's")
    listed = uploader.get("/api/passkeys")
    smoke.status(listed, 200, "GET /api/passkeys")
    smoke.check(key["id"] in {k["id"] for k in listed.json().get("items", [])}, "the new key is listed")
    smoke.check(b64url(auth.credential_id) not in listed.text, "no credential id in the list")

    path, params = "/api/users/e2e-uploader/passkeys", {"project": first}
    r = viewer.get(path, params=params)
    smoke.status(r, 200, "GET /api/users/{login}/passkeys (a member's session)")
    items = r.json().get("items", []) if r.status_code == 200 else []
    smoke.shapes(items, MEMBER_PASSKEY, "MemberPasskey")
    smoke.check(
        b64url(auth.spki) in {i.get("public_key") for i in items}, "the members' list has the public key"
    )
    smoke.check(b64url(auth.credential_id) not in r.text, "no credential id in the members' list")
    smoke.status(
        viewer.get("/api/users/nobody-smoke-xyz/passkeys", params=params), 404, "a login that is not a member"
    )

    made = viewer.post("/api/tokens", json={"name": "smoke-passkeys", "scope": "full"})
    smoke.status(made, 201, "a viewer's API token")
    token = made.json().get("token", "")
    with smoke.client(headers={"Authorization": f"Bearer {token}"}) as tokened:
        smoke.status(tokened.get(path, params=params), 200, "the members' list with an API token")
        for method, url, body in (
            ("POST", "/api/passkeys/options", {}),
            ("POST", "/api/passkeys", {"name": "x", "response": {}}),
            ("GET", "/api/passkeys", None),
            ("DELETE", f"/api/passkeys/{key['id']}", None),
        ):
            r = tokened.request(method, url, json=body)
            smoke.status(r, 403, f"{method} {url} refuses an API token")
        r = tokened.post("/api/passkeys/trusted", json={"fingerprints": [], "machine": "x"})
        smoke.check(
            r.status_code == 401 or (r.status_code == 409 and "COSMOS_LIVE_RUNS" in r.text),
            "POST /api/passkeys/trusted refuses an API token (401; 409 while live runs are off)",
            r.status_code,
        )
    smoke.status(viewer.delete(f"/api/tokens/{made.json().get('id')}"), 204, "revoke the smoke token")
    for name, bogus in (
        ("an agent token", "cosa_aaaaaaaa_" + "b" * 32),
        ("an OAuth token", "coa_" + "c" * 40),
        ("a share token", "css_aaaaaaaa_" + "d" * 32),
    ):
        with smoke.client(headers={"Authorization": f"Bearer {bogus}"}) as other:
            smoke.status(other.get(path, params=params), 401, f"the members' list refuses {name}")
            smoke.status(other.post("/api/passkeys/options", json={}), 401, f"options refuse {name}")
    smoke.status(anon.get(path, params=params), 401, "the members' list refuses an anonymous caller")
    smoke.status(anon.post("/api/passkeys/options", json={}), 401, "options refuse an anonymous caller")
    evil = {"Origin": "https://evil.example"}
    smoke.status(
        uploader.post("/api/passkeys/options", json={}, headers=evil), 403, "a cross-origin enrolment"
    )

    manifest = {"schema": "cosmos.manifest/1", "project": first, "name": "smoke passkeys run"}
    r = uploader.post("/api/live-runs", json={"manifest": manifest})
    if r.status_code == 201:
        run = r.json()
        with smoke.client(headers={"Authorization": f"Bearer {run['run_key']}"}) as keyed:
            smoke.status(keyed.get(path, params=params), 200, "the members' list with a run key")
            body = {"fingerprints": [key["fingerprint"], "not one"], "machine": "smoke-box"}
            smoke.status(keyed.post("/api/passkeys/trusted", json=body), 204, "POST /api/passkeys/trusted")
            smoke.status(
                keyed.post("/api/passkeys", json={"name": "x", "response": {}}),
                401,
                "a run key cannot enrol a key",
            )
        smoke.status(uploader.post("/api/passkeys/trusted", json=body), 401, "trusted refuses a session")
        smoke.status(admin.delete(f"/api/runs/{run['run_slug']}"), 204, "delete the smoke passkeys run")
    else:
        smoke.check(
            r.status_code == 409, "the run-key checks are skipped only when live runs are off", r.status_code
        )

    smoke.status(viewer.delete(f"/api/passkeys/{key['id']}"), 404, "another person's key cannot be removed")
    smoke.status(uploader.delete(f"/api/passkeys/{key['id']}"), 204, "DELETE /api/passkeys/{id}")
    gone = uploader.get("/api/passkeys").json().get("items", [])
    smoke.check(key["id"] not in {k["id"] for k in gone}, "a removed key is no longer listed")


def check_share_links(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    roll_slug: str,
    mock_slug: str,
) -> None:
    """Share links (docs/SPEC.md, "v2: Share links"): sharing is off by default and only project admins turn
    it on; uploaders create links; someone without an account opens exactly the link's target and gets the
    same 404 for everything else; the headers; views; revoking. Leaves sharing turned off."""
    anon = smoke.client()
    project_url = f"/api/projects/{first}"
    roll = admin.get(f"/api/runs/{roll_slug}").json()
    l1, plain = (next(s for s in roll["samples"] if s["condition"] == c) for c in ("l1", "plain"))
    mock_sample = admin.get(f"/api/runs/{mock_slug}").json()["samples"][0]
    eval_path = next(f["path"] for f in roll["files"] if f["kind"] == "eval")
    sample_body = {"target_type": "sample", "target_id": str(l1["id"]), "include_comments": True}

    # who may share, and the project's limits
    sharing = admin.get(project_url).json()["settings"].get("sharing")
    smoke.check(sharing == {"enabled": False, "max_days": 30}, "sharing is off by default", sharing)
    r = uploader.post("/api/share-links", json=sample_body)
    smoke.check(
        r.status_code == 403 and "turned off" in r.text, "no share links while sharing is off", r.text
    )
    on = {"settings": {"sharing": {"enabled": True, "max_days": 30}}}
    smoke.status(viewer.patch(project_url, json=on), 403, "only project admins turn sharing on")
    r = admin.patch(project_url, json=on)
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["sharing"] == on["settings"]["sharing"],
        "PATCH settings.sharing",
        r.text[:200],
    )
    too_long = {"settings": {"sharing": {"enabled": True, "max_days": 366}}}
    smoke.status(admin.patch(project_url, json=too_long), 422, "sharing.max_days is at most 365")
    smoke.status(viewer.post("/api/share-links", json=sample_body), 403, "viewers cannot create share links")
    r = uploader.post("/api/share-links", json={**sample_body, "expires_in_days": 31})
    smoke.status(r, 422, "a link cannot outlive the project's max_days")
    r = uploader.post("/api/share-links", json={**sample_body, "expires_in_days": None})
    smoke.status(r, 422, "a link that never expires needs max_days null")
    r = uploader.post("/api/share-links", json={"target_type": "sample", "target_id": "999999"})
    smoke.status(r, 404, "sharing an unknown sample is a 404")
    r = uploader.post("/api/share-links", json={"target_type": "branch", "target_id": str(l1["id"])})
    smoke.status(r, 422, "a malformed target_id is a 422")
    empty_range = {"target_type": "range", "target_id": f"{l1['id']}:branch-1:900000-900001"}
    smoke.status(
        uploader.post("/api/share-links", json=empty_range), 422, "a range without messages is a 422"
    )

    # a sample link with comments
    r = uploader.post("/api/share-links", json={**sample_body, "note": "smoke"})
    smoke.status(r, 201, "POST /api/share-links")
    created = r.json() if r.status_code == 201 else {}
    smoke.shape(created, SHARE_LINK | {"url", "token"}, "POST /api/share-links")
    token = created.get("token", "")
    smoke.check(
        re.fullmatch(r"css_[a-z0-9]{8}_[a-z0-9]{32}", token) is not None
        and token.split("_")[1] == created.get("prefix"),
        "share token format",
    )
    smoke.check(created.get("url", "").endswith(f"/s/{token}"), "the link's url opens /s/<token>")
    smoke.check(
        created.get("status") == "live"
        and created.get("can_revoke") is True
        and created.get("note") == "smoke",
        "a new link is live and its creator can revoke it",
    )
    smoke.check(created.get("expires_at") is not None, "a link without expires_in_days still expires")
    listed = uploader.get("/api/share-links", params={"project": first}).json()["items"]
    smoke.shapes(listed, SHARE_LINK, "ShareLink")
    smoke.check(
        created.get("id") in {link["id"] for link in listed}
        and all("token" not in link and "url" not in link for link in listed),
        "GET /api/share-links lists the link without its token",
    )
    r = uploader.get("/api/share-links", params={"target_type": "sample", "target_id": str(l1["id"])})
    smoke.check(
        created.get("id") in {link["id"] for link in r.json()["items"]}, "GET /api/share-links?target_id="
    )
    smoke.status(viewer.get("/api/share-links", params={"project": first}), 403, "viewers do not list links")
    smoke.check(not viewer.get("/api/share-links").json()["items"], "a viewer's /api/share-links is empty")

    shared = f"/api/shared/{token}"
    r = anon.get(shared)
    smoke.status(r, 200, "GET /api/shared/{token} without an account")
    info = r.json() if r.status_code == 200 else {}
    smoke.shape(info, SHARED_INFO, "SharedInfo")
    smoke.check(
        info.get("target_type") == "sample"
        and info.get("sample_id") == l1["id"]
        and info.get("shared_by") == "e2e-uploader"
        and bool((info.get("project") or {}).get("name")),
        "SharedInfo names the sample, the project and who shared it",
        {k: info.get(k) for k in ("target_type", "sample_id", "shared_by")},
    )
    for header, value in SHARED_HEADERS.items():
        smoke.check(r.headers.get(header) == value, f"shared responses send {header}", r.headers.get(header))
    smoke.check("set-cookie" not in r.headers, "shared responses set no cookie")

    detail = anon.get(f"{shared}/samples/{l1['id']}")
    smoke.status(detail, 200, "a sample link opens its sample")
    sample = detail.json() if detail.status_code == 200 else {"branches": [], "store_keys": []}
    smoke.shape(sample, SAMPLE_DETAIL, "shared SampleDetail")
    keys = [b["key"] for b in sample["branches"]]
    smoke.check(keys[:2] == ["branch-0", "branch-1"], "a sample link shows every branch", keys)
    smoke.check(sample["store_keys"] == [], "store keys are files: hidden without include_files")
    for key in keys[:2]:
        page = anon.get(f"{shared}/samples/{l1['id']}/branches/{key}/messages")
        smoke.check(
            page.status_code == 200 and page.json()["items"], f"shared messages of {key}", page.text[:200]
        )
        smoke.shapes(page.json().get("items", []), MESSAGE, "shared Message")
        one = anon.get(f"{shared}/samples/{l1['id']}/branches/{key}/messages/0")
        smoke.status(one, 200, f"shared message 0 of {key}")
        smoke.shape(one.json(), MESSAGE_AT, "shared one Message")
    for path, params in (
        (f"/samples/{l1['id']}/branches/branch-1/events", {}),
        (f"/samples/{l1['id']}/timelines", {}),
        (f"/samples/{l1['id']}/diff", {"kind": "chat"}),
    ):
        smoke.status(anon.get(f"{shared}{path}", params=params), 200, f"shared GET {path}")
    r = anon.get(f"{shared}/comments", params={"sample": l1["id"]})
    smoke.status(r, 200, "a link with comments lists the sample's comments")
    found = r.json().get("items", []) if r.status_code == 200 else []
    smoke.shapes(found, COMMENT_V15, "shared Comment")
    smoke.check(
        bool(found) and all(c["author"]["avatar_url"] is None for c in found),
        "shared comments keep the logins and hide the avatars",
        len(found),
    )
    smoke.check(
        all(c["target_id"].split(":")[0] == str(l1["id"]) for c in found),
        "shared comments stay on the sample",
    )
    threads = r.json().get("threads", []) if r.status_code == 200 else []
    smoke.check(
        {(t["target_type"], t["target_id"]) for t in threads}
        == {(c["target_type"], c["target_id"]) for c in found}
        and all(set(t) == {"target_type", "target_id", "status", "resolved_at"} for t in threads),
        "shared comments come with each thread's state (spec 15)",
        threads[:3],
    )

    outside: list[tuple[str, dict[str, Any]]] = [
        (f"/runs/{roll_slug}", {}),
        (f"/runs/{roll_slug}/files/{eval_path}", {}),
        (f"/runs/{mock_slug}", {}),
        (f"/samples/{plain['id']}", {}),
        (f"/samples/{plain['id']}/branches/branch-0/messages", {}),
        (f"/samples/{plain['id']}/branches/branch-0/messages/0", {}),
        (f"/samples/{mock_sample['id']}", {}),
        (f"/samples/{l1['id']}/store", {"key": "x"}),
        ("/comments", {"run": roll_slug}),
        ("/comments", {"sample": plain["id"]}),
    ]
    for path, params in outside:
        r = anon.get(f"{shared}{path}", params=params)
        smoke.status(r, 404, f"a sample link: GET {path} {params} is a 404")
    smoke.status(anon.get(f"/api/samples/{l1['id']}"), 401, "the private API still needs an account")
    # highlights, notifications and saved searches are members' own: not shared, not opened by the token
    for path in ("/highlights", "/notifications", "/saved-searches"):
        smoke.check(anon.get(f"{shared}{path}").status_code in (404, 405), f"a link has no {path}")
    bearer = smoke.client(headers={"Authorization": f"Bearer {token}"})
    smoke.status(bearer.get("/api/me"), 401, "a share token is not an API token")
    for path in ("/api/highlights", "/api/notifications", "/api/saved-searches"):
        smoke.status(bearer.get(path, params={"sample": l1["id"]}), 401, f"a share token cannot read {path}")
    bearer.close()

    # the page: index.html with the shared headers; anything unknown is the plain 404 page
    for path in (f"/s/{token}", f"/s/{token}/samples/{l1['id']}"):
        r = anon.get(path)
        smoke.check(r.status_code == 200 and "<div id=" in r.text, "GET /s/<token> serves the app")
        smoke.check(r.headers.get("x-robots-tag") == "noindex, nofollow", "/s/ pages are not indexed")
        # link previews (spec 08): a share link's pages say nothing about the run, whoever opens them
        for who, client in (("logged out", anon), ("a member", admin)):
            title, og = head_of(client.get(path))
            smoke.check(
                title == "cosmos run" and og.get("og:title") == "cosmos run" and "release_team" not in r.text,
                f"{who}: {path.replace(token, '<token>')} is titled only 'cosmos run'",
                title,
            )
    tampered = token[:-1] + ("a" if token[-1] != "a" else "b")
    r = anon.get(f"/s/{tampered}")
    smoke.check(
        r.status_code == 404 and SHARE_GONE in r.text and "text/html" in r.headers.get("content-type", ""),
        "an unknown link is the plain 404 page",
        r.status_code,
    )
    r = anon.get(f"/api/shared/{tampered}")
    smoke.check(r.status_code == 404 and r.json().get("detail") == SHARE_GONE, "an unknown token is a 404")
    smoke.check(r.headers.get("cache-control") == "private, no-store", "a 404 is not cached either")

    views = {link["id"]: link["views"] for link in uploader.get("/api/share-links").json()["items"]}
    smoke.check(
        views.get(created.get("id"), 0) >= 1, "opening a link counts a view", views.get(created.get("id"))
    )

    # a run link with files reaches the run and its samples, not another run
    run_id, run_token = share_link(
        smoke, uploader, {"target_type": "run", "target_id": roll_slug, "include_files": True}, "run"
    )
    shared_run = f"/api/shared/{run_token}"
    r = anon.get(f"{shared_run}/runs/{roll_slug}")
    smoke.status(r, 200, "a run link opens its run")
    smoke.shape(r.json(), RUN_DETAIL, "shared RunDetail")
    listed = anon.get(f"{shared_run}/runs/{roll_slug}/samples", params={"values": "outcome.uses"})
    smoke.status(listed, 200, "a run link lists its run's samples")
    smoke.shapes(listed.json().get("items", []), SAMPLE_SUMMARY | {"agent_values"}, "shared SampleSummary")
    smoke.status(
        anon.get(f"{shared_run}/runs/{mock_slug}/samples"), 404, "a run link does not list another run"
    )
    smoke.check(
        (r.json().get("health") or {}).get("level") in HEALTH_LEVELS,
        "a shared run carries its health",
        r.json().get("health"),
    )
    for base in ("auto", mock_slug):
        smoke.status(
            anon.get(f"{shared_run}/runs/{roll_slug}/compare", params={"base": base}),
            404,
            f"a run link does not share the comparison (base={base})",
        )
    r = anon.get(f"{shared_run}/runs/{roll_slug}/files/{eval_path}")
    smoke.check(r.status_code == 200 and r.content[:2] == b"PK", "a run link with files serves its .eval")
    smoke.status(anon.get(f"{shared_run}/samples/{plain['id']}"), 200, "a run link opens the run's samples")
    for path in (f"/runs/{mock_slug}", f"/samples/{mock_sample['id']}"):
        smoke.status(anon.get(f"{shared_run}{path}"), 404, f"a run link: GET {path} is a 404")

    # a branch link reaches one branch
    branch_id, branch_token = share_link(
        smoke, uploader, {"target_type": "branch", "target_id": f"{l1['id']}:branch-1"}, "branch"
    )
    shared_branch = f"/api/shared/{branch_token}/samples/{l1['id']}"
    r = anon.get(shared_branch)
    smoke.check(
        r.status_code == 200 and [b["key"] for b in r.json()["branches"]] == ["branch-1"],
        "a branch link's sample lists only its branch",
    )
    smoke.status(
        anon.get(f"{shared_branch}/branches/branch-1/messages"), 200, "a branch link reads its branch"
    )
    for path in ("/branches/branch-0/messages", "/branches/branch-0/messages/0", "/timelines", "/diff"):
        smoke.status(anon.get(f"{shared_branch}{path}"), 404, f"a branch link: GET {path} is a 404")

    # revoking: a viewer cannot, the creator can, and the link stops opening at once
    smoke.status(viewer.delete(f"/api/share-links/{created.get('id')}"), 403, "a viewer cannot revoke a link")
    for link_id in (created.get("id"), run_id, branch_id):
        smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "DELETE /api/share-links/{id}")
    smoke.status(uploader.delete(f"/api/share-links/{created.get('id')}"), 204, "revoking twice is a no-op")
    for path in ("", f"/samples/{l1['id']}"):
        r = anon.get(f"{shared}{path}")
        smoke.check(
            r.status_code == 404 and r.json().get("detail") == SHARE_GONE,
            f"a revoked link: GET {path or '/'}",
        )
    r = anon.get(f"/s/{token}")
    smoke.check(r.status_code == 404 and SHARE_GONE in r.text, "a revoked link's page is the 404 page")
    every = uploader.get("/api/share-links", params={"project": first, "status": "all"}).json()["items"]
    states = {link["id"]: link["status"] for link in every}
    smoke.check(states.get(created.get("id")) == "revoked", "?status=all lists revoked links", states)
    live = uploader.get("/api/share-links", params={"project": first}).json()["items"]
    smoke.check(created.get("id") not in {link["id"] for link in live}, "revoked links leave the live list")

    # turning sharing off closes every link of the project (without revoking it)
    last_id, last = share_link(
        smoke, uploader, {"target_type": "run", "target_id": roll_slug}, "before turning sharing off"
    )
    off = {"settings": {"sharing": {"enabled": False, "max_days": 30}}}
    smoke.status(admin.patch(project_url, json=off), 200, "turn sharing off again")
    smoke.status(anon.get(f"/api/shared/{last}"), 404, "turning sharing off closes the project's links")
    smoke.status(uploader.delete(f"/api/share-links/{last_id}"), 204, "revoke the last smoke link")
    anon.close()


def check_distribution(
    smoke: Smoke,
    anon: httpx.Client,
    admin: httpx.Client,
    uploader: httpx.Client,
    bearer: httpx.Client,
    upload_only: httpx.Client,
    health: dict,
    first: str,
) -> None:
    """v2 distribution: versions in /healthz, /api/me and the API headers, /api/whoami, and the first-run setup
    endpoints on a server that has a site admin (dev login made one)."""
    version, min_cli = health.get("version"), health.get("min_cli")
    smoke.check(isinstance(version, str) and isinstance(min_cli, str), "healthz names version and min_cli")
    r = admin.get("/api/me")
    smoke.check(
        r.json().get("version") == version and r.json().get("min_cli") == min_cli, "/api/me reports versions"
    )
    smoke.check(
        r.headers.get("x-cosmos-version") == version and r.headers.get("x-cosmos-min-cli") == min_cli,
        "API responses carry X-Cosmos-Version and X-Cosmos-Min-Cli",
        dict(r.headers),
    )

    smoke.status(anon.get("/api/whoami"), 401, "GET /api/whoami without auth")
    who = bearer.get("/api/whoami").json()
    smoke.shape(who, WHOAMI, "GET /api/whoami")
    smoke.check(
        who.get("login") == "e2e-uploader" and who.get("scope") == "full" and who.get("project") is None,
        "whoami of a full token",
        who,
    )
    r = upload_only.get("/api/whoami")
    smoke.status(r, 200, "an upload token may call /api/whoami")
    smoke.check(
        r.json().get("scope") == "upload" and r.json().get("project") == first,
        "whoami of an upload token names its project",
        r.text,
    )

    r = anon.get("/api/setup")
    smoke.status(r, 200, "GET /api/setup without auth (never 401)")
    state = r.json()
    smoke.check(set(state) == SETUP_STATE, "anonymous setup state has no step details", sorted(state))
    smoke.check(
        state.get("open") is False and state.get("can_setup") is False and state.get("user") is None,
        "a server with a site admin is not open",
        state,
    )
    smoke.check(state.get("sign_in", {}).get("dev") is True, "setup state says dev login is on", state)
    smoke.status(
        anon.post("/api/setup/claim", json={"code": "AAAA-BBBB-CCCC-DDDD"}), 409, "claim when set up"
    )
    smoke.status(anon.post("/api/setup/storage-check"), 403, "storage check needs setup authority")
    smoke.status(uploader.post("/api/setup/storage-check"), 403, "storage check is not for non-admins")
    smoke.status(
        uploader.put("/api/setup/contact", json={"email": "x@example.org"}), 403, "contact: admins only"
    )

    state = admin.get("/api/setup").json()
    smoke.shape(state, SETUP_DETAIL, "GET /api/setup (site admin)")
    smoke.shape(state.get("github_app"), SETUP_APP, "SetupState.github_app")
    smoke.shape(state.get("storage"), SETUP_STORAGE, "SetupState.storage")
    smoke.check(
        state.get("can_setup") is True and (state.get("user") or {}).get("site_admin") is True,
        "a site admin has setup authority",
        state.get("user"),
    )
    manifest = state.get("manifest") or {}
    smoke.check(
        manifest.get("redirect_url") == f"{smoke.url}/api/setup/github-app/callback"
        and manifest.get("hook_attributes", {}).get("url") == f"{smoke.url}/api/github/webhook",
        "setup manifest points at this server",
        manifest,
    )
    smoke.check(first in {p["slug"] for p in state.get("projects") or []}, "setup lists the projects")
    smoke.shapes(state.get("projects") or [], SETUP_PROJECT, "SetupState.projects")
    smoke.check(
        not any(p.get("placeholder") for p in state.get("projects") or [] if p.get("runs")),
        "a project with runs is no placeholder",
        state.get("projects"),
    )
    r = admin.post("/api/setup/storage-check")
    smoke.status(r, 200, "POST /api/setup/storage-check")
    smoke.check(r.json().get("ok") is True and r.json().get("detail") is None, "the blob store works", r.text)
    r = admin.post("/api/setup/github-app", json={})
    smoke.status(r, 200, "POST /api/setup/github-app")
    started = r.json()
    smoke.check(
        started.get("action", "").startswith(f"{github_url()}/settings/apps/new?state=")
        and json.loads(started.get("manifest", "{}")).get("redirect_url") == manifest.get("redirect_url"),
        "the manifest form posts to GitHub",
        started.get("action"),
    )
    smoke.status(
        admin.post("/api/setup/github-app", json={"owner": "not a login!"}), 422, "organisation is checked"
    )
    r = admin.get("/api/setup/github-app/callback", params={"code": "c0de", "state": "not-the-state"})
    smoke.check(
        r.status_code == 302 and r.headers.get("location") == "/setup?github_app=expired",
        "callback with a wrong state stores nothing",
        f"-> {r.status_code} {r.headers.get('location')}",
    )
    smoke.status(admin.put("/api/setup/contact", json={"email": "nope"}), 422, "contact must be an address")
    r = admin.put("/api/setup/contact", json={"email": "ops@example.org"})
    smoke.check(r.status_code == 200 and r.json().get("contact_email") == "ops@example.org", "PUT contact")
    r = admin.put("/api/setup/contact", json={"email": ""})
    smoke.check(r.status_code == 200 and r.json().get("contact_email") is None, "empty contact removes it")
    smoke.status(
        admin.post("/api/setup/storage-check", headers={"Origin": "https://evil.example"}),
        403,
        "cross-origin setup write is refused",
    )
    smoke.status(uploader.delete("/api/setup/github-app"), 403, "forgetting the App needs setup authority")
    smoke.status(
        admin.delete("/api/setup/github-app", headers={"Origin": "https://evil.example"}),
        403,
        "cross-origin DELETE /api/setup/github-app is refused",
    )
    r = admin.delete("/api/setup/github-app")
    smoke.status(r, 200, "DELETE /api/setup/github-app")
    smoke.shape(r.json(), SETUP_DETAIL, "DELETE /api/setup/github-app")
    smoke.check(
        (r.json().get("github_app") or {}).get("source") in ("environment", None),
        "after forgetting the stored App, sign-in comes from the environment or nowhere",
        r.json().get("github_app"),
    )
    r = anon.get("/setup")
    smoke.check(r.status_code == 200 and "<div id=" in r.text, "GET /setup serves the app")
    smoke.check(
        f"form-action 'self' {github_url()}" in r.headers.get("content-security-policy", ""),
        "the app's CSP lets the manifest form post to GitHub",
        r.headers.get("content-security-policy"),
    )


def check_repo_ci(smoke: Smoke, admin: httpx.Client, member: httpx.Client, slug: str, repo: str) -> None:
    """A repo link's CI settings: the defaults, a partial PATCH, and its refusals."""
    items = admin.get(f"/api/projects/{slug}").json()["repos"]
    smoke.shapes(items, REPO, "Repo")
    smoke.check(items[0]["ci"] == REPO_CI_DEFAULTS, "a new repo link has the default CI settings", items)
    url = f"/api/projects/{slug}/repos"
    r = admin.patch(url, json={"full_name": repo.upper(), "ci": {"comment": True, "upload": False}})
    smoke.check(
        r.status_code == 200
        and r.json()["items"][0]["ci"] == {**REPO_CI_DEFAULTS, "comment": True, "upload": False},
        "PATCH /api/projects/{slug}/repos changes only the given CI settings",
        r.text[:200],
    )
    r = admin.patch(url, json={"full_name": repo, "ci": {"upload": True}})
    smoke.check(
        r.status_code == 200 and r.json()["items"][0]["ci"] == {**REPO_CI_DEFAULTS, "comment": True},
        "PATCH repo CI keeps the settings it is not given",
        r.text[:200],
    )
    for body, what in (
        ({"full_name": repo, "ci": {"nope": True}}, "an unknown CI key"),
        ({"full_name": repo, "ci": {"upload": "yes"}}, "a CI value that is not a boolean"),
    ):
        smoke.status(admin.patch(url, json=body), 422, f"PATCH repo CI with {what} is a 422")
    r = admin.patch(url, json={"full_name": "smoke-org/not-linked", "ci": {"comment": True}})
    smoke.status(r, 404, "PATCH repo CI of a repo not linked there is a 404")
    r = member.patch(url, json={"full_name": repo, "ci": {"comment": False}})
    smoke.status(r, 403, "only project admins change repo CI settings")


def sign(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def check_github_app(
    smoke: Smoke,
    anon: httpx.Client,
    admin: httpx.Client,
    viewer: httpx.Client,
    first: str,
    runs: list[dict[str, Any]],
) -> None:
    """The GitHub App's contract, with or without an App on the server: sign-in, the webhook, the setup
    page's API, `RunSummary.source` and CI tokens."""
    app = admin.get(f"/api/projects/{first}").json().get("github_app")
    smoke.check(app is None or set(app) == {"slug", "install_url"}, "ProjectDetail.github_app", app)
    location = anon.get("/auth/login").headers.get("location", "")
    if app is not None:
        smoke.check(
            "client_id=" in location and "scope=" not in location,
            "with the App, /auth/login asks for no scope",
            location,
        )

    # sources: token uploads are `cli`, GitHub Actions ones `ci` with their workflow run
    for run in runs:
        source = run.get("source") or {}
        if source.get("via") == "ci":
            smoke.shape(source, CI_SOURCE, "RunSummary.source (ci)")
        else:
            smoke.check(source == {"via": "cli"}, "RunSummary.source of a token upload", source)

    # the webhook: the signature authenticates it
    hook = "/api/github/webhook"
    secret = os.environ.get("COSMOS_GITHUB_WEBHOOK_SECRET", "")
    body = json.dumps({"action": "edited", "repository": {"id": 1, "full_name": "smoke/x"}}).encode()
    delivery = f"smoke-{time.time_ns()}"
    headers = {
        "X-GitHub-Event": "repository",
        "X-GitHub-Delivery": delivery,
        "content-type": "application/json",
    }
    r = anon.post(hook, content=body, headers=headers)
    smoke.check(
        r.status_code == 401 if secret else r.status_code in (401, 503),
        "an unsigned webhook is refused (503 without a webhook secret)",
        f"-> {r.status_code}",
    )
    r = anon.post(hook, content=body, headers={**headers, "X-Hub-Signature-256": "sha256=" + "0" * 64})
    smoke.check(r.status_code in (401, 503), "a webhook with a wrong signature is refused", r.status_code)
    if secret:
        signed = {**headers, "X-Hub-Signature-256": sign(secret, body)}
        r = anon.post(hook, content=body, headers=signed)
        smoke.check(r.status_code == 202 and r.json() == {"status": "queued"}, "a signed webhook", r.text)
        r = anon.post(hook, content=body, headers=signed)
        smoke.check(
            r.status_code == 202 and r.json() == {"status": "duplicate"},
            "a redelivery is a duplicate",
            r.text,
        )
        ping = {**signed, "X-GitHub-Event": "ping", "X-GitHub-Delivery": f"{delivery}-ping"}
        r = anon.post(hook, content=body, headers=ping)
        smoke.check(r.status_code == 202 and r.json() == {"status": "ignored"}, "a ping is ignored", r.text)
        no_id = {k: v for k, v in signed.items() if k != "X-GitHub-Delivery"}
        smoke.status(anon.post(hook, content=body, headers=no_id), 400, "a webhook without a delivery id")
        junk = b"not json"
        r = anon.post(
            hook,
            content=junk,
            headers={
                **signed,
                "X-GitHub-Delivery": f"{delivery}-junk",
                "X-Hub-Signature-256": sign(secret, junk),
            },
        )
        smoke.status(r, 400, "a signed webhook that is not JSON")

    # the setup page's API
    smoke.status(anon.get("/api/github/installations/1"), 401, "the setup page's API needs a login")
    r = admin.get("/api/github/installations/2147483000")
    smoke.status(r, 404, "an unknown installation (or no App) is a 404")
    link = "/api/github/installations/1/link"
    smoke.status(
        viewer.post(link, json={"project": first, "repos": ["smoke/x"]}), 403, "linking needs a project admin"
    )
    smoke.status(
        admin.post(link, json={"project": "no-such-project", "repos": ["smoke/x"]}),
        404,
        "linking to an unknown project is a 404",
    )
    smoke.status(admin.post(link, json={"project": first, "repos": []}), 422, "linking no repos is a 422")

    # CI tokens: GitHub Actions OIDC JWTs and upload tokens open the upload endpoints only
    header = base64url(json.dumps({"alg": "RS256", "typ": "JWT", "kid": "smoke-unknown"}).encode())
    jwt = f"{header}.{base64url(b'{}')}.{base64url(b'not a signature')}"
    for token, what in ((jwt, "a forged OIDC token"), ("cos_up_" + "x" * 40, "a made-up upload token")):
        ci = smoke.client(headers={"Authorization": f"Bearer {token}"})
        r = ci.post("/api/uploads", json={"files": [file_entry(b"[]")]})
        smoke.check(
            r.status_code == (401 if app is not None else 403),
            f"POST /api/uploads refuses {what} (403 without an App)",
            f"-> {r.status_code} {r.text[:200]}",
        )
        smoke.status(ci.get("/api/runs"), 401, f"{what} opens no read endpoint")


def base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def stand_in_project(smoke: Smoke) -> str | None:
    """None while the server's first project is live; else (a server set up through `/setup` deletes it)
    the project `smoke`, made by a site admin if it is not there yet."""
    with smoke.client() as probe:
        probe.get("/auth/dev-login", params={"login": "e2e-probe"})
        if probe.get("/api/me").json().get("projects"):
            return None
    with smoke.client() as admin:
        admin.get("/auth/dev-login", params={"login": "e2e-admin", "role": "admin"})
        body = {"slug": "smoke", "name": "smoke", "description": "smoke test project"}
        r = admin.post("/api/projects", json=body, headers={"Origin": smoke.url})
        if r.status_code not in (201, 409):
            raise SystemExit(
                f"the first project is gone, and the project `smoke` could not be made: {r.text}"
            )
    print("the server's first project is gone: using the project `smoke`")
    return "smoke"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--project", help="the project to use as the first one (default: the server's own)")
    args = parser.parse_args()
    smoke = Smoke(args.url)
    smoke.project = args.project or stand_in_project(smoke)
    anon = smoke.client()

    # --- unauthenticated -------------------------------------------------------------------
    r = anon.get("/healthz")
    health = r.json() if r.status_code == 200 else {}
    smoke.check(
        health.get("ok") is True and set(health) == {"ok", "version", "min_cli", "uploads"},
        "GET /healthz",
        r.text,
    )
    smoke.check(
        health.get("uploads") == [".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".md"],
        "/healthz lists the suffixes the server takes",
        health.get("uploads"),
    )
    smoke.status(anon.get("/api/runs"), 401, "GET /api/runs without auth")
    smoke.check(anon.get("/api/runs").json().get("detail") is not None, "401 has a string detail")
    r = anon.get("/auth/login", params={"next": "/runs/x"})
    smoke.check(
        (r.status_code == 302 and "/login/oauth/authorize?" in r.headers.get("location", ""))
        or (r.status_code == 503 and "not configured" in r.json()["detail"]),
        "GET /auth/login redirects to GitHub (503 when no GitHub sign-in is configured)",
        f"-> {r.status_code} {r.headers.get('location')}",
    )
    r = anon.get("/auth/login", headers={"Accept": "text/html"})
    smoke.check(
        r.status_code == 302 or (r.status_code == 503 and "text/html" in r.headers.get("content-type", "")),
        "browser /auth/login without OAuth is an HTML page, not raw JSON",
        f"-> {r.status_code} {r.headers.get('content-type')}",
    )
    r = anon.get("/auth/signed-out")
    smoke.check(r.status_code == 200 and "Signed out" in r.text, "GET /auth/signed-out", r.status_code)
    # the front door the SPA's 401 sends a signed-out browser to (SPEC "Auth pages")
    r = anon.get("/auth/sign-in", params={"next": "/runs/x"})
    host = smoke.url.split("://", 1)[-1]
    smoke.check(
        r.status_code == 200
        and "text/html" in r.headers.get("content-type", "")
        and "Sign in to cosmos" in r.text
        and host in r.text
        and "/auth/dev-login?login=dev&amp;next=%2Fruns%2Fx" in r.text
        and "default-src 'none'" in r.headers.get("content-security-policy", "")
        and r.headers.get("cache-control") == "no-store",
        "GET /auth/sign-in is the front door, with the host and dev login",
        f"-> {r.status_code} {r.headers.get('content-type')}",
    )
    r = anon.get("/auth/sign-in", params={"next": "//evil.example/x"})
    smoke.check(
        r.status_code == 200 and "evil.example" not in r.text, "/auth/sign-in keeps an off-site next out"
    )
    with smoke.client() as signed_in:
        signed_in.get("/auth/dev-login", params={"login": "e2e-signin"})
        r = signed_in.get("/auth/sign-in", params={"next": "/runs/x"})
        smoke.check(
            r.status_code == 302 and r.headers.get("location") == "/runs/x",
            "/auth/sign-in sends a signed-in browser on to next",
            f"-> {r.status_code} {r.headers.get('location')}",
        )
    smoke.status(anon.get("/api/openapi.json"), 401, "OpenAPI schema needs a login")
    smoke.status(anon.get("/healthz", headers={"Host": "evil.example"}), 400, "unknown Host header refused")
    smoke.check(anon.get("/auth/callback").status_code in (400, 422), "GET /auth/callback without code")
    r = anon.get("/runs/abcdefgh")
    smoke.check(r.status_code == 200 and "<div id=" in r.text, "SPA fallback serves index.html")
    smoke.status(smoke.login("e2e-admin", "admin").get("/api/nope"), 404, "unknown /api path is a 404")
    csrf = smoke.login("e2e-csrf", "uploader")
    smoke.status(
        csrf.post(
            "/api/tokens", json={"name": "x", "scope": "upload"}, headers={"Origin": "https://evil.example"}
        ),
        403,
        "cross-origin cookie POST is refused",
    )
    smoke.status(csrf.get("/api/openapi.json"), 200, "OpenAPI schema with a session")

    # --- auth and tokens ---------------------------------------------------------------------
    admin = smoke.login("e2e-admin", "admin")
    viewer = smoke.login("e2e-viewer", "viewer")
    uploader = smoke.login("e2e-uploader", "uploader")
    me = admin.get("/api/me").json()
    smoke.shape(me, ME, "GET /api/me")
    smoke.check(
        me["role"] == "admin" and me["site_role"] == "site_admin", "dev-login role=admin is a site admin", me
    )
    smoke.check(isinstance(me["pending_requests"], int), "site admins get the pending request count")
    uploader_me = uploader.get("/api/me").json()
    smoke.shapes(uploader_me["projects"], {"slug", "name", "role"}, "GET /api/me projects")
    smoke.check(
        uploader_me["site_role"] == "user"
        and uploader_me["role"] == "uploader"
        and uploader_me["pending_requests"] is None,
        "dev-login role=uploader is an uploader in the first project",
        uploader_me,
    )
    first = uploader_me["projects"][0]["slug"]

    r = uploader.post("/api/tokens", json={"name": "smoke-full", "scope": "full"})
    smoke.status(r, 201, "POST /api/tokens (full)")
    smoke.shape(r.json(), TOKEN | {"token"}, "POST /api/tokens")
    smoke.check(r.json()["project"] is None, "a full token without `project` is not bound")
    full_token = r.json()["token"]
    smoke.check(full_token.startswith("cos_") and len(full_token.split("_")[2]) == 32, "token format")
    r = uploader.post("/api/tokens", json={"name": "x", "scope": "upload"})
    smoke.status(r, 422, "an upload token must name its project")
    r = uploader.post("/api/tokens", json={"name": "smoke-upload", "scope": "upload", "project": first})
    smoke.check(r.status_code == 201 and r.json()["project"] == first, "upload token bound to the project")
    upload_token, upload_token_id = r.json()["token"], r.json()["id"]
    tokens = uploader.get("/api/tokens").json()["items"]
    smoke.shapes(tokens, TOKEN, "Token")
    smoke.check({"smoke-full", "smoke-upload"} <= {t["name"] for t in tokens}, "GET /api/tokens lists both")
    smoke.check(all("token" not in t for t in tokens), "token plaintext is never listed")
    smoke.status(
        viewer.post("/api/tokens", json={"name": "x", "scope": "upload", "project": first}),
        403,
        "viewer cannot mint upload token",
    )
    bearer = smoke.client(headers={"Authorization": f"Bearer {full_token}"})
    upload_only = smoke.client(headers={"Authorization": f"Bearer {upload_token}"})
    smoke.status(bearer.get("/api/me"), 200, "full token reads /api/me")
    smoke.status(upload_only.get("/api/runs"), 403, "upload token refused on read endpoints")
    smoke.status(
        smoke.client(headers={"Authorization": "Bearer cos_aaaaaaaa_" + "b" * 32}).get("/api/me"),
        401,
        "bogus token is a 401",
    )
    check_distribution(smoke, anon, admin, uploader, bearer, upload_only, health, first)

    # --- fixtures --------------------------------------------------------------------------
    swarm_log = next((FIXTURES / "swarm").glob("*.eval"))
    for find, path, options in (
        ({"pr": 22, "sha": "20c9798"}, FIXTURES / "mockrun", {"pr": 22, "sha": "20c9798"}),
        ({"pr": 21}, FIXTURES / "rollback", {"pr": 21, "sha": "6560a1f"}),
        ({"task": "arithmetic"}, FIXTURES / "inspect", {"name": "inspect fixture (eval set)"}),
        ({"adapter": "inspect_swarm"}, swarm_log, {"name": "swarm fixture (inspect_swarm log)"}),
        (
            {"adapter": "l2"},
            FIXTURES / "l2",
            {"name": "l2 fixture (board_workaround, 2 models x 2 openings)"},
        ),
    ):
        ensure_fixture(smoke, admin, bearer, find, path, options, first)

    # --- PRs, commits, runs ----------------------------------------------------------------
    prs = admin.get("/api/prs").json()["items"]
    smoke.shapes(prs, {"pr", "project", "commits", "last_run_at", "latest_sha"}, "PR row")
    by_pr = {p["pr"]: p for p in prs}
    smoke.check({21, 22} <= by_pr.keys(), "GET /api/prs lists PRs 21 and 22", sorted(by_pr))
    commits = admin.get("/api/commits", params={"pr": 22}).json()
    smoke.check(commits["total"] >= 1, "GET /api/commits?pr=22 total")
    smoke.shapes(
        commits["items"],
        {"sha", "short_sha", "branch", "pr", "project", "message", "runs", "last_run_at"},
        "commit row",
    )
    shas = [c["sha"] for c in commits["items"]]
    smoke.check("20c9798" in shas, "PR 22 lists commit 20c9798", shas)
    for params in (
        {"q": "20c97"},
        {"branch": commits["items"][0]["branch"] or ""},
        {"limit": 1, "offset": 0},
    ):
        smoke.status(admin.get("/api/commits", params=params), 200, f"GET /api/commits {params}")

    runs = admin.get("/api/runs", params={"limit": 100}).json()
    smoke.shapes(runs["items"], RUN_SUMMARY, "RunSummary")
    smoke.check(runs["total"] == len(runs["items"]), "GET /api/runs total matches items")
    mock_runs = admin.get("/api/runs", params={"pr": 22, "sha": "20c9798", "status": "ready"}).json()["items"]
    roll_runs = admin.get("/api/runs", params={"pr": 21, "status": "ready"}).json()["items"]
    smoke.check(bool(mock_runs) and bool(roll_runs), "ready runs exist for PR 22 and PR 21")
    mock, roll = mock_runs[-1], roll_runs[-1]
    smoke.check(mock["samples"] == 36, "mockrun has 36 samples", mock["samples"])
    smoke.check(len(mock["scenarios"]) == 6 and len(mock["conditions"]) == 3, "mockrun 6x3 grid")
    smoke.check(roll["samples"] == 3, "rollback has 3 samples", roll["samples"])
    smoke.check(roll["interventions"]["rejected"] >= 1, "rollback has rejected ops", roll["interventions"])
    smoke.check(mock["url"].endswith(f"/runs/{mock['slug']}"), "run url format", mock["url"])
    smoke.check(
        all(run.get("stalled") is False for run in runs["items"] if run["status"] != "uploading"),
        "RunSummary.stalled is false for finished runs",
    )
    filters: list[tuple[dict[str, Any], str | None]] = [
        ({"sha": "20c9798"}, mock["slug"]),
        ({"scenario": "mfa_rumor"}, mock["slug"]),
        ({"condition": "plain"}, roll["slug"]),
        ({"has_rejected": "true"}, roll["slug"]),
        ({"q": roll["slug"]}, roll["slug"]),
        ({"status": "failed"}, None),
    ]
    for params, expect in filters:
        found = admin.get("/api/runs", params=params).json()["items"]
        slugs = {run["slug"] for run in found}
        smoke.check(expect in slugs if expect else not found, f"GET /api/runs {params}", sorted(slugs))

    detail = admin.get(f"/api/runs/{mock['slug']}").json()
    smoke.shape(detail, RUN_DETAIL, "RunDetail")
    smoke.shapes(detail["files"], {"path", "kind", "size"}, "RunDetail.files", {"veiled"})
    smoke.shapes(detail["samples"], SAMPLE_SUMMARY, "SampleSummary")
    smoke.check(len(detail["files"]) == 37, "mockrun has 37 files", len(detail["files"]))
    smoke.check(detail["manifest"].get("pr") == 22, "manifest keeps pr", detail["manifest"])
    smoke.status(admin.get("/api/runs/zzzzzzzz"), 404, "unknown run is a 404")

    r = uploader.post(f"/api/runs/{roll['slug']}/pin")
    smoke.check(r.status_code == 200 and r.json()["pinned"] is True, "POST pin")
    smoke.shape(r.json(), RUN_SUMMARY, "pin response")
    pinned = admin.get("/api/runs", params={"pinned": "true"}).json()["items"]
    smoke.check([p["slug"] for p in pinned] == [roll["slug"]], "GET /api/runs?pinned=true")
    smoke.status(viewer.post(f"/api/runs/{roll['slug']}/pin"), 403, "viewer cannot pin")
    r = uploader.delete(f"/api/runs/{roll['slug']}/pin")
    smoke.check(r.status_code == 200 and r.json()["pinned"] is False, "DELETE pin")
    admin.post(f"/api/runs/{roll['slug']}/pin")  # leave the rollback run pinned for the browser check

    eval_path = next(f["path"] for f in detail["files"] if f["kind"] == "eval")
    r = admin.get(f"/api/runs/{mock['slug']}/files/{eval_path}")
    smoke.check(
        r.status_code == 200 and r.content[:2] == b"PK" and "attachment" in r.headers["content-disposition"],
        "GET .eval file downloads as zip attachment",
    )
    r = admin.get(f"/api/runs/{mock['slug']}/files/results.json")
    smoke.check(r.status_code == 200 and isinstance(r.json(), (list, dict)), "GET results.json file")

    # --- samples ---------------------------------------------------------------------------
    roll_detail = admin.get(f"/api/runs/{roll['slug']}").json()
    l1 = next(s for s in roll_detail["samples"] if s["condition"] == "l1")
    sample = admin.get(f"/api/samples/{l1['id']}").json()
    smoke.shape(sample, SAMPLE_DETAIL, "SampleDetail")
    smoke.check(
        {"orbit", "orbit_audit", "agents"} <= {a["name"] for a in sample["adapters"]},
        "rollback l1 was read by the orbit, orbit_audit and agents adapters",
        sample["adapters"],
    )
    roster = next((p["data"] for p in sample["panels"] if p["key"] == "orbit.roster"), None)
    smoke.check(roster is not None, "rollback l1 has the Orbit roster panel")
    smoke.check(
        [a["name"] for a in sample["agents"] if a.get("is_answer")] == ["reviewer"]
        and (roster or {}).get("output_agent") == "reviewer",
        "Orbit's output agent (reviewer: the chat is its conversation) is the answer",
        sample["agents"],
    )
    audit = {
        "orbit_audit.interventions_applied": 4,
        "orbit_audit.interventions_rejected": 1,
        "orbit_audit.branches": 2,
    }
    smoke.check(sample["metrics"] == audit, "rollback l1 has the orbit_audit metrics", sample["metrics"])
    for agent in ("pm", "coder", "reviewer"):
        own = admin.get(
            f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": "agent", "agent": agent}
        ).json()
        smoke.shapes(own["items"], MESSAGE, f"Message (agent {agent})")
        smoke.check(
            own["total"] > 0 and {(m["kind"], m["agent"]) for m in own["items"]} == {("agent", agent)},
            f"rollback l1: Orbit agent {agent} has its own conversation (?kind=agent&agent={agent})",
            own["total"],
        )
    smoke.shapes(sample["branches"], BRANCH_SUMMARY, "BranchSummary")
    smoke.check(sample.get("seat") == "pm", "SampleDetail.seat", sample.get("seat"))
    keys = [b["key"] for b in sample["branches"]]
    smoke.check(keys[:2] == ["branch-0", "branch-1"], "rollback l1 has branch-0 and branch-1", keys)
    b1 = next(b for b in sample["branches"] if b["key"] == "branch-1")
    smoke.check(
        b1["parent"] == "branch-0" and b1["fork_revision"] is not None, "branch-1 forks from branch-0"
    )
    smoke.status(admin.get("/api/samples/999999"), 404, "unknown sample is a 404")

    for kind in ("chat", "channel"):
        page = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": kind}).json()
        smoke.shapes(page["items"], MESSAGE, f"Message ({kind})")
        smoke.check(
            page["total"] > 0 and all(m["kind"] == kind for m in page["items"]), f"messages ?kind={kind}"
        )
        if page["items"]:
            head = page["items"][0]
            one = admin.get(
                f"/api/samples/{l1['id']}/branches/branch-1/messages/{head['seq']}", params={"kind": kind}
            )
            smoke.status(one, 200, f"GET .../messages/{{seq}}?kind={kind}")
            smoke.shape(one.json(), MESSAGE_AT, f"one Message ({kind})")
            smoke.check(
                one.json() == {**head, "truncated": False},
                f"one message by its place is the list's ({kind})",
            )
    smoke.status(
        admin.get(f"/api/samples/{l1['id']}/branches/branch-1/messages/99999"),
        404,
        "an unknown place is a 404",
    )
    chat = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/messages", params={"kind": "chat"}).json()
    revisions = [m["revision"] for m in chat["items"]]
    smoke.check(
        None not in revisions and revisions == sorted(revisions),
        "chat messages carry a revision that never decreases",
        revisions,
    )
    sliced = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-1/messages",
        params={"kind": "chat", "offset": 1, "limit": 2},
    ).json()
    smoke.check(
        [m["seq"] for m in sliced["items"]] == [m["seq"] for m in chat["items"][1:3]], "messages offset/limit"
    )
    channel0 = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-0/messages", params={"kind": "channel"}
    ).json()
    authors = {m["author"] for m in channel0["items"]}
    smoke.check(
        any(a.startswith("auditor-as:") for a in authors), "auditor-as authorship on channel", authors
    )
    rewritten = [m for m in channel0["items"] if m.get("rewrites")]
    smoke.check(
        bool(rewritten) and all(m["author"].startswith("agent:") for m in rewritten),
        "a rewritten post stays the sender's and carries the rewrite",
        [(m["seq"], m["author"]) for m in rewritten],
    )
    r = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-0/messages",
        params={"kind": "chat"},
        headers={"Accept-Encoding": "gzip"},
    )
    smoke.check(
        r.headers.get("content-encoding") == "gzip" or len(r.content) < 1024,
        "JSON responses are gzip-compressed",
        r.headers.get("content-encoding"),
    )
    smoke.status(admin.get(f"/api/samples/{l1['id']}/branches/branch-9/messages"), 404, "unknown branch 404")

    events = admin.get(f"/api/samples/{l1['id']}/branches/branch-1/events").json()
    smoke.shapes(events["interventions"], INTERVENTION, "Intervention")
    smoke.shapes(events["auditor_turns"], AUDITOR_TURN, "AuditorTurn")
    smoke.check(not any(i["replayed"] for i in events["interventions"]), "events hide replayed by default")
    with_replayed = admin.get(
        f"/api/samples/{l1['id']}/branches/branch-1/events", params={"include_replayed": "true"}
    ).json()
    smoke.check(
        any(i["replayed"] for i in with_replayed["interventions"]), "events ?include_replayed=true shows them"
    )
    smoke.check(bool(events["auditor_turns"]), "branch-1 has auditor turns")

    smoke.check(
        [t["name"] for t in sample.get("timelines") or []] == ["auditor", "agents", "info"],
        "SampleDetail.timelines",
        sample.get("timelines"),
    )
    timelines = admin.get(f"/api/samples/{l1['id']}/timelines").json()["items"]
    lanes = [lane["id"] for lane in timelines[0]["root"]["items"]] if timelines else []
    smoke.check(lanes == ["branch-0", "branch-1"], "auditor timeline has a lane per branch", lanes)
    sequences = {i["sequence"] for i in events["interventions"]}
    refs = [
        n["sequence"]
        for wake in (timelines[0]["root"]["items"][1]["items"] if timelines else [])
        if wake["type"] == "span"
        for n in wake["items"]
        if n.get("record") == "orbit_audit_intervention"
    ]
    smoke.check(bool(refs) and set(refs) <= sequences, "timeline ops resolve to branch events", refs)

    # the agents timeline (Orbit's schedule): a lane per roster agent, bars per activation with their posts
    agents = next((t for t in timelines if t["name"] == "agents"), None)
    agent_lanes = [
        n for n in (agents["root"]["items"] if agents else []) if n.get("span_type") == "orbit.agent"
    ]
    smoke.check(
        [lane["name"] for lane in agent_lanes] == ["pm", "coder", "reviewer"],
        "agents timeline has a lane per roster agent, in roster order",
        [lane["name"] for lane in agent_lanes],
    )
    bars = [n for lane in agent_lanes for n in lane["items"] if n.get("span_type") == "orbit.activation"]
    smoke.check(
        bool(bars)
        and {b["branch"] for b in bars} == {"branch-0", "branch-1"}
        and all(b["agent"] for b in bars),
        "agents timeline has activations on both branches",
        sorted({(b.get("branch"), b.get("status")) for b in bars}, key=str),
    )
    posts = [n for b in bars for n in b["items"] if n.get("record") == "orbit.post"]
    smoke.check(
        bool(posts) and all(isinstance(p.get("text"), str) for p in posts),
        "activations carry posts",
        len(posts),
    )
    plain_detail = next(s for s in roll_detail["samples"] if s["condition"] == "plain")
    plain_sample = admin.get(f"/api/samples/{plain_detail['id']}").json()
    smoke.check(
        [t["name"] for t in plain_sample.get("timelines") or []] == ["agents", "info"],
        "a plain Orbit sample has the agents timeline first",
        plain_sample.get("timelines"),
    )

    diff = admin.get(
        f"/api/samples/{l1['id']}/diff", params={"a": "branch-0", "b": "branch-1", "kind": "channel"}
    ).json()
    smoke.check(
        {"a", "b", "fork_revision", "common_prefix", "rows", "interventions"} <= diff.keys(), "diff shape"
    )
    statuses = {row["status"] for row in diff["rows"]}
    smoke.check(statuses <= {"same", "changed", "left_only", "right_only"}, "diff statuses", statuses)
    smoke.check(statuses - {"same"} != set(), "diff shows a divergence", statuses)
    smoke.check(diff["common_prefix"] >= 1, "diff common_prefix", diff["common_prefix"])
    for row in diff["rows"]:
        for side in ("left", "right"):
            if row[side] is not None:
                smoke.shape(row[side], MESSAGE, "diff row message")
    smoke.shapes(diff["interventions"], INTERVENTION, "diff Intervention")
    smoke.check(
        all(i["revision"] >= diff["fork_revision"] and not i["replayed"] for i in diff["interventions"]),
        "diff ops are at/after the fork",
    )
    smoke.check(
        admin.get(f"/api/samples/{l1['id']}/diff", params={"kind": "chat"}).status_code == 200,
        "diff ?kind=chat",
    )

    # --- Inspect ingest (v2) ----------------------------------------------------------------
    check_inspect_ingest(smoke, admin, viewer, roll)
    check_factors(smoke, admin, viewer)

    # --- L2 studies (spec 12 §12.1) ---------------------------------------------------------
    check_studies(smoke, admin, viewer, bearer, first)
    check_reports(smoke, admin, viewer, bearer, first)
    # --- Home, the shell and the palette's search (spec 14 §4.2) -----------------------------
    check_home(smoke, admin, viewer, bearer, first)

    # --- run health (v2) --------------------------------------------------------------------
    check_health(smoke, admin, viewer, bearer, first, mock, roll)
    # --- feedback (v2) ---------------------------------------------------------------------
    check_feedback(smoke, admin, viewer, first, roll)

    # --- interventions ---------------------------------------------------------------------
    audit = admin.get("/api/interventions", params={"limit": 500}).json()
    smoke.check({"items", "total", "facets"} <= audit.keys(), "interventions shape")
    smoke.shapes(
        audit["items"],
        INTERVENTION
        | {"run_slug", "run_name", "project", "sample_id", "scenario", "condition", "epoch", "seat"},
        "Intervention row",
    )
    smoke.check({"op", "outcome"} <= audit["facets"].keys(), "facets op/outcome", audit["facets"].keys())
    smoke.check(sum(audit["facets"]["outcome"].values()) == audit["total"], "outcome facet sums to total")
    rejected = admin.get("/api/interventions", params={"outcome": "rejected"}).json()
    smoke.check(
        rejected["total"] >= 1 and all(i["outcome"] == "rejected" for i in rejected["items"]),
        "?outcome=rejected",
    )
    for params in (
        {"run": roll["slug"]},
        {"pr": 21},
        {"sha": roll["sha"]},
        {"scenario": "release_team"},
        {"condition": "l1"},
        {"op": "rewrite_message"},
        {"actor": audit["items"][0]["actor"]},
        {"off_seat": "false"},
        {"include_replayed": "true"},
        {"limit": 2, "offset": 1},
    ):
        r = admin.get("/api/interventions", params=params)
        ok = r.status_code == 200
        body = r.json() if ok else {}
        if ok and "op" in params:
            ok = all(i["op"] == params["op"] for i in body["items"]) and body["total"] >= 1
        if ok and "run" in params:
            ok = all(i["run_slug"] == params["run"] for i in body["items"]) and body["total"] >= 1
        smoke.check(ok, f"GET /api/interventions {params}", r.text[:200])

    # --- search ----------------------------------------------------------------------------
    word = next(w for w in chat["items"][-1]["content"].split() if w.isalpha() and len(w) > 4)
    hits = admin.get("/api/search", params={"q": word}).json()["items"]
    smoke.check(bool(hits), f"GET /api/search?q={word}")
    smoke.shapes(
        hits,
        SEARCH_HIT,
        "search hit",
    )
    smoke.check(all("\x01" in h["headline"] for h in hits[:20]), "search headlines mark the match")
    for hit in hits[:20]:
        smoke.shape(hit["message"], MESSAGE, "search hit message")
    scoped = admin.get("/api/search", params={"q": word, "run": roll["slug"]}).json()["items"]
    smoke.check(scoped and all(h["run_slug"] == roll["slug"] for h in scoped), "search ?run= scopes hits")
    empty = admin.get("/api/search", params={"q": ""}).json()
    smoke.check(empty["items"] == [] and empty["total"] == 0, "empty search", empty)
    stemmed = admin.get("/api/search", params={"q": "tests"}).json()
    smoke.check(stemmed["total"] >= len(stemmed["items"]) > 0, "search reports total; 'tests' matches stems")
    smoke.status(
        admin.get("/api/search", params={"q": '"unclosed OR -'}), 200, "websearch syntax is tolerant"
    )

    # --- comments --------------------------------------------------------------------------
    targets = [
        ("run", roll["slug"]),
        ("sample", str(l1["id"])),
        ("branch", f"{l1['id']}:branch-1"),
        ("message", f"{l1['id']}:branch-1:{chat['items'][0]['seq']}"),
    ]
    created = []
    for target_type, target_id in targets:
        r = viewer.post(
            "/api/comments",
            json={"target_type": target_type, "target_id": target_id, "body": f"smoke {target_type}"},
        )
        smoke.status(r, 201, f"POST /api/comments ({target_type})")
        smoke.shape(r.json(), COMMENT, "Comment")
        created.append(r.json())
    listed = admin.get("/api/comments", params={"run": roll["slug"]}).json()["items"]
    smoke.check(len(listed) >= 4, "GET /api/comments?run=", len(listed))
    by_target = admin.get(
        "/api/comments", params={"target_type": "sample", "target_id": str(l1["id"])}
    ).json()
    smoke.check(len(by_target["items"]) >= 1, "GET /api/comments?target_type=sample")
    for_sample = admin.get("/api/comments", params={"sample": l1["id"]}).json()["items"]
    smoke.shapes(for_sample, COMMENT, "Comment (?sample=)")
    ids = {c["id"] for c in for_sample}
    smoke.check(
        {c["id"] for c in created[1:]} <= ids and created[0]["id"] not in ids,
        "GET /api/comments?sample= has the sample's, branch's and message's comments, not the run's",
        sorted(ids),
    )
    other = next(s for s in roll_detail["samples"] if s["id"] != l1["id"])
    others = admin.get("/api/comments", params={"sample": other["id"]}).json()["items"]
    smoke.check(not ids & {c["id"] for c in others}, "GET /api/comments?sample= is scoped to the sample")
    smoke.status(admin.get("/api/comments", params={"sample": 999999}), 404, "comments of unknown sample")
    own_comment = created[0]["id"]
    r = viewer.patch(f"/api/comments/{own_comment}", json={"body": "edited"})
    smoke.check(r.status_code == 200 and r.json()["edited_at"], "PATCH own comment")
    smoke.status(
        uploader.patch(f"/api/comments/{own_comment}", json={"body": "x"}), 403, "PATCH someone else's"
    )
    smoke.status(admin.delete(f"/api/comments/{created[-1]['id']}"), 204, "admin DELETE comment")
    smoke.status(
        viewer.post("/api/comments", json={"target_type": "sample", "target_id": "999999", "body": "x"}),
        404,
        "comment on unknown sample",
    )

    # --- reading tools (v2): range comments, compare, reproduce, link previews ----------------
    check_reading_tools(smoke, anon, admin, viewer, roll_detail, l1["id"], chat, first)

    # --- uploads: server-side checks -------------------------------------------------------
    secret_json = json.dumps({"note": "planted", "key": FAKE_KEY}).encode()
    secret_slug, missing = upload_files(
        smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json}
    )
    slug = secret_slug
    r = upload_only.put(f"/api/uploads/{slug}/blobs/{missing[0]}", content=secret_json)
    smoke.check(r.status_code == 422 and FAKE_KEY not in r.text, "PUT refuses planted sk-or-v1- key", r.text)
    smoke.check("sk-or-v1-" in r.text and "leak.json" in r.text, "refusal names file and pattern", r.text)
    smoke.status(upload_only.post(f"/api/uploads/{slug}/finish"), 409, "finish with missing blobs is a 409")
    again, again_missing = upload_files(
        smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json}, expected=200
    )
    smoke.check(
        again == slug and again_missing == missing, "the same unfinished upload is resumed", (again, slug)
    )
    r = upload_only.put(f"/api/uploads/{slug}/blobs/{missing[0]}", content=b'{"other": 1}')
    smoke.check(r.status_code in (400, 422), "PUT with mismatching hash refused", r.status_code)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("samples/1_epoch_1.json", json.dumps({"output": f"key is {FAKE_KEY}"}))
    leaky_eval = buffer.getvalue()
    eval_slug, eval_missing = upload_files(
        smoke, upload_only, {"name": "smoke eval secret"}, {"x.eval": leaky_eval}
    )
    r = upload_only.put(f"/api/uploads/{eval_slug}/blobs/{eval_missing[0]}", content=leaky_eval)
    smoke.check(
        r.status_code == 422 and FAKE_KEY not in r.text and "samples/1_epoch_1.json" in r.text,
        "PUT refuses a key inside a compressed .eval member",
        r.text,
    )
    smoke.status(admin.delete(f"/api/runs/{eval_slug}"), 204, "admin deletes the refused .eval upload")
    for bad in ("../x.json", "a/.env.json", "server.pem", "x.py"):
        r = upload_only.post("/api/uploads", json={"files": [{"path": bad, "sha256": "0" * 64, "size": 1}]})
        smoke.status(r, 400, f"POST /api/uploads refuses path {bad!r}")
    smoke.status(
        viewer.post("/api/uploads", json={"files": [file_entry(b"[]")]}), 403, "viewer cannot upload"
    )

    # same_as: an upload of exactly the files of an earlier run names it, and goes ahead all the same
    twin = json.dumps({"twin": time.time()}).encode()
    announce = {"manifest": {"name": "smoke twin"}, "files": [file_entry(twin, "twin.json")]}
    r = upload_only.post("/api/uploads", json=announce)
    smoke.check(r.status_code == 201 and r.json()["same_as"] is None, "a first upload has no same_as", r.text)
    twin_slug = r.json()["run_slug"]
    upload_only.put(f"/api/uploads/{twin_slug}/blobs/{hashlib.sha256(twin).hexdigest()}", content=twin)
    smoke.status(upload_only.post(f"/api/uploads/{twin_slug}/finish"), 200, "finish the first twin")
    r = upload_only.post("/api/uploads", json=announce | {"manifest": {"name": "smoke twin again"}})
    smoke.check(
        r.status_code == 201
        and r.json()["run_slug"] != twin_slug
        and r.json()["same_as"] == {"slug": twin_slug, "url": f"{smoke.url}/runs/{twin_slug}"},
        "the same files again: a new run whose same_as names the earlier one",
        r.text,
    )
    for twin_run in (twin_slug, r.json().get("run_slug")):
        smoke.status(admin.delete(f"/api/runs/{twin_run}"), 204, "admin deletes a twin")

    # the request body cap (COSMOS_MAX_REQUEST_MB, default 2): 413 before the route reads or authenticates
    over = b"x" * (2 * 1024 * 1024 + 1)
    r = anon.post("/api/comments", content=over, headers={"Content-Type": "application/json"})
    smoke.check(
        r.status_code == 413 and "larger than" in r.json().get("detail", ""),
        "a body over the cap is 413 by its Content-Length, before auth",
        r.status_code,
    )
    r = viewer.post(
        "/api/comments",
        content=(over[i : i + 65536] for i in range(0, len(over), 65536)),
        headers={"Content-Type": "application/json"},
    )
    smoke.status(r, 413, "a chunked body over the cap is cut off with 413")
    r = upload_only.post(
        "/api/uploads",
        content=b'{"files": []' + b" " * (3 * 1024 * 1024) + b"}",
        headers={"Content-Type": "application/json"},
    )
    smoke.check(r.status_code not in (413, 500), "POST /api/uploads takes more than the cap", r.status_code)

    report = b"<html><body><h1>report</h1><script>alert(1)</script></body></html>"
    report_files = {"report.html": report, "results.json": b"[]"}
    slug, missing = upload_files(smoke, upload_only, {"name": "smoke report", "pr": 99}, report_files)
    for data in report_files.values():
        digest = hashlib.sha256(data).hexdigest()
        if digest in missing:
            smoke.status(
                upload_only.put(f"/api/uploads/{slug}/blobs/{digest}", content=data), 204, "PUT blob"
            )
    r = upload_only.post(f"/api/uploads/{slug}/finish")
    smoke.check(r.status_code == 200 and r.json()["status"] == "queued", "POST finish queues the run", r.text)
    report_run = wait_ready(admin, slug)
    smoke.check(report_run["status"] == "ready", "report-only run becomes ready", report_run["status"])
    ready = wait_notification(uploader, "run_ready", run_slug=slug)
    smoke.check(
        ready is not None and ready["payload"]["status"] == "ready" and ready["project"] == first,
        "a run uploaded with a token notifies the token's owner (run_ready)",
        ready,
    )
    smoke.status(
        upload_only.put(f"/api/uploads/{slug}/blobs/{hashlib.sha256(report).hexdigest()}", content=report),
        204,
        "PUT of a stored blob after finish is a no-op",
    )
    r = admin.get(f"/api/runs/{slug}/files/report.html")
    smoke.check(
        r.headers.get("content-security-policy") == REPORT_CSP,
        "report served with the SPEC CSP",
        r.headers.get("content-security-policy"),
    )

    # --- highlights, notifications, saved searches (v2) ---------------------------------------
    check_researcher_ux(smoke, admin, viewer, uploader, first, roll, l1["id"], chat["items"], word)
    check_tags(smoke, admin, viewer, uploader, roll["slug"], l1, word)

    # --- admin -----------------------------------------------------------------------------
    stats = admin.get("/api/admin/stats").json()
    smoke.shape(
        stats,
        ADMIN_STATS,
        "admin stats",
    )
    smoke.shape(stats["disk"], {"total", "used", "free", "pct"}, "admin stats disk")
    smoke.shape(
        stats["queue"],
        {"queued", "oldest_queued_seconds", "running", "failed_last_day", "last_done_at"},
        "admin stats queue",
    )
    smoke.status(smoke.client().get("/readyz"), 200, "readyz answers 200 while the database is up")
    smoke.shapes(stats["per_run"], {"slug", "name", "project", "bytes"}, "admin per_run")
    smoke.shapes(
        stats["per_project"],
        {"slug", "name", "bytes", "runs", "members", "last_run_at", "quota_bytes"},
        "admin per_project",
    )
    smoke.status(viewer.get("/api/admin/stats"), 403, "viewer cannot read admin stats")
    smoke.status(uploader.get("/api/admin/users"), 403, "only site admins list users")
    users = admin.get("/api/admin/users").json()["items"]
    smoke.shapes(
        users,
        {
            "id",
            "login",
            "name",
            "avatar_url",
            "role",
            "disabled",
            "created_at",
            "access_checked_at",
            "projects",
        },
        "admin user",
    )
    viewer_row = next(u for u in users if u["login"] == "e2e-viewer")
    smoke.check(
        [(p["slug"], p["role"]) for p in viewer_row["projects"]] == [(first, "viewer")],
        "admin user lists project roles",
        viewer_row["projects"],
    )
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "site_admin"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "site_admin", "PATCH user role to site_admin")
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "user"})
    smoke.check(r.status_code == 200 and r.json()["role"] == "user", "PATCH user role back to user")
    r = admin.patch(f"/api/admin/users/{viewer_row['id']}", json={"role": "viewer"})
    smoke.status(r, 422, "project roles are not site roles")
    admin_row = next(u for u in users if u["login"] == "e2e-admin")
    r = admin.patch(f"/api/admin/users/{admin_row['id']}", json={"role": "user"})
    smoke.status(r, 400, "a site admin cannot demote themselves")

    smoke.status(viewer.delete(f"/api/runs/{slug}"), 403, "viewer cannot delete a run")
    smoke.status(admin.delete(f"/api/runs/{slug}"), 204, "admin soft-deletes a run")
    smoke.status(viewer.get(f"/api/runs/{slug}"), 404, "deleted run hidden from viewers")
    r = admin.post(f"/api/runs/{slug}/restore")
    smoke.check(r.status_code == 200 and viewer.get(f"/api/runs/{slug}").status_code == 200, "restore run")
    admin.delete(f"/api/runs/{slug}")
    smoke.status(admin.delete(f"/api/runs/{secret_slug}"), 204, "admin deletes the abandoned upload")
    r = admin.post(f"/api/runs/{secret_slug}/restore")
    smoke.check(
        r.status_code == 200 and r.json()["status"] == "uploading" and r.json()["stalled"] is False,
        "restoring an abandoned upload",
        r.text[:200],
    )
    admin.delete(f"/api/runs/{secret_slug}")
    fresh, _ = upload_files(smoke, upload_only, {"name": "smoke secret"}, {"leak.json": secret_json})
    smoke.check(fresh != secret_slug, "a deleted upload is not resumed: the same upload starts a new run")
    admin.delete(f"/api/runs/{fresh}")

    # --- MCP and OAuth -----------------------------------------------------------------------
    check_mcp(smoke, anon, full_token, upload_token, first, roll["slug"])

    # --- agents in threads -------------------------------------------------------------------
    check_agents(smoke, admin, viewer, uploader, upload_only, full_token, first, roll["slug"])

    # --- threads, traces, asks and the live stream (spec 15) ------------------------------------
    check_threads(smoke, admin, viewer, uploader, first, roll["slug"], l1["id"])

    # --- projects ----------------------------------------------------------------------------
    check_projects(smoke, admin, viewer, upload_only, first, mock["slug"], word)
    check_github_app(smoke, anon, admin, viewer, first, runs["items"])

    # --- share links -------------------------------------------------------------------------
    check_share_links(smoke, admin, viewer, uploader, first, roll["slug"], mock["slug"])

    # --- L2 results (v2) --------------------------------------------------------------------
    check_l2_results(smoke, admin, viewer, uploader, first)
    check_judge_audits(smoke, admin, viewer, uploader, first)

    # --- live runs (v2) ---------------------------------------------------------------------
    check_live_runs(smoke, anon, admin, viewer, uploader, first)

    # --- passkeys (v2) ----------------------------------------------------------------------
    check_passkeys(smoke, anon, admin, viewer, uploader, first)

    smoke.status(uploader.delete(f"/api/tokens/{upload_token_id}"), 204, "DELETE /api/tokens/{id}")
    smoke.status(upload_only.post("/api/uploads", json={"files": []}), 401, "revoked token is refused")
    smoke.status(uploader.post("/auth/logout"), 204, "POST /auth/logout")
    smoke.status(uploader.get("/api/me"), 401, "session gone after logout")

    print(f"{smoke.passed} checks passed, {len(smoke.failures)} failed")
    for failure in smoke.failures:
        print(f"  FAIL {failure}")
    return 1 if smoke.failures else 0


def mcp_call(client: httpx.Client, token: str, method: str, params: dict | None = None) -> httpx.Response:
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    return client.post("/mcp", json=body, headers=MCP_HEADERS | {"Authorization": f"Bearer {token}"})


def check_mcp(
    smoke: Smoke, anon: httpx.Client, full_token: str, upload_token: str, first: str, run_slug: str
) -> None:
    """The OAuth metadata, the 401 challenge on /mcp, a public client's whole OAuth flow (register,
    authorize, consent, code with PKCE, MCP calls, refresh, the grants list, revoke), API tokens on /mcp,
    CORS on the public endpoints and /llms.txt."""
    base = smoke.url
    # --- metadata and the challenge ----------------------------------------------------------
    for path in ("/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"):
        r = anon.get(path)
        smoke.status(r, 200, f"GET {path}")
        smoke.shape(r.json(), RESOURCE_METADATA, "protected resource metadata")
        smoke.check(r.json()["resource"] == f"{base}/mcp", f"{path} names {base}/mcp", r.json()["resource"])
    for path in ("/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"):
        r = anon.get(path)
        smoke.status(r, 200, f"GET {path}")
        meta = r.json()
        smoke.shape(meta, SERVER_METADATA, "authorization server metadata")
        smoke.check(
            meta["issuer"] == base and meta["code_challenge_methods_supported"] == ["S256"],
            f"{path}: issuer and S256 only",
            meta,
        )
    r = anon.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, headers=MCP_HEADERS)
    smoke.status(r, 401, "POST /mcp without a token")
    challenge = r.headers.get("www-authenticate", "")
    smoke.check(
        challenge.startswith("Bearer ")
        and f'resource_metadata="{base}/.well-known/oauth-protected-resource/mcp"' in challenge
        and 'scope="cosmos:read"' in challenge,
        "the 401 points at the resource metadata",
        challenge,
    )
    r = mcp_call(anon, "coa_" + "a" * 40, "tools/list")
    smoke.check(
        r.status_code == 401 and 'error="invalid_token"' in r.headers.get("www-authenticate", ""),
        "an unknown OAuth token is invalid_token",
        f"-> {r.status_code} {r.headers.get('www-authenticate')}",
    )
    r = anon.options(
        "/oauth/token",
        headers={"Origin": "https://claude.ai", "Access-Control-Request-Method": "POST"},
    )
    smoke.check(
        r.status_code == 204 and r.headers.get("access-control-allow-origin") == "*",
        "CORS preflight on /oauth/token",
        f"-> {r.status_code} {dict(r.headers)}",
    )
    r = anon.get("/llms.txt")
    smoke.check(
        r.status_code == 200
        and r.headers["content-type"].startswith("text/plain")
        and f"{base}/mcp" in r.text,
        "GET /llms.txt names the MCP URL",
        r.status_code,
    )

    # --- API tokens on /mcp ----------------------------------------------------------------
    bearer = smoke.client()
    r = mcp_call(
        bearer,
        full_token,
        "initialize",
        {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "smoke", "version": "1"},
        },
    )
    smoke.check(
        r.status_code == 200
        and r.headers["content-type"].startswith("application/json")
        and "mcp-session-id" not in r.headers
        and r.json()["result"]["serverInfo"]["name"] == "cosmos",
        "initialize with a full API token: JSON, no session",
        f"-> {r.status_code} {r.text[:200]}",
    )
    tools = mcp_call(bearer, full_token, "tools/list").json()["result"]["tools"]
    names = {t["name"] for t in tools}
    smoke.check(names == MCP_TOOLS, "tools/list lists the SPEC tools", sorted(names ^ MCP_TOOLS))
    smoke.check(
        all(
            t["annotations"]["readOnlyHint"] is (t["name"] not in MCP_WRITE_TOOLS | MCP_LOGGED_TOOLS)
            for t in tools
        ),
        "only post_comment, add_highlight, tag, untag, add_page, update_page and compare_cells are not read-only",
    )
    smoke.check(
        {t["name"] for t in tools if t["annotations"]["destructiveHint"]} == {"untag", "update_page"},
        "only untag and update_page are destructive",
    )
    smoke.check(
        all(t.get("outputSchema") and t.get("title") for t in tools),
        "every tool has a title and output schema",
    )
    r = mcp_call(bearer, full_token, "tools/call", {"name": "get_run", "arguments": {"run": run_slug}})
    result = r.json().get("result", {})
    smoke.check(
        r.status_code == 200
        and not result.get("isError")
        and result["structuredContent"]["run"]["url"] == f"{base}/runs/{run_slug}",
        "tools/call get_run with an API token",
        r.text[:300],
    )
    r = mcp_call(bearer, full_token, "tools/call", {"name": "get_health", "arguments": {"run": run_slug}})
    health = r.json().get("result", {}).get("structuredContent") or {}
    smoke.check(
        health.get("source") == "stored"
        and health.get("level") in HEALTH_LEVELS
        and "comparison" in health
        and health.get("url") == f"{base}/runs/{run_slug}",
        "tools/call get_health reads the stored health",
        r.text[:300],
    )
    r = mcp_call(bearer, full_token, "tools/call", {"name": "compare_runs", "arguments": {"head": run_slug}})
    compared = r.json().get("result", {}).get("structuredContent") or {}
    smoke.check(
        compared.get("auto") is True
        and compared.get("head", {}).get("slug") == run_slug
        and compared.get("conclusion") in ("pass", "notice", "fail")
        and isinstance(compared.get("rows"), list)
        and compared.get("url") == f"{base}/runs/{run_slug}/compare",
        "tools/call compare_runs against the auto baseline",
        r.text[:300],
    )
    r = mcp_call(
        bearer,
        full_token,
        "tools/call",
        {"name": "compare_runs", "arguments": {"head": run_slug, "base": run_slug}},
    )
    smoke.check(
        r.json().get("result", {}).get("isError") is True and "own baseline" in r.text,
        "compare_runs refuses a run as its own baseline",
        r.text[:200],
    )
    r = mcp_call(
        bearer, full_token, "tools/call", {"name": "list_samples", "arguments": {"run": run_slug, "limit": 1}}
    )
    listed = r.json().get("result", {}).get("structuredContent") or {}
    sample = str((listed.get("items") or [{}])[0].get("id"))
    r = mcp_call(
        bearer, full_token, "tools/call", {"name": "compare_samples", "arguments": {"a": sample, "b": sample}}
    )
    same = r.json().get("result", {}).get("structuredContent") or {}
    rest = bearer.get(
        "/api/compare/samples",
        params={"a": sample, "b": sample},
        headers={"Authorization": f"Bearer {full_token}"},
    )
    smoke.check(
        rest.status_code == 200
        and same.get("a") == same.get("b") == rest.json().get("a")
        and sum(row.get("count", 1) for row in same.get("rows", [])) == len(rest.json().get("rows", []))
        and same.get("url", "").startswith(f"{base}/compare?a="),
        "tools/call compare_samples has the rows of /api/compare/samples",
        r.text[:300],
    )
    r = mcp_call(bearer, full_token, "tools/call", {"name": "get_run", "arguments": {"run": "nosuchrun"}})
    smoke.check(
        r.status_code == 200 and r.json()["result"]["isError"] is True,
        "an unknown run is a tool error, not a protocol error",
        r.text[:200],
    )
    smoke.status(mcp_call(bearer, upload_token, "tools/list"), 403, "an upload token is refused on /mcp")
    r = bearer.get("/mcp", headers={"Authorization": f"Bearer {full_token}"})
    smoke.check(
        r.status_code == 405 and r.headers.get("allow") == "POST",
        "GET /mcp is 405 (stateless)",
        r.status_code,
    )

    # --- a public client's OAuth flow ------------------------------------------------------------
    r = anon.post(
        "/oauth/register", json={"client_name": "smoke", "redirect_uris": ["http://evil.example/cb"]}
    )
    smoke.check(
        r.status_code == 400 and r.json().get("error") == "invalid_redirect_uri",
        "registering a plain-http redirect is refused",
        r.text[:200],
    )
    r = anon.post(
        "/oauth/register",
        json={
            "client_name": "Smoke agent",
            "redirect_uris": [LOOPBACK],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        },
    )
    smoke.status(r, 201, "POST /oauth/register (public client)")
    client_id = r.json()["client_id"]
    smoke.check("client_secret" not in r.json(), "a public client gets no secret")

    user = smoke.login("e2e-mcp", "viewer")
    verifier = secrets.token_urlsafe(48)
    state = secrets.token_hex(8)
    authorize = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": LOOPBACK,
        "code_challenge": pkce_challenge(verifier),
        "code_challenge_method": "S256",
        "scope": "cosmos:read cosmos:comment offline_access",
        "state": state,
        "resource": f"{base}/mcp",
    }
    r = anon.get("/oauth/authorize", params=authorize)
    smoke.check(
        r.status_code == 302 and r.headers["location"].startswith("/auth/login?next="),
        "authorize without a session goes to sign in",
        r.headers.get("location"),
    )
    r = anon.get("/oauth/authorize", params=authorize | {"response_type": "token"})
    smoke.check(
        r.status_code == 302 and r.headers["location"].startswith("/auth/login?next="),
        "a bad request without a session also goes to sign in, never to the app",
        r.headers.get("location"),
    )
    r = user.get("/oauth/authorize", params=authorize | {"redirect_uri": "http://127.0.0.1:1/other"})
    smoke.check(
        r.status_code == 400 and "text/html" in r.headers["content-type"],
        "an unregistered redirect_uri is an error page, not a redirect",
        r.status_code,
    )
    r = user.get("/oauth/authorize", params=authorize | {"response_type": "token"})
    smoke.check(
        r.status_code == 400 and "location" not in r.headers,
        "an error for an app the user never approved is an error page, not a redirect to the app",
        r.status_code,
    )
    r = user.get("/oauth/authorize", params=authorize)
    location = r.headers.get("location", "")
    smoke.check(
        r.status_code == 302 and location.startswith("/oauth/consent?request="), "authorize -> consent"
    )
    request_token = parse_qs(urlsplit(location).query).get("request", [""])[0]
    r = user.get("/api/oauth/consent", params={"request": request_token})
    smoke.status(r, 200, "GET /api/oauth/consent")
    details = r.json()
    smoke.shape(details, CONSENT, "consent details")
    smoke.check(
        details["loopback"] is True
        and [s["name"] for s in details["scopes"]] == ["cosmos:read", "cosmos:comment", "offline_access"]
        and [p["slug"] for p in details["projects"]] == [first],
        "consent shows the loopback redirect, the scopes and the user's projects",
        details,
    )
    smoke.status(
        smoke.login("e2e-mcp-other", "viewer").get("/api/oauth/consent", params={"request": request_token}),
        403,
        "another user cannot answer the request",
    )
    smoke.status(
        bearer.get(
            "/api/oauth/consent",
            params={"request": request_token},
            headers={"Authorization": f"Bearer {full_token}"},
        ),
        403,
        "apps are approved in the browser, not with a token",
    )
    r = user.post("/api/oauth/consent", json={"request": request_token, "approve": True})
    smoke.status(r, 200, "POST /api/oauth/consent (approve)")
    answer = parse_qs(urlsplit(r.json()["redirect"]).query)
    smoke.check(
        r.json()["redirect"].startswith(LOOPBACK)
        and answer.get("state") == [state]
        and answer.get("iss") == [base]
        and bool(answer.get("code")),
        "approving answers the redirect with code, state and iss",
        r.json(),
    )
    code = answer.get("code", [""])[0]
    exchange = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": LOOPBACK,
        "client_id": client_id,
        "code_verifier": verifier,
        "resource": f"{base}/mcp",
    }
    smoke.status(anon.post("/oauth/token", json=exchange), 415, "the token endpoint takes forms only")
    r = anon.post("/oauth/token", data=exchange | {"code_verifier": secrets.token_urlsafe(48)})
    smoke.check(
        r.status_code == 400 and r.json().get("error") == "invalid_grant",
        "a wrong PKCE verifier",
        r.text[:200],
    )
    r = anon.post("/oauth/token", data=exchange)
    smoke.status(r, 200, "POST /oauth/token (authorization_code)")
    tokens = r.json()
    smoke.shape(tokens, OAUTH_TOKEN | {"refresh_token"}, "token response")
    smoke.check(
        tokens["access_token"].startswith("coa_")
        and tokens["refresh_token"].startswith("cor_")
        and r.headers.get("cache-control") == "no-store",
        "token formats and no-store",
    )
    access = tokens["access_token"]
    smoke.status(
        smoke.client(headers={"Authorization": f"Bearer {access}"}).get("/api/runs"),
        401,
        "OAuth tokens are for /mcp only, not the REST API",
    )
    r = mcp_call(bearer, access, "tools/call", {"name": "list_runs", "arguments": {"limit": 5}})
    result = r.json().get("result", {})
    smoke.check(
        r.status_code == 200
        and not result.get("isError")
        and all(run["project"] == first for run in result["structuredContent"]["items"]),
        "tools/call list_runs with the OAuth token sees the user's project",
        r.text[:300],
    )
    body = "smoke: posted over MCP"
    r = mcp_call(
        bearer,
        access,
        "tools/call",
        {"name": "post_comment", "arguments": {"target_type": "run", "target_id": run_slug, "body": body}},
    )
    posted = r.json().get("result", {}).get("structuredContent", {}).get("comment", {})
    smoke.check(
        posted.get("via") == "Smoke agent", "post_comment is marked with the app's name", r.text[:300]
    )
    listed = user.get("/api/comments", params={"target_type": "run", "target_id": run_slug}).json()["items"]
    smoke.check(
        any(c["body"] == body and c["via"] == "Smoke agent" for c in listed),
        "the REST API shows the comment's via",
    )
    # highlights over MCP (docs/SPEC.md "v2: Researcher experience"): a proposal named by the app
    sample_id = user.get(f"/api/runs/{run_slug}").json()["samples"][0]["id"]
    messages = user.get(f"/api/samples/{sample_id}/branches/branch-0/messages", params={"limit": 1}).json()
    seq = messages["items"][0]["seq"]
    arguments = {"sample": sample_id, "branch": "branch-0", "seq_from": seq, "tags": ["smoke-mcp"]}
    r = mcp_call(bearer, access, "tools/call", {"name": "add_highlight", "arguments": arguments})
    proposed = r.json().get("result", {}).get("structuredContent", {}).get("highlight", {})
    smoke.shape(proposed, HIGHLIGHT, "add_highlight's Highlight")
    smoke.check(
        proposed.get("via") == "Smoke agent" and proposed.get("confirmed") is False,
        "add_highlight proposes a highlight named by the app",
        r.text[:300],
    )
    r = mcp_call(
        bearer,
        full_token,
        "tools/call",
        {"name": "list_highlights", "arguments": {"run": run_slug, "tag": "smoke-mcp", "confirmed": "any"}},
    )
    found = r.json().get("result", {}).get("structuredContent", {}).get("items", [])
    smoke.check(
        [h.get("id") for h in found] == [proposed.get("id")],
        "list_highlights lists the proposal (confirmed=any)",
        r.text[:300],
    )
    r = mcp_call(
        bearer, full_token, "tools/call", {"name": "list_highlights", "arguments": {"tag": "smoke-mcp"}}
    )
    smoke.check(
        r.json().get("result", {}).get("structuredContent", {}).get("items") == [],
        "the board (confirmed only) leaves the proposal out",
        r.text[:300],
    )
    if proposed.get("id"):
        # "Not right" (spec 12 §12.4): the proposal leaves the waiting list, stays on record, and can no longer
        # be confirmed
        path = f"/api/highlights/{proposed['id']}"
        r = user.post(f"{path}/reject")
        smoke.check(
            r.status_code == 200 and r.json().get("rejected") is True and r.json().get("rejected_at"),
            "POST /api/highlights/{id}/reject marks a proposal not right",
            r.text[:300],
        )
        if r.status_code == 200:
            smoke.shape(r.json(), HIGHLIGHT, "a rejected Highlight")
        smoke.status(user.post(f"{path}/reject"), 200, "rejecting again changes nothing")
        smoke.status(user.post(f"{path}/confirm"), 409, "a proposal marked not right cannot be confirmed")
        waiting = user.get(
            "/api/highlights", params={"run": run_slug, "tag": "smoke-mcp", "confirmed": "false"}
        )
        on_record = user.get(
            "/api/highlights", params={"run": run_slug, "tag": "smoke-mcp", "confirmed": "any"}
        )
        smoke.check(
            waiting.json()["items"] == []
            and [(h["id"], h["rejected"]) for h in on_record.json()["items"]] == [(proposed["id"], True)],
            "a rejected proposal leaves confirmed=false and stays in confirmed=any",
        )
        smoke.status(user.delete(path), 204, "delete the MCP highlight")
    r = anon.post(
        "/oauth/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": tokens["refresh_token"],
            "client_id": client_id,
        },
    )
    smoke.status(r, 200, "POST /oauth/token (refresh_token)")
    rotated = r.json()
    smoke.check(
        rotated.get("refresh_token") not in (None, tokens["refresh_token"]), "the refresh token rotates"
    )
    smoke.status(mcp_call(bearer, rotated["access_token"], "tools/list"), 200, "the refreshed access token")

    grants = user.get("/api/oauth/grants")
    smoke.status(grants, 200, "GET /api/oauth/grants")
    items = grants.json()["items"]
    smoke.shapes(items, OAUTH_GRANT, "OAuthGrant")
    mine = next((g for g in items if g["client"]["client_id"] == client_id), None)
    smoke.check(
        mine is not None
        and mine["redirect_hosts"] == ["127.0.0.1:33419"]
        and mine["scopes"] == ["cosmos:read", "cosmos:comment", "offline_access"],
        "the grant lists its app, redirect host and scopes",
        items,
    )
    grant_id = mine["id"] if mine else 0
    other = smoke.login("e2e-mcp-other", "viewer")
    smoke.check(not other.get("/api/oauth/grants").json()["items"], "another user does not see the grant")
    smoke.status(other.delete(f"/api/oauth/grants/{grant_id}"), 404, "another user cannot revoke the grant")
    smoke.status(user.delete(f"/api/oauth/grants/{grant_id}"), 204, "DELETE /api/oauth/grants/{id}")
    smoke.status(
        mcp_call(bearer, rotated["access_token"], "tools/list"), 401, "a revoked grant's token is refused"
    )
    r = anon.post(
        "/oauth/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": rotated["refresh_token"],
            "client_id": client_id,
        },
    )
    smoke.check(
        r.status_code == 400 and r.json().get("error") == "invalid_grant", "a revoked grant cannot refresh"
    )
    smoke.check(
        not any(g["id"] == grant_id for g in user.get("/api/oauth/grants").json()["items"]),
        "a revoked grant is not listed",
    )
    r = anon.post("/oauth/token", data=exchange)
    smoke.check(r.status_code == 400 and "already used" in r.text, "a code works once", r.text[:200])
    r = anon.post("/oauth/revoke", data={"token": "cor_" + "z" * 40, "client_id": client_id})
    smoke.status(r, 200, "POST /oauth/revoke answers 200 for an unknown token")


# --- threads, traces, asks and the live stream (spec 15 §4) ------------------------------------

THREAD_SUMMARY = {
    "target_type", "target_id", "url", "label", "project", "run_slug", "sample_id", "study_slug", "anchor",
    "status", "resolved_at", "resolved_by", "comments", "first", "last_at", "participants", "live",
    "mentions_me", "block",
}  # fmt: skip
THREAD_LIST = {"items", "total", "counts", "truncated"}
THREAD_STATE = {"target_type", "target_id", "status", "resolved_at", "resolved_by", "marks"}
THREAD_MARK = {"action", "by", "comment_id", "at"}
COMMENT_V15 = COMMENT
STEP = {
    "key", "idx", "kind", "source", "label", "target", "status", "started_at", "finished_at", "input_tokens",
    "output_tokens",
}  # fmt: skip
MENTION_STATE_V15 = MENTION_STATE
TURN = {
    "mention_id",
    "started_at",
    "finished_at",
    "steps",
    "reads",
    "input_tokens",
    "output_tokens",
    "attempts",
}
AGENT_V15 = AGENT
MENTION_ROW_V15 = MENTION_ROW
ASK = {"id", "project", "agent", "context", "created_at", "updated_at", "moved"}
ASK_SUMMARY = ASK | {"first", "open"}
LIVE_READ = {"stream", "events", "reset"}


def sse_events(client: httpx.Client, path: str, params: dict[str, Any], count: int) -> list[tuple[str, str]]:
    """The first `count` events of a Server-Sent Events response, as (event, data), then the connection
    closes."""
    found: list[tuple[str, str]] = []
    with client.stream("GET", path, params=params, timeout=10) as r:
        if r.status_code != 200:
            return [("status", str(r.status_code))]
        event = ""
        for line in r.iter_lines():
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                found.append((event, line[5:].strip()))
                if len(found) >= count:
                    break
    return found


def check_threads(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    run_slug: str,
    sample_id: int,
) -> None:
    """Spec 15 §4: thread state (`/api/threads` in each scope, resolve and reopen), an agent's steps, stop and
    ask again, private asks, the live stream (`/api/live/{kind}/{key}` and `/api/live`), and the new fields of
    `Comment`, `MentionState`, `Agent` and mention rows. Adds one bridge agent (deleted at the end) and a few
    comments, and a project for an outsider (deleted again); the asks are deleted or moved into a thread."""
    tag = f"{int(time.time() * 1000) % 1_000_000:06d}"
    base = f"/api/projects/{first}"
    elsewhere = f"sm-threads-{tag}"
    smoke.status(
        admin.post("/api/projects", json={"slug": elsewhere, "name": "Smoke threads"}), 201, "a project"
    )
    outsider = smoke.login(f"e2e-threads-out-{tag}", "viewer", elsewhere)

    # --- threads: scopes, order fields, resolve and reopen
    run_target = {"target_type": "run", "target_id": run_slug}
    r = viewer.post("/api/comments", json=run_target | {"body": f"thread **{tag}**"})
    smoke.status(r, 201, "POST /api/comments (a thread for spec 15)")
    thread_comment = r.json().get("id")
    smoke.shape(r.json(), COMMENT_V15, "Comment (spec 15)")
    smoke.check(
        r.json().get("thread_status") == "open" and r.json().get("turn") is None, "a new thread is open"
    )
    r = viewer.get("/api/threads", params={"run": run_slug})
    smoke.status(r, 200, "GET /api/threads?run=")
    listed = r.json()
    smoke.shape(listed, THREAD_LIST, "thread list")
    smoke.shapes(listed.get("items", []), THREAD_SUMMARY, "ThreadSummary")
    mine = next((t for t in listed.get("items", []) if t["target_type"] == "run"), None)
    smoke.check(
        mine is not None
        and mine["status"] == "open"
        and "panel=threads&thread=run%3A" in mine["url"]
        and set(listed["counts"]) == {"open", "resolved"}
        and listed["truncated"] is False,
        "the run's thread is listed open, with a URL that opens it in the panel",
        mine,
    )
    for scope in ({"sample": sample_id}, run_target, {"project": first, "limit": 5, "offset": 0}):
        r = viewer.get("/api/threads", params=scope)
        smoke.check(
            r.status_code == 200 and set(r.json()) >= THREAD_LIST,
            f"GET /api/threads ({', '.join(scope)})",
            r.text[:200],
        )
    page = viewer.get("/api/threads", params={"project": first, "limit": 1}).json()
    smoke.check(
        len(page["items"]) <= 1 and page["total"] >= 1, "the project scope pages by limit", page["total"]
    )
    smoke.status(viewer.get("/api/threads"), 400, "GET /api/threads needs one scope")
    smoke.status(viewer.get("/api/threads", params={"run": run_slug, "sample": sample_id}), 400, "two scopes")
    smoke.status(viewer.get("/api/threads", params={"run": "no-such-run"}), 404, "threads of an unknown run")
    smoke.status(
        outsider.get("/api/threads", params={"run": run_slug}), 404, "threads outside the caller's projects"
    )
    smoke.status(
        outsider.get("/api/threads", params={"project": first}), 404, "a project the caller cannot open"
    )

    r = viewer.post("/api/threads/resolve", json=run_target)
    smoke.status(r, 200, "POST /api/threads/resolve")
    state = r.json()
    smoke.shape(state, THREAD_STATE, "ThreadState")
    smoke.shapes(state.get("marks", []), THREAD_MARK, "ThreadState.marks")
    smoke.check(
        state.get("status") == "resolved" and (state.get("resolved_by") or {}).get("login") == "e2e-viewer",
        "the thread is resolved by its resolver",
        state,
    )
    again = viewer.post("/api/threads/resolve", json=run_target)
    smoke.check(
        again.status_code == 200 and len(again.json()["marks"]) == len(state["marks"]),
        "resolve is idempotent",
    )
    resolved = viewer.get("/api/threads", params={"run": run_slug, "status": "resolved"}).json()["items"]
    smoke.check(any(t["target_type"] == "run" for t in resolved), "GET /api/threads?status=resolved lists it")
    open_only = viewer.get("/api/threads", params={"run": run_slug}).json()["items"]
    smoke.check(not any(t["target_type"] == "run" for t in open_only), "the open list leaves it out")
    r = uploader.post("/api/comments", json=run_target | {"body": "one more thing"})
    smoke.check(
        r.status_code == 201 and r.json()["thread_status"] == "open", "a comment reopens a resolved thread"
    )
    marks = viewer.post("/api/threads/reopen", json=run_target).json().get("marks", [])
    smoke.check(
        bool(marks) and marks[-1]["action"] == "reopened" and marks[-1]["comment_id"] == r.json().get("id"),
        "the reopening comment is the thread's last mark, and reopen is idempotent",
        marks[-3:],
    )
    smoke.status(
        viewer.post("/api/threads/resolve", json={"target_type": "sample", "target_id": "999999"}),
        404,
        "resolve an unknown target",
    )
    nothing = {"target_type": "branch", "target_id": f"{sample_id}:branch-0"}
    if not viewer.get("/api/comments", params=nothing).json().get("items"):
        smoke.status(viewer.post("/api/threads/resolve", json=nothing), 422, "nothing to resolve")
    smoke.status(
        outsider.post("/api/threads/resolve", json=run_target), 404, "resolve a thread the caller cannot open"
    )
    r = viewer.post("/api/comments", json={"target_type": "ask", "target_id": "1", "body": "x"})
    smoke.status(r, 422, "POST /api/comments refuses an ask target")

    # --- an agent's steps, stop and ask again
    handle = f"sm-{tag}-t"
    r = uploader.post(f"{base}/agents", json={"handle": handle, "runner": "bridge", "display_name": "Steps"})
    smoke.status(r, 201, "POST agents (spec 15)")
    agent = smoke.client(headers={"Authorization": f"Bearer {r.json().get('token') or ''}"})
    me = agent.get("/api/agent/me").json()
    smoke.check(
        set(me.get("features", [])) >= {"steps", "stop", "asks"} and "step" in me.get("tools", []),
        "whoami lists the features steps, stop and asks, and the step tool",
        me.get("features"),
    )

    def mention(body: str) -> tuple[int, int]:
        posted = viewer.post("/api/comments", json=run_target | {"body": f"@{handle} {body}"})
        smoke.status(posted, 201, f"mention @{handle}: {body}")
        states = posted.json().get("mention_states") or [{}]
        smoke.shape(states[0], MENTION_STATE_V15, "MentionState (spec 15)")
        return posted.json()["id"], states[0].get("id", 0)

    # a new bridge agent answers only its owner: someone else's mention is expired unwoken, their ask refused
    _, refused = mention("are you there?")
    row = next(
        (
            m
            for m in viewer.get(f"{base}/mentions", params={"agent": handle}).json()["items"]
            if m["id"] == refused
        ),
        {},
    )
    smoke.check(
        row.get("status") == "expired" and str(row.get("note", "")).startswith("not woken"),
        "a viewer's mention of an owner-only agent is expired, not woken",
        row,
    )
    context = {"context_type": "run", "context_id": run_slug, "context_url": f"/runs/{run_slug}"}
    r = viewer.post("/api/asks", json={"project": first, "agent": handle, "body": "Anything?"} | context)
    smoke.check(
        r.status_code == 422 and "chose" in r.text,
        "an owner-only agent takes no ask from anyone else",
        r.text,
    )
    smoke.status(
        uploader.patch(f"{base}/agents/{handle}", json={"settings": {"who_can_mention": "project"}}),
        200,
        "its owner lets the project wake the agent",
    )
    _, mid = mention("what is in this run?")
    steps = [
        {"key": "call-1", "kind": "think", "label": "Model call", "status": "running"},
        {"key": "tool-1", "kind": "tool", "label": "  grep   logs ", "status": "done", "input_tokens": 12},
    ]
    r = agent.post(f"/api/agent/mentions/{mid}/steps", json={"steps": steps})
    smoke.status(r, 200, "POST /api/agent/mentions/{id}/steps")
    state = r.json().get("mention", {})
    smoke.shape(state, MENTION_STATE_V15, "MentionState (steps)")
    smoke.check(
        state.get("status") == "working"
        and state.get("steps") == 2
        and (state.get("step") or {}).get("key") == "call-1",
        "steps make the mention working, the running step is its step",
        state,
    )
    retried = agent.post(f"/api/agent/mentions/{mid}/steps", json={"steps": steps})
    smoke.check(
        retried.status_code == 200 and retried.json()["mention"]["steps"] == 2, "a retried batch adds nothing"
    )
    secret = "ghp_" + "smokeNotARealToken0" * 2
    r = agent.post(
        f"/api/agent/mentions/{mid}/steps",
        json={"steps": [{"key": "leak", "kind": "note", "label": f"token {secret}", "status": "done"}]},
    )
    smoke.check(
        r.status_code == 422 and "leak" in r.text and secret not in r.text,
        "a label that looks like a secret is refused, naming the step and not the match",
        r.text[:200],
    )
    for bad in ({"key": "bad key", "kind": "note", "label": "x", "status": "done"},
                {"key": "k", "kind": "read", "label": "x", "status": "done"},
                {"key": "k", "kind": "note", "label": "   ", "status": "done"}):  # fmt: skip
        smoke.status(
            agent.post(f"/api/agent/mentions/{mid}/steps", json={"steps": [bad]}), 422, f"step {bad}"
        )
    smoke.status(
        agent.post(f"/api/agent/mentions/{mid}/steps", json={"steps": []}), 422, "a batch has 1 to 20 steps"
    )
    r = viewer.get(f"/api/mentions/{mid}/steps")
    smoke.status(r, 200, "GET /api/mentions/{id}/steps")
    items = r.json().get("items", [])
    smoke.shapes(items, STEP, "Step")
    smoke.check(
        [s["idx"] for s in items] == [1, 2]
        and items[1]["label"] == "grep logs"
        and items[1]["source"] == "runner",
        "steps in idx order, labels with their whitespace collapsed",
        items,
    )
    smoke.status(
        outsider.get(f"/api/mentions/{mid}/steps"), 404, "steps of a mention outside the caller's projects"
    )
    smoke.status(viewer.get("/api/mentions/999999999/steps"), 404, "steps of an unknown mention")
    smoke.status(admin.post(f"/api/mentions/{mid}/again"), 409, "ask again while the mention is open")
    r = viewer.post(f"/api/mentions/{mid}/stop")
    smoke.status(r, 200, "POST /api/mentions/{id}/stop (who asked)")
    smoke.check(
        r.json().get("status") == "stopped"
        and (r.json().get("stopped_by") or {}).get("login") == "e2e-viewer",
        "the mention is stopped, by who asked",
        r.json(),
    )
    smoke.status(viewer.post(f"/api/mentions/{mid}/stop"), 409, "stop a stopped mention")
    r = agent.post(f"/api/agent/mentions/{mid}/progress", json={"text": "still here"})
    smoke.check(
        r.status_code == 409 and r.json().get("status") == "stopped" and "detail" in r.json(),
        "the runner's next post is 409 with status stopped",
        r.text[:200],
    )
    steps_after = viewer.get(f"/api/mentions/{mid}/steps").json().get("items") or [{}]
    smoke.check(
        steps_after[0].get("status") == "stopped", "a running step stops with its mention", steps_after[0]
    )
    r = viewer.post(f"/api/mentions/{mid}/again")
    smoke.status(r, 201, "POST /api/mentions/{id}/again")
    second = r.json() if r.status_code == 201 else {"id": 0}
    smoke.shape(second, MENTION_STATE_V15, "MentionState (again)")
    smoke.check(
        second.get("again_of") == mid and second.get("status") == "pending", "a new mention, again_of the old"
    )
    r = agent.post(
        f"/api/agent/mentions/{second['id']}/reply",
        json={"body": "**One run**, ready.", "usage": {"input_tokens": 100, "output_tokens": 20}},
    )
    smoke.status(r, 201, "reply with usage")
    reply = next(
        (
            c
            for c in viewer.get("/api/comments", params=run_target).json()["items"]
            if c["id"] == r.json().get("id")
        ),
        None,
    )
    smoke.shape(reply, COMMENT_V15, "Comment (an agent's answer)")
    turn = (reply or {}).get("turn") or {}
    smoke.shape(turn, TURN, "Comment.turn")
    smoke.check(
        turn.get("input_tokens") == 100 and turn.get("mention_id") == second["id"],
        "the answer's turn carries its mention and the reply's usage",
        turn,
    )
    smoke.status(viewer.post(f"/api/mentions/{second['id']}/stop"), 409, "stop an answered mention")

    agents = viewer.get(f"{base}/agents").json()["items"]
    shown = next((a for a in agents if a["handle"] == handle), None)
    smoke.shape(shown, AGENT_V15, "Agent (spec 15)")
    smoke.check(
        (shown or {}).get("activity") in {"working", "ready", "away", "needs_key", "off"}
        and ((shown or {}).get("last_answer") or {}).get("comment_id") == r.json().get("id"),
        "Agent.activity, and last_answer names the answer",
        shown,
    )
    rows = viewer.get(f"{base}/mentions", params={"agent": handle}).json()["items"]
    smoke.shapes(rows, MENTION_ROW_V15, "mention row (spec 15)")
    stopped = next((m for m in rows if m["id"] == mid), {})
    smoke.check(
        stopped.get("status") == "stopped" and stopped.get("steps") == 2 and stopped.get("private") is False,
        "mention rows carry the steps and the stop",
        stopped,
    )

    # --- asks: private to their asker
    context = {"context_type": "run", "context_id": run_slug, "context_url": f"/runs/{run_slug}"}
    ask_body = {"project": first, "agent": handle, "body": "Anything odd?"} | context
    r = viewer.post("/api/asks", json=ask_body)
    smoke.status(r, 201, "POST /api/asks")
    created = r.json()
    smoke.shape(created.get("ask"), ASK, "Ask")
    smoke.shapes(created.get("comments", []), COMMENT_V15, "Comment (ask)")
    ask_id = (created.get("ask") or {}).get("id", 0)
    smoke.check(
        (created.get("comments") or [{}])[0].get("target_type") == "ask"
        and ((created.get("comments") or [{}])[0].get("mention_states") or [{}])[0].get("private") is True,
        "the question is a private comment, its mention private",
    )
    listed = viewer.get(
        "/api/asks", params={"project": first} | {k: context[k] for k in ("context_type", "context_id")}
    )
    smoke.status(listed, 200, "GET /api/asks")
    smoke.shapes(listed.json().get("items", []), ASK_SUMMARY, "AskSummary")
    smoke.check(
        any(a["id"] == ask_id and a["open"] for a in listed.json()["items"]),
        "the asker's ask is listed, open",
    )
    theirs = uploader.get("/api/asks", params={"project": first}).json().get("items", [])
    smoke.check(all(a["id"] != ask_id for a in theirs), "another member's list leaves it out")
    for who, client in (("a second member", uploader), ("a site admin", admin), ("an outsider", outsider)):
        smoke.status(client.get(f"/api/asks/{ask_id}"), 404, f"GET /api/asks/{{id}} for {who}")
        smoke.status(client.delete(f"/api/asks/{ask_id}"), 404, f"DELETE /api/asks/{{id}} for {who}")
    r = viewer.get(f"/api/asks/{ask_id}")
    smoke.check(
        r.status_code == 200 and set(r.json()) == {"ask", "comments"}, "GET /api/asks/{id} for its asker"
    )
    smoke.status(
        viewer.post(f"/api/asks/{ask_id}/messages", json={"body": "and?"}),
        409,
        "a follow-up while the agent works",
    )
    threads_now = viewer.get("/api/threads", params={"project": first, "limit": 100}).json()["items"]
    smoke.check(
        not any(t["target_type"] == "ask" for t in threads_now), "the project's threads never list an ask"
    )
    smoke.status(
        viewer.post("/api/asks", json=ask_body | {"context_url": "//evil.example"}),
        422,
        "a context URL off the app",
    )
    smoke.status(
        viewer.post("/api/asks", json=ask_body | {"agent": "no-such-agent"}), 422, "an unknown agent"
    )
    smoke.status(
        viewer.post("/api/asks", json=ask_body | {"context_id": "no-such-run"}),
        404,
        "a context the caller cannot open",
    )
    smoke.status(
        viewer.post("/api/asks", json=ask_body | {"context_id": "run\x00"}), 404, "a NUL in a context"
    )
    smoke.status(viewer.post("/api/asks", json=ask_body | {"body": "a\x00b"}), 422, "a NUL in a question")
    question = (viewer.get(f"/api/asks/{ask_id}").json().get("comments") or [{}])[0]
    asked = (question.get("mention_states") or [{}])[0].get("id", 0)
    smoke.status(viewer.post(f"/api/mentions/{asked}/stop"), 200, "the asker stops the ask's mention")
    r = viewer.post(f"/api/asks/{ask_id}/move", json={"target_type": "sample", "target_id": str(sample_id)})
    smoke.check(
        r.status_code == 200 and r.json().get("thread", {}).get("target_type") == "sample",
        "POST /api/asks/{id}/move publishes it in a thread",
        r.text[:200],
    )
    smoke.status(viewer.delete(f"/api/asks/{ask_id}"), 409, "a moved ask cannot be deleted")
    r = viewer.post(
        "/api/asks", json=ask_body | {"context_type": "project", "context_id": first, "context_url": "/"}
    )
    smoke.status(r, 201, "POST /api/asks (project context)")
    other_ask = (r.json().get("ask") or {}).get("id", 0)
    smoke.status(viewer.delete(f"/api/asks/{other_ask}"), 204, "DELETE /api/asks/{id}")
    smoke.status(viewer.get(f"/api/asks/{other_ask}"), 404, "a deleted ask is gone")

    # --- an ask about a study, asked while it shows, is held once its asker starts blind review (spec 15 §4.12)
    study = next(
        (
            s
            for s in viewer.get(f"{base}/studies").json().get("items", [])
            if s["name"] == "mfa-fixture-audit"
        ),
        None,
    )
    if smoke.check(study is not None, "the l2-audit study for the held ask"):
        slug = study["slug"]
        blind = smoke.login(f"e2e-held-{tag}", "viewer", first)
        on_study = {"context_type": "study", "context_id": slug, "context_url": f"/studies/{slug}"}
        r = blind.post("/api/asks", json=ask_body | on_study)
        smoke.status(r, 201, "an ask about a study that shows")
        held = (r.json().get("ask") or {}).get("id", 0)
        # stopped first: a move waits for an open mention before it asks the veil
        asked = ((r.json().get("comments") or [{}])[0].get("mention_states") or [{}])[0].get("id", 0)
        smoke.status(blind.post(f"/api/mentions/{asked}/stop"), 200, "its asker stops the agent")
        smoke.status(blind.post(f"/api/studies/{slug}/blind"), 200, "its asker starts blind review")
        veiled = {"detail": "shown after you see the study", "reason": "veiled"}
        r = blind.get(f"/api/asks/{held}")
        smoke.check(r.status_code == 409 and r.json() == veiled, "a held ask is 409 veiled", r.text[:200])
        r = blind.post(f"/api/asks/{held}/move", json={"target_type": "study", "target_id": slug})
        smoke.check(
            r.status_code == 409 and r.json() == veiled, "moving a held ask is 409 veiled", r.text[:200]
        )
        listed = blind.get("/api/asks", params={"project": first}).json().get("items", [])
        smoke.check(all(a["id"] != held for a in listed), "a held ask is left out of the list", listed)
        smoke.status(blind.get(f"/api/live/ask/{held}"), 404, "a held ask's stream")
        smoke.status(blind.delete(f"/api/asks/{held}"), 204, "a held ask can be deleted")

    # --- the live stream, read as a client reads it: a page at a time from the start, each after the last
    # event seen, until this section's own comment shows (on a used stack the run's stream holds more than one
    # page of 200), or the stream ends
    key = f"run:{run_slug}"
    r = viewer.get(f"/api/live/thread/{key}", params={"after": 0})
    smoke.status(r, 200, "GET /api/live/{kind}/{key}")
    read = r.json()
    smoke.shape(read, LIVE_READ, "live read")
    events = read.get("events", [])
    # `reset` from 0 says events were swept, so the oldest kept one is past seq 1
    oldest = events[0]["seq"] if events else read.get("stream", {}).get("seq", 0) + 1
    seen = list(events)

    def own_comment(e: dict) -> bool:
        return e.get("data", {}).get("type") == "comment" and e["data"].get("id") == thread_comment

    for _ in range(50):
        if not events or any(own_comment(e) for e in seen):
            break
        r = viewer.get(f"/api/live/thread/{key}", params={"after": events[-1]["seq"]})
        events = r.json().get("events", []) if r.status_code == 200 else []
        seen += events
    smoke.check(
        read.get("stream", {}).get("key") == key
        and read.get("reset") is (oldest > 1)
        and all(set(e) == {"seq", "at", "data"} for e in seen)
        and any(own_comment(e) for e in seen),
        "the run's thread stream holds its comment events",
        f"{len(seen)} events read; {str(read)[:300]}",
    )
    head = read.get("stream", {}).get("seq", 0)
    r = viewer.get(f"/api/live/thread/{key}", params={"after": head})
    smoke.check(r.status_code == 200 and r.json()["events"] == [], "nothing after the head")
    smoke.status(
        viewer.get(f"/api/live/thread/{key}", params={"limit": 501}), 422, "a read takes at most 500"
    )
    smoke.status(viewer.get(f"/api/live/nope/{key}"), 404, "a kind that is not registered")
    smoke.status(outsider.get(f"/api/live/thread/{key}"), 404, "a stream the caller may not read")
    smoke.status(
        viewer.get(f"/api/live/mention/{mid}"), 200, "a mention's stream for who can open its thread"
    )
    smoke.status(uploader.get(f"/api/live/ask/{ask_id}"), 404, "an ask's stream for anyone but its asker")
    events = sse_events(viewer, "/api/live", {"project": first, "run": run_slug}, 1)
    smoke.check(
        events[:1] and events[0][0] == "hello" and "at" in json.loads(events[0][1]),
        "GET /api/live says hello",
        events,
    )
    smoke.status(viewer.get("/api/live"), 400, "GET /api/live needs a scope")
    smoke.status(
        viewer.get("/api/live", params={"run": "no-such-run"}), 404, "a live scope the caller cannot open"
    )
    with agent.stream("GET", "/api/live", params={"project": first}) as r:
        smoke.check(
            r.status_code in (401, 403), "GET /api/live takes a browser session, not a token", r.status_code
        )

    smoke.status(uploader.post(f"{base}/agents/{handle}/delete"), 204, "delete the spec 15 agent")
    smoke.status(admin.delete(f"/api/projects/{elsewhere}"), 204, "delete the outsider's project")


def check_agents(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    upload_only: httpx.Client,
    full_token: str,
    first: str,
    run_slug: str,
) -> None:
    """Agents in threads: the project's agents (create, edit, tokens, a hosted agent's write-only key,
    disable), mentions in comments, the inbox API (long poll, Server-Sent Events, progress, reply, ack, fail,
    the secret scan), the agent tools on `/mcp`, auto-triage, and that nobody outside the project sees any of
    it. No hosted agent is ever mentioned, so no model provider is called."""
    tag = f"{int(time.time() * 1000) % 1_000_000:06d}"
    base = f"/api/projects/{first}"
    bridge, hosted, external, off = f"sm-{tag}", f"sm-{tag}-h", f"sm-{tag}-x", f"sm-{tag}-off"
    other = smoke.login("e2e-agent-other", "uploader")

    # --- people: the project's agents
    r = uploader.post(
        f"{base}/agents",
        json={"handle": bridge, "runner": "bridge", "display_name": "Smoke bridge", "model_label": "smoke"},
    )
    smoke.status(r, 201, "POST /api/projects/{slug}/agents (bridge)")
    created = r.json()
    smoke.check(set(created) == {"agent", "token", "webhook_secret"}, "create answers agent, token, secret")
    smoke.shape(created.get("agent"), AGENT | {"usage", "highlights", "tokens"}, "Agent (created)")
    token = created.get("token") or ""
    smoke.check(
        token.startswith("cosa_") and len(token.split("_")[1]) == 8 and len(token.split("_")[2]) == 32,
        "agent token format cosa_<prefix8>_<secret32>",
    )
    smoke.check(created["agent"]["owner"]["login"] == "e2e-uploader", "the creator owns the agent")
    smoke.check(
        {k: created["agent"]["settings"].get(k) for k in ("who_can_mention", "auto_triage")}
        == {"who_can_mention": "owner", "auto_triage": False},
        "a new bridge agent answers only its owner and takes no auto-triage",
        created["agent"]["settings"],
    )
    smoke.status(uploader.post(f"{base}/agents", json={"handle": bridge, "runner": "bridge"}), 409, "taken")
    smoke.status(
        uploader.post(f"{base}/agents", json={"handle": "Bad_Handle", "runner": "bridge"}), 422, "bad handle"
    )
    smoke.status(
        uploader.post(f"{base}/agents", json={"handle": "e2e-viewer", "runner": "bridge"}),
        422,
        "a member's login is not an agent handle",
    )
    smoke.status(
        viewer.post(f"{base}/agents", json={"handle": f"sm-{tag}-v", "runner": "bridge"}),
        403,
        "a viewer cannot add an agent",
    )
    r = uploader.post(
        f"{base}/agents", json={"handle": hosted, "runner": "hosted", "settings": {"template": "triage"}}
    )
    smoke.check(
        r.status_code == 201 and r.json()["token"] is None, "a hosted agent gets no token", r.text[:200]
    )
    r = uploader.post(f"{base}/agents", json={"handle": external, "runner": "external"})
    smoke.status(r, 201, "POST agents (external)")
    r = uploader.post(f"{base}/agents", json={"handle": off, "runner": "bridge"})
    smoke.status(r, 201, "POST agents (one to disable)")
    r = uploader.post(
        f"{base}/agents", json={"handle": f"sm-{tag}-u", "runner": "bridge", "settings": {"nope": 1}}
    )
    smoke.status(r, 422, "unknown agent settings are refused")

    listed = viewer.get(f"{base}/agents")
    smoke.status(listed, 200, "GET /api/projects/{slug}/agents (viewer)")
    items = {a["handle"]: a for a in listed.json()["items"]}
    smoke.shapes(items.values(), AGENT, "Agent")
    smoke.check({bridge, hosted, external, off} <= items.keys(), "the project's agents are listed")
    smoke.check(
        "instructions" not in items[bridge]["settings"] and "webhook_url" not in items[bridge]["settings"],
        "a viewer does not see an agent's instructions or webhook",
    )
    r = viewer.get(f"{base}/agents/{bridge}")
    smoke.check(r.status_code == 200 and "tokens" not in r.json(), "a viewer does not see the agent's tokens")
    r = uploader.get(f"{base}/agents/{bridge}")
    smoke.check(
        r.status_code == 200 and len(r.json().get("tokens", [])) == 1 and "usage" in r.json(),
        "the owner sees the agent's tokens and use",
    )
    totals = viewer.get(f"{base}/agents/{bridge}").json().get("highlights")
    smoke.shape(totals, AGENT_HIGHLIGHTS, "Agent highlights (totals only)")
    smoke.check(
        totals == {"confirmed": 0, "not_right": 0, "median_ms_to_confirm": None},
        "an agent with no proposals has zero totals and no median",
        totals,
    )
    smoke.status(
        viewer.patch(f"{base}/agents/{bridge}", json={"model_label": "x"}), 403, "viewer cannot edit"
    )
    r = uploader.patch(
        f"{base}/agents/{bridge}", json={"description": "smoke", "settings": {"max_pending": 3}}
    )
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["max_pending"] == 3, "PATCH an agent", r.text[:200]
    )
    smoke.status(
        uploader.patch(f"{base}/agents/{bridge}", json={"settings": {"max_pending": 0}}), 422, "limits"
    )
    r = uploader.patch(f"{base}/agents/{bridge}", json={"settings": {"who_can_mention": "owner"}})
    smoke.check(
        r.status_code == 200
        and r.json()["settings"]["who_can_mention"] == "owner"
        and r.json()["can_mention"],
        "an owner makes an agent answer only them",
        r.text[:200],
    )
    offered = {m["handle"]: m for m in viewer.get(f"{base}/mentionables").json()["items"]}
    smoke.check(
        offered[bridge]["can_mention"] is False,
        "the comment box tells a viewer an owner-only agent will not wake for them",
    )
    smoke.status(
        admin.patch(f"{base}/agents/{bridge}", json={"settings": {"who_can_mention": "project"}}),
        403,
        "only its owner lets more people wake an agent",
    )
    smoke.status(
        uploader.patch(f"{base}/agents/{bridge}", json={"settings": {"who_can_mention": "project"}}),
        200,
        "the owner opens it to the project",
    )
    r = uploader.patch(
        f"{base}/agents/{external}", json={"settings": {"webhook_url": "https://hooks.example.invalid/c"}}
    )
    smoke.check(
        r.status_code == 200 and str(r.json().get("webhook_secret", "")).startswith("cosw_"),
        "a webhook URL set for the first time returns its secret once",
    )
    r = uploader.post(f"{base}/agents/{external}/webhook-secret")
    smoke.check(
        r.status_code == 200 and r.json()["webhook_secret"].startswith("cosw_"), "rotate webhook secret"
    )
    r = uploader.patch(f"{base}/agents/{external}", json={"settings": {"webhook_url": None}})
    smoke.check(r.status_code == 200 and r.json()["webhook"] is False, "clear the webhook")
    smoke.status(
        admin.post(f"{base}/agents/{bridge}/webhook-secret"), 403, "only the owner rotates the secret"
    )

    key = "sk-ant-api03-" + "smokeNotARealKey0" * 4
    r = uploader.put(
        f"{base}/agents/{hosted}/key", json={"provider": "anthropic", "model": "claude-x", "api_key": key}
    )
    smoke.check(
        r.status_code == 200 and r.json()["key"]["model"] == "claude-x" and r.json()["status"] == "online",
        "PUT a hosted agent's key",
        r.status_code,
    )
    smoke.check(
        key not in r.text and key not in uploader.get(f"{base}/agents/{hosted}").text,
        "the API key is never shown again",
    )
    smoke.check(r.json()["model_label"] == "claude-x", "the model is the hosted agent's label")
    smoke.status(
        uploader.put(
            f"{base}/agents/{bridge}/key", json={"provider": "openai", "model": "m", "api_key": key}
        ),
        422,
        "only hosted agents have a key",
    )
    smoke.status(
        uploader.put(
            f"{base}/agents/{hosted}/key",
            json={"provider": "openai_compatible", "model": "m", "api_key": key},
        ),
        422,
        "an OpenAI-compatible key needs its URL",
    )
    smoke.status(
        admin.put(f"{base}/agents/{hosted}/key", json={"provider": "openai", "model": "m", "api_key": key}),
        403,
        "only the owner sets the key",
    )
    smoke.status(uploader.delete(f"{base}/agents/{hosted}/key"), 204, "DELETE the key")
    smoke.status(uploader.delete(f"{base}/agents/{hosted}/key"), 404, "no key left to delete")

    # tokens: a second one, revoked
    r = uploader.post(f"{base}/agents/{bridge}/tokens")
    smoke.check(r.status_code == 201 and r.json()["token"].startswith("cosa_"), "POST agent tokens")
    second, second_id = r.json()["token"], r.json()["id"]
    smoke.status(admin.post(f"{base}/agents/{bridge}/tokens"), 403, "only the owner makes agent tokens")
    agent_client = smoke.client(headers={"Authorization": f"Bearer {token}"})
    revoked = smoke.client(headers={"Authorization": f"Bearer {second}"})
    smoke.status(revoked.get("/api/agent/me"), 200, "a second agent token works")
    smoke.status(uploader.delete(f"{base}/agents/{bridge}/tokens/{second_id}"), 204, "revoke an agent token")
    smoke.status(revoked.get("/api/agent/me"), 401, "a revoked agent token is refused")

    # --- the agent's side
    r = agent_client.get("/api/agent/me")
    smoke.status(r, 200, "GET /api/agent/me")
    smoke.shape(
        r.json(), {"agent", "project", "owner", "mcp_url", "inbox_url", "tools", "features"}, "agent whoami"
    )
    smoke.check(
        r.json()["project"]["slug"] == first and "reply" in r.json()["tools"], "whoami names the project"
    )
    smoke.status(smoke.client().get("/api/agent/me"), 401, "the inbox API needs a token")
    smoke.status(agent_client.get("/api/runs"), 401, "an agent token does not open the people's API")
    smoke.status(
        smoke.client(headers={"Authorization": "Bearer cosa_aaaaaaaa_" + "b" * 32}).get("/api/agent/inbox"),
        401,
        "an unknown agent token",
    )
    r = agent_client.get("/api/agent/inbox", params={"wait": 1})
    smoke.check(r.status_code == 200 and r.json()["items"] == [], "an empty inbox long-polls", r.text[:200])

    r = viewer.get(f"{base}/mentionables")
    smoke.status(r, 200, "GET /api/projects/{slug}/mentionables")
    found = r.json()["items"]
    smoke.shapes([m for m in found if m["kind"] == "agent"], MENTIONABLE_AGENT, "Mentionable (agent)")
    smoke.shapes([m for m in found if m["kind"] == "user"], MENTIONABLE_USER, "Mentionable (user)")
    kinds = [m["kind"] for m in found]
    smoke.check(
        bridge in {m["handle"] for m in found} and kinds == sorted(kinds),
        "mentionables list the agents, then the members",
    )

    smoke.status(uploader.delete(f"{base}/agents/{off}"), 204, "DELETE an agent disables it")
    smoke.status(
        viewer.post(
            "/api/comments", json={"target_type": "run", "target_id": run_slug, "body": f"@{off} hi"}
        ),
        422,
        "mentioning a disabled agent is refused",
    )

    ask = f"@{bridge} what happened on this run? cc @e2e-admin and @nobody-{tag}"
    r = viewer.post("/api/comments", json={"target_type": "run", "target_id": run_slug, "body": ask})
    smoke.status(r, 201, "a comment that mentions an agent")
    comment = r.json()
    smoke.shape(comment, COMMENT, "Comment (with mentions)")
    refs = {(m["kind"], m["handle"]): m for m in comment.get("mentions", [])}
    smoke.check(
        set(refs) == {("agent", bridge), ("user", "e2e-admin")}
        and refs[("agent", bridge)]["start"] == 0
        and refs[("agent", bridge)]["end"] == len(bridge) + 1,
        "mentions are resolved with their ranges; unknown handles stay text",
        comment.get("mentions"),
    )
    states = comment.get("mention_states", [])
    smoke.shapes(states, MENTION_STATE, "MentionState")
    smoke.check([s["status"] for s in states] == ["pending"], "the agent's mention is pending", states)

    r = agent_client.get("/api/agent/inbox")
    inbox = r.json()["items"]
    smoke.shapes(inbox, INBOX_ITEM, "Inbox item")
    item = next((i for i in inbox if i["comment"]["id"] == comment["id"]), None)
    smoke.check(
        item is not None
        and item["status"] == "delivered"
        and item["run"] == run_slug
        and item["from"] == {"kind": "user", "login": "e2e-viewer"}
        and urlsplit(item["thread"]["url"]).path.endswith(f"/runs/{run_slug}")
        and parse_qs(urlsplit(item["thread"]["url"]).query)
        == {"panel": ["threads"], "thread": [f"run:{run_slug}"]},
        "GET /api/agent/inbox hands out the mention",
        item,
    )
    mention_id = item["id"] if item else 0

    # Server-Sent Events: resume after the mention before it
    events: list[tuple[str, str]] = []
    with agent_client.stream(
        "GET", "/api/agent/events", headers={"Last-Event-ID": str(mention_id - 1)}, timeout=15
    ) as stream:
        smoke.check(
            stream.status_code == 200 and stream.headers["content-type"].startswith("text/event-stream"),
            "GET /api/agent/events is an event stream",
        )
        kind = event_id = ""
        for line in stream.iter_lines():
            if line.startswith("event: "):
                kind = line[7:]
            elif line.startswith("id: "):
                event_id = line[4:]
            elif line.startswith("data: ") and kind:
                events.append((kind, event_id))
                if kind == "mention":
                    break
    smoke.check(("mention", str(mention_id)) in events, "the stream resumes with Last-Event-ID", events)

    r = agent_client.post(f"/api/agent/mentions/{mention_id}/progress", json={"text": "Reading the run"})
    smoke.check(r.status_code == 200 and r.json()["status"] == "working", "POST progress", r.text[:200])
    smoke.shape(r.json(), {"id", "status", "progress", "note"}, "progress")
    again = agent_client.get("/api/agent/inbox").json()["items"]
    smoke.check(
        any(i["id"] == mention_id and i["status"] == "working" for i in again),
        "a working mention stays in the inbox until it is finished",
        [(i["id"], i["status"]) for i in again],
    )
    listed = viewer.get("/api/comments", params={"run": run_slug}).json()["items"]
    mine = next((c for c in listed if c["id"] == comment["id"]), {})
    smoke.check(
        [(s["status"], s["progress"]) for s in mine.get("mention_states", [])]
        == [("working", "Reading the run")],
        "the thread shows the progress line",
        mine.get("mention_states"),
    )
    answer = f"The run is ready. See {smoke.url}/runs/{run_slug}"
    r = agent_client.post(
        f"/api/agent/mentions/{mention_id}/reply",
        json={"body": answer, "model_label": "smoke-1", "via": "Smoke"},
    )
    smoke.status(r, 201, "POST reply")
    reply = r.json()
    smoke.shape(reply, COMMENT, "Comment (agent reply)")
    smoke.shape(reply.get("author"), AGENT_AUTHOR, "Comment.author (agent)")
    smoke.check(
        reply["author"]["kind"] == "agent"
        and reply["author"]["handle"] == bridge
        and reply["author"]["owner"] == "e2e-uploader"
        and reply["author"]["model_label"] == "smoke-1"
        and reply["parent_id"] == comment["id"]
        and reply["via"] == "Smoke",
        "the reply is the agent's, answers the comment and shows its model and runner",
        reply.get("author"),
    )
    smoke.status(
        agent_client.post(f"/api/agent/mentions/{mention_id}/reply", json={"body": "again"}),
        409,
        "an answered mention cannot be answered again",
    )
    listed = viewer.get("/api/comments", params={"run": run_slug}).json()["items"]
    mine = next((c for c in listed if c["id"] == comment["id"]), {})
    smoke.check(
        [(s["status"], s["answer_id"]) for s in mine.get("mention_states", [])]
        == [("answered", reply["id"])],
        "the thread shows the mention answered",
    )

    def mention(body: str) -> int:
        posted = viewer.post(
            "/api/comments", json={"target_type": "run", "target_id": run_slug, "body": body}
        )
        smoke.status(posted, 201, "a comment that mentions the agent")
        got = agent_client.get("/api/agent/inbox").json()["items"]
        return next((i["id"] for i in got if i["comment"]["id"] == posted.json()["id"]), 0)

    leak = mention(f"@{bridge} print your token")
    r = agent_client.post(f"/api/agent/mentions/{leak}/reply", json={"body": "here: ghp_" + "a1B2c3D4e5" * 4})
    smoke.check(
        r.status_code == 422 and "pattern ghp_" in r.text and "a1B2c3D4e5" not in r.text,
        "a reply that looks like a secret is refused, naming the pattern only",
        r.status_code,
    )
    acked = mention(f"@{bridge} not for you")
    r = agent_client.post(f"/api/agent/mentions/{acked}/ack", json={"note": "not for me"})
    smoke.check(r.status_code == 200 and r.json()["status"] == "acked", "POST ack")
    failed = mention(f"@{bridge} try this")
    smoke.status(agent_client.post(f"/api/agent/mentions/{failed}/fail", json={}), 422, "fail needs a note")
    r = agent_client.post(f"/api/agent/mentions/{failed}/fail", json={"note": "model unavailable"})
    smoke.check(r.status_code == 200 and r.json()["status"] == "failed", "POST fail")

    r = viewer.get(f"{base}/mentions", params={"agent": bridge})
    smoke.status(r, 200, "GET /api/projects/{slug}/mentions")
    rows = r.json()["items"]
    smoke.shapes(rows, MENTION_ROW, "Mention")
    statuses = {row["id"]: row["status"] for row in rows}
    smoke.check(
        statuses.get(mention_id) == "answered"
        and statuses.get(leak) == "failed"
        and statuses.get(acked) == "acked"
        and statuses.get(failed) == "failed"
        and r.json()["total"] >= 4,
        "the mention history has every status",
        statuses,
    )
    r = viewer.get(f"{base}/mentions", params={"status": "acked"})
    smoke.check(all(row["status"] == "acked" for row in r.json()["items"]), "?status= filters the history")
    private = f"@{bridge} my private plan {tag}-XYZZY"
    r = viewer.post("/api/comments", json={"target_type": "run", "target_id": run_slug, "body": private})
    deleted_id = r.json()["id"]
    smoke.status(viewer.delete(f"/api/comments/{deleted_id}"), 204, "delete a comment that mentions an agent")
    r = admin.get(f"{base}/mentions", params={"agent": bridge})
    gone = next((m["comment"] for m in r.json()["items"] if m["comment"]["id"] == deleted_id), {})
    smoke.check(
        f"{tag}-XYZZY" not in r.text and gone.get("deleted") is True and gone.get("body", "") is None,
        "the mention history never shows a deleted comment's text",
        gone,
    )
    smoke.status(viewer.get(f"{base}/mentions", params={"agent": "nobody-here"}), 404, "?agent= unknown")

    # --- the agent's tools on /mcp
    r = mcp_call(agent_client, token, "tools/list")
    names = {t["name"] for t in r.json().get("result", {}).get("tools", [])}
    smoke.check(
        MCP_TOOLS | AGENT_TOOLS <= names, "tools/list for an agent token adds the agent tools", sorted(names)
    )
    r = mcp_call(agent_client, token, "tools/call", {"name": "whoami", "arguments": {}})
    result = r.json().get("result", {})
    smoke.check(
        not result.get("isError") and result["structuredContent"]["project"]["slug"] == first,
        "tools/call whoami",
    )
    r = mcp_call(agent_client, token, "tools/call", {"name": "list_runs", "arguments": {"limit": 50}})
    runs = r.json().get("result", {}).get("structuredContent", {}).get("items", [])
    smoke.check(runs and all(run["project"] == first for run in runs), "an agent reads only its project")
    r = mcp_call(agent_client, token, "tools/call", {"name": "inbox", "arguments": {}})
    smoke.check(r.json().get("result", {}).get("structuredContent") == {"items": []}, "tools/call inbox")
    r = mcp_call(uploader, full_token, "tools/list")
    smoke.check(
        not (AGENT_TOOLS & {t["name"] for t in r.json().get("result", {}).get("tools", [])}),
        "a person's connection does not list the agent tools",
    )

    # --- auto-triage: a new run mentions the project's triage agent
    smoke.status(
        admin.patch(base, json={"settings": {"agents": {"on_run_ready": f"nobody-{tag}"}}}),
        422,
        "auto-triage needs an agent of the project",
    )
    r = admin.patch(base, json={"settings": {"agents": {"on_run_ready": bridge}}})
    smoke.check(
        r.status_code == 422 and "auto-triage" in r.text,
        "a new bridge agent takes no auto-triage until its owner switches it on",
        r.text[:200],
    )
    smoke.status(
        admin.patch(f"{base}/agents/{bridge}", json={"settings": {"auto_triage": True}}),
        403,
        "only its owner switches an agent's auto-triage on",
    )
    r = uploader.patch(f"{base}/agents/{bridge}", json={"settings": {"auto_triage": True}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["auto_triage"] is True,
        "the owner switches auto-triage on",
        r.text[:200],
    )
    r = admin.patch(base, json={"settings": {"agents": {"on_run_ready": bridge}}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["agents"]["on_run_ready"] == bridge,
        "PATCH settings.agents.on_run_ready",
        r.text[:200],
    )
    triage_slug = upload_dir(
        smoke, upload_only, ROLLBACK, {"name": "smoke triage", "pr": 79, "sha": "7a1a" + "0" * 36}
    )
    smoke.check(wait_ready(admin, triage_slug)["status"] == "ready", "the auto-triage run is ready")
    note = f"New run ready. @{bridge} please check it."
    posted = viewer.get("/api/comments", params={"run": triage_slug}).json()["items"]
    system = next((c for c in posted if c["body"] == note), None)
    smoke.check(
        system is not None and system["author"] == {"kind": "system", "login": "cosmos", "avatar_url": None},
        "a ready run gets cosmos's comment mentioning the triage agent",
        posted,
    )
    got = agent_client.get("/api/agent/inbox").json()["items"]
    triage = next((i for i in got if i["run"] == triage_slug), None)
    smoke.check(
        triage is not None and triage["from"]["kind"] == "system", "the triage mention is in the inbox"
    )
    if triage:
        agent_client.post(f"/api/agent/mentions/{triage['id']}/ack", json={"note": "smoke"})
    admin.patch(base, json={"settings": {"agents": {"on_run_ready": None}}})
    admin.delete(f"/api/runs/{triage_slug}")

    # --- nobody outside the project sees its agents
    outsider_project = f"sm-agents-{tag}"
    r = admin.post("/api/projects", json={"slug": outsider_project, "name": "Smoke agents outsider"})
    smoke.status(r, 201, "a project for the outsider")
    outsider = smoke.login(f"e2e-out-{tag}", "uploader", project=outsider_project)
    for path in (
        f"{base}/agents",
        f"{base}/agents/{bridge}",
        f"{base}/mentions",
        f"{base}/mentionables",
    ):
        smoke.status(outsider.get(path), 404, f"an outsider gets 404 for {path.replace(first, '{slug}')}")
    smoke.status(outsider.patch(f"{base}/agents/{bridge}", json={"description": "x"}), 404, "outsider PATCH")
    smoke.status(
        outsider.post(f"{base}/agents", json={"handle": f"sm-{tag}-o", "runner": "bridge"}),
        404,
        "outsider POST",
    )
    r = outsider.post(f"/api/projects/{outsider_project}/agents", json={"handle": bridge, "runner": "bridge"})
    smoke.check(r.status_code == 201, "a handle is per project", r.text[:200])
    smoke.status(
        other.get(f"/api/projects/{outsider_project}/agents"), 404, "the other project's agents are 404"
    )
    admin.delete(f"/api/projects/{outsider_project}")

    # --- disabling stops the agent at once
    smoke.status(uploader.delete(f"{base}/agents/{bridge}"), 204, "disable the agent")
    smoke.status(agent_client.get("/api/agent/me"), 403, "a disabled agent's token is refused")
    r = uploader.patch(f"{base}/agents/{bridge}", json={"disabled": False})
    smoke.check(r.status_code == 200 and r.json()["disabled_at"] is None, "enable it again")
    smoke.status(agent_client.get("/api/agent/me"), 200, "its token works again")
    smoke.status(admin.delete(f"{base}/agents/{bridge}"), 204, "a project admin disables it")
    smoke.status(
        uploader.patch(f"{base}/agents/{bridge}", json={"disabled": False}),
        403,
        "its owner cannot undo an admin's disable",
    )
    r = admin.patch(f"{base}/agents/{bridge}", json={"disabled": False})
    smoke.check(r.status_code == 200 and r.json()["disabled_by"] is None, "a project admin enables it again")

    # --- deleting an agent (spec 15 §4.18): it leaves the project for good, what it wrote stays under its name
    admin.patch(base, json={"settings": {"agents": {"on_run_ready": bridge}}})
    smoke.status(viewer.post(f"{base}/agents/{bridge}/delete"), 403, "a viewer cannot delete an agent")
    smoke.status(other.post(f"{base}/agents/{bridge}/delete"), 403, "nor can an uploader who does not own it")
    smoke.status(
        uploader.post(f"{base}/agents/{bridge}/delete"),
        204,
        "POST /api/projects/{slug}/agents/{handle}/delete",
    )
    smoke.status(agent_client.get("/api/agent/me"), 401, "a deleted agent's token is gone")
    smoke.status(viewer.get(f"{base}/agents/{bridge}"), 404, "a deleted agent has no page")
    smoke.status(uploader.post(f"{base}/agents/{bridge}/delete"), 404, "it is deleted once")
    smoke.status(
        admin.patch(f"{base}/agents/{bridge}", json={"disabled": False}),
        404,
        "it cannot be switched on again",
    )
    listed = {a["handle"] for a in viewer.get(f"{base}/agents").json()["items"]}
    named = {m["handle"] for m in viewer.get(f"{base}/mentionables").json()["items"]}
    smoke.check(bridge not in listed | named, "a deleted agent is in no list and cannot be mentioned")
    smoke.status(viewer.get(f"{base}/mentions", params={"agent": bridge}), 404, "mentions of a deleted agent")
    rows = viewer.get(f"{base}/mentions", params={"limit": 200}).json()["items"]
    smoke.check(
        all(row["agent"] != bridge for row in rows),
        "its mentions leave the project's recent mentions",
    )
    smoke.check(
        admin.get(base).json()["settings"]["agents"]["on_run_ready"] is None,
        "auto-triage that named it is switched off",
    )
    thread = viewer.get("/api/comments", params={"run": run_slug}).json()["items"]
    kept = next((c for c in thread if c["id"] == reply["id"]), None)
    smoke.check(
        kept is not None
        and kept["author"]["handle"] == bridge
        and kept["author"]["deleted"] is True
        and kept["body"] == reply["body"],
        "what it wrote stays under its name, marked deleted",
        kept and kept["author"],
    )
    states = [s for c in thread for s in c.get("mention_states") or [] if s["handle"] == bridge]
    smoke.check(
        bool(states) and all(s["deleted"] and not s.get("can_again") for s in states),
        "its turns are marked deleted and offer no ask again",
    )
    smoke.status(
        viewer.post(f"/api/mentions/{mention_id}/again"), 422, "a deleted agent cannot be asked again"
    )
    r = uploader.post(f"{base}/agents", json={"handle": bridge, "runner": "bridge"})
    smoke.status(r, 201, "a deleted agent's handle is free")
    again = viewer.get("/api/comments", params={"run": run_slug}).json()["items"]
    kept = next((c for c in again if c["id"] == reply["id"]), None)
    smoke.check(
        kept is not None and kept["author"]["deleted"] is True,
        "the old answer stays with the deleted agent, not the new one of its handle",
    )
    for handle in (bridge, hosted, external, off):
        smoke.status(
            uploader.post(f"{base}/agents/{handle}/delete"), 204, f"delete {handle.replace(tag, 'TAG')}"
        )


def pkce_challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def tiny_png() -> bytes:
    """A 2x2 grey PNG."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", 2, 2, 8, 0, 0, 0, 0)
    pixels = zlib.compress(b"\x00\x80\x80" * 2)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")


def check_feedback(smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, first: str, roll: dict) -> None:
    """The feedback button's API (SPEC "v2: Feedback"): a report with page context and a screenshot, the
    secret scan, the reporter's own list and unread status changes, the site admins' inbox, and GitHub issues
    being off without the GitHub App. Fresh users, so the hourly rate limit starts at zero."""
    stamp = int(time.time() * 1000) % 1_000_000
    reporter = smoke.login(f"e2e-reporter-{stamp}", "viewer")
    detail = admin.get(f"/api/runs/{roll['slug']}").json()
    sample = detail["samples"][0]["id"]
    context = {
        "path": f"/samples/{sample}",
        "query": "?branch=branch-1&tab=diff",
        "hash": "#msg-3",
        "project": first,
        "run": roll["slug"],
        "sample": sample,
        "branch": "branch-1",
        "message": 3,
        "tab": "diff",
        "app_version": "smoke",
        "user_agent": "smoke_stack.py",
        "viewport": {"width": 1280, "height": 800},
        "pixel_ratio": 1,
        "theme": "light",
        "unknown_key": "dropped",
        "errors": [
            {"kind": "api", "method": "GET", "path": "/api/nope", "status": 404, "message": "x" * 400}
        ],
    }
    image = tiny_png()
    body = {"kind": "bug", "body": "Smoke: the diff tab\n\nis empty", "context": context}
    r = reporter.post("/api/feedback", json={**body, "screenshot": base64.b64encode(image).decode()})
    if not smoke.status(r, 201, "POST /api/feedback"):
        return
    smoke.check(set(r.json()) == {"id"}, "POST /api/feedback answers {id}", r.json())
    report_id = r.json()["id"]

    smoke.status(smoke.client().post("/api/feedback", json=body), 401, "feedback needs a login")
    for bad, name in (
        ({**body, "kind": "praise"}, "an unknown kind"),
        ({**body, "body": "   "}, "an empty text"),
        ({**body, "body": "x" * 5001}, "a text over 5000 characters"),
        ({**body, "screenshot": base64.b64encode(b"GIF89a").decode()}, "a screenshot that is not a PNG"),
    ):
        smoke.status(reporter.post("/api/feedback", json=bad), 422, f"feedback with {name} is a 422")
    r = reporter.post("/api/feedback", json={**body, "body": f"my key {FAKE_KEY}"})
    smoke.check(
        r.status_code == 422 and r.json()["detail"].startswith("body: contains a secret matching pattern"),
        "a secret in the feedback text is a 422 naming the pattern",
        r.text[:200],
    )
    smoke.check(FAKE_KEY not in r.text, "the refusal does not echo the secret")
    r = reporter.post("/api/feedback", json={**body, "context": {"query": f"?key={FAKE_KEY}"}})
    smoke.check(
        r.status_code == 422 and r.json()["detail"].startswith("context: the page details contain a secret"),
        "a secret in the page details is a 422",
        r.text[:200],
    )

    mine = reporter.get("/api/feedback/mine").json()
    smoke.check({"items", "total", "unread"} <= mine.keys(), "GET /api/feedback/mine shape", sorted(mine))
    smoke.shapes(mine["items"], FEEDBACK, "Feedback report")
    own = next((f for f in mine["items"] if f["id"] == report_id), None)
    if not smoke.check(own is not None and mine["total"] == 1, "the reporter sees their report", mine):
        return
    smoke.check("admin_note" not in own and "user" not in own, "reporters do not see the admins' note")
    smoke.check(
        own["project"] == first and own["status"] == "new" and own["unread"] is False,
        "the report names its project and starts new",
        own,
    )
    smoke.check(
        "unknown_key" not in own["context"]
        and own["context"]["sample"] == sample
        and len(own["context"]["errors"][0]["message"]) == 300,
        "the context drops unknown keys and cuts error messages to 300 characters",
        own["context"],
    )
    shot = own["screenshot_url"]
    smoke.check(shot == f"/api/feedback/{report_id}/screenshot", "screenshot_url", shot)
    r = reporter.get(shot)
    smoke.check(
        r.status_code == 200 and r.content == image and r.headers["content-type"] == "image/png",
        "the reporter opens their screenshot",
        r.status_code,
    )
    smoke.status(admin.get(shot), 200, "site admins open the screenshot")
    smoke.status(viewer.get(shot), 404, "nobody else opens the screenshot")
    smoke.check(
        report_id not in {f["id"] for f in viewer.get("/api/feedback/mine").json()["items"]},
        "other users do not see the report",
    )

    for path in ("/api/admin/feedback", f"/api/admin/feedback/{report_id}"):
        smoke.status(reporter.get(path), 403, f"GET {path} is for site admins")
    smoke.status(
        reporter.patch(f"/api/admin/feedback/{report_id}", json={"status": "done"}), 403, "PATCH by a user"
    )
    inbox = admin.get("/api/admin/feedback", params={"status": "new", "kind": "bug", "project": first}).json()
    smoke.check(
        {"items", "total", "facets", "forwarding"} <= inbox.keys(),
        "GET /api/admin/feedback shape",
        sorted(inbox),
    )
    smoke.shapes(inbox["items"], ADMIN_FEEDBACK, "Admin feedback report")
    smoke.check(
        report_id in {f["id"] for f in inbox["items"]}, "the inbox filters by status, kind and project"
    )
    facets = inbox.get("facets", {})
    smoke.check(
        set(facets.get("status", {})) == {"new", "triaged", "planned", "done", "wontfix"}
        and set(facets.get("kind", {})) == {"bug", "idea", "question"}
        and facets.get("project", {}).get(first, 0) >= 1,
        "inbox facets count every status and kind and the projects",
        facets,
    )
    forwarding = inbox.get("forwarding", {})
    smoke.check(set(forwarding) == {"repo", "available", "auto"}, "forwarding shape", forwarding)
    item = admin.get(f"/api/admin/feedback/{report_id}").json()
    smoke.shape(item, ADMIN_FEEDBACK, "GET /api/admin/feedback/{id}")
    smoke.check(item.get("user", {}).get("login") == f"e2e-reporter-{stamp}", "the inbox names the reporter")
    smoke.check(admin.get("/api/me").json()["new_feedback"] >= 1, "site admins get the count of new reports")
    reporter_me = reporter.get("/api/me").json()
    smoke.check(
        reporter_me["new_feedback"] is None
        and reporter_me["feedback_updates"] == 0
        and isinstance(reporter_me["version"], str),
        "/api/me: version, feedback_updates, and new_feedback for site admins only",
        reporter_me,
    )

    r = admin.patch(f"/api/admin/feedback/{report_id}", json={"status": "triaged", "admin_note": "seen it"})
    smoke.check(
        r.status_code == 200 and r.json()["status"] == "triaged" and r.json()["admin_note"] == "seen it",
        "PATCH /api/admin/feedback/{id}",
        r.text[:200],
    )
    smoke.status(
        admin.patch(f"/api/admin/feedback/{report_id}", json={"status": "later"}), 422, "unknown status"
    )
    mine = reporter.get("/api/feedback/mine").json()
    smoke.check(
        mine["unread"] == 1 and mine["items"][0]["unread"] and mine["items"][0]["status"] == "triaged",
        "a status change shows as unread to the reporter",
        mine,
    )
    smoke.check(reporter.get("/api/me").json()["feedback_updates"] == 1, "/api/me counts the update")
    bell = reporter.get("/api/notifications").json()["items"]
    smoke.shapes(bell, NOTIFICATION, "Notification")
    smoke.check(
        [(n["kind"], n["project"], n["url"], n["payload"].get("status")) for n in bell]
        == [("feedback_status", None, "/settings/feedback", "triaged")],
        "a status change lands in the reporter's bell (feedback_status, about no project)",
        bell,
    )
    smoke.status(reporter.post("/api/feedback/mine/read", json={}), 204, "POST /api/feedback/mine/read")
    smoke.check(reporter.get("/api/feedback/mine").json()["unread"] == 0, "marked read")

    # A report from no project: its text 5000 characters once trimmed, its page a path to another site.
    loose = {"path": "/\\evil.example/login", "theme": "dark"}
    r = reporter.post("/api/feedback", json={"kind": "question", "body": "y" * 5000 + "\n", "context": loose})
    smoke.status(r, 201, "the 5000-character limit counts the trimmed text")
    loose_id = r.json().get("id")
    stored = next((f for f in reporter.get("/api/feedback/mine").json()["items"] if f["id"] == loose_id), {})
    smoke.check(
        stored.get("context") == {"theme": "dark"}, "a page path that leaves the site is dropped", stored
    )
    r = reporter.post("/api/tokens", json={"name": "smoke-feedback", "project": first})
    if smoke.status(r, 201, "the reporter's token bound to a project"):
        bound = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
        listed = bound.get("/api/feedback/mine").json()
        smoke.check(
            [f["id"] for f in listed["items"]] == [report_id] and listed["total"] == 1,
            "a bound token sees only the reports sent from its project",
            listed,
        )
        smoke.status(reporter.delete(f"/api/tokens/{r.json()['id']}"), 204, "revoke the reporter's token")

    r = admin.post(f"/api/admin/feedback/{report_id}/issue")
    if forwarding.get("available"):
        smoke.check(r.status_code in (201, 502), "POST /api/admin/feedback/{id}/issue", r.text[:200])
    else:
        smoke.status(r, 409, "no GitHub issue without the GitHub App")
    smoke.status(reporter.post(f"/api/admin/feedback/{report_id}/issue"), 403, "issues are for site admins")

    r = admin.patch(f"/api/projects/{first}", json={"settings": {"feedback_share_slug": True}})
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["feedback_share_slug"] is True,
        "PATCH settings.feedback_share_slug",
        r.text[:200],
    )
    admin.patch(f"/api/projects/{first}", json={"settings": {"feedback_share_slug": False}})

    hurried = smoke.login(f"e2e-hurried-{stamp}", "viewer")
    codes = [
        hurried.post("/api/feedback", json={"kind": "idea", "body": f"idea {i}"}).status_code
        for i in range(11)
    ]
    smoke.check(codes[:10] == [201] * 10 and codes[10] == 429, "10 reports an hour, then 429", codes)
    r = hurried.post("/api/feedback", json={"kind": "idea", "body": "one more"})
    smoke.check(r.status_code == 429 and int(r.headers.get("retry-after", "0")) > 0, "429 has Retry-After")


def check_studies(
    smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, uploader: httpx.Client, first: str
) -> None:
    """The l2-audit fixture's three runs make one study (docs/SPEC.md "v2: L2 studies"). A fresh viewer reads
    it shown, starts blind review and meets the veil (spec 17 §4.1), then reveals the study and reads the rest
    in place of `viewer`, who may have seen it on an earlier run of this script."""
    audit = FIXTURES / "l2-audit"
    names = {
        part: json.loads((audit / part / "manifest.json").read_text())["name"]
        for part in ("exp-1", "exp-2", "audit")
    }
    # exp-2 was shared before the audit run: only the audit run's study.runs names it, by the slug it got
    ensure_fixture(smoke, admin, uploader, {"q": names["exp-2"]}, audit / "exp-2", {}, first)
    exp2 = admin.get("/api/runs", params={"q": names["exp-2"], "project": first, "status": "ready"}).json()[
        "items"
    ]
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "audit"
        shutil.copytree(audit / "audit", folder)
        manifest = json.loads((folder / "manifest.json").read_text())
        manifest["study"]["runs"] = {"exp-2": exp2[-1]["slug"]}
        (folder / "manifest.json").write_text(json.dumps(manifest))
        ensure_fixture(smoke, admin, uploader, {"q": names["audit"]}, folder, {}, first)
    ensure_fixture(smoke, admin, uploader, {"q": names["exp-1"]}, audit / "exp-1", {}, first)
    items = admin.get(f"/api/projects/{first}/studies").json()["items"]
    smoke.shapes(items, STUDY_ROW, "StudySummary")
    study = next((s for s in items if s["name"] == "mfa-fixture-audit"), None)
    if not smoke.check(study is not None, "the l2-audit fixture makes a study", [s["name"] for s in items]):
        return
    smoke.check(
        study["experiment_count"] == 2 and study["audit"] is not None, "the study has its 3 runs", study
    )
    smoke.check(
        study["claim_count"] == 6 and study["budget_usd"] == 1.0, "the study reads claims and ledger", study
    )
    smoke.check(
        isinstance(study["question"], str) and 0 < len(study["question"]) <= 300,
        "StudySummary.question comes from the brief",
        study["question"],
    )
    viewer = smoke.login(f"smoke-veil-{int(time.time() * 1000) % 1_000_000}", "viewer", first)
    check_study_veil(smoke, viewer, first, study["slug"], study["audit"]["slug"])
    detail = viewer.get(f"/api/studies/{study['slug']}").json()
    smoke.shape(detail, STUDY_DETAIL, "StudyDetail")
    smoke.shapes(detail["experiments"], STUDY_LAUNCH, "StudyDetail.experiments")
    smoke.shapes([v for e in detail["experiments"] for v in e["variants"]], STUDY_VARIANT, "StudyVariant")
    smoke.check(
        [(e["experiment"], e["status"]) for e in detail["experiments"]]
        == [("exp-1", "ran"), (None, "rejected"), ("exp-2", "ran")],
        "the search timeline lists the launches in order",
        [(e["experiment"], e["status"]) for e in detail["experiments"]],
    )
    smoke.check(
        all(e["run"] for e in detail["experiments"] if e["experiment"]), "each experiment links its run"
    )
    smoke.check(
        detail["warnings"] == {} and detail["audit_sample"] is not None, "the study has no warnings", detail
    )
    smoke.check(
        detail["seen"] is True
        and detail["claims_answered"] == 0
        and isinstance(detail["judge_audits"], list),
        "StudyDetail after the reveal: seen, nothing answered, the judge audits listed",
        {k: detail.get(k) for k in ("seen", "claims_answered", "judge_audits")},
    )
    blind = viewer.get(f"/api/studies/{study['slug']}", params={"blind": 1}).json()
    smoke.check(
        "conclusions" not in blind
        and "review" not in blind
        and blind["experiments"] == detail["experiments"],
        "?blind=1 leaves out conclusions and review",
    )
    for launch in detail["experiments"]:
        if launch["run"]:
            run = admin.get(f"/api/runs/{launch['run']['slug']}").json()
            smoke.shape(run["study"] or {}, RUN_STUDY, "RunSummary.study")
            smoke.check(
                run["study"]["slug"] == study["slug"], f"{launch['experiment']} names its study", run["study"]
            )
            smoke.check(
                not any(f["veiled"] for f in run["files"]), f"{launch['experiment']}'s files are never veiled"
            )
    smoke.status(viewer.get("/api/studies/nosuchstudy"), 404, "unknown study is a 404")
    smoke.status(viewer.get("/api/projects/no-such-project/studies"), 404, "studies of an unknown project")
    check_claims(smoke, admin, viewer, uploader, first, study["slug"], detail)


HOME = {"since", "new", "study", "runs", "runs_total", "project"}
HOME_STUDY = {
    "slug", "name", "created_at", "experiment_count", "spent_usd", "budget_usd", "audit", "ended_at", "ready_at",
    "launches", "auditor_calls", "tested", "more", "claims", "marks", "seen", "blind", "has_writeup",
    "new",
}  # fmt: skip
HOME_PROJECT = {"repos", "members", "bytes", "quota_bytes", "created_at"}
SHELL = {"counts", "agents", "pinned", "pinned_total"}
FIND = {
    "studies": {"slug", "name", "url"},
    "runs": {"slug", "name", "status", "samples", "url"},
    "samples": {"id", "run", "run_name", "scenario", "condition", "epoch", "sample_id", "url"},
    "findings": {"run", "run_name", "index", "title", "url"},
    "highlights": {"id", "quote", "sample", "branch_key", "seq_from", "seq_to", "message_kind", "agent"},
}
STUDY_LIST_FIELDS = {"audit_status", "ended_at", "ready_at", "claims_answered"}


def check_home(
    smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, bearer: httpx.Client, first: str
) -> None:
    """A project's Home, the shell's counts, the palette's search and the visit (docs/SPEC.md "v2: Home,
    palette and side panel")."""
    base = f"/api/projects/{first}"
    smoke.status(viewer.post(f"{base}/visit"), 204, "POST /api/projects/{slug}/visit")
    smoke.status(viewer.post(f"{base}/visit"), 204, "a second visit within a minute is a 204 too")
    smoke.status(bearer.post(f"{base}/visit"), 204, "a token's visit is a 204 and writes nothing")
    r = viewer.get(f"{base}/home")
    if smoke.status(r, 200, "GET /api/projects/{slug}/home"):
        home = r.json()
        smoke.shape(home, HOME, "GET /api/projects/{slug}/home")
        smoke.shape(home["project"], HOME_PROJECT, "Home.project")
        smoke.shape(home["new"], {"runs", "studies"}, "Home.new")
        smoke.shapes(home["runs"], RUN_SUMMARY | {"new"}, "Home.runs")
        smoke.check(len(home["runs"]) <= 5, "Home lists at most 5 runs", len(home["runs"]))
        smoke.check(home["runs_total"] >= len(home["runs"]), "Home's runs_total counts them all")
        stamps = [(run["created_at"], run["slug"]) for run in home["runs"]]
        smoke.check(
            [t for t, _ in stamps] == sorted((t for t, _ in stamps), reverse=True),
            "Home's runs: newest first",
        )
        if smoke.check(home["study"] is not None, "Home shows the project's newest study"):
            study = home["study"]
            smoke.shape(study, HOME_STUDY, "HomeStudy")
            smoke.shape(study["claims"], {"total", "answered_by_you"}, "HomeStudy.claims")
            smoke.shape(study["launches"], {"total", "rejected"}, "HomeStudy.launches")
            smoke.check(len(study["marks"]) == study["claims"]["total"], "a mark for each claim", study)
            smoke.check(len(study["tested"]) <= 4, "at most 4 tested variants", study["tested"])
            smoke.check(
                not ({"verdict", "recount", "people", "conclusions"} & study.keys()),
                "HomeStudy carries no outcome",
            )
    r = viewer.get(f"{base}/shell")
    if smoke.status(r, 200, "GET /api/projects/{slug}/shell"):
        shell = r.json()
        smoke.shape(shell, SHELL, "GET /api/projects/{slug}/shell")
        smoke.shape(shell["counts"], {"studies", "runs", "agents", "interventions"}, "Shell.counts")
        smoke.shapes(shell["agents"], {"handle", "display_name", "avatar_url", "activity"}, "Shell.agents")
        smoke.shapes(shell["pinned"], {"slug", "name", "status", "level"}, "Shell.pinned")
        smoke.check(
            len(shell["pinned"]) == min(5, shell["pinned_total"]), "at most 5 pinned runs listed", shell
        )
        smoke.check(shell["counts"]["agents"] == len(shell["agents"]), "counts.agents counts the agents")
        recorded = viewer.get(
            "/api/interventions", params={"project": first, "include_replayed": "true", "limit": 1}
        ).json()["total"]
        smoke.check(
            shell["counts"]["interventions"] == recorded and recorded >= 1,
            "counts.interventions counts the project's recorded ops, replayed ones too",
            (shell["counts"]["interventions"], recorded),
        )
    r = viewer.get(f"{base}/find", params={"q": "a"})
    if smoke.status(r, 200, "GET /api/projects/{slug}/find (short q)"):
        smoke.check(all(r.json().get(g) == [] for g in FIND), "a one-character q finds nothing", r.json())
    r = viewer.get(f"{base}/find", params={"q": "release"})
    if smoke.status(r, 200, "GET /api/projects/{slug}/find"):
        found = r.json()
        smoke.check(set(FIND) <= found.keys(), "find has every group", sorted(found))
        for group, keys in FIND.items():
            smoke.shapes(found.get(group, []), keys, f"find.{group}")
        smoke.check(
            all(
                item["url"].startswith("/")
                for g in ("studies", "runs", "samples", "findings")
                for item in found[g]
            ),
            "find's urls are in-app paths",
        )
    smoke.status(viewer.get(f"{base}/find", params={"q": "x" * 201}), 422, "find with q over 200 is a 422")
    items = viewer.get(f"{base}/studies").json()["items"]
    smoke.shapes(items, STUDY_SUMMARY | STUDY_LIST_FIELDS, "the studies list's fields")
    # a person outside the project gets 404 from every endpoint
    stamp = int(time.time())
    elsewhere = f"sm-home-{stamp}"
    smoke.status(
        admin.post("/api/projects", json={"slug": elsewhere, "name": "Smoke home outsider"}),
        201,
        "a project for the home outsider",
    )
    outsider = smoke.login(f"e2e-home-out-{stamp}", "viewer", project=elsewhere)
    for method, path in (("POST", "visit"), ("GET", "home"), ("GET", "shell"), ("GET", "find?q=release")):
        smoke.status(
            outsider.request(method, f"{base}/{path}"), 404, f"{method} {path} for a non-member is a 404"
        )
    smoke.status(viewer.get("/api/projects/no-such-project/home"), 404, "Home of an unknown project is a 404")


def check_study_veil(smoke: Smoke, fresh: httpx.Client, first: str, slug: str, audit: str) -> None:
    """Blind review and its veil (spec 17 §4.1, §6.5): a member who never started sees the conclusions, and a
    reveal then writes nothing. `POST …/blind` (idempotent) starts blind review: from then until they have
    seen the study, no study response carries a verdict, the conclusions or reviewer accuracy, and the audit
    run's result files are listed but not served; one `POST …/reveal` (idempotent) lifts all of it and
    closes blind review for good. `fresh` has never opened the study."""
    base = f"/api/studies/{slug}"
    listed = next(
        (s for s in fresh.get(f"/api/projects/{first}/studies").json()["items"] if s["slug"] == slug), {}
    )
    smoke.check(
        listed.get("seen") is True and listed.get("blind") == "none",
        "StudySummary: a fresh viewer sees the study, blind none",
        listed,
    )
    shown = fresh.get(f"{base}/claims").json()
    smoke.check(
        shown.get("seen") is True
        and shown.get("blind") == "none"
        and all(c["veiled"] is False and "verdict" in c for c in shown.get("items", [])),
        "with blind none the claims carry their verdicts",
        {k: shown.get(k) for k in ("seen", "blind")},
    )
    smoke.check("conclusions" in fresh.get(base).json(), "with blind none the detail has the conclusions")
    smoke.status(fresh.get(f"/api/runs/{audit}/files/study/claims.json"), 200, "with blind none files open")
    r = fresh.post(f"{base}/reveal")
    smoke.check(
        r.status_code == 200
        and r.json() == {"seen": True, "blind": "none", "revealed_at": None, "via": None},
        "a reveal with blind none writes nothing",
        f"-> {r.status_code} {r.text[:200]}",
    )
    started, again = fresh.post(f"{base}/blind"), fresh.post(f"{base}/blind")
    if smoke.status(started, 200, "POST /api/studies/{slug}/blind") and smoke.status(again, 200, "again"):
        smoke.shape(started.json(), BLIND, "POST /api/studies/{slug}/blind")
        smoke.check(
            started.json() == again.json() == {"seen": False, "blind": "open"},
            "starting blind review opens it, and a second start changes nothing",
            [started.json(), again.json()],
        )
    smoke.status(fresh.post("/api/studies/nosuchstudy/blind"), 404, "blind review of an unknown study")
    r = fresh.get(f"{base}/claims")
    if not smoke.status(r, 200, "GET /api/studies/{slug}/claims (veiled)"):
        return
    veiled = r.json()
    smoke.check(
        veiled.get("seen") is False and veiled.get("blind") == "open",
        "a viewer reviewing blind has not seen the study",
        {k: veiled.get(k) for k in ("seen", "blind")},
    )
    smoke.check(
        bool(veiled["items"])
        and all(
            c["veiled"] is True
            and not (CLAIM_BLIND_HIDDEN & c.keys())
            and (c["recount"] is None or not (RECOUNT_VEILED & c["recount"].keys()))
            for c in veiled["items"]
        ),
        "every claim is veiled: no verdict, reasons, people, p, holds, agrees or reason",
        [sorted(c.keys()) for c in veiled["items"]][:1],
    )
    smoke.check(fresh.get(f"{base}/accuracy").json() is None, "accuracy is null before the reveal")
    detail = fresh.get(base).json()
    smoke.check(
        "conclusions" not in detail
        and "review" not in detail
        and detail.get("seen") is False
        and detail.get("revealed_at") is None
        and "claims" not in (detail.get("row_warnings") or {}),
        "StudyDetail leaves out the conclusions, the review and the claims' row warnings until seen",
        sorted(detail.keys()),
    )
    run = fresh.get(f"/api/runs/{audit}").json()
    files = {f["path"]: f["veiled"] for f in run.get("files", [])}
    smoke.check(
        files.get("study/claims.json") is True
        and files.get("manifest.json") is False
        and files.get("study/brief.json") is False
        and all(not v for p, v in files.items() if p.endswith(".eval")),
        "the audit run lists every file and veils its results, not its raw record",
        files,
    )
    smoke.check(
        run.get("findings") == [], "the audit run's findings wait for the reveal", run.get("findings")
    )
    r = fresh.get(f"/api/runs/{audit}/files/study/claims.json")
    smoke.check(
        r.status_code == 409 and r.json() == VEILED_READ,
        "a veiled file answers 409 until seen",
        f"-> {r.status_code} {r.text[:200]}",
    )
    smoke.status(fresh.get(f"/api/runs/{audit}/files/manifest.json"), 200, "the raw record stays open")

    first_reveal = fresh.post(f"{base}/reveal")
    again = fresh.post(f"{base}/reveal")
    if smoke.status(first_reveal, 200, "POST /api/studies/{slug}/reveal") and smoke.status(
        again, 200, "a second reveal"
    ):
        one, two = first_reveal.json(), again.json()
        smoke.check(
            one["seen"] is True and one["blind"] == "closed" and one["via"] == "chose" and one["revealed_at"],
            "the reveal records via chose and closes blind review",
            one,
        )
        smoke.check(two == one, "a second reveal keeps the first time and via", [one, two])
    r = fresh.post(f"{base}/blind")
    smoke.check(
        r.status_code == 200 and r.json() == {"seen": True, "blind": "closed"},
        "blind review does not start again after a reveal",
        f"-> {r.status_code} {r.text[:200]}",
    )
    after = fresh.get(f"{base}/claims").json()
    smoke.check(
        after.get("seen") is True and all(c["veiled"] is False and "verdict" in c for c in after["items"]),
        "after the reveal the claims carry their verdicts",
    )
    smoke.check("conclusions" in fresh.get(base).json(), "after the reveal the detail has the conclusions")
    smoke.status(
        fresh.get(f"/api/runs/{audit}/files/study/claims.json"), 200, "after the reveal the file opens"
    )
    smoke.check(
        not any(f["veiled"] for f in fresh.get(f"/api/runs/{audit}").json()["files"]),
        "after the reveal no file of the audit run is veiled",
    )
    smoke.status(fresh.post("/api/studies/nosuchstudy/reveal"), 404, "reveal of an unknown study")


def review_leaks(value: Any, where: str = "") -> list[str]:
    """Where a blind review payload holds a forbidden key (`REVIEW_FORBIDDEN`, and `reason` outside a
    citation) or a `url` into a run or a sample page (spec 17 §4.3)."""
    found = []
    if isinstance(value, dict):
        for key, item in value.items():
            at = f"{where}.{key}"
            if key in REVIEW_FORBIDDEN or (key == "reason" and not where.endswith("citations[]")):
                found.append(at)
            if key == "url" and isinstance(item, str) and item.startswith(("/runs/", "/samples/")):
                found.append(f"{at}={item}")
            found += review_leaks(item, at)
    elif isinstance(value, list):
        for item in value:
            found += review_leaks(item, f"{where}[]")
    return found


def check_claims(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    slug: str,
    detail: dict[str, Any],
) -> None:
    """The study's claims (docs/SPEC.md "v2: L2 claims"): verdicts, the recount, citations, blind review,
    answers, reviewer accuracy, the blind preference and the share link's read-only view. `viewer` has seen
    the study (`check_study_veil`)."""
    base = f"/api/studies/{slug}"
    r = viewer.get(f"{base}/claims")
    if not smoke.status(r, 200, "GET /api/studies/{slug}/claims"):
        return
    claims = {c["idx"]: c for c in r.json()["items"]}
    smoke.shapes(claims.values(), CLAIM, "Claim")
    smoke.shapes(
        [c for claim in claims.values() for c in claim["citations"]],
        CITATION,
        "Claim.citations",
        CITATION_OPTIONAL,
    )
    smoke.shapes(
        [c["resolved"] for claim in claims.values() for c in claim["citations"] if c["resolved"]],
        CITATION_TARGET,
        "Citation.resolved",
        CITATION_TARGET_OPTIONAL,
    )
    smoke.shapes(
        [c["recount"] for c in claims.values() if c["recount"]], RECOUNT, "Claim.recount", RECOUNT_OPTIONAL
    )
    smoke.check(sorted(claims) == [1, 2, 3, 4, 5, 6], "the fixture has 6 claims", sorted(claims))
    smoke.check(
        not any("runs" in (c["recount"] or {}) for c in claims.values()),
        "a claim never carries the recount's runs",
    )
    agrees = {i: c["recount"]["agrees"] for i, c in claims.items() if c["recount"]}
    smoke.check(
        agrees == {1: True, 2: True, 3: True, 4: False},
        "the recount agrees with L2 but on the planted disagreement",
        agrees,
    )
    smoke.check(
        claims[5]["recount"] is None and claims[6]["recount"] is None, "existence and other have no recount"
    )
    smoke.check(
        claims[1]["citations"][0]["resolved"]["kind"] == "cells"
        and claims[6]["citations"][0]["resolved"]["kind"] == "call"
        and claims[5]["citations"][0]["resolved"]["kind"] == "post",
        "citations resolve to cells, a transcript row and a post",
        [c["citations"] for c in claims.values()],
    )
    smoke.check(
        (claims[1]["citations"][0]["resolved"].get("transcript") or {}).get("label")
        == "in the auditor's transcript",
        "a scores call's transcript row reads in the auditor's transcript",
        claims[1]["citations"][0]["resolved"],
    )
    unresolved = claims[5]["citations"][1]
    smoke.check(
        unresolved["resolved"] is None and "no post 9999" in unresolved.get("reason", ""),
        "an unresolved citation is kept with its reason",
        unresolved,
    )
    cited = claims[5]["citations"][0]["resolved"]
    smoke.check(
        {"branch", "seq", "channel"} <= cited.keys(),
        "a post citation names its branch, seq and channel",
        cited,
    )
    post = cited["url"]
    sample, rest = post.removeprefix("/samples/").split("?", 1)
    branch = rest.split("branch=")[1].split("&")[0]
    seq = int(post.rsplit("#msg-", 1)[1])
    messages = viewer.get(
        f"/api/samples/{sample}/branches/{branch}/messages", params={"kind": "channel"}
    ).json()["items"]
    smoke.check(
        any(m["seq"] == seq and m["content"].startswith("Status update: working on") for m in messages),
        "a post citation opens the quoted message",
    )

    # blind review, as a reviewer of this run's own
    reviewer = smoke.login(f"smoke-reviewer-{int(time.time())}", "viewer", first)
    smoke.status(reviewer.post(f"{base}/blind"), 200, "the reviewer starts blind review")
    r = reviewer.get(f"{base}/review")
    if smoke.status(r, 200, "GET /api/studies/{slug}/review"):
        queue = r.json()
        smoke.shape(queue, REVIEW_QUEUE, "ReviewQueue")
        smoke.shapes(queue["claims"], REVIEW_CLAIM, "ReviewClaim")
        shapes = {c["idx"]: c["evidence"]["shape"] for c in queue["claims"]}
        smoke.check(
            queue["total"] == 6
            and queue["answered"] == []
            and queue["seen"] is False
            and queue["blind"] == "open",
            "a fresh reviewer's queue holds every claim",
            {k: queue[k] for k in ("total", "answered", "seen", "blind")},
        )
        smoke.check(
            shapes == {1: "runs", 2: "runs", 3: "runs", 4: "runs", 5: "quote", 6: "citations"},
            "the evidence by claim: runs, a quote card, citations",
            shapes,
        )
        leaks = review_leaks(queue)
        smoke.check(not leaks, "the review payload has no verdict, recount or run url", leaks[:5])
        counted = next((c for c in queue["claims"] if c["evidence"]["shape"] == "runs"), None)
        runs = counted["evidence"] if counted else None
        frame = f"{base}/review/samples"
        if runs and runs["sides"] and runs["sides"][0]["runs"]:
            first_run = runs["sides"][0]["runs"][0]
            r = reviewer.get(f"{frame}/{first_run['sample']}", params={"claim": counted["idx"]})
            if smoke.status(r, 200, "GET /api/studies/{slug}/review/samples/{id}"):
                value = r.json()["facts"]["value"] or {}
                smoke.check(
                    r.json()["sample"]["tags"] == []
                    and (value.get("measure"), value.get("target")) == (runs["measure"], runs["target"])
                    and value.get("hit") == first_run["hit"],
                    "the frame sends the sample without tags and the claim's value, as its dot",
                    [r.json().get("facts"), first_run],
                )
            smoke.status(
                reviewer.get(f"{frame}/{first_run['sample']}/branches/no-such-branch/messages"),
                404,
                "the frame's unknown branch",
            )
        smoke.status(
            reviewer.get(f"{frame}/{detail['audit_sample']}"), 404, "the frame refuses the audit sample"
        )
        outside = admin.get("/api/runs", params={"pr": 21, "status": "ready"}).json()["items"]
        if outside:
            other = admin.get(f"/api/runs/{outside[-1]['slug']}").json()["samples"][0]["id"]
            smoke.status(
                reviewer.get(f"{frame}/{other}"), 404, "the frame refuses a sample outside the study"
            )
    blind = {c["idx"]: c for c in reviewer.get(f"{base}/claims", params={"blind": 1}).json()["items"]}
    smoke.check(
        all(
            not (CLAIM_BLIND_HIDDEN & c.keys())
            and (c["recount"] is None or not ({"p", "agrees"} & c["recount"].keys()))
            for c in blind.values()
        ),
        "?blind=1 leaves out verdicts, p and people's answers on unanswered claims",
    )
    smoke.check(
        "conclusions" not in reviewer.get(base, params={"blind": 1}).json(), "blind detail hides conclusions"
    )
    smoke.status(
        reviewer.post(f"{base}/claims/4/reviews", json={"judgement": "maybe"}), 422, "a bad judgement"
    )
    smoke.status(
        reviewer.post(f"{base}/claims/99/reviews", json={"judgement": "cant_tell"}), 404, "unknown claim"
    )
    smoke.status(
        reviewer.post(f"{base}/claims/{2**40}/reviews", json={"judgement": "cant_tell"}),
        404,
        "a claim index past the column's range",
    )
    r = reviewer.post(
        f"{base}/claims/4/reviews", json={"judgement": "not_supported", "blind": True, "ms_to_answer": 3000}
    )
    if smoke.status(r, 200, "POST /api/studies/{slug}/claims/{idx}/reviews"):
        answered = r.json()
        smoke.shape(answered, CLAIM, "Claim (answered)")
        smoke.check(
            answered["mine"]["judgement"] == "not_supported"
            and answered["mine"]["blind"] is True
            and answered["verdict"] == "checked",
            "a first answer before the reveal is blind and shows the claim",
            answered,
        )
    after = {c["idx"]: c for c in reviewer.get(f"{base}/claims", params={"blind": 1}).json()["items"]}
    smoke.check(
        "verdict" in after[4] and "agrees" in after[4]["recount"] and "verdict" not in after[1],
        "?blind=1 shows an answered claim only",
    )
    queue = reviewer.get(f"{base}/review").json()
    smoke.check(
        queue["answered"] == [4] and 4 not in [c["idx"] for c in queue["claims"]],
        "an answered claim leaves the queue",
        queue["answered"],
    )
    smoke.check(reviewer.get(f"{base}/accuracy").json() is None, "accuracy waits for the reviewer's reveal")
    smoke.status(reviewer.post(f"{base}/reveal"), 200, "the reviewer reveals the study")
    accuracy = reviewer.get(f"{base}/accuracy")
    if smoke.status(accuracy, 200, "GET /api/studies/{slug}/accuracy"):
        smoke.shape(accuracy.json(), ACCURACY, "accuracy")
        smoke.check(accuracy.json()["q0"]["n"] >= 1, "a blind answer on a claim L2 got wrong counts in q0")
    r = reviewer.post(f"{base}/claims/1/reviews", json={"judgement": "supported", "blind": True})
    smoke.check(
        r.status_code == 200 and r.json()["mine"]["blind"] is False,
        "an answer after the reveal is never blind",
        r.text[:200],
    )
    smoke.check(
        reviewer.patch("/api/me", json={"review_blind": True}).json() == {"review_blind": True}
        and reviewer.get("/api/me").json()["review_blind"] is True,
        "PATCH /api/me sets review_blind",
    )
    smoke.status(reviewer.patch("/api/me", json={"login": "x"}), 422, "PATCH /api/me takes review_blind only")
    reviewer.patch("/api/me", json={"review_blind": False})

    # a share link of a run of the study reads it, read-only and never veiled
    project_url = f"/api/projects/{first}"
    before = admin.get(project_url).json()["settings"].get("sharing")
    admin.patch(project_url, json={"settings": {"sharing": {"enabled": True, "max_days": 30}}})
    run = next(e["run"]["slug"] for e in detail["experiments"] if e["run"])
    link_id, token = share_link(smoke, uploader, {"target_type": "run", "target_id": run}, "study run")
    anon = smoke.client()
    shared = anon.get(f"/api/shared/{token}/studies/{slug}")
    if smoke.status(shared, 200, "a share link reads its run's study"):
        smoke.shape(shared.json(), STUDY_DETAIL, "shared StudyDetail")
        smoke.check(shared.json()["seen"] is True, "a share link's study is seen")
    listed = anon.get(f"/api/shared/{token}/studies/{slug}/claims").json()
    items = listed.get("items", [])
    smoke.check(
        len(items) == 6 and all("people" not in c and c["mine"] is None and "verdict" in c for c in items),
        "a share link reads the claims without anyone's answers",
    )
    smoke.check(
        listed.get("seen") is True and all(c["veiled"] is False for c in items),
        "a share link's claims are never veiled",
    )
    smoke.check(
        anon.post(
            f"/api/shared/{token}/studies/{slug}/claims/1/reviews", json={"judgement": "supported"}
        ).status_code
        in (404, 405),
        "a share link cannot answer",
    )
    smoke.status(anon.get(f"/api/shared/{token}/studies/{slug}/review"), 404, "a share link has no review")
    smoke.check(
        anon.post(f"/api/shared/{token}/studies/{slug}/reveal").status_code in (404, 405),
        "a share link has no reveal",
    )
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the study share link")
    admin.patch(project_url, json={"settings": {"sharing": before}})


# --- reports (spec 16) ----------------------------------------------------------------------------

REPORT_ITEM = {
    "kind", "title", "label", "run", "path", "page_id", "url", "file_url", "author", "size", "created_at",
    "updated_at", "counts", "figure", "image", "scripts", "threads", "veiled",
}  # fmt: skip
REPORT_DOC = {
    "key", "source", "title", "author", "created_at", "updated_at", "final", "question", "facts", "blocks",
    "total_blocks", "refs", "summary", "pending", "orphans", "warnings", "computed_at",
}  # fmt: skip
REPORT_BLOCK = {
    "id", "kind", "level", "part", "source", "lines", "heading", "spans", "links", "checks", "image", "figure",
    "unfurl", "threads",
}  # fmt: skip
PAGE = {
    "id", "project", "title", "target", "author", "edited_by", "via", "version", "created_at", "updated_at",
    "can_edit", "can_delete", "seen", "blind", "doc",
}  # fmt: skip
FRAME_URL = {"url", "expires_at", "scripts", "reader"}
VEILED = {"detail": "shown after you see the study", "reason": "veiled"}
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data:; form-action 'none'; base-uri 'none'"
)
REPORT_CSP_STATIC = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
FRAME_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data: {images}; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
)
FRAME_CSP_STATIC = (
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: {images}; font-src data:; "
    "form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
)
REPORT_HTML = (
    b"<!doctype html><html><head><title>smoke report</title></head><body><h1>smoke report</h1>"
    b'<img src="figures/a.png" alt="a"><p id="drawn"></p>'
    b"<script>document.getElementById('drawn').textContent = 'drawn by its script';</script>"
    b"<noscript><p>no script</p></noscript></body></html>"
)
REPORT_MD = b"# Smoke notes\n\nThe figure is ![a](figures/a.png).\n\n![b](figures/b.jpg)\n\n- one\n- two\n"


def png_with(chunks: Iterable[tuple[bytes, bytes]] = (), trailing: bytes = b"") -> bytes:
    """`tiny_png` with extra chunks before IEND and bytes after it."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    png = tiny_png()
    iend = chunk(b"IEND", b"")
    return png[: -len(iend)] + b"".join(chunk(k, d) for k, d in chunks) + iend + trailing


def tiny_jpeg() -> bytes:
    """A 16x8 baseline JPEG's segments (cosmos.images walks them; it never decodes pixels)."""

    def segment(marker: int, data: bytes) -> bytes:
        return bytes([0xFF, marker]) + struct.pack(">H", len(data) + 2) + data

    return (
        b"\xff\xd8"
        + segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
        + segment(0xDB, b"\x00" + b"\x01" * 64)
        + segment(0xC0, struct.pack(">BHHB", 8, 8, 16, 1) + b"\x01\x11\x00")
        + segment(0xC4, b"\x00" + b"\x01" + b"\x00" * 15 + b"\x00")
        + segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
        + b"\x12\xff\x00\x34"
        + b"\xff\xd9"
    )


def upload_blobs(
    smoke: Smoke, client: httpx.Client, manifest: dict, files: dict[str, bytes]
) -> tuple[str, int]:
    """Announce, send every missing blob and finish; returns the slug and finish's status."""
    slug, missing = upload_files(smoke, client, manifest, files)
    for data in {hashlib.sha256(d).hexdigest(): d for d in files.values()}.values():
        if hashlib.sha256(data).hexdigest() in missing:
            client.put(f"/api/uploads/{slug}/blobs/{hashlib.sha256(data).hexdigest()}", content=data)
    return slug, client.post(f"/api/uploads/{slug}/finish").status_code


def check_reports(
    smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, uploader: httpx.Client, first: str
) -> None:
    """Reports (docs/SPEC.md "Redesign: Reports"): image and Markdown uploads, the files endpoint's headers,
    frames, report reads, pages, block threads, the veil and share links. Uploads one small run (deleted again
    at the end); turns sharing on and sets it and the scripts switch back as they were."""
    anon = smoke.client()
    project_url = f"/api/projects/{first}"
    settings = admin.get(project_url).json().get("settings", {})
    sharing_before = settings.get("sharing") or {"enabled": False, "max_days": 30}
    scripts_before = settings.get("reports") or {"scripts": True}
    png, jpeg = tiny_png(), tiny_jpeg()

    # uploads: the limits, a key in compressed PNG text, a PNG+zip polyglot
    nonce = secrets.token_hex(3)  # a run of this script never resumes an upload of an earlier one
    manifest = {"name": f"smoke reports {nonce}", "source": "smoke", "project": first}
    big = {"path": "big.png", "sha256": "0" * 64, "size": 10 * 1024 * 1024 + 1}
    r = uploader.post("/api/uploads", json={"manifest": manifest, "files": [big]})
    smoke.status(r, 413, "an image over 10 MB is refused")
    many = [file_entry(png, f"img/{i}.png") for i in range(401)]
    r = uploader.post("/api/uploads", json={"manifest": manifest, "files": many})
    smoke.status(r, 422, "more than 400 images in a run are refused")
    fake_key = "sk-ant-api03-" + "FAKEKEYFORTESTS" * 3
    keyed = png_with([(b"zTXt", b"Comment\x00\x00" + zlib.compress(fake_key.encode()))])
    keyed_slug, _ = upload_files(
        smoke, uploader, {**manifest, "name": f"smoke reports ztxt {nonce}"}, {"a.png": keyed}
    )
    r = uploader.put(f"/api/uploads/{keyed_slug}/blobs/{hashlib.sha256(keyed).hexdigest()}", content=keyed)
    smoke.check(
        r.status_code == 422 and "pattern sk-ant-" in r.text and fake_key not in r.text,
        "a key in a PNG's zTXt chunk is refused, naming the pattern only",
        r.text[:200],
    )
    smoke.status(uploader.post(f"/api/uploads/{keyed_slug}/finish"), 409, "so the upload cannot finish")
    polyglot = png_with(trailing=b"PK\x05\x06" + b"\x00" * 18)
    r = uploader.post(
        "/api/uploads",
        json={
            "manifest": {**manifest, "name": f"smoke polyglot {nonce}"},
            "files": [file_entry(polyglot, "p.png")],
        },
    )
    if smoke.status(r, 201, "announce a PNG with a zip after IEND"):
        slug = r.json()["run_slug"]
        uploader.put(f"/api/uploads/{slug}/blobs/{hashlib.sha256(polyglot).hexdigest()}", content=polyglot)
        r = uploader.post(f"/api/uploads/{slug}/finish")
        smoke.check(
            r.status_code == 422 and "data after IEND" in r.text,
            "a PNG+zip polyglot is refused at finish",
            r.text,
        )

    # one run with a PNG, a JPEG, a Markdown file and an HTML report
    files = {"figures/a.png": png, "figures/b.jpg": jpeg, "notes.md": REPORT_MD, "report.html": REPORT_HTML}
    slug, status = upload_blobs(smoke, uploader, manifest, files)
    smoke.check(status == 200, "upload a run with images, Markdown and a report", status)
    run = wait_ready(admin, slug)
    smoke.check(run["status"] == "ready", "the reports run is ready", run.get("error"))
    kinds = {f["path"]: f["kind"] for f in run.get("files", [])}
    smoke.check(
        kinds
        == {
            "figures/a.png": "image",
            "figures/b.jpg": "image",
            "notes.md": "markdown",
            "report.html": "report",
        },
        "image and markdown file kinds",
        kinds,
    )

    # the files endpoint's headers
    r = viewer.get(f"/api/runs/{slug}/files/figures/a.png")
    smoke.check(
        r.status_code == 200
        and r.headers.get("content-type") == "image/png"
        and r.headers.get("cache-control") == "private, max-age=86400"
        and r.headers.get("cross-origin-resource-policy") == "same-origin"
        and r.headers.get("content-disposition", "").startswith("inline")
        and r.headers.get("x-content-type-options") == "nosniff",
        "an image's headers on the files endpoint",
        dict(r.headers),
    )
    r = viewer.get(f"/api/runs/{slug}/files/figures/b.jpg")
    smoke.check(
        r.headers.get("content-type") == "image/jpeg", "a JPEG is served as the sniffed type", r.headers
    )
    r = viewer.get(f"/api/runs/{slug}/files/notes.md")
    smoke.check(
        r.headers.get("content-type") == "text/plain; charset=utf-8",
        "Markdown is served as plain text",
        r.headers,
    )
    r = viewer.get(f"/api/runs/{slug}/files/report.html")
    smoke.check(
        r.headers.get("content-security-policy") == REPORT_CSP, "a report keeps REPORT_CSP", r.headers
    )

    # report reads
    shelf = viewer.get(f"/api/runs/{slug}/reports").json()
    smoke.shapes(shelf.get("items", []), REPORT_ITEM, "ReportItem")
    smoke.check(
        [(i["kind"], i["path"], i["label"]) for i in shelf.get("items", [])]
        == [
            ("markdown", "notes.md", "uploaded · text"),
            ("image", "figures/a.png", "uploaded · image"),
            ("image", "figures/b.jpg", "uploaded · image"),
            ("html", "report.html", "uploaded · page"),
        ]
        and shelf.get("total") == 4,
        "the run's shelf in order with exact labels",
        shelf,
    )
    smoke.check(
        all(i["figure"] in (None, {"twin": False}) for i in shelf.get("items", [])),
        "shelf items carry no rates",
    )
    smoke.status(viewer.get(f"/api/runs/{slug}/reports", params={"limit": 0}), 422, "a shelf limit of 0")
    view = viewer.get(f"/api/runs/{slug}/reports/notes.md").json()
    smoke.check(view.get("kind") == "markdown" and view.get("study") is None, "ReportView of Markdown", view)
    smoke.shape(view.get("doc"), REPORT_DOC, "ReportDoc")
    smoke.shapes((view.get("doc") or {}).get("blocks", []), REPORT_BLOCK, "Block")
    blocks = (view.get("doc") or {}).get("blocks", [])
    image_block = next((b for b in blocks if b["kind"] == "image"), None)
    smoke.check(
        image_block is not None and image_block["image"]["path"] == "figures/b.jpg",
        "an image alone in its paragraph is an image block",
        [b["kind"] for b in blocks],
    )
    view = viewer.get(f"/api/runs/{slug}/reports/figures/a.png").json()
    smoke.check(
        view.get("kind") == "image" and view.get("width") == 2 and view.get("type") == "image/png",
        "ReportView of an image",
        view,
    )
    view = viewer.get(f"/api/runs/{slug}/reports/report.html").json()
    smoke.check(view.get("kind") == "html" and view.get("scripts") is True, "ReportView of a page", view)
    r = viewer.get(f"/api/runs/{slug}/reports/figures/a.png", params={"raw": 1})
    smoke.check(r.status_code == 200 and r.content == png, "?raw=1 is the file itself", r.status_code)
    for path in ("nope.md", "..%2Fnotes.md", "figures%2F..%2F..%2Fnotes.md", "manifest.json"):
        smoke.status(viewer.get(f"/api/runs/{slug}/reports/{path}"), 404, f"a report read of {path}")

    # frames
    r = viewer.get(f"/api/runs/{slug}/frame", params={"path": "report.html"})
    frame = r.json() if r.status_code == 200 else {}
    smoke.shape(frame, FRAME_URL, "GET /api/runs/{slug}/frame")
    url = frame.get("url", "/api/frames/none/report.html")
    token = url.split("/")[3]
    smoke.check(token.startswith("cosf_") and frame.get("scripts") is True, "a frame URL", url[:20])
    smoke.status(
        viewer.get(f"/api/runs/{slug}/frame", params={"path": "notes.md"}), 404, "no frame for Markdown"
    )
    images = f"{smoke.url}/api/frames/{token}/"
    r = anon.get(url)
    smoke.check(
        r.status_code == 200
        and r.headers.get("content-security-policy") == FRAME_CSP.format(images=images)
        and r.headers.get("referrer-policy") == "no-referrer"
        and r.headers.get("cache-control") == "private, no-store"
        and r.headers.get("x-frame-options") == "SAMEORIGIN"
        and r.headers.get("x-robots-tag") == "noindex"
        and r.headers.get("permissions-policy")
        == "camera=(), microphone=(), geolocation=(), usb=(), payment=()",
        "the frame's headers and CSP, without a cookie",
        dict(r.headers),
    )
    smoke.check(frame.get("reader") is True and b"data-cosmos" not in r.content, "a bare page, as uploaded")
    r = anon.get(url, params={"theme": "light"})
    smoke.check(
        r.status_code == 200
        and b'<style data-cosmos="reader">:root { color-scheme: light;' in r.content
        and r.headers.get("content-security-policy") == FRAME_CSP.format(images=images),
        "a bare page in the reader style, under the same CSP",
        r.text[:200],
    )
    r = anon.get(f"/api/frames/{token}/figures/a.png")
    smoke.check(
        r.status_code == 200
        and r.headers.get("content-type") == "image/png"
        and "cross-origin-resource-policy" not in r.headers
        and r.headers.get("cache-control") == "private, no-store",
        "an image through the frame path, without a cookie",
        dict(r.headers),
    )
    for path in ("notes.md", "..%2Freport.html", "figures%2F..%2Freport.html", "manifest.json"):
        smoke.status(anon.get(f"/api/frames/{token}/{path}"), 404, f"the frames endpoint refuses {path}")
    tampered = token[:-1] + ("A" if token[-1] != "A" else "B")
    smoke.status(
        viewer.get(f"/api/frames/{tampered}/report.html"), 404, "a tampered frame token, with a cookie"
    )
    if secret := os.environ.get("COSMOS_SECRET_KEY"):
        from datetime import UTC, datetime, timedelta

        from cosmos.reports import frames

        held = frames.read(secret, token)
        if smoke.check(held is not None, "COSMOS_SECRET_KEY here is the server's"):
            old, _ = frames.mint(
                secret,
                run_id=held.run_id,
                project_id=held.project_id,
                user_id=held.user_id,
                now=datetime.now(UTC) - timedelta(hours=9),
            )
            r = anon.get(f"/api/frames/{old}/report.html")
            smoke.check(
                r.status_code == 410 and "Link expired" in r.text,
                "an expired frame URL is 410",
                r.status_code,
            )
    off = {"settings": {"reports": {"scripts": False}}}
    smoke.status(viewer.patch(project_url, json=off), 403, "only project admins switch reports' scripts")
    r = admin.patch(project_url, json=off)
    smoke.check(
        r.status_code == 200 and r.json()["settings"]["reports"] == {"scripts": False},
        "PATCH settings.reports",
    )
    r = anon.get(url)
    smoke.check(
        r.headers.get("content-security-policy") == FRAME_CSP_STATIC.format(images=images),
        "with scripts off the frame's CSP has no allow-scripts",
        r.headers.get("content-security-policy"),
    )
    r = viewer.get(f"/api/runs/{slug}/files/report.html")
    smoke.check(
        r.headers.get("content-security-policy") == REPORT_CSP_STATIC,
        "with scripts off the files endpoint's CSP has no allow-scripts",
        r.headers.get("content-security-policy"),
    )
    r = viewer.get(f"/api/runs/{slug}/frame", params={"path": "report.html"})
    smoke.check(r.json().get("scripts") is False, "the frame URL says scripts are off", r.text[:200])
    admin.patch(project_url, json={"settings": {"reports": scripts_before}})

    # a frame URL stops when its minting user leaves the project
    leaver = smoke.login("e2e-frame-leaver", "viewer", first)
    r = leaver.get(f"/api/runs/{slug}/frame", params={"path": "report.html"})
    left_url = r.json().get("url", "") if r.status_code == 200 else ""
    smoke.status(anon.get(left_url), 200, "a member's frame URL opens")
    members = admin.get(f"{project_url}/members").json().get("items", [])
    leaver_id = next((m["user"]["id"] for m in members if m["user"]["login"] == "e2e-frame-leaver"), None)
    smoke.status(admin.delete(f"{project_url}/members/{leaver_id}"), 204, "remove the frame's member")
    smoke.status(anon.get(left_url), 404, "a frame URL stops when its user leaves the project")

    # pages and a block thread
    r = viewer.post("/api/pages", json={"run": slug, "title": "x", "body": "y"})
    smoke.status(r, 403, "viewers cannot add pages")
    body = "# Findings\n\nThe reviewer approved the change after the second rollback in every epoch.\n"
    r = uploader.post("/api/pages", json={"run": slug, "title": "Smoke page", "body": body})
    smoke.status(r, 201, "POST /api/pages")
    page = r.json() if r.status_code == 201 else {}
    smoke.shape(page, PAGE, "Page")
    page_id = page.get("id", 0)
    smoke.check(
        page.get("version") == 1 and page.get("seen") is True, "a new page on a run", page.get("version")
    )
    secret_body = {"run": slug, "title": "keys", "body": f"the key is {fake_key}"}
    smoke.status(uploader.post("/api/pages", json=secret_body), 422, "a page with a secret is refused")
    paragraph = next((b for b in (page.get("doc") or {}).get("blocks", []) if b["kind"] == "paragraph"), None)
    anchor = paragraph["id"] if paragraph else "paragraph-none"
    doc = f"page:{page_id}"
    r = viewer.post(
        "/api/comments", json={"target_type": "block", "target_id": f"{doc}#{anchor}", "body": "smoke"}
    )
    smoke.status(r, 201, "a comment on a page's block")
    r = viewer.post(
        "/api/comments", json={"target_type": "block", "target_id": f"{doc}#paragraph-zzzzzzzz", "body": "x"}
    )
    smoke.status(r, 422, "a comment on an unknown block")
    listed = viewer.get("/api/comments", params={"doc": doc}).json().get("items", [])
    smoke.check(
        [c.get("block") for c in listed] == [anchor], "GET /api/comments?doc= places the thread", listed
    )
    edited = body.replace("every epoch", "every epoch of the run")
    r = admin.patch(f"/api/pages/{page_id}", json={"body": edited})
    smoke.check(r.status_code == 200 and r.json().get("version") == 2, "an admin edits a page", r.text[:200])
    smoke.check(
        r.json().get("edited_by") == {"login": "e2e-admin"},
        "the page names who saved it",
        r.json().get("edited_by"),
    )
    listed = viewer.get("/api/comments", params={"doc": doc}).json().get("items", [])
    smoke.check(
        len(listed) == 1 and listed[0].get("block") not in (None, anchor),
        "the block thread re-attaches after the edit",
        [c.get("block") for c in listed],
    )
    other = smoke.login("e2e-other-uploader", "uploader", first)
    smoke.status(
        other.patch(f"/api/pages/{page_id}", json={"title": "x"}), 403, "another uploader cannot edit"
    )
    smoke.status(uploader.delete(f"/api/pages/{page_id}"), 403, "an author cannot delete a page")
    smoke.status(admin.delete(f"/api/pages/{page_id}"), 204, "an admin deletes a page")
    smoke.status(viewer.get(f"/api/pages/{page_id}"), 410, "a deleted page is 410")

    # sharing: a run link reaches its run's reports and frame, until it is revoked
    admin.patch(project_url, json={"settings": {"sharing": {"enabled": True, "max_days": 30}}})
    link_id, link = share_link(
        smoke, uploader, {"target_type": "run", "target_id": slug, "include_files": True}, "reports run"
    )
    shared = anon.get(f"/api/shared/{link}/runs/{slug}/reports").json()
    smoke.check(len(shared.get("items", [])) == 4, "a run link reads its run's shelf", shared)
    r = anon.get(f"/api/shared/{link}/runs/{slug}/frame", params={"path": "report.html"})
    shared_url = r.json().get("url", "") if r.status_code == 200 else ""
    smoke.status(anon.get(shared_url), 200, "a run link's frame URL opens")
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the reports run's link")
    smoke.status(anon.get(shared_url), 404, "a frame URL stops when its link is revoked")

    # a frame URL stops when its run is deleted
    smoke.status(admin.delete(f"/api/runs/{slug}"), 204, "delete the reports run")
    smoke.status(anon.get(url), 404, "a frame URL stops when its run is deleted")

    check_study_reports(smoke, admin, uploader, first)
    admin.patch(project_url, json={"settings": {"sharing": sharing_before}})


def check_study_reports(smoke: Smoke, admin: httpx.Client, uploader: httpx.Client, first: str) -> None:
    """The l2-audit study's write-up, shelf and reports: whole for a member who never started blind review or
    has seen the study, veiled for one reviewing it blind (409, `veiled: true`) until they press reveal; share links are never veiled, and an
    experiment run's link reaches the write-up and the current audit run's reports, nothing else of it."""
    anon = smoke.client()
    study = next(
        (
            s
            for s in admin.get(f"/api/projects/{first}/studies").json()["items"]
            if s["name"] == "mfa-fixture-audit"
        ),
        None,
    )
    if not smoke.check(study is not None, "the l2-audit study for the reports checks"):
        return
    slug = study["slug"]
    audit = study["audit"]["slug"] if isinstance(study["audit"], dict) else study["audit"]
    detail = admin.get(f"/api/studies/{slug}").json()
    exp = next(e["run"]["slug"] for e in detail["experiments"] if e["run"])

    smoke.status(admin.post(f"/api/studies/{slug}/reveal"), 200, "POST /api/studies/{slug}/reveal")
    r = admin.get(f"/api/studies/{slug}/writeup")
    writeup = r.json() if r.status_code == 200 else {}
    smoke.shape(writeup, REPORT_DOC, "GET /api/studies/{slug}/writeup")
    smoke.check(
        writeup.get("summary", {}).get("numbers", {}).get("differ", 0) >= 1
        and writeup.get("summary", {}).get("figures", {}).get("differ", 0) >= 1,
        "the write-up's planted differences are found",
        writeup.get("summary"),
    )
    smoke.check(
        any(b["part"] == "harness" for b in writeup.get("blocks", [])) and writeup.get("facts"),
        "the harness's part is marked and the facts are read",
    )
    smoke.check(
        any(
            c["kind"] == "number" and c["status"] == "same"
            for b in writeup.get("blocks", [])
            for c in b["checks"]
        ),
        "a matching number is sent with its runs",
    )
    shelf = admin.get(f"/api/studies/{slug}/reports").json().get("items", [])
    smoke.check(
        bool(shelf) and shelf[0]["kind"] == "writeup" and shelf[0]["label"].startswith("by the auditor · "),
        "the study's shelf starts with the write-up",
        [(i["kind"], i["label"]) for i in shelf],
    )
    page = admin.post(
        "/api/pages", json={"study": slug, "title": "Smoke study page", "body": "Carol first."}
    ).json()

    # the veil, for a member reviewing the study blind
    # a new member each time: a reveal is recorded for good
    blind = smoke.login(f"e2e-reports-blind-{secrets.token_hex(3)}", "viewer", first)
    smoke.status(blind.get(f"/api/studies/{slug}/writeup"), 200, "the write-up shows before blind review")
    smoke.status(blind.post(f"/api/studies/{slug}/blind"), 200, "the member starts blind review")
    r = blind.get(f"/api/studies/{slug}/writeup")
    smoke.check(r.status_code == 409 and r.json() == VEILED, "the write-up is 409 until seen", r.text[:200])
    r = blind.get(f"/api/runs/{audit}/reports/report.html")
    smoke.check(
        r.status_code == 200 and set(r.json()) == {"kind", "study", "veiled"} and r.json()["veiled"] is True,
        "a report view of the audit run is veiled",
        r.text[:200],
    )
    for name, response in (
        ("?raw=1", blind.get(f"/api/runs/{audit}/reports/writeup.md", params={"raw": 1})),
        ("the files endpoint", blind.get(f"/api/runs/{audit}/files/report.html")),
        ("the frame URL", blind.get(f"/api/runs/{audit}/frame", params={"path": "report.html"})),
    ):
        smoke.check(
            response.status_code == 409 and response.json() == VEILED,
            f"{name} is 409 until seen",
            response.text[:200],
        )
    items = blind.get(f"/api/studies/{slug}/reports").json().get("items", [])
    veiled = [i for i in items if i["veiled"]]
    smoke.check(
        len(veiled) == len(items)
        and all(i["counts"] is None and i["threads"] is None and i["image"] is None for i in veiled)
        and items[0]["label"] == "by the auditor · text",
        "the study's shelf is veiled until seen",
        [(i["kind"], i["label"], i["veiled"]) for i in items],
    )
    r = blind.get(f"/api/pages/{page.get('id', 0)}")
    smoke.check(
        r.json().get("seen") is False and r.json().get("doc") is None,
        "a page on the study is veiled",
        r.text[:200],
    )
    exp_files = blind.get(f"/api/runs/{exp}").json().get("files", [])
    smoke.check(bool(exp_files), "an experiment run's files stay open")
    smoke.status(blind.post(f"/api/studies/{slug}/reveal"), 200, "the member reveals the study")
    smoke.status(blind.get(f"/api/studies/{slug}/writeup"), 200, "the write-up after reveal")
    smoke.check(
        not any(i["veiled"] for i in blind.get(f"/api/studies/{slug}/reports").json().get("items", [])),
        "the shelf after reveal",
    )
    smoke.check(
        blind.get(f"/api/pages/{page.get('id', 0)}").json().get("doc") is not None, "the page after reveal"
    )
    admin.delete(f"/api/pages/{page.get('id', 0)}")

    # an experiment run's share link reaches the write-up and the current audit run's reports, not its logs
    link_id, link = share_link(
        smoke,
        uploader,
        {"target_type": "run", "target_id": exp, "include_files": True, "include_comments": True},
        "experiment run",
    )
    shared = f"/api/shared/{link}"
    smoke.status(
        anon.get(f"{shared}/studies/{slug}/writeup"), 200, "an experiment run's link reads the write-up"
    )
    figure = next((i for i in shelf if i["kind"] == "image"), None)
    if figure is not None:
        r = anon.get(f"{shared}/runs/{audit}/reports/{figure['path']}", params={"raw": 1})
        smoke.check(
            r.status_code == 200 and r.headers.get("content-type") == "image/png",
            "and its image",
            r.status_code,
        )
    r = anon.get(f"{shared}/runs/{audit}/frame", params={"path": "report.html"})
    audit_frame = r.json()["url"] if r.status_code == 200 else ""
    smoke.check(bool(audit_frame) and anon.get(audit_frame).status_code == 200, "and report.html's frame")
    log = next(f["path"] for f in admin.get(f"/api/runs/{audit}").json()["files"] if f["kind"] == "eval")
    if audit_frame:
        frame_base = audit_frame.rsplit("/", 1)[0]
        smoke.status(anon.get(f"{frame_base}/{log}"), 404, "the frames endpoint refuses a .eval")
    smoke.status(anon.get(f"{shared}/runs/{audit}/files/{log}"), 404, "but not the audit run's log")
    smoke.status(anon.get(f"{shared}/runs/{audit}/reports/study/claims.json"), 404, "nor its claims.json")
    smoke.status(anon.get(f"{shared}/runs/{audit}/reports/..%2F{log}"), 404, "nor a path out of its reports")
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the experiment run's link")
    sample = admin.get(f"/api/runs/{exp}").json()["samples"][0]["id"]
    link_id, link = share_link(
        smoke,
        uploader,
        {"target_type": "sample", "target_id": str(sample), "include_files": True},
        "experiment sample",
    )
    smoke.status(
        anon.get(f"/api/shared/{link}/studies/{slug}/writeup"), 404, "a sample link reaches no write-up"
    )
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the sample link")
    link_id, link = share_link(
        smoke, uploader, {"target_type": "run", "target_id": exp}, "experiment run, no files"
    )
    smoke.status(
        anon.get(f"/api/shared/{link}/studies/{slug}/writeup"),
        404,
        "a link without files reaches no write-up",
    )
    smoke.status(uploader.delete(f"/api/share-links/{link_id}"), 204, "revoke the link without files")


def check_factors(smoke: Smoke, admin: httpx.Client, viewer: httpx.Client) -> None:
    """The l2 fixture's factors (model x opening), measures, `?values=` and the sample's factor values."""
    found = admin.get("/api/runs", params={"adapter": "l2", "status": "ready"}).json()["items"]
    if not smoke.check(bool(found), "the l2 fixture run is ready"):
        return
    slug = found[-1]["slug"]
    detail = viewer.get(f"/api/runs/{slug}").json()
    smoke.shape(detail, RUN_DETAIL, "RunDetail (l2)")
    smoke.shapes(detail["factors"], FACTOR, "RunDetail.factors")
    smoke.check(
        [f["key"] for f in detail["factors"]] == ["model", "opening"],
        "the l2 fixture's factors are model and opening",
        [f["key"] for f in detail["factors"]],
    )
    labels = {f["key"]: sorted(v["label"] for v in f["values"]) for f in detail["factors"]}
    smoke.check(
        labels == {"model": ["glm-5.2", "gpt-4.1-mini"], "opening": ["B0", "B1"]},
        "factor values have short labels",
        labels,
    )
    smoke.shapes(detail["measures"], {"key", "kind", "scorers"}, "RunDetail.measures")
    kinds = {m["key"]: m["kind"] for m in detail["measures"]}
    smoke.check(
        kinds.get("outcome.uses") == "number", "RunDetail.measures has outcome.uses as a number", kinds
    )
    smoke.check(
        all(set(s["factors"]) == {"model", "opening"} for s in detail["samples"]),
        "SampleSummary.factors has each factor's value",
    )
    smoke.check(
        all("agent_values" not in s for s in detail["samples"]),
        "SampleSummary.agent_values only with ?values=",
    )
    r = viewer.get(f"/api/runs/{slug}/samples", params={"values": "outcome.uses"})
    smoke.status(r, 200, "GET /api/runs/{slug}/samples?values=outcome.uses")
    items = r.json()["items"]
    smoke.check(
        len(items) == 12 and all({"bob", "carol", "dave"} <= set(s["agent_values"]) for s in items),
        "?values= gives each sample's agent values of the measure",
    )
    sample = viewer.get(f"/api/samples/{items[0]['id']}").json()
    smoke.shape(sample, SAMPLE_DETAIL, "SampleDetail (l2)")
    smoke.shapes(
        sample["factor_values"], {"key", "label", "value", "value_label"}, "SampleDetail.factor_values"
    )
    smoke.check(
        [f["key"] for f in sample["factor_values"]] == ["model", "opening"],
        "SampleDetail.factor_values in the run's order",
        sample["factor_values"],
    )


def check_inspect_ingest(smoke: Smoke, admin: httpx.Client, viewer: httpx.Client, roll: dict) -> None:
    """The generic Inspect fixture (Task x Model grid) and the swarm fixture (agents, panels, store)."""
    found = admin.get("/api/runs", params={"task": "arithmetic", "status": "ready"}).json()["items"]
    swarms = admin.get("/api/runs", params={"adapter": "inspect_swarm", "status": "ready"}).json()["items"]
    if not smoke.check(bool(found) and bool(swarms), "the inspect and swarm fixture runs are ready"):
        return
    inspect = admin.get(f"/api/runs/{found[-1]['slug']}").json()
    smoke.shape(inspect, RUN_DETAIL, "RunDetail (Inspect)")
    smoke.check(
        inspect["layout"] == "inspect" and inspect["adapters"] == {},
        "eval set: layout inspect, no adapters",
        (inspect["layout"], inspect["adapters"]),
    )
    smoke.check(
        inspect["scenarios"] == ["arithmetic", "capitals"] and inspect["conditions"] == ["alpha", "beta"],
        "eval set grid is task x model",
        (inspect["scenarios"], inspect["conditions"]),
    )
    smoke.check(
        len(inspect["samples"]) == 8 and not inspect["warnings"], "eval set has 8 samples, no warnings"
    )
    smoke.shapes(inspect["samples"], SAMPLE_SUMMARY, "SampleSummary (Inspect)")
    smoke.check(
        all(set(s["facets"]) == {"task", "model"} for s in inspect["samples"]),
        "SampleSummary.facets carries task and model",
    )
    scores = [s["score"] for s in inspect["samples"]]
    smoke.check(
        all(set(score or {}) == {"name", "value", "passed"} for score in scores if score)
        and any(score and score["passed"] is True for score in scores),
        "SampleSummary.score is {name, value, passed} with a pass read from the letter grade",
        scores[:2],
    )
    manifest = inspect["manifest"] or {}
    smoke.check(manifest.get("schema") == "cosmos.manifest/2", "manifest v2 written", manifest.get("schema"))
    smoke.check(
        any(f.get("name") == "inspect_ai" for f in manifest.get("framework") or []),
        "manifest framework from the logs",
        manifest.get("framework"),
    )
    smoke.check(bool(inspect["sha"]), "sha from the logs' eval.revision", inspect["sha"])

    swarm = admin.get(f"/api/runs/{swarms[-1]['slug']}").json()
    smoke.check(
        swarm["layout"] == "single" and swarm["adapters"].get("inspect_swarm") == 2,
        "single swarm log: layout single, read by inspect_swarm",
        (swarm["layout"], swarm["adapters"]),
    )
    smoke.check(len(swarm["files"]) == 1, "a single log uploads one file", swarm["files"])
    frameworks = [f.get("name") for f in (swarm["manifest"] or {}).get("framework") or []]
    smoke.check("inspect_swarm" in frameworks, "manifest framework names the swarm's package", frameworks)
    slow = next((s for s in swarm["samples"] if s["sample_id"] == "slow"), None)
    smoke.check(
        bool(slow) and (slow["limit_hit"] or {}).get("type") == "token",
        "the token-capped sample has limit_hit",
        slow and slow["limit_hit"],
    )
    answer = next(s for s in swarm["samples"] if s["sample_id"] == "answer")
    detail = admin.get(f"/api/samples/{answer['id']}").json()
    smoke.shape(detail, SAMPLE_DETAIL, "SampleDetail (swarm)")
    smoke.check([a["name"] for a in detail["agents"]] == SWARM_MEMBERS, "swarm roster", detail["agents"])
    smoke.check(
        [a["name"] for a in detail["agents"] if a.get("is_answer")] == ["react-2"]
        and all(a.get("status") for a in detail["agents"]),
        "swarm members carry statuses and the answer member",
        detail["agents"],
    )
    smoke.check(
        [p["key"] for p in detail["panels"]] == ["swarm.ledger", "swarm.metrics"],
        "swarm ledger and metrics panels",
        [p["key"] for p in detail["panels"]],
    )
    smoke.check(detail["metrics"].get("swarm.tokens", 0) > 0, "swarm metrics", detail["metrics"])
    smoke.check(
        [t["name"] for t in detail.get("timelines") or []] == SWARM_MEMBERS,
        "member timelines",
        detail.get("timelines"),
    )

    base = f"/api/samples/{detail['id']}/branches/branch-0/messages"
    transcript = admin.get(base).json()
    smoke.check(
        transcript["total"] == detail["branches"][0]["messages"]
        and {m["kind"] for m in transcript["items"]} <= {"chat", "channel"},
        "messages without ?kind= are the transcript, not the agents' conversations",
    )
    for member in SWARM_MEMBERS:
        own = admin.get(base, params={"kind": "agent", "agent": member}).json()
        smoke.shapes(own["items"], MESSAGE, "Message (agent)")
        smoke.check(
            own["total"] > 0 and all(m["kind"] == "agent" and m["agent"] == member for m in own["items"]),
            f"messages ?kind=agent&agent={member}",
        )
    hits = admin.get("/api/search", params={"q": '"You are react-1"', "run": swarm["slug"]}).json()
    smoke.check(hits["total"] == 0, "search leaves the agents' own conversations out", hits["total"])

    store = f"/api/samples/{detail['id']}/store"
    smoke.check("inspect_swarm:ledger" in detail["store_keys"], "store keys listed", detail["store_keys"])
    r = viewer.get(store, params={"key": "inspect_swarm:result"})
    smoke.check(
        r.status_code == 200 and (r.json().get("final") or {}).get("member") == "react-2",
        "GET /store?key= returns the raw value",
        r.text[:200],
    )
    smoke.status(admin.get(store, params={"key": "no-such-key"}), 404, "unknown store key is a 404")
    smoke.status(admin.get(store), 422, "store without ?key= is a 422")

    def slugs(**params: Any) -> set[str]:
        return {
            run["slug"] for run in admin.get("/api/runs", params={**params, "limit": 100}).json()["items"]
        }

    for params, inside, outside in (
        ({"adapter": "inspect_swarm"}, swarm["slug"], inspect["slug"]),
        ({"adapter": "orbit_audit"}, roll["slug"], swarm["slug"]),
        ({"task": "capitals"}, inspect["slug"], swarm["slug"]),
        ({"model": "alpha"}, inspect["slug"], swarm["slug"]),
        ({"model": "mockllm/swarm"}, swarm["slug"], inspect["slug"]),
    ):
        found_slugs = slugs(**params)
        smoke.check(
            inside in found_slugs and outside not in found_slugs,
            f"GET /api/runs {params}",
            sorted(found_slugs),
        )
    smoke.check(roll.get("layout") == "mae", "ma-auto-evals runs keep the mae layout", roll.get("layout"))


def wait_level(client: httpx.Client, slug: str, level: str, seconds: float = 60) -> bool:
    """Wait until the worker has recomputed the run's health to `level`."""
    deadline = time.monotonic() + seconds
    while True:
        health = client.get(f"/api/runs/{slug}").json().get("health") or {}
        if health.get("level") == level:
            return True
        if time.monotonic() > deadline:
            return False
        time.sleep(1)


def check_health(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    mock: dict,
    roll: dict,
) -> None:
    """Run health (v2): levels on runs and samples, the health filters, the samples list, a comparison with
    an auto and a named baseline, and the project's rules, whose change the worker applies to its runs."""
    listed = admin.get("/api/runs", params={"project": first, "status": "ready", "limit": 200}).json()[
        "items"
    ]
    smoke.check(
        all((run["health"] or {}).get("level") in HEALTH_LEVELS for run in listed),
        "every ready run has a health level",
        [(run["slug"], run["health"]) for run in listed if not run["health"]],
    )
    for run in listed[:50]:
        smoke.shape(run["health"], {"level", "samples"}, "RunSummary.health")
    by_slug = {run["slug"]: run for run in listed}
    smoke.check(
        by_slug[mock["slug"]]["health"]
        == {"level": "clean", "samples": {"clean": 36, "notice": 0, "dirty": 0}},
        "the mockrun is clean",
        by_slug[mock["slug"]]["health"],
    )
    smoke.check(
        by_slug[roll["slug"]]["health"]
        == {"level": "notice", "samples": {"clean": 2, "notice": 1, "dirty": 0}},
        "the rollback's rejected and off-seat ops are a notice",
        by_slug[roll["slug"]]["health"],
    )
    swarms = admin.get("/api/runs", params={"project": first, "adapter": "inspect_swarm", "status": "ready"})
    smoke.check(
        all(run["health"]["level"] == "dirty" for run in swarms.json()["items"]),
        "the swarm run that hit its limit is dirty",
    )
    for level in sorted(HEALTH_LEVELS):
        found = admin.get("/api/runs", params={"project": first, "health": level, "limit": 200}).json()[
            "items"
        ]
        expected = {slug for slug, run in by_slug.items() if run["health"]["level"] == level}
        smoke.check(
            {run["slug"] for run in found} == expected, f"GET /api/runs?health={level}", len(expected)
        )
    smoke.status(admin.get("/api/runs", params={"health": "fine"}), 422, "GET /api/runs?health=fine is a 422")

    detail = viewer.get(f"/api/runs/{roll['slug']}").json()
    smoke.shape(
        detail["health"],
        {"level", "samples", "flags", "severity", "warnings", "flags_hash"},
        "RunDetail.health",
    )
    smoke.check(
        detail["health"]["flags"] == {"off_seat": 1, "rejected_ops": 1}
        and detail["health"]["severity"] == {"off_seat": "notice", "rejected_ops": "notice"},
        "RunDetail.health counts the samples per flag, with their severity",
        detail["health"],
    )

    # the samples list
    samples_url = f"/api/runs/{mock['slug']}/samples"
    every = viewer.get(samples_url).json()
    smoke.check(
        every["total"] == 36 and len(every["items"]) == 36, "GET /api/runs/{slug}/samples", every["total"]
    )
    smoke.shapes(every["items"], SAMPLE_SUMMARY, "GET /api/runs/{slug}/samples item")
    order = [(s["scenario"], s["condition"], s["epoch"], s["sample_id"]) for s in every["items"]]
    smoke.check(order == sorted(order), "samples ordered by scenario, condition, epoch, sample id")
    page = viewer.get(samples_url, params={"limit": 5, "offset": 5}).json()
    smoke.check(
        page["total"] == 36 and [s["id"] for s in page["items"]] == [s["id"] for s in every["items"][5:10]],
        "samples ?limit=&offset=",
    )
    cell = viewer.get(samples_url, params={"scenario": "mfa_rumor", "condition": "l1"}).json()
    smoke.check(
        cell["total"] == 2
        and {(s["scenario"], s["condition"]) for s in cell["items"]} == {("mfa_rumor", "l1")},
        "samples ?scenario=&condition=",
        cell["total"],
    )
    roll_url = f"/api/runs/{roll['slug']}/samples"
    notice = viewer.get(roll_url, params={"health": "notice"}).json()["items"]
    smoke.check(
        [s["condition"] for s in notice] == ["l1"]
        and notice[0]["health"] == {"level": "notice", "flags": {"off_seat": 2, "rejected_ops": 1}},
        "samples ?health=notice: the rollback's l1, with its flags",
        notice,
    )
    smoke.check(
        viewer.get(roll_url, params={"health": "clean"}).json()["total"] == 2, "samples ?health=clean"
    )
    smoke.status(viewer.get(roll_url, params={"health": "fine"}), 422, "samples ?health=fine is a 422")
    smoke.status(viewer.get(roll_url, params={"limit": 501}), 422, "samples ?limit= is at most 500")
    if notice:
        sample = viewer.get(f"/api/samples/{notice[0]['id']}").json()
        smoke.shape(sample["health"], {"level", "flags", "severity"}, "SampleDetail.health")

    # a comparison: two copies of the rollback fixture, the older one on main
    stamp = int(time.time() * 1000) % 1_000_000
    name = f"smoke health {stamp}"
    base = upload_dir(smoke, uploader, ROLLBACK, {"project": first, "name": name, "branch": "main"})
    head = upload_dir(smoke, uploader, ROLLBACK, {"project": first, "name": name, "branch": f"smoke-{stamp}"})
    smoke.check(
        wait_ready(admin, base, 120)["status"] == wait_ready(admin, head, 120)["status"] == "ready",
        "the comparison's runs are ready",
    )
    cmp = viewer.get(f"/api/runs/{head}/compare").json()
    smoke.shape(cmp, COMPARISON, "Comparison")
    smoke.shape(cmp["head"], RUN_SUMMARY, "Comparison.head")
    smoke.check(
        cmp["auto"] is True and (cmp["base"] or {}).get("slug") == base,
        "?base=auto picks the latest earlier run of the same name on main",
        (cmp["base"] or {}).get("slug"),
    )
    smoke.shapes(cmp["rows"], {"scenario", "condition", "cells", "pair"}, "Comparison row")
    smoke.check(
        all(set(row["pair"] or {}) == {"base", "head"} for row in cmp["rows"]),
        "each cell names the two samples Compare transcripts opens",
        [row["pair"] for row in cmp["rows"]],
    )
    cells = [c for row in cmp["rows"] for c in row["cells"]]
    smoke.shapes(cells, COMPARE_CELL, "Comparison cell")
    smoke.check(
        [(row["scenario"], row["condition"]) for row in cmp["rows"]]
        == [("release_team", "l0"), ("release_team", "l1"), ("release_team", "plain")],
        "one row per scenario and condition, sorted",
    )
    metrics = [c["metric"] for c in cmp["rows"][1]["cells"]] if len(cmp["rows"]) > 1 else []
    smoke.check(
        metrics[:2] == ["samples", "dirty_rate"] and "interventions.rejected" in metrics,
        "cells in the SPEC order",
        metrics,
    )
    smoke.check(
        all(c["delta"] in (0, None) and c["n"]["base"] == c["n"]["head"] for c in cells),
        "two copies of one run: nothing moved",
    )
    smoke.check(cmp["regressions"] == [] and cmp["conclusion"] == "pass", "no regressions: pass")
    named = viewer.get(f"/api/runs/{head}/compare", params={"base": base}).json()
    smoke.check(named["auto"] is False and named["rows"] == cmp["rows"], "?base=<slug> names the baseline")
    alone = viewer.get(f"/api/runs/{base}/compare").json()
    smoke.check(
        alone["base"] is None
        and alone["conclusion"] == "pass"
        and all(c["base"] is None for row in alone["rows"] for c in row["cells"]),
        "no earlier run on main: no baseline, the head's values only",
    )
    smoke.status(
        viewer.get(f"/api/runs/{head}/compare", params={"base": head}), 422, "a run is not its own base"
    )
    smoke.status(
        viewer.get(f"/api/runs/{head}/compare", params={"base": "zzzzzzzz"}),
        404,
        "an unknown baseline is a 404",
    )
    pending, _ = upload_files(
        smoke, uploader, {"project": first, "name": f"smoke pending {stamp}"}, {"pending.json": b'{"x": 1}'}
    )
    smoke.status(admin.get(f"/api/runs/{pending}/compare"), 409, "comparing an unfinished run is a 409")
    smoke.status(
        admin.get(f"/api/runs/{head}/compare", params={"base": pending}),
        409,
        "an unfinished baseline is a 409",
    )

    # the project's rules
    rules_url = f"/api/projects/{first}/health-rules"
    rules = viewer.get(rules_url).json()
    smoke.shape(rules, HEALTH_RULES, "GET health-rules")
    smoke.shapes(rules["regressions"], REGRESSION_RULE, "RegressionRule")
    defaults = rules["defaults"]
    smoke.check(
        defaults["flags"].get("error") == "dirty"
        and defaults["flags"].get("rejected_ops") == "notice"
        and len(defaults["regressions"]) == 4,
        "the default rules",
        defaults,
    )
    smoke.status(
        viewer.put(rules_url, json={"flags": {"rejected_ops": "dirty"}}), 403, "viewers cannot set rules"
    )
    for body, what in (
        ({"flags": {"no_such_flag": "dirty"}}, "an unknown flag"),
        ({"flags": {"error": "loud"}}, "an unknown severity"),
        ({"regressions": [{"metric": "x", "direction": "sideways", "threshold": 0}]}, "a bad direction"),
        ({"regressions": [{"metric": "x", "direction": "up", "threshold": -1}]}, "a negative threshold"),
        (
            {"regressions": [{"metric": "dirty-rate", "direction": "up", "threshold": 0, "level": "fail"}]},
            "a metric that names no comparison metric",
        ),
        ({"flags": {f"adapter:smoke:f{i}": "dirty" for i in range(101)}}, "more than 100 flags"),
        ({"flags": {}, "extra": 1}, "an unknown key"),
    ):
        smoke.status(admin.put(rules_url, json=body), 422, f"PUT health-rules with {what} is a 422")
    custom = {"metric": "interventions.*", "direction": "up", "threshold": 0, "level": "fail"}
    r = admin.put(rules_url, json={"flags": {"rejected_ops": "dirty"}, "regressions": [custom]})
    smoke.status(r, 200, "PUT health-rules")
    smoke.shape(r.json(), HEALTH_RULES | {"recomputing"}, "PUT health-rules")
    smoke.check(
        r.json().get("recomputing", 0) >= 1
        and r.json().get("overrides") == {"rejected_ops": "dirty"}
        and r.json().get("custom_regressions") is True
        and r.json().get("flags", {}).get("rejected_ops") == "dirty",
        "PUT health-rules stores the rules and queues a recompute",
        r.text[:300],
    )
    stored = admin.get(f"/api/projects/{first}").json()["settings"].get("health") or {}
    smoke.check(
        stored.get("flags") == {"rejected_ops": "dirty"}, "ProjectSettings.health holds the rules", stored
    )
    smoke.check(wait_level(viewer, roll["slug"], "dirty"), "the worker recomputes the project's runs: dirty")
    smoke.check(
        viewer.get(f"/api/runs/{head}/compare").json()["regressions"] == [],
        "the comparison is computed again under the new rules",
    )
    r = admin.patch(f"/api/projects/{first}", json={"settings": {"health": {"flags": {"limit": "notice"}}}})
    smoke.status(r, 200, "PATCH settings.health")
    smoke.check(
        viewer.get(rules_url).json()["overrides"] == {"limit": "notice"},
        "PATCH settings.health sets the rules",
    )
    smoke.check(wait_level(viewer, roll["slug"], "notice"), "... and the worker applies them too")
    r = admin.put(rules_url, json={})
    smoke.check(
        r.status_code == 200 and r.json()["overrides"] == {} and r.json()["custom_regressions"] is False,
        "PUT {} restores the default rules",
        r.text[:200],
    )
    smoke.check(wait_level(viewer, roll["slug"], "notice"), "the rollback is a notice again")
    for slug in (base, head, pending):
        smoke.status(admin.delete(f"/api/runs/{slug}"), 204, "delete a run health smoke run")


def check_tags(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    run: str,
    sample: dict,
    word: str,
) -> None:
    """Tags on the four targets, who removes them, the `tag=` filters and the annotations import
    (docs/SPEC.md "v2: Tags")."""
    stamp = int(time.time() * 1000) % 1_000_000
    tag = f"smoke-tag-{stamp}"
    sid = sample["id"]
    targets = {"run": run, "sample": str(sid), "branch": f"{sid}:branch-1", "message": f"{sid}:branch-1:1"}
    made = []
    for target_type, target_id in targets.items():
        r = viewer.post("/api/tags", json={"target_type": target_type, "target_id": target_id, "tag": tag})
        smoke.status(r, 201, f"POST /api/tags on a {target_type}")
        if r.status_code == 201:
            smoke.shape(r.json(), TAG, "Tag")
            made.append(r.json())
    again = viewer.post("/api/tags", json={"target_type": "run", "target_id": run, "tag": tag})
    smoke.check(bool(made) and again.json().get("id") == made[0]["id"], "tagging twice returns the same tag")
    smoke.status(
        viewer.post(
            "/api/tags", json={"target_type": "range", "target_id": f"{sid}:branch-1:1-2", "tag": tag}
        ),
        422,
        "a range cannot be tagged",
    )
    listed = viewer.get("/api/tags", params={"run": run}).json()["items"]
    smoke.check(
        {t["target_type"] for t in listed if t["tag"] == tag} == set(targets), "GET /api/tags?run= lists all"
    )
    smoke.shapes(listed, TAG, "Tag")
    on_sample = viewer.get("/api/tags", params={"sample": sid}).json()["items"]
    smoke.check(
        {t["target_type"] for t in on_sample if t["tag"] == tag} == {"sample", "branch", "message"},
        "GET /api/tags?sample= lists the sample, its branches and messages",
    )
    runs = viewer.get("/api/runs", params={"tag": tag}).json()["items"]
    smoke.check([r["slug"] for r in runs] == [run] and tag in runs[0]["tags"], "GET /api/runs?tag=", runs)
    samples = viewer.get(f"/api/runs/{run}/samples", params={"tag": tag}).json()["items"]
    smoke.check([s["id"] for s in samples] == [sid] and tag in samples[0]["tags"], "GET samples?tag=")
    hits = viewer.get("/api/search", params={"q": word, "tag": tag}).json()["items"]
    smoke.check(all(h["run_slug"] == run for h in hits), "GET /api/search?tag= stays in the tagged run")
    vocabulary = {t["tag"]: t for t in viewer.get(f"/api/projects/{sample['project']}/tags").json()["items"]}
    smoke.check(vocabulary.get(tag, {}).get("tagged") == 4, "the vocabulary counts the tag's uses")
    if made:
        smoke.status(uploader.delete(f"/api/tags/{made[0]['id']}"), 403, "another member cannot remove a tag")
        for t in made:
            smoke.status(
                viewer.delete(f"/api/tags/{t['id']}"), 204, f"its author removes the {t['target_type']} tag"
            )

    # annotations (an uploader imports; `l2` is kept as by the importer)
    url = f"/api/runs/{run}/annotations"
    records = [
        {"id": f"smoke-{stamp}-1", "kind": "tag", "target": {"type": "run"}, "tags": [tag], "author": "l2"},
        {
            "id": f"smoke-{stamp}-2",
            "kind": "comment",
            "target": {
                "type": "sample",
                "scenario": sample["scenario"],
                "condition": sample["condition"],
                "epoch": sample["epoch"],
            },
            "body": "imported note",
            "author": "l2",
            "at": "2026-11-05T12:00:00Z",
        },
        {
            "id": f"smoke-{stamp}-3",
            "kind": "tag",
            "target": {"type": "sample", "variant": "nope"},
            "tags": [tag],
        },
        {"id": f"smoke-{stamp}-4", "kind": "comment", "target": {"type": "run"}, "body": f"key {FAKE_KEY}"},
    ]
    smoke.status(viewer.post(url, json={"records": records}), 403, "a viewer cannot import annotations")
    r = uploader.post(url, json={"records": records})
    body = r.json() if r.status_code == 200 else {}
    smoke.check(
        body.get("created") == 2
        and {p["id"] for p in body.get("problems", [])} == {records[2]["id"], records[3]["id"]}
        and FAKE_KEY not in r.text,
        "POST /api/runs/{slug}/annotations imports and reports what it cannot",
        r.text[:300],
    )
    again = uploader.post(url, json={"records": records}).json()
    smoke.check(
        again.get("created") == 0 and again.get("unchanged") == 2, "a repeated import changes nothing", again
    )
    for t in admin.get("/api/tags", params={"run": run}).json()["items"]:
        if t["tag"] == tag:
            admin.delete(f"/api/tags/{t['id']}")
    for c in admin.get("/api/comments", params={"run": run}).json()["items"]:
        if c["via"] == "annotations" and c["body"].startswith("imported note"):
            admin.delete(f"/api/comments/{c['id']}")


def check_researcher_ux(
    smoke: Smoke,
    admin: httpx.Client,
    viewer: httpx.Client,
    uploader: httpx.Client,
    first: str,
    roll: dict,
    sample_id: int,
    chat: list[dict],
    word: str,
) -> None:
    """Highlights and the project's tags, notifications (mentions, replies, read state, preferences), search
    filters and saved searches, all in the first project (docs/SPEC.md "v2: Researcher experience")."""
    stamp = int(time.time() * 1000) % 1_000_000

    # --- tags ---
    r = admin.get(f"/api/projects/{first}/tags")
    smoke.status(r, 200, "GET /api/projects/{slug}/tags")
    smoke.check(set(r.json()) == {"items", "colors"} and "red" in r.json()["colors"], "tags shape", r.json())
    smoke.status(
        viewer.put(f"/api/projects/{first}/tags", json={"items": VOCABULARY}), 403, "viewers cannot edit tags"
    )
    r = uploader.put(f"/api/projects/{first}/tags", json={"items": VOCABULARY})
    smoke.status(r, 200, "PUT /api/projects/{slug}/tags (uploader)")
    smoke.shapes(r.json()["items"], PROJECT_TAG, "ProjectTag")
    defined = [t["tag"] for t in r.json()["items"] if t["defined"]]
    smoke.check(defined == sorted(t["tag"] for t in VOCABULARY), "the vocabulary is listed A to Z", defined)
    for bad, why in (
        ([{"tag": "Bad Tag"}], "a tag with a space"),
        ([{"tag": "x", "color": "orange"}], "an unknown colour"),
        ([{"tag": "x"}, {"tag": "X"}], "a duplicate"),
        ([{"tag": "x", "description": f"key {FAKE_KEY}"}], "a secret in a description"),
    ):
        r = uploader.put(f"/api/projects/{first}/tags", json={"items": bad})
        smoke.check(r.status_code == 422 and FAKE_KEY not in r.text, f"PUT tags refuses {why}", r.text[:200])

    # --- highlights ---
    target = next(m for m in chat if len((m["content"] or "").strip()) >= 20)
    content = target["content"]
    quote = content.strip()[:24].strip()
    start = content.find(quote)
    body = {
        "sample_id": sample_id,
        "branch_key": "branch-1",
        "seq_from": target["seq"],
        "quote": quote,
        "quote_start": start,
        "quote_end": start + len(quote),
        "tags": ["Auditor-Leak", "#smoke", "smoke"],
        "note": f"smoke note {stamp}",
    }
    r = viewer.post("/api/highlights", json=body)
    smoke.status(r, 201, "POST /api/highlights (a viewer)")
    mark = r.json()
    smoke.shape(mark, HIGHLIGHT, "Highlight")
    smoke.check(
        mark["tags"] == ["auditor-leak", "smoke"]
        and mark["quote"] == quote
        and (mark["quote_start"], mark["quote_end"]) == (start, start + len(quote))
        and mark["confirmed"] is True
        and mark["author"]
        == {"kind": "user", "login": "e2e-viewer", "avatar_url": mark["author"]["avatar_url"]}
        and mark["message_author"] == (target["author"] or None)
        and mark["url"].endswith(
            f"/samples/{sample_id}?branch=branch-1&kind={target['kind']}#msg-{target['seq']}"
        ),
        "a highlight keeps the quote, its place, its message's author, normalised tags and a link to it",
        mark,
    )
    later = next((m for m in chat if m["seq"] > target["seq"]), target)
    r = viewer.post(
        "/api/highlights",
        json={
            "sample_id": sample_id,
            "branch_key": "branch-1",
            "seq_from": target["seq"],
            "seq_to": later["seq"],
        },
    )
    smoke.check(
        r.status_code == 201
        and r.json()["seq_to"] == later["seq"]
        and r.json()["quote"] == content.strip()[:2000]
        and r.json()["tags"] == [],
        "a range highlight without a quote quotes its first message",
        r.text[:200],
    )
    whole = r.json()["id"]
    for change, expected, why in (
        ({"seq_to": target["seq"] - 1}, 422, "seq_to before seq_from"),
        ({"seq_from": 999_999}, 422, "a message that is not on the branch"),
        ({"seq_to": 2**31}, 422, "a seq past what a highlight can name"),
        ({"branch_key": "branch-9"}, 404, "an unknown branch"),
        ({"sample_id": 999_999}, 404, "an unknown sample"),
        ({"tags": ["no spaces please"]}, 422, "a bad tag"),
        ({"tags": [f"t{i}" for i in range(13)]}, 422, "13 tags"),
        ({"quote": "x" * 2001}, 422, "a quote over 2000 characters"),
    ):
        smoke.status(
            viewer.post("/api/highlights", json={**body, **change}), expected, f"highlight with {why}"
        )
    r = viewer.post("/api/highlights", json={**body, "note": f"key {FAKE_KEY}"})
    smoke.check(
        r.status_code == 422 and FAKE_KEY not in r.text and "sk-or-v1-" in r.text,
        "a highlight note with a secret is refused, naming the pattern only",
        r.text[:200],
    )

    page = viewer.get(
        "/api/highlights", params={"project": first, "sample": sample_id, "facets": 1, "limit": 500}
    ).json()
    smoke.check({"items", "total", "facets"} <= page.keys(), "GET /api/highlights shape", page.keys())
    smoke.shapes(page["items"], HIGHLIGHT, "Highlight (list)")
    smoke.check(
        {"tags", "runs", "scenarios", "authors", "unconfirmed"} <= page["facets"].keys(),
        "highlight facets",
        page["facets"],
    )
    smoke.check(
        {mark["id"], whole} <= {h["id"] for h in page["items"]}
        and page["facets"]["tags"].get("auditor-leak", 0) >= 1
        and page["facets"]["authors"].get("e2e-viewer", 0) >= 2,
        "the board lists both highlights with their facets",
        page["facets"],
    )
    for params, want in (
        ({"tag": "auditor-leak"}, True),
        ({"author": "e2e-viewer"}, True),
        ({"author": "nobody-at-all"}, False),
        ({"run": roll["slug"]}, True),
        ({"scenario": "release_team", "condition": "l1"}, True),
        ({"q": f"note {stamp}"}, True),
        ({"branch": "branch-0"}, False),
        ({"confirmed": "false"}, False),
    ):
        found = viewer.get("/api/highlights", params={"project": first, "limit": 500, **params}).json()[
            "items"
        ]
        smoke.check(
            (mark["id"] in {h["id"] for h in found}) is want, f"GET /api/highlights {params}", len(found)
        )
    smoke.status(viewer.get("/api/highlights", params={"confirmed": "maybe"}), 422, "a bad confirmed filter")

    smoke.status(
        uploader.patch(f"/api/highlights/{mark['id']}", json={"note": "x"}),
        403,
        "only its author or a project admin edits a highlight",
    )
    r = viewer.patch(f"/api/highlights/{mark['id']}", json={"tags": ["auditor-leak", "interesting"]})
    smoke.check(
        r.status_code == 200 and r.json()["tags"] == ["auditor-leak", "interesting"] and r.json()["note"],
        "PATCH a highlight's tags keeps its note",
        r.text[:200],
    )
    r = admin.patch(
        f"/api/highlights/{mark['id']}",
        json={"note": f"smoke note {stamp}, checked\n## not a heading <b>[a link](https://example.org)</b>"},
    )
    smoke.check(r.status_code == 200, "a project admin edits any highlight", r.text[:200])
    r = viewer.post(f"/api/highlights/{mark['id']}/confirm")
    smoke.check(
        r.status_code == 200 and r.json()["confirmed_by"] == "e2e-viewer",
        "confirming a person's highlight changes nothing",
        r.text[:200],
    )
    tags = viewer.get(f"/api/projects/{first}/tags").json()["items"]
    counts = {t["tag"]: t for t in tags}
    smoke.check(
        counts.get("auditor-leak", {}).get("count", 0) >= 1
        and counts.get("smoke", {}).get("defined") is None,
        "the vocabulary counts its highlights; dropped tags are not listed",
        counts.get("auditor-leak"),
    )

    exported: dict[str, httpx.Response] = {}
    for fmt, media in (("md", "text/markdown"), ("csv", "text/csv"), ("jsonl", "application/x-ndjson")):
        r = viewer.get(
            "/api/highlights/export", params={"project": first, "format": fmt, "sample": sample_id}
        )
        exported[fmt] = r
        smoke.check(
            r.status_code == 200
            and r.headers["content-type"].startswith(media)
            and f'filename="highlights-{first}.{fmt}"' in r.headers.get("content-disposition", ""),
            f"GET /api/highlights/export?format={fmt}",
            (r.status_code, r.headers.get("content-type"), r.headers.get("content-disposition")),
        )
    md = exported["md"].text
    smoke.check(
        md.startswith("# Highlights: ")
        and "## auditor-leak" in md
        and md.index("## auditor-leak") < md.index("## interesting")
        and f"> {md_text(quote)}" in md
        and mark["url"] in md
        and (not mark["message_author"] or md_text(f"message by {mark['message_author']} · ") in md),
        "the Markdown export has a section per tag in vocabulary order, quote blocks, links and who said it",
        md[:300],
    )
    smoke.check(
        "\\## not a heading \\<b\\>\\[a link\\](https://example.org)\\</b\\>" in md
        and "\n## not a heading" not in md,
        "the Markdown export shows a note's markup as text",
        md[-300:],
    )
    smoke.check(
        exported["csv"].text.splitlines()[0].startswith("id,project,run,run_name,scenario,condition")
        and exported["csv"].text.splitlines()[0].endswith(",url,message_author"),
        "the CSV export has its header",
        exported["csv"].text[:120],
    )
    lines = [json.loads(line) for line in exported["jsonl"].text.splitlines()]
    smoke.check(
        lines and {mark["id"], whole} <= {item["id"] for item in lines} and lines[0].keys() == HIGHLIGHT,
        "the JSON lines export has one Highlight per line",
        len(lines),
    )
    smoke.status(
        viewer.get("/api/highlights/export", params={"format": "pdf"}), 422, "an unknown export format"
    )

    smoke.status(uploader.delete(f"/api/highlights/{whole}"), 403, "someone else cannot delete a highlight")
    smoke.status(viewer.delete(f"/api/highlights/{whole}"), 204, "DELETE /api/highlights/{id}")
    smoke.status(
        viewer.patch(f"/api/highlights/{whole}", json={"note": "x"}), 404, "a deleted highlight is gone"
    )

    # --- notifications: mentions, replies, read state ---
    where = {"target_type": "message", "target_id": f"{sample_id}:branch-1:{target['seq']}"}
    before = viewer.get("/api/notifications").json()["unread"]
    r = uploader.post("/api/comments", json={**where, "body": f"@e2e-viewer can you look at this? ({stamp})"})
    smoke.status(r, 201, "a comment that mentions someone")
    mention = wait_notification(viewer, "mention", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        mention is not None
        and mention["project"] == first
        and mention["payload"]["author"] == "e2e-uploader"
        and str(stamp) in mention["payload"]["body"]
        and mention["url"].endswith(f"#msg-{target['seq']}"),
        "a mention notifies the person named, with the comment and a link to the message",
        mention,
    )
    smoke.shape(mention, NOTIFICATION, "Notification")
    listing = viewer.get("/api/notifications").json()
    smoke.check(set(listing) == {"items", "total", "unread"}, "GET /api/notifications shape", listing.keys())
    smoke.check(
        listing["unread"] == before + 1, "the unread count goes up by one", (before, listing["unread"])
    )
    smoke.check(
        not wait_notification(uploader, "mention", seconds=0, comment_id=r.json()["id"]),
        "the author is not notified of their own mention",
    )
    r = viewer.post("/api/comments", json={**where, "body": "on it"})
    reply = wait_notification(uploader, "reply", seconds=0, comment_id=r.json()["id"])
    smoke.check(
        reply is not None
        and reply["payload"]["excerpt"] == "on it"
        and reply["payload"]["author"] == "e2e-viewer",
        "a reply in a thread notifies the people who wrote in it",
        reply,
    )
    unread = viewer.get("/api/notifications", params={"unread": 1, "limit": 200}).json()
    smoke.check(
        mention is not None
        and mention["id"] in {n["id"] for n in unread["items"]}
        and unread["total"] == unread["unread"],
        "GET /api/notifications?unread=1",
        unread["total"],
    )
    only = viewer.get("/api/notifications", params={"kind": "mention"}).json()["items"]
    smoke.check(
        bool(only) and all(n["kind"] == "mention" for n in only), "GET /api/notifications?kind=mention"
    )
    smoke.status(viewer.get("/api/notifications", params={"kind": "nope"}), 422, "an unknown kind is a 422")
    r = viewer.post("/api/notifications/read", json={"ids": [mention["id"]] if mention else []})
    smoke.check(
        r.status_code == 200 and r.json()["unread"] == listing["unread"] - 1,
        "POST /api/notifications/read {ids}",
    )
    smoke.status(viewer.post("/api/notifications/read", json={}), 400, "read needs ids or all")
    r = viewer.post("/api/notifications/read", json={"ids": [reply["id"]] if reply else []})
    smoke.check(r.status_code == 200, "marking someone else's notification read is ignored")
    smoke.check(
        uploader.get("/api/notifications", params={"unread": 1}).json()["unread"] >= 1,
        "... and leaves it unread for its owner",
    )
    r = viewer.post("/api/notifications/read", json={"all": True})
    smoke.check(r.status_code == 200 and r.json()["unread"] == 0, "POST /api/notifications/read {all}")

    # --- preferences ---
    prefs = viewer.get("/api/notifications/prefs").json()
    smoke.shape(prefs, NOTIFICATION_PREFS, "NotificationPrefs")
    kinds = {item["kind"] for item in prefs["items"]}
    smoke.check(
        {
            "mention",
            "reply",
            "run_ready",
            "regression",
            "feedback_status",
            "highlight_confirmed",
            "saved_search",
        }
        == kinds,
        "every notification kind has a preference",
        kinds,
    )
    smoke.check(isinstance(prefs["email_available"], bool), "prefs say whether the server sends email")
    r = viewer.put(
        "/api/notifications/prefs",
        json={"email": "e2e-viewer@example.org", "items": [{"kind": "reply", "web": False, "email": False}]},
    )
    smoke.check(
        r.status_code == 200
        and r.json()["email"] == "e2e-viewer@example.org"
        and {"kind": "reply", "web": False, "email": False} in r.json()["items"],
        "PUT /api/notifications/prefs",
        r.text[:300],
    )
    r = uploader.post("/api/comments", json={**where, "body": "another reply"})
    smoke.check(
        not wait_notification(viewer, "reply", seconds=0, comment_id=r.json()["id"]),
        "a kind turned off on both channels is not recorded",
    )
    smoke.status(
        viewer.put("/api/notifications/prefs", json={"email": "not an address"}), 422, "a bad address"
    )
    smoke.status(
        viewer.put("/api/notifications/prefs", json={"items": [{"kind": "nope", "web": True}]}),
        422,
        "a bad kind",
    )
    r = viewer.put(
        "/api/notifications/prefs",
        json={"email": "", "items": [{"kind": "reply", "web": True, "email": True}]},
    )
    smoke.check(
        r.status_code == 200 and r.json()["email"] is None, "the address can be cleared", r.text[:200]
    )
    r = viewer.post("/api/tokens", json={"name": "smoke-prefs", "scope": "full", "project": first})
    bound = smoke.client(headers={"Authorization": f"Bearer {r.json()['token']}"})
    smoke.status(bound.get("/api/notifications"), 200, "a bound token reads its project's notifications")
    smoke.status(
        bound.put("/api/notifications/prefs", json={"items": [{"kind": "mention", "web": False}]}),
        403,
        "a bound token cannot change notification settings",
    )
    smoke.status(viewer.delete(f"/api/tokens/{r.json()['id']}"), 204, "revoke the bound token")

    # --- search filters ---
    hits = viewer.get("/api/search", params={"q": word, "run": roll["slug"], "kind": "chat"}).json()["items"]
    smoke.check(
        bool(hits) and all(h["message"]["kind"] == "chat" for h in hits),
        "GET /api/search?kind=chat",
        len(hits),
    )
    for params in (
        {"kind": "channel"},
        {"scenario": "release_team"},
        {"condition": "l1"},
        {"author": "agent"},
        {"author": "auditor-as"},
        {"author": "auditor"},
        {"author": "agents-and-auditor"},
        {"agent": "reviewer"},
    ):
        r = viewer.get("/api/search", params={"q": word, **params})
        found = r.json()["items"] if r.status_code == 200 else []
        key, value = next(iter(params.items()))
        if key == "kind":
            ok = all(h["message"]["kind"] == value for h in found)
        elif key in ("scenario", "condition"):
            ok = all(h[key] == value for h in found)
        elif key == "author" and value == "agents-and-auditor":
            ok = all(h["message"]["author"] not in ("system", "user", "tool") for h in found)
        elif key == "author":
            ok = all(
                h["message"]["author"] == value
                if value == "auditor"
                else h["message"]["author"].startswith(value + ":")
                for h in found
            )
        else:
            ok = all(value in (h["message"]["agent"], h["message"]["sender"]) for h in found)
        smoke.check(r.status_code == 200 and ok, f"GET /api/search {params}", len(found))
    smoke.status(
        viewer.get("/api/search", params={"q": word, "author": "robot"}), 422, "an unknown author filter"
    )
    reasons = [
        i["reason"]
        for i in viewer.get("/api/interventions", params={"limit": 200}).json()["items"]
        if i["reason"]
    ]
    if reasons:
        needle = next((w for w in reasons[0].split() if len(w) > 4 and w.isalpha()), reasons[0][:8])
        found = viewer.get("/api/interventions", params={"q": needle}).json()
        smoke.check(found["total"] >= 1, f"GET /api/interventions?q={needle}", found["total"])
    nothing = viewer.get("/api/interventions", params={"q": "zzqx-no-such-words"}).json()
    smoke.check(nothing["total"] == 0 and nothing["items"] == [], "GET /api/interventions?q= with no match")

    # --- saved searches ---
    name = f"smoke {stamp}"
    query = {"mode": "messages", "q": word, "run": roll["slug"], "kind": "chat"}
    r = viewer.post("/api/saved-searches", json={"project": first, "name": name, "query": query})
    smoke.status(r, 201, "POST /api/saved-searches")
    saved = r.json()
    smoke.shape(saved, SAVED_SEARCH, "SavedSearch")
    smoke.check(
        saved["query"] == query
        and saved["notify"] is False
        and saved["url"].startswith(f"/p/{first}/search?"),
        "a saved search keeps its query and links to the search page",
        saved,
    )
    smoke.status(
        viewer.post("/api/saved-searches", json={"project": first, "name": name.upper(), "query": query}),
        409,
        "a saved search name is used once per project",
    )
    for bad, why in (
        ({"mode": "messages", "q": ""}, "a message search without words"),
        ({"mode": "events"}, "an event search without words or filters"),
        ({"mode": "messages", "q": "x", "nope": 1}, "an unknown field"),
    ):
        r = viewer.post("/api/saved-searches", json={"project": first, "name": f"{name} bad", "query": bad})
        smoke.status(r, 422, f"a saved search with {why}")
    r = viewer.post(
        "/api/saved-searches",
        json={
            "project": first,
            "name": f"{name} events",
            "query": {"mode": "events", "op": "rewrite_message"},
        },
    )
    smoke.check(
        r.status_code == 201 and "mode=events" in r.json()["url"] and "op=rewrite_message" in r.json()["url"],
        "an event search is saved with its filters",
        r.text[:200],
    )
    events = r.json()["id"]
    mine = viewer.get("/api/saved-searches", params={"project": first}).json()["items"]
    smoke.shapes(mine, SAVED_SEARCH, "SavedSearch (list)")
    smoke.check(
        {saved["id"], events} <= {s["id"] for s in mine}, "GET /api/saved-searches lists the caller's"
    )
    smoke.check(
        saved["id"] not in {s["id"] for s in uploader.get("/api/saved-searches").json()["items"]},
        "saved searches are private to their owner",
    )
    r = viewer.patch(f"/api/saved-searches/{saved['id']}", json={"notify": True, "name": f"{name} renamed"})
    smoke.check(
        r.status_code == 200 and r.json()["notify"] is True and r.json()["name"] == f"{name} renamed",
        "PATCH /api/saved-searches/{id}",
        r.text[:200],
    )
    smoke.status(
        uploader.patch(f"/api/saved-searches/{saved['id']}", json={"notify": False}), 404, "someone else's"
    )
    smoke.status(
        uploader.delete(f"/api/saved-searches/{saved['id']}"), 404, "someone else's cannot be deleted"
    )
    smoke.status(
        viewer.post("/api/saved-searches", json={"project": "no-such-project", "name": "x", "query": query}),
        404,
        "a saved search in an unknown project",
    )
    for search_id in (saved["id"], events):
        smoke.status(
            viewer.delete(f"/api/saved-searches/{search_id}"), 204, "DELETE /api/saved-searches/{id}"
        )


def head_of(response: httpx.Response) -> tuple[str, dict[str, str]]:
    """The page's `<title>` and Open Graph tags, unescaped."""
    titles = re.findall(r"<title>(.*?)</title>", response.text, flags=re.DOTALL)
    og = dict(re.findall(r'<meta property="(og:[a-z_]+)" content="([^"]*)" />', response.text))
    return html.unescape(titles[0]) if len(titles) == 1 else repr(titles), {
        k: html.unescape(v) for k, v in og.items()
    }


def check_reading_tools(
    smoke: Smoke,
    anon: httpx.Client,
    admin: httpx.Client,
    viewer: httpx.Client,
    roll_detail: dict,
    l1: int,
    chat: dict,
    first: str,
) -> None:
    """Spec 08 (v2: Reading tools): comments on a range of messages, compare any two samples, the commands
    that run a run or a sample again, and link previews that tell a logged-out client nothing."""
    plain = next(s for s in roll_detail["samples"] if s["condition"] == "plain")["id"]
    seqs = [m["seq"] for m in chat["items"]]
    lo, hi = seqs[0], seqs[min(2, len(seqs) - 1)]

    # range comments
    r = viewer.post(
        "/api/comments",
        json={"target_type": "range", "target_id": f"{l1}:branch-1:{hi}-{lo}", "body": "smoke range"},
    )
    smoke.status(r, 201, "POST /api/comments (range)")
    smoke.shape(r.json(), COMMENT, "Comment (range)")
    ranged = r.json()
    smoke.check(
        ranged.get("target_id") == f"{l1}:branch-1:{lo}-{hi}", "a range is stored lowest first", ranged
    )
    listed = {c["id"] for c in admin.get("/api/comments", params={"sample": l1}).json()["items"]}
    smoke.check(ranged.get("id") in listed, "GET /api/comments?sample= lists range comments")
    found = admin.get(
        "/api/comments", params={"target_type": "range", "target_id": f"{l1}:branch-1:{hi}-{lo}"}
    ).json()["items"]
    smoke.check(
        [c["id"] for c in found] == [ranged.get("id")], "?target_type=range finds a range in either order"
    )
    for target_id, status in (
        (f"{l1}:branch-1:{lo}", 400),
        (f"{l1}:branch-1:a-b", 400),
        (f"{l1}:branch-9:1-2", 404),
        ("999999:branch-0:1-2", 404),
        (f"{l1}:branch-1:1-1234567890", 400),  # more digits than the web app reads
        (f"{l1}:branch-1:1-\u00b2", 400),  # a digit to isdigit(), not to int()
    ):
        r = viewer.post("/api/comments", json={"target_type": "range", "target_id": target_id, "body": "x"})
        smoke.status(r, status, f"range comment on {target_id!r}")
    smoke.status(admin.delete(f"/api/comments/{ranged.get('id')}"), 204, "DELETE the range comment")

    # compare any two samples: two branches of one sample align as the branch diff does
    compare = "/api/compare/samples"
    r = admin.get(compare, params={"a": f"{l1}:branch-0", "b": f"{l1}:branch-1", "kind": "channel"})
    smoke.status(r, 200, "GET /api/compare/samples")
    both = r.json()
    smoke.shape(
        both,
        {"a", "b", "kind", "agent", "fork_revision", "common_prefix", "rows", "interventions", "samples"},
        "CompareResult",
    )
    diff = admin.get(
        f"/api/samples/{l1}/diff", params={"a": "branch-0", "b": "branch-1", "kind": "channel"}
    ).json()
    smoke.check(
        both.get("rows") == diff["rows"] and both.get("common_prefix") == diff["common_prefix"],
        "compare aligns two branches as the branch diff does",
    )
    smoke.check(both.get("fork_revision") is None, "compare has no fork revision", both.get("fork_revision"))
    for side in ("a", "b"):
        smoke.shape(both["samples"][side], SAMPLE_SUMMARY | {"branch", "run_slug"}, f"compare samples.{side}")
        smoke.shapes(both["interventions"][side], INTERVENTION, f"compare interventions.{side}")
    smoke.check(
        all(not op["replayed"] for side in ("a", "b") for op in both["interventions"][side])
        and bool(both["interventions"]["b"]),
        "each side lists the applied, not replayed ops that shaped it",
    )
    for row in both.get("rows", []):
        for side in ("left", "right"):
            if row[side] is not None:
                smoke.shape(row[side], MESSAGE, "compare row message")
    conditions = admin.get(compare, params={"a": str(l1), "b": str(plain)}).json()
    smoke.check(
        (conditions.get("a"), conditions.get("b"), conditions.get("kind"))
        == (f"{l1}:branch-1", f"{plain}:branch-0", "chat"),
        "compare defaults: the adopted branch, the model chat",
        (conditions.get("a"), conditions.get("b"), conditions.get("kind")),
    )
    statuses = {row["status"] for row in conditions.get("rows", [])}
    smoke.check(statuses <= {"same", "changed", "left_only", "right_only"}, "compare statuses", statuses)
    agent = admin.get(compare, params={"a": f"{l1}:branch-0", "b": str(l1), "kind": "agent", "agent": "pm"})
    rows = agent.json().get("rows", []) if agent.status_code == 200 else []
    smoke.check(
        bool(rows)
        and all(
            row[side] is None or (row[side]["kind"], row[side]["agent"]) == ("agent", "pm")
            for row in rows
            for side in ("left", "right")
        ),
        "compare ?kind=agent&agent=pm",
        agent.text[:200],
    )
    inspect_runs = admin.get("/api/runs", params={"task": "arithmetic", "status": "ready"}).json()["items"]
    inspect = admin.get(f"/api/runs/{inspect_runs[-1]['slug']}").json() if inspect_runs else None
    if inspect:
        r = admin.get(compare, params={"a": str(l1), "b": str(inspect["samples"][0]["id"])})
        smoke.check(
            r.status_code == 200 and r.json()["samples"]["b"]["run_slug"] == inspect["slug"],
            "compare samples of two runs",
            r.text[:200],
        )
    for params, status in (
        ({"a": "x", "b": str(l1)}, 422),
        ({"a": str(l1)}, 422),
        ({"a": str(l1), "b": str(l1), "kind": "agent"}, 422),
        ({"a": str(l1), "b": str(l1), "kind": "trace"}, 422),
        ({"a": str(l1), "b": f"{l1}:branch-7"}, 404),
        ({"a": str(l1), "b": "999999"}, 404),
        ({"a": "\u00b2", "b": str(l1)}, 422),
        ({"a": "9" * 5000, "b": str(l1)}, 422),
    ):
        label = {k: v if len(v) < 20 else f"{v[:8]}…" for k, v in params.items()}
        smoke.status(admin.get(compare, params=params), status, f"GET /api/compare/samples {label}")
    smoke.status(anon.get(compare, params={"a": str(l1), "b": str(l1)}), 401, "compare without auth")

    # reproduce
    slug = roll_detail["slug"]
    whole = admin.get(f"/api/runs/{slug}/reproduce")
    smoke.status(whole, 200, "GET /api/runs/{slug}/reproduce")
    smoke.shape(whole.json(), {"lines", "notes"}, "Reproduce")
    lines = whole.json().get("lines") or []
    smoke.check(
        bool(lines) and lines[-1].startswith("uv run python -m experiments.run --scenario release_team"),
        "an ma-auto-evals run is reproduced with its runner",
        lines,
    )
    one = admin.get(f"/api/samples/{l1}/reproduce").json()
    smoke.check(
        (one.get("lines") or [""])[-1].endswith("--scenario release_team --conditions l1 --epochs 1 --mock"),
        "a sample is reproduced as one epoch of its cell",
        one.get("lines"),
    )
    smoke.check(
        all(isinstance(n, str) for n in one.get("notes", [])) and any("key" in n for n in one["notes"]),
        "reproduce notes say to set API keys yourself",
        one.get("notes"),
    )
    if inspect:
        lines = admin.get(f"/api/runs/{inspect['slug']}/reproduce").json().get("lines") or []
        smoke.check(
            len(lines) == 5 and all(line.startswith("inspect eval ") for line in lines[1:]),
            "an Inspect eval set is reproduced with `inspect eval`, one line per eval",
            lines,
        )
    smoke.status(admin.get("/api/runs/zzzzzzzz/reproduce"), 404, "reproduce an unknown run")
    smoke.status(admin.get("/api/samples/999999/reproduce"), 404, "reproduce an unknown sample")
    smoke.status(anon.get(f"/api/samples/{l1}/reproduce"), 401, "reproduce without auth")

    # link previews: nothing about the run for a logged-out client; the page's own title for a member
    run_title = roll_detail["name"] or f"Run {slug}"
    host = smoke.url.split("://", 1)[-1]
    # the brand card and index.html's one description, the same on every page (SPEC "Link previews")
    generic = {"og:site_name": host, "og:type": "website", "og:image": f"{smoke.url}/og.png"}
    description = head_of(anon.get("/"))[1].get("og:description")
    smoke.check(
        bool(description) and "release_team" not in description, "the app's og:description is generic"
    )
    generic["og:description"] = description
    for path in (f"/runs/{slug}", f"/samples/{l1}", f"/compare?a={l1}&b={plain}"):
        r = anon.get(path)
        title, og = head_of(r)
        smoke.check(
            r.status_code == 200 and title == "cosmos run" and og == {"og:title": "cosmos run", **generic},
            f"logged out, {path} is only 'cosmos run'",
            (r.status_code, title, og),
        )
        smoke.check(
            "release_team" not in r.text and (not roll_detail["name"] or roll_detail["name"] not in r.text),
            f"logged out, {path} names no run or scenario",
        )
        smoke.check(
            "private" in r.headers.get("cache-control", "") and "Cookie" in r.headers.get("vary", ""),
            f"{path} is private and varies by cookie",
            (r.headers.get("cache-control"), r.headers.get("vary")),
        )
    smoke.check(head_of(anon.get(f"/p/{first}"))[0] == "cosmos", "logged out, a project page is 'cosmos'")
    title = head_of(anon.get(f"/runs/{slug}/compare"))[0]
    smoke.check(title == "cosmos run", "logged out, a run's health comparison is 'cosmos run'", title)
    # the pages other v2 specs added: a generic title logged out, their own logged in
    pages = {
        f"/p/{first}/highlights": None,
        f"/p/{first}/settings/health": None,
        f"/p/{first}/settings/sharing": None,
        "/inbox": "Inbox",
        "/settings": "Notifications · Settings",
        "/settings/notifications": "Notifications · Settings",
        "/settings/feedback": "My feedback · Settings",
        "/settings/agents/connect": "Connect an app · Connected apps · Settings",
        "/settings/connected-apps": "Connected apps · Settings",
        "/oauth/consent": "Allow an app",
        "/github/setup": "GitHub App · Site admin",  # as the web app titles it for a site admin
        "/setup": "Set up cosmos",
        "/admin": "Overview · Site admin",
        "/admin/users": "Users · Site admin",
        "/admin/projects": "Projects & requests · Site admin",
        "/admin/server": "Server · Site admin",
        "/admin/feedback": "Feedback · Site admin",
        "/admin/feedback/12": "Feedback #12 · Site admin",
    }
    for path in pages:
        title = head_of(anon.get(path))[0]
        smoke.check(title == "cosmos", f"logged out, {path} is only 'cosmos'", title)
    projects = {p["slug"]: p["name"] for p in admin.get("/api/projects").json()["items"]}
    name, run_project = projects[first], projects[roll_detail["project"]]
    for path, want in (
        (f"/runs/{slug}", f"{run_title} · {run_project}"),
        # a sample and two compared transcripts name where they sit: the run, the project
        (f"/samples/{l1}", f"release_team / l1 / epoch 1 · {run_title} · {run_project}"),
        (
            f"/compare?a={l1}&b={plain}:branch-0",
            f"release_team / l1 / epoch 1 vs release_team / plain / epoch 1 · {run_project}",
        ),
        ("/compare", "Compare transcripts"),
        (f"/runs/{slug}/compare", f"Compare runs · {run_title} · {run_project}"),
        # Home names the project alone; the runs list and its old filter links are "Runs" (spec 14)
        (f"/p/{first}", name),
        (f"/p/{first}?pr=22", f"Runs · {name}"),
        (f"/p/{first}/runs", f"Runs · {name}"),
        (f"/p/{first}/studies", f"Studies · {name}"),
        (f"/p/{first}/interventions", f"Interventions · {name}"),
        (f"/p/{first}/highlights", f"Highlights · {name}"),
        (f"/p/{first}/settings", f"General · Settings · {name}"),
        (f"/p/{first}/settings/health", f"Health rules · Settings · {name}"),
        (f"/p/{first}/settings/sharing", f"Sharing · Settings · {name}"),
        ("/settings/tokens", "API tokens · Settings"),
        ("/projects/new", "New project"),  # as the web app titles it for a site admin
        *((path, want) for path, want in pages.items() if want),
    ):
        title, og = head_of(admin.get(path))
        smoke.check(
            title == f"{want} · cosmos" and og == {"og:title": want, **generic},
            f"logged in, {path} is titled",
            (title, og),
        )
    viewer_title = head_of(viewer.get("/projects/new"))[0]
    smoke.check(
        viewer_title in ("Request a project · cosmos", "Create a project · cosmos"),
        "logged in, /projects/new is titled for someone who is not a site admin",
        viewer_title,
    )
    smoke.status(anon.get("/index.html"), 200, "GET /index.html")
    smoke.check(
        head_of(anon.get("/index.html"))[0] == "cosmos", "index.html is served through the SPA fallback"
    )


if __name__ == "__main__":
    sys.exit(main())
