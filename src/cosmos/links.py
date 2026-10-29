"""Paths of web app pages, as `web/src/lib/links.ts` builds them (prefix `Settings.public_url` for a full URL)."""

from __future__ import annotations

from urllib.parse import quote, urlencode


def run_path(slug: str) -> str:
    return f"/runs/{quote(slug, safe='')}"


def sample_path(sample_id: int, branch: str | None = None) -> str:
    return f"/samples/{sample_id}" + (f"?{urlencode({'branch': branch})}" if branch else "")


def message_path(sample_id: int, branch: str, kind: str, seq: int, agent: str | None = None) -> str:
    """Message #seq in its view of the transcript (`agent`: whose own conversation, for kind `agent`)."""
    query = {"branch": branch, "kind": kind} | ({"agent": agent} if kind == "agent" and agent else {})
    return f"/samples/{sample_id}?{urlencode(query)}#msg-{seq}"


def project_path(slug: str, page: str = "") -> str:
    return f"/p/{quote(slug, safe='')}{page}"
