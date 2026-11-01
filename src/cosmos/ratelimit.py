"""In-process rate limits: a token bucket per key (a user, a client IP).

Each server process keeps its own buckets, so with `cosmos serve --workers N` a key gets up to N times the
limit; that is enough to stop a runaway agent loop, which is what these limits are for.
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Callable, Hashable


class RateLimited(Exception):
    """Over the limit; `retry_after` is the number of seconds until the next call is allowed."""

    def __init__(self, retry_after: int) -> None:
        super().__init__(f"rate limit reached; try again in {retry_after} s")
        self.retry_after = retry_after


class RateLimiter:
    """At most `limit` calls per `period` seconds for each key, with bursts up to `limit`.

    `limit` 0 means no limit. Buckets refill continuously; full buckets are forgotten, so memory stays
    proportional to the keys seen within one period.
    """

    def __init__(self, limit: int, period: float, clock: Callable[[], float] = time.monotonic) -> None:
        self.limit = limit
        self.period = period
        self._clock = clock
        self._buckets: dict[Hashable, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: Hashable) -> None:
        """Count one call for `key`; raises RateLimited when its bucket is empty."""
        if self.limit <= 0:
            return
        rate = self.limit / self.period
        with self._lock:
            now = self._clock()
            tokens, last = self._buckets.get(key, (float(self.limit), now))
            tokens = min(float(self.limit), tokens + (now - last) * rate)
            if tokens < 1:
                self._buckets[key] = (tokens, now)
                raise RateLimited(max(1, math.ceil((1 - tokens) / rate)))
            self._buckets[key] = (tokens - 1, now)
            if len(self._buckets) > 10_000:
                self._forget_full(now, rate)

    def _forget_full(self, now: float, rate: float) -> None:
        full = [
            k for k, (tokens, last) in self._buckets.items() if tokens + (now - last) * rate >= self.limit
        ]
        for key in full:
            del self._buckets[key]
