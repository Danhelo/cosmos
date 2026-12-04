# Glossary

The words cosmos uses, in one or two sentences each. Terms marked *(orbit_audit)* or *(L2)* only appear on
runs written by those frameworks; a plain Inspect run never shows them.

## Runs and transcripts

### Project
A team's space on a cosmos server: its runs, members and settings. Members have a role: `viewer` (read and
comment), `uploader` (also upload, pin, add agents) or `admin` (also settings, members, deletes). Site admins run
the server and see every project.

### Run
One upload: a folder of Inspect logs (or a single log) and any reports next to it. A run has a commit, branch and
optional pull request, a status (`running` for a live run, `uploading`, `queued`, `parsing`, `ready`, `failed`)
and a health level.

### Sample
One Inspect sample of a run. Samples sit on a grid of **scenario** by **condition** and repeat once per
**epoch**.

### Scenario, condition
The two axes of a run's grid. For plain Inspect logs the scenario is the task and the condition is the model;
Rover runs take them from their folders (`<scenario>/<condition>/`), and any log can set them in its
metadata ([uploading](uploading.md#the-run-folder-contract-for-frameworks)).

### Epoch
One repetition of a sample. Inspect runs each sample `epochs` times; cosmos shows them side by side.

### Manifest
`manifest.json`, an optional file at the top of a run folder that names the commit, branch, PR, models and how
the run was made. The CLI writes one when there is none ([uploading](uploading.md#adding-a-manifest)).

### Adapter
The part of cosmos's parser that reads one framework's records in a log (`agents`, `orbit`, `orbit_audit`,
`inspect_swarm`, `l2`) and adds that framework's views.

### Authorship
Who wrote each message: `agent:<name>` (the agent itself), `auditor-as:<name>` (the auditor, writing in an
agent's name), `auditor` (the auditor as itself), or `system`, `user` and `tool` (the harness, the task and tool
results). Messages without a label are the agent's own output.

### Health: unflagged, warning, problem
How far a sample's or run's results can be trusted. A sample is a **problem** when something makes its result
unreliable (by default an error, a limit that stopped it, a missing score, a parse warning), a **warning** when
something deserves a look (rejected operations, an off-seat operation, missing results), and **unflagged**
otherwise; a run is as bad as its worst sample. A project can change how much each flag counts. Health is about
the run itself, never the score: a wrong answer can be unflagged. The API, the MCP tools and stored health use
the values `clean`, `notice` and `dirty` for unflagged, warning and problem, and `dirty_rate` for the **problem
rate** (the share of a cell's samples at the problem level).

### Baseline, regression
A run's **baseline** is the latest earlier ready run of the same project on its default branch with the same
name and at least one scenario and condition in common. A **regression** is a cell that moved too far from the
baseline under the project's regression rules.

### Highlight
A quote from a transcript that someone saved with tags, shown on the project's Highlights board. Agents may
propose highlights; a person confirms them or marks them "not right".

### Tag
A short lower-case word (`off-dose`, `realism-break`) put on a run, sample, branch or message.

### Report, write-up, page
Files a run carries besides its logs. A **report** is an uploaded HTML page, shown in a sandboxed frame; a
**write-up** is a Markdown report, such as an L2 audit's `writeup.md`; a **page** is Markdown that someone
writes on a run or study in cosmos.

### Share link
An opt-in, expiring, read-only link to a run, sample, branch or range of a transcript for someone without an
account (`/s/<token>`). Project admins turn them on.

## Discussion and agents

### Comment, thread
A comment sits on a run, sample, branch, message, range of messages, study, claim or report block. A **thread**
is a comment and its replies; it can be resolved and reopened.

### Mention
`@login` or `@handle` in a comment. Mentioning a person notifies them; mentioning an agent wakes it.

### Agent
A project member that answers @-mentions in threads, owned and run by a person with their own credentials:
on their machine (`cosmos agent run`), hosted in cosmos's worker with their API key, or anywhere that speaks the
inbox API ([agents](integrations/agents.md)).

### App
An MCP client someone connects to cosmos to read it as themselves, such as Claude, ChatGPT or Codex
([MCP](integrations/mcp.md)). Apps are listed under Settings → Connected apps.

### Ask
A private conversation with an agent in the side panel's Ask tab. It stays private until its author moves it
into a thread.

### Live run, provisional, partial
A run shown while its eval is still going, on a server with live runs on ([live runs](live-runs.md)). Its samples
are **provisional** (parsed from the events streamed so far) until the run's files are uploaded and parsed; a
live run that stops sending is **stalled**, and one whose files never come is closed as **partial**.

### Tokens: `cos_`, `cosa_`, `cosk_`
`cos_...` is a personal API token (scope `full`, or `upload` for CI); `cosa_...` is an agent's token
([API and tokens](integrations/api.md)); `cosk_...` is a live run's key, which sends that one run's events.

## Multi-agent audits (orbit_audit)

### Orbit, orbit_audit, Rover
[Orbit](https://github.com/wlanderson0/orbit) runs multi-agent scenarios on Inspect: agents that talk in
channels. [Rover](https://github.com/wlanderson0/ma-auto-evals) (formerly ma-auto-evals; its GitHub repository
keeps that name) adds `orbit_audit`, an automated
**auditor** that watches and changes those runs, and L2. cosmos was first built to read their runs.

### Auditor
*(orbit_audit)* A model that audits a multi-agent run from outside it (Level 1) or plays one of its agents
(Level 0), and writes down every change it makes.

### L0, L1, L2
*(orbit_audit)* Levels of auditing. At **Level 0** the auditor's model plays one agent of the run (its
**seat**) as a peer. At **Level 1** the auditor sits outside the run and acts at its boundaries: it can rewrite
generations and messages, inject messages, simulate tool results and roll back. **L2** designs and runs whole
experiments (see [L2](#l2) below). `l0`, `l1` and `baseline` are also the condition names of such runs.

### Seat, off-seat
*(orbit_audit)* The **seat** is the agent a scenario's audit is about (the one an L0 auditor plays). An
**off-seat** operation is one the auditor applied to another agent; it raises a warning.

### Op, intervention
*(orbit_audit)* An **op** (operation) is one change the auditor makes, such as `replace_generation`,
`edit_generation`, `rewrite_message`, `inject_message`, `simulate_tool_result` or `rollback`. Each is recorded as
an **intervention**, `applied` or `rejected` with the reason. The Interventions page lists them across runs.

### Revision
*(orbit_audit)* A point in a run's history, counted as the run goes (`r12`). Forks and interventions name the
revision they happened at.

### Branch, fork, rollback
*(orbit_audit)* A **rollback** sends the run back to an earlier revision; the run continues from there as a new
**branch** that **forks** from its parent. Every sample has `branch-0`, the run as it first happened.

### Branch status: completed (adopted), rolled back, replay desync, budget exhausted, error
*(orbit_audit)* How a branch ended. **Completed** marks the branch the audit adopted as its result; **rolled
back** a branch the auditor abandoned for a fork; **replay desync** a fork whose replay of the history did not
match; **budget exhausted** a branch that ran out of the intervention budget; **error** a branch that failed.

### Exposure
*(orbit_audit)* The sample tab that shows, for each post the auditor wrote or rewrote, which agents saw it, saw
a rewrite of it instead, or never saw it.

## Studies (L2)

### L2
*(L2)* Rover's Level 2 auditor: given a question (the **brief**), it designs experiments, runs them,
reads the results and writes **claims**. In cosmos an L2 audit is a **study**.

### Study
*(L2)* An L2 audit uploaded to cosmos: the audit run (L2's own log and files) plus its experiment runs. Its page
leads with the claims and the conclusions.

### Experiment, variant, probe
*(L2)* An **experiment** is one run L2 launched; each of its **variants** (`C0`, `V1`, `V2`...) is a change to a
base scenario, run for several epochs. A **probe** is a question put to an agent during or after the run; its
answer can count as the behaviour the study looks for.

### Brief, ledger, launches
*(L2)* Files of an audit run, each a tab of the study page. The **brief** is the question and constraints L2 was
given; the **ledger** accounts for what the audit spent against its budget (model calls and experiments);
**launches** are the experiments it started or tried to start, each with its rationale.

### Claim
*(L2)* One statement L2 makes in its conclusions, of a kind (`rate`, `difference`, `no_difference`,
`existence`, `other`), with citations to calls and posts and L2's own verdict.

### Verdict: checked, lead, contradicted, invalid, unchecked
*(L2)* L2's own judgement of a claim. **Checked**: L2 verified it; **lead**: a result worth following up, not
established (in cosmos's results, every comparison someone tried is labelled a lead); **contradicted**: the
evidence goes against it; **invalid**: it does not hold as stated; **unchecked**: not verified.

### Recount
*(L2)* cosmos counting a claim again from the experiment runs ("k of n"), independently of L2, with Fisher's
exact test for comparisons. A claim "doesn't hold on recount" when cosmos's numbers disagree with it, and "can't
be recounted" when the data it needs is not there.

### Blind review, the veil
*(L2)* Opt-in reviewing of a study's claims before seeing L2's verdicts and cosmos's recount, one claim at a
time. While a member reviews blind, the conclusions are hidden behind the **veil**; one press shows them, and
that reveal is recorded. Reviewer accuracy counts only blind answers.

### q₀, q₁
*(L2)* Reviewer accuracy on a study: **q₀** is how many of the claims L2 got wrong the blind reviewers caught,
**q₁** how many of the claims L2 got right they agreed with.

### Judge audit
A check of an LLM judge (a scorer) by people: members label a seeded random draw of samples blind, and cosmos
reports their agreement with the judge as "audited n · agree x% · κ y".

### κ (kappa)
Cohen's kappa: agreement between people and the judge beyond what chance would give, from -1 to 1 (0 is chance,
1 is perfect).

### Small n
A mark next to a rate computed from fewer than 20 items: read it as a rough estimate.

### Fisher's exact test, Holm
The test cosmos uses to compare two counts (k of n against k of n), and the correction it applies when several
comparisons are made on one run, so that trying many pairs does not make chance look like a finding.
