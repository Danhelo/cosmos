"""Adapters: framework records on top of a generic Inspect sample.

`cosmos.ingest.parse` turns any Inspect sample into a `ParsedSample` with one ``branch-0`` holding its
chat. Each adapter recognises one framework's records and adds its views to that sample: ``orbit`` the
roster and channel posts, ``orbit_audit`` the auditor's branches, interventions and turns,
``inspect_swarm`` the swarm's members, budget and metrics, ``agents`` (any agent spans) a roster and
each agent's own conversation where the others left them empty, and ``l2`` the variant an L2 experiment ran.

`detect` is cheap (metadata, store keys, event sources). Several adapters can apply to one sample; they
run in `ADAPTERS` order, and a later one may replace what an earlier one built (orbit_audit rebuilds
Orbit's ``branch-0`` as a branch tree). An exception inside an adapter becomes a warning naming it, and
the sample keeps what the other adapters produced.
"""

from __future__ import annotations

from typing import Protocol

from inspect_ai.log import EvalLog, EvalSample

from cosmos.ingest.adapters.agents import AgentsAdapter
from cosmos.ingest.adapters.inspect_swarm import InspectSwarmAdapter
from cosmos.ingest.adapters.l2 import L2Adapter
from cosmos.ingest.adapters.orbit import OrbitAdapter
from cosmos.ingest.adapters.orbit_audit import OrbitAuditAdapter
from cosmos.ingest.context import SampleContext
from cosmos.ingest.output import ParsedSample


class Adapter(Protocol):
    name: str
    """``orbit_audit``, ``orbit``, ...: shown on the sample and counted on the run."""
    version: str
    """The adapter's own version, stored on the sample: bump it when its output changes."""

    def detect(self, log: EvalLog, sample: EvalSample) -> bool: ...

    def apply(self, ctx: SampleContext, out: ParsedSample) -> None:
        """Add this framework's views to ``out``."""
        ...


ADAPTERS: tuple[Adapter, ...] = (
    OrbitAdapter(),
    OrbitAuditAdapter(),
    InspectSwarmAdapter(),
    AgentsAdapter(),
    L2Adapter(),
)
"""Every adapter, in the order they run."""


def apply_adapters(
    ctx: SampleContext, out: ParsedSample, adapters: tuple[Adapter, ...] = ADAPTERS
) -> list[Adapter]:
    """Run each adapter that recognises the sample; returns the ones that applied."""
    applied = []
    for adapter in adapters:
        try:
            if not adapter.detect(ctx.log, ctx.sample):
                continue
            adapter.apply(ctx, out)
        except Exception as error:  # noqa: BLE001 - a framework we misread costs its view, not the sample
            ctx.warn(f"adapter {adapter.name} failed: {type(error).__name__}: {error}")
            continue
        applied.append(adapter)
    return applied
