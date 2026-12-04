# Compatibility

What cosmos reads, and which releases of the tools that write it are checked. This page is the one place
that says so; the release notes say when it changes.

## Python

The CLI (`cosmos-evals`) and the server (`cosmos-evals[server]`) run on Python 3.11, 3.12 and 3.13. CI runs
the whole test suite on each of the three.

## Inspect (`inspect_ai`)

The server reads Inspect logs (`.eval` and `.json`) with `inspect_ai` itself, so its version matters:

| | |
|---|---|
| Required by `cosmos-evals[server]` | `inspect_ai >=0.3.291, <0.4` |
| Locked and tested (`uv.lock`, CI) | 0.3.294 |
| Checked weekly | the latest release (the `Compat` workflow) |

Logs written by older Inspect releases are read too: the test fixtures include logs from 0.3.263 and 0.3.286.
A log from a newer `inspect_ai` than the server's may hold event types the server's `inspect_ai` does not know;
upgrade the server's `inspect_ai` within the range above.

The range is open within 0.3 on purpose, so the server can be installed next to the `inspect_ai` you already
use. Inspect changes its log format between 0.3 releases now and then; the weekly `Compat` workflow parses
the fixtures and a freshly written log with the latest `inspect_ai` and opens an issue (label `compat`) when
that fails. If you hit a release that does not parse, pin the one the lockfile has and open an issue. Installing
the server in its own environment (`uv tool install 'cosmos-evals[server]'`, or the Docker image) avoids the
question altogether.

The CLI does not import `inspect_ai`: it reads only what it needs from a log's header, with the standard
library, and works whatever Inspect wrote the log.

## Frameworks

| Framework | Formats read | Checked against |
|---|---|---|
| Plain Inspect (any solver, `react()` agents and handoffs) | every log `inspect_ai` reads | fixtures from 0.3.263 and 0.3.286 |
| [inspect_swarm](https://pypi.org/project/inspect-swarm/) | format version 1 as written by 0.2, 0.3 and 0.4 | real logs from 0.2.1, 0.3.0 and 0.4.4; the latest weekly |
| Orbit and orbit_audit (ma-auto-evals) | the run folders and records ma-auto-evals writes | its mock runs (`tests/fixtures/mockrun`, `rollback`, `schedule`) |

A record an adapter does not know (a new event kind, a store key, a format version other than the one it
reads) becomes a warning on the run page; the rest of the run still parses.
