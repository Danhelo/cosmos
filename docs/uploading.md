# Uploading runs

What `cosmos upload` sends, what the server does with it, and the folder layout frameworks can write to get
more out of cosmos. For installing the CLI and getting a token, see the [README](../README.md#run-it-locally).

## The short version

A folder of Inspect logs is enough:

```bash
cosmos login --url https://cosmos.example.org     # paste a token from Settings → API tokens
cosmos upload logs/                                # prints the run's URL
```

`logs/` can be any folder that `inspect eval` or `inspect eval-set` wrote, nested or flat, or a single `.eval`
or `.json` log. One upload is one **run**; each sample in the logs becomes a **sample** of that run. The
worker parses the run within seconds, and the run page shows progress and any parse warnings.

Without a manifest, cosmos groups samples by task and model, takes the commit from the logs' git revision
(`eval.revision`, when every log names the same commit) or else from the git checkout in the current
directory, and names the run after its branch and commit (`main @ 4e997aa`). Use `--name`, `--sha`, `--branch` and `--pr` to set them
yourself, and `--dry-run` to list what would be sent without sending it.

Which Inspect versions' logs parse, and what happens with a newer one, is in
[`compatibility.md`](compatibility.md).

## What the CLI sends

| Files | Used as |
| --- | --- |
| `.eval`, `.json` | Inspect logs; other JSON (results rows, findings, `manifest.json`, study files) is read when its shape is known |
| `.html` | reports, opened in a sandboxed frame (see [Security model](../SECURITY.md#security-model)) |
| `.md` | Markdown reports and write-ups, shown as text with the safe Markdown subset |
| `.png`, `.jpg`, `.jpeg`, `.webp` | images, shown on the run's reports shelf and inside write-ups |

Everything else in the folder is skipped and listed as skipped. Symbolic links are skipped too.

Limits, checked by the CLI and again by the server:

| Limit | Default |
| --- | --- |
| One log, uncompressed (a `.eval`'s members, a `.json` file's size) | 512 MB (`COSMOS_MAX_LOG_MB`) |
| All of a run's logs together, uncompressed | 1024 MB (`COSMOS_MAX_RUN_MB`); checked when the worker parses the run, which then fails with a message |
| One image | 10 MB, and at most 400 images per run |
| One Markdown file | 1 MB, and at most 50 per run |
| A project's stored bytes | 20 GB (`COSMOS_DEFAULT_PROJECT_QUOTA_GB`, or the project's own quota); over it, uploads get 507 |

An image or Markdown file over its limit is left out with a note, and the rest of the run still uploads.

## The secret scan

Eval logs can hold credentials by accident: an environment dump in a tool result, a key pasted into a prompt.
cosmos looks for them on both sides:

- **Before sending anything**, the CLI scans every file it would send: `.eval` logs member by member after
  decompression, images by their bytes and the text in their metadata, everything else as bytes. It refuses
  file names that look like secrets (`.env*`, `*.pem`, a name with `key` as a word of its own). If anything
  matches, it stops, names the file and the pattern, and sends nothing. It never prints the match.
- **On the server**, every received file and the manifest are scanned again with the same patterns.

The patterns cover common provider API keys (OpenAI, Anthropic, OpenRouter, AWS, GitHub, Hugging Face, Google)
and private keys, plus cosmos's own tokens. The pixels of an image are not read: a key visible in a screenshot
is not found, and the CLI says so on every upload with images.

When the scan stops an upload, remove or redact the secret in the log and run the same command again. Rotate
the key either way: it was written to disk in plain text.

An operator can scan stored runs again with newer patterns (`cosmos rescan`, see
[self-hosting](self-hosting.md#scanning-stored-runs-again)).

## Uploading again

The CLI hashes every file (sha256) and the server tells it which ones it already holds, so only new files
travel. Identical files are stored once per server.

- **An interrupted upload**: run the same command again. It resumes the run as long as the manifest and the
  files are the same. An upload that receives nothing for 24 hours (`COSMOS_STALE_UPLOAD_HOURS`) is treated as
  abandoned and removed.
- **The same folder after it finished**: a second upload makes a second run (the files are not stored twice).
  Use it when the logs changed, for example after more epochs.
- **A server that parses better after an upgrade**: the operator re-parses stored runs with `cosmos reindex`;
  nobody needs to upload again.

## Projects

Runs live in projects. When you can upload to more than one, say which with `--project SLUG`, `COSMOS_PROJECT`,
`project` in `manifest.json`, or `cosmos login --project SLUG`. A token bound to one project always uploads
there. `cosmos doctor` shows where an upload would go.

## Adding a manifest

A `manifest.json` at the top of the run folder adds what the logs do not know: the pull request, the branch,
the models per role, and how the run was made. All fields are optional.

```json
{
  "schema": "cosmos.manifest/2",
  "name": "nightly sweep",
  "project": "my-evals",
  "sha": "4e997aa6face8ce4c5d7df451022e0339477b476",
  "branch": "main",
  "pr": 42,
  "dirty": false,
  "framework": [{"name": "inspect_ai", "version": "0.3.286"}],
  "notes": "first run with the new scorer",
  "origin": "https://github.com/example/evals"
}
```

When there is no manifest, the CLI writes a `cosmos.manifest/2` one for you from the flags, the logs and git.
`cosmos.manifest/1` (what ma-auto-evals writes) is also accepted; it adds `short_sha`, `scenarios`,
`conditions`, `epochs`, `seats`, `models` (per role), `started_at`, `finished_at` and `argv`. The exact
fields are in [`SPEC.md`](SPEC.md) ("CLI and manifest").

Command-line flags win over the manifest, and the manifest wins over the logs and git.

## The run-folder contract for frameworks

A framework that writes Inspect logs gets the generic views for free: transcripts, scores, per-agent
conversations for samples whose model calls run in Inspect agent spans (`react()`, handoffs), health and
comments. To get more, it can follow these conventions.

**Scenario and condition.** Samples are laid out on a grid of scenario by condition. Outside the layout below,
the scenario is the task and the condition is the model's short name. A log can set both in its eval
metadata:

```python
eval(task, metadata={"cosmos": {"scenario": "release_pressure", "condition": "baseline"}})
```

**The ma-auto-evals layout.** A folder of the form `<run>/<scenario>/<condition>/*.eval`, with
`results-<scenario>-<condition>.json` and `results.json` files at the top (each `{"results": [row, ...]}`),
takes the scenario and condition from the folder names and pairs each results row with its sample by
`scenario`, `condition`, `epoch` and `log`. The whole row is shown on the sample page.

**Adapters.** cosmos reads the records these frameworks leave in the logs, and shows extra views when it
finds them:

| Adapter | What it reads | What appears |
| --- | --- | --- |
| `agents` | Inspect agent spans | the roster and each agent's own conversation |
| `orbit` | [Orbit](https://github.com/wlanderson0/orbit)'s communication records and schedule | channel posts, who saw what, the agents timeline |
| `orbit_audit` | `orbit_audit_*` info events (branches, interventions, auditor turns) and authorship metadata | the branch tree, branch diffs, the interventions audit, authorship on every message |
| `inspect_swarm` | swarm members, budgets and metrics | each member's conversation, budget and metrics |
| `l2` | L2 task metadata and study files | studies, claims, results by target ([glossary](glossary.md#l2)) |

A shape cosmos does not know becomes a parse warning on the run page, never a failed run. The events and
fields each adapter reads are listed in [`SPEC.md`](SPEC.md) ("v2: Inspect ingest and adapters") and, for
orbit_audit, in [ma-auto-evals' AGENTS.md](https://github.com/wlanderson0/ma-auto-evals/blob/main/AGENTS.md)
("The contract cosmos reads").

**Reports.** HTML, Markdown and image files anywhere in the run folder show on the run's reports shelf, where
each opens inside cosmos.

## From CI

The upload action (`uses: Danhelo/cosmos/action@v2`) and the reusable workflow do the same as the CLI from
GitHub Actions, without a stored secret when the server's GitHub App is installed on the repository. See
[`ci-upload.md`](ci-upload.md).
