"""Request body limits (`cosmos.api.body_limit`): an oversized body is refused with 413 before a route reads
or parses it, by its Content-Length or by counting what is streamed; a blob's PUT is bounded by its handler."""

from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from cosmos.api import uploads
from cosmos.api.body_limit import MB, BodyLimit, route_limit


def test_route_limits():
    assert route_limit("POST", "/api/comments", 2 * MB) == 2 * MB
    assert route_limit("POST", "/api/uploads", 2 * MB) == 32 * MB
    assert route_limit("POST", "/api/runs/abc/annotations", 2 * MB) == 16 * MB
    assert route_limit("POST", "/api/feedback", 2 * MB) == 8 * MB
    assert route_limit("PUT", "/api/uploads/abc/blobs/" + "0" * 64, 2 * MB) is None
    assert route_limit("POST", "/oauth/register", 2 * MB) is None
    # a live run's events bound their own body (4 MB, with the error the sender reads); its samples get 16 MB
    assert route_limit("POST", "/api/live-runs/abc/events", 2 * MB) is None
    assert route_limit("POST", "/api/live-runs/abc/samples", 2 * MB) == 16 * MB
    assert route_limit("POST", "/api/live-runs/abc/end", 2 * MB) == 2 * MB
    # Only the PUT of a blob is left to its handler; a larger default raises every route.
    assert route_limit("POST", "/api/uploads/abc/blobs/" + "0" * 64, 2 * MB) == 2 * MB
    assert route_limit("POST", "/api/uploads", 64 * MB) == 64 * MB


def _run(headers: list[tuple[bytes, bytes]], chunks: list[bytes]) -> tuple[int, int]:
    """Drive `app` with a POST whose body arrives in `chunks`; (status, chunks the app was given)."""
    given = 0
    status: list[int] = []

    async def receive() -> dict:
        nonlocal given
        if given < len(chunks):
            given += 1
            return {"type": "http.request", "body": chunks[given - 1], "more_body": given < len(chunks)}
        return {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        if message["type"] == "http.response.start":
            status.append(message["status"])

    async def reader(scope: dict, receive: Any, send: Any) -> None:  # reads the whole body, like a JSON route
        while (await receive()).get("more_body"):
            pass
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    scope = {"type": "http", "method": "POST", "path": "/api/comments", "headers": headers}
    asyncio.run(BodyLimit(reader, default_bytes=1024)(scope, receive, send))
    return status[0], given


def test_declared_length_is_refused_unread():
    status, given = _run([(b"content-length", b"999999")], [b"x" * 1024] * 1000)
    assert (status, given) == (413, 0)


def test_streamed_body_is_cut_off_at_the_limit():
    status, given = _run([(b"transfer-encoding", b"chunked")], [b"x" * 300] * 1000)
    assert status == 413
    assert given == 4  # 1200 bytes: one chunk past the limit, not the 300 KB that was on its way


def test_small_body_passes():
    assert _run([], [b"x" * 300, b"x" * 300]) == (200, 2)


def test_unauthenticated_oversized_json_is_refused(client: TestClient):
    anonymous = TestClient(client.app)
    body = b'{"manifest": {"x": "' + b"a" * (33 * MB) + b'"}, "files": []}'
    response = anonymous.post("/api/uploads", content=body, headers={"Content-Type": "application/json"})
    assert response.status_code == 413
    # refused on its Content-Length, before any route: with the security headers all the same
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" in response.headers
    response = anonymous.post(
        "/api/comments",
        content=iter([b"{", b" " * (3 * MB), b"}"]),
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413, response.text


def test_manifest_is_bounded(uploader_client: TestClient):
    data = b"{}"
    entry = {"path": "results.json", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
    manifest = {"notes": "a" * (uploads.MAX_MANIFEST_BYTES + 1)}
    response = uploader_client.post("/api/uploads", json={"manifest": manifest, "files": [entry]})
    assert response.status_code == 413
    assert "manifest" in response.json()["detail"]


@pytest.mark.parametrize("size", [3 * MB])
def test_a_blob_larger_than_the_default_limit_uploads(uploader_client: TestClient, size: int):
    data = json.dumps({"results": [], "pad": "a" * size}).encode()
    sha = hashlib.sha256(data).hexdigest()
    created = uploader_client.post(
        "/api/uploads", json={"files": [{"path": "results.json", "sha256": sha, "size": len(data)}]}
    )
    assert created.status_code == 201, created.text
    slug = created.json()["run_slug"]
    assert uploader_client.put(f"/api/uploads/{slug}/blobs/{sha}", content=data).status_code == 204
