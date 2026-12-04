# 23 The runner: launching runs from cosmos

Status: proposed 2026-11-12, revised 2026-11-16 after review (a free-text parameter needs the program's
sandbox, rule R18) · Depends on: [20](20-live-steering-security.md) (rules), [21](21-live-runs.md)
(a launched run is a live run), [26](26-signed-requests.md) (a launch is signed by the runner's owner),
[08](08-researcher-ux.md) (compare, reproduce), spec 15 of the redesign
(threads, Inbox) · Migration: `0037_runners`

Not built in cosmos 2.0.0. Built so far: nothing of this spec; the sandbox and check command that the
`l2-followup` recipe waits for (22-S) are in ma-auto-evals. Not built: the runner and launch endpoints (23-A),
`cosmos runner` (23-B), the web (23-C), the recipes in ma-auto-evals (23-D) and agent proposals (23-E).
Steering from cosmos is not available yet, and neither is launching a run from it.

## Goal

From a run, a sample or a study, a researcher starts new work without leaving cosmos: the same run with one
thing changed, a follow-up audit that asks the next question, a finished run judged again with a different
judge. The work runs on a machine the researcher controls, with their keys, through a small process they
started there. The new run streams back live and is linked to what it came from.

## 1. What you see

- **Starting a runner** (terminal, in the repository): `cosmos runner`. It prints the recipes it offers,
  its caps, and "connected as <login> to <project>". Ctrl-C ends it.
- **Runners in cosmos**: Project settings gets a "Runners" section: each runner's owner, name, state
  (connected, or last seen), recipes and caps as declared, and Revoke. A person's own runners also appear
  in the account menu's Tokens page. No runner, no launch actions anywhere.
- **Launching**: the palette and the overflow menu of a run, sample or study offer the recipes that fit
  that page ("Re-run with a change", "Ask a follow-up", "Judge again"). The dialog is built from the
  recipe's declared parameters: a select for an enum, a number field with its range, a text field with its
  limit. A recipe with a text field is offered only by a runner whose sandbox check passed on its
  machine (§2, "Recipes that take text"); elsewhere it is not on the menu at all, and the Runners section
  says "no text recipes · they need the auditor's sandbox" next to that runner. The dialog shows the
  runner and its owner, the commit that will run, and the cost ceiling. One primary
  button: "Launch on <owner>'s runner", or "Ask <owner> to launch" when the runner is someone else's.
- **Waiting for a yes**: someone else's request is an Inbox item for the runner's owner with the exact
  parameters, Approve and Decline. A runner in terminal-confirm mode shows the same on the machine and the
  web shows "waiting for a keypress on <machine>".
- **After launch**: the new run is a live run (spec 21). It carries "from <parent>" in its header, the
  parent lists its children under Details, and "Compare with parent" is the run page's one offered action
  when both are ready. On a study, launches are listed in the ledger with who asked.
- **Proposals from agents**: a project agent's answer may end with a proposal card ("Re-run
  `release_pressure` with model X · about $0.40"). The card has "Review and launch", which opens the same
  dialog pre-filled. Nothing is sent until the person presses the dialog's button (rule R5).

## 2. Recipes

A recipe is declared in `cosmos-runner.toml` at the repository root, committed and reviewed like code:

```toml
[runner]
project = "ma-auto-evals"
confirm = "owner"              # "owner": the owner's own requests run, others wait for the owner;
                               # "terminal": every launch waits for a keypress here
commit = "head"                # "head": run what is checked out; "branch": allow commits of [runner].branches
branches = ["origin/main"]
max_usd_per_launch = 5.0
max_usd_per_day = 25.0
max_concurrent = 1

[recipes.rerun]
label = "Re-run with a change"
applies_to = ["run", "sample"]
argv = ["uv", "run", "python", "-m", "experiments.run",
        "--scenario", "{scenario}", "--conditions", "{conditions}", "--epochs", "{epochs}"]
env = { COSMOS_STREAM = "1" }
max_usd = 2.0

[recipes.rerun.params]
scenario   = { type = "enum", from = "parent.scenarios" }
conditions = { type = "enum-list", values = ["baseline", "l0", "l1"] }
epochs     = { type = "int", min = 1, max = 5, default = 1 }
```

- `argv` is a list. A `{name}` placeholder must be a whole element and is replaced by one validated value;
  a value can never add an element or a flag (values starting with `-` are refused). There is no shell,
  no string concatenation and no environment expansion.
- Parameter types: `enum` (fixed `values`, or `from` one of the facts about the parent that cosmos sends as
  candidates: `parent.scenarios`, `parent.conditions`, `parent.models`), `enum-list`, `int` and `float` with
  `min` and `max` (a `float` value travels as a decimal string: spec 26 §7), `word`, `model` (a word,
  checked against an allow-list when the recipe gives one), and `text` (≤ 2,000 characters, scanned for
  secrets, no control characters other than a newline or a tab, passed as one element or written to a file
  whose path is passed: `as = "file"`).
- A **word** (a `word`, a `model`, and every candidate of `from = "parent.…"`) matches
  `[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}` and contains no `..`: it cannot start with `/`, `.` or `-`, so it
  is never an absolute path or a way out of a folder. A candidate from the parent is a word the server
  chose, whatever the page showed. So a recipe passes a word only where the program treats it as a name
  it looks up (a scenario, a condition, a model id), never as a path it opens and never as words for a
  model's prompt. What may reach a prompt is declared `text` and falls under the next section.
- `env` values are literal strings with no placeholders. A recipe may set only variables listed in
  `[runner] env_allow`, plus `COSMOS_STREAM`. The runner sets its own variables (`COSMOS_LAUNCH`,
  `COSMOS_REQUIRE_SANDBOX`, and whatever steering reads: `COSMOS_STEER`, `COSMOS_STEER_DIR`,
  `COSMOS_STEER_STEWARDS`, `COSMOS_STEER_MAX_BUDGET_USD`, `COSMOS_URL`, `COSMOS_TRUST_FILE`) from its own
  file and environment after the recipe's, and a recipe that names one of them is not loaded. Keys come
  from the machine's own environment and are never part of a recipe or a request.
- **Spend.** Every recipe has a `max_usd`, at most `[runner] max_usd_per_launch`. The runner counts each
  launch at its ceiling toward `max_usd_per_day`, when it starts and whatever it ends up costing, and
  refuses a launch that would pass the day's cap. With `budget_flag = "--budget"` the runner appends the
  flag and the ceiling to the argv, so the program holds itself to it; a recipe may then declare a
  `float` parameter named `budget` with a `max` no higher than `max_usd`, and that value is passed and
  counted instead. A recipe without a budget flag is bounded only by what its enums and ranges allow: its
  `model` parameter must have an allow-list (or the recipe is not loaded), `max_usd` is the owner's
  estimate of the dearest combination, and the dialog says "ceiling not enforced by the program".
- The runner advertises to cosmos only labels, parameter declarations and caps, never `argv`.

### Recipes that take text

A `text` parameter is the one parameter whose value a person (or an agent's proposal) writes freely, and
it is written in a page the server sends. Rule R18 of spec 20 applies to it as it does to a note: a
changed server or an injected script can change the text the owner signs, so the text may only reach a
program that cannot turn it into code on the owner's machine. Every recipe with a `text` parameter
therefore names a check that the program itself answers, and the runner holds the launch to it:

```toml
[recipes.l2-followup]
label = "Ask a follow-up"
applies_to = ["study"]
argv = ["uv", "run", "python", "-m", "experiments.l2.audit", "--question", "{question}", "--live"]
budget_flag = "--budget"
max_usd = 5.0
sandbox_check = ["uv", "run", "python", "-m", "experiments.l2.sandbox", "--check"]

[recipes.l2-followup.params]
question = { type = "text", max = 2000 }
budget   = { type = "float", min = 0.5, max = 5.0, default = 2.0 }
```

- `sandbox_check` is required with a `text` parameter: a fixed argv with no placeholders. It exits 0
  only when R18 holds for the program in the checkout it is run in: either every place the program runs
  model-written code starts inside the sandbox on this machine (spec 20: no network, no read access
  outside the Python environment and the audit's sources, one writable directory, no fallback to running
  outside), or the program at that commit runs no model-written code at all and says so itself (the
  `none-needed` case of spec 22 §5). The names of the module and its flag are ma-auto-evals' to choose
  (package 22-S); the contract is the exit code.
- There is no key by which a recipe file asserts the answer. The file says which command to ask; the
  program at the commit that will run gives the answer. A recipe with a `text` parameter and no
  `sandbox_check` is not loaded: `cosmos runner` names it and starts without it, and `cosmos runner
  check` exits 1.
- The runner runs the check when it starts, in its own checkout: a recipe whose check fails there is not
  advertised, so cosmos never offers it, and the runner prints one line saying so. It runs the check
  again before each launch, **in the checkout or worktree the launch will run in, at the commit that
  will run** (§5): a launch of an older commit whose program has no check command, or no sandbox, fails
  it. A failed check is acked `refused` with the reason `no sandbox`, whatever the server stored and
  whoever signed.
- The runner starts every launch of such a recipe with `COSMOS_REQUIRE_SANDBOX=1` in its environment
  (set by the runner, never by the recipe). A program that honours it refuses to start unless it will
  report a sandbox, `none-needed` included (spec 22 §6). So the check and the run cannot disagree for
  long: the check covers a commit too old to know the variable, the variable covers a sandbox that broke
  after the check.
- No setting on the server, in the project or in `[runner]` turns this off (R18 is a precondition, not a
  default). A recipe with no `text` parameter needs no check: its values are enums, numbers and words
  (above), and what a changed page can do to it is choose other values inside the ranges the file
  declares, up to the caps (spec 20, "What is deliberately not protected").

Recipes ma-auto-evals would ship: `rerun` (above), `rejudge` (Inspect's score command over the parent's
logs with `{judge:model}` from an allow-list), `l2-followup` (above) once the sandbox of package 22-S and
its check command are on `main`, and later `fork` (spec 25). Until then a follow-up audit is started on
the machine, as today. L2 has no flag that names a parent study yet (`--history` is for cost estimates
from earlier audits), so a follow-up launched this way starts from its question alone; handing it the
parent's findings is a change in ma-auto-evals that Sarah and John would shape.

## 3. How a launch travels

1. The web app posts a launch: recipe, parameters, the parent, the runner. When the sender owns the
   runner, the browser signs it with their passkey before posting (spec 26 §5.1: the envelope's payload is
   `{recipe, params, parent, commit}` and its target the runner).
2. Cosmos checks the session and same origin, the role (uploader), the recipe and parameters against what
   the runner advertised, the secret scan, the project's `launches.enabled`, and stores it: `approved`
   when the sender owns the runner, signed it and the runner's mode is `owner`, else `requested`.
3. The owner approves in the Inbox (their session) by signing exactly what will run, or declines. A
   launch reaches `approved` only with the owner's signature on it.
4. The runner long-polls `GET /api/runners/me/launches` with its token. It verifies the owner's signature
   against the keys trusted on the machine (spec 26 §5.2; a runner whose owner has no trusted key does not
   start), validates everything again against its own file (R2), checks its caps, the commit rule (§5),
   for a recipe with a text parameter the sandbox check (§2; R18) and, in terminal mode, asks for a
   keypress, showing the text in full. It acks `running` or `refused` with a reason.
5. It runs the argv in the checkout (or a fresh worktree), with `COSMOS_STREAM=1` and
   `COSMOS_LAUNCH=<id>` set, and `COSMOS_REQUIRE_SANDBOX=1` for a recipe with a text parameter. The plugin opens
   the live run with `manifest.launch = <id>`, which links the new run to the launch and its parent.
6. On exit the runner runs `cosmos upload` for the run folder the recipe names (`out = "logs/…/{launch}"`),
   and acks `done` or `failed` with the exit code. Output is not sent to cosmos; the last 20 lines of
   stderr are, after the secret scan, on failure.
7. A launch not picked up within 24 hours expires. Cancel is a request to the runner, which sends the
   process group SIGINT, then SIGTERM after 60 seconds.

## 4. Contract

### 4.1 Database (`0037_runners`)

- `runners(id, project_id → projects ON DELETE CASCADE, owner_id → users ON DELETE CASCADE, name text,
  prefix, token_hash, declared jsonb, last_seen_at, revoked_at, created_at)`.
- `launches(id, project_id, runner_id → runners ON DELETE SET NULL, requested_by → users ON DELETE SET
  NULL, approved_by → users null, recipe text, params jsonb, parent_type enum (run, sample, study),
  parent_id text, state enum launch_state (requested, approved, running, done, failed, refused, declined,
  expired, cancelled), reason text null, commit_sha text null, run_id → runs null ON DELETE SET NULL,
  proposal_comment_id → comments null, envelope jsonb null, signature jsonb null, key_fingerprint text
  null, created_at, state_at, expires_at)`. `envelope` is the signed envelope of spec 26 §5.1, stored as
  sent (its `id`, `created_at` and `expires_at` are the owner's, made when they signed).
- `runs.parent_launch_id → launches null`; `runs.parent_run_id → runs null ON DELETE SET NULL` (filled from
  the launch's parent, for lineage queries).
- Project settings gain `launches: {enabled: false}`.

### 4.2 API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| POST `/api/runners` | a session with the uploader role | `{project, name}` | 201 `{id, token}` (`cosr_<prefix8>_<secret32>`, shown once) |
| GET `/api/projects/{slug}/runners` | members | | runners with `declared`, state, owner; never tokens |
| DELETE `/api/runners/{id}` | its owner, a project admin | | revokes |
| PUT `/api/runners/me` | the runner token | `{declared: {recipes, caps, confirm, commit, version, keys: [fingerprints], nonce}}` | 204; sets `last_seen_at` |
| GET `/api/runners/me/launches` | the runner token | long poll ≤ 25 s | `{launches: [...], cancels: [ids]}` |
| POST `/api/runners/me/launches/{id}/ack` | the runner token | `{state, reason?, commit_sha?, tail?}` | 204 |
| POST `/api/launches` | a **session** with the uploader role | `{runner, recipe, params, parent: {type, id}, commit?, proposal?, envelope?, signature?}` (the last two when the sender owns the runner) | 201 `Launch`; 403 any token, app or agent; 409 launches off, runner revoked or offline for over a day; 422 a recipe the runner did not advertise (a text recipe whose sandbox check failed is one), parameters that do not fit the declaration, a secret pattern, or a signature refused with a reason of spec 26 §5.2 |
| POST `/api/launches/{id}/approve` | a **session** of the runner's owner | `{envelope, signature}` over the launch as stored | 200 `Launch`; 422 when the envelope's payload differs from the stored launch or the signature is refused |
| POST `/api/launches/{id}/decline` | a **session** of the runner's owner | | 200 `Launch` |
| POST `/api/launches/{id}/cancel` | the requester, the runner's owner, a project admin (session) | | 200 `Launch` |
| GET `/api/launches?project=&parent_type=&parent_id=` | members | | the launches |
| POST `/api/agent/proposals` | an agent token, inside a mention it is answering | `{mention, recipe, params, parent}` | 201: a proposal attached to the agent's answer; validated like a launch but never sent to a runner |

- `cosmos login` is not reused: `cosmos runner --register` opens the browser page that mints the token
  (the same device-style flow as `cosmos login`), and stores it in the CLI's config with mode 0600.
- Live events: `launch` (project, parent scopes). Notifications: `launch_requested` to the runner's owner,
  `launch_done` and `launch_failed` to the requester.
- Configuration: `COSMOS_LAUNCHES` (site switch, default `true`; the project setting is the gate),
  `COSMOS_LAUNCH_HOURS` (lifetime, default 24).

### 4.3 CLI

`cosmos runner [--config PATH] [--confirm terminal] [--once] [--dry-run]`, `cosmos runner --register`,
`cosmos runner check` (validates the file and prints each recipe's argv with example values, so a reviewer
sees exactly what can run; for a recipe with a text parameter it runs the `sandbox_check`, prints its
result, and exits 1 when `sandbox_check` is missing or the check fails; it also exits 1 for a recipe without
a budget flag whose `model` parameter has no allow-list, and for a recipe that sets one of the runner's own
variables). Client-side only: no server dependency (`tests/test_distribution.py`).

## 5. Which code runs

- `commit = "head"` (default): the launch runs in the checkout as it is. A dirty tree is refused unless
  `allow_dirty = true`. The manifest records the commit as every run does.
- `commit = "branch"`: a request may carry a commit. The runner runs `git fetch` for the configured
  branches only, checks that the commit is an ancestor of one of them, and runs in a new `git worktree`
  that it removes afterwards. A commit that is not on those branches is refused.
- A runner never checks out a ref named by a request in any other way, never applies a patch, and never
  runs a recipe that is not in the file at the commit *the runner itself was started from* (recipes are
  read once at start; a launched commit's own `cosmos-runner.toml` is ignored).

## 6. Security

Implements R1 and R6 (recipes and typed parameters, no shell), R2 (the file on the machine is the
authority; cosmos' copy is for the dialog), R4 (owner's yes, given as a signature; terminal mode), R17 (the
runner runs nothing the owner's trusted key did not sign; cancel is unsigned when the requester or the
owner asks, since it only ends work), R5 (sessions only; agents
propose), R7 (§5), R9 (text parameters and the stderr tail scanned), R10 (`cosr_` tokens: hash stored,
bound to user and project, revocable, in `scan.py`), R13 (caps per launch, per day, concurrency), R14
(states, expiry), R16 (`launches.enabled`, and a runner must be started by a person) and R18 (a text
parameter only where the program's own check says its model-written code is sandboxed or that it runs
none; asked on the machine, in the checkout that will run, §2).

Specific to this spec:

- **`from = "parent.…"` values are uploaded text, and the server picks them.** They are candidates for
  an enum, checked on the runner against the word pattern of §2 (no leading `/`, `.` or `-`, no `..`),
  and can only land as one argv element after a flag the recipe fixed, where the program looks the name
  up. A scenario name that is not a real scenario makes the program fail; it cannot make it open a file
  or tell a model something.
- **A launch without text is a control, with a cost.** It ships before the sandbox and is signed through
  the same page, so a changed page can choose other values inside the declared ranges: more epochs, the
  dearest allowed model, another commit of an allowed branch. The bound is the file's: every enum and
  range, a model allow-list where the program has no budget flag, and the per-launch and per-day caps,
  which count launches at their ceilings (§2, "Spend").
- **`text` parameters reach a model** (a follow-up question becomes L2's brief), so they are text-bearing
  requests in the words of spec 20 and wait for the sandbox exactly as a note does (R18, §2 "Recipes that
  take text"). The owner's signature does not replace that: the signature proves which key signed a hash,
  not that the page showed the owner the text that was hashed (T12). With the sandbox in place the rest is
  as for a note in spec 22: only the owner's own launches run without a second look, the dialog shows the
  text that will be sent, and the runner prints it before the program starts.
- **What the server advertises is not what decides.** A runner that fails its sandbox check does not
  advertise its text recipes, and `POST /api/launches` answers 422 for a recipe the runner did not
  advertise; but a server that stored and delivered such a launch anyway gets `refused: no sandbox` from
  the runner, which checks its own file and its own machine (R2).
- **The runner's token cannot read anything** but its own launches, and cannot upload: uploads use the
  person's upload token as today.
- **Revocation**: revoking a runner refuses its next poll and cancels its `requested` and `approved`
  launches. Losing project access revokes a person's runners (the same hook as API tokens).
- **A runner in CI** (the GitHub App starting a workflow) is not in this spec. It would need the App to
  hold `actions: write`, which widens the least-privilege design of spec 02 and deserves its own decision.

## 7. Tests

`tests/test_runners.py` and `tests/test_launches.py` (every row of §4.2, the permission table of spec 20,
each token type refused on the session endpoints, expiry, revoke, lineage), `tests/test_runner_cli.py` (the
runner against the test server with a recipe that runs a scripted `mockllm` eval: validation of each
parameter type, refusal of a value starting with `-`, of an unknown recipe, of a commit off the allowed
branches, of a dirty tree; a word that starts with `/` or `.` or contains `..` refused; a recipe that sets
one of the runner's own variables not loaded; a recipe without a budget flag and with an open `model`
parameter not loaded; caps, with each launch counted at its ceiling toward the day's cap; terminal confirm;
cancel; the stderr tail scan; and R18: a text recipe without `sandbox_check` is not loaded and fails `runner
check`, one whose check exits non-zero is not advertised, a correctly signed launch of it that the test
server delivers anyway is acked `refused` with `no sandbox` and its argv never runs, the check runs in the
launch's worktree (a launch of a commit whose check fails is refused though the runner's own checkout
passes), the process of a text recipe sees `COSMOS_REQUIRE_SANDBOX=1`, and a recipe with no text parameter
runs without a check), a browser check of the launch dialog and the Inbox approval in both themes, and the
mock (a scripted runner).

## 8. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 23-A | Migration, runner and launch endpoints, long poll, notifications, lineage | 21-A, 26-A | M |
| 23-B | `cosmos runner`: config, signature check, validation, worktrees, caps, confirm, upload | 23-A, 21-C, 26-B | L |
| 23-C | Web: Runners section, launch dialog from declarations ("Sign and launch"), Inbox approval, lineage, compare-with-parent | 23-A, 26-C, redesign 14, 15, 18 | M |
| 23-D | ma-auto-evals: `cosmos-runner.toml` with `rerun` and `rejudge`; docs. `l2-followup` is added when 22-S (the sandbox and its check command) is on `main` | 23-B; 22-S for `l2-followup` | S |
| 23-E | Agent proposals: endpoint, MCP-side tool for hosted and bridge agents, proposal card | 23-C, spec 05 | S |

## 9. Out of scope

Launching in CI, scheduling, queues across several runners, cost estimates computed by cosmos (the dialog
shows the recipe's ceiling and, for L2 follow-ups, the budget parameter), editing recipes in the web app
(never: R2).

## 10. Open questions

1. Should the owner's own launches from a phone need a second confirmation? Proposed: no; the caps bound
   them.
2. `rejudge` writes new logs next to old ones. Should the result be a child run (proposed) or new scores on
   the same run? A child run keeps the original untouched and reuses Compare.
3. Should an expensive recipe be able to require terminal confirmation by itself (`confirm = "terminal"`
   per recipe)? Proposed: yes; it is cheap to add.
