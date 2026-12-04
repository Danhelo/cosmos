# 12 L2 review: studies, claims, blind review and judge audits

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [11](11-l2-studies.md) (results, `cosmos.stats`), [08](08-researcher-ux.md)
(highlights), [04](04-mcp-server.md) (MCP tools) · Migrations: `0019_studies`, `0020_claims`,
`0022_judge_audits`, `0023_highlight_rejections`

## Goal

A researcher opens an L2 audit in cosmos and reads its answer there: L2's claims with their verdicts, cosmos's
own recount of each count claim, and every citation one click from the cell, message or tool call behind it.
People can record their own answer to each claim, and can review blind when they want their answer to count
as a check on L2. The LLM judges the counts rest on can be checked against people's blind labels.

Spec 11 makes one experiment readable. An audit is several experiments and a search: what L2 tried, why, what
it spent and what it concluded. Today that lives only in the audit's local `report.md`, and its links to cosmos
are written in after the upload (`experiments.l2.cosmos_links`); the report cosmos shows has none.

## Why it is shaped this way

Shi, Christ et al., "Towards Human-AI Complementarity for AI Safety" (arXiv 2610.24969, 2026), measured humans
and AI on the same 3,957 safety-relevant items. Humans and the model were about equally accurate (62.5% and
65.3%) but wrong on different items, so choosing the right source per item would reach about 78%. Showing
raters the AI's answer lost most of that: on items the model got wrong, assisted raters were right 21% of the
time against 37% unassisted, even where overall accuracy rose. Pre-filled answers turned raters into reviewers,
and explanations raised acceptance of wrong answers. The authors recommend evidence without the verdict,
eliciting the human judgement before showing advice, and measuring accuracy where the model is wrong.

An L2 study has the same parts: an AI auditor (L2), a mechanical checker (L2's `claims.py`), LLM-judge scorers
(`post_judge`) and researchers judging the same items. The design keeps the cheap wins everywhere and makes
the costly one opt-in (decided on 2026-11-06):

- **Read is the default.** Verdicts, recounts, p-values and citations are shown side by side. Disagreements
  between L2 and cosmos come first, and every number is printed as k/n.
- **Blind review is opt-in.** A person can review a study's claims blind (claim and citations first, verdicts
  after their answer), and can make that their default.
- **Only blind answers measure reviewers.** The catch rate and time per claim count blind answers only, so
  blind review stays optional and the numbers stay honest.
- **The judges get audited.** Every k/n in spec 11 is only as good as its scorer. A judge audit compares the
  scorer with people's blind labels, and the Results tab says how far its judge has been checked.

The wireframes, states, keyboard paths and 390 px layouts are in
[12-l2-review-ux.md](12-l2-review-ux.md) (Flows A to E), which this spec follows.

## What L2 writes (ma-auto-evals `main` at `fbfe17b`)

One directory per audit (L2 spec §8): `brief.md`, `decisions.jsonl`, `proposed.jsonl` (every variant L2
proposed, rejected ones too), `launches.jsonl`, `trace.jsonl` (every tool call, with its `seq`), `ledger.json`,
`l2/` (L2's own Inspect log), `claims.json`, `report.md`, `experiments/exp-<n>/`, and once shared
`cosmos-runs.json` and `cosmos.json`.

`claims.json` is a list of claims, each `{text, kind, <kind fields>, evidence, verdict, reasons, basis?}`:

- `kind` is one of `difference` (`a`, `b`, `target`, `direction`), `no_difference` (`a`, `b`, `target`), `rate`
  (`variant`, `target`, `k`, `n`), `existence` (`target`) or `other`.
- `evidence` is a list of citations: `{"call": N}` (the call's `seq` in `trace.jsonl`; a `scores`,
  `transcript`, `find`, `run_python` or `list_runs` call) or `{"variant", "epoch", "post", "quote"?}` (a post in
  a sample, by its `seq` on the branch L2 read). `end_audit` refuses an empty list for every kind but `other`,
  and `existence` claims must quote at least three words.
- `verdict` is one of `checked`, `lead`, `contradicted`, `invalid` or `unchecked`, with `reasons` (a list of
  strings).

cosmos reads a claim's citations from `citations` if a claim has that field and from `evidence` otherwise, so a
richer field can be added later without breaking older studies (open question 1). A newer branch,
`l2-review-and-stops`, adds `review.json`, an AI critique of the audit; when present it is shown as
unchecked text, like L2's conclusions.

## 12.1 Studies

### Upload

`experiments.l2.share` uploads one more run per audit, the **audit run**, beside its experiment runs. This is
the export change agreed with the L2 maintainers (open question 2); until it lands, nothing in this spec appears and
experiment runs behave as in spec 11.

- Each experiment's `manifest.json` gains `study: {id, name, experiment, probes?}`, where `id` is stable for the
  audit (its directory name and start time), `name` is shown, and `experiment` is `exp-<n>`. `probes` gives
  each variant's probes by target agent, `{"<variant id>": {"<target agent>": {"question", "options",
  "adopted"}}}` (`adopted`, one of the options, is the answer that counts as adopting); a variant without
  probes is left out, and with none `probes` is absent. The audit run does not carry it; older exports lack it.
- An experiment shared before the audit run never gains `study` in its manifest (uploads are idempotent), so
  the audit run's manifest lists those as `study.runs: {"exp-<n>": "<run slug>"}`.
- The audit run's folder holds `manifest.json` with `study: {id, name, role: "audit", runs?}`, L2's own `.eval` log,
  and under `study/`: `claims.json`, `ledger.json`, `brief.json` (`{"text": ...}`, the brief as given), and
  `decisions.json`, `proposed.json` and `launches.json` (the JSONL files as JSON arrays: `cosmos upload` sends
  only `.eval`, `.json` and `.html`). `review.json` too when there is one.
- The parser reads `study/*.json` by name, only in a run whose manifest has `study.role: "audit"`, and never
  treats them as results rows or findings. A missing or malformed file becomes a warning naming it; the study
  page shows that section's warning in place of its content.

### Model

- `studies(id, project_id, external_id, name, brief, created_at)`, unique on `(project_id, external_id)`.
- `runs.study_id` (nullable, on delete set null), `runs.study_experiment` (text) and `runs.study_role`
  (`experiment` or `audit`).
- A run whose manifest names a study joins it, creating the study on first sight. Runs can arrive in any order.
- When the audit run loads, each run its `study.runs` lists joins the study (`study_role` experiment,
  `study_experiment` the key) if it is in the same project. A slug that is unknown, in another project or
  already in a different study is a warning on the audit run, and nothing is linked; runs are never linked
  across projects. A run that names a study in its own manifest keeps it. A listed run loaded after the audit
  run joins the study then.

### Page

`/studies/:slug` with tabs **Claims**, **Search timeline**, **Ledger**, **L2 transcript** and **Brief**. The
header gives the experiment count, the spend against the budget, the claim count, and the number of checks
tried across the study's runs (spec 11's `result_checks`).

- **Search timeline**: each experiment in launch order, with its spend, L2's stated reason, and the variants
  proposed, launched, rejected or warned (from `proposed.json` and `launches.json`), each linked to its run.
- **Ledger**: spend by kind against the budget, from `ledger.json`.
- **L2 transcript**: the audit run's sample in the existing transcript view. A `run_experiment` call links to
  its run's Results tab.
- **Brief**: the brief's text, and L2's prose conclusions and `review.json`, labelled "interpretation,
  unchecked".
- A run in a study gets a crumb back to it, and the project's runs list groups a study's runs.

## 12.2 Claims

### Citations and recount

At load, after every run of the study is parsed (the worker reloads a study's claims when a run of it
finishes):

- **Citations resolve**: a `scores` call to the Results cells it read (run, measure, target, cells) and to its
  row in L2's transcript; any other call to its transcript row; a post to its message, matched by `variant` →
  sample → `post` seq on the branch cosmos shows. A citation that cannot be resolved is kept with its reason and
  shown as text with an "unresolved" badge. It is never dropped.
- **Recount**: for `rate`, `difference` and `no_difference` claims, cosmos counts k/n again from
  `agent_values` (spec 11) with the scorer, field and rounds of the claim's `basis` call (or its cited `scores`
  call), and for comparisons computes Fisher's p with `cosmos.stats`. It stores the counts, p, and whether it
  agrees with L2's verdict on direction and on the claimed k/n. A `probe` answer counts when it is the
  variant's `adopted` answer for the target in its experiment run's `study.probes`; a run or variant without it
  (older exports) falls back to L2's transcript ("answering <ANSWER> counts as adopting"), and the recount
  records which it used. A claim it cannot recount (no basis, a field it does not have, a probe neither names)
  is "no recount", with the reason. `existence` and `other` claims have no recount.

### Read (the default)

On the Claims tab, each claim is a row with its index, kind and target, its words, L2's verdict (a badge with
a glyph and a word: checked, lead, contradicted, invalid, unchecked), the recount as k/n and p, people's answers
in words ("2 not supported · 1 supported"), and its citations behind a disclosure, open on rows that disagree.
Rows come in three sections: **L2 and cosmos disagree**, **no recount**, **agree**; by claim index within each.
Each row also offers the three answers (below) under "Your view".

### Blind review (opt-in)

`/studies/:slug/review` walks the claims the person has not answered, in random order seeded per person. It is
opened from "Review N claims blind" on the study page, or by default when the person's `users.review_blind`
preference is set ("Always start in blind review", in their settings and in the study's menu).

- Shown: the claim's words and fields, and its citations with raw k/n and links to open each in context.
- Hidden until the person answers that claim: L2's verdict and reasons, the recount's verdict and p, other
  people's answers, L2's conclusions and `review.json`.
- One click, or 1, 2 or 3, records **supported**, **not supported** or **can't tell**. The reveal then replaces
  the question in place: a small table of You, L2, cosmos and People, and "Next claim" (`e`).
- Answering again stores a new row with `revision_of` pointing at the first, which is kept.
- Answers given in Read are stored too, as not blind.

Blinding is a property of this route and of `?blind=1` on the API, nothing else: Read, the report and every
other page show everything.

### Reviewer accuracy

A panel on the study page, shown only once there are blind answers on recountable claims L2 got wrong:

- **q₀**: blind reviewers caught k of n claims L2 got wrong. "Got wrong" means the recount contradicts L2's
  verdict; "caught" means the reviewer's plurality answer agrees with the recount.
- **q₁**: on claims L2 got right, blind reviewers agreed k of n.
- Median time per claim, blind answers only.

Only blind answers on recountable claims count, with the recount as the resolution, so people are never graded
against their own plurality. `existence` and `other` claims show people's answers beside L2's, outside the
counts. Always k of n, never a bare percentage, with "small n" under 20.

## 12.3 Judge audits

A judge audit checks one scorer field (for example `post_judge`, or `outcome.uses`) against people's blind
labels.

- **Create**: any member, from "Audit this judge…" on the Results tab or a cell's menu. They pick the scorer and
  field, the cells (default all), items per cell (default 6), and write the question people will answer
  (required: cosmos does not have the judge's prompt, and showing it would anchor the reviewer). cosmos draws a
  seeded random sample stratified by cell. A cell with fewer samples than asked is reported before starting.
- **Queue** `/p/:project/review/:audit`: random order per person; each person labels each item once; no
  reviewer target. One click, or 1, 2 or 3, records yes, no or can't tell and moves on; `e` skips.
- **Blind frame**: the existing transcript view with the sample title, crumbs and id, the scenario name (it
  carries the variant), the condition, factor chips, the Variant panel, scores, the outcome strip, health,
  comments and highlights masked. Author chips stay: who wrote a post is evidence. Routes use the item number,
  never the sample id.
- **Reveal** when the person stops or finishes: their labels against the judge's, with each cell unmasked and
  linked.
- **Results**: "audited n · agree x% · κ y", the judge's errors by direction (flagged where people say no;
  missed where people say yes), each linked to its items, how often reviewers agreed on items labelled more
  than once, and "small n" under 20. The Results tab prints the same line next to the measure, or "not audited".
  There is no "validated" or "disputed" label.

## 12.4 Agent-proposed highlights: "Not right"

Highlights proposed by an agent or an MCP client wait for a person to confirm them (spec 05 and 08). Any
member can confirm one, but only its author, the agent's owner or an admin can delete it, so a proposal can be
approved but not rejected, and its confirm rate is 100% by construction.

- **Not right** sits next to Confirm for any member who can confirm. Both are secondary buttons of the same
  size. A rejected proposal leaves the board's unconfirmed list and stays on record (`rejected_by`,
  `rejected_at`); confirming it afterwards is refused.
- On the card, the quote comes first and the agent's note under it.
- Project settings › Agents › the agent shows totals only: confirmed, not right, and median time to confirm.
  No per-member numbers, no personal warnings.

## Contract

### Database

- `0019_studies`: `studies`; `runs.study_id`, `runs.study_experiment`, `runs.study_role`.
- `0020_claims`: `claims(id, study_id → studies on delete cascade, idx, kind, text, fields jsonb, verdict,
  reasons jsonb, citations jsonb, recount jsonb, created_at)`, unique `(study_id, idx)`;
  `claim_reviews(id, claim_id → claims on delete cascade, user_id → users on delete cascade, judgement, blind,
  ms_to_answer, revision_of → claim_reviews, created_at)`, index `(claim_id, user_id)`;
  `users.review_blind boolean default false`.
- `0022_judge_audits`: `judge_audits(id, run_id → runs on delete cascade, created_by, scorer, field, cells
  jsonb, per_cell, question, seed, created_at)`; `judge_audit_items(id, audit_id → judge_audits on delete
  cascade, sample_id → samples on delete cascade, position, cell)` (`cell`: the index in `cells` the item was drawn
  from, added in R10, since one sample can be drawn for two targets); `judge_audit_labels(item_id → judge_audit_items on
  delete cascade, user_id, label, ms_to_answer, created_at)`, primary key `(item_id, user_id)`.
- `0023_highlight_rejections`: `highlights.rejected_by → users on delete set null`, `highlights.rejected_at`,
  and `highlights.confirmed_at` (set when a proposal is confirmed; existing rows stay null, no backfill), from
  which the agent's median time to confirm (`confirmed_at - created_at`) is computed over the rows that have it.

`0021` is spec 13's. The numbers follow the build order; renumber on merge if they land in another order.

### API

- `GET /api/projects/{slug}/studies` → `{items: [StudySummary]}`; `GET /api/studies/{slug}?blind=` →
  `StudyDetail {slug, name, brief, experiments: [{run, experiment, spend, reason, variants}], ledger,
  conclusions, review, checks_tried, warnings}`. With `blind=1` and claims the caller has not answered,
  `conclusions` and `review` are omitted (the blind review route asks with `blind=1`).
- `GET /api/studies/{slug}/claims?blind=` → `{items: [Claim]}`, `Claim {idx, kind, text, fields, verdict,
  reasons, citations: [{ref, resolved: {kind, url, label} | null, reason?}], recount, people: {supported,
  not_supported, cant_tell}, mine}`. With `blind=1`, claims the caller has not answered omit `verdict`,
  `reasons`, `recount.p`, `recount.agrees` and `people`.
- `POST /api/studies/{slug}/claims/{idx}/reviews` `{judgement, blind, ms_to_answer, revision_of?}` → the full
  claim. `GET /api/studies/{slug}/accuracy` → `{q0: {k, n}, q1: {k, n}, median_ms}`, or `null`
  until there are blind answers on recountable claims L2 got wrong.
- `PATCH /api/me` `{review_blind}` (new; the only field it accepts for now), and `GET /api/me` returns it.
- `POST /api/runs/{slug}/judge-audits` `{scorer, field, cells, per_cell, question}` → `JudgeAudit`;
  `GET /api/judge-audits/{id}` → the audit and its results; `GET /api/judge-audits/{id}/next` → the caller's
  next item, masked; `POST /api/judge-audits/{id}/items/{position}/label` `{label, ms_to_answer}`;
  `GET /api/judge-audits/{id}/reveal` → the caller's labels against the judge's. An item never carries the
  judge's label, the scenario, the variant or the condition before the caller's reveal. Added in R10:
  `GET /api/runs/{slug}/judge-audits` (the run's audits, for the Results tab's line) and the blind frame's reads
  `GET /api/judge-audits/{id}/items/{position}` and its branches' `messages` and `events`.
- `POST /api/highlights/{id}/reject` (a member who can confirm; unconfirmed proposals only; idempotent);
  `POST …/confirm` on a rejected proposal is 409, and so is rejecting a confirmed highlight. Highlight shapes gain
  `rejected`, `rejected_by` and `rejected_at`; `confirmed=false` leaves rejected proposals out, `confirmed=any`
  lists them. `GET /api/projects/{slug}/agents/{handle}` gains `highlights {confirmed, not_right,
  median_ms_to_confirm}`.
- Share links see studies read-only: Read only, no answers, no audits. Only a link for a whole run opens that
  run's study; sample, branch and range links see only their own target (the study is a 404).

### MCP

`list_studies(project)`, `get_study(study, blind?)`, `list_claims(study, blind?)` and `get_claim(study, idx, blind?)`
(the same omissions as the API), `get_judge_audit(id)`. Agents do not answer claims or label audit items: both
measure people.

### Frontend

- `/studies/:slug` (`?tab=claims|timeline|ledger|transcript|brief`), `/studies/:slug/review`,
  `/p/:project/review/:audit`.
- The Results tab's judge line and "Audit this judge…" (spec 11; Flow C of [12-l2-review-ux.md](12-l2-review-ux.md)).
- No new kit components. Tokens `--rate-0…4` are spec 11's. Built from the kit; every view passes the contrast
  check at 1280 and 390 px in both themes.

### Statistics

`cosmos.stats` gains Cohen's κ (undefined when labels or judge are constant: shown as "–").

## Fixtures

- `tests/fixtures/l2-audit`: an audit folder exported by `experiments.l2.share --dry-run` (or its export step)
  from a mock audit in ma-auto-evals, with two experiments, made by `scripts/make_l2_fixtures.py` (spec 11's
  script, extended) and pinned to the commit it ran at. Its `claims.json` is edited by the script to include one
  claim of each kind, one disagreement with the recount and one unresolved citation; the README says so.
- A variant of the same claims using `citations` instead of `evidence`.
- The web mock: a study with 9 claims (2 disagreeing, 1 `existence`, 1 unresolved citation) and a judge audit of
  12 items.

## Acceptance

- Upload: the fixture audit and its experiments, in either order, make one study linking every run. An upload
  without `study` behaves exactly as before. Malformed `study/*.json` files become warnings; nothing raises.
- Claims: every claim shows its verdict and recount; every resolvable citation opens the right cell, message or
  transcript row; unresolved ones are listed and badged; `citations` and `evidence` fixtures both load; the
  recount agrees with L2 on the fixture's recountable claims except the planted disagreement.
- Blind: with `blind=1`, `GET …/claims` returns no verdict data for unanswered claims and returns it after an
  answer, and `GET /api/studies/{slug}` omits `conclusions` and `review` while any claim is unanswered (tests
  check both whole payloads); MCP `get_claim` and `get_study` match.
- Accuracy: q₀ and q₁ count only blind answers on recountable claims (a test with Read answers and `existence`
  answers that must be ignored). The panel is absent until there are blind answers on recountable claims L2
  got wrong: `GET …/accuracy` returns `null` and the study page renders no panel and no empty state (API test
  and browser check).
- Judge audit: the sample is reproducible from its seed and stratified per cell; item payloads leak no judge
  label, scenario, variant or condition before the reveal; agreement and κ match hand-computed values,
  including an undefined κ.
- "Not right": any member who can confirm can reject; an outsider gets 404; a rejected proposal leaves the
  unconfirmed list and stays on record; confirming it is 409; the agent's totals are right on a fixture.
- `smoke_stack.py` checks every new endpoint. `browser_check.cjs` covers the study page, blind review before
  and after an answer, a judge-audit item and its reveal, and the proposals list, at 1280 and 390 px in both
  themes.

## Build steps (one task each, in order)

1. **12.1**: studies, the audit run, the study page. SPEC.md: database, API, routes.
2. **12.2**: claims, citations, recount, Read, blind review, reviewer accuracy, MCP. SPEC.md: as above.
3. **R10** (after spec 11's Results tab): judge audits.
4. **R12** (independent of the rest): "Not right" on proposals.

## Deploy notes

Migrations `0019`, `0020`, `0022` and `0023`. Studies appear only for audits shared after ma-auto-evals'
export change; re-share older audits to see them. No new variables.

## Open questions

1. **Citations field.** Claims carry their citations in `evidence` today. Will L2 add a separate
   `citations` field, and will its items gain anything (a note, a resolved message id)? Default: read
   `citations` when present, else `evidence`, rendering any extra fields as text.
2. **The audit upload.** The export change (the audit run, `study` in each manifest) is L2's. Default as
   above.
3. **Exporting human labels** (claim answers, audit labels) to ma-auto-evals for L2's auditor-bench (L2 spec
   §9.2). Out of scope here; later, with pseudonyms.
