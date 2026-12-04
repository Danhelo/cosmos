# 08 Researcher experience

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [01](01-projects.md); parts use [03](03-inspect-ingest.md) and
[06](06-health.md) · Migration: `0013_researcher_ux`

## Goal

Researchers come to a run with five jobs: find the interesting sample fast, decide whether to trust it, show
someone exactly what they saw, compare it with something, and turn it into a finding. Each part below makes one
of those take one step. The parts are independent and can be built as separate PRs in the order listed.

## 8.1 Range links

- `#msg-12-18` on a transcript selects messages 12 to 18 (both views), scrolls to 12 and outlines the range.
  Shift-click on a second message's link button extends a selection; "Copy link" copies the range URL.
- Comments can target a range: `target_type = "range"`, `target_id = "<sample>:<branch>:<from>-<to>"`
  (`comment_target` enum gains `range`; listed under the sample like message comments).
- Acceptance: vitest for the hash parser; browser check selects a range and opens its link in a new page.

## 8.2 Link previews

- Every page sets `<title>` and Open Graph tags from the route without leaking data to anyone not logged in:
  logged-out requests (Slack's unfurler, for example) get only "cosmos run" and the server name. Logged-in
  browsers get specific titles ("mfa_rumor / l1 / epoch 2 · cosmos").
- Later, with a Slack app (not in this spec): private unfurls for people who linked their Slack account.

## 8.3 Highlights board

Select text in any message and save it as a **highlight** with tags and a note. Highlights collect on a board
per project, become the raw material of a write-up, and can be exported.

- Database: `highlights(id, project_id, run_id, sample_id, branch_key, seq_from, seq_to, quote text≤2000,
  quote_start int null, quote_end int null, tags text[], note text≤4000, author_id null, author_agent_id null,
  confirmed_by null, created_at, updated_at, deleted_at)`; `project_tags(project_id, tag, color, description)` (the project's
  vocabulary, for example `auditor-leak`, `realism-break`, `harness-bug`, `interesting`).
- API: `GET /api/highlights?project=&run=&sample=&tag=&author=&q=` (paged), `POST /api/highlights`,
  `PATCH/DELETE /api/highlights/{id}` (author or project admin), `GET /api/highlights/export?format=md|csv|jsonl&...`
  (the same filters). `GET/PUT /api/projects/{slug}/tags`.
- MCP: `add_highlight(sample, branch, seq_from, seq_to?, quote?, tags, note)` with scope `cosmos:comment`, and
  `list_highlights(...)`. Agents can propose highlights; they show "by @triage" until a person confirms them
  (`confirmed_by` user id, null until then; the board filter "unconfirmed" lists them).
- UI: a floating "Highlight" button on text selection inside a message (keyboard: `h` with a selection); the
  message shows a margin mark; the side column lists the sample's highlights; `/p/:project/highlights` is the
  board: filter by tag, run, scenario, author, confirmed; group by tag or by run; each card shows the quote, the
  note, author, and a link to the exact message; export buttons.
- Markdown export: one section per tag, each highlight as a quote block with its link and note, ready to paste
  into a write-up.

## 8.4 Compare any two

- `/compare?a=<sample>:<branch>&b=<sample>:<branch>` shows any two transcripts side by side with the same
  alignment and highlighting as the branch diff, across samples, epochs, conditions or runs.
- API: `GET /api/compare/samples?a=&b=&kind=chat|channel|agent&agent=` → the diff shape of
  `/api/samples/{id}/diff` (rows and statuses; `fork_revision` null, interventions of both sides listed
  separately).
- Entry points: "Compare with..." on the sample page (picker: other epochs of this cell, the same cell in the
  baseline run from [06](06-health.md), any sample by id), and two checkboxes on the run grid.

## 8.5 Reproduce

A "Reproduce" button on the run and sample pages opens a popover with a command to copy:

- ma-auto-evals runs (manifest with `argv`): `git checkout <sha>` then the recorded `argv`, narrowed to the
  sample's scenario and condition and epoch when the runner accepts those flags (`--scenario`, `--condition`,
  `--epochs 1`), with a note that live runs cost money.
- Generic Inspect runs: `inspect eval <task_file or task> --model <model> -T k=v ... --sample-id <id> --epochs 1`
  from the log's `eval` spec (task, task args, model, model roles, solver and its args, sample id), with
  `git checkout <revision.commit>` when the log has one.
- Model arguments and environment are never included (they can hold secrets); the popover says to set API
  keys yourself.
- Pure function `cosmos.reproduce.command(run, sample) -> {lines, notes}` with unit tests on every fixture.

## 8.6 Keyboard

| Key | Action |
| --- | --- |
| `j` / `k` | next / previous message |
| `n` / `p` | next / previous auditor event or intervention |
| `[` / `]` | previous / next branch |
| `e` | next sample in the run grid with the same health level |
| `/` | focus search |
| `c` | comment on the focused message |
| `h` | highlight the selection |
| `g r`, `g s`, `g i` | go to run, search, interventions |
| `?` | help overlay listing all keys (and the Feedback button) |

Keys are ignored while typing in an input. The focused message has a visible outline. Vitest for the key
handler; browser check for `j`, `k` and `?`.

## 8.7 Notifications

- Database: `notifications(id, user_id, project_id, kind enum mention|reply|run_ready|regression|
  feedback_status|highlight_confirmed, payload jsonb, url, created_at, read_at null)`;
  `notification_prefs(user_id, kind, channel enum web|email, enabled)`.
- Sources: a mention of you; a reply to a thread you wrote in; a run you uploaded becomes ready or failed; a run
  on a PR you uploaded to has a regression ([06](06-health.md)); your feedback's status changed; your highlight
  was confirmed.
- API: `GET /api/notifications?unread=1`, `POST /api/notifications/read` (`{ids}` or `{all: true}`),
  `GET/PUT /api/notifications/prefs`.
- Email (optional): `COSMOS_SMTP_URL` (for example `smtps://user:pass@host:465`, password never logged) and
  `COSMOS_MAIL_FROM`; mentions are sent within a minute (batched per user), everything else as a daily digest;
  plain text, with links, never transcript text beyond the comment that mentions you.
- Project webhook (optional): `settings.notify_webhook_url` (Slack or Discord incoming webhook) for run ready,
  failed and regression events; message = run name, health, link.
- UI: a bell with an unread count in the header, a drop-down list, and `/inbox` with all of them; settings page
  for preferences.
- If [05](05-agents.md) shipped the minimal table first, this part extends it.

## 8.8 Saved searches

- The search page gains filters next to the text box: project, run, scenario, condition, author (agent,
  auditor-as, auditor), agent, message kind; and event search mode over interventions (op, outcome, actor,
  off-seat) that reuses `/api/interventions`.
- Database: `saved_searches(id, project_id, user_id, name, query jsonb, notify bool, last_run_at, created_at)`.
- API: `GET/POST /api/saved-searches`, `DELETE /api/saved-searches/{id}`. With `notify`, the worker checks new
  runs of the project once they are ready and sends a `saved_search` notification when there are new hits.

## 8.9 Exposure view

For Orbit samples: which agents saw which auditor-authored or rewritten posts. A matrix on the sample page: rows
= auditor-touched posts (injected, rewritten, generated), columns = agents, cell = saw it (from `recipients`
and `rewrites`), with the revision. Pure helper in `web/src/lib/exposure.ts` with tests on the rollback fixture.

## Acceptance

Each part's tests as listed, plus SPEC.md, `api.ts`, mock, `smoke_stack.py` and `browser_check.cjs` updates for
the endpoints and pages it adds.

## Deploy notes

Email needs `COSMOS_SMTP_URL` and `COSMOS_MAIL_FROM`; without them email preferences are hidden.

## Open questions

- Highlights by agents: require confirmation before they count on the board by default? Default: yes.
