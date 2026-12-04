# 24 Hypotheses and watches

Status: proposed 2026-11-12 · Depends on: [20](20-live-steering-security.md) (rules), [21](21-live-runs.md)
(watches read live samples), [22](22-steering.md) (handing a hypothesis to a running auditor),
[23](23-runner-launches.md) (launching a test), [12](12-l2-review.md) (studies, claims, blind review), spec 17
of the redesign (study page) · Migration: `0037_hypotheses`, `0038_watches`

Not built in cosmos 2.0.0. Built so far: nothing of this spec. Not built: hypotheses (24-A, 24-B) and watches
(24-C). Steering from cosmos is not available yet, so "Hand to the auditor" has nothing to hand to.

## Goal

Two small things that give the two-way work a home.

- **Hypotheses**: a list, per project and per study, of what people and the auditor think is going on.
  Each hypothesis collects the runs that test it and the claims that came out, and people can record what
  they expect before they see the result.
- **Watches**: "tell me when this shows up" on live and new runs, as an Inbox item that opens the message.

## Part 1: Hypotheses

### 1.1 What you see

- **Study page**: a "Hypotheses" tab after Claims. Each row: the statement (serif: somebody wrote it), its
  author (a person, or the auditor with its byline), a status mark, and counts: runs testing it, claims
  citing it, predictions made. Open one to see its runs (star strips), its claims with their recount marks,
  its thread, and "Test this" (the launch dialog of spec 23 pre-filled, when a runner offers a fitting
  recipe) or "Hand to the auditor" (a note of spec 22, offered only when the audit is live and its run
  accepts notes: rule R18 of spec 20, the auditor's code runs in a sandbox). On a live audit that takes
  controls only, the action is absent and the hypothesis keeps its row.
- **Project**: the same list across studies, reached from the palette ("Hypotheses") and from Home's study
  card as a count. No new sidebar entry.
- **Adding one**: the palette ("New hypothesis") or the tab's one button. A statement (≤ 500 characters)
  and optionally the study it belongs to.
- **Predictions**: before a hypothesis has results, each person may record "I expect: supported, refuted
  or no difference" with a confidence (50 to 99%). A person's prediction is private until the hypothesis
  has a status other than `open` or `testing`, then everyone's are shown next to the outcome. Nobody is
  asked to predict; the field is simply there.
- **Status** is set by people, never by cosmos: `open`, `testing`, `supported`, `refuted`, `inconclusive`,
  `dropped`. Changing it asks for the claim or run that justifies it (a link, not prose). The auditor's own
  verdict, when its claims cite the hypothesis, is shown beside the people's status with its byline and is
  never merged with it.

### 1.2 Where hypotheses come from

- People, in cosmos.
- The auditor: L2's `claims.json` entries and its decisions already carry rationales. When the export
  (`study/*.json`) holds a `hypotheses` list (`{key, text, status?, claims: [ids], runs: [variant ids]}`),
  cosmos imports it with the auditor as author, idempotent by `key`. This needs a small addition to
  ma-auto-evals' study export, agreed with Sarah; without it the list holds people's entries only.
- A hypothesis handed to a live auditor travels as a `note` (spec 22) whose text is the statement, with
  `payload.hypothesis = <id>`; the applied request links the two. It is a text-bearing request like any
  other note (the statement was written in cosmos), so it is signed, and it travels only to a run that
  declared `text: true` (spec 22 §2; R18). Nothing else is automatic.

### 1.3 Contract

Database (`0037_hypotheses`):

- `hypotheses(id integer, project_id → projects ON DELETE CASCADE, study_id → studies null ON DELETE SET NULL,
  key text null, text text, author_id → users null, author_kind enum (person, auditor), status enum
  hypothesis_status default 'open', status_by → users null, status_ref jsonb null, created_at, updated_at)`,
  unique `(study_id, key)` where `key` is not null.
- `hypothesis_links(hypothesis_id → hypotheses ON DELETE CASCADE, kind enum (run, claim, launch, request),
  ref_id text, added_by → users null, created_at)`, unique `(hypothesis_id, kind, ref_id)`.
- `predictions(hypothesis_id → hypotheses ON DELETE CASCADE, user_id → users ON DELETE CASCADE, expect enum
  (supported, refuted, no_difference), confidence smallint, created_at)`, primary key `(hypothesis_id,
  user_id)`; a prediction cannot be changed once the status has left `open` and `testing`.
- `comment_target` gains `hypothesis`.

API (sessions and tokens with the usual roles; writes need the uploader role, as comments' moderation
does not apply here):

| Method + path | Who | Purpose |
| --- | --- | --- |
| GET `/api/hypotheses?project=&study=&status=` | members | the list with counts; a person's own prediction; others' only once revealed |
| POST `/api/hypotheses` | uploader | `{project, study?, text}` |
| PATCH `/api/hypotheses/{id}` | its author, uploaders for status | `{text?, status?, status_ref?}`; a status other than `open`, `testing`, `dropped` needs `status_ref` |
| POST, DELETE `/api/hypotheses/{id}/links` | uploader | add or remove a run, claim or launch |
| PUT `/api/hypotheses/{id}/prediction` | any member | `{expect, confidence}`; 409 once revealed |

MCP: read-only tools `list_hypotheses` and `get_hypothesis` (predictions never included before reveal). An
agent may suggest a hypothesis as a proposal in a thread; a person adds it.

### 1.4 Security and integrity

- Statements, like comments, are untrusted text: scanned for secrets, rendered as text.
- A statement handed to the auditor is text from cosmos (R18), whoever wrote it: it travels as a signed
  note, only to a run that declared `text: true`, and the page offers no way to copy it into the local
  command of spec 22 §5.1. Text copied from a cosmos page into that command is still text from cosmos.
- Predictions before reveal are private to their author on every path (lists, MCP, exports, share links,
  the live stream), admins included, the way asks are private in spec 15. A test covers each path.
- Blind review (spec 12) is unchanged: the hypotheses tab does not show claim verdicts to a person who is
  blind on that study and has unanswered claims; it shows statements, runs and their own predictions only.
- Cosmos computes no verdict on a hypothesis (the brief: cosmos never writes sentences, and here it also
  never decides). Counts only.

## Part 2: Watches

### 2.1 What you see

- "Watch for…" in the palette, on a project, a study or a run. A watch has a name, where it looks
  (project, study or run; live runs, new runs or both), who must have said it (anyone, a named agent of
  the transcript, the auditor), and what to find: up to 10 words or phrases, matched without regard to
  case, whole words by default.
- A match is an Inbox item ("<watch name> · <run> · <agent>") that opens the message, and counts on the
  watch. At most one notification per sample per watch; later matches in that sample only raise the count.
- A person's watches are listed under the account menu's notification settings, with pause and delete.

### 2.2 Contract

Database (`0038_watches`): `watches(id, project_id, user_id → users ON DELETE CASCADE, name, scope_type
enum (project, study, run), scope_id text, sources enum (live, new, both), speaker jsonb null, terms
jsonb, whole_words bool, paused bool, created_at)`; `watch_hits(watch_id → watches ON DELETE CASCADE,
sample_id → samples ON DELETE CASCADE, message_seq int, branch_key text, term text, created_at)`, unique
`(watch_id, sample_id)`.

API: `GET/POST /api/watches`, `PATCH/DELETE /api/watches/{id}` (the owner only), `GET
/api/watches/{id}/hits`.

Matching runs in the worker after each provisional parse (spec 21) and each final parse, over the message
rows that parse added, for the watches whose scope covers the run. Notification kind `watch_hit`.

### 2.3 Security and limits

- **No regular expressions.** Terms are literal strings (2 to 80 characters), matched with a plain
  case-folded search. A user-supplied pattern run on the server over large transcripts is a known way to
  stall a worker. Scout scanners (inspect-scout) as watch sources are a later extension and would run on a
  runner (spec 23), not on the server.
- At most 20 watches per person per project, 10 terms each. The match job handles at most 500 watches per
  parse and logs when it skips any.
- A watch sees only what its owner can see: it is deleted when the owner loses project access.
- A watch never acts: it notifies. Connecting a watch to a note or a launch is not offered (rule R5 of
  spec 20: only people send requests).

## Tests

`tests/test_hypotheses.py` (roles, status needs a reference, import from a study export is idempotent,
prediction privacy on every path, reveal, lock after reveal, blind-review gating, "Hand to the auditor"
refused with 409 on a run that takes no text), `tests/test_watches.py`
(matching on live and final parses, whole words, speaker filter, one notification per sample, limits,
access loss), browser checks of the tab and the palette actions in both themes, and the mock.

## Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 24-A | Hypotheses: migration, API, import, MCP read tools | 12 | M |
| 24-B | Hypotheses: study tab, project list, predictions, links to launch and note | 24-A, 22-D, 23-C, redesign 17; 22-E for "Hand to the auditor" | M |
| 24-C | Watches: migration, API, match job, notifications, palette and settings | 21-B | M |

## Open questions

1. Should a prediction be required before a person may see a hypothesis' outcome? Proposed: no; opt-in,
   as blind review is.
2. Should the auditor be able to read people's open hypotheses by itself (a tool), not only when handed
   one? Proposed: later; it changes what an audit knows and belongs in the L2 spec.
