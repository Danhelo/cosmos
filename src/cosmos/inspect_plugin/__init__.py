"""The Inspect hook that streams a running eval to cosmos (docs/specs/21-live-runs.md §2).

Registered under the `inspect_ai` entry point group, so Inspect imports this module in every process that runs
an eval. It is off unless switched on (spec 20, rule R16): `enabled()` is true only with `COSMOS_STREAM=1`, a
server URL and a token (found as the CLI finds them: `COSMOS_URL` and `COSMOS_TOKEN`, else `cosmos login`'s
config), or in a process that joins a live run another one opened (`COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY`).
With neither, this module imports nothing else (`os` and Inspect's hooks API, which Inspect has loaded
already) and sends nothing. The work happens in `cosmos.inspect_plugin.live`, imported on first use.

Every hook body is wrapped there: whatever happens to the stream, the eval is never blocked and never raises.
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any

from inspect_ai.hooks import Hooks, hooks

if TYPE_CHECKING:
    from cosmos.inspect_plugin.live import Live

STREAM = "COSMOS_STREAM"
LIVE_RUN = "COSMOS_LIVE_RUN"
RUN_KEY = "COSMOS_RUN_KEY"


def switched_on() -> bool:
    """Whether this process was asked to stream or to join a live run (environment only, nothing read)."""
    environ = os.environ
    return environ.get(STREAM, "").strip() == "1" or bool(environ.get(LIVE_RUN) and environ.get(RUN_KEY))


def _live() -> Live:
    from cosmos.inspect_plugin.live import LIVE

    return LIVE


@hooks(name="cosmos_live", description="Streams a running eval to cosmos (on with COSMOS_STREAM=1).")
class CosmosLive(Hooks):
    """Inspect's hooks, each handed to the process's one `Live` (when switched on)."""

    def enabled(self) -> bool:
        return switched_on() and _live().enabled()

    def needs_full_sample(self) -> bool:
        return False  # `on_sample_end` reads only whether the sample failed (Inspect 0.3.286 asks)

    async def on_eval_set_start(self, data: Any) -> None:
        await _live().on_eval_set_start(data)

    async def on_eval_set_end(self, data: Any) -> None:
        await _live().on_eval_set_end(data)

    async def on_run_start(self, data: Any) -> None:
        await _live().on_run_start(data)

    async def on_task_start(self, data: Any) -> None:
        await _live().on_task_start(data)

    async def on_sample_start(self, data: Any) -> None:
        await _live().on_sample_start(data)

    async def on_sample_attempt_start(self, data: Any) -> None:
        await _live().on_sample_attempt_start(data)

    async def on_sample_event(self, data: Any) -> None:
        await _live().on_sample_event(data)

    async def on_sample_end(self, data: Any) -> None:
        await _live().on_sample_end(data)

    async def on_task_end(self, data: Any) -> None:
        await _live().on_task_end(data)

    async def on_run_end(self, data: Any) -> None:
        await _live().on_run_end(data)
