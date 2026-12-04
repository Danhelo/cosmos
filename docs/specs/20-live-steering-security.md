# 20 Live runs and steering: overview, permissions and threat model

Status: proposed 2026-11-12 · Depends on: nothing (it is rules, not code) · Migration: none

Rules, not code. Built so far in cosmos 2.0.0, and kept to these rules: live runs (21-A, 21-B, 21-C and
minimal live state on the run and sample pages, off by default) and passkeys with the trust file on the
machine (26-A, 26-B, off by default); in ma-auto-evals, the steering mailbox, the local `steer` command and
the sandbox of spec 22 §5-§6. Not built: steering from cosmos (22), the runner and launches (23), hypotheses
and watches (24), forks and the auditor's seat (25), the passkey pages and signed requests (26-C, 26-D).

Specs 21 to 26 make cosmos two-way: a run is visible while it runs (21), people can talk to the L2 auditor
and control a run (22), launch new runs from cosmos (23), keep hypotheses and watches (24), fork a
transcript or sit in the auditor's seat (25), and sign what they send with a passkey (26). This spec holds
what they share: the words, who may do what, the threats and the rules that answer them. A spec in this
group may not weaken a rule here; a reviewer checks each of them against the "Rules" section.

## Why this needs its own spec

Until now cosmos only received files. The worst a break-in could do was read transcripts. After 22 and 23,
something typed into a web page can change what a program does on a researcher's machine, with the
researcher's API keys and money. Three facts make that sharper than it sounds:

1. **A note to the L2 auditor is close to shell access.** L2 has `run_python` and `write_scenario`
   (`experiments/l2/tools.py` in ma-auto-evals): it writes and runs code on the machine the audit runs on.
   Whoever may write to L2 can ask it to. So the permission to steer is granted like access to that machine,
   not like the permission to comment.
2. **Uploaded content is attacker-controlled text.** Transcripts are model output; manifests are uploaded
   JSON. Today cosmos turns a manifest's `argv` into the "Reproduce" command for a person to read
   (`src/cosmos/reproduce.py`). If a runner executed such a line, an uploader could run commands on a
   teammate's machine. Nothing a runner executes may be built from uploaded text.
3. **Agents read transcripts.** A project agent that reads a transcript can be told by that transcript to
   act. If an agent could steer or launch, a target model's output would be one hop from spending money.

## Words

- **Live run**: a run cosmos knows about before its files are uploaded. Its status is `running`.
- **The stream** (up): events a running eval sends to cosmos (21).
- **Request** (down): one typed message from a person to a running program: a note, a control, an answer,
  a launch. Requests are the only thing that travels down (22, 23).
- **Text-bearing request**: a request whose payload holds free text that a model will read: a `note`, an
  `answer` with `text`, a launch with a recipe parameter of type `text`. Every other request is a
  **control**: `stop`, `pause`, `resume`, `budget`, and an `answer` that only picks one of the choices the
  auditor offered. The two are treated differently (R18).
- **Local line**: a request the owner gives the program on the machine itself, with the program's own
  command (22 §5.1). It never passes through cosmos.
- **Owner**: the person whose token opened the live run or registered the runner. Their keys pay.
- **Steward**: a person the owner named, when the run started, as allowed to steer it.
- **Runner**: `cosmos runner`, a process a researcher starts in their checkout that takes launch requests (23).
- **The auditor**: the L1 or L2 auditor of the run. Never called an agent in the UI: "agent" already means
  the models in a transcript, project agents and connected apps (the redesign brief keeps these apart).

## Who may do what

| Action | Viewer | Uploader | Project admin | Steward of that run | Owner |
| --- | --- | --- | --- | --- | --- |
| See a live run | yes | yes | yes | yes | yes |
| Comment on it (sample-level threads while live) | yes | yes | yes | yes | yes |
| Open a live run, send its events | no | yes | yes | n/a | yes |
| Stop a run (graceful) | no | no | yes | yes | yes |
| Pause, resume, answer the auditor by choice | no | no | no | yes | yes |
| Raise the budget (up to the maximum set on the machine) | no | no | no | no | yes |
| Send a note, answer the auditor in free text: only on a run whose program declared a sandbox, or that it runs no model-written code (R18) | no | no | no | yes | yes |
| Ask a runner to launch | no | yes (waits for the runner's owner) | yes (waits) | n/a | yes (runs within the local caps) |
| Approve someone else's launch request | no | no | no | no | yes |

- A project admin can stop, because stopping only costs the owner the rest of the run. An admin cannot
  steer or launch on someone else's keys.
- Stewards are named by the owner on the machine, when the run starts (`COSMOS_STEER_STEWARDS`, or the
  runner's config). They cannot be added from the web. An empty list means the owner alone.
- Raising the budget is the owner's alone: it spends the owner's money. The machine checks the author of
  each kind, not only that the signer is the owner or a steward (26 §5.2).
- A launch with a text parameter is text-bearing: it is offered only for a recipe whose program passes
  its sandbox check on the runner's machine (R18, 23 §2).
- Share links, OAuth apps (MCP), agent tokens and API tokens can never send a request. A request sent
  through cosmos needs a signed-in browser session of a person and, for every kind but `stop`, a signature
  made with that person's passkey, which the machine checks against keys its owner trusted there (R17,
  spec 26). A local line needs neither: whoever can write it already runs as the owner on that machine.

## Threats and the rules that answer them

| # | Threat | Rule |
| --- | --- | --- |
| T1 | A stolen session or a compromised cosmos server sends requests | R17, then R1, R2, R3, R4 |
| T2 | A transcript or an upload instructs an agent, which then steers or launches | R5 |
| T3 | An uploaded manifest or a web form smuggles a command to a runner | R6, R7 |
| T4 | A teammate with comment rights reaches code execution through L2 | R2, R8 |
| T5 | Secrets leave the machine in live events before any whole-file scan | R9 |
| T6 | A leaked upload token reads another run's notes or injects events | R10 |
| T7 | Steering silently changes results that are later read as untouched | R11, R12 |
| T8 | Floods: events that fill the disk, notes that burn budget | R13 |
| T9 | A note written at 10:00 lands at 15:00 in a different situation | R14 |
| T10 | A live run leaks through a share link, the MCP server or the SSE stream | R15 |
| T11 | Installing the plugin turns streaming or steering on by accident | R16 |
| T12 | A server serving altered page code (or a script injected into the page) changes a note between typing and signing | R18, then R11 and R4 (terminal mode) |
| T13 | The auditor runs model-written code unsandboxed, whoever prompted it | outside cosmos: "The auditor's code runs unsandboxed" below |

## Rules

**R1 Requests are typed.** A request is one of a fixed list of kinds with a schema (22 §3, 23 §2). No kind
carries code, a shell line, a path outside the run folder, an environment variable or a URL to fetch. Free
text exists only in `note`, `answer` and a recipe parameter declared as text, and is capped (2,000
characters). Where it may travel at all is R18's. Each kind's payload is a closed schema that the machine
checks: a key the schema does not list refuses the request, an `id` is a UUID, a time is RFC 3339, an amount
is a decimal string, and only the listed fields reach the program. So no control carries words: a field
another spec adds to a payload (24's `hypothesis` on a note) is added to that kind's schema, with its type.
Every string the machine receives is refused when it holds a control character other than a newline or a tab
(the bidirectional overrides count as control characters), and whatever the machine prints (a text before it
is applied, a question in the local command) is printed with anything unprintable escaped, so the terminal
shows what is applied.

**R2 The machine decides.** What a run or a runner accepts is declared locally when it starts: the kinds,
the stewards, the caps (budget, launches a day, notes an hour). Cosmos stores a copy to show and to refuse
early, but the program checks every request against its own copy and refuses what does not fit. Nothing
sent from cosmos can widen it.

**R3 Caps are enforced in code, not in prompts.** A note is advice to the auditor. The brief's
`allowed_changes`, the budget ledger and the tool refusals stay exactly as they are; a note cannot raise a
budget, add an allowed change or switch a tool on. Raising the budget is its own request kind, bounded by a
local maximum.

**R4 Spending other people's money needs their yes.** A launch asked by anyone but the runner's owner waits
for the owner. The runner can also be started with `--confirm terminal`, where every launch waits for a
keypress on the machine: the setting for anyone who does not want to trust the server at all.

**R5 People send requests; agents propose.** The request endpoints accept a session cookie only, with the
same-origin check cosmos already applies to cookie writes (`auth.check_same_origin`). A project agent or a
connected app may post a *proposal* (a draft request shown in a thread). It becomes a request only when a
person with the right to send it presses the button, and the dialog shows the exact text and cost that will
be sent. The MCP server gets no steering or launch tool.

**R6 Runners run recipes, never commands.** A recipe is a named argv template in a file committed to the
researcher's repository (`cosmos-runner.toml`). A request names a recipe and gives values for its declared
parameters. Each value is checked against its declared type (an enum, an integer range, a pattern-limited
word, capped text) and substituted as one argv element. There is no shell. `reproduce.py` stays what it
is: text for a person to read and copy.

**R7 Runners run the code that is checked out.** By default a launch runs the runner's current `HEAD` and
refuses a dirty tree. A request may name a commit only when the runner's config allows it, and only a
commit that is an ancestor of a configured remote branch (default `origin/main`), run in a fresh git
worktree. A runner never fetches a ref it is told to, and never applies a patch.

**R8 Steering is granted like machine access.** The permission to send notes is the owner's and the
stewards', named on the machine (R2). The UI says so where stewards are shown: "can direct the auditor,
which runs code on <owner>'s machine".

**R9 Both sides scan every batch.** The plugin scans each event before it leaves; the server scans each
batch it receives (`cosmos.scan`, the same patterns as uploads). A hit drops the batch, ends that sample's
stream, and names the file and the pattern, never the match. Notes, answers and recipe text parameters are
scanned the same way in the browser's request and again on the machine. The whole-file scan of the final
upload is unchanged.

**R10 A live run has its own key.** Opening a live run returns a run key (`cosk_…`) that can append events
to that run and read that run's requests, nothing else, and stops working when the run ends. An upload
token alone cannot read requests. The key is added to `scan.py`, is never logged, and lives only in the
environment of the run's processes. Runners have their own token kind (`cosr_…`), bound to one user and
one project, revocable in the web app.

**R11 Everything a person sends becomes evidence.** A request that is applied is written into the run's own
Inspect log by the program that applied it (who, when, kind, text), so the record survives without cosmos.
Cosmos shows it in the transcript with the person's name. A local line is recorded the same way, as sent
on the machine by its operating-system user, and shown so.

**R12 Steered is a visible fact.** A run that applied any request other than `stop` (a local line counts)
carries a `steered` mark with a count, shown wherever the run or its study is listed and in every table that counts its
samples. Filters default to showing the mark, never to hiding it. A person who steered an audit, or opened
it while it was live, is not blind to its claims: blind review records that, and reviewer accuracy leaves
their answers on that study out (spec 12's q₀ and q₁ count only blind answers).

**R13 Everything has a ceiling.** Events: bytes per sample and per run, counted against the project quota
while live. Notes: per run per hour, and each note's model call is charged to the same budget ledger.
Launches: per runner per day, and a cost ceiling per launch, both local. Watches: per person. The numbers
are in the specs and all are configurable down.

**R14 Requests expire and say where they are.** Each request has a state the sender can see: queued,
delivered to the machine, applied (with the step it was read at), refused (with the reason), expired. A
request not delivered within its lifetime (default 15 minutes; launches 24 hours) expires and is never
applied late. Delivery is idempotent by request id.

**R15 Live is members-only.** A live run is not reachable through share links (they start working when the
run is `ready`), and its provisional data is not served to OAuth apps or agent tokens until then, unless
the project admin turns `live for agents` on. `/api/live` takes only a session (spec 15). Requests are
never part of any shared or agent-visible payload.

**R16 Off until switched on, twice.** Streaming needs `COSMOS_STREAM=1` on the machine. Steering needs
`COSMOS_STEER=1` on the machine *and* the project setting `steering.enabled` (default off). Launching
needs a runner someone started *and* `launches.enabled` (default off). A site admin can switch each off for
the whole server (`COSMOS_LIVE_RUNS`, `COSMOS_STEERING`, `COSMOS_LAUNCHES`). A run that did not opt in
shows "watch only" where the composer would be.

**R17 Requests are signed by a person's passkey and checked on the machine.** Every request that travels
to a machine, except `stop`, carries a WebAuthn signature over its exact content, its target, the target's
nonce and its expiry, made in the sender's browser. The plugin or runner verifies it against public keys
the machine's owner trusted on that machine (`cosmos keys trust`, comparing a fingerprint), and refuses
anything else; there is no unsigned fallback and no setting that turns verification off while steering or
launching is on. The server holds public keys only. Approving another person's launch is the runner's
owner signing that launch. Spec 26 is the contract.

**R18 Text from cosmos reaches a program only where it cannot become code on the machine: a sandbox, or
no model-written code.** A passkey signs a hash,
and the page that builds the hash comes from the server, so a changed server or a script injected into the
page can change the text a person signs (T12); the terminal line and the log (R11) show it only afterwards.
An auditor that runs code as the owner turns such a text into code on the owner's machine. So a machine
accepts a text-bearing request that came through cosmos only when the program that will read it has
declared, on the machine, that the text cannot become code there. That holds in two cases, and the
program says which:

- **Sandboxed.** Every place where the program runs code that a model wrote, for every model that can
  read the text (the auditor, and a target model with real tools), runs in a sandbox with: no network;
  read access to the Python environment it needs and to the audit's own sources, and to nothing else of
  the home directory or the checkout (no `.env`, no keys, no SSH directory); one writable directory that
  the program names; and no fallback to running outside when the sandbox cannot start. For L2 that is
  `run_python`, the check of a written scenario, the import of a written scenario in the audit's own
  process and the subprocess that runs it (22 §6). A program that sandboxes some of these and not others
  is not sandboxed.
- **No model-written code.** No model that can read the text can run code, write a file or reach the
  network on the machine (its tools are simulated). The program declares this itself (`none-needed`, 22
  §5), from the code path it will use; it is not a setting, and a recipe file cannot assert it for the
  program (23 §2).

Without that declaration the text-bearing kinds are not declared to cosmos, the composer's "To the
auditor" and free-text answer fields are absent, a text recipe is not offered, and the plugin or runner
refuses one that arrives anyway (`refused: no sandbox`), whatever the server stored. This is a
precondition, checked on the machine (R2) by the plugin or runner and again by the program; no setting on
the server, in the project or on the machine turns it off.

Controls do not wait for the sandbox: `stop`, `pause`, `resume`, an `answer` whose `choice` is one of the
choices the machine itself recorded for that question, `budget` up to the local maximum, and a launch
whose parameters are all enums, numbers and checked words (23 §2). The worst a changed page or server can
do with them is stop or pause a run, pick another of the offered choices, spend up to a cap that was set
on the machine, or start a recipe with other values inside the ranges its file declares.

A local line (22 §5.1) does not wait either: it is typed by the owner on the machine, and no server is in
its path. That holds for words the owner wrote. Text copied out of a cosmos page (a hypothesis, a
teammate's comment, a command) is text from cosmos however it is carried, and pasting it into the local
command hands it to an unsandboxed auditor all the same: the command says so in one fixed line when the
program reported no sandbox, and no page of cosmos offers the local command as a way to pass its text on.

## The auditor's code runs unsandboxed

This is a property of ma-auto-evals today, with or without cosmos, and it sets how much every rule above
has to carry. L2's `run_python` runs model-written code as the researcher's user (`python -I`, API keys
blanked from its environment, nothing else held back: `experiments/l2/workspace.py`), and `write_scenario`
writes code that is then imported into the audit's own process and run again in each epoch's subprocess,
which holds the model provider's key (`experiments/l2/written.py`). The auditor also reads transcripts
written by the models it audits, so text from a target model can already reach a program that executes
code.

- Asked of ma-auto-evals' maintainers (Sarah, John), independent of this group of specs: run every one of
  those places in the sandbox R18 defines (an Inspect sandbox environment, or `bwrap` / `sandbox-exec`
  where there is no Docker), refuse the tool when the sandbox cannot start, and record in the audit's
  report which was used. An audit whose brief does not allow written scenarios needs only `run_python`
  there. It is worth having with no cosmos involved, and John has taken it up (package 22-S).
- It is the precondition for text from cosmos (R18), not only a recommendation. Until an audit runs
  sandboxed, steering it from cosmos means the controls: stop, pause and resume, answers by choice, the
  budget up to the local cap. Notes, free-text answers and text launch parameters stay off on the machine.
  The owner can still write their own words to the auditor from the machine itself (22 §5.1). The
  project's steering setting and step 5 of the setup walkthrough (26 §2.1) carry one fixed line that says
  so: "Notes reach the auditor only when its code runs in a sandbox. Controls work without one."
- With the sandbox, T12's worst case is "a misled audit that the log shows", not "code as the owner".
  R8 still holds: a note directs the audit and spends its budget, so steering stays with the owner and
  named stewards. Widening who may steer (open question 3) is a separate decision.

## What is deliberately not protected

- The owner against themselves: a note they write is applied.
- A steward who turns hostile: R8 says what a steward is. Stopping the process ends it.
- A compromised machine: cosmos cannot help there.
- A compromised server reading live events: the same exposure as uploads have today.
- A compromised server cannot forge, alter or replay a request (R17). What it can still do: withhold,
  delay within the lifetime or reorder requests; send `stop`; and serve altered page code that changes
  what a person signs (T12). The last is bounded by R18 (changed text reaches only an auditor whose code
  is sandboxed: it can mislead an audit, which the log then shows, and cannot run code as the owner;
  a changed control can stop or pause a run, pick another offered choice, spend up to the local cap or
  start a recipe with other values inside its declared ranges),
  R1 (typed), R2 and R3 (local caps), R6 and R7 (recipes on checked-out code), R11 (the applied text is
  printed on the machine and written to the log) and, for launches, R4's terminal confirmation. The honest
  summary for a self-hoster: forging a request needs the person's device or a page they loaded from a
  server that was changed, not a database row or a cookie, and even then no text reaches a program that
  runs code as them.
- A key trusted by mistake. Trust is the owner's act on the machine; nothing in cosmos can undo or check it.
- A server that was already changed when a key was enrolled. The page shows the new key's fingerprint and
  the machine fetches the key from the same server, so a server that swaps the key at that moment shows
  the owner two matching fingerprints of a key it holds. R17 holds for keys enrolled while the server was
  honest; a team that cannot assume that compares the fingerprint with the person over another channel,
  as it does for a steward (26 §2.2). R18 bounds what such a key could do: controls, not text to an
  unsandboxed auditor.

## Fit with the redesign (specs 14 to 19)

The redesign's rules apply to every page in specs 21 to 26. The points that need care:

1. **Fewer controls.** No new page-level buttons. Steering lives in the thread composer of a live run and
   in the command palette ("Stop this run", "Raise the budget", "Re-run with a change"). A launch is a
   palette action and one item in the overflow menu.
2. **Talking to the auditor must not look like commenting.** The composer has two destinations, chosen by
   a segmented control above the text: "Thread" (default) and "To the auditor". The second frames the
   composer in the auditor's violet, names who runs the audit and what is left of the budget, and carries
   one fixed line: "Recorded in the run. May change its results." It never sends on Enter alone
   (⌘/Ctrl+Enter). `@` does not address the auditor. "To the auditor" exists only on a run that accepts
   notes (R18).
3. **Cosmos never writes sentences.** Live status is counts and marks. The auditor's replies and questions
   are authored text: serif, with its byline. A person's note in the transcript carries their name.
   Request states are fixed labels ("delivered", "read at step 14", "expired").
4. **Honest latency.** The auditor may be inside a 20-minute experiment. A note shows its state (R14) until
   it is read; nothing animates while it waits; no "typing" indicator exists because none would be true.
5. **One live indicator.** A live run's teal mark is the page's one moving thing. An auditor waiting for an
   answer is shown by the Inbox count and a notice-coloured row, not by motion.
6. **Human first.** R12's blind-review consequence is stated before a person opens a live audit they have
   been asked to review blind: a dialog with "Review first" and "Open anyway".
7. **Nothing optimistic.** A control is enabled only when the machine is connected and accepts that kind.
   Otherwise it is absent and Details says why ("watch only", "controls only · notes need the auditor's
   sandbox", "runner offline since 14:02").
8. **Money is shown as the ledger's numbers** in every confirmation: spent, budget, the request's ceiling.
9. **Phone.** Watching and notes work at 390 px. Launch dialogs work but default to "ask me on the machine"
   when the runner is in terminal-confirm mode.
10. **Mock mode and share links** show live pages read-only with a scripted run; no composer.

## Acceptance for the group

- Each of specs 21 to 26 has a "Security" section that names the rules it implements, and a test for each.
- A test suite `tests/test_steering_rules.py` holds one test per rule that is checkable on the server (R1,
  R5, R9, R10, R13, R14, R15, R16, and the server's early refusals of R18: a declaration with text and no
  sandbox, a text-bearing request to a run that declared none), and the plugin's and runner's tests hold
  the rest (R1's closed schemas: an unknown payload key or a control character refuses the request; R2,
  R3, R4, R6, R7; R17: an unsigned, altered, replayed, expired or untrusted-key request is refused by the
  machine even when the test server accepted it; R18: a correctly signed note or free-text answer is
  refused by the machine when its program declared no sandbox, and a correctly signed text launch when
  the recipe's sandbox check fails, even when the test server accepted and delivered it, and each control
  is still applied).
- `scripts/smoke_stack.py` proves that every request endpoint refuses an API token, an agent token, an
  OAuth token and a share token.

## Open questions

1. Should a project admin be able to see the text of notes on a run they do not steward? Proposed: yes.
   Notes are part of the run's record (R11), and the record is the project's.
2. Resolved 2026-11-12 (Daniel): requests are signed with a passkey from the first release of steering.
   R17 and spec 26.
3. Stewards from the web: is naming them only on the machine too strict for a team that shares one audit
   box? Proposed: keep it strict for the first release and revisit with use.
4. Resolved in review, 2026-11-15 (John): the sandbox is a precondition for text from cosmos, not a
   recommendation (R18). Controls and the owner's local command do not wait for it.
