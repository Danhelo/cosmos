"""Reports: the shelf, frames, write-ups and pages of runs and studies (docs/specs/16-reports.md).

`resolve_block`, `block_label` and `place_blocks` (`reports.threads`) are offered here for spec 15's threads,
imported when first asked for, so importing a part of this package never imports the comments API."""

from typing import Any

_THREADS = ("resolve_block", "block_label", "place_blocks")


def __getattr__(name: str) -> Any:
    if name in _THREADS:
        from cosmos.reports import threads

        return getattr(threads, name)
    raise AttributeError(f"module 'cosmos.reports' has no attribute {name!r}")
