# cosmos: eval sharing platform design

Agreed with Daniel on 2026-10-21. The living version is the Claude Doc "cosmos: eval sharing platform design";
this file is the copy the code is built against. `docs/SPEC.md` turns it into concrete contracts.

## Summary

cosmos is a small private web app where every ma-auto-evals run is uploaded and browsed by PR, commit and
scenario, replacing the hand-filled "Shared logs" Google Drive folder. It reads the Inspect `.eval` logs and
`results-*.json` files that `experiments.run` already writes, so researchers can open a transcript, see who
wrote each message, walk the auditor's branch tree, diff two branches and audit every intervention, all from
one link.

The first server runs on helos-cloud as its own Coolify project at `cosmos.danhelo.com`. The app itself is a
plain open-source `docker compose` stack so other researchers can host their own copy.

Goals, in order:

1. Make one run, and one moment inside a run, shareable by link.
2. Make the auditor's work readable: branches, rollbacks, authorship and rejected ops.
3. Get uploads to happen automatically, from a laptop or CI, with no manual copying.
4. Keep it simple enough for a small team to run and for outsiders to self-host.

## Decisions

| Topic | Decision |
| --- | --- |
| Audience | The team now; other researchers self-host their own copy later. |
| Login | GitHub OAuth. Access = anyone with access to a configured GitHub repo (for us `wlanderson0/ma-auto-evals`), checked live at login and re-checked hourly, plus an optional explicit login allowlist. |
| Privacy | Everything private. No public share links in v1. |
| Uploads | `cosmos upload` CLI and a CI push, both from day one. CI calls the same CLI. CI never runs live evals and never holds a model key. |
| Retention | Keep everything forever. After 90 days unpinned, non-`main` commits drop derived message rows (re-parsed on open). Pinned runs never pruned. |
| Stack | FastAPI + Postgres 17 + `inspect_ai` log reader; React + Vite + TS; blobs on disk behind an S3-ready interface; `docker compose`. No Redis: Postgres job queue. |
| v1 views | Runs browser, transcript viewer with authorship, branch tree, branch diff, intervention audit, comments and pins. |
| Later | Exposure/spread map, commit compare, expiring share links. |
| Host | helos-cloud: Oracle ARM64, 4 vCPU, 23 GiB RAM, 89 GB free disk, Coolify 4.4.6 + Traefik v3.6. Own Postgres container, no host ports. |
| Repo | `Danhelo/cosmos`, self-contained so it can drop into ma-auto-evals as a `cosmos/` folder (history kept via subtree) if William wants. |
| Drive backfill | Yes: `cosmos import-drive <folder> --pr N --sha S`. |
| Backups | Nightly `pg_dump` + blob copy script provided; off-box target decided later. |

## What gets ingested

| Input | Source in ma-auto-evals | What cosmos takes |
| --- | --- | --- |
| Inspect `.eval` logs | `<run>/<scenario>/<condition>/*.eval` | samples, messages, model/tool events, scores, `orbit_audit_*` info events |
| `orbit_audit_branch` | `branches.py` BranchTree | branch id, parent, fork revision/reason, status, end messages |
| `orbit_audit_intervention` | `evidence.py` InterventionRecord | op, boundary, actor, author, agents, turn, revision, outcome, reason, original/replacement, replayed |
| `orbit_audit_auditor_turn` / `_seat_turn` | `auditor/llm.py`, `auditor/seat.py` | what the auditor saw, said and queued per wake |
| `results-<scenario>-<condition>.json`, `results.json` | `experiments/run.py` | probes, judge flags, verdicts, branch results, budget, intervention counts |
| findings JSON, HTML report | `experiments/findings`, `experiments.report` | headline findings, stored report page |

Authorship comes from `orbit_audit_author` message metadata (`agent:<id>`, `auditor-as:<id>`, `auditor`);
untagged assistant messages are autonomous agent output. ma-auto-evals gains a `manifest.json` written by
`experiments.run` (git SHA, branch, PR, dirty flag, scenarios, conditions, epochs, models).

## How runs are organised

PR → commit (SHA) → run (one upload) → sample (scenario × condition × epoch) → branch → messages,
interventions, auditor turns. URLs follow the tree, e.g. `/pr/22/20c9798/mfa_rumor/l1/2/branch-1#msg-14`.

## Ingestion

1. CLI reads `manifest.json`; if missing, asks git for SHA/branch and takes `--pr`.
2. Collects only `.eval`, `.json`, `.html`; refuses `.env`-like files; scans JSON for provider-key patterns.
3. Hashes files (sha256), asks the server which it has, uploads only the missing ones (idempotent).
4. Server stores blobs, queues a parse job, CLI prints the run URL.
5. Worker parses with `inspect_ai.log.read_eval_log`, writes the derived index, marks the run ready; parse
   errors show on the run page and never lose the upload.

Per-user API tokens from the web UI; CI uses an upload-only token. A reusable GitHub Actions workflow uploads
a run folder and comments the run URL on the PR.

## Architecture

Containers: `web` (FastAPI API + built React app), `worker` (same image, parse jobs), `db` (Postgres 17),
plus a blob volume. Derived tables are rebuildable from blobs. React Flow draws the branch tree; transcripts
use a virtualised list.

## Access, privacy and security

Nothing readable without login. Roles: viewer (read, comment), uploader (+ upload, pin), admin (+ users,
tokens, deletes). Tokens shown once, stored hashed, revocable. Transcript text always rendered as escaped
text; comments and agent answers as the safe Markdown subset (spec 15); stored HTML reports served in a sandboxed iframe with strict CSP, from the cookie-less frames endpoint
(`/api/frames/`, `sandbox allow-scripts` and `default-src 'none'`: no network, an opaque origin). Deletes are admin-only and soft for
30 days.

## Storage and retention

Blobs stored as-is (`.eval` is already zipped), deduped by sha256. Admin page shows bytes per run and
projected months to 70% disk. Banner at 70% disk, uploads refused at 90%. Blob store switchable to S3
(e.g. Oracle Object Storage) by config.

## Self-hosting

One `docker-compose.yml` + `.env.example`; `docker compose up` works on localhost; optional Caddy profile.
All config via env vars. Multi-arch images (amd64 + arm64) to GHCR. Migrations run on start; an admin
command rebuilds the derived index. Works with any Inspect logs; orbit_audit views appear when their events
exist.

## Milestones

- M0 Foundation: repo, compose stack, GitHub login, Coolify deploy, `manifest.json` in ma-auto-evals runs.
- M1 Upload and read: CLI, CI upload workflow + PR comment, runs browser, transcript viewer. Drive retired.
- M2 Branches: branch tree graph, branch diff, permalinks.
- M3 Audit and discuss: intervention audit, comments and pins, backups and disk alerts, Drive backfill.

## Amendments for v2 (proposed 2026-10-29)

Agreed with Daniel in the thread "Brainstorm Cosmos next features"; they take effect when the v2 specs in
[`docs/specs/`](specs/README.md) are approved.

| Topic | Was | Now |
| --- | --- | --- |
| Audience | The team now; others self-host later | Anyone with Inspect logs. One server hosts several teams as projects; other organisations can still self-host ([01](specs/01-projects.md), [03](specs/03-inspect-ingest.md)) |
| Login | GitHub OAuth app, access by repo | GitHub App with narrow permissions; access by read access to any repo linked to a project ([02](specs/02-github-app.md)) |
| Uploads from CI | Upload-only token secret | GitHub Actions OIDC through the App; tokens stay for servers without it ([02](specs/02-github-app.md)) |
| Privacy | No public share links | Still private by default; opt-in, expiring read-only share links per project ([09](specs/09-share-links.md)) |
| Repository | Private, could later move into ma-auto-evals | Public on GitHub (MIT), with the upload action inside it ([10](specs/10-distribution.md)) |
| New projects | One instance, one repo | Teams request a project and a site admin (Daniel or another host admin) approves it ([01](specs/01-projects.md)) |
| Agents | None | Any agent reads cosmos over MCP; agents are project members you @-mention in comments, run by their owners with their own credentials ([04](specs/04-mcp-server.md), [05](specs/05-agents.md)) |
| Formatting | Text only | A safe Markdown subset for comments, agent answers and write-ups; transcripts stay text ([15](specs/15-threads-agents.md)) |
