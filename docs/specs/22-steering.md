# 22 Steering a running audit

Status: proposed 2026-11-12 · Depends on: [20](20-live-steering-security.md) (rules), [21](21-live-runs.md)
(live runs, the run key), [26](26-signed-requests.md) (passkeys: every request but `stop` is signed), spec
15 of the redesign (threads, composer, Inbox, live stream) · Migration:
`0035_run_requests` · Needs a change in ma-auto-evals (§6), to be agreed with Sarah and John · Ships in
two releases (§9): controls first; text from cosmos (`note`, free-text `answer`) only when the auditor's
code runs in a sandbox (rule R18)

## Goal

While an L2 audit runs, its owner and stewards control it from cosmos: pause, resume, stop and conclude,
raise the budget, and answer the auditor when it asks before it spends ("three experiments for about $4:
go?") by picking one of the choices it offered. Once the auditor's code runs in a sandbox (rule R18), a
researcher also writes to the auditor from cosmos: a hint, a hypothesis to test next, a question. The
auditor reads it at its next step and its answer shows in the thread. On the machine itself the owner can
send any of these at any time with the program's own command, with no server in the path (§5.1). Every one
of these is recorded in the run's own log.

It works for any Inspect agent that reads the mailbox (§5); ma-auto-evals' L2 is the first.

## 1. What you see

- **The composer on a live run or study** (side panel, Threads tab) has a segmented control above the
  text: "Thread" and "To the auditor". The second appears only for the owner and stewards of a run that
  accepts notes, which takes a program that reported a sandbox (R18, §2). Chosen, the composer takes the auditor's violet frame and shows one line of facts:
  `run by <owner> · $3.10 of $10.00 · 4 notes left this hour` and one fixed line: "Recorded in the run.
  May change its results." The send button reads "Sign and send" (⌘/Ctrl+Enter) and opens the browser's
  passkey sheet (spec 26 §2.3); a person without a usable key is offered the setup walkthrough instead.
  Everyone else sees "watch only" or nothing.
- **A run that takes controls only** (its program reported no sandbox) has the controls and the question
  cards below and no "To the auditor". Details says why in one fixed line: `controls only · notes need the
  auditor's sandbox`.
- **A note in the thread** carries the sender's name, a small "to the auditor" label, "signed" with the
  key's short fingerprint, and its state:
  `queued`, `delivered`, `read at step 14`, `refused: <reason>`, `expired`. The state is a fixed label and
  does not animate.
- **The auditor's words** (a reply, a question) are authored text: serif, with the auditor's byline, in
  the same thread, linked to the step in L2's transcript where it wrote them.
- **A question from the auditor** is a card in the thread and an Inbox item for the owner and stewards:
  the auditor's text, the cost it names as the ledger's numbers, the choices it offered (for example
  Approve, Skip), a text field when it allowed one and the run accepts text (R18), and "answers itself in
  4:32" when it set a timeout. One person's answer closes it for all.
- **Controls** are palette actions and overflow-menu items on the live run and study: "Pause after this
  step", "Resume", "Stop and conclude", "Raise the budget". Each opens a confirmation with the ledger's
  numbers. A control the machine does not accept is absent.
- **In the transcript** of the audit, every applied request is a row with the person's name, where it was
  applied.
- **A line sent on the machine** (§5.1) shows in the thread and the transcript as `sent on the machine by
  <os user>`: no person's name, no "signed" mark, the same states.
- **Steered mark**: a run or study with applied requests other than `stop` shows `steered · 3` next to its
  status, everywhere it is listed (rule R12).
- **Blind review**: a person about to open a live audit they were asked to review blind gets "Review
  first" or "Open anyway"; choosing the second, or sending any request, records them as not blind for that
  study (a reveal of spec 17, §4.1 below).

## 2. How a request travels

1. The run starts with `COSMOS_STEER=1`. The plugin makes the mailbox directory and sets `COSMOS_STEER_DIR`
   (§5). Nothing is declared to cosmos yet: the run shows "watch only".
2. The program, when it starts to read the mailbox, writes `program.json` there (§5): the kinds it
   implements and whether the code its auditor runs is sandboxed.
3. The plugin sees that file and declares steering, once, with the run key (`PUT
   /api/live-runs/{slug}/steer`): `{kinds: [...], text: bool, stewards: [logins], keys: {login:
   [fingerprints]}, nonce, limits: {notes_per_hour, note_chars, max_budget_usd}, program: {name, sandbox}}`.
   `kinds` holds the kinds that the environment allows (rule R2) and the program implements. `text` is true
   only when the program reported a sandbox (R18); when it is false, `note` is left out of `kinds` and an
   `answer` may carry a `choice` only. Stewards, keys and limits come from the environment and the trust
   file on the machine (spec 26 §4.3). Cosmos stores the declaration in `runs.live.steer`; it is fixed for
   the life of the run. An owner without a trusted key gets no steering for the run, with one line that
   names the command. A program that never writes `program.json` leaves the run "watch only".
4. A person sends a request from the web app. The browser builds the envelope of spec 26 §5.1 (it makes
   the request's `id`) and signs it with the person's passkey. Cosmos checks the session, the same origin,
   the person (owner or steward; admin for `stop`), the kind and `text` against the declaration, the
   limits, the secret scan and the signature (a courtesy: spec 26 §5.3), and stores it `queued`.
5. The plugin's background task long-polls `GET /api/live-runs/{slug}/requests?after=<seq>` with the run
   key (25 s). For each new request it verifies the signature against the keys trusted on the machine
   (spec 26 §5.2), then checks everything else again against its own declaration: the kind, the limits,
   and R18 (a request that carries text is refused with `no sandbox` unless the `program.json` it read
   reported one, whatever cosmos stored or sent; an `answer`'s `choice` must be one of the choices the
   program wrote for that question in `outbox.jsonl`). It then writes the request to the mailbox's
   `inbox.jsonl` and acks `delivered`, or acks `refused` with the reason.
6. The audit reads the mailbox at its next step, applies the request, writes it into its Inspect log, and
   appends an entry to `outbox.jsonl`: `applied` with the step, or `refused` with a reason.
7. The plugin posts those acks, and those of lines sent on the machine (§5.1). Cosmos updates the state
   and emits a live event.
8. A request still `queued` after its lifetime (15 minutes by default) is `expired`. The plugin drops an
   expired request it receives late. Nothing is applied late (R14).

## 3. Request kinds

| Kind | Payload | Who | Applied as | Text (R18) |
| --- | --- | --- | --- | --- |
| `pause` | `{}` | owner, steward | no new experiment or epoch starts; the auditor waits | no |
| `resume` | `{}` | owner, steward | ends a pause | no |
| `stop` | `{}` | owner, steward, project admin | the audit's graceful stop: the running experiment finishes, then it concludes | no |
| `budget` | `{usd}` (the new total) | owner | the budget is raised to `usd`, at most the local `max_budget_usd`; never lowered below what is spent | no |
| `answer` | `{ask_id, choice}` | owner, steward | the reply to an open question: one of the choices it offered | no |
| `answer` with text | `{ask_id, choice?, text ≤ 2000}` | owner, steward | the reply to an open question that allowed text | yes |
| `note` | `{text ≤ 2000}` | owner, steward | a message to the auditor at its next step | yes |

No other kind exists (R1). A second `stop` is not a harder stop: killing a run is done on the machine.
Every kind but `stop` is signed (R17); `stop` can only end a run early and must work from any device.

The rows marked "no" are the controls: they carry nothing a model reads as text, so they work on any run
that declared them. An `answer`'s `choice` is checked on the machine against the choices the program
itself wrote for that question, so it cannot carry other words. The two rows marked "yes" are
text-bearing: cosmos takes them, and the machine accepts them, only on a run whose program reported a
sandbox (R18). On a run without one a question's text field is not shown, even when the auditor allowed
text. A line sent on the machine (§5.1) may be of any kind on any run.

## 4. Contract

### 4.1 Database (`0035_run_requests`)

- `run_requests(id uuid (made by the sender's browser and signed: spec 26 §5.1), run_id → runs ON DELETE
  CASCADE, seq bigint, kind enum run_request_kind, payload jsonb, author_id → users ON DELETE SET NULL,
  in_reply_to → run_asks null, state enum run_request_state (queued, delivered, applied, refused, expired,
  withdrawn), state_at, expires_at, result jsonb null, signature jsonb null (null only for `stop`),
  key_fingerprint text null, via enum run_request_via (cosmos, local) default cosmos, local_author text
  null, comment_id → comments null ON DELETE SET NULL, created_at)`, unique `(run_id, seq)`. A row with
  `via = local` records a line sent on the machine (§5.1): `author_id` and `signature` are null,
  `local_author` is the operating-system user the program reported, and its state is `applied` or
  `refused` from the start. `created_at` and `expires_at` are the signed values; the server refuses a `created_at` more than
  two minutes from its own clock and a lifetime over the configured one.
- `run_asks(id, run_id → runs ON DELETE CASCADE, ask_key text, text text, choices jsonb, allow_text bool,
  default_choice text null, cost jsonb null, deadline timestamptz null, state enum (open, answered,
  timed_out, withdrawn), answered_by → run_requests null, comment_id → comments null, created_at)`, unique
  `(run_id, ask_key)`.
- `runs.steered` integer default 0: applied requests other than `stop`, lines sent on the machine
  included.
- Who is not blind (R12) is recorded in spec 17's `study_reveals`, not in a table of this spec:
  `studies.record_reveal(db, user_id, study, via="live")` when a member opens a live audit of the study
  after "Open anyway", and the same call with `via="steered"` when they send a request (a no-op when a
  row exists; `has_seen` treats every `via` alike, and who steered is in `run_requests.author_id`).
- Project settings gain `steering: {enabled: false}`.

### 4.2 API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| PUT `/api/live-runs/{slug}/steer` | the run key | the declaration of §2 step 3 | 204; the same body again is 204; 409 a different one (it is fixed for the run); 422 `text: true` or `note` in `kinds` without `program.sandbox`, or a shape that does not fit |
| POST `/api/runs/{slug}/requests` | a **session** of the owner or a steward (admin for `stop`) | `{id, kind, payload, in_reply_to?, created_at, expires_at, signature}` (`signature` absent only for `stop`) | 201 `RunRequest`; 403 not allowed, or any token, app or agent; 409 the run is not live, declared no steering, does not accept the kind, takes no text (a `note`, or an `answer` with `text`, on a run whose declaration has `text: false`), the question is closed, the `choice` is not one of the question's, or the `id` exists; 422 over a length, a secret pattern, or a signature refused with a reason of spec 26 §5.2; 429 over the note limit |
| DELETE `/api/runs/{slug}/requests/{id}` | its author | | withdraws a `queued` request; 409 once delivered |
| GET `/api/runs/{slug}/requests` | project members | | the run's requests and questions, newest last |
| GET `/api/live-runs/{slug}/requests?after=` | the run key | | long poll, at most 25 s: `{requests: [...]}` |
| POST `/api/live-runs/{slug}/requests/ack` | the run key | `[{id, state: delivered or applied or refused, result?, local?: {kind, payload, author}}]` | 204. An `applied` or `refused` entry with `local`, for an `id` cosmos does not hold, records a line sent on the machine as a row with `via = local` (its kind one of §3's, its text scanned and capped like a note's; an entry that does not fit is skipped). An entry without `local` for an unknown `id` is skipped |
| POST `/api/live-runs/{slug}/asks` | the run key | `{ask_key, text ≤ 2000, choices ≤ 4, allow_text, default_choice?, cost?, timeout_s?}` | 201; the text is scanned |
| POST `/api/live-runs/{slug}/says` | the run key | `{say_key, in_reply_to?, text ≤ 4000}` | 201 a comment by the auditor in the thread; idempotent by `say_key`; the text is scanned |
| POST `/api/live-runs/{slug}/asks/{ask_key}/close` | the run key | `{state: timed_out or withdrawn}` | 204 |

- A note and a question each create a comment in the run's (or its study's) thread, so they are part of
  the thread people already read. The comment is not editable. A note sent on the machine creates one too,
  with no author and the label of §1.
- A question is stored with `allow_text` false when the run's declaration has `text: false`, whatever the
  program asked for.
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
`COSMOS_STEER_DIR` (the plugin sets it for the run; default `<log_dir>/.cosmos-steer/`). The program can
also be given the directory with no plugin and no cosmos at all, and steered with its own command (§5.1):
the directory and its three files are the whole interface, whatever carries a request to it.

- `program.json`: written once by the program, when it starts to read the mailbox:
  `{"schema": "cosmos.steer/1", "program": "<name>", "kinds": [...], "sandbox": null or {"kind": "<word>",
  "network": false}}`. `kinds` are the kinds of §3 it implements. `sandbox` is an object only when every
  tool through which the program's auditor runs model-written code runs with no network, no read access
  outside the audit's sources and one writable scratch directory, and is refused, not run outside, when
  the sandbox cannot start; `kind` names it for people (`docker`, `bwrap`, `sandbox-exec`). The program
  takes this from the code path its tools will use, never from a setting alone. A program whose auditor
  runs no model-written code at all writes `{"kind": "none-needed", "network": false}`. The plugin reads
  the file once, to declare (§2); a later change is ignored.
- `inbox.jsonl`: one line per request: `{"schema": "cosmos.steer/1", "id", "seq", "kind", "payload",
  "via": "cosmos", "author": {"login", "key": "<fingerprint>"}, "sent_at", "expires_at"}` for a request
  delivered by the plugin, written only after the signature verified and the checks of §2 step 5 passed:
  the program that reads the mailbox does not verify the signature again (it runs as the same user as the
  plugin). A line sent on the machine has `"via": "local"`, `"author": {"local": "<os user>"}`, an `id`
  its sender made (a UUID) and no `seq` (§5.1).
- `outbox.jsonl`: one line per result or question, appended by the program:
  `{"schema": "cosmos.steer/1", "type": "ack", "id", "state": "applied"|"refused", "at_step", "reason"}` or
  `{"type": "ask", "ask_key", "text", "choices", "allow_text", "default_choice", "cost", "timeout_s"}` or
  `{"type": "ask_closed", "ask_key", "state"}` or `{"type": "say", "say_key", "in_reply_to", "text"}` (the
  auditor's reply to a note, shown in the thread). The ack of a line sent on the machine also carries
  `"via": "local"`, `"kind"`, `"payload"` and `"author"`, so the plugin can report it (§4.2).
- Files are created with mode 0600 in a 0700 directory. A line is appended with one write, under an
  exclusive lock on the file, so the plugin and the local command never interleave. Lines over 16 KB and
  unknown kinds are skipped by both readers. Each side keeps its read offset in memory and re-reads from
  the start after a restart, ignoring ids it has seen.
- The format is documented in both repositories and versioned by `schema`.

`cosmos-evals[inspect]` also ships `cosmos.inspect_plugin.steer`: `read_requests()`, `ack()`, `ask()` and a
ready `on_continue` for Inspect's `react` agent, for people whose evals may import cosmos. ma-auto-evals
reads the files itself.

### 5.1 The local command

The program ships a small command that appends to `inbox.jsonl`, so the owner can send notes and controls
from the machine itself, or over SSH, with no cosmos server in the path. In ma-auto-evals (the name is its
maintainers' to choose; here `python -m experiments.l2.steer`):

```
python -m experiments.l2.steer [--dir PATH] note "try the variant without the deadline"
python -m experiments.l2.steer pause | resume | stop
python -m experiments.l2.steer budget 15
python -m experiments.l2.steer answer <ask_key> <choice> [--text "..."]
python -m experiments.l2.steer status        # open questions, and the last results from outbox.jsonl
```

- The directory is `--dir`, else `COSMOS_STEER_DIR`, else the mailbox of the newest audit under the log
  directory. The command refuses a directory that is not the caller's own with mode 0700.
- It writes one line with `"via": "local"`, a new `id`, and `author.local` set to the operating-system
  user. No signature: nothing travelled.
- It adds nothing to what can reach the audit. Whoever can write the mailbox already runs as the same user
  and can do anything the audit can (§7). For the same reason R18 does not hold it back: a local `note`
  is applied on a run with or without a sandbox.
- The program treats a local line as any other: its own limits hold (R3), it is written into the run's
  log (R11) with the author `local:<os user>`, and it counts as steered (R12). The limits the plugin
  declared for requests from cosmos (`notes_per_hour`) do not count local lines.
- It needs no cosmos package and no network, so the program's side of this spec (22-C) can be built and
  tested in its own repository before anything remote exists.

## 6. The change in ma-auto-evals (L2)

Small and local to `experiments/l2/`; no import of cosmos; off unless `COSMOS_STEER_DIR` is set (or the
flag its maintainers give it).

- **Declaring.** When the audit opens the mailbox it writes `program.json` (§5): the kinds it implements,
  and `sandbox` from how `run_python` and `write_scenario` will run in this audit, `null` today.
- **Reading notes.** `l2_task`'s `on_continue` (`agent.py`) already runs between L2's turns and may return
  text that becomes a message to L2. It reads new `note` and `answer` requests and returns them, wrapped
  in a fixed frame: who wrote it, that it is a note from a researcher allowed to direct this audit, and
  that the brief's limits still hold. Several notes are delivered together, oldest first. A line with
  `"via": "cosmos"` that carries text is refused (`no sandbox`) by an audit that runs unsandboxed: the
  plugin's check of §2, repeated where the code runs.
- **Recording.** Each applied request is written with `transcript().info({"event": "l2_steer", "id",
  "kind", "author", "via", "text"}, source="l2")` and added to the audit's ledger, so `report.md` and the
  study's export list them (R11). The audit's `report.json` gains `steered: n`.
- **Controls.** `stop` calls `Audit.interrupt()` once (the existing graceful stop). `pause` sets a flag
  that `run_experiment` waits on before launching and that `on_continue` waits on between turns, with the
  audit's clock stopped while paused. `budget` raises the ledger's total up to `max_budget_usd`.
- **Asking.** A new tool `ask_researcher(question, choices, default, timeout_s)` writes an `ask`, waits
  for an `answer` or the timeout (bounded by the brief; default 5 minutes; the default choice applies on
  timeout), and returns the answer. An answer's `choice` that is not one of the question's is refused.
  Optionally `run_experiment` asks by itself when an experiment's estimated cost is above a threshold in
  the brief (`ask_above_usd`).
- **Replying.** A new tool `reply_researcher(text, note_id)` writes a `say`. What L2 does not say through
  it stays in its transcript only.
- **The local command** of §5.1.
- **Limits are unchanged** (R3): the brief's `allowed_changes`, the budget stops and every tool refusal
  apply to whatever L2 does after a note. A note that asks for something the brief forbids ends in the
  same refusal L2 would get on its own.
- **The sandbox** (package 22-S; spec 20, "The auditor's code runs unsandboxed"): `run_python` and the
  scenario checks of `write_scenario` run with no network, a read-only view of the audit's sources and one
  writable scratch directory, and are refused when the sandbox cannot start. When an audit runs so,
  `program.json` says it, and only then does the audit take text from cosmos. With
  `COSMOS_REQUIRE_SANDBOX=1` in its environment (spec 23 sets it for a launch with a text parameter) the
  audit refuses to start without the sandbox.
- **Tests**: scripted (`--fake`) audits with a mailbox, driven by the local command: a note is delivered
  at the next step and recorded; expired and malformed lines are skipped; pause holds a launch; budget
  cannot pass the local maximum; an unanswered question takes its default; a choice that was not offered
  is refused; `program.json` reports no sandbox for an unsandboxed audit, and such an audit refuses a
  text line marked `"via": "cosmos"` and applies the same text sent locally.

Sarah and John own L2: the frame's wording, where `ask_researcher` is offered, the command's name and the
spec text in `docs/level2-interface.md` are theirs to shape before this is built. John offered in review
(2026-11-15) to build the mailbox reader and the local command; whoever starts says so first, so it is
built once.

## 7. Security

Implements R1 (the six kinds), R2 and R8 (declared on the machine, checked on the machine, stewards named
there), R3 (limits in code), R5 (session only: the request endpoint refuses every token type, with a test
per type), R9 (text scanned in the server and again by the plugin before it reaches the mailbox), R11,
R12, R13 (notes per hour, charged to the ledger), R14 (states, expiry, idempotent by id), R16, R17 (the
plugin verifies each request's signature before anything else; spec 26) and R18 (text from cosmos only
for a program that reported a sandbox: checked by the server as a courtesy, by the plugin before the
mailbox, and by the program before it applies).

Specific to this spec:

- **The frame is not a boundary.** Wrapping a note does not stop the auditor from following it; R3 and R8
  are the protection. The frame exists so the log shows who said what.
- **Notes may not quote uploaded text blindly.** The composer's "quote" action inserts transcript text
  visibly, as text the sender can read before sending; there is no one-click "send this message to the
  auditor" on a transcript message or an agent's answer (R5).
- **The mailbox is local.** Any process of the same user can write to it; that user can already do
  anything the audit can. Other users cannot (0700). The local command (§5.1) is one such process and
  nothing more: it has no network, reads no token and gives nobody a way in that they did not have.
- **`program.json` is believed because it is local too.** It is written by the program the owner started,
  as the owner, in a directory only the owner can write. A server cannot write it or contradict it: the
  server's copy of the declaration is for the page, and the plugin checks R18 against the file it read.
- **Text waits for the sandbox** (R18; spec 20, "The auditor's code runs unsandboxed"). Signing does not
  cover the page that builds what is signed, so until the auditor's code is sandboxed no text from
  cosmos reaches it. With the sandbox a signed note from a steward is still an instruction that directs
  the audit and spends its budget (R8). The applied text is printed in the owner's terminal as well as
  logged.
- **A choice is not text.** An `answer` without `text` is applied only when its `choice` equals one of
  the choices in the program's own `ask` line, compared as whole strings; cosmos' copy of the choices is
  for the card.
- **Questions are untrusted text** from a model: shown as text, scanned, capped, never rendered as
  Markdown with links that leave the app.
- **The long poll** holds no database connection while idle (the same pump pattern as spec 15), and is
  limited to one open poll per run key.
- **Withdrawing** is possible only while `queued`. Once delivered, the record stands.

## 8. Tests

`tests/test_run_requests.py` (every row of §4.2, the permission table of spec 20, expiry, idempotent acks,
the steered count, blind-review bookkeeping, each token type refused, a declaration with text and no
sandbox refused, a note and a free-text answer refused on a run that takes no text, a line sent on the
machine recorded from its ack), `tests/test_steer_mailbox.py` (the plugin against a temp directory: no
declaration before `program.json`, re-check against the declaration, refusal of a kind not declared, an
expired request, a planted fake key, each signature refusal of spec 26 §5.2 before the mailbox is
touched, and R18: with a `program.json` that reports no sandbox, a correctly signed note and a free-text
answer that the test server delivered anyway are refused with `no sandbox` and never reach the mailbox,
a choice that the program did not offer is refused, and each control is delivered), the ma-auto-evals
tests of §6, a browser check of the composer's two
destinations in both themes and at 390 px, and the mock (a scripted audit that answers a note).

## 9. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 22-C | ma-auto-evals: mailbox reader, `program.json`, the local command, controls, `ask_researcher`, record | the file format of §5 only: no cosmos package | M |
| 22-S | ma-auto-evals: the sandbox for `run_python` and `write_scenario`, reported in `program.json` (John and Sarah) | none | M |
| 22-A | Migration, the declaration, request and ask endpoints, long poll, notifications, live events | 21-A, 26-A, 15 | M |
| 22-B | Plugin: mailbox, declaration from `program.json`, long poll, signature check, the R18 check, acks | 21-C, 22-A, 26-B | M |
| 22-D | Web, controls: controls, question card with choices, request states, steered mark, "controls only", blind-review dialog | 22-A, 26-C, redesign 15 and 17 | M |
| 22-E | Web, text: composer destination "To the auditor", "Sign and send", the question card's text field | 22-D | S |

Two releases:

1. **Controls.** 22-C can be built first and alone: it needs nothing from cosmos and is tested with the
   local command. With 22-A, 22-B and 22-D a run is controlled from cosmos: stop, pause, resume, budget,
   answers by choice. 22-A and 22-B carry the text-bearing kinds from the start, refused everywhere
   because no program reports a sandbox.
2. **Text.** 22-E, and nothing else in cosmos, once 22-S is in ma-auto-evals: an audit that runs
   sandboxed reports it, and its run takes notes and free-text answers. No setting brings this forward
   (R18).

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
4. Resolved in review, 2026-11-15 (John): notes and free-text answers from cosmos wait for the auditor's
   sandbox (R18), and the program gets a local command (§5.1), so its side can be built and used before
   the remote parts.
