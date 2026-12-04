# 22 Steering a running audit

Status: proposed 2026-11-12 · Depends on: [20](20-live-steering-security.md) (rules), [21](21-live-runs.md)
(live runs, the run key), [26](26-signed-requests.md) (passkeys: every request but `stop` is signed), spec
15 of the redesign (threads, composer, Inbox, live stream) · Migration:
`0038_run_requests` · Needs a change in ma-auto-evals (§6), to be agreed with Sarah and John · Ships in
two releases (§9): controls first; text from cosmos (`note`, free-text `answer`) only where the program
declared that it cannot become code on the machine (a sandbox, or no model-written code: rule R18)

Not built in cosmos 2.0.0. Built so far, in ma-auto-evals only: the mailbox reader, `program.json`, the
controls, `ask_researcher`, the `l2_steer` record and the local `steer` command (22-C), and the sandbox of §6
with its check command (22-S). Not built: everything on the cosmos side: the migration, endpoints and parser
adapter (22-A), the plugin's side of the mailbox (22-B) and the web controls and text (22-D, 22-E). Steering
from cosmos is not available yet; an audit can be steered only on its own machine, with the local command
(§5.1).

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
  accepts notes, which takes a program that reported a sandbox (R18, §2). Chosen, the composer takes the
  auditor's violet frame and shows one line of facts:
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
  step", "Resume", "Stop and conclude" and, for the owner, "Raise the budget". Each opens a confirmation
  with the ledger's numbers. A control the machine does not accept is absent.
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

1. The run starts with `COSMOS_STEER=1`. The mailbox is a directory (§5): `COSMOS_STEER_DIR` when the
   person set it, else `.cosmos-steer` in the eval's Inspect log directory, which the plugin and the
   program each work out for themselves. Nothing is declared to cosmos yet: the run shows "watch only".
2. The program, when it first reads the mailbox, writes `program.json` there (§5): its process id, the
   kinds it implements, whether the model-written code it runs is sandboxed (R18) and the highest budget
   it will accept.
3. The plugin looks for that file while the run is live and declares steering, once, with the run key
   (`PUT /api/live-runs/{slug}/steer`): `{kinds: [...], text: bool, stewards: [logins], keys: {login:
   [fingerprints]}, nonce, limits: {notes_per_hour, note_chars, max_budget_usd}, program: {name, sandbox}}`
   (`max_budget_usd` is a decimal string, as in `program.json`).
   It declares only for a `program.json` whose `pid` is its own process: an audit is several Inspect
   processes (each epoch runs in a subprocess that inherits the environment), and only the one that
   reads the mailbox steers. `kinds` holds the kinds that the environment allows (rule R2) and the program
   implements. `text` is true only when the program reported a sandbox (R18); when it is false, `note` is
   left out of `kinds` and an `answer` may carry a `choice` only. `max_budget_usd` is the program's
   (`program.json`); without one, `budget` is left out of `kinds`. Stewards, keys and the note limits come
   from the environment and the trust file on the machine (spec 26 §4.3). Cosmos stores the declaration in
   `runs.live.steer`; it is fixed for the life of the run. An owner without a trusted key gets no steering
   for the run, with one line that names the command. A program that never writes `program.json` leaves
   the run "watch only".
4. A person sends a request from the web app. The browser builds the envelope of spec 26 §5.1 (it makes
   the request's `id`) and signs it with the person's passkey. Cosmos checks the session, the same origin,
   the person (owner or steward; admin for `stop`), the kind and `text` against the declaration, the
   limits, the secret scan and the signature (a courtesy: spec 26 §5.3), and stores it `queued`.
5. The plugin's background task long-polls `GET /api/live-runs/{slug}/requests?after=<seq>` with the run
   key (25 s). For each new request it verifies the signature against the keys trusted on the machine
   (spec 26 §5.2), then checks everything else again against what is on the machine: the kind and who
   may send it (`budget`: the owner only), the payload against the kind's closed schema (§3; R1: an
   unknown key or a control character refuses it), the limits, and R18 (a request that carries text is
   refused with `no sandbox` unless the `program.json` it read reported one, whatever cosmos stored or
   sent). An `answer` names its question by the program's own `ask_key`: the plugin finds that question's
   `ask` line in `outbox.jsonl`, refuses the answer with `closed` when the question has an `ask_closed`
   line, and with `not offered` a `choice` that is not, as a whole string, one of the choices in that
   line. A kind the program did not list is refused with `not implemented`. It then
   writes the request to the mailbox's `inbox.jsonl` and acks `delivered`, or acks `refused` with the
   reason.
6. The audit reads the mailbox at the places §6 names, makes the same checks again (the kind, the
   schema, R18, the question and its choices), applies the request, writes it into its Inspect log, and
   appends an entry to `outbox.jsonl`: `applied` with the step, or `refused` with a reason.
7. The plugin posts those acks, and those of lines sent on the machine (§5.1). Cosmos updates the state
   and emits a live event.
8. A request still `queued` after its lifetime (15 minutes by default) is `expired`. The plugin acks an
   expired request it receives late `refused: expired`. Nothing is applied late (R14).

## 3. Request kinds

| Kind | Payload | Who | Applied as | Text (R18) |
| --- | --- | --- | --- | --- |
| `pause` | `{}` | owner, steward | no new experiment is launched; one that is running finishes the epoch it is in and waits before its next, and the auditor waits | no |
| `resume` | `{}` | owner, steward | ends a pause | no |
| `stop` | `{}` | owner, steward, project admin | the audit's graceful stop: the epoch that is running finishes, no other starts, then it concludes | no |
| `budget` | `{usd: "<decimal>"}` (the new total) | owner | the total is raised to `usd`, from the next experiment on; refused when it is not above the current total, or above the program's `max_budget_usd` | no |
| `answer` | `{ask_key, choice}` | owner, steward | the reply to an open question: one of the choices it offered | no |
| `answer` with text | `{ask_key, choice?, text ≤ 2000}` | owner, steward | the reply to an open question that allowed text | yes |
| `note` | `{text ≤ 2000, hypothesis?: <id>}` | owner, steward | a message to the auditor at its next step (`hypothesis`: spec 24's link, the hypothesis' integer id, which the program records and does not read) | yes |

The payloads are closed: these keys and no others, checked by the server, by the plugin and by the
program (R1). `usd` is a decimal string (`"15.00"`), never a float (spec 26 §7); `ask_key` is the key the
program gave its question.

No other kind exists (R1). A second `stop` is not a harder stop: killing a run is done on the machine.
Every kind but `stop` is signed (R17); `stop` can only end a run early and must work from any device.

The rows marked "no" are the controls: they carry nothing a model reads as text, so they work on any run
that declared them. An `answer`'s `choice` is checked on the machine against the choices the program
itself wrote for that question, so it cannot carry other words; a question that is closed takes no
answer, whoever sends it and whichever way (`refused: closed`). The two rows marked "yes" are
text-bearing: cosmos takes them, and the machine accepts them, only on a run whose program reported a
sandbox (R18). On a run without one a question's text field is not shown, even when the auditor allowed
text. A line sent on the machine (§5.1) may be of any kind on any run.

## 4. Contract

### 4.1 Database (`0038_run_requests`)

- `run_requests(id uuid (made by the sender's browser and signed: spec 26 §5.1), run_id → runs ON DELETE
  CASCADE, seq bigint, kind enum run_request_kind, payload jsonb, author_id → users ON DELETE SET NULL,
  in_reply_to → run_asks null (the question an `answer`'s `ask_key` names; set by the server), state enum run_request_state (queued, delivered, applied, refused, expired,
  withdrawn), state_at, expires_at, result jsonb null, signature jsonb null (null only for `stop`),
  key_fingerprint text null, via enum run_request_via (cosmos, local) default cosmos, local_author text
  null, comment_id → comments null ON DELETE SET NULL, created_at)`, unique `(run_id, seq)`. A row with
  `via = local` records a line sent on the machine (§5.1): `author_id` and `signature` are null,
  `local_author` is the operating-system user the program reported (the ack's `author.local`), and its
  state is `applied` or `refused` from the start. `created_at` and `expires_at` are the signed values; the
  server refuses a `created_at` more than two minutes from its own clock and a lifetime over the
  configured one.
- `run_asks(id, run_id → runs ON DELETE CASCADE, ask_key text, text text, choices jsonb, allow_text bool,
  default_choice text null, cost jsonb null, deadline timestamptz null, state enum (open, answered,
  timed_out, withdrawn), answered_by → run_requests null, comment_id → comments null, created_at)`, unique
  `(run_id, ask_key)`.
- `runs.steered` integer default 0: applied requests other than `stop`, applied lines sent on the machine
  included (a refused one is listed and not counted).
- Who is not blind (R12) is recorded in spec 17's `study_reveals`, not in a table of this spec:
  `studies.record_reveal(db, user_id, study, via="live")` when a member opens a live audit of the study
  after "Open anyway", and the same call with `via="steered"` when they send a request (a no-op when a
  row exists; `has_seen` treats every `via` alike, and who steered is in `run_requests.author_id`).
- Project settings gain `steering: {enabled: false}`.

### 4.2 API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| PUT `/api/live-runs/{slug}/steer` | the run key | the declaration of §2 step 3 | 204; the same body again is 204; 409 a different one (it is fixed for the run); 422 `text: true` or `note` in `kinds` without `program.sandbox`, or a shape that does not fit |
| POST `/api/runs/{slug}/requests` | a **session** of the owner or a steward (admin for `stop`) | `{id, kind, payload, created_at, expires_at, signature}` (`signature` absent only for `stop`) | 201 `RunRequest`; 403 not allowed (a steward's `budget` too), or any token, app or agent; 409 the run is not live, declared no steering, does not accept the kind, takes no text (a `note`, or an `answer` with `text`, on a run whose declaration has `text: false`), the question is closed, the `choice` is not one of the question's, or the `id` exists; 422 over a length, a secret pattern, or a signature refused with a reason of spec 26 §5.2; 429 over the note limit |
| DELETE `/api/runs/{slug}/requests/{id}` | its author | | withdraws a `queued` request; 409 once delivered |
| GET `/api/runs/{slug}/requests` | project members | | the run's requests and questions, newest last |
| GET `/api/live-runs/{slug}/requests?after=` | the run key | | long poll, at most 25 s: `{requests: [...]}` |
| POST `/api/live-runs/{slug}/requests/ack` | the run key | `[{id, state: delivered or applied or refused, result?, local?: {kind, payload, author: {local}}}]` | 204. An `applied` or `refused` entry with `local`, for an `id` cosmos does not hold, records a line sent on the machine as a row with `via = local` (its kind one of §3's, its payload of that kind's schema, its text scanned and capped like a note's; an entry that does not fit is skipped). An entry without `local` for an unknown `id` is skipped |
| POST `/api/live-runs/{slug}/asks` | the run key | `{ask_key, text ≤ 2000, choices ≤ 4, allow_text, default_choice?, cost?, timeout_s?}` | 201; the text is scanned |
| POST `/api/live-runs/{slug}/says` | the run key | `{say_key, in_reply_to?, text ≤ 4000}` | 201 a comment by the auditor in the thread; idempotent by `say_key`; the text is scanned |
| POST `/api/live-runs/{slug}/asks/{ask_key}/close` | the run key | `{state: timed_out or withdrawn}` | 204 |

- A note and a question each create a comment in the run's (or its study's) thread, so they are part of
  the thread people already read. The comment is not editable. A note sent on the machine creates one too,
  with no author and the label of §1. A question and a `say` are a model's words: their comments are
  stored and shown as text, not as spec 15's Markdown, so nothing in them becomes a link (22-A adds the
  mark on the comment that the thread reads).
- The audit's log carries each applied request as an `l2_steer` info event (§6). Cosmos' parser reads it
  (an adapter in `ingest/adapters/`, which turns a shape it does not know into a warning, as every adapter
  does) to place the row in the transcript and to check the upload's count against `runs.steered`.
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

ma-auto-evals never imports cosmos. So the plugin and the audit meet in a directory: `COSMOS_STEER_DIR`
when the person set it, else `.cosmos-steer` in the Inspect log directory of the eval that reads it (for
L2, `<audit>/l2/.cosmos-steer`). Both sides work the path out by that one rule; neither tells the other.
The program can also be given the directory with no plugin and no cosmos at all, and steered with its own
command (§5.1): the directory and its three files are the whole interface, whatever carries a request to
it.

Every line of every file is one JSON object with `"schema": "cosmos.steer/1"`. A field not listed here is
not written, and a reader skips a line that has one. Times are RFC 3339 in UTC; ids are UUIDs; amounts are
decimal strings.

**`program.json`**, written once by the program, when it first reads the mailbox:

```json
{"schema": "cosmos.steer/1", "program": "ma-auto-evals/l2", "pid": 48121,
 "started_at": "2026-11-16T09:00:00Z", "kinds": ["pause", "resume", "stop", "budget", "answer"],
 "sandbox": null, "limits": {"max_budget_usd": "25.00"}}
```

- `kinds`: the kinds of §3 the program accepts from cosmos in this run. `note` is listed only with a
  sandbox; a `note` sent on the machine is accepted either way (§5.1).
- `sandbox`: `null`, or `{"kind": "<word>", "network": false, "write": "<path>"}` when the program meets
  R18's first case in this run (every place it runs model-written code, as spec 20 lists them; `kind`
  names the sandbox for people: `docker`, `bwrap`, `sandbox-exec`; `write` is its one writable directory),
  or `{"kind": "none-needed", "network": false}` for R18's second case (no model that can read the text
  can run code on the machine). The program takes this from the code path its tools will use in this run,
  never from a setting alone.
- `limits.max_budget_usd`: the highest total a `budget` request may set, or `null` (then the program
  does not list `budget`). The program reads it from `COSMOS_STEER_MAX_BUDGET_USD` or a flag of its own.
- `pid` and `started_at`: the program's process and when it began to read. The plugin declares only for
  its own process (§2 step 3); the local command uses them to tell whether anyone is reading (§5.1).
- The plugin reads the file once, to declare (§2); a later change is ignored.

**`inbox.jsonl`**, one line per request:

```json
{"schema": "cosmos.steer/1", "id": "<uuid>", "seq": 7, "kind": "answer",
 "payload": {"ask_key": "ask-3", "choice": "Approve"}, "via": "cosmos",
 "author": {"login": "danhelo", "key": "<fingerprint>"},
 "sent_at": "2026-11-16T09:12:00Z", "expires_at": "2026-11-16T09:27:00Z"}
```

- `sent_at` is the envelope's `created_at` (spec 26 §5.1) for a line from cosmos, and the time the local
  command wrote the line for one sent on the machine.
- A line with `"via": "cosmos"` is written by the plugin, only after the signature verified and the
  checks of §2 step 5 passed: the program does not verify the signature again (it runs as the same user
  as the plugin), and it does make the other checks again (§2 step 6).
- A line sent on the machine (§5.1) has `"via": "local"`, `"author": {"local": "<os user>"}`, an `id` and
  the two times its sender made, and no `seq`. Its lifetime is the same 15 minutes.
- `payload` is the kind's payload of §3, nothing more.
- `author.login` of a line from cosmos is a GitHub login (letters, digits and hyphens, 39 characters at
  most) and nothing else: it is shown to the auditor with a note, so it must not be able to carry words.
  A line whose login has another shape is `malformed`.
- Clocks may differ by two minutes. A line whose `sent_at` is further ahead of the program's clock than
  that is not applied (`expired`), so a line stamped in the future cannot wait in a directory for a later
  run; nor is one whose `expires_at` is not after its `sent_at`. A lifetime longer than 15 minutes plus
  those two is `malformed`. Digits in times, amounts and keys are ASCII digits.

**`outbox.jsonl`**, appended by the program:

```json
{"schema": "cosmos.steer/1", "type": "ack", "id": "<uuid>", "state": "applied", "at_step": 14}
{"schema": "cosmos.steer/1", "type": "ack", "id": "<uuid>", "state": "refused", "reason": "expired"}
{"schema": "cosmos.steer/1", "type": "ask", "ask_key": "ask-3", "text": "...", "choices": ["Approve", "Skip"],
 "allow_text": false, "default_choice": "Skip", "cost": {"usd": "4.10"}, "timeout_s": 300,
 "asked_at": "2026-11-16T09:11:00Z"}
{"schema": "cosmos.steer/1", "type": "ask_closed", "ask_key": "ask-3", "state": "answered"}
{"schema": "cosmos.steer/1", "type": "say", "say_key": "say-2", "in_reply_to": "<request id>", "text": "..."}
```

- `ack`: one for every inbox line the program has read, applied or not. `at_step` (an integer: the
  number of the auditor's tool call during or after which it was applied, the `[call N]` of L2's trace)
  only when `applied`; `reason` (one of `expired`, `before start`, `malformed`, `not implemented`, `no
  sandbox`, `closed`, `not offered`, `not a raise`, `over the maximum`, `ended`) only when `refused`.
  `ended` is for a line the program read but can no longer apply because it has ended or is concluding:
  a note that arrived with the auditor's last turn, and every line still unapplied when the program
  finishes. The ack of a
  line sent on the machine also carries `"via": "local"`, `"kind"`, `"payload"` and `"author"`, copied from
  the line, so the plugin can report it (§4.2).
- `ask`: `ask_key` is made by the program and unique in the run; `default_choice`, `cost` and `timeout_s`
  may be `null`; `asked_at` is when the program wrote the question, so a reader can show the time left. `ask_closed.state` is `answered`, `timed_out` or `withdrawn`. `say.in_reply_to` is the
  `id` of the note it answers, or `null`.

**Reading and writing.**

- Whoever finds the directory missing (the plugin, the program or the local command) creates it with
  mode 0700 and its files with 0600. Every reader and writer refuses a directory or a file that is a
  symbolic link, is not owned by its own user, or has a looser mode, and says so in one line. The mailbox
  lies outside every path a sandbox of R18 can read or write, so sandboxed code cannot write a line.
- A line is appended with one `write` on a file opened for appending, under an exclusive lock on that
  file (`flock`). That holds for every writer: the plugin and the local command on `inbox.jsonl`, the
  program on `outbox.jsonl`. Readers take no lock and read only as far as the last newline; what follows
  it is read at the next look. A complete line that is not JSON, is over 16 KB, has an unknown kind or a
  field outside its shape is skipped, with a `refused: malformed` ack when its `id` can be read.
- Nothing is kept only in memory. The program applies no line whose `sent_at` is before its own
  `started_at` or whose `expires_at` has passed, and acks it (`before start`, `expired`), so a line left
  in a directory that is used again is never applied by a later run. After a restart the program reads
  `outbox.jsonl` first and skips every `id` that has an ack; the plugin does the same before it reports.
- The mailbox needs POSIX file modes and `flock`. On Windows steering is off, with one line that says so.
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
python -m experiments.l2.steer budget 15.00
python -m experiments.l2.steer answer <ask_key> <choice> [--text "..."]
python -m experiments.l2.steer status [--json]
```

- The directory is `--dir`, else `COSMOS_STEER_DIR`, else the mailbox of the newest audit under the
  program's own output directory (for L2, the newest `<audit>/l2/.cosmos-steer`). The command applies
  the ownership, mode and link checks of §5.
- It writes one line with `"via": "local"`, a new `id`, `sent_at`, `expires_at` and `author.local` set to
  the operating-system user. No signature: nothing travelled.
- It refuses, before writing, what the program would refuse: no `program.json`, or one whose process
  has ended (nobody is reading: it never leaves a line for a later run); a kind the program does not
  list (a `note` is the exception below); an `answer` to a question that is not open, or with a choice
  that was not offered; a `budget` that is not a raise or is over the maximum.
- A local `note`, and an `answer` with `--text`, are written whether or not the program reported a
  sandbox: R18 is about text that came through cosmos, and whoever can write the mailbox already runs as
  the same user and can do anything the audit can (§7). When the program reported no sandbox the command
  first prints one fixed line, `this audit runs model-written code without a sandbox: send only words you
  wrote yourself`, because text copied from a cosmos page is text from cosmos (spec 20, R18).
- Output and exit codes: `0` and one line `written <id> to <mailbox>` when the line was appended (the
  path tells two audits apart: the command picks the newest); `1` and one line
  naming the reason when it refused; `2` for arguments it cannot read. `status` prints the program
  (`reading` or `ended`), its kinds, sandbox and maximum budget, each open question with its key, choices
  and time left, and the last ten acks; `--json` gives the same as one object. Every string that came from
  the auditor is printed with control characters escaped.
- The program treats a local line as any other: its own limits hold (R3), it is written into the run's
  log (R11) with its author object, and when applied it counts as steered (R12). The limits the plugin
  declared for requests from cosmos (`notes_per_hour`) do not count local lines.
- It needs no cosmos package and no network, so the program's side of this spec (22-C) can be built and
  tested in its own repository before anything remote exists.

## 6. The change in ma-auto-evals (L2)

Small and local to `experiments/l2/`; no import of cosmos; off unless `COSMOS_STEER=1` or
`COSMOS_STEER_DIR` is set (or the flag its maintainers give it). The audit's own process reads the
mailbox; the per-epoch subprocesses do not.

- **Declaring.** At its first look at the mailbox the audit writes `program.json` (§5): its `pid`, the
  kinds it implements, `sandbox` from how its model-written code will run in this audit (`null` today),
  and `limits.max_budget_usd` from `COSMOS_STEER_MAX_BUDGET_USD` (the brief's budget is the starting
  total, not the maximum; with no maximum the audit takes no `budget` request).
- **Where the mailbox is read.** In four places, since L2 spends most of its time inside one tool call:
  `l2_task`'s `on_continue` (`agent.py`), which runs after each turn's tool calls; `run_experiment`,
  before it launches; a running experiment, at the end of each epoch and before the next one; and
  `ask_researcher`, while it waits. A request lives 15 minutes and an experiment can run for longer, so
  without the look at each epoch's end a request sent during one would expire unread (found in review of
  ma-auto-evals PR 56). A "step" is one tool call of L2, numbered as
  its trace numbers them (`[call N]`); `at_step` is the number of the call during or after which a line
  was applied.
- **Reading notes.** `on_continue` may return text that becomes a message to L2. It returns new `note`
  and text `answer` lines, wrapped in a fixed frame: who wrote it, that it is a note from a researcher
  allowed to direct this audit, and that the brief's limits still hold. Several notes are delivered
  together, oldest first. A line with `"via": "cosmos"` that carries text is refused (`no sandbox`) by an
  audit that runs unsandboxed: the plugin's check of §2, repeated where the code runs. Each applied text
  is printed in the terminal first, with anything unprintable escaped.
- **Recording.** Each applied request is written with `transcript().info({"event": "l2_steer", "version":
  1, "id": str, "kind": str, "via": "cosmos" or "local", "author": the inbox line's author object, "text":
  str or None, "payload": the line's payload, "at_step": int}, source="l2")` and added to the audit's
  ledger, so `report.md` and the study's export list them (R11). The audit's `report.json` gains
  `steered: n` (applied lines other than `stop`). `l2_steer` joins the events cosmos reads, in
  ma-auto-evals' `AGENTS.md` ("The contract cosmos reads").
- **Controls.** `stop` is the graceful stop, with its reason and sender recorded: the epoch that is
  running finishes, no other epoch and no new experiment starts, then L2 concludes (a stop by hand needs a
  second Ctrl-C to end a running experiment; whoever sends a request may be nowhere near the terminal).
  `pause` sets a flag that `run_experiment` waits on before launching and before each epoch, and that
  `on_continue` waits on between turns, with the audit's clock stopped while paused; an experiment that
  is already running finishes the epoch it is in and waits before its next one.
  `budget` raises the ledger's total to `usd`, refused when `usd` is not above the current total or is
  above the maximum. The raise counts from the next experiment (one that is running keeps the budget it
  was launched with), and L2's own token backstop, which is set once from the brief's budget today, is
  raised with it, or the raise would stop at the old budget's tokens. Closing turns L2 used past the
  old total (ma-auto-evals' "an audit is always ended") are not counted against the new one.
- **Asking.** A new tool `ask_researcher(question, choices, default, timeout_s, allow_text=False,
  cost_usd=None)` writes an `ask` with a key it makes (`ask-<n>`), waits for an `answer` or the timeout
  (bounded by the brief; default 5 minutes; the default choice applies on timeout), writes `ask_closed`
  and returns the answer. An answer whose `choice` is not one of the question's is refused (`not
  offered`), and so is any answer after the question closed (`closed`), from cosmos or from the machine:
  the first answer applied wins. Optionally `run_experiment` asks by itself when an experiment's
  estimated cost is above a threshold in the brief (`ask_above_usd`).
- **Replying.** A new tool `reply_researcher(text, note_id)` writes a `say`. What L2 does not say through
  it stays in its transcript only.
- **The local command** of §5.1.
- **Limits are unchanged** (R3): the brief's `allowed_changes`, the budget stops and every tool refusal
  apply to whatever L2 does after a note. A note that asks for something the brief forbids ends in the
  same refusal L2 would get on its own.
- **The sandbox** (package 22-S; spec 20, R18 and "The auditor's code runs unsandboxed"). `sandbox` may
  be reported only when every place L2's model-written code runs is inside it: `run_python`; the check of
  a written scenario; the import of a written scenario into the audit's process to build variants
  (`written.load_file`); and the per-epoch subprocess that runs it, which today holds the provider's key.
  An audit whose brief does not allow written scenarios needs only `run_python` there, and says so by
  refusing `write_scenario`. `run_python` reads the interpreter's environment and the audit's sources and
  writes one named directory (its figures go there, or are copied out of it); it reads nothing else of
  the checkout (no `.env`). The tool is refused, not run outside, when the sandbox cannot start. 22-S
  also ships a check command that exits 0 only when that sandbox starts on this machine (spec 23 §2's
  `sandbox_check`). With `COSMOS_REQUIRE_SANDBOX=1` in its environment (spec 23 sets it for a launch with
  a text parameter) the audit refuses to start unless it will report a sandbox.
  As built (ma-auto-evals PR 57): `run_python` and the check of a written scenario run in the sandbox
  (bubblewrap on Linux, `sandbox-exec` on macOS; no Docker backend yet); the import of a written scenario
  and the per-epoch subprocess do not. So an audit reports a sandbox only when it has one, its brief does
  not allow written scenarios, and it has none to import (an analysis-only audit imports those of the
  audit it reads). The mailbox must lie outside every path a sandboxed run reads, the interpreter's
  directories included, or the audit does not start. On macOS the code can list the names, never the
  files, in `/` and in the audit directory (the system's loader and `getcwd` must open them). Sandboxing
  the epoch needs a proxy for the provider, and is open.
  Two rules added in review of PRs 56 and 57. **A steered audit whose L2 is a model starts only when it
  will report a sandbox**: the mailbox belongs to the user the audit runs as, so unsandboxed code that L2
  writes could append a line that reads as sent on the machine (raise its own budget to the maximum,
  answer its own question); file modes do not help against the same user. Steering therefore turns the
  sandbox on, and the brief must leave written scenarios out. A scripted L2 writes no code and can be
  steered without one. **The sandbox is the default for any audit that calls a provider** (a model as L2,
  or live runs), and such an audit does not start when the sandbox does not hold on the machine;
  `--no-sandbox` is the explicit way out, refused for a steered audit and with `COSMOS_REQUIRE_SANDBOX=1`.
  Where the provider's key is attached by a network proxy rather than held in the environment, removing
  the key from the code's environment does not keep that code from the provider; only the sandbox's lack
  of network does.
- **Tests**: scripted (`--fake`) audits with a mailbox, driven by the local command: a note is delivered
  at the next step and recorded; an expired line, a line older than the audit and a malformed line are
  acked and not applied, also after a restart; a line with a key outside its kind's schema is refused;
  pause holds a launch, and the next epoch of a running experiment; a stop sent during an epoch is read
  at its end and ends the experiment there; a steered audit whose L2 is a model does not start without a
  sandbox, and code in the sandbox cannot write or list the mailbox; a budget below the total or over the
  maximum is refused, and a raise lifts the
  token backstop; an unanswered question takes its default; a choice that was not offered and a second
  answer are refused; the command refuses when no audit is reading; `program.json` reports no sandbox
  for an unsandboxed audit, and such an audit refuses a text line marked `"via": "cosmos"` and applies
  the same text sent locally; with `COSMOS_REQUIRE_SANDBOX=1` it does not start.

Sarah and John own L2: the frame's wording, where `ask_researcher` is offered, the command's name and the
spec text in `docs/level2-interface.md` are theirs to shape before this is built. John offered in review
(2026-11-15) to build the mailbox reader and the local command; whoever starts says so first, so it is
built once.

## 7. Security

Implements R1 (the six kinds), R2 and R8 (declared on the machine, checked on the machine, stewards named
there), R3 (limits in code), R5 (session only: the request endpoint refuses every token type, with a test
per type), R9 (text scanned in the server and again by the plugin before it reaches the mailbox), R11,
R12, R13 (notes per hour, charged to the ledger), R14 (states, expiry, idempotent by id), R16, R17 (the
plugin verifies each request's signature before anything else, then that its author may send that kind:
`budget` is the owner's alone; spec 26 §5.2) and R18 (text from cosmos only for a program that reported
a sandbox: checked by the server as a courtesy, by the plugin before the mailbox, and by the program
before it applies).

Specific to this spec:

- **The frame is not a boundary.** Wrapping a note does not stop the auditor from following it; R3 and R8
  are the protection. The frame exists so the log shows who said what.
- **Notes may not quote uploaded text blindly.** The composer's "quote" action inserts transcript text
  visibly, as text the sender can read before sending; there is no one-click "send this message to the
  auditor" on a transcript message or an agent's answer (R5).
- **The mailbox is local.** Any process of the same user can write to it; that user can already do
  anything the audit can. Other users cannot (0700), and every reader and writer (the program, the
  plugin, the local command) first checks that the directory and its files are the user's own, no looser
  than 0700 and 0600, and not symbolic links, and refuses the mailbox otherwise (§5). The local command
  (§5.1) is one such process and nothing more: it has no network, reads no token and gives nobody a way
  in that they did not have.
- **A payload is a closed shape** (R1). The server, the plugin and the program each check a request
  against the one schema of its kind (§3): an unknown key, a wrong type, an amount that is not a decimal
  string, or a control character other than a newline or a tab refuses the whole request (`malformed`).
  Nothing in a payload is ever a path, a flag or a format string.
- **`program.json` is believed because it is local too.** It is written by the program the owner started,
  as the owner, in a directory only the owner can write. A server cannot write it or contradict it: the
  server's copy of the declaration is for the page, and the plugin checks R18 against the file it read.
- **Text waits for the sandbox** (R18; spec 20, "The auditor's code runs unsandboxed"). Signing does not
  cover the page that builds what is signed, so no text from cosmos reaches a program until it declares that
  the text cannot become code on the machine (a sandbox, or no model-written code). With the sandbox a
  signed note from a steward is still an instruction that directs the audit and spends its budget (R8). The
  applied text is printed in the owner's terminal as well as logged.
- **A choice is not text.** An `answer` without `text` is applied only when its `ask_key` names a
  question the program itself asked and has not closed (its own `ask` line in `outbox.jsonl`) and its
  `choice` equals one of that line's choices, compared as whole strings; otherwise it is refused (`not
  offered`, `closed`). cosmos' copy of the question is for the card.
- **Questions and `say` lines are untrusted text** from a model: stored and shown as text, never as
  Markdown (§4.2), scanned, capped, and printed on a terminal with control characters escaped.
- **The long poll** holds no database connection while idle (the same pump pattern as spec 15), and is
  limited to one open poll per run key.
- **Withdrawing** is possible only while `queued`. Once delivered, the record stands.

## 8. Tests

`tests/test_run_requests.py` (every row of §4.2, the permission table of spec 20 including a steward's
`budget` refused with 403, a payload with an unknown key, a wrong type or a control character refused with
422 for each kind, expiry, idempotent acks, the steered count, blind-review bookkeeping, each token type
refused, a declaration with text and no sandbox refused, a note and a free-text answer refused on a run that
takes no text, an answer to a closed question refused, a question and a `say` line stored and served as
text, a line sent on the machine recorded from its ack), `tests/test_steer_mailbox.py` (the plugin against a
temp directory: no declaration before `program.json`, none for a `program.json` whose `pid` is another
process, a mailbox that is a symbolic link, belongs to another user or is group-readable refused, re-check
against the declaration, refusal of a kind not declared, an expired request, a planted fake key, each
signature refusal of spec 26 §5.2 before the mailbox is touched, a correctly signed `budget` from a steward
refused with `not allowed`, a correctly signed payload with an unknown key refused with `malformed`, and
R18: with a `program.json` that reports no sandbox, a correctly signed note and a free-text answer that the
test server delivered anyway are refused with `no sandbox` and never reach the mailbox, a choice that the
program did not offer is refused, and each control is delivered), `tests/test_ingest_l2_steer.py` (the
parser reads `l2_steer` events into the run's requests, and an unknown version or a malformed one becomes a
warning), the ma-auto-evals tests of §6 (among them a restart: lines written before the new `started_at` are
acked `before start` and never applied), a browser check of the composer's two destinations in both themes
and at 390 px, and the mock (a scripted audit that answers a note).

## 9. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 22-C | ma-auto-evals: mailbox reader, `program.json`, the local command, controls, `ask_researcher`, the `l2_steer` record and its entry in AGENTS.md's contract. Built: [ma-auto-evals PR 56](https://github.com/wlanderson0/ma-auto-evals/pull/56) | the file format of §5 only: no cosmos package | M |
| 22-S | ma-auto-evals: the sandbox for `run_python` and the scenario check (§6, "As built"), its check command, reported in `program.json`. Built: [ma-auto-evals PR 57](https://github.com/wlanderson0/ma-auto-evals/pull/57), stacked on 22-C | none | M |
| 22-A | Migration, the declaration, request and ask endpoints, long poll, notifications, live events, the parser's `l2_steer` adapter | 21-A, 26-A, 15 | M |
| 22-B | Plugin: mailbox, declaration from `program.json`, long poll, signature check, the R18 check, acks | 21-C, 22-A, 26-B | M |
| 22-D | Web, controls: controls, question card with choices, request states, steered mark, "controls only", blind-review dialog | 22-A, 26-C, redesign 15 and 17 | M |
| 22-E | Web, text: composer destination "To the auditor", "Sign and send", the question card's text field | 22-D; ships only once 22-S is in ma-auto-evals | S |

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
