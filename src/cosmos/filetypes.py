"""Which files a run may hold: the suffixes cosmos takes (docs/specs/16-reports.md, 4.1).

Shared by the server (`/healthz` says which suffixes it takes) and the CLI. Standard library only.
"""

from __future__ import annotations

UPLOAD_SUFFIXES = (".eval", ".json", ".html")
"""The suffixes this server takes, in the order `/healthz` lists them."""
