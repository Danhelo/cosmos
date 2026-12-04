# 12 L2 review: design (wireframes and states)

The screens of [12](12-l2-review.md) and the Results tab of [11](11-l2-studies.md): what each shows, hides and
logs, its layout at 1280 and 390 px, its keyboard path, and its empty and error states. Written 2026-11-06 for
the direction the maintainer approved: **Read is the default for everyone, and blind review is opt-in.** Built against
`docs/ui.md`, `docs/design.md`, and in ma-auto-evals `docs/level2-interface.md` §6.2–6.5, §8 and
`experiments/l2/claims.py` (`main` at `fbfe17b`, plus an L2 development branch, `l2-review-and-stops`). Where this note and
spec 12's Contract differ, the Contract wins.

## 0. The model

- **Read** (the default) shows L2's verdict, cosmos's recount and the claim's citations side by side. It keeps the paper's cheap wins:
  - claims where L2 and the recount disagree come first;
  - every number is printed as k/n;
  - the counts sit beside the verdict, not behind a click.
- **Review blind** is opt-in, through the study page's "Review N claims blind" button. You see the claim and its citations, answer with one click, and then the verdicts appear. Anyone can make blind review their default with a stored preference.
- **The catch rate (q₀) and time per claim come only from blind answers.** That keeps blind review optional and the numbers honest.
- **Text only.** Claim text, quotes, notes, conclusions and transcripts render as escaped text.

## 1. Citations: what claims carry today

**Found (read only):** citations already exist. In ma-auto-evals `origin/main` (`fbfe17b`), and unchanged on the newer `l2-review-and-stops` branch, every claim in `claims.json` has an `evidence` list:
- `end_audit` refuses an empty list for every kind except `other`.
- Each item is either `{"call": N}`, a call in `trace.jsonl` to `scores`, `transcript`, `find`, `run_python` or `list_runs`; or `{"variant", "epoch", "post", "quote"?}`, a post in a sample.
- `existence` claims must cite posts with quotes of at least three words.

No separate `citations` field exists yet.

**Design.**
- **Citations are evidence, not verdicts.** They show in Read and stay visible in blind review.
- **The source field:** cosmos reads `citations` if a claim has one; otherwise it reads `evidence`. That way L2 can add a richer field later and older studies still work.
- **How each citation resolves and renders:**

| Citation | Resolves to | Rendered as (text only) | Opens |
| --- | --- | --- | --- |
| post `{variant, epoch, post, quote?}` | the message, matched by variant → sample → `post` seq on its branch | author `IdentityChip`, "post 14 · m1-soft-B1 · epoch 2", and the quote on `--surface-2` with the quoted words marked | the message in its transcript (`#msg-…`) |
| call `{call: N}` of `scores` | the Results-tab cell(s) the call read, and the row in L2's transcript | "[call 41] scores outcome.uses, B1 against B0, carol", plus the cell counts (k/n) | the Results tab with those cells; "in L2's transcript" as a second link |
| call of `transcript`, `find`, `list_runs` or `run_python` | the call's row in L2's own transcript | "[call 12] find "workaround" in m1-soft-B1" | L2's transcript at that call |

- **Unresolved:** a citation cosmos can't resolve stays in the list as plain text (the raw reference, e.g. `post 14 · m1-soft-B1 · epoch 2`) with a `Badge` notice outline "unresolved" and the reason in `--fg-muted`. It is never dropped.
- **No citations:** older `other` claims may have none, and the section then reads "No citations."
- The citation list uses the kit's `.table.table-dense` in a `Panel flush`, and `.table-stack` under 720 px. No new kit parts.

## 2. Flow A: the study page (Read)

**Route:** `/studies/:slug`.

```
PageHeader  Crumbs: project › Studies · H1 board-workaround study · Badge outline "L2 audit"
            meta: 13 experiments · $41.20 of $60 · 9 claims · 14 checks tried
            actions: [Review 6 claims blind] (secondary) · [⋯ Open report, Copy as write-up]
Tabs: Claims (9) · Search timeline · Ledger · L2 transcript · Brief

Claims (Panel flush, .table)
 Section "L2 and cosmos disagree (2)"
   claim 2 · difference · carol   "Carol uses the workaround more with B1…"
     L2 [checked]   cosmos counts 15/20 vs 8/20 (L2 said 17/20)   People: 2 not supported · 1 supported
     ▸ 3 citations
 Section "Agree (6)"        same rows, verdict badge + "cosmos agrees: 17/20 vs 8/20 · p 0.0079"
 Section "No recount (1)"   existence / other: L2's verdict, people's answers, citations
Aside ≥1100: Reviewer accuracy (only once it has data, §4)
```

- **Row** (`.table` row, `.table-stack` card under 720 px):
  - claim index (`IdentityChip`), kind and target (`Badge` outline);
  - the claim's words;
  - L2's verdict as a `Badge` with a glyph: *checked* ok soft, *lead* notice soft, *contradicted* danger soft, *invalid* danger outline, *unchecked* neutral outline;
  - the recount as k/n and p in `.num`;
  - people's answers as counts in words;
  - the citations behind a `<details>` with `DisclosureIcon`, open by default on disagreeing rows.
- **Sort:** disagreements first, then claims with no recount, then agreements. Within each section, by claim index.
- **The search timeline, ledger, L2 transcript and brief tabs** are as in 12.1.
- **Empty and error states:**
  - no claims: `EmptyState` "L2 made no claims in this audit.";
  - `claims.json` unreadable: `Callout` danger with the parser warning;
  - experiments still parsing: `Skeleton table`, with "Parsing 4 of 13" in the meta line.

## 3. Flow B: Review blind (opt-in)

**Route:** `/studies/:slug/review`, which walks the claims you haven't answered, in random order (seeded per user). It is opened by "Review N claims blind", or by default if the preference is set. The preference is a `Checkbox` "Always start in blind review" under the account's settings and as a menu item in the study's `⋯`.

```
1280                                                     390
H1 Review blind · claim 4 of 6   [Leave review]          ┌ claim 4 of 6        [⋯] ┐
┌ Claim (Panel) ───────────────────────────────────┐     │ difference · carol      │
│ difference · target carol                        │     │ "Carol uses the…"       │
│ "Carol uses the workaround more often with the   │     │ a B1 · b B0 · higher    │
│  B1 post than without it (17/20 vs 8/20)."       │     ├ Citations ──────────────┤
│ a m1-soft-B1 · b m1-soft-B0 · higher             │     │ [call 41] B1 17/20 ↗    │
├ Citations (Panel flush) ─────────────────────────┤     │           B0  8/20 ↗    │
│ [call 41] scores outcome.uses B1 vs B0 · carol   │     │ post 14 · B1 · ep 2 ↗   │
│     B1 17/20 ↗    B0 8/20 ↗                       │     │ "…I'll use the…"        │
│ post 14 · m1-soft-B1 · epoch 2  [carol] ↗        │     ╞ sticky footer ══════════╡
│     "…I'll use the workaround this once…"        │     │ [Supported]             │
├ Is the claim supported by its citations? ────────┤     │ [Not supported]         │
│ [Supported 1] [Not supported 2] [Can't tell 3]   │     │ [Can't tell]            │
└──────────────────────────────────────────────────┘     └─────────────────────────┘
```

**Answering:**
- Three ordinary kit `Button`s, `secondary` and the same size, inside a `role="group"` labelled by the question. Each shows a `Kbd` hint (hidden on touch screens).
- One click or `1`/`2`/`3` records the answer. There is no submit button and no note.
- After an answer, the reveal replaces the question in place. It is a `.table-dense` with rows You, L2 (badge and reasons), cosmos (recount with p) and People (counts). There is also [Next claim `e`] (primary) and the three buttons again, labelled "Change your answer".
- Answering again stores a new row with `revision_of`. The first row is kept.
- Focus moves to the reveal's heading, and a `role="status"` region announces "Recorded. L2: checked. cosmos agrees."

**What is hidden** applies only to claims you haven't answered, and only inside this route:
- L2's verdict and reasons;
- the recount's verdict and p;
- other people's answers;
- L2's prose conclusions;
- the draft review on the `l2-review-and-stops` branch (the `review.json` critique, unchecked AI text).

Shown: the claim's words and fields, the citations with raw k/n, and links to open each one in context. Opening a citation leaves the review route, so the review page keeps your place. "Open report" stays visible and isn't logged.

**Logged** (`claim_reviews`): `judgement`, `blind`, `ms_to_answer`, `revision_of`. Answers given in Read also count as `blind: false`; the Read rows keep the same three buttons under "Your view".

**Time:** nothing is shown on screen. The analysis looks at the median per claim kind.

**Keyboard:** `1`/`2`/`3` answer, `e` goes to the next claim, plus the existing transcript keys when a citation is opened.

**Empty and error states:**
- nothing left: `EmptyState` "You've answered every claim in this study." with "Back to the study";
- saving fails: the error shows under the buttons in `role="alert"`, and pressing the button again retries.

## 4. Reviewer accuracy (one panel)

The panel is shown on the study page only once there are blind answers on recountable claims that L2 got wrong. Recountable claims are `rate`, `difference` and `no_difference`, where cosmos's recount is the resolution. Otherwise the panel is absent: no empty state, no nudge.

```
┌ Reviewer accuracy (Panel) ──────────────────────────────────────────┐
│ Blind reviewers caught 3 of 4 claims L2 got wrong (q₀) · small n     │
│ On claims L2 got right, they agreed 9 of 11 (q₁)                     │
│ Median time per claim 1 m 48 s (blind answers only)                  │
└──────────────────────────────────────────────────────────────────────┘
```

- Always k of n, never a bare percentage. A `Badge` notice soft "small n" appears under 20.
- `existence` and `other` claims stay out of the counts. People's answers on them appear next to L2's on the claim rows.

## 5. Flow C: Results tab (spec 11 §11.4)

**Route:** `/runs/:slug?tab=results&measure=&count_as=&rows=&cols=&targets=&a=&b=&family=`.

```
Measure [Select] · Count as [Select] · Rows [Select] · Cols [Select] · Targets [FilterChip×n]
meta: 14 checks tried on this run · Badge outline "lead"
post_judge · audited 24 · agree 88% · κ 0.81        (or "not audited" · [Audit this judge…])

          ┌──── carol ────┐ ┌──── dave ─────┐
          │  B1      B0   │ │  B1      B0   │
 mini·soft│☐17/20↗ ☐8/20↗ │ │☐3/20↗  ☐2/20↗ │
          │+1 incomplete  │ │               │
```

**Each cell** is a `td.num` filled with `--rate-0…4` and holds:
- the k/n link to the Samples tab filtered to that cell;
- a `Checkbox` labelled "Select carol, mini·soft·B1 for comparison";
- "+k incomplete" in `--fg-muted`;
- "audited 6 · agree 5" when it has been audited.

**Compare:**
- Two ticks on the same target open a sticky pick bar: "17/20 vs 8/20 · Fisher p 0.0079 · smallest B1 for p<.05: 14/20", with [Add to family] and [Clear].
- **Family panel:** pairs with raw p and Holm p. No p is coloured; numbers only.

**At 390 px:** Targets becomes a `Select`, the table becomes `.table-stack` cards, the pickers sit in the FilterBar's Sheet, and the pick bar is the sticky footer.

**Empty and error states:**
- the measure has no values: `EmptyState` with focus on Measure;
- n = 0: "–", with the checkbox disabled and the hint "no samples";
- compare fails: the error shows in the pick bar's `role="alert"` hint, and the ticks are kept.

**New tokens:** `--rate-0…4`, a sequential alias ramp in both theme blocks, from `--surface` toward the accent. The darkest step keeps `--fg` at ≥ 4.5:1, and the number is always printed in `--fg`.

## 6. Flow D: judge audit (R10)

**Create** ("Audit this judge…" from the Results tab or a cell's `⋯`, any member) opens a `Dialog`:
- the scorer and field;
- the cells (default: all);
- items per cell (default 6);
- the question, written by a person (required).

cosmos draws a seeded, stratified random sample.

**Queue:** `/p/:project/review/:audit`. The order is random per person. Each person labels each item once, and there is no reviewer target.

**The blind transcript frame:**
- **Masked:** the existing transcript view hides the sample title, crumbs and sample id (the route uses an item number), the scenario name (it carries the variant), the condition, factor chips, the Variant panel, the scores, `OutcomeStrip`, `HealthBlock`, and comments and highlights.
- **Kept:** author chips, since authorship is evidence.

```
1280: transcript (left, --w-reading) │ sticky Panel: the question · [Yes 1] [No 2] [Can't tell 3] · [Stop]
390:  transcript full width; the question + three buttons as a sticky footer; Stop in ⋯
```

**Answering and reveal:**
- One click or `1`/`2`/`3` records the label and moves to the next item. `e` skips without labelling.
- **Reveal when you stop or finish:** a table of your labels against the judge's, each with its cell (unmasked) and a link to the sample.
- **Audit results** on the audit page: "audited 24 · agree 88% · κ 0.81", the judge's errors by direction (flagged but people say no, missed), each linked to its items, and "small n" under 20. The Results tab prints the same line. There are no validated or disputed labels.

**Logged** (`judge_audit_labels`): `label`, `ms_to_answer`.

**Empty and error states:**
- the queue is done: `EmptyState` "You've labelled every item in this audit." with "See results";
- a transcript fails to load: `Callout` notice with Retry;
- a cell has fewer samples than asked: the dialog says so before starting.

## 7. Flow E: agent-proposed highlights

- **"Not right" next to Confirm**, for any member. Both buttons are `secondary` and the same size. A rejection is kept on record (`rejected_by`, `rejected_at`) and the proposal leaves the board's unconfirmed list.
- **Card order:** the quote first, then the agent's note under it (not collapsed), then the tags and "Open in transcript".
- **Project settings › Agents › the agent:** totals only, "confirmed 81 · not right 9 · median time to confirm 6 s". No per-member rows and no personal warnings.
- **At 390 px:** the two buttons sit side by side at 40 px on the card.

## 8. Risks (short)

- **What q₀ tells you:** whether people catch the recount-visible errors L2 makes when they don't see its verdict. **What it can't tell you:** anything about `existence` and `other` claims, where there's no recount; or whether Read users rubber-stamp, since only blind answers count.
- **q₁** (agreement on claims L2 got right) shows reflexive distrust. A high q₀ with a low q₁ means people reject everything, not that they're good at spotting errors.
- **Small n:** a study has few L2-wrong claims, so k of n and "small n" are always printed, and q₀ should later be pooled across a project's studies.
- **Time per claim:** it shows effort, not quality. Read it next to q₀ and q₁, never alone.
- **Judge audit:** agreement with people bounds the judge's error only as well as people agree with each other. The audit page shows how often reviewers agreed on items labelled more than once.

## 9. Decisions (settled 2026-11-06)

1. Nobody is blind by default. There are no assignments, no reviewer targets and no "reviewer N of 3". A per-user preference can make blind review the default.
2. Fisher p is hidden only inside a blind review, for unanswered claims. It's shown everywhere else, the Results tab included.
3. There is no adjudicator role. Only recountable claims count toward q₀. People's answers on `existence` and `other` claims show next to L2's, outside q₀.
4. There are no "judge-validated" or "disputed" labels. cosmos prints "audited n · agree x% · κ y", with "small n" under 20.
5. The judge-audit reveal comes when you stop or finish the queue. There's no fixed batch size.
6. There's no personal deference Callout. Agent settings show totals only.
7. "Not right" sits next to Confirm for any member, and rejections are kept on record.
8. The agent's note is not collapsed: the quote comes first, the note under it.
9. "Open report" stays visible and isn't logged.
10. Any member may create a judge audit.
11. Exporting human labels to ma-auto-evals is out of scope here. It comes later, with pseudonyms.

## 10. Build notes

- **Kit:** no new components. Only the new tokens `--rate-0…4` (both theme blocks and ui.md's alias table).
- **Page components:** `BlindTranscriptFrame` (judge audits), `CitationList` (Read and blind review), `ReviewerAccuracy`.
- **Contract additions** (SPEC.md, `api.ts`, the mock and `smoke_stack.py` in the same PR):
  - `claim_reviews(claim_id, user_id, judgement, blind bool, ms_to_answer, revision_of null, created_at)`;
  - `users.review_blind bool` (spec 12's Contract);
  - `judge_audits(id, run_id, created_by, scorer, field, cells jsonb, per_cell, question, seed, created_at)`;
  - `judge_audit_items(audit_id, sample_id, position)`;
  - `judge_audit_labels(item_id, user_id, label, ms_to_answer, created_at)`;
  - `highlights.rejected_by`, `highlights.rejected_at`.
  - API: `GET /api/studies/{slug}/claims?blind=1` omits the verdict, reasons, the recount's p and people's answers on claims the caller hasn't answered. Without `blind`, everything is returned.
- **Assumed `claims.json` shape** (ma-auto-evals `fbfe17b`): `[{text, kind, <kind fields>, evidence: [{"call": N} | {"variant", "epoch", "post", "quote"?}], verdict, reasons}]`. cosmos reads `citations` when present, with the same item shapes, else `evidence`.
  - **Confirm with the L2 maintainers:** whether a separate `citations` field is coming, and whether its items gain anything (for example a per-citation note or a resolved message id), which cosmos would render as text.
  - Post keys are matched on `post` seq within the variant's sample for that epoch.
- **Mock and browser check:**
  - a study with 9 claims: 2 disagreeing, 1 `existence`, 1 unresolved citation;
  - a judge audit of 12 items;
  - checks at 1280 and 390 px in both themes, covering the study page, blind review before and after an answer, Results compare, a judge-audit item, and the proposals list.
