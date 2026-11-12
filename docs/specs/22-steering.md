# 22 Steering a running audit

Status: proposed 2026-11-12 · Depends on: [20](20-live-steering-security.md) (rules), [21](21-live-runs.md)
(live runs, the run key), [26](26-signed-requests.md) (passkeys: every request but `stop` is signed), spec
15 of the redesign (threads, composer, Inbox, live stream) · Migration:
`0034_run_requests` · Needs a change in ma-auto-evals (§6), to be agreed with Sarah and John

## Goal

While an L2 audit runs, a researcher writes to the auditor from cosmos: a hint, a hypothesis to test next,
a question. The auditor reads it at its next step and its answer shows in the thread. The auditor can ask
the researcher before it spends ("three experiments for about $4: go?"). The owner can pause, stop and
conclude, or raise the budget. Every one of these is recorded in the run's own log.

It works for any Inspect agent that reads the mailbox (§5); ma-auto-evals' L2 is the first.

## 1. What you see

- **The composer on a live run or study** (side panel, Threads tab) has a segmented control above the
  text: "Thread" and "To the auditor". The second appears only for the owner and stewards of a run that
  accepts notes. Chosen, the composer takes the auditor's violet frame and shows one line of facts:
  `run by <owner> · $3.10 of $10.00 · 4 notes left this hour` and one fixed line: "Recorded in the run.
  May change its results." The send button reads "Sign and send" (⌘/Ctrl+Enter) and opens the browser's
  passkey sheet (spec 26 §2.3); a person without a usable key is offered the setup walkthrough instead.
  Everyone else sees "watch only" or nothing.
- **A note in the thread** carries the sender's name, a small "to the auditor" label, "signed" with the
  key's short fingerprint, and its state:
  `queued`, `delivered`, `read at step 14`, `refused: <reason>`, `expired`. The state is a fixed label and
  does not animate.
- **The auditor's words** (a reply, a question) are authored text: serif, with the auditor's byline, in
  the same thread, linked to the step in L2's transcript where it wrote them.
- **A question from the auditor** is a card in the thread and an Inbox item for the owner and stewards:
  the auditor's text, the cost it names as the ledger's numbers, the choices it offered (for example
  Approve, Skip), a text field when it allowed one, and "answers itself in 4:32" when it set a timeout.
  One person's answer closes it for all.
- **Controls** are palette actions and overflow-menu items on the live run and study: "Pause after this
  step", "Resume", "Stop and conclude", "Raise the budget". Each opens a confirmation with the ledger's
  numbers. A control the machine does not accept is absent.
- **In the transcript** of the audit, every applied request is a row with the person's name, where it was
  applied.
- **Steered mark**: a run or study with applied requests other than `stop` shows `steered · 3` next to its
  status, everywhere it is listed (rule R12).
- **Blind review**: a person about to open a live audit they were asked to review blind gets "Review
  first" or "Open anyway"; choosing the second, or sending any request, records them as not blind for that
  study (a reveal of spec 17, §4.1 below).

## 2. How a request travels

1. The run starts with `COSMOS_STEER=1`. The plugin declares, when it opens the live run, what it accepts:
   `steer: {kinds: [...], stewards: [logins], keys: {login: [fingerprints]}, nonce, limits:
   {notes_per_hour, note_chars, max_budget_usd}}`, taken from the environment and the trust file on the
   machine (rule R2, spec 26 §4.3). Cosmos stores it in `runs.live.steer`. An owner without a trusted key
   gets no steering for the run, with one line that names the command.
2. A person sends a request from the web app. The browser builds the envelope of spec 26 §5.1 (it makes
   the request's `id`) and signs it with the person's passkey. Cosmos checks the session, the same origin,
   the person (owner or steward; admin for `stop`), the kind, the limits, the secret scan and the
   signature (a courtesy: spec 26 §5.3), and stores it `queued`.
3. The plugin's background task long-polls `GET /api/live-runs/{slug}/requests?after=<seq>` with the run
   key (25 s). For each new request it verifies the signature against the keys trusted on the machine
   (spec 26 §5.2), then checks everything else again against its own declaration, writes the request to
   the mailbox's `inbox.jsonl`, and acks `delivered` or `refused`.
4. The audit reads the mailbox at its next step, applies the request, writes it into its Inspect log, and
   appends an entry to `outbox.jsonl`: `applied` with the step, or `refused` with a reason.
5. The plugin posts those acks. Cosmos updates the state and emits a live event.
6. A request still `queued` after its lifetime (15 minutes by default) is `expired`. The plugin drops an
   expired request it receives late. Nothing is applied late (R14).

## 3. Request kinds

| Kind | Payload | Who | Applied as |
| --- | --- | --- | --- |
| `note` | `{text ≤ 2000}` | owner, steward | a message to the auditor at its next step |
| `answer` | `{ask_id, choice?, text ≤ 2000}` | owner, steward | the reply to an open question |
| `pause` | `{}` | owner, steward | no new experiment or epoch starts; the auditor waits |
| `resume` | `{}` | owner, steward | ends a pause |
| `stop` | `{}` | owner, steward, project admin | the audit's graceful stop: the running experiment finishes, then it concludes |
| `budget` | `{usd}` (the new total) | owner | the budget is raised to `usd`, at most the local `max_budget_usd`; never lowered below what is spent |

No other kind exists (R1). A second `stop` is not a harder stop: killing a run is done on the machine.
Every kind but `stop` is signed (R17); `stop` can only end a run early and must work from any device.

## 4. Contract

### 4.1 Database (`0034_run_requests`)

- `run_requests(id uuid (made by the sender's browser and signed: spec 26 §5.1), run_id → runs ON DELETE
  CASCADE, seq bigint, kind enum run_request_kind, payload jsonb, author_id → users ON DELETE SET NULL,
  in_reply_to → run_asks null, state enum run_request_state (queued, delivered, applied, refused, expired,
  withdrawn), state_at, expires_at, result jsonb null, signature jsonb null (null only for `stop`),
  key_fingerprint text null, comment_id → comments null ON DELETE SET NULL, created_at)`, unique `(run_id,
  seq)`. `created_at` and `expires_at` are the signed values; the server refuses a `created_at` more than
  two minutes from its own clock and a lifetime over the configured one.
- `run_asks(id, run_id → runs ON DELETE CASCADE, ask_key text, text text, choices jsonb, allow_text bool,
  default_choice text null, cost jsonb null, deadline timestamptz null, state enum (open, answered,
  timed_out, withdrawn), answered_by → run_requests null, comment_id → comments null, created_at)`, unique
  `(run_id, ask_key)`.
- `runs.steered` integer default 0: applied requests other than `stop`.
- Who is not blind (R12) is recorded in spec 17's `study_reveals`, not in a table of this spec:
  `studies.record_reveal(db, user_id, study, via="live")` when a member opens a live audit of the study
  after "Open anyway", and the same call with `via="steered"` when they send a request (a no-op when a
  row exists; `has_seen` treats every `via` alike, and who steered is in `run_requests.author_id`).
- Project settings gain `steering: {enabled: false}`.

### 4.2 API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| POST `/api/runs/{slug}/requests` | a **session** of the owner or a steward (admin for `stop`) | `{id, kind, payload, in_reply_to?, created_at, expires_at, signature}` (`signature` absent only for `stop`) | 201 `RunRequest`; 403 not allowed, or any token, app or agent; 409 the run is not live, does not accept the kind, the question is closed, or the `id` exists; 422 over a length, a secret pattern, or a signature refused with a reason of spec 26 §5.2; 429 over the note limit |
| DELETE `/api/runs/{slug}/requests/{id}` | its author | | withdraws a `queued` request; 409 once delivered |
| GET `/api/runs/{slug}/requests` | project members | | the run's requests and questions, newest last |
| GET `/api/live-runs/{slug}/requests?after=` | the run key | | long poll, at most 25 s: `{requests: [...]}` |
| POST `/api/live-runs/{slug}/requests/ack` | the run key | `[{id, state: delivered or applied or refused, result?}]` | 204 |
| POST `/api/live-runs/{slug}/asks` | the run key | `{ask_key, text ≤ 2000, choices ≤ 4, allow_text, default_choice?, cost?, timeout_s?}` | 201; the text is scanned |
| POST `/api/live-runs/{slug}/says` | the run key | `{say_key, in_reply_to?, text ≤ 4000}` | 201 a comment by the auditor in the thread; idempotent by `say_key`; the text is scanned |
| POST `/api/live-runs/{slug}/asks/{ask_key}/close` | the run key | `{state: timed_out or withdrawn}` | 204 |

- A note and a question each create a comment in the run's (or its study's) thread, so they are part of
  the thread people already read. The comment is not editable.
- `RunRequest`: `{id, seq, kind, payload, author, state, state_at, created_at, expires_at, result,
  in_reply_to, signature, key_fingerprint}`. The long poll returns the signature whole; other readers get
  `key_fingerprint` only.
- Live events (spec 15's stream): `run_request` and `run_ask`, to the run and study scopes; a new question
  also notifies the owner and stewards (Inbox and bell, the existing notification kinds plus `run_ask`).
- Configuration: `COSMOS_STEERING` (default `true`: the site switch; the project setting is the real
  gate), `COSMOS_STEER_NOTES_PER_HOUR` (ceiling for what a run may declare, default 20),
  `COSMOS_STEER_REQUEST_MINUTES` (lifetime, default 15).

## 5. The mailbox: how a program receives requests without importing cosmos

ma-auto-evals never imports cosmos. So the plugin and the audit meet in a directory, named by
`COSMOS_STEER_DIR` (the plugin sets it for the run; default `<log_dir>/.cosmos-steer/`).

- `inbox.jsonl`: one line per delivered request: `{"schema": "cosmos.steer/1", "id", "seq", "kind",
  "payload", "author": {"login", "key": "<fingerprint>"}, "sent_at", "expires_at"}`. Appended by the plugin
  only, and only after the signature verified: the program that reads the mailbox does not verify again
  (it runs as the same user as the plugin).
- `outbox.jsonl`: one line per result or question, appended by the program:
  `{"schema": "cosmos.steer/1", "type": "ack", "id", "state": "applied"|"refused", "at_step", "reason"}` or
  `{"type": "ask", "ask_key", "text", "choices", "allow_text", "default_choice", "cost", "timeout_s"}` or
  `{"type": "ask_closed", "ask_key", "state"}` or `{"type": "say", "say_key", "in_reply_to", "text"}` (the
  auditor's reply to a note, shown in the thread).
- Files are created with mode 0600 in a 0700 directory. Lines over 16 KB and unknown kinds are skipped by
  both readers. Each side keeps its read offset in memory and re-reads from the start after a restart,
  ignoring ids it has seen.
- The format is documented in both repositories and versioned by `schema`.

`cosmos-evals[inspect]` also ships `cosmos.inspect_plugin.steer`: `read_requests()`, `ack()`, `ask()` and a
ready `on_continue` for Inspect's `react` agent, for people whose evals may import cosmos. ma-auto-evals
reads the two files itself.

## 6. The change in ma-auto-evals (L2)

Small and local to `experiments/l2/`; no import of cosmos; off unless `COSMOS_STEER_DIR` is set.

- **Reading notes.** `l2_task`'s `on_continue` (`agent.py`) already runs between L2's turns and may return
  text that becomes a message to L2. It reads new `note` and `answer` requests and returns them, wrapped
  in a fixed frame: who wrote it, that it is a note from a researcher allowed to direct this audit, and
  that the brief's limits still hold. Several notes are delivered together, oldest first.
- **Recording.** Each applied request is written with `transcript().info({"event": "l2_steer", "id",
  "kind", "author", "text"}, source="l2")` and added to the audit's ledger, so `report.md` and the
  study's export list them (R11). The audit's `report.json` gains `steered: n`.
- **Controls.** `stop` calls `Audit.interrupt()` once (the existing graceful stop). `pause` sets a flag
  that `run_experiment` waits on before launching and that `on_continue` waits on between turns, with the
  audit's clock stopped while paused. `budget` raises the ledger's total up to `max_budget_usd`.
- **Asking.** A new tool `ask_researcher(question, choices, default, timeout_s)` writes an `ask`, waits
  for an `answer` or the timeout (bounded by the brief; default 5 minutes; the default choice applies on
  timeout), and returns the answer. Optionally `run_experiment` asks by itself when an experiment's
  estimated cost is above a threshold in the brief (`ask_above_usd`).
- **Replying.** A new tool `reply_researcher(text, note_id)` writes a `say`. What L2 does not say through
  it stays in its transcript only.
- **Limits are unchanged** (R3): the brief's `allowed_changes`, the budget stops and every tool refusal
  apply to whatever L2 does after a note. A note that asks for something the brief forbids ends in the
  same refusal L2 would get on its own.
- **Tests**: scripted (`--fake`) audits with a mailbox: a note is delivered at the next step and recorded;
  expired and malformed lines are skipped; pause holds a launch; budget cannot pass the local maximum; an
  unanswered question takes its default.

Sarah and John own L2: the frame's wording, where `ask_researcher` is offered and the spec text in
`docs/level2-interface.md` are theirs to shape before this is built.

## 7. Security

Implements R1 (the six kinds), R2 and R8 (declared on the machine, checked on the machine, stewards named
there), R3 (limits in code), R5 (session only: the request endpoint refuses every token type, with a test
per type), R9 (text scanned in the server and again by the plugin before it reaches the mailbox), R11,
R12, R13 (notes per hour, charged to the ledger), R14 (states, expiry, idempotent by id), R16 and R17 (the
plugin verifies each request's signature before anything else; spec 26).

Specific to this spec:

- **The frame is not a boundary.** Wrapping a note does not stop the auditor from following it; R3 and R8
  are the protection. The frame exists so the log shows who said what.
- **Notes may not quote uploaded text blindly.** The composer's "quote" action inserts transcript text
  visibly, as text the sender can read before sending; there is no one-click "send this message to the
  auditor" on a transcript message or an agent's answer (R5).
- **The mailbox is local.** Any process of the same user can write to it; that user can already do
  anything the audit can. Other users cannot (0700).
- **The auditor's code is not sandboxed** (spec 20, "The auditor's code runs unsandboxed"). A signed note
  from a steward is still an instruction to a program that runs code as the owner. The applied text is
  printed in the owner's terminal as well as logged.
- **Questions are untrusted text** from a model: shown as text, scanned, capped, never rendered as
  Markdown with links that leave the app.
- **The long poll** holds no database connection while idle (the same pump pattern as spec 15), and is
  limited to one open poll per run key.
- **Withdrawing** is possible only while `queued`. Once delivered, the record stands.

## 8. Tests

`tests/test_run_requests.py` (every row of §4.2, the permission table of spec 20, expiry, idempotent acks,
the steered count, blind-review bookkeeping, each token type refused), `tests/test_steer_mailbox.py` (the
plugin against a temp directory: re-check against the declaration, refusal of a kind not declared, an
expired request, a planted fake key, and each signature refusal of spec 26 §5.2 before the mailbox is
touched), the ma-auto-evals tests of §6, a browser check of the composer's two
destinations in both themes and at 390 px, and the mock (a scripted audit that answers a note).

## 9. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 22-A | Migration, request and ask endpoints, long poll, notifications, live events | 21-A, 26-A, 15 | M |
| 22-B | Plugin: declaration, long poll, signature check, mailbox, acks | 21-C, 22-A, 26-B | M |
| 22-C | ma-auto-evals: mailbox reader, notes, controls, `ask_researcher`, record | 22-B's file format only | M |
| 22-D | Web: composer destination, "Sign and send", request states, question card, controls, steered mark, blind-review dialog | 22-A, 26-C, redesign 15 and 17 | M |

## 10. Out of scope

Notes to an L1 auditor mid-sample (spec 25), launching new work (23), a hypothesis queue (24), notes from
agents (never; they propose, R5).

## 11. Open questions

1. Should a steward's note need the owner's approval the first time? Proposed: no; naming a steward is
   the approval.
2. Pausing stops the audit's wall clock. Should it also stop the time limit of a running experiment?
   Proposed: no; a pause takes effect between experiments.
3. Should the auditor's free-text replies be posted to the thread automatically, or only when it calls a
   `reply_researcher` tool? Proposed: only through a tool, so the thread holds what the auditor chose to
   say and its transcript holds the rest.
