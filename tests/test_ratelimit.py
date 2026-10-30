"""The in-process token bucket behind COSMOS_RATE_LIMIT_PER_MINUTE and the OAuth registration limit."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from cosmos.ratelimit import RateLimited, RateLimiter


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_bursts_up_to_the_limit_then_refills() -> None:
    clock = Clock()
    limiter = RateLimiter(3, 60, clock)
    for _ in range(3):
        limiter.hit("alice")
    with pytest.raises(RateLimited) as caught:
        limiter.hit("alice")
    assert caught.value.retry_after == 20  # one call every 20 s
    limiter.hit("bob")  # each key has its own bucket
    clock.now += 20
    limiter.hit("alice")
    with pytest.raises(RateLimited):
        limiter.hit("alice")
    clock.now += 3600
    for _ in range(3):  # a long pause refills to the limit, not beyond
        limiter.hit("alice")
    with pytest.raises(RateLimited):
        limiter.hit("alice")


def test_zero_means_no_limit() -> None:
    limiter = RateLimiter(0, 60)
    for _ in range(10_000):
        limiter.hit("alice")


def test_full_buckets_are_forgotten() -> None:
    clock = Clock()
    limiter = RateLimiter(5, 60, clock)
    for key in range(10_001):
        limiter.hit(key)
    clock.now += 60
    limiter.hit("late")
    assert len(limiter._buckets) == 1


def test_api_requests_count_but_uploads_do_not(settings, make_app, make_user, make_token, bearer) -> None:
    app = make_app(settings.model_copy(update={"rate_limit_per_minute": 2}))
    client = TestClient(app)
    headers = bearer(make_token(make_user("rita")))
    assert client.get("/api/runs", headers=headers).status_code == 200
    assert client.get("/api/runs", headers=headers).status_code == 200
    limited = client.get("/api/runs", headers=headers)
    assert limited.status_code == 429 and limited.headers["retry-after"] == "30"
    assert "at most 2 a minute" in limited.json()["detail"]
    # uploads are not counted (one request per file; the project quota bounds them)
    assert client.post("/api/uploads", json={}, headers=headers).status_code == 422
    other = bearer(make_token(make_user("sam")))
    assert client.get("/api/runs", headers=other).status_code == 200
