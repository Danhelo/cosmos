# Known limitations

What cosmos does not do yet, or does with caveats, as of 2.0. The full, more technical list (with the
reasons) is under "Known gaps" in [verification.md](verification.md#known-gaps).

## Sign-in and access

- **GitHub accounts only.** Everyone signs in with GitHub (github.com or GitHub Enterprise Server) through the
  server's GitHub App. There is no email, Google, OIDC or SAML sign-in. A lab without a GitHub repository can
  still invite people by GitHub login. A development login exists for a server on your own machine only.
- **Access follows GitHub.** Someone can open a project when they can read one of its linked repositories (push
  to it, for a public one; with the App installed on it), were invited by login, or are a site admin. Linking a
  repository takes push access to it. Repository access is re-checked hourly;
  when GitHub cannot be reached, the check lets the request through and tries again later.
- **Allowlists are by login.** `COSMOS_ALLOWED_LOGINS` and `COSMOS_ADMIN_LOGINS` name GitHub logins; accounts
  themselves are matched by numeric id, so a renamed login cannot take over an account.

## Uploading and parsing

- **One job at a time per worker.** Each worker parses one run and answers one hosted agent's mention at a time,
  so a slow model provider delays the next answer; add workers (jobs are leased, so several are safe) when work
  waits in the queue.
- **Memory grows with a run's text.** The worker holds one run's parsed text while it loads it. The default
  1 GB limit fits single logs of a few hundred MB; a run of many large logs needs more memory (raise the
  worker's limit) or splitting into several uploads.
- **A folder without Inspect logs** uploads as an empty run rather than being refused, and uploading the same
  folder twice makes two runs (the files are stored once).
- **Newer Inspect releases.** The server reads logs with the `inspect_ai` version it pins; logs from newer
  releases are checked weekly by CI, not on every release (see [compatibility.md](compatibility.md)).
- **Images are not scanned for secrets by their pixels**: a key visible in a screenshot is uploaded. Their
  bytes and metadata text are scanned.
- **Stored runs are scanned once.** A new secret pattern applies to runs stored before it only when an operator
  runs `cosmos rescan`.

## Reading

- **Printing long transcripts.** The transcript is virtualised: only the messages near the screen are in the
  page, so the browser's own find and print see only those. Ctrl/⌘F in a transcript opens cosmos's find box,
  which searches every loaded message; use cosmos's search to find text across transcripts.
- **Browsers.** The web app is checked in Chromium at desktop and phone widths, not in Safari or Firefox, on
  real phones or with a screen reader.
- **Blind review is for honest reviewers.** A member reviewing a study blind can still reach the raw record
  (the experiment runs, the audit's log); MCP tools and share links are never veiled.

## Operating a server

- **S3 storage is less tested than disk.** The S3 blob store is tested against a fake client, not a real
  bucket. Moving from disk to S3 is a manual copy.
- **Limits live in memory.** The per-user rate limit, share-link limits and OAuth registration limits are kept
  per server process: they reset on restart and multiply with `--workers`.
- **Several web replicas.** Each start of a server without a site admin prints a new setup code, so with several
  replicas only the newest code works.
- **No audit trail of runs.** When `cosmos rescan --quarantine` hides a run, the command's output is the record of
  why.
- **MCP protocol.** The MCP server speaks protocol revisions up to 2025-11-25; clients that speak only the
  2026-07-28 revision cannot connect yet.
- **Not tested against real services yet:** a real GitHub App registration and webhook deliveries (tested
  against a fake GitHub), real MCP clients and real agent CLIs (tested with fakes; see the
  [manual checks](verification.md#manual-checks)).

## Not built

- **Live runs are a first part, off by default.** With `COSMOS_LIVE_RUNS=true` a run can show while it runs
  ([live-runs.md](live-runs.md)): its samples fill in as their events are parsed, but the pages poll for news
  (every few seconds to a minute) instead of following the live stream, and a provisional sample takes no
  comment on a single message, tag or highlight until the run's files are uploaded. A stalled run no upload
  takes over is closed as partial after `COSMOS_LIVE_KEEP_DAYS`.
- **Passkeys cannot be enrolled from the web app yet.** The passkey endpoints (`COSMOS_PASSKEYS`, off by
  default) and `cosmos keys` exist for the signed requests steering will use
  ([steering-keys.md](steering-keys.md)); nothing checks those signatures yet.
- Steering an audit from cosmos, launching runs on a researcher's machine, hypotheses and watches are designed
  ([specs 22 to 24](specs/README.md)) and are not built.
- Exporting people's labels and review answers back to ma-auto-evals.
