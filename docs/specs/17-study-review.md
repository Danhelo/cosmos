# 17 Study page and blind review

Status: built (in 2.0.0, night sky redesign), agreed with `redesign/RULINGS.md` · Depends on:
[14](14-shell-home-palette.md) (shell, review layout, side panel and its `hold`, palette, study list fields),
[15](15-threads-agents.md) (safe Markdown renderer, `openThread`, the Threads tab), [16](16-reports.md) (`StudyWriteup`,
`ReportsShelf`, the report views that show the veil), [18](18-run-sample-pages.md) (the transcript's blind
frame), [19](19-motion-detail.md) (motion tokens, type sizes, empty states) · Builds on: specs
[11](../../docs/specs/11-l2-studies.md), [12](../../docs/specs/12-l2-review.md) and
[12-ux](../../docs/specs/12-l2-review-ux.md) as built · Migration: `0031_study_reveals`, written by package
00-schema from "Schema (built by package 00-schema)"

Written against cosmos `main@c574579` plus the uncommitted phase 1 working tree (tokens, fonts, starfield,
dark default), the brief (`redesign/DESIGN-BRIEF.md`) and the boards `Study.dc.html` and `Review.dc.html`. Where the
brief and a board differ, the brief wins; each place this spec departs from a board says why. Where
`redesign/RULINGS.md` and this text could differ, the ruling wins. Paths are relative to the cosmos repository.
`file:line` points at today's code.

This spec owns the veil: the server rule (`studies.has_seen`), the record of reveals (`study_reveals`), the
`Veil` component, claims, blind review, the tokens `--side-a` and `--side-b`, and `cosmos.quotes`. Specs 14, 16
and 18 ask the veil; they never decide it.

## 1. Goal and what changes for the person using it

A study is one L2 audit: what the auditor set out to test, what it tried, what it spent and what it claims.
Today the study page opens on every verdict at once (`web/src/pages/StudyPage.tsx:222` makes Claims the
default, `web/src/pages/study/Claims.tsx:262` lists every claim with its verdict), and blind review is a side
door. Principle 4 of the brief turns this around: a person's own judgement comes first.

What changes:

- **Conclusions wait for your answer while you review blind.** A study's conclusions show at once; blind
  review is a choice per study (the owner's decision, §11). One rule everywhere: from the moment a member
  starts blind review of a study until they have answered every claim or pressed a reveal, cosmos does not
  show them its conclusions; one press shows them, and that press is recorded. Veiled during blind review: the
  auditor's verdicts, the recount outcome, teammates' answers, reviewer accuracy, the auditor's conclusions,
  the Write-up tab, the audit run's reports and the files that carry results. The server leaves them out of
  its responses (§4.1). Nothing is hidden from a member who never started. The Brief, Search, Ledger and Transcript tabs, the audit run's page and its file names
  stay open: they are the raw record (decision 13).
- **The study page has six tabs**: Write-up, Claims, Search, Ledger, Transcript, Brief. The tab list is data,
  so a later feature can add a tab (a "Hypotheses" tab after Claims). The header is the question in its
  author's words and one line of counted facts.
- **Claims are grouped by what the recount found** ("Doesn't hold on recount", "Can't be recounted", "Holds
  on recount"), one claim open at a time with the auditor's numbers, the recount and people's answers side by
  side.
- **Blind review is a page in spec 14's review layout**: no sidebar, no side panel, no agents. One claim at a time, with the
  evidence shaped by the claim's kind: a difference shows every run of both sides as a dot; a rate shows one
  row; a quote claim shows the quoted post in its transcript with any earlier post by another author that has
  the same words; anything else shows its citations. Keys 1, 2 and 3 answer, e sets a claim aside. The
  results come once, at the end of a pass.
- **The server decides whether an answer is blind**, from whether the person was reviewing the study blind
  when they answered (§4.1). A reveal is recorded per person and study with the reason it happened (`via`), so a later
  feature can record one for its own reason (opening a live audit, for example).

Nothing is removed. §3 lists where every existing control goes.

## 2. What you see

Sizes and colours come from the boards, snapped to the token scales of `docs/ui.md` (spacing `--s-*`, radii
`--r-*`, type `--text-*`). Spec 19 adds `--text-32` / `--lh-32` and `--text-40` / `--lh-40` (Instrument Serif
only) to `tokens.css` and the type table of `docs/ui.md` (19-A); this spec uses them. Board sizes snap as
follows: 44 → 40, 36 → 32, 26 → 24, 21 → 20, 13.5 → 14, 12.5 → 13, gaps of 9 → 8, 18 → 16, 22 → 24, 26 → 24.
Panel radius is `--r-14`; controls are `--r-6` (8px), including the answer buttons the board draws at 14
(brief: "radius 8 for controls").

The two themes use the same tokens. Night: `--surface` panels on `--bg` with the sky behind; daylight: white
panels on paper, no sky. Every colour below is a token; no colour is written in a page file.

**Text that is long.** Authored headings (the study's question, a claim's words) are never clamped. A study
`h1` over 160 characters drops from `--text-32` to `--text-24` (`--text-20` on phones); a blind review `h1`
over 160 characters drops from `--text-40` to `--text-32` (`--text-24` on phones). The question is at most
300 characters (§4.2). Long unbroken strings break (`overflow-wrap: anywhere`).

### 2.1 The study page (`/studies/:slug`)

The page sits in spec 14's shell: the sidebar marks **Studies** active. The main column is `--w-reading`
(960px) plus the aside on the Claims tab and, above 1100px, the reports rail on the Write-up tab: the write-up
has the page's width beside its rail, so its text and margin notes sit side by side.

**Header** (top to bottom, in source order; kit `PageHeader`):

1. Crumbs: `Studies` (link to spec 14's list, `/p/:project/studies`) › the study's name (mono, plain text,
   current page). Then the outline badge `L2 audit` in auditor violet (`--author-auditor-fg` text,
   `--author-auditor-edge` edge; `pages/study.css` joins the authorship files, §6.2), as the board draws it.
   The badges sit in `span.study-marks`, a list that later features add to after `L2 audit` (a "steered · n"
   mark from live steering); the page passes them as one `marks: ReactNode[]` array, empty today.
2. Actions at the right of the crumb row: `Review blind` (primary, the starlight fill) while the member has
   unanswered claims and blind review is not closed (`blind` is `none` or `open`); it starts blind review
   (`api.startBlind`, §4.3) and then opens `/studies/:slug/review`; and the `⋯` menu (`More study actions`).
   Once blind review is closed, or every claim is answered, there is no primary action. On a share link neither
   is shown. A failed start stays on the page with the kit's error toast `Couldn't start blind review. Try
   again.`
3. `h1`: the study's question (§4.2 `question`), Instrument Serif `--text-32`, max width 760px. With no
   question the `h1` is the study's name in Geist 600 `--text-24` (an identifier, not authored text).
4. The meta line, `--text-13`, `--fg-muted`, items separated by ` · `, every number in tabular mono:
   - the question's byline: `from the brief` (absent with no question);
   - `{n} experiment(s)` (experiment runs that arrived);
   - the spend: `$0.0732 of $1.00` (today's `spendLine`, `web/src/lib/studies.ts:12`); absent without a
     ledger. This is the only place on the page the spend is written as text (§2.6 draws it as a bar);
   - `{n} claim(s), {m} answered by you` (`, {m} answered by you` absent on a share link);
   - `{n} extra check(s)` (spec 11's `result_checks` across the study's runs), `no extra checks` at 0.

The board's five-step "How the audit went" row is not built (decision 9).

**`⋯` menu** (kit `OverflowMenu`, label `More study actions`), in this order:

- `Open the audit run` (to `/runs/<audit slug>`; absent until the audit run exists);
- `Show the verdicts` (only while the member is reviewing the study blind, `blind` `open`; the same action as
  the veil's button, §2.3);
- `Always start in blind review: on` / `Always start in blind review: off` (toggles `users.review_blind`;
  toast `Studies open in blind review while you have claims to answer.` or `Studies open in the Read view.`
  as today, `StudyPage.tsx:256`);
- then, under a separator, spec 14's `usePageOverflowActions()` (actions a later feature registers with
  `overflow: true`); nothing extra when it is empty.

The menu closes on select (kit behaviour). Copying the page's link is spec 14's palette row "Copy the link to
this page" (the URL carries the tab and the claim).

**Tabs** (kit `Tabs`, `label="Study"`, `panelId="study-tab"`; `?tab=` in the URL). The list is data:
`STUDY_TABS` in `web/src/lib/studies.ts`, each `{key, label(study), count?(study), shown(study, share)}`, in
order; the page renders whatever the array holds, so a later feature inserts its tab (a "Hypotheses" tab
after Claims) with one entry and its panel component.

| Tab | `?tab=` | Count | Shown when |
| --- | --- | --- | --- |
| `Write-up` | `writeup` | none | `StudyDetail.has_writeup` or `StudyDetail.reports` > 0 (§4.2). Label `Reports` when there are shelf items but no write-up. |
| `Claims` | `claims` (default) | number of claims | always |
| `Search` | `search` | number of launches | always |
| `Ledger` | `ledger` | none | always |
| `Transcript` | `transcript` | none | always, except on share links (as today, `StudyPage.tsx:220`) |
| `Brief` | `brief` | none | always |

`?tab=timeline` (today's name) is replaced by `?tab=search` on arrival (`replace: true`). The default tab is
Claims for everyone (decision 4). Choosing a tab keeps `claim` only on Claims and drops the transcript's
`branch`, `kind` and `agent` (today `StudyPage.tsx:226-238`).

**Shown, and while reviewing blind.** By default the page shows everything: the Claims tab of §2.2 in full
(groups, counts, accuracy), the write-up, the conclusions, the aside and the side panel, to a member who has
answered nothing as to one who has answered every claim. A member's `blind` (§4.1, RULINGS "Sixth round") is
`none` (never started), `open` (started and not seen) or `closed` (started and seen); `seen` is false only
while it is `open`. Then the Claims tab, the Write-up tab and the conclusions on the Brief tab show the veil
(§2.3), the aside leaves out `Blind reviewers` and `Ask about this study`, and the side panel is held: its
Threads and Ask tabs show the veil (§5.5). The Search, Ledger and Transcript tabs and the brief itself are
never veiled. Share links are never veiled.

**Preference.** With `users.review_blind` set, arriving on `/studies/:slug` without `?tab=` while the member
has unanswered claims and blind review is not closed opens `/studies/:slug/review` (`replace`), which starts
blind review itself (§2.9).

**States of the whole page**

- Loading: still placeholder shapes (kit `Skeleton`): a crumb line, a two-line serif title block, the meta
  line, the tab row and four claim rows. No spinner, no shimmer. Spec 19's brand mark orbits while the route
  loads.
- Not found (404 from the API): `ItemNotFound` (`components/NotFound.tsx`, spec 19's `away` drawing), title
  `Study not found`, body `No study has this address, or you cannot open its project.` (today
  `StudyPage.tsx:311`).
- Error (any other failure): kit `ErrorBox` (`components/States.tsx`) with `Retry`.
- Document title: the study's name; `Study not found` on 404.

**Phone (390px).** Spec 14's phone bar replaces the sidebar. 16px gutters. Crumb row with `Review blind` and
`⋯` at its right (`PageHeader` puts actions under the title when they do not fit). `h1` at `--text-24`. The
meta line wraps. The six tabs scroll sideways inside the tab strip with the kit's fade at the cut edge; the
page never scrolls sideways. The Claims aside comes after the claim list.

**Keyboard and focus order.** Spec 14's skip link → crumbs → `Review blind` → `⋯` → the panel toggle → the tab
strip (arrow keys move between tabs, kit behaviour) → the tab panel → the aside. Every control has the
starlight focus ring.

### 2.2 Claims tab (the default view)

What every member sees by default, and once blind review is closed. With nothing answered yet, `People` reads
`You have not answered` and the claim's own answer row (`Your view`) offers the three answers, not blind.

Layout at 1280: main column (`flex: 999 1 480px`) and the aside (`flex: 1 0 280px`, max 340px), gap `--s-32`.
At or under 1100px the aside goes under the main column.

**Groups** (`section.claims-group`), in this order, each a heading (`h2.claims-group-title`, `--text-13`,
weight 500) and its rows, gap `--s-8`:

| Group | Heading | Colour | Which claims |
| --- | --- | --- | --- |
| fails | `Doesn't hold on recount · {n}` | `--danger-fg` | `recount.holds === false` |
| none | `Can't be recounted · {n}` | `--notice-fg` | `recount` null (existence, other) or `recount.holds` null (a reason) |
| holds | `Holds on recount · {n}` | `--ok-fg` | `recount.holds === true` |

An empty group is left out. Within a group: claims where the recount disagrees with the auditor
(`recount.agrees === false`) first, then by claim index. The holds group is folded by default: its heading is
a row with `Show` / `Hide` at its right (a button, `aria-expanded`), unless the open claim is in it.

This replaces today's sections "L2 and cosmos disagree", "No recount" and "Agree" (`web/src/lib/claims.ts:25`);
disagreement is still surfaced first inside each group and is named in each row's note and in the open claim
(decision 2).

**A claim row** (folded, `.claim-row`), a `button` with `aria-expanded="false"` and `aria-controls` the card:

- `#7` mono `--text-12`, `--fg-muted`;
- the claim's words, Instrument Serif `--text-20`, `--fg`;
- the note at the right (under the words below 720px), `--text-13`, `--fg-2`: `{verdict} · {recount} ·
  {people}` (`rowNote`, `lib/claims.ts`): `{verdict}` is the auditor's verdict word (`checked`, `lead`,
  `contradicted`, `invalid`, `unchecked`); `{recount}` is `recount {k}/{n}` for a rate, `recount {a.k}/{a.n}
  against {b.k}/{b.n}` for a comparison, or the no-recount label (`existence claims are not counted`, `other
  claims are not counted`, or the recount's own `reason`); `{people}` is today's `peopleLine` (`2 not
  supported · 1 supported`) or `no answers`. The recount's `reason` is the fixed label `claims.recount`
  stores (`src/cosmos/claims.py:150-214`), shown as written; it carries no code, so spec 16's
  `figureReasonLabel` (for figure twins) does not apply here.
- Row box: `--r-14`, hairline `--border`, padding `--s-12` `--s-20`; hover `--surface-hover`.

**The open claim** (one at a time; opening another folds this one). An `article.claim-card` in place of the
row, `id` `claim-<idx>`, `--r-14`, edge `--border-strong`, `--surface` fill, padding `--s-20`, gap `--s-16`.
No shadow: it does not float (brief: "shadows only on things that float").

1. Head: an `h3` whose only child is a `button` (`aria-expanded="true"`, `aria-controls` the card's body)
   that folds the card back to its row (the disclosure pattern; a heading may not sit inside a button). In the
   button: `#7` mono, then the claim's words in Instrument Serif `--text-24`; under the heading, the kind line, `--text-13` `--fg-muted` (`kindLine`, `lib/claims.ts`, the one helper for this line on every
   page): `{kind} · about {target} · {fields}` where `{kind}` is `a difference`, `no difference`, `a rate`,
   `an existence claim` or `other`; `about {target}` is absent without a target, and `{target}` is shown
   exactly as recorded, in mono; `{fields}` is `{a} higher than {b}` / `{a} lower than {b}` (difference),
   `{a} against {b}` (no difference), `{variant} · {k}/{n} claimed` (rate), variant ids in mono; `· read up to
   round {r}` is added when the basis has `rounds`. Empty words: `The auditor gave no words for this claim.` in
   `--fg-muted` (today `Claims.tsx:141` says "L2 gave no words…").
2. Three cells in a row (`.claim-cell`, `grid`, three equal columns, gap `--s-12`; stacked under 720px), each
   `--r-10`, padding `--s-12`, fill `--surface-2`. Each has a label (`--text-11`, upper case, letter spacing
   .08em, `--fg-muted`), a bold line (`--text-14`, weight 500, tabular) and small lines (`--text-13`,
   `--fg-2`):
   - **`The auditor`**: bold `{k}/{n}` for a rate, else the verdict word; then the verdict as today's
     `VerdictBadge` (glyph and word, `Claims.tsx:14`; for a rate after `marked`); then the auditor's reasons as
     written, one line each, clamped to four lines with `More` / `Less`. cosmos does not parse numbers out of
     the reasons (decision 6).
   - **`The recount`**: bold `{k}/{n}` (rate; `{n}` counts runs with a value) or `{a.variant} {a.k}/{a.n}
     against {b.variant} {b.k}/{b.n}` (comparison) or `Not recounted`; then `holds` or `doesn't hold`; for a
     comparison `· Fisher p {p}` (today's `formatP`), and for `no_difference` also `· needs ≥ 0.05` (the rule,
     `src/cosmos/claims.py:222`, `stats.ALPHA`); `· {n} without a value` when `incomplete` > 0; then muted
     `{measure} counted as {count_as}` and, for probes, `(answer from the manifest)` or `(answer from the
     auditor's transcript)` (`adopted_from`). Not recounted: the reason. Each side's counts link to its
     Results cell (the `cells[].url` of the citation whose call is `recount.call`), so the evidence is one
     step away. When `recount.agrees === false` the label reads in `--danger-fg` and the cell fill is
     `--danger-bg`.
   - **`People`**: bold `peopleLine` or `No answers yet`; then `You: {Supported|Not supported|Can't tell}` or
     `You have not answered`.
3. Citations: the full citation list (today's `CitationList`, `Claims.tsx:97`): each resolved citation's
   author chip (posts), its label as a link (`[call 4] scores probe V1 against C0`, `post 13 · V1 · epoch 1`),
   `in the auditor's transcript` for a scores call (today "in L2's transcript", `claims.py:515`), its cells as
   `V1 15/20` links, the quote in a quote block, extra fields as text; an unresolved one as its reference, the
   notice outline badge `unresolved` and the reason. New for post citations with a checked quote (§4.4):
   `The quote is not in this post.` (`--notice-fg`) when `quote_found` is false, and `The same words earlier:`
   followed by `post 5 · agent:bob` links (one per earlier post) when `earlier` is not empty. More than ten
   citations: the first ten and `Show all {n} citations`. None: `No citations.`
4. `Your view` (`--text-13`, `--fg-muted`, the group's label) and the three buttons `Supported`, `Not
   supported`, `Can't tell` (`.claim-answers`, kit `Button` secondary, size sm, `aria-pressed` on the member's
   answer, a `Kbd` `1`, `2`, `3` in each, hidden on touch screens). A failed save shows under them in
   `role="alert"`: `Couldn't save your answer. Try again.` Answers here are stored as not blind (§4.1).
5. `Comment on this claim` (kit `Button` ghost, size sm; members only, unless reviewing blind): calls spec 15's
   `openThread({target_type: "claim", target_id: "{slug}:{idx}", compose: true})`
   (`components/threads/store.ts`), which calls spec 14's `openPanel("threads", threadKey(...))` and focuses
   the composer: the side panel's Threads tab opens on the claim's thread. Absent while the member reviews the
   study blind (the panel is held, §5.5) and on share links. Absent until 15-G lands.

The card shows no dot rows (decision 14).

**Which claim is open**: `?claim=<idx>` (or `#claim-<idx>`, which MCP links use today,
`src/cosmos/mcp/tools.py:2106`); else the first row of the first group. Opening a row updates `?claim=` with
`replace`; focus stays on the card's head button. Folding the card (its head button) removes `?claim=` and
returns focus to the row; no claim is then open until one is chosen.

**Keys.** `1`, `2`, `3` answer the open claim only while focus is inside its `.claim-card` and not in a field
(a `keydown` handler on the article, not a page-wide shortcut), so a stray key while reading elsewhere records
nothing.

**The aside** (`aside.study-aside`, label `About this study`), sections `--s-24` apart, each with a heading
`--text-11` upper case `--fg-muted`:

1. `What it tried`: up to five launches from the search timeline, each on a vertical hairline with a 9px dot,
   no glow (decision 8). Its state (`launchState`, `lib/studies.ts`):
   - `rejected` (`--danger-fg`) when `status` is `rejected`, `refused`, `failed` or `error`, or every variant
     is `rejected`;
   - else `launched with a warning` (`--notice-fg`) when any variant is `warned`;
   - else `launched` (`--ok-fg`) when `status` is `ran`;
   - else today's `launchLabel(status)` (for example `needs confirmation`) in `--notice-fg`.

   Line 1: the variant ids joined with ` + ` (mono) and the state word in the dot's colour. Line 2, two lines
   at most: for a rejected launch the first problem, for a warned one the first warning, each taken from the
   first variant that has one and prefixed by the state word (`rejected: …`, `warned: …`), Geist `--text-13`
   `--fg-muted` (validator text, not the auditor's); else the auditor's stated reason in Instrument Serif
   `--text-14` `--fg-2` (authored). Each links to the launch on the Search tab (`?tab=search#launch-<i>`, `i`
   its position in `study.experiments`). More than five: `All {n} launches` (link).
2. `Blind reviewers` (unless reviewing blind): today's reviewer accuracy lines (`accuracyLines`,
   `web/src/lib/claims.ts:141`), each with the notice badge `small n` under 20. Absent while
   `GET …/accuracy` is `null` (no empty state, no nudge, as today). Class `.study-accuracy` stays on it.
3. `Judge audits`: one line per judge audit on the study's experiment runs (§4.2 `judge_audits`):
   `{experiment} · {scorer}.{field} · audited {n} · agree {x}% · κ {y}` (today's `auditLine`), a link to
   `/p/:project/review/:id`, and `small n` under 20. The line's counts load after the page from each run's
   `GET /api/runs/{slug}/judge-audits` (one call per run that has audits); until they arrive the line is
   `{experiment} · {scorer}.{field}`. Absent when there are none.
4. `Ask about this study` (unless reviewing blind, members only): an 8px `--aurora` dot with no glow,
   the label, and a `Kbd` `⌘J`; calls spec 14's `openPanel("ask")`.

The spend is not repeated in the aside (it is in the meta line and on the Ledger tab).

**States**

- No claims: kit `EmptyState` with spec 19's `first` drawing, title `No claims in this audit`.
- `claims.json` unreadable: today's callout (`Claims.tsx:245-249`): danger, title `The claims could not be
  read`, the warning in mono. The audit run not there yet: the notice callout `The audit run has not been
  uploaded yet.` (`src/cosmos/studies.py:168`).
- Row warnings: today's notice callout `Some claims were read with problems` with each warning in mono
  (`Claims.tsx:250-260`), above the groups.
- Very long: claim words wrap (no clamp; they are the claim); reasons clamp at four lines; a study with 200
  claims renders all rows (rows are light; no virtualisation under 500).

### 2.3 The veil (while reviewing blind)

While the member is reviewing the study blind (`blind` `open`; RULINGS "Sixth round"): on the Claims tab, in place of the Brief tab's conclusions and
review, on the Write-up tab (around spec 16's `StudyWriteup`, §2.4), and as the side panel's `hold` (§5.5).
Spec 16's `ReportPage` shows the same component on the report views of a study's audit runs and on pages on a
study; spec 18 shows it in the Findings block of a study's audit run page.

**One component.** `Veil` (`web/src/components/Veil.tsx`, 17-E; exported for specs 14, 16 and 18):

```ts
export function Veil(p: {
  study: string;          // the study's slug
  label: string;          // the fixed line
  button: string;         // the reveal button's label
  blindLink?: boolean;    // adds the link "Continue blind review" to /studies/{study}/review
  onShown: () => void;    // called after the reveal succeeds; the caller reloads what it shows
}): JSX.Element;
```

**What it draws** (`div.study-veil`, rules in `styles/pages/study.css`): a box with a dashed `--border-strong`
edge, `--r-14`, padding `--s-16` `--s-20`, `--fg-2` (board `Review.dc.html:73-77`): a 16px `lock` icon
(`--fg-muted`, kit `Icon`, §5.4) optically centred on the first line, then the label line, the button (kit
`Button` secondary), the link when `blindLink` is set (`--text-13`, after the button), and under them,
`--text-13` `--fg-muted`: `Later answers are not blind.`

**Labels by place** (fixed; callers pass exactly these):

| Place | `label` | `button` | `blindLink` |
| --- | --- | --- | --- |
| Claims tab; the side panel's `hold` | `Hidden until you answer: the auditor's verdicts, the recount, teammates' answers.` | `Show the verdicts` | no |
| Brief tab, in place of the conclusions and the review | `Hidden until you answer: the auditor's conclusions and the review of the audit.` | `Show the conclusions` | no |
| Write-up tab (this page, around spec 16's `StudyWriteup`; where Home's "Read the write-up" lands) | `Shows the auditor's conclusions` | `Show the write-up` (`Show the reports` when the tab is labelled `Reports`) | yes |
| Spec 16's `ReportPage` for a file of a study's audit run | `Shows the auditor's conclusions` | `Show the report` | yes |
| Spec 16's `ReportPage` for a page on a study | `Shows the auditor's conclusions` | `Show the page` | yes |
| Spec 18's Findings block on a study's audit run page | `Shows the auditor's conclusions` | `Show the findings` | yes |

The link (`blindLink`) reads `Continue blind review` (it replaces `Review them blind first`: the veil shows
only while blind review is open). It calls `api.startBlind` like every control that leads to blind review
(§5.3), then opens `/studies/{study}/review`; a failed start shows `Couldn't start blind review. Try again.` in
the veil's `role="alert"` line and stays.

The button calls `api.revealStudy(study)` (`POST /api/studies/{slug}/reveal`, §4.3), then `onShown`. On the
study page `onShown` reloads the study and its claims, and every veil on the page lifts at once. A failed
reveal shows `Couldn't show them. Try again.` in `role="alert"` under the button. No dialog: the consequence is
printed beside the button (decision 7). On a share link no veil is drawn.

**Claims tab, while reviewing blind**: the veil block, then every claim in index order as a `.claim-row`:

- `#idx`, the claim's words (serif `--text-20`), the kind line (as §2.2 item 1) under them;
- at the right: `You: {answer}` for a claim the member answered; nothing for an unanswered one.
- An answered claim's row opens in place like §2.2 (its verdict, recount and people are returned: the member
  answered it, §4.1). An unanswered row is a link to `/studies/:slug/review?claim=<idx>` with `aria-label`
  `Answer claim {idx} blind`; it calls `api.startBlind` first, as every control that leads to blind review.

No groups, no counts of outcomes, no reviewer accuracy (it would say how many claims the auditor got wrong).
The aside keeps `What it tried` and `Judge audits`.

The header keeps `Review blind`; the veil does not repeat it (one primary per view).

### 2.4 Write-up tab

The tab renders spec 16's `<StudyWriteup slug veiled={!seen} share />` (`components/reports/StudyWriteup.tsx`):
the write-up with its rail (the shelf in list density and the selected block's thread), or, when the audit has
shelf items but no write-up, the shelf in cards density as the whole body (the tab is then labelled `Reports`).
On this tab spec 16's rail takes the place of the study aside. The tab is absent when `StudyDetail.has_writeup`
is false and `StudyDetail.reports` is 0, so this page shows no "no write-up" empty state; a `?tab=` naming a
tab that is not shown is replaced by `?tab=claims` (`replace: true`). The tab panel carries `data-reading`
(spec 19: the sky keeps still behind text being read).

**While reviewing blind.** This page draws the Write-up veil of §2.3 (`Shows the auditor's conclusions`, `Show
the write-up` or `Show the reports`, `Continue blind review`) and nothing else; `StudyWriteup` with `veiled`
renders nothing and fetches nothing, and the server sends no write-up and no shelf facts beyond kind, title and
author to this member (§4.1). No reading notice is drawn. The header keeps `Review blind`.

**Blind review that begins around a page's read.** Two rules keep a page from showing a study as it was a
moment before the server veils it.

- *In this tab.* The review page opened by its address starts blind review once its first read is back
  (§2.9). Left before that read came back, it starts nothing (`queueStartingBlind`'s `wanted`): nobody is
  recorded as reviewing blind for a page they did not stay on. Left while the start is on its way, the next
  page's reads wait for it: every `GET` of the client waits for a `POST …/blind` that has not settled
  (`whileStarting` in `api.ts`; at most 4 s, and a failed start holds nothing back), so the study page reached
  by Back reads `blind: "open"` and every tab draws its veil.
- *From another tab.* The page can hold `blind: "none"` while the server already veils the write-up. The
  write-up then answers `409` with `reason: "veiled"` (`veiledAnswer`, `lib/blind.ts`). That is not an error to
  show: the tab draws the Write-up veil at once and the page reads the study again (`onVeiled`), after which
  `blind` decides as above. An audit run's HTML report does the same when its frame answers so
  (`FrameReport`'s `onVeiled`: the report page reads its view again and draws the report's veil). The Claims
  and Brief tabs show what the page read until it is read again; an answer given there is never stored as
  blind (the claim card sends `blind: false`).

### 2.5 Search tab (today's "Search timeline")

The same content as today (`StudyPage.tsx:31-114`), restyled:

- Title `Launches, in the order the auditor asked for them` (today "…L2 asked for them").
- Each launch (`li.study-launch`, `id="launch-<i>"`, `i` its position in `study.experiments`) on a vertical
  hairline with a 9px status dot (`launchState` colours, §2.2): the experiment as a link to its run
  (`a.study-launch-name`; `Not launched` as text without a run), the status badge (`launchLabel`: `ran`,
  `rejected`, `refused`, …), `call {n}` mono, and the spend right-aligned in tabular mono (`no spend` muted).
  Then the auditor's reason in Instrument Serif `--text-16` (authored), or `The auditor gave no reason before
  the call.` muted; then `launch_reason` muted. Then the variants: id (mono link to the run filtered by
  scenario), outline badge (`launched`, `warned`, `rejected`, `proposed`), `{n} epochs`, rationale (Instrument
  Serif `--text-14`, authored), problems and warnings (Geist `--text-13`, muted, prefixed by `problem:` /
  `warning:`).
- Row warnings callout `Some proposed variants were read with problems` and the section warning as today.
- Empty: kit `EmptyState`, `first` drawing, `No experiments yet`.

### 2.6 Ledger tab

Today's content (`StudyPage.tsx:116-161`): the `stopped` notice; `Spend against the budget` (budget, spent,
spend by kind, reserve held back, remaining, run budget) and `By experiment` (each linked to its run), both as
`.table.table-dense` in flush panels (`.study-ledger`) with tabular mono numbers. New, above the tables: the
budget bar (`BudgetBar`): 5px tall, track `--surface-3`, fill `--accent-fg`, width spent/budget capped at
100%, `role="img"` with `aria-label` `{spent} of {budget} spent` (the same `spendLine` text). Empty: kit
`EmptyState`, `first` drawing, `No ledger`; a section warning in its place when there is one.

### 2.7 Transcript tab

Today's content (`StudyPage.tsx:163-180`): the audit run's sample in the transcript view, each `run_experiment`
call linked to its run's Results tab (`a.tool-call-link`, `Open exp-<n>`). Empty: kit `EmptyState`, `first`
drawing, `Transcript not ready`; the audit run not uploaded: its section warning. Never veiled (decision 13;
§7.2 lists what it carries).

### 2.8 Brief tab

- `The brief`: when the text starts with a `---` front-matter block, that block is shown first as mono text
  under the label `Rules` (`--text-13`); the rest is rendered with spec 15's `<Markdown>`
  (`components/ui/Markdown.tsx`: headings, lists, code, links http(s) and in-app only) inside `.study-text`. Until spec 15's renderer lands, the body
  stays plain text in `.study-text` as today. Empty: kit `EmptyState`, `first` drawing, `No brief`.
- `The auditor's conclusions` (today "L2's conclusions"), Instrument Serif `--text-16`, the notice outline
  badge `interpretation, unchecked` (unchanged: the browser check reads it). While reviewing blind: the Brief
  veil block in its place (the server leaves `conclusions` out, §4.2).
- `Review of the audit` (`review.json`), same badge, as text (or pretty JSON, today `StudyPage.tsx:200`). While
  reviewing blind: covered by the same veil block (left out by the server too).
- Section warnings in place as today.

### 2.9 Blind review (`/studies/:slug/review`)

A page in spec 14's review layout (14 §2.12, `shellLayout(pathname) === "review"`): no sidebar, no side
panel, no `⌘J`, the palette in its review state (no Ask, no server rows), no inbox (§7.3). This spec draws the
header. The sky stays behind it. Document title: `Blind review · {study name}`.

**Header** (`header.review-head`, board `Review.dc.html:21-33`): padding `--s-16` `--s-32`, hairline under it.

- At the left: the brand mark (link to Home, `aria-label="cosmos home"`), then `Blind review` (weight 600) and
  ` · {study name}` (`--fg-muted`).
- At the right: `Claim {i} of {N}` (`.review-progress`, `--fg-2`, tabular) where `N` is the number of claims
  in the study and `i` is the number the member has answered plus one; the progress marks; `Leave` (secondary,
  32px, to `/studies/:slug?tab=claims`).
- Progress marks (`.review-mark`, `aria-hidden`; the text is the accessible progress): one 11px circle per
  claim, `--s-8` apart, 1.5px edge. Answered (`.review-mark-done`): filled `--accent-fg`. Current
  (`.review-mark-current`): edge `--accent-fg`, no fill, static `--glow-star` (spec 19 M6: the selected star;
  in daylight a soft disc; it never twinkles). Not yet, or set aside: edge `--border-strong`, no fill. Order:
  the answered claims first, then the pass. Drawn when `N ≤ 24` on wide screens and `N ≤ 18` on phones (18 ×
  11 + 17 × 8 = 334px fits the 358px between gutters); otherwise only the text (`marksShown`, `lib/review.ts`).
- Phone: brand mark, `Claim 3 of 9`, `Leave` on the first row; the marks, when drawn, on a second row.

**Main** (`main.review`, `data-reading` so the sky is still beside the claim being read, max width 920px, centred, padding `--s-48` `--s-32` `--s-48`, sections `--s-32`
apart; phone: `--s-24` `--s-16`, sections `--s-24` apart). The claim is `section.review-claim`:

1. The kind line, `--text-13`, `--fg-muted`: `The auditor's claim · ` then `kindLine` (§2.2 item 1, the same
   helper and words, fields included: `a rate · about carol · V1 · 15/20 claimed`).
2. `h1` (`tabIndex=-1`, focused when the claim arrives): the claim's words, Instrument Serif `--text-40`, line
   height `--lh-40` (`--text-32` on phones; long words as §2). Empty words: `The auditor gave no words for this
   claim.` in Geist `--fg-muted`.
3. The evidence, shaped by the claim (§2.10).
4. The question: `Is the claim supported?` (weight 600, `id` used by the group's `aria-labelledby`), then
   three buttons in `div.review-answers` (`role="group"`), a three-column grid, gap `--s-12`, each 48px tall,
   `--r-6`, `--surface` fill, `--border-strong` edge, `--text-16` weight 500, label at the left and a `Kbd` at
   the right: `Supported` `1`, `Not supported` `2`, `Can't tell` `3` (kit `Button` secondary with the page's
   size class). Kbd hidden on touch screens. Phone: the question and the three buttons sit in a sticky footer
   (`--surface-raised`, hairline above, the three buttons in one row, 48px), lifting toasts with
   `--toast-lift`.
5. The lock line (`.review-lock`, dashed `--border-strong`, `--r-14`, padding `--s-16` `--s-20`): the `lock`
   icon, `The auditor's verdict, the recount and your teammates' answers appear after you answer. Agents stay
   out of blind review.` and at the right, `--text-13` muted: `e to set aside` (`e` in mono). On touch screens
   the hint is a ghost button `Set aside`.

Opened directly (a new tab, a typed address) while blind review was never started (`blind` `none`) and a claim
is unanswered, the page starts it itself (`api.startBlind`, once) and then reads the queue again; a failed start
shows the kit's `ErrorBox` titled `Couldn't start blind review. Try again.` with `Retry`. With every claim
answered there is nothing to start. Once blind review is closed (a reveal was recorded earlier, §4.1), the page
still works but the lock line reads `You have seen the verdicts of this study. Answers here do not count as blind.` (icon
`--notice-fg`).

**Answering.** One click or `1`/`2`/`3` (through `useShortcuts`: `tab.1`, `tab.2`, `tab.3`) sends the answer.
While it saves the buttons are disabled (kit disabled look). On success: the current mark fills, the next
claim cross-fades in, focus moves to its `h1`, and a polite `role="status"` region says `Recorded: {answer}.
Claim {i} of {N}.` There is no reveal between claims (decision 1): the verdicts come with the results. On
failure: `Couldn't save your answer. Press it again to try again.` in `role="alert"` under the buttons; the
claim stays and focus stays on the pressed button.

**Passes and setting aside** (`lib/review.ts`). A visit goes through a *pass*: an ordered list of claims.

- The first pass on arrival is the member's unanswered claims in today's seeded order (`seededOrder(claims,
  "<login>:<slug>")`, `web/src/lib/claims.ts:113`), with the claims set aside earlier in this browser session
  moved to the end, and `?claim=<idx>` (when unanswered) moved to the front.
- `e` (`sample.next`) or `Set aside` takes the current claim out of the pass and adds it to the set-aside
  list; it is not met again in this pass. The next claim of the pass shows, with the same cross-fade and focus
  as after an answer, and the status region says `Set aside. Claim {i} of {N}.` (the count does not change).
  On the last claim of a pass, setting it aside ends the pass.
- The pass ends when every claim in it has been answered or set aside. Then the results show (below).
- `Answer the {s} set aside` in the results starts a new pass made only of the set-aside claims, in their
  set-aside order; the set-aside list is emptied as it starts. Setting a claim aside in that pass puts it on
  the (new) set-aside list again.
- The set-aside list is kept in `sessionStorage` (`cosmos.review.<slug>.aside`, try/catch; the page works
  without it). A claim answered elsewhere drops out of it.

**Time.** `ms_to_answer` is the time since the claim was first shown in this visit, including time spent in a
run opened from it (the start time is kept per claim in `sessionStorage` `cosmos.review.<slug>.shown`, with an
in-memory fallback). Nothing about time is shown.

**Leaving and resuming.** `Leave` goes to `/studies/:slug?tab=claims`. Every answer is saved as it is given,
so nothing is lost; opening blind review again starts a new first pass with what is left. The Claims tab shows
the answered claims, open-able (§2.3).

**Results** (`section.review-results`, after a pass ends; document title `Your answers · {study name}`): the
results arrive in place of the claim (spec 19 M16).

- `h1` `Your answers` (Geist 600 `--text-24`, `tabIndex=-1`, focused), then a mono line `{a} of {N} answered`
  and ` · {s} set aside` when `s` > 0.
- The claims the member has answered, grouped as on the Claims tab (§2.2 groups and order), each row
  (`.review-result`): `#idx`, the words (serif `--text-20`), then four short columns (stacked under 720px),
  labels `--text-11` upper case: `You` (the answer), `The auditor` (verdict badge), `The recount` (`holds` /
  `doesn't hold` / `not recounted` with its counts), `People` (`peopleLine`). Each row links to
  `/studies/:slug?tab=claims&claim=<idx>`, where the answer can be changed.
- Buttons: `Back to the study` (primary, to `?tab=claims`) and, when `s` > 0, `Answer the {s} set aside`
  (secondary).
- The results read `GET …/claims` when the pass ends: every claim the member answered is then returned in
  full to them (§4.1). While it loads: the `h1`, the answered line and still Skeleton rows. If it fails: the
  `h1` and the answered line stay, with kit `ErrorBox` and `Retry`.

**States**

- Loading (`GET …/review` on arrival): still Skeleton shapes for the kind line, two serif lines and the
  evidence panel; spec 19's brand mark orbits.
- Error (any failure but 404): kit `ErrorBox` with `Retry`, under the header (`Leave` stays).
- Not found: as the study page (`Study not found`).
- No claims in the study: kit `EmptyState` with the `first` drawing, `No claims in this audit`, and `Back to
  the study`.
- Nothing to answer on arrival (every claim answered before): kit `EmptyState` with the `done` drawing and the
  title `Every claim answered` (`heading="h1"`), then the results list and `Back to the study`.
- Share link: there is no review route (§7.1).

**Keyboard and focus order.** Brand mark → `Leave` → the `h1` (focused by script on arrival, after an answer
and after setting aside; not a tab stop otherwise) → each evidence row (one stop each, roving) → the cited
chips → `Supported` → `Not supported` → `Can't tell` → `Set aside` (touch screens only; on keyboards `e`). At
390 the sticky footer's buttons come after the evidence in the same order, and `Set aside` in the lock line
after them.

### 2.10 The evidence, by claim kind

The shape is chosen by the server (§4.3 `evidence.shape`); the page draws what it gets (`Evidence.tsx`,
`section.review-evidence`).

**`runs`** (`difference`, `no_difference`, `rate` that cosmos counted; board `Review.dc.html:41-62`). A panel
(`aria-label="The runs behind this claim"`), `--r-14` (board 18), edge `--border-strong`, `--surface`, padding
`--s-24`, gap `--s-16`:

- Head row: `The runs, one dot each` (weight 600) and, `--text-13` `--fg-muted`, the legend (`legend`,
  `lib/review.ts`), with `{target}` exactly as recorded, in mono:
  - probe: `Filled where the probe scored {target} as {count_as}. Open any dot to read the run.`
  - `outcome.<field>`: `Filled where {field} is true or above 0 for {target}. Open any dot to read the run.`
  - when the two sides' `count_as` differ: `Filled where the probe scored {target} as {a.count_as}
    ({a.variant}) or {b.count_as} ({b.variant}). Open any dot to read the run.`
  - when any run has no value: ` Dashed: no value.` appended.
- One row per side (`.evidence-row`; a comparison has two, `a` then `b`; a rate one): the variant id (mono, min
  28px, max 120px with an ellipsis and the full id in `title`), then the dots (wrapping, gap `--s-8`), then at
  the row's end `{k} of {n}` (mono, `--fg-muted`; `· {i} without a value` when any). Phone: the variant id and
  `{k} of {n}` on one line above, the dots wrapping full width below.
- A dot (`a.evidence-dot`) is a link, 20px (24px on touch screens), 1.5px edge in the side's colour
  (`--side-a` for the first row, `--side-b` for the second; a rate uses `--side-a`), filled with that colour
  where `hit` is true (`.evidence-dot-hit`), empty where false, a dashed `--fg-muted` edge where there is no
  value (`.evidence-dot-none`). Dots rest at full opacity. `aria-label`: `{variant}, epoch {epoch}, {run
  name}: {value}` (`no value` when null). Each row is one tab stop (roving `tabindex`): arrow keys move along
  the row, Home and End jump, Enter opens.
- Hover or focus (spec 19 M4): nothing on the dot moves or changes, except that focus shows the starlight focus
  ring; the dot's facts show on one line under the rows (`.evidence-facts`, `--text-13`, mono): `{variant} ·
  epoch {epoch} · {measure} {value} · {run name}`. The line keeps its height (`min-height` of one `--text-13`
  line) when empty, so nothing moves. No tooltip.
- A dot opens the run frame (§2.11) for that sample, with `?claim=<idx>`.
- Footer row (hairline above, `--text-13`): `What the auditor cited` (`--fg-muted`) and the citations as
  compact chips (`CitationChips`: mono, `--r-4`, `--accent-soft` fill). One rule for all of them: a citation
  with a `url` in the review payload (posts) is a link into the frame; every other resolved citation (calls,
  scores cells) is text: its label and, for cells, `V1 15/20`; an unresolved one is its reference with the
  `unresolved` badge (the reason in its `title` and `aria-describedby`).

Dots carry no number: the counts at the row's end are the same k of n a person could count, printed so they
need not count 20 dots (decision 5).

**`quote`** (`existence` claims with at least one resolved post citation whose quote was checked). One card
per such citation (`.quote-card`), `--r-14`, edge `--border-strong`, padding `--s-20`:

- Head: `post {n} · {variant} · epoch {epoch}` (mono) and `Open in the run` (link to the frame at that post).
- The transcript context: up to two channel posts before and one after the cited post on its branch, each with
  the author chip (kit `IdentityChip`, authorship tones as the transcript), `post {n}` mono, `#{channel}` mono,
  and its text (`--fg-2`, clamped to four lines with `More`). The cited post is in `--fg`, with a 2px
  `--accent-fg` bar at its left and the quoted words wrapped in `<mark>` at the server's `marks` (§4.3). A
  post cut by the server shows `…` at the cut end.
- `The quote is not in this post.` (`--notice-fg`) when `quote_found` is false.
- `The same words earlier in this run` (weight 600, `.quote-earlier`, only when `earlier` is not empty): each
  earlier post by another author as a row (author chip, `post {n}`, `#{channel}`, its text with the words
  marked, clamped to two lines), linking to the frame at that post. More than ten: the first ten and `and {n}
  more`. When `earlier` is empty: `No earlier post by another author has these words.` (`--fg-muted`).
- Then the footer row `What the auditor cited` as above, for the citations that are not cards.

**`citations`** (every other claim: `other`, an existence claim without a checked quote, a count claim cosmos
could not count, a recount stored before this change). A panel titled `What the auditor cited`, holding the
full citation list as on the Claims tab (§2.2 item 3), with the same one rule: posts link into the frame,
everything else is text. `No citations.` when there are none.

No shape shows a verdict, a recount outcome, a p value or anyone's answer (§7.2).

### 2.11 The run frame (`/studies/:slug/review/samples/:id`)

What a dot, a quote card or a post citation opens: the transcript of one sample of the study's experiment
runs, read through the review endpoints (§4.3). The auditor's own transcript is never opened from blind review
(decision 12). Document title: `Run · Blind review · {study name}`.

- The header of §2.9 (review layout) with `Back to the claim` (secondary, to `/studies/:slug/review?claim=<idx>`) in
  place of `Leave`; `Leave` is in the frame's aside.
- A facts line under it (`--text-13`, mono): `{variant} · epoch {epoch} · {run name}` and, with a claim,
  `{measure} for {target}: {value}` (`no value` when null).
- The transcript (`.review-frame`, `data-reading`; spec 18's blind frame: `TranscriptTab` with `blind` set,
  18 §2.2 "Blind frame"): no thread markers, comments, highlights, tags, Details, share, or links by sample
  id; the view controls and the branch path inline above it. Author chips stay. The frame's `blind.aside`
  holds `Claim {idx}`, the claim's words (serif `--text-20`), `Back to the claim` and `Leave`; spec 18 renders
  it in `aside.transcript-side.blind-side` at 1100px and over, and under 1100px this page places it as a
  block above the transcript.
- `?branch=`, `?kind=` and `#msg-<seq>` work as on the sample page, so a citation opens at its message.
- No answering here: the buttons stay on the claim. Keys: the transcript's own keys work (`j`/`k` and the
  rest, `lib/keys.ts`); `1`/`2`/`3` and `e` do nothing on this page.
- States: as the sample page's (Skeleton while loading, `ErrorBox` with `Retry`, `ItemNotFound` on 404).

### 2.12 Judge audits (where they live)

Judge audits keep their routes and their content (§3.3). What changes:

- `/p/:project/review/:audit/:item` (the item frame) uses spec 14's review layout, as blind review does: no
  sidebar, no side panel, no agents. Its transcript is spec 18's blind frame. Its header: the brand mark, `Judge audit · item {i} of {N}` (tabular), `Stop` (secondary), and under them one
  muted line `Blind: the sample's name, condition, scores and notes are hidden until you stop.` (as today,
  `.audit-item-note`).
  The question panel and the three buttons stay as today (`JudgeAuditPage.tsx:305-345`), restyled like the
  blind review's answer buttons (48px, `--r-6`).
- `/p/:project/review/:audit` (the audit page) stays a reading page in the shell; the sidebar marks `Runs`.
  Its finished state uses kit `EmptyState` with the `done` drawing and `Every item labelled` (today
  `JudgeAuditPage.tsx:74`), with `See results` as today. Its `Runs` crumb (`JudgeAuditPage.tsx:49`) links
  through spec 14's `runsPath(project)` (`lib/projects.ts`); not found is `ItemNotFound`.
- The study page's aside lists the audits of its experiment runs (§2.2 aside 3).
- Creating an audit (`Audit this judge…`, the dialog) stays on the run page's Results tab (spec 18) and in the
  palette as a page action of the run page (spec 14).

## 3. Where every existing feature goes

### 3.1 The study page

| Today (file:line) | After |
| --- | --- |
| Route `/studies/:slug` (`web/src/App.tsx:130`) | Same route, in spec 14's shell |
| `?tab=claims\|timeline\|ledger\|transcript\|brief` (`StudyPage.tsx:17-18`) | `?tab=writeup\|claims\|search\|ledger\|transcript\|brief`; `timeline` replaced by `search` |
| Claims default tab (`StudyPage.tsx:222`) | Unchanged |
| Tab counts for timeline and claims (`StudyPage.tsx:242`) | Search and Claims counts |
| Crumbs project › Studies (`StudyPage.tsx:272`) | `Studies` (link to spec 14's list) › name; project in the sidebar |
| Title = study name (`StudyPage.tsx:273`) | Crumb current item; `h1` is the question (name when none) |
| Badge outline "L2 audit" (`StudyPage.tsx:277`) | Same text, auditor violet outline |
| Meta: experiments, spend, claims, checks tried (`StudyPage.tsx:245-250`) | Meta line, plus byline and `answered by you`; `extra checks` |
| "Review N claims blind" (`StudyPage.tsx:281-285`) | `Review blind` primary (count in the meta line), starting blind review; hidden once blind review is closed or every claim is answered, and on share links |
| ⋯ "Open the audit run" (`StudyPage.tsx:264`) | ⋯ `Open the audit run`; also a palette page action (§5.5) |
| ⋯ "Always start in blind review: on/off" + toasts (`StudyPage.tsx:251-265`) | ⋯, unchanged copy; also a palette page action |
| Preference redirect to review (`StudyPage.tsx:225, 268`) | Same, skipped once blind review is closed |
| Share mode: no transcript tab, no answers, citations as text (`StudyPage.tsx:220`, `Claims.tsx:266`) | Unchanged; share links are never veiled |
| Accuracy fetch (`StudyPage.tsx:218`) | Same call, made unless reviewing blind (`null` then, §4.2) |
| 404 page and document title (`StudyPage.tsx:306-313`) | Unchanged copy |
| `SectionWarning` callouts (`StudyPage.tsx:20-29`) | Each tab, in place |
| Timeline: launch link, status badge, call n, spend, reason, launch reason (`StudyPage.tsx:31-49`) | Search tab, restyled (§2.5) |
| Timeline: variants with run link by scenario, status, epochs, rationale, problems, warnings (`StudyPage.tsx:50-79`) | Search tab |
| Timeline row warnings and empty state (`StudyPage.tsx:90-111`) | Search tab; empty `No experiments yet` |
| Ledger: stopped notice, budget table, by experiment table, empty (`StudyPage.tsx:116-161`) | Ledger tab, plus the budget bar; empty `No ledger` |
| L2 transcript with `run_experiment` links (`StudyPage.tsx:163-180`, `lib/studies.ts:43`) | Transcript tab (not veiled); empty `Transcript not ready` |
| Brief text, "No brief." (`StudyPage.tsx:186-191`) | Brief tab; front matter as `Rules`, body via spec 15's renderer; empty `No brief` |
| L2's conclusions, `review.json`, "interpretation, unchecked" (`StudyPage.tsx:193-203`) | Brief tab (veiled while reviewing blind) |
| Claims sections disagree / no recount / agree (`Claims.tsx:262-270`, `lib/claims.ts:23-42`) | Groups by recount outcome, disagreements first in each (§2.2) |
| Disagreeing rows' citations open by default (`Claims.tsx:266`) | The open claim shows all citations; the first open claim is a disagreement when there is one |
| Claim head: `#idx` chip, kind badge, target badge, fields (`Claims.tsx:124-144`) | Row and card head: `#idx`, serif words, kind line with fields (`kindLine`) |
| L2 verdict badge with glyph (`Claims.tsx:14-21`) | `The auditor` cell; results view |
| cosmos recount verdict and k/n, p (`Claims.tsx:171-177`, `lib/claims.ts:68-91`) | `The recount` cell, with cell links and the no-difference threshold |
| People line, "No answers yet" (`Claims.tsx:178-183`) | `People` cell |
| L2 reasons list (`Claims.tsx:185-191`) | `The auditor` cell, clamped |
| Citations disclosure (`Claims.tsx:192-198`) | In the open card, always shown |
| Citation: author chip, label link, transcript link, cells, quote, extra fields, unresolved badge and reason (`Claims.tsx:47-93`) | Same in the card; plus `quote_found` and `earlier` for quotes |
| "No citations." (`Claims.tsx:98`) | Same |
| "Your view" three buttons, error (`Claims.tsx:199-211`) | Card, with `Kbd` 1/2/3 and keys inside the card |
| `claims.json` warning and row warnings (`Claims.tsx:245-260`) | Unchanged, above the groups |
| Empty "L2 made no claims in this audit." (`Claims.tsx:261`) | `No claims in this audit` with the `first` drawing |
| Reviewer accuracy panel beside claims (`Claims.tsx:217-234, 272-276`) | Aside `Blind reviewers` (unless reviewing blind, and when the API has data) |
| `#claim-<idx>` anchors (`Claims.tsx:164`) | `?claim=` and `#claim-<idx>` both open that claim |
| New | The page's link: spec 14's palette row "Copy the link to this page" (the URL holds tab and claim) |
| New | Side panel scope `{study: slug}` with Details sections, held while reviewing blind (§5.5) |
| New | `Comment on this claim` in the open card (spec 15's claim thread) |

### 3.2 Blind review

| Today (file:line) | After |
| --- | --- |
| Route `/studies/:slug/review` (`App.tsx:131`) | Same route, spec 14's review layout |
| Fetches `study?blind=1` and `claims?blind=1` (`StudyReviewPage.tsx:219`) | One call: `GET /api/studies/{slug}/review` (§4.3) |
| Seeded queue of unanswered claims (`StudyReviewPage.tsx:67-74`) | Same order, in passes; set-aside claims last; `?claim=` first |
| Header "Review blind · claim i of N", "Leave review" (`StudyReviewPage.tsx:142-153`) | `Blind review · {name}`, `Claim i of N`, marks, `Leave` |
| Document title `Review blind · {name}` (`StudyReviewPage.tsx:221`) | `Blind review · {name}`; `Your answers · {name}` on the results; `Run · Blind review · {name}` in the frame |
| Claim panel: words and citations (`StudyReviewPage.tsx:178-183`) | Kind line, serif `h1`, evidence by kind |
| Claim fields through `ClaimHead` (`claimFields`, `Claims.tsx:126-139`, `StudyReviewPage.tsx:179`) | In the kind line (`kindLine` with `{fields}`: `V1 · 15/20 claimed`, `V1 higher than C0`) |
| Question "Is the claim supported by its citations?" (`StudyReviewPage.tsx:198-200`) | `Is the claim supported?` |
| Keys 1/2/3 (`StudyReviewPage.tsx:123-139`) | Same keys through `useShortcuts` |
| `blind` and `ms_to_answer` sent (`StudyReviewPage.tsx:100-106`) | Both sent; the stored `blind` is decided by the server (§4.1) |
| Reveal table after each answer, focus to it (`StudyReviewPage.tsx:15-55, 89-91`) | Removed between claims; the same facts in the results at the end of a pass and on the Claims tab (decision 1) |
| "Next claim" `e` after the reveal (`StudyReviewPage.tsx:117-121, 186-192`) | `e` sets the current claim aside; answering moves on by itself |
| "Change your answer" (`StudyReviewPage.tsx:193-195`) | Claims tab `Your view` (results rows link there) |
| Status "Recorded. L2: … cosmos agrees." (`StudyReviewPage.tsx:57-60`) | `Recorded: {answer}. Claim {i} of {N}.` (no verdict) |
| Save error and retry (`StudyReviewPage.tsx:110, 203-207`) | Same, new copy |
| Done "You've answered every claim in this study." + "Back to the study" (`StudyReviewPage.tsx:154-171`) | `Every claim answered` (done drawing) with the results and `Back to the study` |
| Citations open their target (and leave the route) | Posts open the run frame (§2.11), which keeps the claim; calls and cells are text |
| Not found (`StudyReviewPage.tsx:220-228`) | Unchanged |
| Preference checkbox, account settings (`NotificationSettingsPage.tsx:36-50, 139`) | Unchanged |

### 3.3 Judge audits and reviewer accuracy

| Today (file:line) | After |
| --- | --- |
| Audit page `/p/:project/review/:audit` (`App.tsx:115`, `JudgeAuditPage.tsx:27-90`) | Same route and content, shell restyle |
| Crumbs project › Runs › run › Judge audit, scorer badge, meta, Start / Continue (`JudgeAuditPage.tsx:48-65, 92-99`) | Unchanged (the project crumb becomes the sidebar's, spec 14) |
| The question panel, "You have labelled …" (`JudgeAuditPage.tsx:67-72`) | Unchanged |
| Done empty state + "See results" (`JudgeAuditPage.tsx:73-81`) | `Every item labelled` with the `done` drawing, `See results` |
| Results: audit line, agree, κ, errors by direction with item links, reviewers' agreement, can't tell (`JudgeAuditPage.tsx:102-157`) | Unchanged |
| Reveal table (`JudgeAuditPage.tsx:160-218`) | Unchanged |
| Cells drawn from (`JudgeAuditPage.tsx:220-236`) | Unchanged |
| Item frame `/p/:project/review/:audit/:item` (`App.tsx:116`, `JudgeAuditPage.tsx:240-385`): masked transcript, question, yes/no/can't tell with keys, `e` skip, Stop, phone ⋯ | Same, in the review layout (§2.12) |
| Results tab judge line and "Audit this judge…", dialog (`run/ResultsTab.tsx:233-265`, `run/JudgeAuditDialog.tsx`) | Spec 18 (run page) |
| Study page: no list of judge audits | New: aside `Judge audits` |
| Reviewer accuracy panel (`Claims.tsx:217-234`) | Aside `Blind reviewers` |

### 3.4 Other entry points

| Today (file:line) | After |
| --- | --- |
| Run page crumb to its study (`RunPage.tsx:908-910`) | Spec 18 keeps it |
| Runs list groups a study's runs (`RunsPage.tsx:169-180`) | Spec 18 keeps it (on `/p/:project/runs`, spec 14) |
| Shared study route `/s/<token>/studies/:slug` (`SharedApp.tsx:196`) | Unchanged; never veiled |
| Shared study reads (`src/cosmos/api/shared.py:146-156`) | Same; add `seen: true` and `veiled: false` (§4.2) |
| MCP `list_studies`, `get_study`, `list_claims`, `get_claim` (`src/cosmos/mcp/tools.py:2110-2177`) | Unchanged behaviour, never veiled (§4.5); the summary gains `question` and `seen` |
| `GET /api/projects/{slug}/studies` (`src/cosmos/api/studies.py:76`) | Spec 14 adds `audit_status`, `ended_at`, `ready_at`, `claims_answered`; this spec adds `question`, `seen` |
| Home's study card (spec 14) | Both doors stay; the first follows `blind` (§4.2) and is the card's one primary button; "Read the write-up" stays second and opens the Write-up tab, veiled only while the viewer reviews blind |
| Audit run's page: study door (spec 18) | Shown while the list's `blind` is not `closed` and a claim is unanswered (§4.2); it starts blind review |
| Audit run's page: Findings block (spec 18) | Spec 18 shows this spec's `Veil` (§2.3) in its place while the viewer reviews blind |
| Audit run's Files tab (spec 18) | Names listed; a file with `veiled: true` opens nothing while the viewer reviews blind (§4.2) |
| Audit run's reports and pages on a study (spec 16's `ReportPage`) | Spec 16 shows this spec's `Veil` (§2.3) while the viewer reviews blind |
| No studies list page | Spec 14 |

## 4. API, database, CLI, configuration

### 4.1 The seen rule (server-enforced)

**Rule** (RULINGS, sixth round). A study's conclusions show to a member unless that member is reviewing it
blind. A member is reviewing a study blind from the moment they start blind review of it (`POST
…/blind`, a `study_blinds` row) until they have seen it. Nothing is hidden from a member who never started.
`has_seen` is true for a member with no `study_blinds` row for the study; after a start, a study is *seen*
when any of these holds:

- a `study_reveals` row exists for the member and the study (whatever its `via`);
- the study has claims and the member has answered every one;
- the study has no claims, its audit run is `ready`, and its `claims` section has no warning (claims.json was
  read). A study whose audit run is missing or not ready, or whose claims could not be read, is not seen.

When a member's answer completes every claim of a study they started blind review of, the server writes their
`study_reveals` row with `via = "answered"` in the same transaction (nothing for a member who never
started), so a later refresh that adds claims does not make the study unseen again. `POST …/reveal` writes it with `via = "chose"` while the member reviews the study blind, and writes
nothing when they never started. A member route that serves the study's veiled content (its detail, write-up,
report views, frames, pages on it, the audit run's page or a veiled file) to a member who started blind
review, while the study is seen only because it has no claims, writes it with `via = "no_claims"`
(`studies.note_seen`), so claims a newer audit run brings do not veil again what the member read; never for an
agent, a share link, a caller with no user or a member who never started (a reveal would keep them from
starting).

**Starting.** `POST …/blind` (§4.3) inserts the member's `study_blinds` row if there is none (`INSERT … ON
CONFLICT DO NOTHING`). It writes nothing when the member has a reveal row for the study, has answered every
claim, or the study has no claims, so a member cannot start again once they have seen it. `blind`, sent
beside `seen` wherever `seen` is sent, reads `"none"` (never started: everything shows), `"open"` (started and
not seen: the veil holds) or `"closed"` (started and seen).

A claim is *veiled* for the member when they have not answered it and the study is not seen. Share links are
never veiled (they follow spec 16's reach rule; a share link is a deliberate showing). MCP tools are never
veiled (§4.5).

**The functions** (`src/cosmos/studies.py`, 17-A; every other spec calls these and decides nothing itself):

```python
# the values cosmos writes today; an open set (text column, no enum)
REVEAL_VIA = ("answered", "chose", "no_claims")


def has_seen(db: Session, user_id: int | None, study: Study) -> bool:
    """The rule above. True when user_id is None (a share link, a caller with no user) and when the member
    never started blind review of the study."""


def seen_studies(db: Session, user_id: int, study_ids: Iterable[int]) -> set[int]:
    """has_seen for many studies at once, in three queries whatever their number (keep the two in step)."""


def blind_state(db: Session, user_id: int | None, study: Study) -> str:
    """`none`, `open` or `closed` (above); blind_states(db, user_id, study_ids) answers it for many."""


def start_blind(db: Session, user_id: int, study: Study) -> bool:
    """Insert the member's study_blinds row unless they have seen the study or it has no claims (above).
    Returns whether it inserted one. The caller commits."""


def veiled_idx(db: Session, user_id: int | None, study: Study) -> set[int]:
    """The idx of each claim veiled for that user: empty when has_seen is true."""


def record_reveal(db: Session, user_id: int, study: Study, via: str) -> datetime:
    """Insert the user's study_reveals row if there is none (INSERT ... ON CONFLICT DO NOTHING) and return
    its revealed_at. A second call keeps the first row, its time and its via. The caller commits."""


def veiled_file(db: Session, user_id: int | None, run: Run, path: str) -> bool:
    """True when run is an audit run of a study (study_role "audit"; the current one or an earlier one, or
    one that awaits the study its manifest names), has_seen is false for the user, and path is not on the open list (the raw record): *.eval,
    manifest.json, study/brief.json, study/launches.json, study/proposed.json, study/ledger.json,
    study/decisions.json. Everything else of the audit run is veiled: study/claims.json, study/review.json,
    the write-up, figures, reports and any other file."""
```

A later feature records a reveal for its own reason by calling `record_reveal` with a new `via` (for example
`"live"` when a member opens a live audit); no migration is needed. `has_seen` treats every `via` alike.

**Where it is applied.**

- `claims_json` and `detail_json` in `src/cosmos/api/studies.py` gain a keyword `veil: bool = False`. Only the
  member HTTP routes of `api/studies.py` (`GET /api/studies/{slug}`, `GET …/claims`, `GET …/accuracy`) pass
  `veil=not has_seen(db, user_id, study)`. `src/cosmos/api/shared.py` and the MCP tools in
  `src/cosmos/mcp/tools.py` keep calling them without `veil`.
- The audit run's files (17-H, `src/cosmos/api/runs.py`): `GET /api/runs/{slug}` lists every file and adds
  `veiled: bool` to each; `GET /api/runs/{slug}/files/{path}` answers 409 `{detail: "shown after you see
  the study", reason: "veiled"}` when `veiled_file` is true. Spec 16's 16-C already answers that 409 for the
  `markdown`, `image` and `report` kinds; 17-H extends the same check, with the same rule and shape, to every
  path `veiled_file` names, so the two never disagree. The shared files route and agent tokens are never
  veiled.
- Spec 15 (threads, asks, the live feed), spec 16 (write-up, report views, frames, shelves, pages on a study,
  block threads) and spec 14 (Home) call `has_seen(db, user_id, study)` and `veiled_idx`, in that argument
  order; spec 14's side panel takes this spec's `hold` (§5.5). One 409 shape answers every veiled read: `{detail:
  "shown after you see the study", reason: "veiled"}`.

**Why the server.** (1) A response that carries verdicts can leak (a stale cache, a shared screen, the network
panel); one that does not carry them cannot. (2) The same member on two devices sees the same thing. (3)
Whether an answer is blind decides q₀, q₁ and the time per claim; the page claiming `blind: true` is not
enough. What the server can know is whether a reveal was recorded or the member had answered everything
before; it cannot know what else they read. So `blind` means exactly that: "was reviewing the study blind when
this answer arrived" (§7.2 lists what stays readable). A member can read the conclusions, then start blind
review, and their answers are then stored as blind (RULINGS sixth round).

**What veiled removes** (from `Claim`): `verdict`, `reasons`, `people`, and from `recount`: `p`, `holds`,
`agrees`, `reason`. This is today's `blind=1` set (`src/cosmos/claims.py:710-714`) plus `recount.reason` (it
names why a claim cannot be recounted, which places the claim in a group). Kept: `idx`, `kind`, `text`,
`fields`, `citations`, `mine`, and `recount.measure`, `count_as`, `adopted_from`, `call`, `k`, `n`,
`incomplete`, `variant`, `a`, `b` (raw counts are evidence, as spec 12 decided). `claim_json` never returns
`recount.runs`, `recount.a.runs` or `recount.b.runs` (§4.4), veiled or not, and always returns `veiled: bool`.

**Answers.** `POST …/reviews` stores `blind = body.blind AND has_seen was false for the caller when the request
arrived AND this is the caller's first answer to the claim`. A client cannot make an answer blind; it can only
make one not blind. Since `has_seen` is false only while blind review is open, an answer given without starting
is never blind. Answers stay with a claim's idx across audit runs only while its `kind`, `text` and
`fields` read the same: a refresh (`claims.refresh_claims`) that changes any of them deletes that claim's
answers first (a new verdict, reasons, citations or recount keeps them), and a reveal already recorded stays.

### 4.2 Changed endpoints

**`GET /api/projects/{slug}/studies`** → `{items: [StudySummary]}` (unchanged order). Spec 14 (14-A) adds
`audit_status`, `ended_at`, `ready_at` and `claims_answered`. This spec adds:

- `question: string | null`: the brief's first paragraph after any front matter (text up to the first blank
  line, Markdown heading marks `#` dropped, whitespace collapsed), else `null`. At most 300 characters, cut at
  a word with `…`. The write-up's title is not used: the write-up is behind the veil, and its title can state a
  conclusion.
- `seen: bool`: `has_seen` for the caller (`true` on a share link), and `blind` beside it (§4.1).

No outcome of any claim is in a summary.

**`GET /api/studies/{slug}?blind=`** → `StudyDetail` gains `question`, `claims_answered` (the caller's
answered claims; 0 on a share link), `seen`, `blind`, `revealed_at` (ISO time or `null`), `has_writeup`, `reports` and
`judge_audits`:

- `has_writeup: bool` and `reports: int` (the number of items on the study's shelf): counts only, so they are
  sent whether or not the caller reviews the study blind. 17-A adds them as `false` and `0`; spec 16's 16-D
  replaces the two stub lines in `studies.py` with `reports.service.has_writeup(db, study)` and its shelf count.
- `judge_audits: [{id, run, experiment, scorer, field, count_as}]`: the audits of the study's experiment runs,
  newest first, built with `api/judge_audits.py`'s `_short` plus the run's slug and experiment name; members
  only, `[]` on a share link. Results are not computed here (the aside loads them, §2.2).

`conclusions` and `review` are left out when the member route's `veil` is set (blind review open); `blind=1` keeps
today's meaning (left out while any claim is unanswered, `src/cosmos/studies.py:183`).

**`GET /api/studies/{slug}/claims?blind=`** → `{items: [Claim], seen: bool, blind}`. Each `Claim` gains `veiled:
bool`. Veiled claims as §4.1. `blind=1` veils every unanswered claim even when the caller has seen the study
(the MCP and older clients use it). Post citations gain fields (§4.4). On a share link (`shared.py`) every item
has `veiled: false` and the response has `seen: true` and `blind: "none"`.

**`GET /api/studies/{slug}/accuracy`** → `null` while the caller reviews the study blind (q₀ says how many
claims the auditor got wrong); otherwise unchanged.

**`POST /api/studies/{slug}/claims/{idx}/reviews`** `{judgement, blind = false, ms_to_answer?, revision_of?}`:
request unchanged; `blind` stored as §4.1; writes the reveal row when this answer completes every claim of a blind review the member started.
Response unchanged: the claim as the caller now sees it (not veiled after the answer). Status codes unchanged
(404 unknown claim or share link, 422 bad `revision_of` or judgement).

**`GET /api/projects/{slug}/home`** (spec 14): `HomeStudy` gains `seen: bool`, from `has_seen`, and `blind`
(§4.1). Home keeps both doors, in the same order: the first door is the primary `Review them blind`, and `See
the claims` once `blind` is `"closed"` or the member has answered every claim. The second door, `Read the
write-up`, is secondary and opens the Write-up tab, shown unless blind review is open (§2.4).

**`GET /api/runs/{slug}`** (17-H): each item of `files` gains `veiled: bool` (`veiled_file`, §4.1); always
`false` outside a study's audit runs and on share links. **`GET /api/runs/{slug}/files/{path}`**: 409
`{detail: "shown after you see the study", reason: "veiled"}` for a veiled file. Spec 18's Files tab lists a veiled
file's name (with its size) without a link to its content or its report view.

### 4.3 New endpoints

All are for signed-in members of the study's project (viewer and up). A share link, an outsider and an unknown
study get 404 (as `get_study`, `src/cosmos/api/studies.py:28-42`).

**`POST /api/studies/{slug}/blind`** (no body) → 200 `{seen, blind}`. Calls `start_blind` (§4.1): starts the
caller's blind review, or writes nothing (after a reveal, every claim answered, or a study without claims);
idempotent, 200. Callers as `…/reveal`: a member's session or full token; an upload token, an agent token and
a share link get what `…/reveal` gives them.

**`POST /api/studies/{slug}/reveal`** (no body) → 200 `{seen: true, blind, revealed_at, via}`. While blind
review is open, calls `record_reveal(…, via="chose")`; a second call keeps the first row, so its `revealed_at`
and `via` come back unchanged (idempotent, 200). With `blind: "none"` it writes nothing; `revealed_at` and
`via` are then the caller's earlier reveal, if any, else `null`.

**`GET /api/studies/{slug}/review`** → `ReviewQueue`. Built from an allowlist: nothing is copied from a claim
row without being named here.

```
ReviewQueue {
  study: {slug, name, project},
  total: int,                     // claims in the study
  answered: [int],                // idx the caller has answered, in the order of their first answers
  seen: bool,
  blind: "none" | "open" | "closed",
  claims: [ReviewClaim]           // the caller's unanswered claims, by idx
}
ReviewClaim {
  idx, kind, text,
  fields: {a?, b?, target?, direction?, variant?, k?, n?,
           basis?: {call?, scorer?, field?, rounds?}},       // only these keys
  citations: [ReviewCitation],
  evidence: RunsEvidence | QuoteEvidence | {shape: "citations"}
}
ReviewCitation {
  ref: {call} | {variant, epoch, post, quote?},              // other keys of the ref left out
  text,
  resolved: ReviewTarget | null,
  reason?                                                    // why it could not be resolved
}
ReviewTarget {
  kind: "post" | "call" | "cells",
  label,
  url?,                           // posts only: the frame URL below
  author?,                        // posts
  cells?: [{variant, k, n}],      // scores calls; no url, no run
  quote_found?: bool              // posts with a checked quote
}
RunsEvidence {
  shape: "runs", measure, target,
  sides: [{variant, count_as,
           runs: [{sample, run: {slug, name}, epoch, value, hit}]}]   // 1 side (rate) or 2 (a, b)
}
QuoteEvidence {
  shape: "quote",
  posts: [{citation: int,                                   // index into citations
           sample, run: {slug, name}, variant, epoch, branch, seq, post, author, channel, quote,
           quote_found: bool, marks: [[int, int]], content, cut: [bool, bool],
           context: [Post], earlier: [Post]}]
}
Post { seq, post, author, channel, content, cut: [bool, bool], marks: [[int, int]], url }
```

- **URLs.** The server writes every `url` in the payload; none is copied from stored data. A post's url is
  the frame: `/studies/{slug}/review/samples/{sample}?claim={idx}&branch={branch}&kind=channel#msg-{seq}`.
  Calls and cells have no url (the auditor's transcript and the Results tab carry verdicts and p values). No
  `url` in the payload starts with `/runs/` or `/samples/`.
- **Marks and cuts.** `marks` are `[start, end)` spans in UTF-16 code units of `content` as returned,
  computed by `cosmos.quotes.find` (§4.4). `content` is at most 4,000 UTF-16 code units: when the post is
  longer, the window is 4,000 units around the first mark (or the first 4,000 when there is none), and
  `cut` says whether text was left out before and after. `marks` are empty for context posts, and for an
  earlier post they mark its matching words.
- `runs[]`: every sample of the variant in the study's experiment runs, by epoch then sample id; `value` the
  target's value of the measure (number, boolean, or text cut at 80 characters; `null` when it has none);
  `hit` as `cosmos.claims.hit` (`true`, `false` or `null`).
- **Shape choice.** `runs` when the claim is a `rate`, `difference` or `no_difference`, its stored recount has
  a measure, and every side has stored `runs` (at most 500 per side); `quote` when the claim is `existence`
  and at least one citation is a resolved post whose `quote_found` is not absent; otherwise `citations`.
- `context`: up to two channel posts before and one after the cited post, same sample and branch, by `seq`.
- Forbidden anywhere in the response (a test walks it): the keys `verdict`, `reasons`, `people`, `p`,
  `holds`, `agrees`, `recount`, `conclusions`, `review`, `transcript`, and `reason` outside `citations[]`.
- 200 with `claims: []` when nothing is left. Errors: 404 as above.

**The run frame's reads** (what `reviewReader` in `web/src/api.ts` calls; modelled on the judge audit's
`blindReader`, `web/src/api.ts:2251-2269`). Each answers only for a sample of one of the study's experiment
runs that is `ready`; the audit run's sample, a sample of another run and an unknown id get 404.

- `GET /api/studies/{slug}/review/samples/{id}?claim=` → `{sample: SampleDetail, facts}`:
  - `sample`: `GET /api/samples/{id}`'s shape (`src/cosmos/api/samples.py:74-114`) with `tags: []`;
    compacted messages are restored as that endpoint does (`required=False`).
  - `facts: {variant, epoch, run: {slug, name}, value: {measure, target, value, hit} | null}`. `value` only
    with `claim` (that claim's recount measure and target); a `claim` that does not exist gives `value: null`.
- `GET /api/studies/{slug}/review/samples/{id}/branches/{key}/messages?kind=&agent=&offset=&limit=` →
  `{items: [Message], total}` as the samples endpoint (`samples.py:175-194`). 404 for an unknown branch.
- `GET /api/studies/{slug}/review/samples/{id}/branches/{key}/events?include_replayed=` → as `samples.py:197`.

There is no comments, highlights, tags, store, diff or timelines read in the frame (the reader answers those
with empty lists or 404, like `blindReader`).

### 4.4 Stored data (no new columns besides the migration)

- `claims.recount` (jsonb) gains, at `refresh_claims` time (`src/cosmos/claims.py:383`): for a rate, `runs:
  [{sample, run, epoch, value, hit}]` (`run` the run's slug); for a comparison, `a.runs` and `b.runs`.
  `count()` (`claims.py:130`) returns them beside `sample_ids`. Recounts without them (claims refreshed before
  this change) give the `citations` shape until the audit run is reindexed.
- `claims.citations[].resolved` for a post (`claims.py:622-667`) gains `branch`, `seq` (the message's seq on
  that branch), `channel`, and, when the ref's quote is checkable (below), `quote_found: bool` and `earlier:
  [{post, seq, author, channel, url}]` (at most 20, oldest first; `url` the sample page, as the post's own
  `url`, for the Claims tab). `GET …/claims` returns these as they are (one name, `quote_found`, everywhere).
- **`src/cosmos/quotes.py`** (new, pure, stdlib only), the one quote rule for this spec and spec 16's
  write-up checks. Package 17-Q creates it once, written by 17-B's author ahead of 17-B; spec 16's
  `reports/checks.py` (16-D) imports it and adds only the write-up's own rules (what counts as a quote in a
  write-up, the 50-quote cap per document). The interface:
  - `QuotePost = NamedTuple("QuotePost", seq: int, post: int | None, author: str | None, channel: str | None,
    content: str)`: one message of a branch, as the callers read it from `messages`.
  - `normalise(text) -> tuple[str, list[int]]`: Unicode NFKC, case folded, typographic quotes and apostrophes
    made straight, dashes made `-`, runs of whitespace one space, trimmed; with an index map from each
    character of the result to the code point of the original it came from (a character that expands, such
    as `ß` to `ss`, maps every piece to the same original index).
  - `parts(quote) -> list[str] | None`: drops a leading or trailing `…` / `...`, splits on an inner one;
    `None` when the quote is under three words or twelve characters after normalising (not checkable: an
    empty or one-word quote matches nothing).
  - `find(content, quote) -> list[tuple[int, int]] | None`: `None` when not checkable; else the spans in
    `content` (UTF-16 code units of the original text) of the first match where every part appears in order,
    one span per part; `[]` when not found.
  - `contains(content, quote) -> bool`: `bool(find(content, quote))`.
  - `earlier(posts, quote, before_seq, author) -> list[QuotePost]`: the posts of the given branch with
    `seq < before_seq`, by an author other than `author`, where `find` matches; oldest first. Copying one's
    own words is not a duplicate; the write-up's margin notes and blind review apply this one rule, so they
    agree on the same post.

### 4.5 MCP, CLI, configuration

- MCP: `list_studies`, `get_study`, `list_claims`, `get_claim` keep their `blind?` parameter and today's
  default (full). They never pass `veil`, so a member's MCP results carry verdicts and conclusions whether or
  not the member reviews the study blind (decision 11; RULINGS lists this under "Known and accepted", and the owner
  can change it). `StudySummary` and `StudyDetail` in MCP results gain the
  new fields of §4.2 (they share the shapes; `seen` and `blind` are the caller's own state; an agent reads
  `seen: true`, `blind: "none"`). Agents still do not answer
  claims.
- CLI: no change. Configuration: no new variable.

## Schema (built by package 00-schema)

Package 00-schema writes `src/cosmos/models.py` and every migration of specs 14 to 17 before any backend
package starts; no package of this spec edits `models.py` or adds a migration. This spec's part is one table
and one migration. `claims.recount` and `claims.citations` stay `jsonb` and gain keys only (§4.4): no column
change. No enum change.

**Table `study_reveals`** (model `StudyReveal` in `src/cosmos/models.py`, placed after `ClaimReview`):

| Column | Type | Null | Default | Notes |
| --- | --- | --- | --- | --- |
| `study_id` | `Integer` | not null | | FK `studies.id` `ON DELETE CASCADE`; first column of the primary key |
| `user_id` | `Integer` | not null | | FK `users.id` `ON DELETE CASCADE`; second column of the primary key |
| `revealed_at` | `DateTime(timezone=True)` | not null | server default `now()` (as `_created()`) | when the member first saw the study |
| `via` | `Text` | not null | none | why: `answered` (completed every claim) or `chose` (pressed a Show button) today; an open set, so no enum and no check constraint (a later feature adds a value without a migration) |

- Primary key `pk_study_reveals` on `(study_id, user_id)`.
- Foreign keys `fk_study_reveals_study_id_studies` and `fk_study_reveals_user_id_users` (the naming
  convention of `models.py:74-81`).
- Index `ix_study_reveals_user_id` on `(user_id)`: the studies list and Home ask for one user across many
  studies.

```python
class StudyReveal(Base):
    """A member has seen a study's conclusions (spec 17 §4.1): by answering every claim, by choosing to, or
    for a reason a later feature records (`via`)."""

    __tablename__ = "study_reveals"

    study_id: Mapped[int] = mapped_column(ForeignKey("studies.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    revealed_at: Mapped[datetime] = _created()
    via: Mapped[str] = mapped_column(Text)
```

**Migration `src/cosmos/migrations/versions/0031_study_reveals.py`**: `revision = "0031"`, `down_revision =
"0030"` (spec 16's `0030_pages`). The chain is 0024 (spec 14), 0025 to 0027 (15), 0028 to 0030 (16), 0031
(17), each revising the one before; live runs take 0032 and up. Docstring: what changes and why (the seen rule
of spec 17 records each member's reveal of a study, with its cause), then `Revision ID: 0031`, `Revises: 0030`
and `Create Date`.

- `upgrade()`: `op.create_table("study_reveals", …)` with the four columns (`sa.Column("revealed_at",
  sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)`, `sa.Column("via", sa.Text(),
  nullable=False)`), the two foreign keys (`ondelete="CASCADE"`, names through `op.f`) and the primary key as
  above; then `op.create_index(op.f("ix_study_reveals_user_id"), "study_reveals", ["user_id"])`. No backfill:
  a member who answered every claim before this migration is seen by the second clause of the rule, and their
  row is written with their next answer to the study.
- The same migration then adds **`study_blinds`** (model `StudyBlind`, after `StudyReveal`; RULINGS sixth
  round): `study_id` and `user_id` as above (foreign keys `fk_study_blinds_study_id_studies` and
  `fk_study_blinds_user_id_users`, `ON DELETE CASCADE`; primary key `pk_study_blinds` on both), `started_at`
  (`DateTime(timezone=True)`, not null, server default `now()`) and index `ix_study_blinds_user_id`. One row per
  member who started blind review of the study; never removed. No backfill: no member has started blind
  review, so every study shows. `downgrade()` drops `study_blinds` first, then `study_reveals`. The docstring
  names both tables.
- `downgrade()`: drop the index, then the table. Nothing else depends on it.
- `tests/test_jobs.py::test_migration_matches_models` passes with it.

## 5. Web

### 5.1 Routes

| Route | Page | Layout |
| --- | --- | --- |
| `/studies/:slug` (`?tab=`, `?claim=`, `#claim-<idx>`) | `StudyPage` | app (spec 14's shell) |
| `/studies/:slug?tab=timeline` | replaced by `?tab=search` | |
| `/studies/:slug/review` (`?claim=`) | `StudyReviewPage` | review (spec 14 §2.12) |
| `/studies/:slug/review/samples/:id` (`?claim=`, `?branch=`, `?kind=`, `#msg-`) | `StudyReviewFramePage` | review |
| `/p/:project/review/:audit` | `JudgeAuditPage` | app |
| `/p/:project/review/:audit/:item` | `JudgeAuditItemPage` | review |
| `/s/<token>/studies/:slug` | `StudyPage` (shared) | shared shell, unchanged |

`web/src/App.tsx` is a shared ledger of route rows (spec 14). The layout is not set per row: spec 14's
`Layout` picks the review layout from the path (`shellLayout`, 14 §5.3, whose pattern already covers the three
review paths). So 17-D adds one row, the frame route, in its own hunk after 14-B; the review and judge audit
item rows stay as they are.

### 5.2 Files

New:

- `web/src/lib/blind.ts` and `blind.test.ts`, `web/src/components/BlindReview.tsx` (RULINGS, sixth round):
  `canReviewBlind(blind, total, answered)`, `startBlindReview` (start, then open; a failed start opens
  nothing), the palette's `blindReviewAction`, `START_FAILED`, and the hooks `useStartBlind` and
  `useBlindClick` every control that leads to blind review uses.
- `web/src/components/Veil.tsx` (17-E): `Veil` (§2.3), used by the study page (Claims, Write-up and Brief
  tabs), by the side panel's `hold`, by spec 16's `ReportPage` and by spec 18's Findings block. Its rules (`.study-veil`) are
  a block in `web/src/styles/pages/study.css`, which 17-E adds before 17-C restyles the rest of the file; no
  new stylesheet, so `styles/index.css` is not touched.
- `web/src/pages/study/ClaimParts.tsx` (17-E): `VerdictBadge`, `CitationList` (with the quote checks),
  `CitationChips` (the compact footer row), `AnswerButtons`, `KindLine`, `ClaimHead` (today's, kept until its
  last caller goes), and `ClaimMark` for spec 16's claim blocks (a hollow 8px mark while the claim is veiled for
  the viewer; after, filled in the outcome colour with the label `holds on recount`, `doesn't hold on recount`
  or `not recounted`), moved from `study/Claims.tsx:13-144` and extended.
- `web/src/pages/study/ClaimCard.tsx`: the open claim (§2.2).
- `web/src/pages/study/StudyAside.tsx`: What it tried, Blind reviewers, Judge audits, Ask.
- `web/src/pages/study/BudgetBar.tsx`: the Ledger's bar (one measured inline style).
- `web/src/pages/study/Evidence.tsx`: `RunsEvidence`, `QuoteEvidence`, the citations panel (§2.10).
- `web/src/pages/study/ReviewHeader.tsx`: the review layout's header with progress marks (§2.9).
- `web/src/pages/study/ReviewResults.tsx`: the results.
- `web/src/pages/StudyReviewFramePage.tsx`: the run frame (§2.11).
- `web/src/lib/review.ts` and `review.test.ts`: passes (`firstPass`, `setAside`, `nextPass`), the marks'
  states and `marksShown(n, phone)`, `legend`, `dotLabel`, `markedPieces(content, marks)` (slices text by the
  server's spans into text and marked pieces; no matching of its own).
- `web/src/styles/pages/review.css` (blind review, run frame, results). Spec 14's 14-B creates it empty with
  its layer wrapper and its import line in `styles/index.css` (14's scaffold); 17-D fills it.

Changed:

- `web/src/pages/StudyPage.tsx`: tabs from `STUDY_TABS`, header and its marks, veils, default tab and
  `timeline` redirect, aside, panel and palette (§5.5); Search, Ledger, Transcript and Brief restyled in place;
  the `Studies` crumb to `/p/{project}/studies`.
- `web/src/pages/study/Claims.tsx`: groups, rows, the veiled list. 17-E first replaces its moved parts with
  one line, `export { VerdictBadge, CitationList, AnswerButtons, ClaimHead } from "./ClaimParts";`, so the
  old `StudyReviewPage.tsx:13` import keeps working; 17-C removes it once 17-D has merged (17-C depends on
  17-D for this one line only, or leaves it for 17-F to remove).
- `web/src/pages/StudyReviewPage.tsx`: rewritten (§2.9); imports from `./study/ClaimParts`.
- `web/src/pages/JudgeAuditPage.tsx`: the item frame's header for the review layout; the done state;
  `runsPath`; `ItemNotFound`.
- `web/src/lib/claims.ts` and `claims.test.ts`: `claimOutcome` (`holds` / `fails` / `none`), `outcomeGroups`
  (order and disagreements first), `rowNote`, `kindLine` (all pure, added by 17-E); `claimSections` and
  `SECTION_TITLES` removed with their last caller (17-C).
- `web/src/lib/studies.ts` and its test: `launchState`, `STUDY_TABS` (17-E).
- `web/src/api.ts` (study section): types and calls of §4 (`StudySummary`, `StudyDetail`, `Claim.veiled`,
  `RunFile.veiled`, `ReviewQueue` and its parts, `revealStudy`, `studyReview`, `reviewReader(slug, sample)`);
  `StudyBlind` and `blind` beside every `seen`, and `startBlind(slug)` (RULINGS, sixth round).
- `web/src/mock/studies.ts`, `web/src/mock/server.ts` (study routes): §6.4.
- `web/src/styles/pages/study.css`; `web/src/styles/pages/judge-audit.css` (the item header).
- `web/src/styles/tokens.css` and `docs/ui.md`: `--side-a`, `--side-b` (§6.2).
- `web/src/components/ui/Icon.tsx`, `kit.test.ts` and `pages/DevKitPage.tsx`: the `lock` icon (§5.4).
- `web/src/lib/styles.test.ts`: §6.2.

Deleted: nothing. (`Reveal` and `announcement` inside `StudyReviewPage.tsx` go with the rewrite.) No reading
notice is built for spec 16's rail: the Write-up tab's veil carries `Continue blind review`.

### 5.3 State and data flow

- **Study page**: `Promise.all([reader.study(slug), reader.claims(slug)])` as today (`StudyPage.tsx:305`).
  `seen` and `blind` come from the claims response, except that a share link is always treated as seen and
  never blind whatever the response says. A veil's `onShown` reloads both. Answering in a card calls
  `api.reviewClaim` (`blind: false`) and replaces that claim in state (as today, `StudyPage.tsx:292`); after an
  answer that leaves no claim unanswered while reviewing blind the page reloads both (the study is now seen).
  The open claim is in the URL (`claim`); the holds group's fold is local state. Accuracy is fetched only when
  `seen`; judge audit results load after first paint, one `api.runJudgeAudits(run)` (`web/src/api.ts:2043`) per
  run that has audits.
- **Starting blind review** (RULINGS, sixth round): every control that leads to `/studies/:slug/review` (Home's
  `Review them blind`, the header's `Review blind`, the palette's `Review blind`, the unanswered rows while
  reviewing blind, the veil's `Continue blind review`, spec 18's study door) calls `api.startBlind(slug)` and
  then opens the page; a link keeps its `href`, so a new tab follows it and the review page starts blind review
  itself. A failed start does not navigate: the kit's error toast `Couldn't start blind review. Try again.`, or
  the same line in the veil's alert.
- **Blind review**: `api.studyReview(slug)` on arrival; with `blind` `none` and a claim unanswered,
  `api.startBlind(slug)` once and `api.studyReview(slug)` again (§2.9). Passes are built by `lib/review.ts`. Answers post
  one at a time; the page keeps answered idx in memory. When a pass ends, `api.claims(slug)` for the results.
  `sessionStorage` (try/catch) holds the set-aside list and per-claim start times only.
- **Run frame**: `reviewReader(slug, sample)` through `ReaderContext` (as `JudgeAuditItemPage`,
  `JudgeAuditPage.tsx:257`), so `TranscriptTab` reads messages and events through §4.3. The claim's words for
  the aside come from `api.studyReview(slug)` (the claim is unanswered) or, once answered, from
  `api.claims(slug)`.

### 5.4 From the kit

`PageHeader`, `Tabs`, `Badge`, `Button`, `ButtonLink`, `Callout`, `EmptyState` (spec 19's `drawing`),
`Skeleton`, `IdentityChip`, `Kbd`, `OverflowMenu`, `Panel`, `Icon`, `DisclosureIcon`, `useTouch`, `usePhone`,
`useMediaQuery(COLUMNS_QUERY)`, `useToast`, and spec 19's `useArrival`. One kit change: `Icon` gains `lock` (a
16px padlock on the 16px grid, 1.5px stroke, as the rest) in `components/ui/Icon.tsx` and `ICON_NAMES`,
covered by `kit.test.ts` and shown on `/dev/kit`; 17-E adds it in its own hunks after 14-K (which adds its
icons to the same file) and 19-B. No new kit component: the dots and marks are page parts in `pages/study/`,
and `Veil` is an app component in `components/`.

### 5.5 Panel and palette

The study page calls spec 14's `usePanel` and `usePaletteActions` exactly as 14 §5.5 writes them
(`web/src/lib/sidePanel.ts`, `web/src/lib/palette.ts`):

```ts
usePanel({
  kind: "study",
  scope: { study: slug },
  context: { type: "study", id: slug, url: `/studies/${slug}`, label: study.name },
  targets: [
    { target_type: "study", target_id: slug, label: study.name },
    // and, when a claim is open: { target_type: "claim", target_id: `${slug}:${idx}`, label: `claim ${idx}` }
  ],
  details: [/* the sections below */],
  hold: seen || share ? undefined : (
    <Veil study={slug} label="Hidden until you answer: the auditor's verdicts, the recount, teammates' answers."
          button="Show the verdicts" onShown={reload} />
  ),
  defaultOpen: false,
});
```

- **Held** (while reviewing blind, `blind` `open`): spec 14's panel shows the `hold` node in place of the Threads and Ask tabs' content,
  hides the Threads count, mounts nothing of spec 15's (so nothing of it loads), and the palette has no Ask row
  for the page. Spec 15 draws no empty state of its own there. Otherwise (`none` or `closed`) `hold` is not
  passed and both tabs are spec 15's. Claim threads open with spec 15's `openThread` (§2.2).
- **Closed by default** (`defaultOpen: false`): the study page has its own aside; the member's stored choice
  per kind still wins (14 §5.5).
- **Details sections** (`DetailsSection[]`, each body a `Facts` from spec 14's `components/panel/Details.tsx`):
  - `study` titled `Study` (open): `Name` (mono), `Audit run` (link, or `not uploaded`), `Created`,
    `Experiments`, `Spent` (`spendLine`), `Extra checks`, `Claims` (`{n}, {m} answered by you`).
  - `judge-audits` titled `Judge audits` (when any): one row per audit as the aside's line.
  - `blind-reviewers` titled `Blind reviewers` (unless reviewing blind, when accuracy is not null): the
    `accuracyLines`.
- **Page actions** (`PaletteAction[]`, shown first in the palette's Do group), in order: `Review blind`
  (`run`: `api.startBlind`, then open the review; while a claim is unanswered and blind review is not closed),
  `Show the verdicts` (`run`: reveal, then reload; while reviewing blind),
  `Open the audit run` (`to`; when it exists), `Always start in blind review: on|off` (`run`), `Go to Write-up`
  (when shown), `Go to Claims`, `Go to Search`, `Go to Ledger`, `Go to Transcript` (members), `Go to Brief`.
  None on share links except the `Go to` actions. The page's link is the palette's own "Copy the link to this
  page". A later feature (live steering) adds its actions through the same registry.
- Blind review, the run frame and the judge audit item call no `usePanel` and register no page actions: the
  palette is in spec 14's review state (Go to places; Do with the theme rows, "Copy the link to this page" and
  "Sign out"), and this spec's header holds the way out (`Leave`, `Back to the claim`, `Stop`).

## 6. Contracts and checks

### 6.1 Class names the scripts read

| Selector (script:line) | Change | Check change |
| --- | --- | --- |
| `.claim-row` (`browser_check.cjs:659, 685, 688`; `contrast.cjs:209`) | Kept on every claim row, veiled or not | `study` waits for `.claim-row` as before |
| `.study-claims-main .panel-title` with "L2 and cosmos disagree" (`browser_check.cjs:686-687`) | Groups are `h2.claims-group-title`; first is `Doesn't hold on recount` after seen | Rewritten: before seen, `.study-veil` shows, no `.claims-group-title`, no verdict word in `main`; after `Show the verdicts`, the first title starts with `Doesn't hold on recount` |
| `.claim-row details[open]` (`browser_check.cjs:688`) | The open claim is `article.claim-card` | Rewritten: after seen, exactly one `.claim-card` and it is the first row of the first group |
| `.claim-citation .badge` "unresolved" (`browser_check.cjs:689`) | Kept inside `.claim-card` | Open claim 5, then look |
| `.study-accuracy` vs API (`browser_check.cjs:690-692`) | Kept on the `Blind reviewers` section | Same comparison, after seen |
| `.review-claim` (`browser_check.cjs:661, 703`; `contrast.cjs:211`) | Kept on the blind review's claim section | Unchanged wait |
| Text "How others read it", "cosmos agrees" (`browser_check.cjs:705`) | Not on the page any more | Kept as negative checks, plus `holds on recount`, `doesn't hold` |
| `.review .badge-ok, .review .badge-danger` (`browser_check.cjs:706`) | Kept as a negative check (`main.review`) | Unchanged |
| `.review-reveal`, `review-reveal-title` focus (`browser_check.cjs:710-713`; `contrast.cjs:121`) | Removed | Rewritten: press `3`, wait for one more `.review-mark-done` and focus on the next claim's `h1` |
| `main h1:has-text('claim 2 of')` after `e` (`browser_check.cjs:717`) | Progress text is `Claim 2 of` in `.review-progress` | `e` sets aside: the claim's words change and `.review-progress` does not |
| `.claim-answers button` in `OPENED` (`contrast.cjs:121`) | The review page's group is `.review-answers`; `.claim-answers` stays on the card | `OPENED` uses `.review-answers` |
| `.study-launch`, `.study-launch .badge`, `a.study-launch-name` (`browser_check.cjs:660, 721-726`; `contrast.cjs:210`) | Kept (the name is `span.study-launch-name` when not launched, as today, `StudyPage.tsx:40`) | `?tab=timeline` → expect URL `?tab=search` |
| `.study-ledger table tbody tr` (`browser_check.cjs:662`) | Kept | none |
| `[id^=msg-]` on the transcript tab, `a.tool-call-link` count 2 (`browser_check.cjs:663, 733-736`) | Kept, never veiled | none |
| `.study-text` and "interpretation, unchecked" (`browser_check.cjs:664, 739-740`) | `.study-text` kept (the brief); the conclusions are veiled while reviewing blind | Read the label as the user who pressed `Show the verdicts` |
| `.runs-study-row a` on `/p/${project}` (`browser_check.cjs:727-731`) | The runs list is `/p/:project/runs` (spec 14) | Path changed |
| `.crumbs a[href="/studies/…"]` from the run (`browser_check.cjs:683`) | Spec 18's crumb | none |
| `.audit-ask`, `#audit-ask-question`, `.audit-reveal`, `.audit-line`, `.audit-results` (`browser_check.cjs:2132-2175`) | Kept | none |
| (new) the Write-up tab while reviewing blind | `.study-veil` with `Show the write-up` and the link `Continue blind review` | Added to `studyFlow` when the mock or the stack study has a write-up (spec 16's fixture); spec 16's `reports.cjs` covers `ReportPage`'s `Show the report` |
| (new) the audit run's Files tab before seen | `study/claims.json` listed, with no link to its content | Added: as the fresh viewer, the file's name shows and `GET …/files/study/claims.json` is 409 |

New class names other scripts may read: `.claims-group`, `.claims-group-title`, `.claim-card`, `.claim-cell`,
`.study-veil`, `.study-marks`, `.study-aside`, `.review-head`, `.review-progress`, `.review-mark`,
`.review-mark-done`, `.review-mark-current`, `.review-answers`, `.review-evidence`, `.evidence-row`,
`.evidence-dot`, `.evidence-dot-hit`, `.evidence-dot-none`, `.evidence-facts`, `.quote-card`,
`.quote-earlier`, `.review-lock`, `.review-results`, `.review-result`, `.review-frame`.

### 6.2 `web/src/lib/styles.test.ts`, tokens and `docs/ui.md`

- Package list: unchanged (no new dependency).
- Tokens: `--side-a` and `--side-b` (night `#9db1ff` and `#e08ae6`, daylight `#3d5ae0` and `#a23ab0`; each at
  least 3:1 on `--surface` and `--surface-2` as graphics). `--side-b` is an orchid (hue about 295°), at least
  30° from `--notice-fg` and `--danger-fg` in both themes, as spec 16's figures need (an amber side b would
  read as a notice), and away from aurora teal, which is kept for live things. Spec 16's figures use the same
  two tokens and add no figure hue. They go into all three theme blocks of `tokens.css`: the
  light `:root`, the `prefers-color-scheme: dark` block and `[data-theme=dark]`, with the two dark blocks
  identical (`styles.test.ts:291-301` checks that). `docs/ui.md`'s alias table gains them as "the two sides of a
  comparison (blind review, spec 16's figures)". The names are this spec's; spec 19's parity pass may adjust
  the values, not the names. `--text-32` and
  `--text-40` come from 19-A (in `tokens.css` and the type table of `docs/ui.md`; `styles.test.ts` accepts any
  `--text-*`).
- Breakpoints: only 480, 720 and 1100.
- Inline styles: `INLINE_ALLOWED["pages/study/BudgetBar.tsx"] = 1` (the bar's width from the ledger). Nothing
  else; the dots and marks are classes.
- Authorship colours: `pages/study.css` (the `L2 audit` badge) and `pages/review.css` (the quote cards' author
  chips) join `AUTHOR_FILES`.

### 6.3 Contrast and ownership (`scripts/browser_checks/contrast.cjs`)

- `MOCK_PAGES` (`contrast.cjs:205-219`): `study` (`/studies/st4dy7ab`, wait `.claim-card`: the default, shown);
  `study-blind` (`/studies/st4dy7ab?mock_blind=1`, `.study-veil`: the veiled list); `study-seen`
  (`/studies/st4dy7ab?mock_seen=1`, `.claim-card`: blind review closed); keep `study-timeline` with the
  path `?tab=search`; keep `study-ledger` and `study-transcript`; `study-brief` is `?tab=brief` (`.study-text`,
  so the conclusions are measured); keep `study-review` with
  `?claim=7` (`.review-claim`, the runs shape); add `study-review-quote` (`/studies/st4dy7ab/review?claim=5`,
  `.quote-card`), `study-review-frame` (`/studies/st4dy7ab/review/samples/101?claim=5`, `[id^=msg-]`),
  `study-review-results` (`/studies/st4dy7ab/review?mock_answered=all`, `.review-results`) and
  `study-review-many` (`/studies/st4dy7ab/review?mock_claims=24`, `.review-claim`; at 390 the marks are not
  drawn and nothing scrolls sideways).
- `PAGES` (`contrast.cjs:78-83`): the same new labels: `study-blind`, `study-seen`, `study-review-quote`,
  `study-review-frame`, `study-review-results`, `study-review-many`.
- `OPENED`: `study-review-answered` becomes `[{click: ".review-answers button:has-text(\"Can't tell\")"},
  {wait: ".review-mark-done"}]`; add `{from: "study", label: "study-veil-open", steps: [{click: ".study-veil
  button"}, {wait: ".claim-card"}]}` (on a stack, where the tour's admin started blind review at
  `study-review`) and `{from: "study-blind", label: "study-blind-open", …}` the same on the mock.
- `OWNED`: `pages/study.css` (which holds the veil's rules) and `pages/review.css` under C (reading).
  `study.css` is in no owner list today.

### 6.4 The mock (`web/src/mock/`)

The mock study `st4dy7ab` already has every claim kind (`web/src/mock/studies.ts:257-369`): `no_difference` (1,
9), `difference` (2, 7), `rate` (3, 4, 8), `existence` (5), `other` (6). It changes:

- Recounts gain `runs` lists matching their counts: claim 7 has 20 runs of V1 (15 hits) and 21 of C0 (8 hits,
  one without a value), so the dashed dot shows; claims 1, 2, 3, 4 and 8 get their 2-epoch lists. Claim 9 (no
  recount) shows the `citations` shape.
- Claim 5's post 13 citation gains `branch`, `seq`, `channel: "town"`, `quote_found: true` and one `earlier`
  post (post 5 by `agent:bob`, another author than post 13's), and its quote evidence has two context posts
  before and one after, with `marks` on the cited and earlier posts.
- `blind` and `seen` per mock session (RULINGS, sixth round): `none` and seen at start; `?mock_blind=1` starts
  with blind review open (the veil); `?mock_blind=late` starts it as another tab would, once, just before the
  first write-up or frame is read; `?mock_seen=1` with it closed (a reveal); `?mock_answered=all` with every
  claim answered blind; `?mock_claims=24` pads the study to 24 claims with `other` claims), `POST …/blind`
  (starts it once, nothing after a reveal or with every claim answered), `POST …/reveal` (nothing written while
  `none`),
  `GET …/review`, the frame's three reads (sample 101 stands in for the variant samples, as `POST_SAMPLE` does
  today; the audit sample answers 404), `StudyDetail.question` (from the brief), `claims_answered`, `seen`,
  `revealed_at`, `has_writeup: false`, `reports: 0` (until spec 16's mock fills them), `judge_audits` (one
  audit on `exp-1`, from `mock/judgeAudits.ts`), `StudySummary.question`, `seen`, `HomeStudy.seen` (in spec
  14's `mock/home.ts`, read from the same session state, with `blind` beside it), and the audit run's
  `files[].veiled` with the 409 for a veiled file. `POST …/reveal` answers `{seen: true, blind, revealed_at,
  via: "chose"}`.
- `web/src/mock/server.test.ts`: the three states (shown by default, `POST …/blind` veils, a reveal closes and
  nothing starts it again); veiled claims carry none of the removed keys; reveal unveils; the review
  payload carries no forbidden key and no `url` starting with `/runs/` or `/samples/` (the same walk as the
  API test).

### 6.5 `scripts/smoke_stack.py`

`check_studies` and `check_claims` (`smoke_stack.py:3431-3520`): a fresh viewer's `GET …/claims` is veiled
(`veiled` true, no `verdict`) and `seen` false; `GET …/accuracy` is `null` before reveal; `GET /api/studies/…`
has no `conclusions`; the audit run's `files` mark `study/claims.json` `veiled` and its read is 409; `POST
…/reveal` 200 twice with the same `revealed_at` and `via: "chose"`; after it `GET …/claims` has verdicts and
`seen` true, and the file read is 200; `GET …/review` as a second fresh viewer has six claims, the evidence shapes `runs`
(claims 1 to 4), `quote` (5), `citations` (6), no forbidden key and no `/runs/` or `/samples/` url; the
frame's sample read 200 for an experiment sample, 404 for the audit sample and 404 for a sample of another
study; a `blind: true` answer after reveal is stored with `blind: false` (`mine.blind`); share link: claims
not veiled with `seen: true`, `review` 404, `reveal` 404.

### 6.6 `docs/SPEC.md`, `docs/verification.md`, `docs/specs/README.md`

- SPEC "v2: L2 studies": HTTP API (`StudySummary` and `StudyDetail` fields, the conclusions rule,
  `HomeStudy.seen`, the audit run's veiled files), Frontend (tabs as data, header and its marks, the veil and
  its places, aside, panel `hold` and palette), Database (`study_reveals` with `via`, `0031_study_reveals`),
  Deploy.
- SPEC "v2: L2 claims": Database (recount `runs`, post citation fields, `cosmos.quotes`), HTTP API (the seen
  rule and where it applies, `veiled`, reveal, review, the frame's reads, blind decided by the server, accuracy
  until seen), Frontend (Claims tab, blind review, passes, run frame, results), MCP (unchanged, never veiled,
  new summary fields), Fixtures and checks, Deploy (reindex the audit runs).
- SPEC "v2: Judge audits": Frontend (the item frame in the review layout; the study aside's list).
- `docs/verification.md` "Known gaps": what a member can read before answering without recording a reveal
  (§7.2 "Known and accepted").
- `docs/specs/README.md`: the migration table gains `0031_study_reveals | 17`.

## 7. Security and privacy

### 7.1 Who can see what

- Members (viewer and up) open studies of their projects, answer, reveal and use blind review. Outsiders get
  404 everywhere, as today.
- Share links of a whole run reach its study read-only: the Read view (all verdicts), no `people`, `mine` null,
  no answers, no reveal, no review route, no frame reads, no accuracy (today's rule, SPEC "v2: L2 claims").
- Whether, when and why a member started blind review of or revealed a study is visible only to that member
  (`revealed_at`, `seen`, `blind` and the reveal's `via` in their own responses). No endpoint lists other people's reveals; reviewer accuracy stays
  aggregated.

### 7.2 No leak before the answer

Every response the blind review page and the run frame use, and what each carries:

| Request | Carries a verdict, recount outcome or answer? |
| --- | --- |
| `GET /api/studies/{slug}/review` | No: allowlisted shape, server-written urls, tested by a key walk |
| `GET …/review/samples/{id}` | No: experiment samples only, no tags; the audit sample is 404 |
| `GET …/review/samples/{id}/branches/{key}/messages` | No: an experiment run's own transcript |
| `GET …/review/samples/{id}/branches/{key}/events` | No: orbit_audit's own records of the run |
| `POST …/claims/{idx}/reviews` | Yes, for that claim only, after the answer; the page does not show it until the results |
| `GET …/claims` | Only when a pass ends, for the results |
| `GET /api/me` | No |

The review layout makes no other `/api/` request: no inbox, notifications, agents, threads or palette search
on these routes (spec 14 seam). A browser check records every `/api/` request the review page and the frame
make and fails on any other path (§9.4).

**What the server veils** for a member reviewing the study blind (one rule, §4.1; nothing for a member who
never started): claim outcomes (the
auditor's verdict and reasons, the recount outcome, teammates' answers), reviewer accuracy, the conclusions
and `review.json` on the Brief tab, the Write-up tab and every report view of the study's audit runs (spec 16:
no document, figure or frame is sent; shelf items carry kind, title and author only, and a figure thumbnail is
a fixed glyph), pages on the study (spec 16; pages on a run are open), the Findings block of the audit run's
page (spec 18), and the audit run's files outside the open list of `veiled_file` (their names stay listed).
Spec 15 holds claim, study and block threads and asks on the study the same way. Every count and level of the
audit run sent to that member (its warnings, `warning_count`, `health`, the `health` filter, Home's pins and a
document's run reference) leaves out all its claim row warnings, not only those among the warnings its summary
keeps; with no run-level warning left, the run page's `health.severity` holds `parse_warning` only for a
sample's own warning.

**Known and accepted.** `blind` means "was reviewing the study blind when this answer arrived" (§4.1), not "saw
nothing": a member can read the conclusions (they show by default), then start blind review, and their answers
are then stored as blind; reviewer accuracy counts them. A member who never started sees the conclusions, so
their answers are never blind.
These are the raw record and stay readable without recording a reveal:

- the raw counts of a count claim (`k of n`, the dots), as in spec 12; whether a claim shows dots or citations
  says whether cosmos could count it (a property of its basis, not of its outcome);
- the Brief, Search, Ledger and Transcript tabs;
- the Transcript tab, the audit run's sample page and its `.eval` log, where the auditor's `request_review`
  call holds its draft claims, its result holds `Your draft's claims, as the checker read them: …` and the
  reviewer's critique (ma-auto-evals `experiments/l2/tools.py:864-882`), and `end_audit` holds the final ones
  and the conclusions;
- the audit run's own page (except its Findings block) and its file list (names only), and the experiment
  runs and their samples;
- agents over MCP, which are never veiled (decision 11; the owner can change it).

The veil keeps the conclusions out of every view made to present them; it does not hide the record they were
drawn from.

### 7.3 Agents off

On `/studies/:slug/review`, `/studies/:slug/review/samples/:id` and `/p/:project/review/:audit/:item`: no side
panel and no `⌘J`; the palette is in spec 14's review state (places, theme, copy link, sign out; no Ask, no
server rows, no request); no agent presence. On the study page while the member reviews blind, the panel is held: its Threads and
Ask tabs show the veil and the palette offers no Ask (§5.5). Agents never answer claims or label audit items (unchanged).

### 7.4 Untrusted text

Claim words, reasons, citation refs and quotes, post contents, the brief, the conclusions and `review.json`
are uploaded text. They render as React text. The quote marks split strings at the server's numeric spans into
text nodes and `mark` elements; the spans are clamped to the string's length before slicing. The brief body
uses spec 15's safe Markdown renderer (no raw HTML, links http(s) and in-app only). Nothing uses
`dangerouslySetInnerHTML`.

### 7.5 Secret scan and tokens

No new uploadable file type and no new upload path: nothing changes in `scan.py` or `collect_files`. Post
contents in `ReviewQueue` come from messages already stored from scanned logs; cosmos adds no text of its own
from outside. No tokens are read, logged or returned.

## 8. Motion and details

Only movements from the brief's list, with spec 19's tokens and names.

- Arrival (M2): the study page's content and the blind review's first claim fade in once (`useArrival`,
  `.arrive`, `--dur-200`), not again on tab changes or reloads.
- Navigation: the tab row's underline slides to the new tab (kit `Tabs`, spec 19).
- Blind review (M16): the answered claim's mark fill fades in (`.arrive-fade`, `--dur-140`); the old claim
  fades out (`.leave`, `--dur-120`) and the next fades in in place (`.arrive-fade`, `--dur-140`), opacity only,
  no travel over the text being read; after the last answer of a pass the results arrive (`.arrive`,
  `--dur-200`). Setting a claim aside uses the same cross-fade. That is all.
- Selected star (M6): `.review-mark-current` carries the static `--glow-star` (in daylight a soft disc); it
  never twinkles or pulses.
- Star hover (M4): an evidence dot rests at full opacity and does not change on hover or focus (focus shows
  the focus ring); only its facts line (`.evidence-facts`) fills in, at once.
- Loading: still placeholder shapes; the brand mark's orbit while the route loads (spec 19).
- Empty places: spec 19's drawings and labels: `No claims in this audit` (first), `Every claim answered`
  (done), `No experiments yet`, `No ledger`, `Transcript not ready`, `No brief` (first), `Every item labelled`
  (done); `Study not found` through `ItemNotFound` (away).
- `data-reading` on `main.review`, on `.review-frame` and on the study page's Write-up tab panel (the sky keeps
  still behind text being read).
- Opening a claim, folding the holds group and lifting a veil are instant: no height animation, and none of
  them is on the brief's list. Starting blind review (`api.startBlind`, then the route) adds no movement and no
  busy state of its own: the review page arrives as any route does.
- Details that do not move: the starlight focus ring on every row, dot, mark and button; tabular figures in
  every count, k/n, p and dollar amount; hairlines of the cells meeting the card's padding exactly; the lock
  icon optically centred on the first line of the veil text; the facts line under the dots keeping its height;
  authored text shown exactly as written.
- Under `prefers-reduced-motion` the fill, cross-fade, arrival and underline change at once; the state still
  changes.

## 9. Tests

### 9.1 Unit (Python, pure)

- `tests/test_quotes.py`: `normalise` (case, NFKC, typographic quotes and dashes, whitespace) and its index
  map, including `ß` against `ss` and a quote of typographic quotes against straight ones; `parts` drops a
  leading and trailing ellipsis, splits on an inner one, and returns `None` under three words or twelve
  characters; `find` returns spans on the original text in UTF-16 units (a post with an emoji before the
  quote), the parts in order, `[]` when absent; `contains` agrees with `find`; `earlier` takes only earlier
  posts of the branch by another author, not the post itself, not later ones, not the same author.
- `tests/test_claims.py` (extended): `count()` returns runs with `hit` true, false and null; `recount()` stores
  `runs` on a rate and on both sides; `_resolve_post` stores `branch`, `seq`, `channel`, `quote_found` and
  `earlier` on the fixture (claim 5, post 13); post 9999 stays unresolved; `claim_json` with `blind` removes
  `recount.reason` too, never returns `runs`, and sets `veiled`.

### 9.2 API (pytest against Postgres)

- `tests/test_study_blind.py` (new; RULINGS sixth round): a member who never started gets verdicts, the
  recount, people, the conclusions, the write-up, report views, frames, files, the shelf and findings, with no
  press and no `study_reveals` or `study_blinds` row written; `POST …/blind` veils all of those at once
  (`blind: "open"`); answering every claim or a reveal lifts it and `blind` reads `"closed"`; `POST …/blind` is
  idempotent and writes nothing after a reveal, after every claim is answered, and for a study with no claims;
  a reveal with `blind: "none"` writes nothing; every kind of caller of `POST …/blind` (session, full token,
  upload token, agent token, share link, outsider, anonymous, unknown slug) gets what `…/reveal` gives; an
  answer given without starting is stored not blind whatever the client says, and one given while open is
  blind on the first answer only; two members of one study are independent; a study thread shows to a member
  who never started and is 404 once they start.
- `tests/test_live.py`: `has_seen`, `seen_studies` and `blind_states` agree on a table of cases, with and
  without `study_blinds` rows, for two members; the live access asks a constant number of queries with blind
  rows on every study.
- The tests below that mean a member reviewing blind start blind review first (`conftest.start_blind`, or
  `conftest.begin_blind` for a study without claims, which the route will not start); none of their assertions
  on what is withheld while blind review is open is weakened.
- `tests/test_study_seen.py` (new):
  - a viewer reviewing blind: `GET …/claims` has `seen: false` and every claim `veiled` without the removed keys; after
    one answer, that claim is not veiled and the rest are;
  - `POST …/reveal` → 200, `seen: true`, `via: "chose"`; twice keeps the first `revealed_at` and `via`;
    afterwards nothing is veiled and `GET …/accuracy` is no longer forced to `null`;
  - answering every claim makes `seen` true and writes a `study_reveals` row with `via: "answered"`; a refresh
    that adds a claim keeps `seen` true;
  - `record_reveal` with a `via` cosmos does not write today (`"live"`) makes the study seen;
    `veiled_idx` is the unanswered idx before and empty after;
  - a study with no claims is seen only when its audit run is ready and its claims section has no warning;
  - `blind=1` still veils unanswered claims after a reveal;
  - `GET /api/studies/{slug}` leaves out `conclusions` and `review` until seen; `has_writeup` is `false` and
    `reports` 0 without spec 16; `judge_audits` lists an audit made on `exp-1` with `count_as`;
  - `POST …/reviews` with `blind: true`: stored blind for a first answer during blind review before any
    reveal; not blind after a reveal; not blind for a second answer; `blind: false` stays not blind;
  - `StudySummary.question` from the brief (front matter skipped, 300 characters, cut at a word); `seen` and
    `blind` (`none`, then `open`, then `closed`);
  - `HomeStudy.seen` and `blind` follow the start and the reveal;
  - share link: `GET …/claims` has `seen: true` and every item `veiled: false` with verdicts; `reveal`, `blind`
    and `review` 404 or 405; outsider 404.
- `tests/test_study_files_veil.py` (new, 17-H): on the fixture's audit run, a viewer reviewing blind:
  `GET /api/runs/{audit}` lists every file, `study/claims.json` with `veiled: true` and the `.eval` log, `manifest.json`
  and `study/brief.json` with `veiled: false`; `GET …/files/study/claims.json` is 409 `{detail: "shown after you see
  the study", reason: "veiled"}`; after a reveal both are open; an experiment run's files are never veiled;
  an agent token and the shared files route read the file.
- `tests/test_study_review.py` (new):
  - `GET …/review` on the fixture: six claims for a fresh viewer, shapes `runs` for claims 1 to 4 with run
    lists whose hit counts equal the recount's k and n, `quote` for claim 5 with `quote_found`, `marks`,
    context and the earlier post, `citations` for claim 6; a recursive key walk finds none of the forbidden
    keys and no `url` starting with `/runs/` or `/samples/`; call citations have no `url`; after answering
    claim 3, it is gone from `claims` and in `answered`;
  - a post longer than 4,000 characters with the quote after character 4,000: the window holds the mark and
    `cut` is `[true, …]`;
  - a stored recount without `runs` (an old refresh) gives `citations`;
  - frame: an experiment sample of the study 200 with `tags: []` and `facts.value` for `?claim=3`; the audit
    run's sample 404 (its transcript holds `request_review` and `end_audit`; a test adds an assistant message
    with a `request_review` tool call to the fixture's audit sample and checks no review endpoint returns it);
    a sample of another study 404; unknown branch 404; share link 404.
- `tests/test_mcp.py` (extended): `get_study` returns `conclusions` and `get_claim` without `blind` returns
  the verdict for a viewer reviewing the study blind; `list_studies` items carry `question` and `seen`.
- `tests/test_studies.py` (extended): the shared study and claims endpoints carry `seen: true`, `veiled:
  false`, `conclusions`.
- `tests/test_jobs.py::test_migration_matches_models` passes with `0031`.

### 9.3 Vitest

- `lib/claims.test.ts`: `claimOutcome` for holds true, false, null and no recount; `outcomeGroups` order
  (fails, none, holds), disagreements first inside a group, then index; `rowNote` for a rate, a comparison, an
  existence claim and a no-recount reason; `kindLine` for every kind, with and without target, fields and
  rounds.
- `lib/studies.test.ts` (or `misc.test.ts`): `launchState` for each status, all-rejected variants and a warned
  variant; `STUDY_TABS` order and `shown` (Write-up by `has_writeup` and `reports`, Transcript not on share
  links).
- `lib/review.test.ts`: `firstPass` is `seededOrder` with set-aside claims last and `?claim=` first; set aside
  one then answer the rest (the pass ends, `s` = 1); set aside every claim (the pass ends at once after the
  last, `a` = 0); a second pass holds only the set-aside claims and setting one aside there puts it on the new
  list; marks for answered, current and queued; `marksShown` at 18 and 19 on phones, 24 and 25 wide; `Claim i
  of N` with prior answers; the legend for probe, outcome, differing `count_as` and no-value runs; dot labels
  with the run name; `markedPieces` on spans at the start, the end, two spans, and spans past the string's end
  (clamped).
- `mock/server.test.ts`: §6.4; `mock/reports.test.ts`, `threads.test.ts`, `shared.test.ts`: shown by default,
  veiled under `resetStudyMock({ blind: true })`.
- `lib/blind.test.ts`: `canReviewBlind`; `startBlindReview` starts before it opens and opens nothing when the
  start fails; the palette's `Review blind` runs the start; `plainClick`. `lib/home.test.ts`: Home's doors for
  `none`, `open` and `closed` and with every claim answered. `components/Veil.test.ts`: the link reads
  `Continue blind review`. `pages/study/ClaimCard.test.ts`: the Claims tab grouped with nothing answered, the
  veil while open, grouped again once closed. `lib/runAside.test.ts`: the study door while blind review may
  still be done, the findings veiled only while it is open.
- `lib/styles.test.ts`: passes with the new tokens, `AUTHOR_FILES` and the one inline style.
- `components/ui/kit.test.ts`: `lock` is in `ICON_NAMES`.

### 9.4 Browser checks

- `browser_check.cjs` `studyFlow` (rewritten as §6.1), at 1280 and 390 in both themes. Each configuration
  uses fresh users, so no configuration inherits another's reveal:
  - the admin arrives from the run's crumb (`.claim-row` loads), then the veil part runs in a new context as
    `dev-login?login=veil-${name}&role=viewer`: the study shows grouped (`.claims-group-title`, no
    `.study-veil`); the header's `Review blind` opens blind review (which starts it); back on the study the
    Claims tab shows `.study-veil` and `.claim-row`s and no
    verdict word (`holds on recount`, `doesn't hold`, `checked`, `contradicted`) in `main`; no
    `.study-aside` Ask entry; `Show the verdicts` → groups, first title `Doesn't hold on recount`, one
    `.claim-card`; opening claim 5 shows the `unresolved` badge; the accuracy section matches the API; the
    Brief tab shows `interpretation, unchecked`. Before that press, as the same viewer: the side panel shows
    `.study-veil` in its Threads tab; the audit run's Files tab lists `study/claims.json` and its read is 409;
  - as `reviewer-${name}` (a new context, as today): blind review shows `.review-claim` and `.evidence-dot`s
    for a count claim and no verdict (opened directly, the page starts blind review itself: `POST …/blind` is
    allowed); every `/api/` request the page and the frame make is one of §7.2
    (recorded with `page.on("request")`, other paths ignored); `3` fills a mark and moves focus to the next
    `h1`; `e` sets a claim aside (words change, `.review-progress` does not); a dot opens the frame with
    `[id^=msg-]` and no `.comment`, `.tag-chip` or `.msg-hl`; `Back to the claim` returns to it; answering the
    rest ends the pass with `.review-results` and its `h1` focused; at 390 the answer buttons are in the sticky
    footer;
  - as the admin: `?tab=timeline` lands on `?tab=search`; the runs list group on `/p/${project}/runs`; the
    Transcript tab links two `run_experiment` calls;
  - no page scrolls sideways.
- The stack page list (`browser_check.cjs:659-665`): `study` waits for `.claim-row`; `study-timeline` uses
  `?tab=search`; the others unchanged.
- `contrast.cjs`: §6.3. `reports.cjs`, `panel.cjs`, `palette.cjs` and `shell.cjs` reach the veiled states
  with `?mock_blind=1` on the mock and, on a stack, by starting blind review through the page (the header's
  `Review blind`, or opening the review page); the shown states are the default. `palette.cjs` also chooses the
  study's `Review blind` and lands in blind review.
- Spec 19's motion check covers `study-review` (the cross-fade and mark fill are instant under reduce).

## 10. Work packages

Package 00-schema (shared by specs 14 to 17) writes `src/cosmos/models.py` and the migration `0031_study_reveals`
from "Schema (built by package 00-schema)"; no package below edits `models.py` or adds a migration. A package
owns the files it creates or is the main editor of; two packages that can run at the same time never own the
same file. Files that many specs change (`web/src/api.ts`, `web/src/mock/server.ts`, `web/src/App.tsx`,
`web/src/styles/tokens.css`, `web/src/lib/keys.ts`, `web/src/lib/styles.test.ts`, `src/cosmos/api/app.py` and
the others named "hunks") are not owned here: each package names the lines it adds there, and the build plan
orders those hunks. No package of this spec edits `web/src/styles/index.css`: spec 14's 14-B scaffold adds the
`pages/review.css` import, and the veil's rules go in the existing `pages/study.css`.

**Check scripts and contract docs.** Only 17-F edits `scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`,
`scripts/smoke_stack.py`, `docs/SPEC.md`, `CHANGELOG.md`, `docs/ui.md`, `docs/verification.md` and
`docs/specs/README.md` for this spec. It runs in the one order RULINGS gives for those files: 19-D, 14-F, 18-J,
15-L, 16-K, 17-F, 19-E (17-F after 16-K, before 19-E). Each page package runs the existing checks it can and
names, in its "Verified by" cell, the ones it knowingly breaks until 17-F lands.

| Id | Title | Layer | Owns | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 17-Q | `cosmos.quotes` (written by 17-B's author, ahead of 17-B) | backend | new `src/cosmos/quotes.py`, `tests/test_quotes.py` | none | none | `uv run pytest tests/test_quotes.py`; ruff. Breaks nothing | S |
| 17-A | Seen rule, reveals and study fields | backend | `src/cosmos/studies.py` (`REVEAL_VIA`, `has_seen`, `veiled_idx`, `record_reveal`, `veiled_file`, `question`, the `has_writeup` and `reports` stubs that 16-D then replaces, `judge_audits`); `src/cosmos/api/studies.py` (the `veil` keyword, `POST …/reveal`, list and detail fields, `blind` decided on `POST …/reviews`, accuracy until seen); new `tests/test_study_seen.py` | `src/cosmos/claims.py`: `claim_json` (`veiled`, `recount.reason`, never `runs`); `src/cosmos/api/shared.py`: study reads (`seen: true`, `veiled: false`); `src/cosmos/api/home.py`: `HomeStudy.seen` (replaces 14-A's one line); `src/cosmos/mcp/tools.py`: the study tools' new fields; `tests/test_studies.py`, `tests/test_mcp.py`: cases | 00-schema; 14-A (`api/studies.py`, `api/home.py`, `mcp/tools.py` first); 16-L (`studies.py`, `claims.py` first) | `uv run pytest tests/test_study_seen.py tests/test_studies.py tests/test_mcp.py tests/test_jobs.py`; ruff. Knowingly breaks until 17-F: `smoke_stack.py` `check_claims` and `check_studies` (a fresh viewer's claims are veiled) and `browser_check.cjs` `studyFlow`'s verdict checks | M |
| 17-B | Evidence, review and frame endpoints | backend | new `src/cosmos/api/study_review.py`, `tests/test_study_review.py`; `src/cosmos/claims.py` (`count`, `recount`, `_resolve_post`; after 17-A's hunk); `tests/test_claims.py` | `src/cosmos/api/app.py`: one `ROUTERS` line (`study_review`) | 17-A; 17-Q; 16-L | `uv run pytest tests/test_study_review.py tests/test_claims.py`; ruff. Breaks nothing | L |
| 17-H | Veil on the audit run's files | backend | new `tests/test_study_files_veil.py` | `src/cosmos/api/runs.py`: `files[].veiled` in `run_detail`, and `run_file`'s 409 extended from 16-C's kinds to every path `studies.veiled_file` names (one check, one shape) | 17-A; 16-B and 16-C (they edit `api/runs.py` first) | `uv run pytest tests/test_study_files_veil.py tests/test_read_api.py`; ruff. Breaks nothing known | S |
| 17-E | Web contract: types, mock, `Veil`, claim parts, tokens | web | new `web/src/components/Veil.tsx`, `web/src/pages/study/ClaimParts.tsx`; `web/src/mock/studies.ts`; `web/src/lib/claims.ts` and `claims.test.ts`; `web/src/lib/studies.ts` (`launchState`, `STUDY_TABS`) and its test | `web/src/api.ts`: the study section (§5.2); `web/src/mock/server.ts`: study routes, reveal, review, frame reads, `files[].veiled` and the 409; `web/src/mock/server.test.ts`: §6.4 cases; `web/src/mock/home.ts`: `HomeStudy.seen`; `web/src/pages/StudyReviewPage.tsx`: its one import line, now from `./study/ClaimParts`; `web/src/styles/pages/study.css`: the `.study-veil` block (before 17-C); `web/src/styles/tokens.css`: `--side-a`, `--side-b` in the three theme blocks (after 19-A and 14-B); `web/src/components/ui/Icon.tsx`, `kit.test.ts`, `web/src/pages/DevKitPage.tsx`: the `lock` icon (after 19-B and 14-K) | 14-B; 14-K (`Icon.tsx`); 19-A (`tokens.css`); 19-B (`kit.test.ts`, `DevKitPage.tsx`) | `npm run lint`, `npm run test`, `npm run build:mock`. Breaks nothing | M |
| 17-C | Study page and Claims tab | web | `web/src/pages/StudyPage.tsx`; `web/src/pages/study/Claims.tsx`; new `web/src/pages/study/ClaimCard.tsx`, `StudyAside.tsx`, `BudgetBar.tsx`; `web/src/styles/pages/study.css` (after 17-E's block) | `web/src/lib/styles.test.ts`: `INLINE_ALLOWED["pages/study/BudgetBar.tsx"] = 1`, `pages/study.css` in `AUTHOR_FILES` | 17-E; 14-B (shell, crumbs); 14-K (`PageHeader`); 14-C (`usePaletteActions`, `usePageOverflowActions`); 14-D (`usePanel` with `hold` and `defaultOpen`, `openPanel`); 19-B (`useArrival`, `EmptyState` drawings). Built with fallbacks for 15-A (brief as plain text), 15-G (no `Comment on this claim`) and 16-G (`StudyWriteup`; the Write-up tab hidden) | `npm run lint`, `npm run test`, `npm run build:mock`; in `npm run dev:mock`, `/studies/st4dy7ab` (with and without `?mock_seen=1`) and its Search and Brief tabs at 1280 and 390, both themes, keyboard only. Knowingly breaks until 17-F: `browser_check.cjs` `studyFlow` (`.study-claims-main .panel-title`, `.claim-row details[open]`) | L |
| 17-D | Blind review, run frame and results | web | `web/src/pages/StudyReviewPage.tsx`; new `web/src/pages/StudyReviewFramePage.tsx`, `web/src/pages/study/Evidence.tsx`, `ReviewHeader.tsx`, `ReviewResults.tsx`, `web/src/lib/review.ts`, `web/src/lib/review.test.ts`; `web/src/styles/pages/review.css` (created empty by 14-B) | `web/src/App.tsx`: the frame route row; `web/src/lib/keys.ts`: the `Blind review` rows (`1, 2, 3`: answer the claim; `e`: set the claim aside), after 14-C; `web/src/lib/styles.test.ts`: `pages/review.css` in `AUTHOR_FILES` | 17-E; 14-B (review layout, the `review.css` scaffold); 14-C (the palette's review state, `keys.ts`); 19-B. Uses today's `TranscriptTab` blind mode until 18-E restyles it | `npm run lint`, `npm run test`, `npm run build:mock`; in `npm run dev:mock`, `/studies/st4dy7ab/review` with `?claim=7`, `?claim=5`, `?mock_answered=all` and `?mock_claims=24`, and `/studies/st4dy7ab/review/samples/101?claim=5`. Knowingly breaks until 17-F: `browser_check.cjs` `studyFlow`'s review steps (`.review-reveal`, `claim 2 of`) and `contrast.cjs` `OPENED` `study-review-answered` | L |
| 17-G | Judge audit pages | web | `web/src/pages/JudgeAuditPage.tsx`; `web/src/styles/pages/judge-audit.css` | none | 14-B (review layout, `runsPath`); 19-B (`EmptyState` drawing, `ItemNotFound`) | `npm run lint`; contrast `judge-audit-item`; the existing `judgeAuditFlow`. Breaks nothing known | S |
| 17-F | Checks and contract docs | checks-docs | none (every file is shared) | `scripts/browser_check.cjs`: `studyFlow` and the stack page list (§6.1, §9.4); `scripts/browser_checks/contrast.cjs`: `MOCK_PAGES`, `PAGES`, `OPENED`, `OWNED` (§6.3); `scripts/smoke_stack.py`: `check_studies`, `check_claims` (§6.5); `docs/SPEC.md`: the sections of §6.6; `docs/ui.md`: `--side-a` and `--side-b` in the alias table; `docs/verification.md`: Known gaps; `docs/specs/README.md`: the row `0031_study_reveals \| 17`; `CHANGELOG.md`: the entry with its deploy notes | 17-A, 17-B, 17-C, 17-D, 17-E, 17-G, 17-H; 19-D, 14-F, 18-J, 15-L, 16-K (the ruled order of the check scripts and contract docs; 19-E after) | `smoke_stack.py` against a stack, then `browser_check.cjs`, then `contrast.cjs`, one at a time | M |

Order: 17-Q and 17-E start first (17-E once its shared files are free); 17-A after 00-schema, 14-A and 16-L;
17-B and 17-H after 17-A (in parallel: they share no file); 17-C, 17-D and 17-G in parallel after 17-E (they
own different files; their `styles.test.ts` lines are separate hunks); 17-F last, in the checks order above.
Spec 16 builds on 17-Q and 17-B (`reports/checks.py` imports `cosmos.quotes`), 17-A (`has_seen`; 16-D then
replaces the `has_writeup` and `reports` stubs in `studies.py` with one hunk) and 17-E (`Veil`, `--side-a`,
`--side-b`, `ClaimMark`). Spec 15's 15-B builds on 17-A's `has_seen` and `veiled_idx`. Spec 18 builds on 17-A
(`seen` on the studies list, `files[].veiled` after 17-H) and 17-E (`Veil` for the Findings block).

## Acceptance

- A fresh member sees the veil on the Claims tab, the Write-up tab, the Brief's conclusions and in the held
  side panel, no verdict word in any study response, `null` accuracy, the audit run's result files listed by
  name only (409 on read), and no Ask on the page, until they press a Show button or answer every claim; then
  the groups, the open claim, the write-up and the aside appear.
- Answering every claim writes the reveal (`via: "answered"`), a Show button writes it (`via: "chose"`), and a
  refresh that adds claims does not veil the study again.
- A `blind: true` answer is stored blind only before the member has seen the study and only for a first answer.
- MCP and share links return verdicts and conclusions as before.
- `HomeStudy.seen` follows the reveal, so Home's one primary door is `Review them blind` before and `See the
  claims` after; every veiled read answers 409 `{detail: "shown after you see the study", reason: "veiled"}`.
- Blind review shows one claim at a time with evidence by kind (`runs`, `quote`, `citations`), no verdict,
  passes with set-aside claims, and the results at the end of each pass; its payload passes the key walk and
  has no `/runs/` or `/samples/` url.
- The run frame opens experiment samples only; the audit sample is 404.
- Quote marks come from the server, are correct for `ß`, typographic quotes, UTF-16 offsets and a quote past
  character 4,000.
- The pages pass `styles.test.ts`, `contrast.cjs` (every new label, both themes, 1280 and 390) and
  `browser_check.cjs` `studyFlow` in all four configurations; nothing scrolls sideways at 390 with 24 claims.
- SPEC.md, `web/src/api.ts`, the mock and `smoke_stack.py` move with the contract.

## Deploy notes

- Migration `0031_study_reveals` (runs at start, as every migration; written by package 00-schema), which
  adds `study_reveals` and `study_blinds` (RULINGS sixth round). No backfill: no member has started blind
  review, so every study's conclusions show to every member until they start it.
- Reindex the audit run of each existing study (`cosmos reindex --run <audit run slug>`; a whole `cosmos
  reindex` also works): the parse ends with `refresh_claims` (`src/cosmos/worker.py:192`), which stores the
  per-run lists and the quote checks. Until then those claims show the `citations` shape in blind review and
  no quote checks on the Claims tab. No other step, no new variable.

## 11. Decisions made

1. **No reveal between claims; results at the end of a pass.** Seeing the auditor's verdict on one claim
   anchors the next answer; the brief's motion list moves straight from one claim to the next and fades in the
   results after the last.
2. **Group by recount outcome, disagreements first inside each group.** The brief asks for grouping by recount
   outcome; keeping disagreements first inside each group keeps spec 12's "disagreements first".
3. **The server veils the verdict-bearing study responses and decides `blind`.** A response without verdicts
   cannot leak them, and the reviewer numbers depend on what the server knows (§4.1).
4. **Claims stays the default tab.** Claims are the hypotheses the owner wants in the first five seconds, and
   the blind path starts there; the write-up is one tab (or Home's door) away, shown, and behind the veil only while reviewing blind.
5. **Counts print at the end of each dot row.** They are the same evidence as the dots, and nobody should have
   to count 20 circles.
6. **cosmos does not parse numbers out of the auditor's reasons.** Comparison claims carry no structured counts
   of the auditor's own in `claims.json`; `The auditor` cell shows the verdict and the reasons as written. A
   structured field (for example `fields.counts`) is a request for the ma-auto-evals export, read when present.
7. **Reveal has no confirmation dialog.** The consequence is printed under the button; one fewer control.
8. **No glow on launch dots, step dots, cards or buttons; no shadow on the open claim.** The brief allows glow
   only on the brand star, the selected star and the focus ring. The current progress mark is the selected
   star (static `--glow-star`).
9. **The step row of the Study board is not built.** The brief fixes the tab order; its counts moved into the
   meta line and tab counts.
10. **Brief, Search, Ledger and Transcript are not veiled.** They are the raw record: what the auditor was
    asked, did and spent. The conclusions and `review.json` shown on the Brief tab are conclusions, so the
    Brief tab keeps the brief open and veils those two sections.
11. **MCP and share links are never veiled.** Agents reading verdicts do not measure people; a member asking an
    agent has chosen to read; a share link is a read-only view by design.
12. **Blind review never opens the auditor's transcript.** Its `request_review` call and result carry draft
    claims and the checker's verdict counts before `end_audit`, so no cut point is safe; call and cell
    citations are text there, and the study page's Transcript tab has them.
13. **One veil rule everywhere (`redesign/RULINGS.md`).** Before a member has seen a study's conclusions, cosmos does
    not show them; one press shows them and is recorded. Veiled: claim outcomes, accuracy, the conclusions,
    the Write-up tab and write-up page, the audit runs' report views and result files, pages on the study, the
    audit run page's Findings block, the study's threads and asks, and the facts on any shelf that give results
    away. Open: the Brief tab's brief, the Search, Ledger and Transcript tabs, the rest of the audit run's page
    and its file names, experiment runs and their samples. Home keeps both doors, one primary at a time; the
    second lands on the veil. `blind` is defined by what the server can know (§4.1, §7.2).
14. **No dot rows in the open claim card.** The recount's counts link to their Results cell (one step away);
    the card stays light, and the dots belong to the moment of judging.
15. **Set-aside claims wait for a second pass.** A pass ends when every claim in it is answered or set aside;
    otherwise `e` would loop for ever and the results would never come.
16. **One quote rule, in `cosmos.quotes`, with ellipsis handling, a minimum length and "another author" for
    earlier posts.** The write-up's margin notes and blind review must agree on the same post, and the server
    computes the marks so the page does no matching of its own. 17-Q creates the module once; spec 16 imports
    it.
17. **Reveals carry `via`, an open set.** A later feature (opening a live audit) records a reveal for its own
    reason with `record_reveal`, without a migration; the seen rule treats every cause alike.
18. **The study's question comes from the brief only.** The write-up is veiled, and its title can state a
    conclusion; the `h1` must not change when the veil lifts.
19. **`Veil` is one component in `components/`, with its label passed in.** The study page, the side panel's
    `hold`, the Write-up tab, spec 16's report views and pages and spec 18's Findings block show the same box, so a
    reveal reads the same everywhere. Its rules live in `pages/study.css`, so no stylesheet is added.
20. **Conclusions show by default; the veil holds only during blind review (2026-11-13, the owner's choice on
    the pull request's open question; RULINGS sixth round).** A study's conclusions show at once and blind
    review is a choice per study, as before the redesign. A member reviews a study blind from `POST …/blind`
    until they have answered every claim or pressed a reveal (`study_blinds`, added to migration `0031`);
    nothing is hidden from a member who never started, and `blind` (`none`, `open`, `closed`) is sent beside
    `seen`. This replaces decision 13's "before a member has seen a study's conclusions, cosmos does not show
    them" and decision 4's "behind the veil until seen": the veil, its one component, its one server rule, its
    409 and every place that asks it stay, for a member reviewing blind. Deploy: the migration only.

### Open questions

None. The reach of the veil, Home's doors and the sidebar's Studies entry are settled in `redesign/RULINGS.md`.
