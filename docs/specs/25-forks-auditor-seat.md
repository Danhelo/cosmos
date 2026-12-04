# 25 Branch from here, and the auditor's seat

Status: outline, proposed 2026-11-12. Not ready to build: it changes specified behaviour of `orbit_audit`
(ma-auto-evals `docs/spec.md` §3.6 and §4, `docs/auditor-tests.md`), so William, John and Sarah shape it
first · Depends on: [20](20-live-steering-security.md), [21](21-live-runs.md), [22](22-steering.md) (the
mailbox), [23](23-runner-launches.md) (recipes), [26](26-signed-requests.md) (signatures) · Migration: none expected in cosmos beyond 21 to 23

Not built in cosmos 2.0.0. Built so far: nothing, in cosmos or in ma-auto-evals (checked 2026-12-04):
ma-auto-evals has no replay from a saved log, no fork command, no `human:` author and no human auditor policy;
its Level 0 seat (`orbit_audit.l1.seat`) gives a seat to the LLM auditor, not to a person. Not built: Part 1
(branch from here) and Part 2 (the auditor's seat).

## Goal

Two ways for a person to do what the L1 auditor does.

- **Branch from here**: in a finished multi-agent transcript, pick a point, write an intervention (rewrite
  this message, inject one, answer as this agent), and get a new branch that replays the run to that point
  and continues live.
- **The auditor's seat**: during a live audited sample, decide the operations at each pause yourself, or
  approve what the LLM auditor proposes.

## What exists

- `orbit_audit` forks by replay: a rollback starts a branch that feeds recorded outputs back up to a
  revision, without model calls, then continues live with the auditor's operations. Replay re-executes
  only tools declared pure; a branch that ran any other tool cannot be forked; concurrent schedule steps
  are refused.
- The record a replay needs is held in memory by the `AuditController` during the audit. The same facts
  are in the log (`orbit_audit_*` events, model events, Orbit's records), but nothing reads them back.
- The auditor is an `AuditPolicy`: it is shown a `BoundaryView` and returns operations from the registry
  in `ops.py`, each validated by the controller against the audit's scope.
- cosmos already draws branches, interventions with their authors, and the diff between branches.

## Part 1: Branch from here

### What is needed in ma-auto-evals

1. **Replay from a saved log.** A loader that rebuilds, from one sample of a `.eval`, the record the
   controller replays from, and a command `python -m experiments.fork --log PATH --sample ID --epoch N
   --branch KEY --revision R --ops FILE --out DIR`. It runs the scenario at the log's commit, replays
   branch `KEY` to revision `R` (the existing desync status applies when the replay diverges), applies the
   operations in `FILE` at the fork point, and continues live with no auditor, or with the scenario's
   auditor when `--auditor` is given.
2. **Operations as data.** `FILE` is JSON: a list of `{op, …payload}` with the names and payload keys of
   `ops.py`. The controller validates them exactly as it validates an auditor's batch; an invalid batch is
   rejected whole and recorded.
3. **A person as author.** `evidence.AUTHOR_KEY` gains `human:<login>` (today: `agent:<id>`,
   `auditor-as:<id>`, `auditor`), and intervention records get `actor: "human"` with the login. This is
   part of the contract cosmos reads (`web/src/lib/authors.ts`, `web/src/lib/events.ts`, the parser's
   authorship handling) and moves in both repositories together.
4. **The output** is a new run folder holding one sample whose first branch is the replayed parent and
   whose second is the fork, so cosmos shows it with what it has. Its manifest names the parent run,
   sample, branch and revision.

### What is needed in cosmos

- A recipe `fork` (spec 23) whose parameters are the parent sample, branch and revision (chosen by
  clicking a point in the transcript: "Branch from here" in the message's hover actions and the palette)
  and an operations document built by a small form: the operation (from the list the scenario's scope
  allows), its target, and its text. The dialog shows the operations as they will be sent.
- The forked run is a child of its parent (spec 23's lineage). On the parent's sample page the branch
  line shows a dotted node "forked by <person>" that opens the child; the Diff tab can compare across the
  two runs.
- Only samples whose scenario declared all its tools pure offer the action. Others say why in Details.

### Limits to state plainly

- Simulated-tool scenarios only (the replay rule). Real sandboxes cannot be forked this way.
- The fork runs at the parent's commit: the runner needs `commit = "branch"` and that commit on an allowed
  branch (spec 23 §5), or the checkout at that commit.
- A fork is new model calls on the owner's keys from the fork point on. The recipe carries a cost ceiling.
- A forked branch is a human intervention: the child run is `steered` by definition (rule R12).

## Part 2: The auditor's seat

### What is needed in ma-auto-evals

- A policy `HumanAuditor(AuditPolicy)` that, at each wake, writes the `BoundaryView`'s summary (the same
  text the LLM auditor gets) and the operations offered to the steering mailbox as an `ask` (spec 22 §5),
  waits for an `answer` carrying an operations document, and returns it. On timeout it returns
  `continue_run`, or defers to a wrapped LLM auditor when one is configured.
- A wrapper mode "approve": the LLM auditor decides, the person sees its batch and approves, edits or
  rejects it within the timeout.
- Each wake is recorded as an `orbit_audit_auditor_turn` with the person as actor.

### What is needed in cosmos

- On the live sample page, a pause shows as a card pinned under the transcript's last message for the
  owner and stewards: what the auditor was shown, the operations available, a form for each, and "Continue
  without intervening". Everyone else sees "paused for <person> · 2:10 left".
- The `answer` request kind of spec 22 gains an optional `ops` document for asks of type `auditor_wake`.
  It is validated on the machine by the controller, not by cosmos; cosmos checks size and shape only.

### Limits

- A person is slow: a run with 30 wakes and a 5-minute timeout can take hours. The wake predicate should
  be narrow (the seat's generations and channel posts, as the experiments use).
- A sample paused for a person holds its place in Inspect's sample queue; `max_samples` should be 1 for a
  human-seated condition.

## Security

All of spec 20 applies. The points that are specific:

- Operations are data validated by the controller on the machine (R1, R2): cosmos never decides that an
  operation is allowed, and an operations document cannot name a tool to execute (the auditor never runs
  tools itself; that rule of `orbit_audit` stays).
- The text of an injected or rewritten message is seen by target models, not by a program with tools on
  the owner's machine, so it is less dangerous than a note to L2. It still spends the owner's money and is
  recorded with the person's name (R11).
- An `ops` document carries free text (the content of an injected or rewritten message), so it is a
  text-bearing request and rule R18 decides where it may travel. The build spec must say which case
  holds. In a simulated-tools scenario (the only kind this outline covers) no model that reads the text
  can run code on the machine, and the program may report `{"kind": "none-needed", "network": false}`
  (spec 22 §5), as long as the auditor that shares the run is not one whose own code runs unsandboxed.
  Where a target's tools are real, or the same process hosts an L2 auditor with `run_python`, the text
  waits for the sandbox like a note. The fork recipe's `ops` file is a `text` parameter of spec 23 under
  the same rule: the recipe names a `sandbox_check`, which the program answers in the checkout the fork
  will run in (spec 23 §2), so a fork of an older commit is held to what that commit's program does.
- "Branch from here" is a launch (R4, R6, R7, R17): recipes, typed parameters, the owner's signature.
- The seat is steering (R8, R17): owner and stewards only, named on the machine, each answer signed.

## Before this becomes a build spec

1. Agreement in ma-auto-evals on replay from a saved log: which records are authoritative, and a test
   that a fork from a log equals the same rollback made live (an invariant next to R1 to R7).
2. The `human:<login>` authorship label, in both repositories.
3. Whether a human-seated condition is a new `condition` name in the experiments (so results never mix it
   with `l1`), which this outline assumes.
4. A decision on showing the seat's card to stewards other than the one who is answering.
5. The R18 classification above, written into the build spec with its test: an `ops` document that came
   through cosmos is refused on a machine whose program reported no sandbox and needs one.
