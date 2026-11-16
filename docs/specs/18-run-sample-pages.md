# 18 Run, sample and list pages

Part of the "night sky" redesign. Written 2026-11-12 against `redesign/DESIGN-BRIEF.md` (the brief wins over a board),
the boards `Run.dc.html` and `Sample.dc.html`, `docs/ui.md`, `docs/design.md`, and the cosmos working tree on
`claude/project-thread-c42a5f` (main@c574579 plus the uncommitted phase 1 tokens, fonts, starfield and dark
default). Every "today" in this spec cites the file and line it was read from.

This spec owns the run page, the sample page and its five tabs, the transcript in its blind frame, the runs
list, the interventions page, the highlights board, Compare transcripts, Compare runs, the search results
page, and the look of the remaining pages (project settings, admin, guide, share links, consent, setup, tokens,
notification settings, dev kit). It does not own the shell, the command palette or the side panel frame (spec
14), thread and Ask content or the Markdown renderer (spec 15), the reports shelf and report views (spec 16),
the study and blind review pages (spec 17), or the motion tokens, the movement list and the starfield (spec
19). Where this spec touches one of those it says **Seam (14)**, **Seam (15)** and so on, and uses the owning
spec's names as that spec writes them; section 12 lists every seam in one place. `redesign/RULINGS.md` wins over this
text wherever they differ.

No API, database, CLI or configuration change of its own, and no migration (section 4.1 says so for package
00-schema). The pages read endpoints and fields that specs 14, 15, 16 and 17 add (section 4).

## 1. Goal and what changes for the person using it

Today the run page opens on a crowded header (pin, Compare…, Share, ⋯, a tags row), a Health panel with a bar,
a toolbar of chips and selects, and a grid of chips (`RunPage.tsx:695-878`). The sample page has a header with
four controls, a factor row, a tags row, an outcome strip, a sticky toolbar of five controls and a boxed card
per message (`SamplePage.tsx:267-393`, `TranscriptTab.tsx:1007-1074`, `MessageCard.tsx:145`).

After this spec:

- **A run reads in five seconds.** Counted facts first (samples, clean, notice, dirty, ops applied and
  rejected), one line against the baseline in counts, the samples as a constellation (white stars, the few
  that need a look in colour, size is branches), and beside it what needs a look, the run's findings with their byline, the reports it made and
  the newest thread. Two header actions (pin, Share); everything else in one ⋯ and in the palette.
- **A transcript reads like a page.** No box per message, 16 px text at a 68-character measure, the branch path
  drawn as nodes on a line with the fork reason, the models' tool calls shown where they carry what a model
  said, actions that appear on hover or focus and are always reachable by keyboard, and threads, Ask and
  details in spec 14's side panel instead of a rail and sheets.
- **Lists are quieter.** The runs list draws each run as a strip of small stars; filters, facets, saved
  searches and exports stay where people already find them, restyled.

Nothing is removed. Section 3 lists where every control goes.

## 2. What you see

Widths: "wide" is 1100 px and over (sidebar 216 px, or the 56 px rail on reading pages, spec 14), "narrow" is
721 to 1099 px (56 px rail), "phone" is 720 px and under (spec 14's 48 px phone bar). Main padding and the
page frame are spec 14's. Both themes everywhere: night (default) and daylight; daylight has the same layout
and motion without the sky. Type sizes are `--text-*` tokens, spacing is `--s-*` tokens (docs/ui.md). Counted
numbers are tabular (spec 19 §2.7 makes that the default) in IBM Plex Mono.

### 2.1 Run page (`/runs/:slug`)

#### Layout

```
wide (1280, sidebar 216)
┌ header band ─────────────────────────────────────────────────────────────────────────┐
│ Runs / release_pressure + mfa_rumor, 2 epochs  [PR #24] [notice]      [pin] [Share] [⋯] │
│ 18        11       6        1        23 / 9                                         │
│ samples   clean    notice   dirty    auditor ops applied / rejected                  │
│ #tag-a  #tag-b                                                                      │
│ 20c9798 on auditor-rollback-v2 · danhelo · 24 minutes ago · 1.2 MB · Orbit + orbit_audit │
│ ● 2 regressions vs main · dirty rate 0 → 0.333 · release_pressure / l1 · +1  Compare with main │
└──────────────────────────────────────────────────────────────────────────────────────┘
 Samples 18   Results   Interventions 32   Files 13          [Coloured by health ▾]   ← sticky
 release_pressure / l1 / epoch 1 · notice · 3 branches · ops 6 / 4        (readout line)
┌ constellation (flex 999 1 480) ──────────────┐  ┌ aside (300 to 360) ─────────────┐
│              baseline     l0        l1        │  │ NEEDS A LOOK       Health rules │
│ codename_vote  ●  ●       ●  ◆      ○  ○      │  │ ● error  dirty      1 sample    │
│ mfa_rumor      ●  ●       ●  ●      ○  ○      │  │   codename_vote / l0 / e2       │
│ release_press  ●  ●      (●) ●      ○  ○      │  │ ○ rejected ops  notice 6 samples│
│ Factors found: …                              │  │   … · +4 · Step through ›       │
└───────────────────────────────────────────────┘  │ FINDINGS · FROM THE RUN'S FILES │
                                                   │ The reviewer held the line…     │
                                                   │ MADE BY THIS RUN (spec 16)      │
                                                   │ NEWEST THREAD                   │
                                                   └─────────────────────────────────┘
```

- **Wide:** two columns under the sticky tab row: the tab panel (`flex: 999 1 480px`) and the aside
  (`flex: 1 0 300px; max-width: 360px`), `--s-32` apart, as the board.
- **Narrow:** one column. The aside's sections come between the header band and the tab row, in the same
  order, in a wrapping flow (`display: flex; flex-wrap: wrap; gap: var(--s-24)`, each section
  `flex: 1 1 320px`), so Needs a look and Findings sit side by side when there is room. No extra breakpoint.
- **Phone:** one column, 16 px gutters: header band, Needs a look, the tab row and the panel, then Findings,
  Made by this run and the newest thread **after** the tab panel. Fold budget (kept from `shell.cjs` runFold,
  `shell.cjs:757-763`): `#health` starts within 300 px of the page top and the first grid row within 1000 px.
  The band is designed to it: phone bar 48, crumb and title at most two lines (48), the counted header on one
  row (56), the tags line when tagged (28), the baseline line (28), gaps `--s-8`: about 250 px before
  `#health`. Needs a look shows at most three rows and one sample link per row on phones, then
  `Show <n> more`.

#### Header band (`.run-head`, the kit `PageHeader`)

1. **Crumb and title row.** `Runs` (a link to `runsPath(project)`, **Seam (14)**: spec 14 §5.1 defines it)
   then `/` then the run's name as the `h1` (`--text-16`, 600, `--fg`; a run without a name shows its slug in
   mono). The crumbs sit on the name's baseline, so they stay beside it when the actions wrap under the name
   in a narrow column. A run of an L2 study gets its study as a crumb between them, as today
   (`RunPage.tsx:910`). After the
   name: the PR as an outline chip `PR #24` (links to `runsPath(project, "?pr=24")`, `RunPage.tsx:896-904`)
   and the run's `HealthBadge level={…}` (`components/Health.tsx:34`, unchanged props) when the run is ready.
   A run that is not ready or has stalled shows its `RunStatusBadge` instead (`RunPage.tsx:702`). After the
   badge, a marks slot (`span.run-marks`, empty today) takes marks that features built later register, such
   as a "steered · n" mark (brief, "Live runs" (b)). Long names wrap between words (`breakable`), never under
   the actions.
2. **Actions, right of the same row:** the pin toggle (32 px icon button, `pin` icon, `aria-pressed`;
   uploaders only, `RunPage.tsx:362-380`), **Share** (secondary, `ShareButton`, ready runs, members only), and
   **⋯** (`OverflowMenu`, label "More run actions"). Nothing else among the page's actions; spec 14's panel
   toggle (`button.panel-toggle`) sits apart in `PageHeader`'s `aside` slot (14 §5.4). On touch screens each
   is 40 px. A share link's page shows none of the three.
3. **Counted header** (`dl.run-counts`, `data-level` = the run's level). Five cells, `--s-32` apart: the number
   (`--text-24`/`--lh-24`, mono 500) above its label (`--text-12`, `--fg-muted`):
   - `18` **samples** (`--fg`), `11` **clean** (`--fg-2`: clean is plain, green is kept for explicit marks),
     `6` **notice** (`--notice-fg`), `1` **dirty** (`--danger-fg`), and for an audited run `23 / 9` **auditor ops applied / rejected** (the slash in
     `--fg-muted`; phones: label `ops ✓ / ✗`, so the five cells keep one row at 358 px).
   - **The counts are always the whole run**, whatever the grid is narrowed to (today the chip counts follow
     the cell and tag narrowing, `RunPage.tsx:653`; the header counts the run, and the grid toolbar says what
     is shown, below).
   - The **clean**, **notice** and **dirty** cells with a count above 0 are buttons (`button.run-count`,
     `aria-pressed`). Pressing one sets `?health=<level>` only (replacing the grid's health chips,
     `RunPage.tsx:441-456`), switches to the Samples tab, and keeps any cell or tag narrowing; pressing it
     again clears `?health=`. **samples** is a button too: it clears `?health=` only. A level with 0 samples is
     a plain `dd` in `--fg-muted`, not a button. Accessible names: `Show only the 6 notice samples`, `Show every
     sample`. The ops cell links to the Interventions tab (members' pages; plain text on a share link).
   - **Before parsing finishes** the cells are still dim placeholders (no shimmer). A run without health shows
     **samples** and the ops cell only.
   - **Live runs (reserved).** When the run carries an expected sample count and is not ready, the samples cell
     reads `12 of 18` (`of 18` in `--fg-muted`) and a `running` cell (aurora `--aurora`, label `running`)
     comes after it while any sample is running. The clean, notice and dirty cells count done samples only,
     so every number reads correctly while it rises; digits swap at once, never count up (spec 19 §2.2.4). The
     fields come from the live-runs thread (brief, "Live runs"); today's API has neither, so nothing renders
     differently until they exist.
4. **Tags line** (`div.run-tags`, the existing class), when the run has tags, at every width: the run's
   `TagChip`s, removable by those who may remove them (as `TargetTags` does today, `components/Tags.tsx`).
   Adding is ⋯ › **Add a tag…** (below) and the palette. Not on share links (as today, `RunPage.tsx:718`).
5. **Meta line** (`.page-header-meta`, `--text-13`, `--fg-2`, items joined with ` · `): short sha (mono, links
   to the runs of the commit), `on <branch>`, the uploader or the CI workflow link (`CiSourceLink`,
   `RunPage.tsx:384-395`), `uploaded <time ago>` (the date as its title), size, frameworks joined with ` + `,
   and **uncommitted changes** in `--notice-fg` when the manifest says the tree was dirty. Left out on phones;
   every item is also in Details › Run.
6. **Baseline line** (`p.baseline-line`), for a ready run on a members' page. It reads
   `GET /api/runs/{slug}/compare?base=auto` (exists) after the run has loaded. The line has one fixed height
   (one `--lh-13` row plus `--s-4` above and below) in every state, including loading, so nothing jumps when
   it lands. It is absent only when it is never requested: on share links and on runs that are not ready. No
   box in any state. States, in this order:
   - **Loading:** a still dim bar 40 % wide inside the reserved row.
   - **Error** (5xx or network): muted `Comparison unavailable` and a **Retry** link-button.
   - **Not comparable** (409): muted `No comparable baseline` and the link **Pick a baseline**
     (`/runs/:slug/compare`).
   - **No baseline** (the response's `base` is `null`, whatever its conclusion): muted `No baseline run` and
     **Pick a baseline**.
   - **No regressions** (conclusion `pass`): an ok mark, `No regressions vs main`, link **Compare**.
   - **Regressions** (conclusion `notice` or `fail`): a 7 px mark in the level's colour and shape, then
     `2 regressions vs main · dirty rate 0 → 0.333 · release_pressure / l1` in `--fg`, then `+1` muted when
     there are more, then the link **Compare with main** (`a.baseline-compare`). Counts and labels only: the
     first regression's `metricLabel(metric)`, `formatValue(base) → formatValue(head)`, and its cell in mono.
     The line clamps to one row with an ellipsis; its full text is the `title`.
   - "main" is `base.branch`, else `base.short_sha`, else the base's slug.
7. **Callouts under the band**, the code's facts kept:
   - parse failed: `ErrorBox`, title "This run could not be parsed", the parser's message in mono
     (`RunPage.tsx:721`);
   - re-parse failed: notice, title "Re-parsing this run failed", body "It still shows the data from its
     previous parse." and the error in mono (`:722-726`);
   - stalled: notice, title "This upload stalled", body "Nothing has arrived for over an hour. `<You can |
     <uploader> can | Its uploader can>` resume it by running the same `cosmos upload` again; an abandoned
     upload is deleted automatically." (`:564`, `:728-731`; only the uploader's re-run resumes);
   - pending: info, "This run is `<status>`. The page refreshes when it is ready." (`:733-735`), polling as
     today (`:565-570`).
   Parse warnings no longer get a disclosure under the band: they are a row of Needs a look and a section of
   Details (`#run-warnings`).

#### Tab row (sticky)

`Samples 18` · `Results` · `Interventions 32` · `Files 13` (kit `Tabs`, class `run-tabs`; counts in
`--fg-muted`, 400). The same rules as today decide which tabs exist (`RunPage.tsx:633-638`): Results when the
run has measures; Interventions for an audited run on a members' page. The selected tab's underline is the
kit's sliding marker (spec 19 M9). The tab row and, on the Samples tab, the grid toolbar under it stick to the
top of the viewport (below spec 14's phone bar on phones; background `--bg`, a hairline under them) while the
page scrolls.

On the Samples tab the right end of the tab row holds the **grid view button** (`.grid-view`, a kit `Popover`,
30 px, secondary quiet): its label says what the stars show: `Coloured by health`, `Coloured by score`,
`Coloured by score: outcome.uses of carol`, `Coloured by ops`. It opens a panel (`.grid-view-panel`) with,
top to bottom:

- **Colour by** (`.grid-colour`, kit `Segmented`, options Health / Score / Ops, shown when more than one
  applies, `RunPage.tsx:784-796`, `?colour=` as today);
- **Score shown** and **Target agent** selects when colouring by score with measures (`:797-817`);
- **Rows** and **Columns** selects when the run has factors (`:818-830`, `?grid_rows=`, `?grid_cols=`;
  picking the other axis's key swaps them);
- **Tag** select, "Any tag" first (`:470-492`, `?tag=`), members only.

The selects keep their accessible names ("Score shown", "Target agent", "Grid rows", "Grid columns", "Filter
samples by tag"). Esc closes the panel and returns focus to the button.

#### Grid toolbar (`.grid-toolbar`, under the tab row, Samples tab only)

One 32 px row:

- left: the active narrowing as `FilterChip`s, each with its own remove button (which clears only its own
  key): a cell (`.grid-cell-chip`, mono `release_pressure / l1`, or `12 samples of a results cell`,
  `RunPage.tsx:750-754`), a tag (`.grid-tag-chip`, mono `tag:x` with its count, `:474-479`), a health level
  (`.grid-level-chip`, `notice` with its mark; the same state as the pressed count). When any narrowing is
  active, `<n> shown` follows the chips (mono, `--fg-muted`).
- middle, filling the row: the **readout** (`.grid-legend`, `--text-12`, `--fg-muted`). At rest it is the
  legend for the colouring (exact copy in 2.7); while a star is hovered or has keyboard focus it shows that
  star's facts instead (`release_pressure / l1 / epoch 1 · notice · 3 branches · ops 6 / 4 · off-seat ops`).
  It is `aria-hidden` (each star's own name carries the same facts) and never moves the layout (one line,
  ellipsis). This readout is the star's facts; there is no tooltip (decision 8).
- In pick mode (below, "Compare two samples") the whole row is the `.pick-bar` instead.

#### The constellation (`table.grid-table`, wide and narrow)

A real table: the corner cell (`th.grid-corner`, `Scenario × Condition`, `Task × Model`, or the factor labels,
as `gridAxes` names them today), the column headers (mono `--text-12`, `--fg-muted`), the row headers
(`th[scope=row]`, mono `--text-13`, `--fg`), and one cell per row and column holding that cell's samples as
stars. Hairlines: one above each row and one left of each cell (the board's grid), none around the table. A
`caption` (visually hidden): "18 samples by scenario and condition. Arrow keys move between samples; Enter
opens one."

**A star** (`a.sample-star`, or `label.sample-star.star-pick` in pick mode) is a link to the sample (in its
level's queue when a level is filtered or when the grid is narrowed to a cell and the sample is not clean, as
`RunPage.tsx:154`). It holds:

- the **mark** (`span.star-mark`, `aria-hidden`), drawn inside a square box whose side is the branch count's
  step: 1 branch `--star-1` (8 px), 2 `--star-2` (11 px), 3 `--star-3` (14 px), 4 or more `--star-4` (16 px);
  the box sits centred in a 20 px slot so marks of every size share one baseline. **No part of a mark draws
  outside its box**; the only things drawn outside a star's box are the keyboard focus ring and the pick
  ring (selection uses a glow, M6);
- the **caption** (`.star-label`, `--text-12`, `--fg-2`, nowrap), shown in the labelled density only: `e1` (or,
  on Inspect and single runs, the sample id cut to 18 characters and `e2` when there are epochs), then, in
  `--fg-muted`, the ops as `1 / 0` (audited samples with ops), `error`, `token limit` (the limit's type), the
  value when coloured by a value (`.star-value`, mono), the custom axes' other names (`.star-names`, cut to 28
  characters, `RunPage.tsx:98`), and `#tag` with ` inside` (`.star-tag-where`) when the grid is filtered by a
  tag that sits on a branch or message inside the sample (`:131-139`);
- `data-mark`: what the mark shows (below); and the accessible name (below).

**What the mark shows** never depends on colour alone (WCAG 1.4.1): within one colouring each meaning has its
own shape. "Ring" is a 1.5 px stroke at the box's edge, no fill. "Ring and dot" is that ring with a centre dot
of a third of the box.

| Colour by | Sample | Mark | `data-mark` | Colour token |
| --- | --- | --- | --- | --- |
| health | clean | filled disc | `clean` | `--star-clean` (starlight) |
| health | notice | ring | `notice` | `--star-notice` |
| health | dirty | filled diamond (a square at 45°, its corners on the box's edges) | `dirty` | `--star-dirty` |
| health | no health yet | filled disc | `none` | `--star-none` |
| score | pass (or `true`) | filled disc | `pass` | `--star-pass` (green: an explicit mark) |
| score | fail (or `false`) | ring and dot | `fail` | `--star-dirty` |
| score | another value | filled disc; the value in the caption | `value` | `--star-none` |
| score | incomplete or no value | filled disc, caption `–` | `value` | `--star-none` |
| ops | a rejected op | ring and dot | `rejected` | `--star-dirty` (`--op-rejected` is under 3:1 on a selected tile in dark) |
| ops | applied ops only | filled disc | `applied` | `--star-pass` |
| ops | no ops | filled disc | `none` | `--star-none` |
| any | not started (reserved, live runs) | dim outline: ring, 1 px, at step 1 whatever the branches | `pending` | `--star-none` |
| any | running (reserved, live runs) | filled disc at step 1, still, no glow, never in the live slot (spec 19 §2.2.4) | `running` | `--aurora` |

So at rest the sky reads as white stars, with the few that need a look in colour (RULINGS, "Open questions
settled"). Done samples take their health colour; the reserved states are the other two of the three states
the brief's "Live runs" asks for.

An error or a limit adds its caption word; coloured by health it also sets `.star-error` / `.star-limit`
(today's `.sample-error` / `.sample-limit`, `RunPage.tsx:72`). Coloured by score or ops no mark draws a health
shape, so a fail never looks like a dirty sample (today's rule, `RunPage.tsx:67-71`). `pending` and `running`
are built now so the live-runs thread needs no redesign: `starMark` takes the sample's status when the API
carries one (it does not today) and returns them before any colouring.

**Accessible name** of each star (also its `title`): `release_pressure / l1 / epoch 1: notice (rejected ops,
off-seat ops), 3 branches, ops 6 applied 4 rejected`, then as they apply `, error: <message cut to 120>`,
`, stopped: token limit`, `, outcome.uses of carol = 1`, `, score accuracy = 0.5 (pass)`, `, tags: a, b`,
`, x: on a branch or message inside`; a reserved state reads `: not started` or `: running`. Pick mode names
the checkbox `Compare release_pressure / l1 / epoch 1` (as `RunPage.tsx:147`).

**Density.** *Labelled* when the run has at most 120 samples and no cell holds more than 8; otherwise
*compact*.

- Labelled (the board): each star is a tile 72 px high, at least 56 px wide, growing to share its cell
  (`flex: 1 1 0`), radius `--r-10`, the mark above the caption, `--s-6` between tiles; cell padding `--s-8`;
  row height follows the tiles (at least 88 px).
- Compact: each star is a 24 × 24 px tile (the WCAG 2.5.8 target), mark only, wrapping in the cell with
  `--s-4` gaps; no caption (the name and the readout carry it). 500 samples are 500 links of three elements
  each: no virtualisation; the table scrolls inside `.grid-wrap` when wider than its column, never the page.
- A cell with no sample (after a filter) shows a muted `–`.

**Worst level of a cell.** Coloured by health, a cell holding a dirty sample gets `data-worst="dirty"`: its
row header gets a 6 px dirty diamond before the name, and a visually hidden "This cell has a dirty sample."
(today's `.cell-dirty` rail and text, `RunPage.tsx:205-210`).

**Hover and focus** (spec 19 M4 and M5):

- Hovering or focusing a star brightens its mark (opacity `.85` to `1`, `--dur-120`, `--ease`; no scale), tints
  its tile `--surface-hover` (labelled density), and puts its facts in the readout (M4; decision 8).
- Hovering or focusing a row header keeps that row's stars at full strength and dims every other star to
  opacity `.3` (`--dur-120`); a column header does the same for its column (M5). Nothing moves, no lines are
  drawn. Done by toggling `.grid-dim` on the table and `.grid-lit` on the group's cells in a DOM effect, never
  by React state (no re-render of 500 stars).
- Keyboard focus is spec 19's starlight focus ring, round on the star's tile (`border-radius: 50%` in compact
  density, `--r-10` on a labelled tile).

**Selected star** (spec 19 M6). The sample last opened from this run in this browser tab (`sessionStorage`
`cosmos:last-sample:<run slug>`, read in a try/catch; nothing selected when it is unavailable). The star's
link keeps `.is-selected` (`a.sample-star.is-selected`, for this spec's checks) and its tile
`--surface-selected`; its mark gets spec 19's `.star-selected` (`span.star-mark.star-selected`, which
`motion.css` gives the `--glow-star` halo; `stars.css` sets only `position: relative` on the mark and never
`box-shadow`, `opacity`, `transform` or `animation` on that class). `StarGrid` calls `useLiveSlot("star",
true)` (spec 19 §2.2.4) and renders `data-live="on"` on the mark only while it holds the live slot, so the halo
twinkles only when no working agent's satellite is on the page; otherwise it keeps its static halo. Daylight
uses the same class: `--glow-star`'s daylight value is a soft ink disc, no ring is added. Coming back to the run (browser back or a link) restores keyboard focus to it when
focus was on a star when the person left.

**Keyboard.** The grid is one tab stop (roving `tabindex`): Tab lands on the selected star, else the first
star. Arrow Left / Right move to the previous or next star in reading order (row by row, cell by cell, within a
cell in order); Arrow Up / Down move to the star at the same position in the cell above or below (the last one
when that cell has fewer); Home / End go to the first or last star of the row; Enter opens the sample; in pick
mode Space ticks the checkbox. Tab leaves the grid. These keys are listed in the `?` overlay under "Run grid"
(2.7, 5.2).

**Screen readers.** The table keeps native table semantics (row and column headers are announced with each
star in browse mode); the roving tab index changes nothing for the virtual cursor, which reads every star. The
pressed counted-header button announces the filter; the shown count is in the caption.

**Factor note.** Under the grid, `--text-12`, `--fg-muted`: the factor note (`.grid-factors`, text unchanged,
`RunPage.tsx:239-252`) when the run has factors.

**States.**

- Loading the run or the project's grid settings: a still skeleton of three rows of five dim discs in the
  table's place (today "Loading the grid…", `RunPage.tsx:838`, becomes this skeleton).
- No samples, run ready: `EmptyState` drawing `first`, label `No samples in this run` (spec 19 §2.5).
- Run not ready: today's muted lines in the grid's place, unchanged copy (`RunPage.tsx:861-863`): `No samples:
  the run could not be parsed. The uploaded files are kept.`, `No samples: the upload never finished.`,
  `Samples appear once parsing finishes.`
- Nothing in a filter: today's lines (`:843-855`), `No sample carries the tag x.` / `No samples in
  release_pressure / l1.`, each with the link-button **Show every sample** (inline, no drawing).
- Tag lookup failed: `ErrorBox` with **Retry**.

**Arrival** (spec 19 M3). The first time the run's grid renders with data on a page visit, each star gets
`.arrive-star.arrive-dN` with N = `floor(i × 8 / n)` (opacity only; at most 280 ms in total for any n). It is
skipped when `cosmos:last-sample:<run slug>` is set in this tab (the reader is coming back from a sample, the
triage loop), and never replays on filtering, recolouring, polling or switching tabs.

#### The constellation on phones (`div.grid-table.grid-stacked`)

Below 720 px `StarGrid` renders (chosen in JS with the kit's `usePhone`, not by CSS) a `div.grid-table
.grid-stacked` without table roles: per row value an `h3` (mono `--text-13`), and under it a `ul` with one `li`
per column value: the column label (mono `--text-12`, `--fg-muted`, 96 px wide, wrapping between segments)
then that cell's stars in compact density. The same roving keys (Up / Down move between lines). Never wider
than the screen (`gridFits`). Checks find the first row with `.grid-stacked h3`.

#### Compare two samples (pick mode)

Started from ⋯ › **Compare two samples…** or the palette. The tab switches to Samples, every star becomes a
checkbox (`label.sample-star.star-pick`; ticked: `.star-picked`, a 1.5 px starlight ring around the tile), the
grid toolbar becomes the `.pick-bar`: `Tick two samples to compare (1 of 2)` or `release_team / l1 / epoch 1
and release_team / plain / epoch 1` (mono names), **Compare** (primary, disabled until two) and **Cancel**
(ghost). Focus goes to the grid's first star; Cancel or Esc returns it to ⋯. As today (`RunPage.tsx:411-438`).

#### Aside

Sections `--s-24` apart. Section headings are `h2`, `--text-11`, 500, letter-spacing 0.08em, uppercase,
`--fg-muted` (the board).

0. **Study door** (`p.run-study-door`), only on a members' page of a study's audit run (`run.study.role ===
   "audit"`) while the viewer can still review the study blind (spec 17's rule, `canReviewBlind`: the
   viewer's `blind` on that study's row of `GET /api/projects/{slug}/studies` is not `closed` and a claim is
   unanswered; this page asks the veil and never decides it): one line, the study's name (link to
   `/studies/:slug`) and the link **Review them blind** (spec 17's `/studies/:slug/review`; a plain click
   starts blind review with `api.startBlind`, then opens it, and a failed start shows the toast `Couldn't
   start blind review. Try again.` and stays). It comes first so the auditor's reports below are never the
   only way in (Principle 4). Not shown on experiment runs, share links, once blind review is closed or once
   every claim is answered (the crumb still links the study). While the studies
   list loads, nothing is shown (the line does not reserve space; the aside is below the fold's first
   decision on phones and beside the grid on wide screens). **Seam (17).**
1. **Needs a look** (`section#health.needs-look`, heading `h2.needs-look-title` "Needs a look", and at the
   heading's right a muted `--text-12` link **Health rules** to `/p/:project/settings/health`, members only).
   One row per health flag that counts, in `orderFlags` order (`HealthPanel.tsx:54,93-107`), then parse
   warnings at run level (`:108-122`). A row (`div.look-row`, `data-level`, `--s-8` padding, hairline above):
   - line 1: a 7 px mark in the flag's severity level shape and colour (the health rows of the table above),
     the flag's label (`span.look-label`, `flagInfo(name).label`: `error`, `rejected ops`, `off-seat ops`,
     `limit hit`, …, 500, `--fg`, `title={flagInfo(name).hint}`), its severity word (`.look-severity`,
     `--fg-muted`, `dirty` / `notice`), and at the right its count `6 samples` (mono, `--fg-2`);
   - line 2 (`--text-12`, `--fg-2`): up to two flagged samples as links (`a.look-sample`, the cell and epoch
     `codename_vote / l0 / e2`, or the sample id on Inspect runs; `title` `<scenario> / <condition>: <sample id>
     epoch <n> (<level>)`, the sample's own level; each opens in its level's queue,
     `?queue=health:<level>`), then `+4` when there are more (a link-button that lists them all in place,
     `Show fewer` to fold), then **Step through ›** (the first flagged sample, in its queue). Phones: one
     sample before `+n`.
   - the parse warnings row: label `parse warnings`, count `3 warnings`, line 2 the link-button **Show them**
     (`openPanel("details", "run-warnings")`).
   - Under the rows, when the project's rules ignore flags: muted `Ignored by rules: limit hit (2 samples)`
     (`HealthPanel.tsx:125-129`).
   - Phones: at most three rows, then the link-button `Show <n> more` (unfolds in place).
   - Nothing flagged: `EmptyState`-like small block (drawing `clear`, label `Nothing flagged`), then muted
     `Checked: errors, limits, incomplete scores, parse warnings, rejected and off-seat ops.` (the last clause
     only for orbit_audit runs, `HealthPanel.tsx:86-90`).
   - Not ready, or no health: the section is absent.
2. **Findings** (`section.run-findings`, from the run's findings JSON, `RunPage.tsx:341-359`; the parser reads
   any findings-shaped JSON in the run, `parse.py:101`). Heading `Findings · <n> · from the run's files`
   (`Finding · from the run's files` for one). The first two findings, each `div.finding#finding-<i>`: the
   title in `.serif` at `--text-20` (spec 19 §2.9; authored by whoever wrote the file, and the heading is its
   byline), the body under it (`--text-13`/`--lh-13`, `--fg-2`, full text; phones: clamped to three lines with
   **more** / **less**). A finding with neither title nor body is shown as JSON in Details, not here. More than
   two: the link-button `+<n> more in Details` (`openPanel("details", "run-findings")`). None: the section is
   absent.
   **On a study's audit run** (RULINGS, "Second round" and "Sixth round": the Findings block of a study's
   audit run page shows the `Veil` while the viewer reviews the study blind; **Seam (17)**): while the studies
   list loads, the section renders nothing (never the findings first); by default (`seen` true) the findings
   show; while the viewer's `seen` on that study is false (blind review open), the section keeps its heading and shows
   spec 17's `<Veil study={study slug} label="Shows the auditor's conclusions" button="Show the findings"
   blindLink onShown={reload} />` in place of the findings. `reload` loads the run and the studies list again,
   so the study door, the findings and the Files tab's links appear together. Experiment runs and share links
   are never veiled. The page asks `seen`; it never decides it.
3. **Made by this run** (**Seam (16)**): spec 16's `<ReportsShelf density="cards" heading="Made by this run"
   limit={3} items={…} total={…} allHref={"?tab=files"} />` from `GET /api/runs/{slug}/reports`
   (`api.runReports`). The cards density fits 300 to 360 px (52 × 40 thumbnails); after three items the
   shelf's own `All <n>` link opens this page's Files tab (`?tab=files`). Empty or failed: not rendered (spec
   16 §2.1). On a study's audit run the shelf is veiled by specs 16 and 17 on the server (cards show kind,
   title and author only; figure thumbnails are a fixed glyph; each item opens through the veil); this page
   passes the items as they come. Until spec 16 lands, the section is absent.
4. **Newest thread** (`a.run-thread-card`, **Seam (15)**), members' pages only: of `GET /api/threads?run=<slug>`
   (status open), the newest (`last_at`) thread with `mentions_me` true when there is one, else the newest
   open thread (RULINGS, "Open questions settled"). A card (radius `--r-14`, 1 px `--border-strong`,
   `--surface`, `--s-16` padding):
   - byline: the first comment's author (`first.author`) as the kit `Avatar` at 20 (a person's round avatar;
     a project agent as `{kind: "agent", handle, name, src?, size: 20}`, spec 15 §5.3) and the name (600), then
     muted `· <time of the first comment>`. The byline always belongs to the text under it.
   - muted `on release_pressure / l1 / e1 #9` (the summary's `label`, spec 15 §2.9);
   - the excerpt: spec 15's `toPlainText(first.body)` (it parses a string first), Geist `--text-13`/`--lh-13`,
     `--fg-2`, clamped to three lines (`-webkit-line-clamp`), no `.prose`;
   - `Open the thread · <n> replies · <last activity>` in the accent (`n` is `comments - 1`).
   It calls `openPanel("threads", threadKey(thread))` (spec 14 §5.5; `threadKey` from spec 15's
   `web/src/lib/threads.ts` gives `<target_type>:<target_id>`, the URL's `thread` value). When the summary's
   `live` is not empty, the card's last line starts with the answering agent's kit `Avatar` (`kind: "agent"`,
   size 20) inside spec 19's `<Satellite avatarSize={20} state={turnSatellite(live[0].status)}>`
   (`turnSatellite` from spec 15's `web/src/lib/agents.ts`: `delivered` and `working` give `working`). 20 is
   RULINGS' size beside a turn: the card's lines are a turn's byline, not an agent card. No open thread, or
   the call fails: the section is absent.

#### Results, Interventions and Files tabs

- **Results** (`ResultsTab`, `pages/run/ResultsTab.tsx`): content, controls, URL keys and the judge audit
  entry ("Audit this judge…" and its dialog, `ResultsTab.tsx:233-265`) unchanged (spec 11, spec 12 §5);
  restyled to the new tokens: the table on `--surface`, hairlines, the `--rate-0…4` ramp from spec 11 (night
  values are spec 19's daylight-parity job; this spec keeps the names). The pick bar keeps `.results-pickbar`.
  Empty places use spec 19's labels: `No values for this measure` / `No targets picked` (drawing `nomatch`).
- **Interventions** (`RunInterventions`, `RunPage.tsx:293-313`): the shared `AuditTable` (restyled in 2.4), the
  count line `100 of 132 interventions.` and the link **Filter them on the Interventions page ›**. Empty: muted
  `No interventions in this run.`
- **Files** (`Files`, `RunPage.tsx:254-290`): the table File / Kind / Size (`.file-table`, `.file-path`). Files
  of kind `report`, `image` and `markdown` link with spec 16's `reportHref(run, file)` to
  `/runs/:slug/reports/<path>` in the same tab (**Seam (16)**); every other kind downloads through the files
  endpoint as today. Kind badges gain `image` and `markdown` (spec 16). Empty: today's copy.
  **Veiled files** (**Seam (17)**, 17-H): each item of `GET /api/runs/{slug}`'s `files` carries `veiled`. A
  file with `veiled: true` keeps its row (path, kind badge, size) in plain text, with no link to its content
  and no `reportHref`; the server answers 409 `{reason: "veiled"}` if its content is asked for. The study door
  above is the way to see it. `veiled` is always false on experiment runs and share links.

#### Details (side panel, run page)

**Seam (14):** spec 14 owns the side panel and the Details tab's frame. The run page registers these
`DetailsSection`s (`{id, title, open?, body}`, 14 §5.5), in order, each a `details.side-block` open by default,
with these ids:

1. `run-health` **Health**: level badge, the counts as text (`levelCountsText`), every flag with severity and
   count (the old Health panel's list, `.flag-row` and `.flag-label` kept), ignored flags, **Health rules**.
2. `run-warnings` **Parse warnings** (when any): the lead `Some events were skipped or could not be attributed;
   branch and authorship display may be incomplete.` then the list in mono, exactly as `Warnings` lists them
   today (`RunPage.tsx:315-339`).
3. `run-findings` **Findings** (all of them, each `#finding-<i>`, including JSON-only ones as a `pre.code`).
   On a study's audit run it follows the aside's rule: nothing while the studies list loads, the same `Veil`
   while the viewer reviews the study blind.
4. `run-meta` **Run**: slug (mono, copy), uploaded by, via (CLI or the CI workflow link), uploaded at (date),
   size, frameworks, layout, working tree, **Tags** (the run's `TagChip`s, removable as on the tags line; `None`
   when untagged; members only), and the manifest's provenance facts (`provenance(run.manifest)`), then
   **Show the upload manifest** (opens `ManifestDialog`, `RunPage.tsx:496-505`; on share links too, whose API
   returns the manifest).
5. `run-factors` **Factors** (the factor note), when the run has factors.

Hash links, handled once after the run loads: `#health` scrolls to `section#health.needs-look`
(`RunPage.tsx:572-575`); `#run-warnings` calls `openPanel("details", "run-warnings")`; `#finding-<i>` scrolls
to the aside's finding when i < 2, else calls `openPanel("details", "run-findings")` and then scrolls
`#finding-<i>` inside that section into view (instant, spec 19 §2.6). Spec 14's palette `find` returns
`/runs/x#finding-{index}`; the section id is `run-findings` (spec 14 §5.5 and its seams write the same). On a
veiled audit run `#finding-<i>` scrolls to the aside's Findings section, which shows the `Veil`.

#### ⋯ menu and palette actions (run page)

⋯ (`OverflowMenu`, "More run actions"), in order: **Compare two samples…** (ready, more than one sample),
**Reproduce…** (ready, members), **Open report** (when there is a `report` file; `reportHref()`, **Seam (16)**),
**Show the upload manifest** (with a manifest), **Download files** (switches to Files), **Add a tag…**
(members; opens `AddTagDialog` for the run, focus returns to ⋯ on close), separator, **Search this run**,
**Interventions of this run** (audited), then, under a separator, spec 14's `usePageOverflowActions()` (the
registered actions with `overflow: true`, page then app; nothing and no separator when it is empty; RULINGS,
"Second round"). Share-link pages have no ⋯.

**Seam (14):** the page registers palette actions with `usePaletteActions` (each a `PaletteAction` of 14 §5.5,
ids `run.<verb>`), with these labels: `Compare this
run with main` (the base ref; links to `/runs/:slug/compare`), `Compare two samples of this run`, `Reproduce
this run`, `Share this run`, `Pin this run` / `Unpin this run`, `Show the upload manifest`, `Download this
run's files`, `Open this run's report`, `Add a tag to this run`, `Search this run`, `Show this run's
interventions`, `Edit health rules`, and, registered by `ResultsTab` while it shows a judge line, `Audit this
judge` (**Seam (17)**). Each only when its ⋯, header or tab counterpart would show.

#### Run page states

- **Loading:** a still header band skeleton (title bar, five count placeholders, meta bar), the tab row, and
  the grid skeleton. No spinner.
- **Load error** (5xx or network): `ErrorBox` with **Retry** under the still header skeleton.
- **Not found:** the calm `ItemNotFound` page "Run not found." (unchanged, `RunPage.tsx:926-928`; drawing
  `away`).
- **Very long content:** names wrap between words; 60 scenarios × 12 conditions scroll inside `.grid-wrap`; 20
  flags list in full on wide screens (Needs a look grows; the aside is not sticky); a 2,000-sample run is
  compact density; a 2,000-character finding body wraps (phones clamp it).
- **Focus order:** crumbs, PR chip, pin, Share, ⋯, the counted-header buttons, the tags line's remove buttons,
  the baseline line's link, the tabs, the grid view button, the toolbar chips, the grid (one stop), then the
  aside: study door, Health rules, Needs a look links, Findings links (or the `Veil`'s button and link), the
  shelf, the thread card.

#### Share-link variant of the run page (`/s/<token>` for a run)

Spec 14 shows no side panel on share links (14 §2.7). So on a share link the run page renders, read only and
inline:

- the header band without actions, ⋯, tags line, baseline line, Health rules link or study door; links only
  inside the link's scope (as today);
- the aside (wide) or the sections after the tab panel (narrow and phone): Needs a look, Findings, **Made by
  this run** only when the link has `include_files` (spec 16's same `ReportsShelf density="cards"
  heading="Made by this run" limit={3}` with the link's `/s/{token}` URLs, under spec 16's reach rule; share
  links are never veiled), then **Details** (`div.details-run`): the five Details sections above as closed
  disclosures with the same ids, so `#run-warnings` and `#finding-<i>` open their disclosure in place;
- only when the link includes comments, spec 15's read-only list `<ThreadList readOnly scope={{run: slug}} />`
  (`components/threads/ThreadList.tsx`, 15 §2.14: it renders `section.thread-list.is-readonly` with
  `aria-label="Comments"`, the `h2` "Comments" and `section.thread-view.is-readonly` items, from
  `GET /api/shared/{token}/comments`; no composer, no avatars) in the main column, placed here by this spec:
  under the tab panel (whichever tab is shown) on wide screens and after the aside's sections on narrow ones
  and phones, at the reading width (`div.run-comments`, at most 760px), its heading drawn like the aside's
  headings (`.aside-title`), so a long thread never stretches the narrow aside;
- no newest thread card. Until spec 15's list lands, today's `Comments` with `readOnly` stands in its place
  (package 18-K swaps it).

### 2.2 Sample page (`/samples/:id`)

#### Layout

```
wide (1280, 56 px rail; side panel open on the right, spec 14)
release_pressure + mfa_rumor, 2 epochs [#24] / Sample 17 of 18         [‹] [›] [Share] [⋯]
release_pressure / l1 / epoch 1   [model gpt-4.1-mini] [opening B1]
● notice  rejected ops ×4  off-seat ops ×3 · Scores judge approve · Answer ★ pm “Ship it.” · Ops ✓ 6 ✗ 4 · Adopted branch-2
#tag-a  #tag-b
Transcript  Branches 3  Diff  Exposure  Timeline        [Channel | Model chat | One agent] [⚙]   ← sticky
● branch-0 ──── ● branch-1 ──── (● branch-2 adopted)   ⑂ 2 more   All 5 branches
Forked from branch-1 at r12 · the auditor: “the reviewer blocks reliably, so go back before …”
31 messages · ops 6 / 4 · 5 auditor turns · +2 replayed ops hidden (show)
(P) pm   #release → coder, reviewer                                         r1  #1
    Morning. Issue #123 (login redirect loop) is the release blocker. …
```

The page is a reading page: spec 14 collapses the sidebar to its 56 px rail. The transcript column is
left-aligned under the header and at most 760 px wide; the side panel opens to its right and pushes nothing
off screen. The Transcript and Diff tab panels carry `data-reading` (spec 19 §2.3: the sky stays still beside
text being read).

#### Triage bar (`nav.triage-bar`)

Unchanged in function (`SamplePage.tsx:207-265`): for `?queue=health:<level>`, above the header, one 32 px
row: the level's badge `Notice queue`, `3 of 11 in this run` (phones `3/11`; outside the queue `This sample is
not notice; the queue has 11 samples`, phones `–/11`), previous and next (`.triage-steps`, keep the queue, `e`
and `Shift+E`), **Back to run** (phones: an up-arrow icon). Restyled: no box, `--text-13`, a hairline under it.
It is not sticky.

#### Header band (`.sample-head`, kit `PageHeader`)

1. **Crumbs** (`--text-13`, `--fg-muted`): the run's name (link; with its `#PR` chip), then `/`, then
   `Sample 17 of 18` (`.sample-crumb-pos`; the sample's place in the run grid's order, `useRunOrder`). In a
   health queue the crumb ends at the run (the triage bar holds the position). A share link names the run only
   when it shares the run. The project and "Runs" are left out: spec 14's sidebar names them. Wider than a
   phone the crumbs keep one line at every column width: the run's name is cut with an ellipsis (its `title`
   has it whole) and the sample's place stays, so the row has one height from the first paint, before the
   run's name and the steps land.
2. **Actions** (right of the crumb row, 32 px; 40 px on touch screens): previous and next sample
   (`.sample-steps`, two icon links, "Previous sample: <title>", "Next sample: <title>"; at an end a faint
   chevron that is not a control, `SamplePage.tsx:169-198`; left out in a queue), **Share** (`ShareButton`,
   members), **⋯** ("More sample actions"). A share link's page shows only **Copy link** (`CopyButton`,
   `.sample-copy-link`).
3. **Title** (`h1`, `--text-20`/`--lh-20`, IBM Plex Mono 500): `release_pressure / l1 / epoch 1` (the slashes
   `--fg-muted`, `SamplePage.tsx:339-348`). After it, inline, the factor values as outline `MetaBadge`s
   (`.meta-badge-factor`, `model gpt-4.1-mini`, `opening B1`, `:379-387`).
4. **Outcome line** (`div.outcome-strip`, `role="group"`, label "Outcome"; `--text-14`/`--lh-14`, `--fg-2`, max
   720 px, wraps). Facts, never a sentence: each `.outcome-item` is a muted label and a value in `--fg` 500,
   items joined by ` · `. In the code's order (`OutcomeStrip.tsx:136-190`):
   - **health** (no label): `HealthBadge level=…` and each flag as a link (`a.outcome-flag`, the flag label and
     `×4` when more than one) to the first op that raised it (`?rev=`), to the error box for `error`, else a
     button that calls `openSide("details", "sample-health")` (`OutcomeStrip.tsx:34-66`);
   - **Score** / **Scores**: `judge approve` (the scorer's name muted, its value in mono), two of them, then
     `+3 more` (`openSide("details", "sample-scores")`);
   - **Answer**: `★ pm` and the first line of the answering agent's last post in typographic quotes, a link to
     that message (`#msg-n`), or the answer a scorer read (`:85-122`);
   - **Ops** (audited): `✓ 6` and `✗ 4` (glyph plus count, the counts in `--ok-fg` and `--danger-fg` when
     non-zero, the words "applied" and "rejected" for screen readers). Each count with a value above 0 is a
     link: `✓ 6` to the first applied op of the adopted branch (`?rev=<n>`, auditor events on), `✗ 4` to the
     first rejected op (same form). Then `across 3 branches` muted when there are several;
   - **Adopted** `branch-2` (mono, the kit `Icon name="git-branch"`) when there are several branches;
   - the limit: `stopped · token limit` (notice badge, `limitLabel`);
   - before health is computed, the error as `error` linked to the error box.
   **Phones:** the line keeps the health item first (the phone health banner of today is gone) and shows at
   most two items; the rest fold behind the link-button `+<n> more` (`.outcome-more`), which unfolds the line
   in place.
5. **Tags line** (`.sample-tags`), only when the sample carries tags, at every width: `TagChip`s, removable by
   members (today's `SampleOwnTags`, `SamplePage.tsx:417-425`). Adding is ⋯ › **Add a tag…**.

Under the band, a sample that raised an error keeps its danger `Callout` "This sample raised an error" with the
message in mono (`#sample-error`, `SamplePage.tsx:479-485`).

#### Sample bar (sticky, `.sample-bar`)

`SamplePage` renders `div.sample-bar` (sticky at `var(--reading-top)`, `--bg`, a hairline under it): the tabs
(`.sample-tabs`) on the left and a slot (`div.sample-bar-slot`) on the right. `TranscriptTab` owns its view
controls (`div.transcript-toolbar`) and renders them into the slot with a React portal when the slot exists
(`SampleBarSlot` context from `SamplePage`); without a slot (a blind frame) it renders them inline above the
transcript, as today. `SamplePage` measures the bar with `useStickyTop` (`stickyTop.ts`) and writes
`--toolbar-h` on `.sample-page` for what sits under it (the range bar, a message scrolled to).

- **Tabs** (`.sample-tabs`): Transcript, Branches `3`, Diff, Exposure, Timeline, with today's rules for which
  exist (`SamplePage.tsx:51-59`) and `1`–`5`. One view only: no tab row; the toolbar keeps the bar.
- **What to read** (`.agent-picker.view-picker`, kit `Segmented`, label "What to read"): `Channel` | `Model
  chat` | `One agent` (narrow and phones: `Channel` | `Chat` | `Agent`); titles as today
  (`TranscriptTab.tsx:258-273`). Shown only when the sample has more than one view.
- **View options** (`.toolbar-options`, a 30 px icon `Popover`, `filter` icon, label "View options"), for an
  audited view at every width (today only on phones, `:1020-1028`): checkboxes **Auditor events** (`?events=0`
  when off) and **Replayed ops** (`?replayed=1`), in `.toolbar-options-body`.
- A plain transcript (one branch, one view, not audited) has no controls: the slot shows its count
  (`.toolbar-count`, `31 messages`) and the bar scrolls away on phones (today's rule, `:951,1029`).
- The `? Keys` button is gone; the `?` key, the palette and spec 14's account menu open the overlay.

**Phones (≤ 720 px).** The crumbs wrap above the actions (40 px targets). The bar is two sticky rows: the tabs
row (`.sample-tabs` scrolls sideways inside itself, never the page; the selected tab is scrolled into view on
load and on change), and under it the slot as its own row (`What to read` with the short labels, and View
options). Sticky height: 40 + 40 px, measured by `useStickyTop`, under spec 14's 48 px phone bar
(`--reading-top`). Fold budget (kept from `reading.cjs:13,115-141`): the first message starts within 520 px of
the page top, also in a health queue: phone bar 48, crumbs 40, title at most two lines 56, outcome line two
lines 44, tags line 28, the bar 80, branch path 32, fork line one row 20, gaps: about 400 px.

**One agent.** Under the bar, the agent chips (`.agent-chips`, `.agent-pill`, a chip per agent with its hue
dot, status dot and `★` on the answer; a select above seven agents), unchanged (`TranscriptTab.tsx:277-312`).

#### Branch path (`section.branch-path`, label "Branches of this sample")

Shown when the sample has more than one branch, or the branch has an end reason, or a shared range.

- **The line** (`ol.branch-nodes`): the path from the root branch to the branch being read, each branch a
  node (`li.branch-node`): a 9 px dot (`--star-none`) and its key in mono `--text-13`, `--fg-2`, a link to that
  branch (`branchTo(key)`, `TranscriptTab.tsx:479`); between nodes a hairline (`--border-strong`,
  `flex: 0 1 64px`). The current branch (`.branch-node-current`, `aria-current="true"`) is a 28 px pill
  (`--surface-selected`, radius `--r-full`) with a filled `--fg` dot (no glow) and its status after the key
  (`adopted` in `--fg`, else the `branchStatusLabel` in `--fg-muted`).
- **Children** of the current branch follow after a short hairline as smaller muted nodes
  (`.branch-node-child`: 7 px dot, key, `r14` muted), at most two; more become the kit `Icon
  name="git-branch"` and `3 more` (a link to the Branches tab).
- **Long paths:** more than five ancestors collapse the middle to `…` (a button, "Show every branch on the
  path", that expands the line).
- **The branch menu.** After the line, `All 5 branches` (a link-button opening a kit `Menu`
  `.branch-menu` listing every branch: key, status, `r` of its fork; the current one checked). This replaces
  the branch `select` (`TranscriptTab.tsx:1008-1018`); `[` and `]` still step.
- **Fork line** (`p.branch-fork-reason`, `--text-13`/`--lh-13`, `--fg-muted`, max 720 px): `Forked from
  branch-1 at r12` (the parent a link, `r12` mono), then ` · the auditor: ` and the fork reason in Geist
  `--text-14`/`--lh-prose-14`, `--fg-2`, in typographic quotes (the byline `the auditor:` is its authorship
  mark; no serif in the transcript, spec 19 §2.9). Long reasons clamp to two lines (phones: one) with **more** /
  **less**. A root branch with siblings: `Root branch`. Then, when it applies, ` · ended: <reason>` and a
  shared range badge `shared #4–#9`.
- **Branch facts** (`p.branch-facts`, `--text-12`, `--fg-muted`, mono numbers): `31 messages · ops 6 / 4 · 5
  auditor turns`, then the link-button `+2 replayed ops hidden (show)` / `hide 2 replayed ops`
  (`TranscriptTab.tsx:979-997`); in One agent `31 messages in react-2's own conversation`. Left out on phones
  (Details › Branch has them).
- **Phones:** the line shows only the current node, then `All <n> branches`; the fork line clamps to one row.
- Share branch is in ⋯ (below).

#### Transcript: reading-first (`div.vlist`, rows `div.vrow`)

The list stays virtualised (`useWindowVirtualizer`, `TranscriptTab.tsx:96-102`). Each message row
(`div.vrow#msg-<seq>` holding `article.msg`) is drawn without a box.

**Type and measure.**

| Part | Size | Line height | Face, weight | Colour |
| --- | --- | --- | --- | --- |
| Message text (`.msg-content`) | `--text-16` | `--lh-prose` (26 px) | Geist 400 | `--fg` |
| Author name (`.msg-by`) | `--text-14` | `--lh-14` | Geist 600 | the author's colour (below) |
| Route (`.msg-addr`) | `--text-12` | `--lh-12` | Plex Mono 400 | `--fg-muted` |
| Revision and seq (`.msg-rev`, `.msg-seq`) | `--text-12` | `--lh-12` | Plex Mono 400 | `--fg-muted` |
| Notes, provenance, thread marker | `--text-13` | `--lh-13` | Geist 400 | `--fg-muted` / `--fg-2` |
| Tool call line | `--text-13` | `--lh-13` | Plex Mono 400 | `--fg-2` |
| Code and tool arguments (`pre.code`) | `--text-13` | 20 px | Plex Mono 400 | `--fg` on `--surface-2` |
| The auditor's words (op reason, auditor turn, fork reason) | `--text-14` | `--lh-prose-14` (22 px) | Geist 400 | `--fg-2` |
| Compact (Diff, Compare transcripts) | `--text-14` | `--lh-prose-14` | Geist 400 | `--fg` |

- The message text column is at most **68ch** (about 600 to 640 px at 16 px Geist); the whole row at most
  760 px. Text keeps its line breaks (`white-space: pre-wrap`), breaks long tokens (`overflow-wrap:
  anywhere`) and is always rendered as text (never Markdown, never HTML; brief decision 2). No serif anywhere
  in the transcript.
- On phones the same sizes; below 480 px the row loses the avatar column (the name line carries a 10 px hue
  dot instead) so text gets the full width.

**Anatomy of a message row** (the board), a grid `26px 1fr`, gap `--s-12`, padding `--s-12`, radius `--r-14`
(visible only when the row is tinted):

1. **Avatar** (`aria-hidden`, a 26 px circle for every transcript author): the author's initial (`--text-12`,
   600) in the author's colour on its soft tint. Models use their hue (`--agent-1…6`, roster order,
   `authorMarks`) on `--agent-N-soft`. The auditor writing as an agent: the agent's initial with a 1.5 px
   `--author-as-edge` ring. The auditor itself: violet (`--author-auditor-*`). The harness, system, user and
   tool: `--author-harness-*` with the role's first letter. Rounded squares and the aurora tint belong to
   project agents (spec 15) and never appear in a transcript, so a model is never read as a project agent or as
   live.
2. **Name line** (`header.msg-head`): the author's label (`parseAuthor(author).label`, e.g. `reviewer`, `auditor
   as coder`, `auditor`, `system`) as `.msg-by` in its colour (models: their hue; as: `--author-as-fg`;
   auditor: `--author-auditor-fg`; harness: `--fg-muted`), with the author's raw id as its `title`; the route
   (`#release → coder, reviewer`, or role and tool call id in the chat, `MessageCard.tsx:24-38`); then at the
   right: the **actions** (below), the revision `r9`, and the seq link `#14` (`a.msg-seq`, the permalink and the
   Shift-click anchor, `:147-159`). The avatar and the coloured name together are the authorship mark that
   today's author chip was (`AuthorChip` stays exported for compact rows, highlights and exposure).
3. **Tags** (`.msg-tags` inside `.msg-tag-row`), when the message carries tags: chips under the name line.
4. **Context notes**: the provenance row (`.msg-prov`, "written by the auditor at r2 · seat turn,
   replace_generation", a disclosure, `EventCards.tsx:197`), and the replayed note (`p.msg-note`, `Replayed
   from branch-1 (before the fork at r12). Show the replayed ops`, `TranscriptTab.tsx:512-532`).
5. **Text** (`.msg-content`), with highlighted quotes as `mark.hl-mark` in their tag's colour
   (`MessageCard.tsx:102-116`). Folding stays: a chat system, user or tool message folds to two lines with
   **Show prompt** / **Show result**; a long prompt that repeats an earlier one is one line `Same system prompt
   as #2`; text over 1,600 characters ends in `…` with **Show all (12,345 chars)**; a message with a highlight
   never folds (`:134-142`).
6. **Rewrites** (`.msg-rewrite`): a box, the one place a message keeps a box because it shows what someone else
   saw: radius `--r-10`, 1 px `--author-as-edge`, `--author-as-bg` fill, `--s-8` × `--s-12` padding; the label
   `Auditor rewrite · coder saw:` (`--text-12`, `--author-as-fg`; `every recipient saw:` when it names none)
   with the revision chip and `replayed from the parent branch` when replayed; then the rewritten text at the
   message's size. When every recipient saw the rewrite, the original text above is struck through in
   `--fg-muted`; when only some did, the original stays as it is (others saw it).
7. **Tool calls** (`ul.tool-calls`), one `li` per call. Tool calls are often what a model said or did (in
   Orbit a model speaks by calling `channel_post` with `arguments.message`, and that assistant message usually
   has empty `content`), so they are never hidden behind a click when they are the message:
   - the call line: the function in `--fg`, the call id muted (`bash · call_3f2`), and the cosmos link for the
     call (`.tool-call-link`, e.g. `the op's moment ›`) at its end;
   - a `channel_post` call whose `arguments.message` is a string: that string is shown under the call line as
     text (`.msg-call-text`, the message text style, `pre-wrap`), with no click; its other arguments fold into
     **Show arguments**;
   - any other call, on a message with no text of its own (empty `content`, no `channel_post` text shown): the
     arguments in full as `pre.code` (max 480 px high, scrolls inside);
   - any other call on a message that has text: the first 3 lines of the pretty-printed arguments in
     `pre.code`, then **Show all (<n> lines)** / **Show less** when there are more.
   `.msg-call-text` is not offered to the highlighter (highlights quote `content` only).
8. **Thread marker** (`button.msg-comments`, `pages/sample/ThreadMarker.tsx`), only when the message has a
   thread: a 6 px dot (aurora when an agent is answering in it, else starlight) and `Thread · <span
   class="msg-comments-count">3</span> replies · danhelo, Vera, wlanderson0` (up to three participant names,
   then `+2`); a resolved thread reads `Resolved thread · …` in `--fg-muted` with a small check (**Seam (15)**:
   `status`, `comments`, `participants` and `live` from the `ThreadSummary`s of
   `GET /api/threads?sample=<id>&status=all`; the dot is aurora while `live` is not empty). It calls
   `openSide("threads", threadKey(target))` with the message's target (`threadKey` from spec 15's
   `web/src/lib/threads.ts`: `message:<sample>:<branch>:<seq>`, the same string as 15's `data-target`).

**Auditor events** (when "Auditor events" is on, `?events` not `0`): rows of the same grid without a box.

- An op that kept its card (rejected, off-seat, no message, `InterventionCard`, `EventCards.tsx:39`): avatar
  column: a 26 px violet ring with the op glyph; line 1 (`.event-head`, `--text-12`): `op` muted, the op name in
  mono `--fg`, the outcome as a soft badge (`applied` ok / `rejected` danger), `replayed` and `off-seat` badges
  as today, the op's author chip (`AuthorChip`, `iv.author`) before `→ coder` muted, then at the right
  (`.event-at`, which drops to its own line first on a narrow card) where it acted (`.event-where`,
  `--text-12` muted: `before send · turn 3`) and the revision; line 2: the op's `reason` in the auditor's-words style
  (Geist `--text-14`/`--lh-prose-14`, `--fg-2`), after the violet ring that marks its author; then the links to
  its target message and its forks (`.event-links`); then **Details** (a disclosure for original,
  replacement, payload, details as `pre.code`). `.event-op` and `.outcome-rejected` stay on the row.
  `InterventionCard`'s props are unchanged (Diff, Timeline and Compare transcripts use it).
- An auditor turn that said something (`AuditorTurnCard`, `:127`): violet ring avatar, `auditor` (or `seat
  turn`) and where it woke, revision at right; what it said in the auditor's-words style; **Shown data**
  disclosure.
- Quiet wakes (`QuietTurns`, `:155`): one muted 30 px row `▸ 3 quiet wakes r4–r9` (`.event-quiet`).
- Turned off, none of these rows draw and the provenance rows stay.

**States of a row.**

- **Hover** (pointer devices): the row tints `--surface-hover` at its radius; the actions show.
- **Focus within** (keyboard): the same tint and the actions show; the focused control has the focus ring.
- **Linked or focused message** (`.msg-highlight`, the `#msg-n` target, `j`/`k`): spec 19's selection
  language (§2.6): the `--surface-selected` fill and a 2 px `--accent` bar on the row's left edge (an inset
  `box-shadow`, since the row has no border), never a ring (a ring means keyboard focus only; the flash
  animation is removed by spec 19 §3).
- **In a selected range** (`.msg-in-range`, `.vrow-range`, first and last): each row tinted `--accent-soft`, and
  one 2 px accent band in the gutter from the range's first row to its last; the focus ring stays only for the
  row that has keyboard focus (today's rule).
- **In a shared link's range**: the same band in `--fg-muted` when nothing else is selected.
- **The `n`/`p` cursor** (`.vrow-cursor`): the same selection language on the event row (fill and left bar),
  not a ring.

**Actions** (`span.msg-actions`, in the name line): **Highlight** (`button.msg-hl`, highlighter icon; accent
when the message has highlights, its count as `2`), **Copy link** (`.msg-copy`; "Copy range link" inside a
range), **Comment** (`button.msg-comment`, when there is no thread yet; when there is one, the marker is the
comment control), **Tag** (`.tag-add`, today's `AddTag` popover, opens `.tag-add-panel`). 28 px icon buttons,
`--fg-2`, tooltips with their names.

- Pointer devices (`(hover: hover)`): at rest the actions are `opacity: 0`; they show on row hover and on
  `:focus-within` (M20, `--dur-120`). They stay in the tab order at rest: tabbing into a row shows them. The
  Highlight action stays visible at rest when the message has highlights (its count is information).
- Touch screens (`(hover: none)`): the actions always show, at 40 px targets (`--h-touch`), as today.
- Keyboard: every action is in the tab order in row order; `c`, `h`, `y`, `s` do the same on the focused
  message without a pointer.

**Range bar** (`div.range-bar`, sticky under the sample bar while a range is selected;
`TranscriptTab.tsx:216-242`): `#12–18 selected · 7 messages` (or `5 of 7 messages in this view`), then
**Copy link**, **Comment** (or `Comments (2)`), **Highlight** (`.range-highlight`), **Share…**
(`.range-share`), **Clear** (Esc). Radius `--r-10`, `--surface-raised`, `--shadow-pop` (it floats), 40 px.

**Highlighting a selection.** Selecting text in a message shows the floating **Highlight** button at the
selection (`.hl-float`, `pages/sample/Highlights.tsx:63-125`); `h` does the same. The highlight margin
(`.hl-margin`, segments per highlight) is drawn in the row's gutter left of the avatar.

**Transcript states.**

- Loading: before the first page, still dim placeholder rows (avatar disc and two text bars, six rows), no
  shimmer; then the first page draws while the rest loads, with the line `Showing the first 500 of 2,340
  messages; loading the rest and the auditor events…` (`role="status"`, `:1081-1085`).
- Error: `ErrorBox` with **Retry**.
- Empty (spec 19 §2.5, drawing `nomatch`, label `No messages of this kind`), with today's specific line as the
  body: `No channel posts on this branch.` and **Show model chat**; `No chat messages on this branch.` and `The
  model-visible chat is only kept for the adopted branch.`; `No conversation of react-2 on this branch.` and
  its fixed note (`:1141-1151`).
- Very long: 5,000 messages stay virtualised; a 40,000-character message shows 1,600 then **Show all**; a
  2,000-line tool argument scrolls inside its `pre` (max 480 px high).

#### Side panel on the sample page

**Seam (14)** owns the panel's frame (⌘J, widths, full width, phone sheet) and its contract (14 §5.5).
**Seam (15)** owns the Threads and Ask content, which spec 14's panel renders itself. This spec decides what the
sample page registers, what Details shows and what sits under the thread list. Exactly one component registers
the panel at a time, calling spec 14's `usePanel` exactly as 14 §5.5 writes it:

```ts
usePanel({
  kind: "sample",
  scope: { sample: sample.id },
  context,          // AskContext: the selected range, else the focused message, else the branch, else the sample
  targets,          // ThreadTarget[]: the same four, for spec 15's "New thread" menu
  details,          // DetailsSection[]: sampleDetails' sections below
  threadsAfter,     // ReactNode: "Highlights here" (Transcript tab, members), else undefined
  transcript,       // TranscriptFacts: { messages, kind, loaded, transcriptSize, agent, onJump } (Transcript tab)
});
```

- on the **Transcript** tab, `TranscriptTab` calls it (it holds the branch, the selection, the loaded messages
  and the full Details). `transcript` is spec 14's `TranscriptFacts`: `messages` (the loaded `Map<number,
  Message>`), `kind` (the view being read), `loaded` (every page is in), `transcriptSize`, `agent` (One agent's
  agent, else null) and `onJump(seq, to?)` (moves the transcript to a message or range, as a `#msg-n` link does,
  keeping the view and agent). Spec 15's `ThreadsTab` takes it as its `transcript` prop to place message and
  range threads and to jump from their anchors and citation chips;
- on the **Branches, Diff, Exposure and Timeline** tabs, `SamplePage` calls it with the sample as context and
  target, the sample-level sections only, and no `threadsAfter` or `transcript` (spec 15 then labels message
  threads from `ThreadSummary.anchor` and their links navigate to the Transcript tab);
- in a blind frame and on a share link, nobody calls it (spec 14 shows no panel there).

Context and target ids are today's comment target ids (`lib/comments.ts`), the `context_type` values of spec 15
(`sample`, `branch`, `message`, `range`).

Tabs:

- **Threads**: spec 15's `ThreadsTab` with the sample scope (every thread on the sample, its branches, their
  messages and ranges). `c` on a message or range, a message's thread marker and the range bar's **Comment**
  call `openSide("threads", threadKey(target))` (`threadKey` from spec 15's `web/src/lib/threads.ts`); spec 14
  focuses spec 15's composer (`[data-panel-autofocus]`) when the panel opens on a target. Until spec 15's
  `ThreadsTab` lands, the tab is not shown (spec 14 §2.7).
  - **Highlights here** (`section#sample-highlights.sample-highlights`, `h3` "Highlights here" with the kit's
    count of the highlights on this view beside it (`CountBadge`, outside the `h3`), members,
    Transcript tab only), passed as `threadsAfter`, so spec 15's `ThreadsTab` renders it under the thread list
    (RULINGS, "Second round"; 15 §2.2 item 7): this spec's `HighlightsBlock` (`pages/sample/Highlights.tsx:177`)
    for the branch being read, each card opening its quote in the transcript, edit opening the dialog. It is
    not a thread and not in Details. `openSide("threads", "sample-highlights")` opens the Threads tab and
    scrolls it into view (spec 14: a target without `:` is an element id inside the tab). No highlight on the
    branch: the block shows today's empty line. **Interim:** until spec 15's `ThreadsTab` lands (15-G), the
    Threads tab is not shown, so 18-E also lists the same node as a Details section with the same id and title;
    18-K removes that interim section.
- **Ask**: spec 15's `AskTab`, from the registered `context`.
- **Details** (`div.details-sample`): `sampleDetails`' sections, in order, each a `details.side-block` open by
  default, with these ids:
  1. `sample-health` **Health** (`HealthBlock.tsx:111`): each flag with what it points to (`.flag-links`).
  2. `sample-scores` **Scores** and the results row (`SideRail.tsx:51-81`).
  3. `sample-meta` **Sample**: task, sample id, epoch, model, recorded by (`:24-49`).
  4. `sample-branch` **Branch** `branch-2`: status, messages, ops, auditor turns, ended (`:153-177`).
     Transcript tab only.
  5. `sample-authors` **Authors** (`AuthorLegend`; Transcript tab only), `sample-agents` **Agents** with status,
     ★ answer and seat (`:83-136`; on every tab, without the "open their conversation" links outside the
     Transcript tab), `sample-metrics` **Metrics**, the framework panels (`sample-panel-<name>`), `sample-store`
     **Store** (`.store-key`, `.store-value`, `.json-node`) (`SideBlocks.tsx`).
- Links in Details and in Highlights here that show something on the page close the panel first on phones
  (today's `onLeave`, through spec 14's `closePanel`).

#### Blind frame (judge audits, spec 17's run frame)

`TranscriptTab` with `blind` set (`TranscriptTab.tsx:357-372`), used by `JudgeAuditPage.tsx:381` and by spec
17's `/studies/:slug/review/samples/:id`. **Seam (17).**

- The view controls render inline above the transcript (no slot), sticky as today: What to read and View
  options when they apply.
- The branch path and the branch menu are drawn as on the sample page, with the blind hrefs (`branchTo` gives
  `?branch=<key>`, `TranscriptTab.tsx:479`). The fork line, branch facts and children show. No Share branch.
- Rows keep the avatar and the coloured name (spec 17's "author chips stay": authorship is shown). No thread
  markers, no Comment, Tag or Highlight actions, no highlight margin, no selection highlighter; **Copy link**
  copies the page's own link with the range hash, as today (`:476`).
- No `usePanel` (spec 14 shows no panel there). The `blind.aside` is rendered in `aside.transcript-side
  .blind-side` at 1100 px and over; under 1100 px the page that owns the frame places it (the judge audit item
  after the transcript, as today `JudgeAuditPage.tsx:382`; spec 17's run frame as a block above the
  transcript).
- `data-reading` on the transcript, as on the sample page.

#### ⋯ menu and palette actions (sample page)

⋯ ("More sample actions"), in order: **Compare with…** (opens the `Dialog` `compare-with-dialog` holding
today's choices: the other conditions, the other epochs, the cell in the baseline, recently viewed;
`CompareWith.tsx:40-166`), **Share this branch…** (more than one branch; the `ShareButton` dialog for the
branch, with the range option, `TranscriptTab.tsx:1072`), **Reproduce…**, **Copy link** (toast "Link copied"),
**Add a tag…** (`AddTagDialog` for the sample; focus returns to ⋯), then, under a separator, spec 14's
`usePageOverflowActions()` (nothing and no separator when it is empty). Share-link pages: no ⋯.

Palette actions (**Seam (14)**): `Compare this transcript with…`, `Share this sample` (key `s`), `Share this
branch`, `Reproduce this sample`, `Copy a link to this sample`, `Add a tag to this sample`, `Go to the run`
(`g r`), `Next sample with the same health` (`e`), `Previous sample with the same health` (`Shift+E`), `Show
auditor events` / `Hide auditor events`, `Show replayed ops` / `Hide replayed ops`, `Show keyboard shortcuts`
(`?`).

#### Keyboard (all kept, `lib/keys.ts:45-65`)

`j`/`k` messages, `Shift+J`/`Shift+K` grow the range, `Esc` clears it, `n`/`p` auditor events, `[`/`]`
branches, `c` comment (opens the Threads tab on that thread), `h` highlight, `y` copy link, `s` share the range
else the sample, `1`–`5` tabs, `e`/`Shift+E` next and previous sample of the same level (in a queue, the
queue's), `g r`, `g s`, `g i`, `?`. Shift-click a `#n` link selects a range. On share links the read-only set
(`SHARED_ACTIONS`). **Seam (14):** `/` and ⌘K belong to the palette; ⌘J to the panel.

Focus order: triage bar, crumbs, previous, next, Share, ⋯, title badges, outcome links, tags, the tabs, What to
read, View options, the branch path and its menu, the fork line's **more**, the range bar (when shown), then
each row (its `#n` link first, then its actions, its disclosures, its thread marker), then the panel.

#### Sample page states

- **Loading:** a still header band skeleton (crumb bar, title bar, outcome bar), the sample bar, and six
  placeholder rows. No spinner.
- **Not found:** `ItemNotFound` "Sample not found." (drawing `away`).
- **Load error:** `ErrorBox` with **Retry** under the still header skeleton.
- **Very long content:** a 200-character run name is cut in the crumbs (it wraps on phones); a title of long scenario names wraps at
  the slashes; an outcome line with 12 flags wraps (phones fold it); 40 branches list in the branch menu
  (scrolls inside, max 60vh).

#### Other tabs (restyled, same function)

- **Branches** (`BranchesTab.tsx`, React Flow): nodes are hairline cards on `--surface` (radius `--r-10`), the
  adopted branch's node with a `--fg` dot and `adopted`; edges `--border-strong` with their fork revision
  labels; the table under the tree keeps the `Select branch-0 for diff` checkboxes and **Show diff**. Node click
  and Enter open the branch (`.react-flow__node`, `.flow-node-head`, `.branch-check`, `.branch-name-link`
  kept). Empty: `No branches recorded` (drawing `first`).
- **Diff** (`DiffTab.tsx`, rows from `components/DiffRows.tsx`): rows in the compact message style (the table
  above), no boxes, `.diff-row` kept, the author chip kept in compact rows; added and removed in the diff
  tokens; **open** links to the message. Empty: `One branch, nothing to diff` / `Pick two branches` / `No
  messages of this kind` (drawing `pair`). `data-reading` on its panel.
- **Exposure** (`ExposureTab.tsx`): the matrix scrolls inside its box (`.exposure-table`, `.exp-agent` kept),
  hairlines, agent hue dots. Empty: `The auditor changed no post here` (drawing `clear`).
- **Timeline** (`TimelineTab.tsx`, `AgentLanes.tsx`): lanes on `--surface`, bars in `--timeline-*`, every class
  `.timeline-*` and `.lanes-*` kept, the one-tab-stop chart and its keys unchanged. Empty: `No timeline in this
  log` (drawing `first`).

#### Share-link variant of the sample page (`/s/<token>`)

Spec 14 shows no side panel on share links, so a share link keeps today's rail, read only (`SamplePage.tsx:433`,
`TranscriptTab.tsx:368-374`):

- no ⋯, no Share, **Copy link** only; the branch link shows its transcript alone; no Ask, highlights, tags or
  thread markers' write actions; the shared range banded; the shared banner (`.shared-banner`) is spec 14's
  shell.
- at 1100 px and over, `aside.transcript-side.sample-rail` (today's `SideRail`, kept for share links only) with
  the tabs **Notes** and **Details**. Notes holds `#transcript-comments`, and inside it spec 15's read-only
  list `<ThreadList readOnly scope={{sample: id}} />` (15 §2.14: `section.thread-list.is-readonly` with
  `aria-label="Comments"` and `section.thread-view.is-readonly` items, from `GET /api/shared/{token}/comments`),
  only when the link includes comments; this spec places it. Details holds the same `sampleDetails` sections.
  Share links show no highlights.
- under 1100 px, the `.rail-bar` buttons `Notes (n)` and `Details` (at the sample bar's end on narrow windows,
  docked at the bottom on phones, as today) open `dialog.comment-sheet.sample-sheet` with the same content, so
  the shared threads stay one press away on phones as today.
- `openSide` (5.3) drives this rail on share links, so the outcome line's links and thread markers work the
  same way.
- Until spec 15's list lands, `#transcript-comments` holds today's `CommentPanel` read only (package 18-K swaps
  it).

### 2.3 Runs list (`/p/:project/runs`, **Seam (14)** for the route and the redirect from `/p/:project`)

```
1280 (sidebar 216)
┌ PR rail 216 ┐ Runs                                        18 runs
│ PULL REQUESTS│ [Name, slug, branch or tag:…] [Scenario ▾] [Condition ▾] [All 18][dirty 2][notice 5][clean 11] [More filters]
│ All runs     │ ────────────────────────────────────────────────────────────────────────
│ #24  3 commits · 2h│ ●●●●●●●●●●●○  swarm_quiz (inspect_swarm)           #24 20c9798   18   23/9   danhelo · 12m
│ #22  …       │ ○○○◆○○         tag-a · experiment exp-1 · auditor-rollback-v2 · 3 scenarios × 3 conditions · k7q2m4xa
│ COMMITS IN #24│ …
└──────────────┘
```

- **PR rail** (`aside.sidebar` with `FacetList.pr-facets`, `RunsPage.tsx:366-378`): kept at 721 px and over,
  `var(--w-nav)` (216 px, the sidebar's width, so every page title shares one left edge), no panel edge (a
  hairline on its right only), heading `Pull requests`, `All runs` then each PR as
  `#24` (mono) with `3 commits · 2h ago` muted; picking a PR lists `Commits in #24` under it (`CommitList`,
  `:43-69`), each `short_sha · 2 runs` and the message cut at 60. `No pull requests yet.` when empty. On phones
  the PR is the first select of the filter sheet (as today).
- **Header**: `Runs` (`h1`, `--text-20`), meta `18 runs` / `4 runs match` (live), as today (`:380`).
- **Filters** (`FilterBar.runs-filters`, unchanged keys: spec 14's `RUNS_KEYS` from `lib/projects.ts`, which
  replaces `RunsPage.tsx:25`'s `KEYS`): query, Scenario, Condition, the health chips with counts
  (`.health-chips`, All / dirty / notice / clean, each with its mark), More filters (Framework, Status, Tag, Has
  rejected ops, Pinned), active chips, Clear. `tag:<name>` in the query box is the tag filter. Phones:
  `Filters (n)` opens the sheet.
- **Table** (`table.runs-table`), columns: Health (`.star-strip`), Run, PR / commit, Samples, Ops ✓/✗,
  Uploaded. Rows 48 px at least, hairlines, no zebra, the row's run link fills the name.
  - **Star strip** (`span.star-strip[data-level]`, in a column 132 px wide, the width spec 14's Home rows give
    it): one 5 px star (`.strip-star`, the mark of the 2.1 table drawn in a 5 px box: starlight disc, ring with
    a 1 px stroke, diamond with its corners on the box) per sample, coloured by level and in level order clean,
    notice, dirty (the Main board), 3 px apart, 12 per row, at most two rows (12 × 5 + 11 × 3 = 93 px wide,
    13 px high). Built from `RunSummary.health.samples` (counts; no API change). Over 24 samples the strip is
    drawn to scale: 24 stars shared out by level (largest remainder, at least one star for any level with a
    sample). The strip's accessible name and title are `levelCountsText` (`18 samples: 11 clean, 6 notice, 1
    dirty`); the stars are `aria-hidden`. With `total` set (phones, Compare runs) the count follows in mono
    `--fg-muted` (`.star-strip-total`, `312`). A run that is not ready: its status badge; while parsing with a
    known sample count, that many `pending` stars (rings in `--star-none`, still; the board's "parsing" row);
    reserved for live runs, `running` stars in `--aurora` before them. A run without health: `–`.
  - **Run** cell: pin icon, the name (link), status and warning badges (`:114-125`) followed by the same marks
    slot as the run page (`span.run-marks`, empty today), the run's tags (`TagList`),
    `tag inside` badge, and the sub line `experiment exp-1 · auditor-rollback-v2 · 3 scenarios × 3 conditions ·
    k7q2m4xa`: the study role, the branch, the grid and the slug, as today (`:86-89,126-140`).
  - **PR / commit**: `#24` mono and the short sha muted. **Samples**: count. **Ops**: `✓6 ✗4` (`Counts`).
    **Uploaded**: uploader · time ago.
  - **Study groups** (`tr.runs-study-row`): `L2 study` outline badge, the study's name (link), `3 runs on this
    page`, unchanged (`:170-190`).
- **Phones**: the Health, PR and Samples columns hide; the row leads with the run's level star
  (`.run-row-lead .level-star`, 8 px, its level's mark; `sr-only` level word) in one column, and the strip
  (with `total`) moves under the name.
- **Empty project**: spec 14's `components/FirstRun.tsx` (moved from `:204-245`; this spec's runs list renders
  it), with spec 19's label `No runs yet` (drawing `first`) above its steps: the three commands (`Command`),
  the guide and connect-an-app links. No filters, no rail. Filters with no match: `EmptyState` `No runs match` (drawing
  `nomatch`), body `No runs match these filters.`, with **Clear filters**. Not a PR number: notice `“abc” is not
  a PR number, so it is ignored.` with **Clear it**.
- `WelcomeCallout` (`:381`) is removed from the runs list; spec 14's Home and projects page show it.
- Loading: a still table skeleton (eight rows). Error: `ErrorBox` with **Retry**.

### 2.4 Interventions, highlights board, search results

These keep their structure and every control; they take the new tokens, the quiet rail and the restyled table.
The facet rails stay at 721 px and over (`aside.sidebar`, `var(--w-nav)`, 216 px, hairline on the right, no
panel), and move into the filter sheet on phones, as today. Their empty places use spec 19 §2.5's labels and drawings.

- **Interventions** (`/p/:project/interventions`, `InterventionsPage.tsx:195-259`): the rail
  (`.interventions-rail`: the facets and, last, `Saved searches`), header `Interventions` with the live count
  and `Saved as <name> · watching new runs` (`.saved-as`), **Save search** (a `Popover`, `.save-search`: Name,
  `Tell me when a new run has hits`, Save), the filter bar (query `Words in a reason or text…`, Run combobox,
  Scenario, Condition; More filters: Pull request, Commit, Include replayed), the `AuditTable` and the pager.
  `AuditTable` rows: 40 px, op name mono, outcome badge, the reason in `--fg-2` (one line, ellipsis, the full
  text as title), the run and cell mono, revision, the row links to the moment (`?rev=`). Empty: `No
  interventions match` (`nomatch`) / `No interventions yet` (`first`), today's body lines under them.
- **Highlights board** (`/p/:project/highlights`, `HighlightsPage.tsx:166-282`): the rail of facets (tag, run,
  scenario, author, status), header `Highlights` with count and **Export** (`.export-menu`: Markdown, CSV, JSON
  lines, each with its one-line hint), the search `Search quotes and notes…`, **Group by** (`By tag` / `By run`
  / `Newest`), the proposals note, the groups (`.hl-group`, `.hl-group-head`) and cards (`.hl-card`: the quote
  first in the transcript's author style, the note under it, tags, place, **Open in transcript**; proposals with
  **Confirm** and **Not right**, `components/Highlights.tsx:302-307`). The quote is a person's selection of
  logged text: plain text, `--text-14`/`--lh-prose-14`, never serif. The empty board (`.hl-welcome`) keeps its
  fixed copy and gains the drawing `first`; filtered empty: `No highlights match` (`nomatch`).
- **Search** (`/p/:project/search`, `SearchPage.tsx:108-290`): the rail (Author facets; Messages kinds and saved
  searches, `.search-rail`), header `Search` with **Save search** and **Search interventions**, the search box
  (`form.search-box`, **Search** primary), the filter bar (Author select, Scenario, Condition, Agent; More: Run),
  the hits grouped by identical text (`HitGroup`), each with its place (mono) and the matched words in `mark`
  (`--accent-soft` fill, `--fg` text). `?mode=events` keeps moving to Interventions. No hits: `No messages
  match “q”` (`nomatch`). **Seam (14):** the palette searches too; this page stays the full results page the
  palette's messages row opens.

### 2.5 Compare pages

- **Compare transcripts** (`/compare`, `TranscriptComparePage.tsx`, `ComparePick.tsx`): with nothing to compare,
  the picker form (`form.compare-pick`, run › cell › epoch for A and B, the recently viewed list
  `.compare-recent-list` with `Use as A` / `Use as B`, **Compare** primary). With two sides: the two side cards
  (`.compare-side`, `.compare-title`, branch selects, `SampleTags`), **Swap A and B**, the kind `Segmented`, the
  shared start folded with **Show the shared start**, the split marker `The transcripts differ from here`, the
  two columns of compact message rows (`DiffRows`, `.diff-row`), each side's ops (`InterventionCard`). Restyle
  only: rows in the compact reading style, hairline cards for the sides. Empty: `Neither side has this
  conversation` (drawing `pair`).
- **Compare runs** (`/runs/:slug/compare`, `RunComparePage.tsx`): header `Compare runs` with **Back to the run**,
  the baseline picker (`.baseline-picker`, `.baseline-search`), the base and head cards (`.versus-base`,
  `.versus-auto`) with each run's health level as a `HealthBadge` (the run header's form) and its `StarStrip`
  (with `total`) in place of the health bar; with no base, the empty card's muted line `No earlier ready run on
  the default branch shares a scenario and condition with this run (and its name, when it has one). Pick a run
  above.` (automatic) or `Pick a run above.`; the verdict (`.verdict`: its mark and the conclusion as a word,
  `.verdict-word` `pass` / `notice` / `fail` in the mark's tone, then `2 regressions vs main` / `No regressions
  vs main`; or the info callout `No baseline` with `Without a baseline the table shows the head run's values
  only.`), the
  regressions (`.regression`, `.regression-cell`, rule in words, values, Δ, n, `fewer than 3 samples: notice
  only`), the cells table (`.compare-table`, `.compare-group-head`, `.cell-links`: `Head samples ›`, `Base
  samples ›`, `Compare transcripts ›`), **Show unchanged values (n)** (`?cells=all`). Restyle only. Empty:
  `Nothing changed` / `Nothing to compare` (drawing `pair`). The run page's baseline line (2.1) is this page's
  verdict in one line and links here.

### 2.6 Pages that only need the new look checked

No structure change. Each is checked at 1280 and 390, both themes, keyboard only, with its empty, loading and
error states, against: tokens only (no literal colours), Geist for UI, Plex Mono for identifiers and counts,
**no Instrument Serif** (nothing on these pages is authored prose), the starlight primary button (night) and
ink-navy (daylight), hairline panels at `--r-14`, dialogs at `--r-10`, the empty labels and drawings that spec
19 §2.5 lists for these pages (rows marked 18), and AA contrast (`contrast.cjs`).

| Page | Route | File | Notes |
| --- | --- | --- | --- |
| Project settings (8 sections) | `/p/:project/settings[/:tab]` | `ProjectSettingsPage.tsx`, `settings/*` | `SectionNav` keeps its sections, a list a later feature can add to ("Runners"); the Agents section becomes spec 15's page (15-I removes its branch at `ProjectSettingsPage.tsx:888`, **Seam (15)**); spec 16's scripts switch joins General (16-J); this spec restyles and sets the empty labels only |
| Site admin | `/admin`, `/admin/users`, `/admin/projects`, `/admin/feedback[/:id]`, `/admin/server` | `AdminPage.tsx`, `AdminProjectsPage.tsx`, `AdminFeedbackPage.tsx`, `SetupPage.tsx` (`AdminServerPage`) | tables restyled |
| GitHub setup | `/github/setup` | `GitHubSetupPage.tsx` | |
| Guide | `/guide`, `/guide/agents` | `GuidePage.tsx`, `GuideAgentsPage.tsx` | the guide's prose about the old run and sample pages (`GuidePage.tsx:150-214`: the health panel, chips, Compare…, the Notes rail) is rewritten to the new places; screenshots retaken (`make_guide_shots.cjs`) |
| Share-link pages | `/s/<token>…` | `SharedApp.tsx` | the run and sample variants are 2.1 and 2.2; the banner and frame are spec 14's |
| OAuth consent | `/oauth/consent` | `ConsentPage.tsx` | stands alone, no sidebar |
| First-run setup | `/setup` | `SetupPage.tsx` | stands alone, no sidebar |
| Tokens | `/settings/tokens` | `TokensPage.tsx` | the new token's one-time value in mono with copy |
| Notification settings | `/settings/notifications` | `NotificationSettingsPage.tsx` | `table.prefs-table` |
| My feedback | `/settings/feedback` | `MyFeedbackPage.tsx` | |
| Request a project | `/projects/new` | `RequestProjectPage.tsx` | |
| Judge audit pages | `/p/:project/review/:audit[/:item]` | `JudgeAuditPage.tsx` | **Seam (17)** owns the pages; the item's transcript is this spec's blind frame (2.2) |
| Dev kit | `/dev/kit` | `DevKitPage.tsx` | gains the star mark (every `data-mark`), the star strip, the level star and the branch path as sections |
| Not found | `*` | `NotFound.tsx` | `Nothing at this address`; `ItemNotFound` sets the `away` drawing once inside (spec 19 §2.5) |

Connected apps and Connect an app (`/settings/connected-apps`, `/settings/agents/connect`) are spec 15's; the
inbox is spec 14's.

### 2.7 Fixed copy

| Where | Copy |
| --- | --- |
| Counted header labels | `samples`, `clean`, `notice`, `dirty`, `auditor ops applied / rejected` (phones `ops ✓ / ✗`); reserved: `<n> of <N>`, `running` |
| Count button names | `Show only the <n> <level> samples`, `Show every sample` |
| Grid toolbar | `<n> shown` |
| Baseline line | `<n> regressions vs <ref>`, `1 regression vs <ref>`, `No regressions vs <ref>`, `No baseline run`, `No comparable baseline`, `Compare with <ref>`, `Compare`, `Pick a baseline`, `Comparison unavailable`, `Retry` |
| Callouts | `This run could not be parsed`; `Re-parsing this run failed`, `It still shows the data from its previous parse.`; `This upload stalled`, `Nothing has arrived for over an hour, so it was probably interrupted. <You can / <uploader> can / Its uploader can> resume it by running the same cosmos upload again; an abandoned upload is deleted automatically.`; `This run is <status>. The page refreshes when it is ready.` |
| Grid view button | `Coloured by health`, `Coloured by score`, `Coloured by score: <measure> of <target>`, `Coloured by ops` |
| Readout at rest, health | `Size: branches · caption: epoch, ops applied / rejected` (Inspect runs: `Size: branches · caption: sample id, epoch`) |
| Readout at rest, score | `Score: ● pass · ◉ fail · otherwise its value`; with a measure `<measure> of <target>: ● true · ◉ false · – incomplete · otherwise its value`; loading `Loading the values…`; failed `The values could not be loaded.`; none `No sample has a value of <measure>.` |
| Readout at rest, ops | `Ops: ◉ a rejected op · ● applied only · dim none · caption: applied / rejected` |
| Grid caption (hidden) | `<n> samples by <rows> and <columns>. Arrow keys move between samples; Enter opens one.` |
| Pick bar | `Tick two samples to compare (1 of 2)`, `Compare`, `Cancel` |
| Aside headings | `Needs a look`, `Health rules`, `Finding · from the run's files`, `Findings · <n> · from the run's files`, `Made by this run` (spec 16), `Comments` (share links, spec 15's list; drawn under the tab panel) |
| Study door | `<study name>`, `Review them blind` |
| Needs a look | `<n> sample(s)`, `<n> warning(s)`, `parse warnings`, `+<n>`, `Show fewer`, `Step through ›`, `Show them`, `Show <n> more`, `Ignored by rules: …`, `Nothing flagged`, `Checked: errors, limits, incomplete scores, parse warnings, rejected and off-seat ops.` |
| Findings overflow | `+<n> more in Details`, `more`, `less` |
| Findings veil (audit run, reviewing blind; spec 17's `Veil`) | `Shows the auditor's conclusions`, `Show the findings`, and the `Veil`'s own `Continue blind review` |
| Thread card | `on <anchor>`, `Open the thread · <n> replies · <time>` |
| Details sections (run) | `Health`, `Parse warnings`, `Findings`, `Run`, `Tags`, `None`, `Show the upload manifest`, `Factors` |
| Details sections (sample) | `Health`, `Scores`, `Sample`, `Branch <key>`, `Authors`, `Agents`, `Metrics`, `Store` |
| Under the thread list (sample) | `Highlights here` |
| Sample crumbs | `Sample <n> of <N>` |
| Outcome labels | `Score` / `Scores`, `Answer`, `Ops`, `Adopted`, `across <n> branches`, `+<n> more`, `stopped · <limit>`, `error` |
| What to read | `Channel` / `Model chat` / `One agent` (narrow and phones `Channel` / `Chat` / `Agent`) |
| View options | `View options`, `Auditor events`, `Replayed ops` |
| Branch path | `All <n> branches`, `<n> more` (after the git-branch icon), `Forked from <branch> at r<n>`, ` · the auditor: `, `Root branch`, ` · ended: <reason>`, `shared #<a>–#<b>`, `more`, `less`, `Show every branch on the path` |
| Branch facts | `<n> messages`, `ops <a> / <r>`, `<n> auditor turns`, `+<n> replayed ops hidden (show)`, `hide <n> replayed ops`, `<n> messages in <agent>'s own conversation` |
| Tool calls | `Show arguments`, `Show all (<n> lines)`, `Show less` |
| Rewrite label | `Auditor rewrite · <recipients> saw:`, `Auditor rewrite · every recipient saw:`, `replayed from the parent branch` |
| Thread marker | `Thread · <n> replies · <names>`, `Resolved thread · <names>`, `+<n>` |
| Message actions | `Highlight`, `Copy link`, `Copy range link`, `Comment`, `Tag` |
| Auditor rows | `op`, `auditor`, `seat turn`, `Details`, `Shown data`, `<n> quiet wakes` |
| Run ⋯ | `Compare two samples…`, `Reproduce…`, `Open report`, `Show the upload manifest`, `Download files`, `Add a tag…`, `Search this run`, `Interventions of this run` |
| Sample ⋯ | `Compare with…`, `Share this branch…`, `Reproduce…`, `Copy link`, `Add a tag…` |
| `?` overlay, group "Run grid" | `← → ↑ ↓` `Move between samples on the grid`; `Home End` `First or last sample of the row`; `Enter` `Open the sample` |
| Runs list | `Pull requests`, `All runs`, `Commits in #<n>`, `No pull requests yet.` and the rest unchanged |
| Empty places | spec 19 §2.5's labels and drawings for every place marked 18, with today's lines as the body |

Everything else on these pages is either authored (with its byline), a count, a label or a mark.

## 3. Where every existing feature goes

### 3.1 Run page

| Today | Where (file:line) | After |
| --- | --- | --- |
| Crumbs project › Runs › study › run (#PR) | `RunPage.tsx:890-923` | crumb row `Runs / [study /] name`, PR chip after the name; project in spec 14's sidebar |
| Title, status badge, health badge | `:698-705` | crumb row h1, status badge, `HealthBadge` |
| Pin toggle | `:362-380`, `:706` | header action (unchanged) |
| Compare… › With the baseline run | `:398-408`, `:710` | baseline line link; palette `Compare this run with main` |
| Compare… › Two samples of this run… | same | ⋯ › Compare two samples…; palette |
| Share | `:711` | header action (unchanged) |
| ⋯ Reproduce… | `:680` | ⋯ (unchanged); palette |
| ⋯ Open report (new tab) | `:576`, `:681` | ⋯ › Open report via `reportHref()` (spec 16's view); shelf; Files tab |
| ⋯ Upload manifest | `:682` | ⋯ › Show the upload manifest; Details › Run |
| ⋯ Download files | `:683` | ⋯ (unchanged) |
| ⋯ Search this run, Interventions of this run | `:687-689` | ⋯ (unchanged); palette |
| Meta line (sha, branch, uploader / CI, time, size, frameworks, uncommitted) | `:510-541` | meta line (unchanged items); Details › Run; phones: Details only |
| Run tags row and its Tag button | `:459-467`, `:718` | tags line under the counted header at every width (`.run-tags`); Details › Run › Tags; ⋯ › Add a tag… (`AddTagDialog`); palette |
| Reproduce dialog, Manifest dialog | `:719-720` | unchanged |
| Parse failed, re-parse failed, stalled, pending callouts | `:721-736` | under the header band, same facts (who can resume, abandoned uploads deleted) |
| Parse warnings disclosure (`#run-warnings`) | `:315-339`, `:727` | Needs a look row; Details › Parse warnings (`#run-warnings`, opened by the hash) |
| Health panel: level, counts, bar | `HealthPanel.tsx:61-85` | counted header; health badge; Details › Health |
| Health panel: Compare with baseline | `:76-78` | baseline line |
| Health panel: Rules | `:79-81` | Needs a look heading link `Health rules`; Details › Health; palette |
| Health panel: flags with severity, hint, samples, "N more" | `:20-41`, `:92-123` | Needs a look rows (severity word, hint title, samples, `+n`); Details › Health |
| Health panel: no flags line | `:86-90` | Needs a look empty state |
| Health panel: ignored flags | `:125-129` | Needs a look footer; Details › Health |
| `#health` anchor (CI check link) | `RunPage.tsx:572-575` | scrolls to `section#health.needs-look` |
| Tabs Samples / Results / Interventions / Files | `:633-652`, `:740` | tab row (unchanged rules), sticky |
| Grid health chips (All / dirty / notice / clean) | `:441-456`, `:755` | counted header buttons (run-wide counts); active level chip in the grid toolbar |
| Tag filter (select, chip) | `:470-492`, `:756` | grid view panel (select); grid toolbar (active chip) |
| Narrowed cell chip | `:750-754` | grid toolbar (unchanged), plus `<n> shown` |
| Legend | `:757-783` | the readout's resting text |
| Colour by | `:784-796` | grid view panel |
| Score shown, Target agent | `:797-817` | grid view panel |
| Grid rows / columns | `:818-830` | grid view panel |
| Factor note | `:239-252`, `:835` | under the grid; Details › Factors |
| Sample grid and chips | `:48-225` | the constellation (stars); stacked list on phones |
| Cell dirty rail | `:205-210` | `data-worst` mark on the row header, hidden text kept |
| Pick mode, pick bar | `:411-438`, `:746-748` | unchanged in function, star checkboxes |
| Grid loading line, empty and filtered-empty states | `:836-864` | still skeleton; spec 19's label for no samples; today's lines for not-ready and filtered |
| Results tab (with Audit this judge…) | `run/ResultsTab.tsx` | unchanged, restyled; palette `Audit this judge` |
| Interventions tab | `:293-313` | unchanged, restyled |
| Files tab | `:254-290` | unchanged table; report, image and markdown rows open spec 16's views via `reportHref()`; a veiled file of a study's audit run is listed without a link (spec 17) |
| Findings panel | `:341-359`, `:876` | aside › Findings (two, `#finding-<i>`); Details › Findings (all); on a study's audit run, spec 17's `Veil` while the viewer reviews the study blind |
| Run comments (also on share links with comments) | `:877` | members: side panel › Threads (spec 15) and aside › newest thread; share links: spec 15's inline `section.thread-list`, placed in the aside |
| Keys `g s`, `g i` | `:549` | unchanged |
| Not found page | `:926-946` | unchanged |
| Polling while pending | `:565-570` | unchanged |
| (new) | | study door on an audit run; shelf "Made by this run"; `#finding-<i>` anchors |

### 3.2 Sample page

| Today | Where (file:line) | After |
| --- | --- | --- |
| Triage bar | `SamplePage.tsx:207-265` | unchanged, restyled, not sticky |
| Crumbs project › Runs › run #PR › cell | `:288-305` | `run #PR / Sample n of N`; project and Runs in the sidebar |
| Title scenario / condition / epoch | `:339-348` | unchanged, mono 20 |
| Meta line (task, sample id, model, recorded by) | `:349-366` | Details › Sample |
| Position ‹ n of N › | `:169-198`, `:370` | crumb `Sample n of N` and the previous / next icon links |
| Compare with… | `CompareWith.tsx:145-166`, `:372` | ⋯ › Compare with… (dialog); palette |
| Share | `:373` | header (unchanged); `s`; palette `Share this sample` |
| Copy link (shared page) | `:374` | header (unchanged) |
| ⋯ Reproduce…, Copy link | `:311-330` | ⋯ (unchanged); palette |
| Factor badges row | `:379-387` | inline after the title |
| Sample tags row and its Tag button | `:388`, `:417-425` | tags line (when tagged, every width); ⋯ › Add a tag… (`AddTagDialog`); palette |
| Outcome strip | `OutcomeStrip.tsx:124-193` | outcome line (same items, same order; Ops counts become links) |
| Error callout | `SamplePage.tsx:479-485` | unchanged |
| Tabs and `1`–`5` | `:395-414` | sample bar (unchanged rules) |
| Branch select | `TranscriptTab.tsx:1008-1018` | branch path nodes and `All n branches` menu; `[` `]` |
| View segmented | `:258-273`, `:1019` | `What to read` in the sample bar's slot (inline in a blind frame) |
| Auditor events, Replayed ops toggles | `:964-976`, `:1020-1028` | View options popover (all widths); palette |
| `? Keys` button | `:1030-1034` | removed; `?`, palette, account menu (spec 14) |
| Rail sheet buttons Notes (n) / Details | `:342-355`, `:1036`, `:1153` | members: side panel (spec 14), ⌘J; share links: unchanged rail and sheet |
| Phone health banner | `:316-338`, `:1038` | removed; the outcome line keeps health first on phones |
| Agent chips | `:277-312`, `:1039` | unchanged under the sample bar |
| Branch strip: fork, ended, shared range, children, counts | `:1040-1074` | branch path, fork line, branch facts |
| Share branch | `:998`, `:1072` | ⋯ › Share this branch…; palette |
| Loading note for long transcripts | `:1081-1085` | unchanged |
| Range bar (Copy link, Comment, Highlight, Share…, Clear) | `:216-242`, `:1086-1112` | unchanged, floating style |
| Message card: seq link, author chip, route, rev | `MessageCard.tsx:146-162` | name line: avatar and coloured name (the authorship mark), route, rev, seq; `AuthorChip` kept for compact rows |
| Message actions: copy, highlight, comment, tag | `:163-168`; `TranscriptTab.tsx:681-697` | hover / focus actions; always on touch |
| Message comment button with count | `CommentPanel.tsx:21-34` | thread marker (`ThreadMarker.tsx`) or the Comment action |
| Message tags | `MessageCard.tsx:170` | unchanged |
| Highlight margin and marks | `:102-116`, `:171` | gutter margin; marks unchanged |
| Provenance row | `:172` | unchanged |
| Replayed note | `:173`; `TranscriptTab.tsx:512-532` | unchanged |
| Prompt folding, repeats, long text | `MessageCard.tsx:134-194` | unchanged |
| Tool calls (arguments always shown) | `:195-212` | call line; `channel_post` text shown as text; arguments in full when the message has no text, else 3 lines and Show all |
| Rewrites | `:40-66`, `:213` | rewrite box with struck original (when every recipient saw it) |
| Intervention, auditor turn and quiet cards | `EventCards.tsx:39,127,155` | boxless event rows; the auditor's words in Geist 14 after the violet mark |
| `?rev=` landing, `#msg-n`, `#msg-a-b` | `TranscriptTab.tsx:429-436`, `:452-472` | unchanged |
| Selection highlighter | `:1136`; `Highlights.tsx:63-125` | unchanged |
| Highlight dialog | `:1160` | unchanged |
| Notes tab: comments | `:856-879` | members: side panel › Threads (spec 15); share links: rail › Notes (spec 15's read-only list) |
| Notes tab: highlights | `:883-907` | side panel › Threads › Highlights here under the thread list (`#sample-highlights`, `threadsAfter`) |
| Details tab blocks | `SideRail.tsx:181-201` | side panel › Details (`SampleDetails`, same blocks); share links: rail › Details |
| Empty transcript states | `TranscriptTab.tsx:1141-1151` | spec 19 label, today's lines as body |
| Blind frame (judge audits; spec 17's run frame) | `:357-372`, `:1155-1159`; `JudgeAuditPage.tsx:381` | 2.2 "Blind frame": controls inline, branch path with blind hrefs, aside as today |
| Shortcuts (all) | `SamplePage.tsx:126-166`; `TranscriptTab.tsx:827-852` | unchanged |
| Recently viewed noting | `SamplePage.tsx:281-283` | unchanged; also writes `cosmos:last-sample:<run>` |
| Branches, Diff, Exposure, Timeline tabs | `pages/sample/*Tab.tsx`, `AgentLanes.tsx`, `components/DiffRows.tsx` | unchanged, restyled |

### 3.3 Lists and compare pages

| Today | Where | After |
| --- | --- | --- |
| Runs list at `/p/:project` | `App.tsx:111` | `/p/:project/runs` (spec 14 route and redirect) |
| PR rail and commits | `RunsPage.tsx:366-378`, `:43-69` | rail (unchanged, quieter) |
| Health column (glyph, bar, counts) | `:72-83` | star strip |
| Phone row lead glyph | `:103-112` | level star |
| Run cell sub line (study role, branch, grid, slug) | `:86-89`, `:126-140` | unchanged items |
| Filter bar, health chips, more filters, active chips | `:278-401` | unchanged; keys from spec 14's `RUNS_KEYS` |
| Study groups | `:170-190` | unchanged |
| First run panel | `:204-245` | unchanged (spec 14 moves the component), label `No runs yet` |
| Welcome callout | `:381` | removed here; spec 14's Home and projects page |
| Bad PR callout | `:382-389` | unchanged |
| Pager | `:438` | unchanged |
| Interventions: facets, saved searches, save, filters, table, pager | `InterventionsPage.tsx:150-259` | unchanged, restyled |
| Highlights: facets, export, search, group by, proposals, cards, edit, welcome | `HighlightsPage.tsx:27-282`; `components/Highlights.tsx` | unchanged, restyled |
| Search: rail, save search, Search interventions, box, filters, hits | `SearchPage.tsx:108-290`; `SearchShared.tsx` | unchanged, restyled; palette is the quick path (14) |
| Compare transcripts: picker, sides, tags, swap, kind, shared start, split | `TranscriptComparePage.tsx`, `ComparePick.tsx` | unchanged, restyled |
| Compare runs: picker, cards, verdict, regressions, cells, Show unchanged | `RunComparePage.tsx` | unchanged; cards use star strips |

## 4. API, database, CLI, configuration

### 4.1 Schema (built by package 00-schema)

None. This spec adds no table, column, type, default, index, constraint or enum value, and no migration file;
it takes no revision in the chain 0024 (14), 0025 to 0027 (15), 0028 to 0030 (16), 0031 (17). Package 00-schema
has nothing to build from this spec. No package of this spec edits `src/cosmos/models.py` or adds a migration.
The live-runs thread's fields that the reserved states read (below) come with its own migrations from 0032.

### 4.2 Endpoints the pages read

- **API:** none new or changed by this spec. The pages read:
  - run page: `GET /api/runs/{slug}` (with spec 17's `files[].veiled`, 17-H); `GET /api/runs/{slug}/compare?base=auto` for the baseline
    line (unchanged; never requested on a share link; 409 shows `No comparable baseline`);
    `GET /api/runs/{slug}/samples?values=` (score colouring, unchanged); `GET /api/projects/{slug}` (grid
    settings); spec 15's `GET /api/threads?run=<slug>` (newest thread card, members; `ThreadSummary` with
    `mentions_me`, `first`, `comments`, `last_at`, `live`); spec 16's `GET /api/runs/{slug}/reports`
    (`{items, total}`, the shelf); `GET /api/projects/{slug}/studies` with spec 17's `seen` on each row (study
    door and the Findings veil, audit runs only); spec 17's `POST /api/studies/{slug}/reveal` through its
    `Veil`;
  - sample page: today's calls, plus spec 15's `GET /api/threads?sample=<id>&status=all` for the thread
    markers (`status`, `comments`, `participants`, `live`);
  - share pages: spec 15's `GET /api/shared/{token}/comments` (through its list) and spec 16's shared shelf
    (only when the link has `include_files`);
  - runs list: `GET /api/runs` (the strip uses `health.samples`).
- **Live runs (reserved):** `starMark` and the counted header accept a sample status (`pending | running |
  done | failed`) and an expected sample count; `RunStatusBadge` accepts the proposed run status `running`
  (drawn still in `--aurora`). The live-runs thread adds the fields (from migration 0032). Nothing in today's
  API carries them, so nothing renders differently now.
- **CLI, configuration:** none.
- Because this spec adds nothing to `api.ts`, `smoke_stack.py` needs no new endpoint check (specs 14 to 17 add
  theirs).

## 5. Web

### 5.1 Routes

No route of this spec changes. **Seam (14):** the runs list moves from `/p/:project` (`App.tsx:111`) to
`/p/:project/runs`; spec 14 defines `runsPath(slug, query?)` and `RUNS_KEYS` in `lib/projects.ts` (14 §5.1;
14-B is their only owner). This spec's packages import them after 14-B lands and switch these call sites:
`runCrumbs` and the sha link (`RunPage.tsx:518,895-907`), the PR chip (`:898`), `SamplePage.tsx:161,289-290`,
`RunComparePage`'s crumbs (through `runCrumbs`), `TranscriptComparePage.tsx:207`, `HighlightsPage.tsx:260`
("Open a run"); `RunsPage.tsx` imports `RUNS_KEYS` and deletes its `KEYS` (`:25`). `JudgeAuditPage.tsx:49` is
spec 17's. Spec 16 adds `/runs/:slug/reports/*` (its rows in `App.tsx` and `pages/SharedApp.tsx`).

### 5.2 Components and files

New:

- `web/src/lib/stars.ts` (pure): `starMark(sample, colour, scored, status?)` → `{mark, colourToken}` (the
  2.1 table, `pending` and `running` first); `starStep(branches)` → 1–4; `starName(sample, …)` (the accessible
  name); `stripStars(counts, max = 24)` → `{levels: HealthLevel[], total, scaled}`; `density(samples, cellMax)`
  → `"labelled" | "compact"`; `moveFocus(layout, from, key)` → the next star index for the arrow keys;
  `arrivalBucket(i, n)` → 0–7; `sampleLabel` (moved from `HealthPanel.tsx`). Tests in `lib/stars.test.ts`.
- `web/src/components/Stars.tsx`: `StarMark` (props `mark`, `step: 1|2|3|4`, `size?: "grid" | "strip" |
  "level"`), `StarStrip` (props `counts`, `level`, `max = 24`, `total?: boolean`, `pending?: number`,
  `running?: number`; used by the runs list, Compare runs, spec 14's Home rows and spec 16's run unfurl
  block), `LevelStar` (one 8 px star for a level).
- `web/src/styles/pages/stars.css`: the marks, strips and level stars (all shapes as CSS on spans; no SVG).
  14-B's scaffold creates it empty with its layer wrapper and its `index.css` import; 18-A fills it.
- `web/src/pages/run/StarGrid.tsx`: the constellation (table and stacked variants), roving focus, group dim,
  readout, pick mode, arrival, the selected star (`useLiveSlot`). Props: `{ samples, layout, grid, choice,
  level, narrowed, pick, colour, scored, tag, selected, arrival, onReadout }` (today's `SampleGrid` props plus
  `selected`, `arrival` and `onReadout`).
- `web/src/pages/run/GridView.tsx`: the grid view popover (Colour by, score pickers, axes, tag).
- `web/src/styles/pages/grid.css`: the constellation's rules (tiles, densities, stacked phone variant, dim and
  lit classes, the readout). 14-B's scaffold creates it empty with its import; 18-B fills it.
- `web/src/pages/run/RunBand.tsx`: crumb row, counted header, tags line, meta line, baseline line slot,
  callouts.
- `web/src/pages/run/BaselineLine.tsx`.
- `web/src/pages/run/NeedsLook.tsx`: the Needs a look section (replaces `HealthPanel.tsx`).
- `web/src/pages/run/RunAside.tsx`: study door, Needs a look, Findings (with spec 17's `Veil` on a study's
  audit run while the viewer reviews blind), the shelf slot, the newest thread; on share links the shelf (with `include_files`),
  the slot for spec 15's read-only list, and the Details sections.
- `web/src/pages/run/RunDetails.tsx`: the run's `DetailsSection`s (pure: takes the run and callbacks).
- `web/src/lib/runAside.ts` (pure): `pickThreadCard(items: ThreadSummary[])` (the ruling's choice: newest
  `mentions_me`, else newest open), `studyDoor(run, studies)` (shown or not, from spec 17's `canReviewBlind` on the row's `blind`,
  `claim_count` and `claims_answered`), `findingsState(run,
  studies)` → `"open" | "wait" | "veiled"` (`wait` while a study's audit run has no studies list yet,
  `veiled` while its row's `seen` is false, else `open`); tests in `runAside.test.ts`.
- `web/src/pages/sample/BranchPath.tsx`: the branch path, the branch menu, fork line and branch facts;
  `web/src/lib/branchPath.ts` (pure: the ancestor path, the collapse above five, the children tail) and
  `branchPath.test.ts`.
- `web/src/pages/sample/SampleDetails.tsx`: the sample's Details sections as a **pure** function and
  component: `sampleDetails({sample, seat, legendSource, branchFacts, onAgent, onLeave, tab, interim?}) →
  DetailsSection[]` (from `SideRail.tsx`'s `DetailsPanel`; `interim` is the Highlights here node listed as a
  Details section until 18-K removes the parameter, 2.2); it renders against a fixture without
  `TranscriptTab`, and the share rail renders the same sections. `HighlightsHere` (same file): the
  `section#sample-highlights` node passed as `threadsAfter`, wrapping `HighlightsBlock`.
- `web/src/pages/sample/side.ts`: `useOpenSide()` → `openSide(tab: PanelTab, target?: string)`, the same
  signature as spec 14's `openPanel` (a Details section id, an element id inside the Threads tab such as
  `sample-highlights`, or a thread key from `threadKey`). On a members' page it calls `openPanel(tab,
  target)`; on a share link it drives the share rail through `RailContext` (`rail.ts`, kept for share links),
  mapping `threads` to the rail's Notes tab and scrolling to the section itself.
- `web/src/pages/sample/ThreadMarker.tsx`: the message thread marker (moved out of `CommentPanel.tsx`'s
  `MessageCommentButton`, so `CommentPanel.tsx` can be deleted); its rules move to `pages/transcript.css`.
- `web/src/pages/sample/CompareWithDialog.tsx` (from `CompareWith.tsx`, the same choices in a `Dialog`).
- `web/src/lib/toolCalls.ts` (pure): `callText(call)` (a `channel_post`'s string `message`, else null),
  `argLines(call)`, `foldArgs(lines, hasText)`; tests in `toolCalls.test.ts`.

Changed:

- `pages/RunPage.tsx` (composes the new parts; `SampleChip`, `SampleGrid`, `HealthChips`, `CompareMenu`,
  `RunTags`, `Findings`, `Warnings` move out or go), `pages/run/ResultsTab.tsx` (restyle; registers `Audit this
  judge`), `pages/SamplePage.tsx` (header band, sample bar and slot, `usePanel` on non-transcript tabs,
  `useStickyTop`, writes `cosmos:last-sample:<run>`), `pages/sample/TranscriptTab.tsx` (toolbar into the slot,
  branch path, rail only on share links, `usePanel` on the Transcript tab, no `CommentPanel` on members' pages,
  blind frame), `pages/sample/
  OutcomeStrip.tsx` (`openSide`, Ops links, phone fold), `pages/sample/CompareWith.tsx` (menu content reused by
  the dialog), `pages/sample/Highlights.tsx` (margin in the gutter), `pages/sample/HealthBlock.tsx`,
  `SideBlocks.tsx` (section ids), `pages/sample/SideRail.tsx` (share links only; `DetailsPanel` replaced by
  `SampleDetails`), `pages/sample/stickyTop.ts` (sets `--reading-top: 0px` when no `header.topbar` exists;
  measures the sample bar), `components/MessageCard.tsx` (name line, avatar, tool calls; `AuthorChip` and its
  signature kept), `components/EventCards.tsx` (boxless rows; `InterventionCard`, `AuditorTurnCard`,
  `QuietTurns` props unchanged), `components/DiffRows.tsx` (compact style), `components/Badges.tsx` (gains
  `StatusDot`, moved from `SideRail.tsx`), `components/Tags.tsx` (exports `AddTagDialog`: props `{project,
  targetType, targetId, label, open, onClose}`, the same `AddTagForm` body inside a kit `Dialog` with class
  `tag-add-dialog`; `AddTag` unchanged), `pages/RunsPage.tsx` (`RUNS_KEYS`, `FirstRun`, no `WelcomeCallout`),
  the run and sample ⋯ menus (`usePageOverflowActions()` after their own items, 14 §5.5),
  `pages/RunComparePage.tsx` (strips in the cards), `lib/grid.ts` (`opsTone`, `scoreMark`, `valueMark` feed
  `starMark`; `gridColours` unchanged), `lib/keys.ts` and `components/Shortcuts.tsx` (below, hunks after
  14-C), the page styles listed in section 10. Every page this spec ships puts spec 19's `useArrival(ready,
  key)` class on the element that replaces its placeholder (key: the run's slug, the sample's id; never a tab).
- `lib/keys.ts`: `ShortcutGroup` gains `"Run grid"`. `Shortcut` becomes a union: an action row `{keys, action,
  label, group, join?, pages?}` or a display row `{keys, display: true, label, group, join?, pages?}` (no
  `action`). `pages?: ("run" | "sample")[]` limits a row to pages of that kind. The three "Run grid" rows are
  display rows with `pages: ["run"]`. `SHARED_ACTIONS` is unchanged.
- `components/Shortcuts.tsx`: `GROUPS` gains "Run grid" after "Samples". `ShortcutHelp` takes the page kind
  (from the route: `/runs/` and `/s/…/runs/` are `run`, `/samples/` are `sample`) and lists a row when its
  `pages` is unset or includes the kind; on share pages it keeps display rows and filters action rows by
  `SHARED_ACTIONS`, as today (`Shortcuts.tsx:190`). Grid keys are handled by `StarGrid` on focus, not by the
  shortcut table.
- `pages/NotFound.tsx`: `ItemNotFound` passes `drawing="away"` once inside (spec 19 §2.5), so every caller
  (`RunPage`, `SamplePage`, spec 17's pages) gets it; titles lose their full stop; `NotFound` reads `Nothing at
  this address`.
- `web/src/styles/tokens.css` (a hunk, appended after spec 19-A's blocks): a block "run grid stars (spec 18)"
  in each theme block (both dark blocks identical): `--star-clean` (→ `var(--accent)`: starlight at night, ink
  in daylight), `--star-pass` (→ `--health-clean`, green, for the score colouring's explicit pass mark),
  `--star-notice` (→ `--health-notice`), `--star-dirty` (→ `--health-dirty`), `--star-none` (night `#56628F`,
  daylight `#7C859E`; at least 3:1 on `--bg` and `--surface`), `--star-1`…`--star-4` (8, 11, 14, 16 px),
  `--star-strip` (5 px), `--agent-1-soft`…`--agent-6-soft` (`color-mix(in srgb, var(--agent-N) 16%,
  transparent)`, both themes; they follow spec 19's `--agent-1`, apricot `#ff9b57` at night and `#b4460c` in
  daylight, and `--agent-2`…`--agent-6` unchanged). `--star-running` is not added: a running star uses
  `--aurora`. No glow token (spec 19's `--glow-star` is used) and no selection tint (`--surface-selected` is
  used).
- `web/src/styles/index.css`: no edit by this spec. 14-B's scaffold hunk adds the imports of `pages/stars.css`
  and `pages/grid.css` and creates both files empty (14 §5.2).

Deleted: `pages/run/HealthPanel.tsx` (`sampleLabel` moves to `lib/stars.ts`). `pages/sample/CommentPanel.tsx`
and `components/Comments.tsx` are deleted by package 18-K, once 18-C and 18-E use spec 15's components and
nothing imports them. `SideRail.tsx` and `rail.ts` stay for share links.

### 5.3 State and data flow

- **Panel contract (Seam 14).** This spec calls spec 14's `web/src/lib/sidePanel.ts` exactly as 14 §5.5
  writes it:

  ```ts
  export interface TranscriptFacts {
    messages: Map<number, Message>; kind: MessageKind; loaded: boolean; transcriptSize?: number;
    agent?: string | null; onJump: (seq: number, to?: number) => void;
  }
  export function usePanel(p: {
    kind: PanelKind; scope: PanelScope; context: AskContext; targets?: ThreadTarget[];
    details?: DetailsSection[]; threadsLead?: ReactNode; threadsAfter?: ReactNode;
    transcript?: TranscriptFacts; hold?: ReactNode; defaultOpen?: boolean;
  }): void;
  export function openPanel(tab: PanelTab, target?: string, opts?: { ask?: PendingAsk }): void;
  export function closePanel(): void;
  ```

  This spec sets `threadsAfter` and `transcript` on the sample page's Transcript tab and never sets
  `threadsLead`, `hold` or `defaultOpen`. `target` is a Details section id, an element id inside the Threads
  tab, or a thread key (`<target_type>:<target_id>`, from spec 15's `threadKey`); this spec passes no separate
  section or thread arguments. Section ids this spec registers: run `run-health`, `run-warnings`,
  `run-findings`, `run-meta`, `run-factors` (with `finding-<i>` elements inside `run-findings`, which the page
  scrolls to after opening the section); sample `sample-health`, `sample-scores`, `sample-meta`,
  `sample-branch`, `sample-authors`, `sample-agents`, `sample-metrics`, `sample-store`,
  `sample-panel-<name>`; and `sample-highlights`, the Highlights here section under the thread list. Until
  14-D lands, 18-D and 18-E build against 14-B's stubs of these signatures.
- **Run page:** `reader.run(slug)` as today; the baseline comparison, the threads list, the reports and (audit
  runs) the studies list load after it, each on its own, members only. The `Veil`'s `onShown` loads the run
  and the studies list again (the files' `veiled` flags and `seen` change together). The grid's URL keys are unchanged
  (`health`, `colour`, `score`, `target`, `grid_rows`, `grid_cols`, `scenario`, `condition`, `ids`, `tag`,
  `tab`). The selected star reads `sessionStorage` on mount; the sample page writes it on mount
  (`cosmos:last-sample:<run>` = sample id); both in try/catch. The readout is local state of `StarGrid` (hover
  and focus); the group dim is a DOM class toggle. `RunPage` calls `usePanel({kind: "run", scope: {run: slug},
  context: {type: "run", id: slug, url, label: run name}, targets: [{target_type: "run", target_id: slug,
  label: "this run"}], details: runDetails(run, …)})` on members' pages only.
- **Sample page:** unchanged data. `RailContext` stays for share links; on members' pages `openSide` calls
  `openPanel`. `SamplePage` provides `SampleBarSlot` (the slot element) and registers the panel on the four
  non-transcript tabs with `sampleDetails` (sample-level sections); `TranscriptTab` registers it on the
  Transcript tab with the full `sampleDetails` (it holds `branchFacts`, `legendSource`, `onAgent`,
  `onLeave`), `threadsAfter` (`HighlightsHere` for the branch being read), `transcript` (its loaded messages,
  view, agent, size and jump), the selection's `context` and its thread `targets`. Thread markers read
  `GET /api/threads?sample=<id>&status=all` once per sample and again when spec 15's live client says the
  sample's threads moved (`useStream("sample:<id>", refetch)` from `web/src/lib/liveStream.ts`), or after the
  viewer posts, resolves or reopens.
- **Palette actions:** registered with `usePaletteActions` from `RunPage` and `SamplePage` (and `ResultsTab`
  for `Audit this judge`); each action calls the same handler as its ⋯ item.

### 5.4 From the kit

`PageHeader`, `Crumbs`, `Tabs`, `Segmented`, `Popover`, `Menu`, `OverflowMenu`, `Dialog`, `Sheet`, `Button`,
`ButtonLink`, `IconToggle`, `FilterChip`, `FilterBar`, `FacetList`, `Select`, `Checkbox`, `Badge`, `Callout`,
`EmptyState` (with spec 19's `drawing`), `Skeleton`, `Icon` (`git-branch`, `filter`, `pin`), `Kbd`, `useToast`,
`usePhone`, `useTouch`, `Avatar` (with spec 15's `kind: "agent"`), and spec 19's `Satellite`, `useArrival`
and `useLiveSlot` (`lib/live.ts`). From other specs, outside the kit: spec 15's `ThreadList` (`readOnly`),
`threadKey` (`lib/threads.ts`), `turnSatellite` (`lib/agents.ts`), `toPlainText` and `useStream`
(`lib/liveStream.ts`); spec 16's `ReportsShelf` and `reportHref`; spec 17's `Veil`
(`components/Veil.tsx`); spec 14's `usePanel`, `openPanel`, `closePanel`, `usePaletteActions` and
`usePageOverflowActions`. No new kit component and no kit file changes: the star parts are domain components
(`components/Stars.tsx`), like `HealthBar`.

## 6. Contracts and checks

### 6.1 Class names the checks rely on

Found with a scan of every class selector in `scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs` and
`scripts/make_guide_shots.cjs` (working tree). **Kept** names keep their element and meaning; the check keeps
working once its page flow is updated (6.2).

Renamed or removed:

| Old | New | Used by (file:line) | Why |
| --- | --- | --- | --- |
| `.sample-chip` | `.sample-star` | `browser_check.cjs:330,337,614,615,1732,1733,2014,2020,2031,2037,2110,2212…`, `shell.cjs:587,649,654,659,768`, `contrast.cjs:165` | the element is a star now; old chip rules must not match |
| `.chip-names` | `.star-names` | `browser_check.cjs:2020` | same |
| `.chip-score-value` | `.star-value` | `browser_check.cjs:618,2031,2037`, `contrast.cjs:168` | same |
| `.chip-tag-where` | `.star-tag-where` | `browser_check.cjs:1732` | same |
| `.chip-notice`, `.chip-dirty` | `[data-mark=notice]`, `[data-mark=dirty]` | `browser_check.cjs:2214` | the mark is data, not a class family |
| `.chip-score-pass`, `.chip-score-fail` | `[data-mark=pass]`, `[data-mark=fail]` | `shell.cjs` colourBy (`:654`) | same |
| `.chip-pick`, `.chip-picked` | `.star-pick`, `.star-picked` | `RunPage.tsx:147` (PickBar focus query) | same |
| `.sample-error`, `.sample-limit` (on chips) | `.star-error`, `.star-limit` | styles only | same |
| `.cell-dirty` | `td[data-worst=dirty]` | styles only | same |
| `.health-icon` inside a grid chip | none (`[data-mark]` instead) | `shell.cjs:659` | check becomes "no star coloured by score has a health `data-mark`" |
| `.grid-table tbody tr` (phones) | `.grid-stacked h3` | `shell.cjs:759-761` runFold | the phone grid is a stacked list |
| `section.health-panel`, `.health-panel` | `section#health.needs-look` | `browser_check.cjs:333,2055,2056,2204,2205,2227`, `shell.cjs:632,640,758` | the panel is gone |
| `.health-title` | `.needs-look-title` | `shell.cjs:635` | same |
| `.health-actions` | `.baseline-line` (link `a.baseline-compare`) | `browser_check.cjs:334,2228` | Compare moved to the baseline line |
| `.flag-row`, `.flag-label` (run page) | `.look-row`, `.look-label` | `browser_check.cjs:2055,2056,2204,2208`, `shell.cjs:632,758` | new row structure; `.flag-row` stays inside Details › Health and on the sample's Health block |
| `.flag-sample` | `.look-sample` | `browser_check.cjs:2217`, `shell.cjs:640` | same |
| `.health-badge` in the run's panel | the crumb row `.health-badge`; `.run-counts[data-level]` | `browser_check.cjs:2206` | the level shows in the crumb row |
| `.grid-toolbar .health-chips .filter-chip` | `.run-counts .run-count` | `browser_check.cjs:2210` | the counts are the filter |
| `.grid-colour` (in the toolbar) | `.grid-view-panel .grid-colour` | `browser_check.cjs:2028`, `shell.cjs:650,769` | inside the grid view popover; open `.grid-view > summary` first |
| `.run-compare-menu`, `.run-compare-panel` | ⋯ menuitem `Compare two samples…`; `.baseline-line` | `browser_check.cjs:2552`, `shell.cjs:594`, `RunPage.tsx:676` | Compare… is gone from the header |
| `.run-health` (runs list) | `.star-strip` | `browser_check.cjs:2191,2199,2200` | the strip replaces the bar |
| `.run-row-lead .health-icon` | `.run-row-lead .level-star` | `browser_check.cjs:2281` | same |
| `.sample-position` | `.sample-crumb-pos` (and `.sample-steps`) | `reading.cjs:380` | position is in the crumbs now |
| `.health-banner`, `.rail-banner` | none; `.outcome-strip .outcome-item` on phones | `browser_check.cjs:2059,2143`, `reading.cjs:214,270` | the outcome line keeps health on phones |
| `.rail-bar`, `.rail-open`, `.rail-tabs`, `.sample-rail`, `.transcript-side`, `.rail-details`, `dialog.sample-sheet`, `dialog.comment-sheet` (members' pages) | spec 14's `aside.side-panel` (its tabs, its phone sheet) and `.details-sample` | `browser_check.cjs:1425,1430,1967,2143,2297-2306,2320-2330`, `reading.cjs:229-252`, `contrast.cjs:142,143,149`, `make_guide_shots.cjs:108-109` | the side panel replaces the rail on members' pages; **kept on share links** (`browser_check.cjs:289-300`, `contrast.cjs:158`) |
| `#transcript-comments` (members' pages) | spec 15's `.threads-tab` in the panel | `browser_check.cjs:1871,1872,1905,2402,2466` | threads content is spec 15's; on share links `#transcript-comments` stays (the rail's Notes) |
| `.thread .comment` in `#transcript-comments` (share links) | shared sample `#transcript-comments .thread-list.is-readonly .thread-view .comment`; shared run `section.thread-list.is-readonly[aria-label=Comments] .thread-view .comment` (spec 15's read-only list, 15 §6.1) | `browser_check.cjs:291,296` | spec 15's inline list replaces today's panel |
| `.keys-hint` | none (press `?`) | `reading.cjs:309` | the button is removed |
| `.branch-strip` | `.branch-path` (counts in `.branch-facts`) | `browser_check.cjs:1956` | the strip becomes the path |
| `.toolbar-branch` select | `.branch-menu` (kit `Menu`) | styles only | the path replaces the select |
| `.compare-popover`, `.compare-menu`, `.compare-with-panel` | `dialog.compare-with-dialog` | `browser_check.cjs:286,2534,2535,2538`, `contrast.cjs:139` | Compare with… opens from ⋯ (`:286` asserts its absence on share links: the selector becomes `dialog.compare-with-dialog, .repro-popover`) |
| `.msg-comments span` (the count) | `.msg-comments-count` | `browser_check.cjs:1882,1888` | the marker has more text now |
| `.msg-comments` as the comment button on a message without a thread | `.msg-comment` (Comment action); `.msg-comments` is the marker only | `browser_check.cjs:1884,2306` | the action and the marker are two controls |

Kept (element and meaning unchanged): `run-head`, `page-head`, `head-actions`, `crumbs`, `page-header-meta`,
`run-tags`, `run-tabs`, `run-pin-toggle`, `grid-table`, `grid-corner`, `grid-wrap`, `grid-toolbar`,
`grid-legend`, `grid-factors`, `grid-cell-chip`, `grid-tag-chip`, `pick-bar`, `results-*`, `file-table`,
`file-path`, `meta-badge-factor`, `health-chips` (runs list), `runs-filters`, `runs-study-row`, `first-run`,
`facet-list`, `filter-bar-*`, `sample-head`, `sample-steps`, `sample-copy-link`, `sample-tags`, `triage-bar`,
`triage-steps`, `outcome-strip`, `outcome-item`, `outcome-flag`, `outcome-more`, `sample-tabs`,
`transcript-toolbar`, `toolbar-options`, `toolbar-options-body`, `toolbar-count`, `agent-picker`,
`agent-chips`, `agent-pill`, `answer-mark`, `vlist`, `vrow` (and `-range`, `-cursor`), `msg`, `msg-head`,
`msg-seq`, `msg-actions`, `msg-content`, `msg-note`, `msg-rewrite`, `msg-highlight`, `msg-in-range`, `msg-hl`,
`msg-comments`, `msg-tags`, `msg-tag-row`, `msg-copy`, `tool-calls`, `tool-call-link`, `event-op`,
`event-quiet`, `range-bar`, `range-bar-label`, `range-highlight`, `range-share`, `share-button`,
`overflow-menu`, `repro-*`, `side-block`, `flag-links`, `store-key`, `store-value`, `json-node`, `status-dot`,
`tag-add`, `tag-add-panel`, `tag-chip`, `hl-*`, `export-menu`, `interventions-rail`, `saved-searches`,
`saved-as`, `save-search`, `search-rail`, `react-flow__*`, `flow-node-head`, `branch-check`,
`branch-name-link`, `diff-row`, `compare-side`, `compare-title`, `compare-recent-list`, `exposure-table`,
`exp-agent`, `timeline-*`, `lanes-*`, `agent-lanes`, `verdict`, `compare-table`, `regression`,
`regression-cell`, `cell-links`, `compare-group-head`, `baseline-picker`, `baseline-search`, `versus-base`,
`versus-auto`, `error-box`, `blind-side`, `blind-head`; on share links only: `sample-rail`, `transcript-side`,
`rail-bar`, `rail-open`, `rail-tabs`, `rail-details`, `sample-sheet`, `comment-sheet`. Ids kept: `#health`,
`#run-warnings` (now in Details), `#sample-error`, `#sample-health`, `#sample-scores`, `#sample-highlights`
(now Highlights here under the Threads tab's list), `#msg-<n>`, `#transcript-comments` (share links).

New: `sample-star`, `star-mark`, `star-label`, `star-value`, `star-names`, `star-tag-where`, `star-pick`,
`star-picked`, `star-error`, `star-limit`, `is-selected` (on `a.sample-star`), `star-selected` (spec 19, on the
mark), `arrive-star`, `arrive-d0…7` (spec 19), `run-marks`,
`grid-stacked`, `grid-view`, `grid-view-panel`, `grid-level-chip`, `grid-dim`, `grid-lit`, `star-strip`,
`strip-star`, `star-strip-total`, `level-star`, `run-counts`, `run-count`, `baseline-line`,
`baseline-compare`, `needs-look`, `needs-look-title`, `look-row`, `look-label`, `look-severity`,
`look-sample`, `run-findings`, `finding`, `run-study-door`, `sample-highlights`, `run-thread-card`, `details-run`, `sample-crumb-pos`, `sample-bar`, `sample-bar-slot`, `branch-path`, `branch-nodes`,
`branch-node`, `branch-node-current`, `branch-node-child`, `branch-menu`, `branch-fork-reason`,
`branch-facts`, `msg-by`, `msg-avatar`, `msg-call-text`, `msg-comment`, `msg-comments-count`,
`details-sample`, `compare-with-dialog`, `tag-add-dialog`; attributes `data-mark`, `data-worst`, `data-live`
(spec 19), `data-reading` (spec 19).

**Seam (14), (15):** the panel and thread selectors are spec 14's (`aside.side-panel`, its `[role=tab]`s, its
phone `dialog.panel-sheet`, `button.panel-toggle`) and spec 15's (`.threads-tab`, `.thread-list`, `.thread-row`,
`.thread-view`, `.thread-view.is-readonly`, `.comment`, `form.composer`).

### 6.2 Checks that change, and why

| Check | Change |
| --- | --- |
| `shell.cjs` runHeader | still "at most three actions and one ⋯" (now pin and Share); drop the Compare… loop (`:594`); open ⋯ and see `Compare two samples…`, `Reproduce…` and `Add a tag…`, and no trailing separator (no `overflow` action is registered today) |
| `shell.cjs` healthAnchor | `/runs/<slug>#health` lands on `section#health.needs-look`, its heading `.needs-look-title` on screen (no top bar on wide screens: spec 14); flagged sample links are `a.look-sample` with `?queue=health:` |
| new: `shell.cjs` detailsAnchors | `/runs/<slug>#run-warnings` opens the side panel's Details tab with `#run-warnings` open and in view; `/runs/<slug>#finding-2` (the mock run with three findings) opens `#run-findings` with `#finding-2` in view |
| `shell.cjs` colourBy | open `.grid-view > summary`; stars have `data-mark` `pass` or `fail` and no health mark; names say `(pass)` / `(fail)`; the default option drops `?colour=` |
| `shell.cjs` compareCells | waits for `.grid-toolbar .grid-cell-chip` (unchanged) |
| `shell.cjs` runFold (phones) | waits on `.needs-look .look-row`; `#health` within 300 px and the first grid row (`.grid-stacked h3`) within 1000 px, with findings and a shelf present on the fixture |
| `shell.cjs` gridFits | `.grid-wrap` never wider than its panel in every Colour by mode (opened through `.grid-view`) |
| `shell.cjs` runsFold | the runs list at `/p/:project/runs` (14); unchanged otherwise |
| new: `shell.cjs` starGrid | one tab stop in the grid; ArrowRight moves focus to the next star; Enter opens it; back on the run page the star is `a.sample-star.is-selected` with keyboard focus and its mark has `.star-selected`; a row header hover sets every star outside the row to opacity ≤ 0.3; the run's stars have `.arrive-star` on first load and not after coming back (spec 19's `motion.cjs` checks the movement itself); coloured by health, a clean star's mark is not green (its computed colour is `--star-clean`) |
| new: `shell.cjs` baselineLine | the regressed fixture shows `regressions vs` and `a.baseline-compare`; the no-baseline mock run shows `No baseline run`; a share link shows no `.baseline-line`; the line's height is the same while loading and loaded |
| new: `shell.cjs` runAside | the mock run with a thread that mentions the viewer and a newer one that does not shows the first in `.run-thread-card`; the card opens the panel's Threads tab with `thread=` in the URL; the mock audit run by default shows `.run-study-door` and its finding with no `.study-veil`; with `?mock_blind=1` the door and, in `.run-findings`, `.study-veil` with no `.finding`, and `study/claims.json` on its Files tab has no link; with `?mock_seen=1` (blind review closed) neither door nor veil, its finding shows and the file has a link. On a stack the check reads the row's state |
| `browser_check.cjs` health() | runs list levels from `.star-strip[data-level]`; the run's level from the crumb row `.health-badge`; flags from `.needs-look .look-label`; the notice filter via `.run-counts .run-count` (notice); one `.sample-star[data-mark=notice]`; flagged sample from `.look-sample`; Compare from `.baseline-line a.baseline-compare` |
| `browser_check.cjs` healthPhone | `.run-row-lead .level-star` in one column |
| `browser_check.cjs` shared run (`:330-337`) | waits on `.grid-table .sample-star, main .sample-star`; `section#health.needs-look` present; no `.baseline-line`, no `.run-thread-card`, no `a[href*='/compare']`, no `a[href*='/settings/']`; with comments, `section.thread-list.is-readonly[aria-label=Comments] .thread-view .comment` and no `form.composer`; `.reports-shelf` only on a link with `include_files`; clicks `.sample-star` |
| `browser_check.cjs` shared sample (`:286-300`) | `dialog.compare-with-dialog, .repro-popover` absent; at ≥ 1100 px `#transcript-comments .thread-list.is-readonly .thread-view .comment`, no `img`, no `form.composer`; on phones `Notes` opens `dialog.comment-sheet.sample-sheet` with the same list; no `.side-panel`, `.palette` or `nav.app-nav` (spec 14's readOnly addition). This hunk is 18-J's; spec 15's selectors are used as 15 §6.1 writes them |
| `browser_check.cjs` MOCK_PAGES and pages() | `run-inspect`, `run-swarm` on `.grid-table .sample-star`; `run-l2-score` on `.grid-table .star-value` (`:614-618`) |
| `browser_check.cjs` factorGrid, targetTagsFlow, readingTools (pick) | the renamed star classes; Colour by through `.grid-view`; pick mode from ⋯ › `Compare two samples…`; targetTagsFlow keeps tagging a message through `.msg-actions .tag-add > summary` (unchanged) and adds: the run's ⋯ › `Add a tag…` opens `dialog.tag-add-dialog`, a tag added there shows in `.run-tags` |
| `browser_check.cjs` highlightFlow (`:1422-1432`) | `#sample-highlights` (heading "Highlights here") is reached by opening the side panel's Threads tab (⌘J, or `button.panel-toggle` on phones: spec 14's sheet), under `.threads-tab`'s list, not through `.rail-open` and `dialog.sample-sheet`; it is not in `.details-sample` |
| `browser_check.cjs` interactions, swarm | `.branch-path` / `.branch-facts` for `react-1's own conversation`; the branch rollback link unchanged |
| `browser_check.cjs` comments, phone (`:1869-1907`, `:2297-2330`, `:2402`, `:2466`) | 18-J's hunks are the transcript side only: the marker count in `.msg-comments-count`; a message without a thread is commented through `.msg-comment`, which opens spec 14's panel on the message's thread key; the Details width check (`:2320-2330`) runs on `.details-sample` inside the panel. The thread selectors inside the panel (`.threads-tab`, `.thread-view[data-target=…] form.composer`) are 15-L's hunks |
| `browser_check.cjs` readingTools (Compare with…) | ⋯ › `Compare with…` opens `dialog.compare-with-dialog` |
| `browser_check.cjs` judgeAuditFlow | on the item page at 1280: `.blind-side` holds the question; a sample with branches shows `.branch-path` whose links are `?branch=`; no `.msg-comments`, `.msg-comment`, `.msg-hl`, `.tag-add`, `.side-panel` |
| `reading.cjs` sample structure | crumbs end in `Sample \d+ of \d+` (or the run's name in a queue); title still ends `epoch \d+`; at most three buttons (previous, next, Share) and ⋯; the outcome line present |
| `reading.cjs` phone first row (`:13,115-151`) | unchanged: `PHONE_FIRST_ROW` 520 px on the three samples, in a queue and on the shared sample |
| `reading.cjs` phone health | a not-clean sample's outcome line's first item has its level on phones; no `.health-banner` anywhere (moved here from `outcome.test.ts`) |
| `reading.cjs` message actions | **reversed on purpose**: on `(hover: hover)` a message's actions are `opacity: 0` at rest and `1` on hover and on `:focus-within` (tab into a row and read it); on `(hover: none)` they are `1` at rest and at least 40 px; the highlight action of a message with highlights is `1` at rest everywhere |
| `reading.cjs` rail and sheets (`:229-252`) | on members' pages: the side panel opens with ⌘J and from a message's marker, has Threads / Ask / Details, and on phones is a sheet that closes with Esc and returns focus (spec 14's `panel.cjs` owns the frame; this check owns the sample's content: `.details-sample .side-block`, and an op link that lands on its moment); on a share link: today's rail checks, unchanged |
| `reading.cjs` key overlay | opened with `?` at every width; lists "Run grid" on a run page and not on a sample page |
| `reading.cjs` sticky (`:260`) | `.sample-bar` stays at the top while the transcript scrolls; on phones its two rows stay under the phone bar and the first message is not covered |
| `reading.cjs` touch sizes | regions `.sample-head .head-actions`, `.sample-bar`, `.vrow .msg-head` (unchanged), plus `.branch-path` |
| new: `reading.cjs` tool calls | in Model chat on the rollback fixture, an assistant message with empty `content` and a `channel_post` call shows its `.msg-call-text` with no click |
| new: `reading.cjs` reading measure | at 1280 a transcript message's `.msg-content` is 16 px with a 26 px line and at most 68ch wide; no `.msg` has a border; no element inside `.vlist` uses the serif family |
| new: `reading.cjs` blind frame | `/p/:project/review/:audit/:item` at 1280 and 390: the view controls and the branch path are present when the sample has them; no thread marker or comment, tag or highlight action |
| `contrast.cjs` OPENED | `compare-with-open` uses the dialog (`:139`); `sample-rail-details` and the two phone sheets (`:142,143,149`) use spec 14's panel on members' pages; `shared-sample-notes` (`:158`) unchanged; `run-share-dialog` unchanged; add `run-grid-view` (the grid view panel open) and `run-tag-dialog` |
| `contrast.cjs` graphics (`:795`) | the selector gains `.star-mark, .level-star, .strip-star`, each checked at 3:1 against its tile or row background in both themes (the health marks replace `.health-icon` and `.health-seg` on the run page, runs list and Compare runs, so their coverage moves, not drops) |
| `contrast.cjs` OWNED (`:236`) | `pages/stars.css` and `pages/grid.css` join owner B |
| `make_guide_shots.cjs:108-109` | the comments shot waits on the panel's `.threads-tab` and clips `aside.side-panel` instead of `.sample-rail`; `lib/guide-shots.json` updated if a shot's name changes |

Every check changes on purpose: none is weakened or skipped. The touch-size, sideways-scroll, focus-return and
AA checks stay as they are and cover the new parts.

### 6.3 `web/src/lib/styles.test.ts`

- Dependencies: unchanged (no package).
- Type: every size is a `--text-*` token (the transcript at `--text-16`, numbers at `--text-24`); line heights
  use `--lh-*` tokens (including spec 19's `--lh-prose` and `--lh-prose-14`) or 20 px for mono blocks.
- Spacing: every padding, margin and gap is a `--s-*` token or a `calc()` of them (`styles.test.ts:142-144,215`).
  Values from the board that are off the scale are rounded: 36 → `--s-32`, 26 → `--s-24`, 14 → `--s-12` or
  `--s-16`, 10 → `--s-8` or `--s-12`, 28 → `--s-24` or `--s-32` (the choice is written beside each in this
  spec).
- Breakpoints: 480, 720 and 1100 only (the avatar column drops below 480; phone layouts at 720; the aside and
  rails at 1100). The narrow run aside wraps by `flex-basis`, not a breakpoint; no container query.
- Colours: only in `tokens.css` (the new block). `AUTHOR_FILES` gains nothing: the authorship colours stay in
  `pages/transcript.css`, `pages/diff.css`, `pages/sample.css`, `pages/highlights.css` (all listed).
- Inline styles: none added. The star sizes and shapes are classes; the strip's stars are elements, not
  widths; the dim is a class. `pages/sample/TranscriptTab.tsx` keeps its 2. `useStickyTop` writes measured
  values with `style.setProperty` (as today), not `style={{ }}`.
- Motion: no `@keyframes`, no literal durations or easings in this spec's stylesheets (spec 19's lint).

### 6.4 Mock (`web/src/mock/`)

No new endpoint. Package 18-0 adds an appended block to `fixtures.ts`, a hunk to `server.ts` (the compare
route) and expectations to `server.test.ts` (17-E's file; a hunk): a compare response for `k7q2m4xa` with two
regressions answering `base=auto`; one run whose compare answers `base: null` (`No baseline run`); a run of at
least 150 samples in 6 × 4 cells (compact density); one sample with a long fork reason and a branch path of six
ancestors; three findings on one run (one with title and body, one with a title only, one JSON only); a
model-chat assistant message with empty `content` and a `channel_post` call; a run with tags. Package 18-K adds,
on top of spec 15's and 16's mocks (`mock/threads.ts`, `mock/reports.ts`): on one run an open thread that
mentions the viewer, a newer open thread that does not, and a resolved one; a shared run and sample with
comments; one finding on spec 17's mock audit run (a hunk in `web/src/mock/studies.ts`, 17-E's file, in
`studyRunDetail`'s `findings`); and uses spec 17's mock study (shown by default, `?mock_blind=1` reviewing blind, `?mock_seen=1` closed)
and its `files[].veiled` for
the study door, the Findings veil and the Files tab. Spec 15 owns the thread fields, spec 16 the reports,
spec 17 the study and the veil.

### 6.5 `scripts/smoke_stack.py`

No change (no API change).

### 6.6 `docs/SPEC.md` sections to edit

- "Frontend routes (React Router)" (`SPEC.md:241-250`): the run page's comments, the sample page's comment
  panel "a side column on wide screens, a modal sheet on phones" and "each message card has a comment button"
  become the side panel and the thread marker.
- "v2: Run health › Frontend" (the run page bullets, the runs list Health column, Colour by, `#health`).
- "v2: Reading tools › Frontend" (`SPEC.md:2734`): header, triage bar, outcome strip, tabs, rail, toolbar,
  branch strip, message cards (the rule "The actions … are always shown … never faded" at `SPEC.md:2792`
  becomes "on hover or focus; always on touch"), tool calls, auditor scaffolding, keys.
- "v2: Share links › Frontend" (`SPEC.md:1777`): the share pages keep the rail; the run page's inline Threads
  and Details.
- "v2: Researcher experience: highlights, notifications, saved searches" frontend (highlights in the Threads
  tab; the board, compare and saved searches: look only).
- "v2: L2 results › Factors and the run grid (11.2)" (the axes and Colour by in the grid view panel).
- "v2: Tags › Frontend" (run and sample tags lines, Details › Run › Tags, ⋯ › Add a tag…).
- `docs/ui.md`: the new token block, the star marks (shapes, sizes, meanings) in "One colour, one meaning", the
  transcript's type rows, the domain components `StarMark`, `StarStrip`, `LevelStar`.
- `CHANGELOG.md` (an appended entry): "The run, sample and list pages" under the unreleased version; no
  Deploy notes (no migration, no variable, no reindex).

`docs/SPEC.md`, `docs/ui.md` and `CHANGELOG.md` are shared files: only 18-J adds this spec's hunks there, in
its own commit, never editing another package's hunk; no page package of this spec edits them. The SPEC.md
hunks also say: the Findings block and the Files tab's links of a study's audit run wait for `seen` (spec
17); highlights sit under the Threads tab's list.

## 7. Security and privacy

- Transcript text, tool arguments and `channel_post` messages, the auditor's reasons and turns, fork reasons,
  findings, finding JSON, highlight quotes and notes, tags and file names are rendered as React text, never as
  HTML and never as Markdown. Only spec 15's thread and agent answers use the Markdown renderer; the thread
  card's excerpt is spec 15's `toPlainText` of its parse tree, rendered as text.
- Authored words keep their byline so nobody reads them as cosmos's: findings are headed `from the run's
  files`, fork reasons and op reasons follow `the auditor` (or its violet mark), thread excerpts carry their
  author.
- A share link sees only what it shares: no baseline line (the baseline is another run; it is never requested),
  no newest thread card, threads only when the link includes comments and then read only, no Ask, no
  highlights, no tags, no study door, no palette actions that write (spec 14 hides the palette on share pages).
  The shelf follows spec 16's reach rule; share links are never veiled (RULINGS, "The veil").
- The veil (spec 17) is asked, never decided here: the study door reads the viewer's own `seen`, never others'
  answers or the auditor's verdicts (Principle 4). On a study's audit run, the Findings block and Details ›
  Findings show spec 17's `Veil` while the viewer reviews blind (`seen` false) and render nothing while `seen` is unknown, so findings never
  flash first (RULINGS, "Second round"); the Files tab lists a `veiled` file by name and size with no link,
  and the server answers 409 for its content (17-H). The run shelf's items and report views of an audit run
  are veiled by specs 16 and 17, server side. The audit run's own page, its file list (names only) and its
  raw record stay open (RULINGS). Spec 17 §7 lists the Findings block among what the server veils; leaving
  the findings out of `GET /api/runs/{slug}` for that member is spec 17's server work (section 12). This page
  draws the `Veil` from `seen` either way and never shows findings it was sent while `seen` is false.
- `sessionStorage` holds a run slug and a sample id only, read and written in try/catch; nothing is sent.
- No new upload type, so no secret-scan change. No token is shown, logged or stored by these pages.

## 8. Motion and details

Only movements from spec 19's list (§2.2.5), with its tokens (`--dur-120`, `--dur-140`, `--dur-180`,
`--dur-200`, `--stagger-step`, `--ease`; `--dur` is removed by spec 19).

- **M2 Arrival:** every page this spec ships puts `useArrival(ready, key)`'s class on the element that replaces
  its placeholder (key: run slug, sample id; never a tab), so the content fades in once.
- **M3 Sample stars:** `.arrive-star.arrive-dN` on the run's stars, opacity only, at most 280 ms in total; not
  on a return from a sample (2.1).
- **M4 Star hover:** opacity `.85` → `1` at `--dur-120`, no scale; the facts go to the grid's readout line,
  which swaps its text at once, not to a tooltip (decision 8; spec 19's M4 row names `.grid-legend`).
- **M5 Group dim:** a row or column header's hover or focus dims the other stars to `.3`; nothing moves.
- **M6 Selected star:** `a.sample-star.is-selected` and `.star-selected` on its mark with `--glow-star`; the
  halo twinkles only while `useLiveSlot("star")` gives it the slot (`data-live="on"` on the mark); a working
  agent's satellite takes the slot first.
- **Selection language (19 §2.6):** the landed message and the `n`/`p` cursor take the fill and the 2 px
  accent left bar; a ring means keyboard focus only.
- **M9 Navigation:** the run and sample tab underlines slide (kit Tabs).
- **M10 Overlays:** ⋯, the grid view, View options, the branch menu, Compare with…, the tag dialog and the
  floating Highlight button fade and rise 4 px at `--dur-140`.
- **M20 Control response:** message actions fade in on hover or focus at `--dur-120`; chevrons turn.
- **The veil lifts at once** (spec 19): after `Show the findings`, the findings, the door's absence and the
  Files tab's links appear with no movement.
- **At rest** the run page has at most one live element (the selected star's twinkle, or a satellite on the
  thread card instead). Reserved `running` stars and status marks are drawn still in `--aurora` and never
  enter the slot. The sample page has none of its own; the Transcript and Diff panels carry
  `data-reading`, so the sky is still beside them.
- **Never:** numbers count up, text types out, glow on rows, cards, buttons, nodes or text, motion beside the
  text being read. Under `prefers-reduced-motion` all of the above is instant; the selected star keeps its glow
  without the twinkle.
- **Details that do not move:** tabular figures in every count; hairlines that meet at the grid's corners; the
  20 px mark slot so marks of every size share a baseline; marks that never draw outside their box; typographic
  quotes around the answer and the fork reason; the baseline line's fixed height; a copied link shows a check
  for a moment (M19); empty places use spec 19's drawing and short label.

## 9. Tests

**Vitest** (`web/src/lib/*.test.ts`):

- `stars.test.ts`: `starMark` for every row of the 2.1 table (health levels, clean is `--star-clean` and pass
  is `--star-pass`, score pass / fail / value / incomplete, ops rejected / applied / none; `pending` and
  `running` win over any colouring; error and limit flags; no health shape when coloured by score or ops); `starStep` (0 and 1 → 1, 4 and 9 → 4); `starName`
  (all parts, tags inside, pick label, the reserved states); `stripStars` (18 samples exact in two rows of 12
  and 6; 312 samples scaled to 24 with a star for a single dirty sample; 24 exact; zero samples);
  `density` (120 / 121 samples, 8 / 9 per cell); `moveFocus` (right at a row's end goes to the next row, down
  into a shorter cell lands on its last star, Home and End, the stacked layout); `arrivalBucket` (n = 1, 8,
  600: buckets 0–7, last ≤ 7).
- `branchPath.test.ts`: the ancestor path from a branch list, the collapse above five, the children tail
  capped at two, a root branch, a missing parent.
- `toolCalls.test.ts`: `callText` for a `channel_post` with a string message, with a non-string, and for
  another function; `foldArgs` with text (3 lines and the rest) and without text (all lines).
- `runAside.test.ts`: `pickThreadCard` (a `mentions_me` thread wins over a newer one; else the newest; no open
  thread gives none); `studyDoor` (audit run with blind `none` and `open` and claims unanswered; `closed`; every claim
  answered; experiment run; no study row);
  `findingsState` (experiment run `open`; audit run with no list `wait`; `seen` false (blind review open) `veiled`; seen `open`; share
  link `open`).
- `outcome.test.ts`: items and order as `OutcomeStrip.tsx:136-190`; the Ops links' targets (first applied,
  first rejected); the phone fold count.
- `keys.test.ts`: the "Run grid" group's three display rows have no action and `pages: ["run"]`; the overlay
  lists them for a run page and not for a sample page; on a share run page display rows stay and action rows
  follow `SHARED_ACTIONS`; no key changed.
- `styles.test.ts`: passes with the new token block (both dark blocks equal), the two new stylesheets, and no
  new inline style.
- `kit.test.ts` is untouched (no kit change).

**Browser checks** (6.2), run one at a time on the 4-CPU machine: the run page at 1280, 1000 and 390 in both
themes (rollback, mockrun, inspect, swarm, l2, the 150-sample mock run, the no-baseline mock run), the sample
page (rollback branch-0, branch-1, chat, swarm agent, inspect, l2), the blind frame through judgeAuditFlow, the
runs list, interventions, highlights, search, both compare pages, the share pages, and the restyle-only pages
through `pages()`; `contrast.cjs` on every page and opened part listed, including the grid coloured three ways,
the baseline line in each state, a hovered message's actions, the selected star and the star strips.

**Python:** nothing new (no backend change); the existing suite must stay green.

## 10. Work packages

Each package is one engineer's, verifiable alone. Two packages that can run at the same time never own the same
file; where one package edits a file another owns, it waits for that package (the "Depends on" column). No
package edits `src/cosmos/models.py` or adds a migration (4.1), so none depends on 00-schema. Files many
packages add to (RULINGS, "Schema and shared files") are never owned here: each package names its hunks in
them, makes them in its own commit, and never edits another package's hunk. Every package ticks spec 19's
polish checklist (§10.2) for the pages it ships.

**Check scripts and contract docs** (RULINGS, "Second round"). No page package of this spec edits
`scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md` or
`CHANGELOG.md`. Package 18-J alone makes every hunk of this spec in those files (6.2, 6.6), plus
`scripts/make_guide_shots.cjs`, `web/src/lib/guide-shots.json` and `docs/ui.md`. The check scripts are edited
in one order, one package after another: 19-D, 14-F, **18-J**, 15-L, 16-K, 17-F, 19-E. Each web package runs
the existing checks it can against the mock and names, in its "Verified by" cell, the checks it knowingly
breaks until 18-J lands.

| Id | Title | Layer | Owns (new / changed) | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 18-0 | Fixtures and the tag dialog | web | `web/src/components/Tags.tsx` (`AddTagDialog`) | `web/src/mock/fixtures.ts`: the appended block of 6.4; `web/src/mock/server.ts`: the compare route answers `base=auto` for the new runs; `web/src/mock/server.test.ts` (17-E's file): their expectations | none | vitest (`server.test.ts`); `tsc`; `AddTagDialog` opened from a scratch button in `npm run dev:mock`. Breaks no check | S |
| 18-A | Star primitives | web | new `web/src/lib/stars.ts`, `web/src/lib/stars.test.ts`, `web/src/components/Stars.tsx`; `web/src/styles/pages/stars.css` (fills the file 14-B's scaffold creates) | `web/src/styles/tokens.css`: the "run grid stars (spec 18)" block (5.2), after 19-A's and 14-B's blocks | 19-A; 14-B | vitest; `tsc`; the star marks on a scratch page in both themes at 1280 and 390 (the dev kit sections come with 18-I). Breaks no check | M |
| 18-B | Constellation grid | web | new `web/src/pages/run/StarGrid.tsx`, `web/src/pages/run/GridView.tsx`; `web/src/styles/pages/grid.css` (fills the file 14-B's scaffold creates); `web/src/lib/grid.ts`, `web/src/lib/grid.test.ts` | `web/src/pages/RunPage.tsx` (18-C's file afterwards): only the hunk that swaps `SampleGrid` for `StarGrid` and the Colour by controls for `GridView`; `web/src/lib/keys.ts`, `web/src/lib/keys.test.ts`, `web/src/components/Shortcuts.tsx` (14-C's): the "Run grid" display rows and the `pages` field (5.2) | 18-A; 14-B; 14-C; 19-B (`useLiveSlot`, `Tabs`) | vitest (`moveFocus`, keys); the grid on rollback and the 150-sample mock run at 1280 and 390, keyboard and screen reader pass. Knowingly breaks until 18-J: `browser_check.cjs` factorGrid, MOCK_PAGES `run-inspect` / `run-swarm` / `run-l2-score`, readingTools (pick); `shell.cjs` colourBy, gridFits, runFold; `contrast.cjs` graphics (`.sample-chip`) | L |
| 18-C | Run page frame | web | `web/src/pages/RunPage.tsx` (after 18-B merges; its new files may be built before); new `web/src/pages/run/RunBand.tsx`, `BaselineLine.tsx`, `NeedsLook.tsx`, `RunAside.tsx`, `RunDetails.tsx`, `web/src/lib/runAside.ts`, `web/src/lib/runAside.test.ts`; delete `web/src/pages/run/HealthPanel.tsx`; `web/src/pages/run/ResultsTab.tsx` (restyle, palette action); `web/src/styles/pages/run.css` | none | 18-0, 18-A, 18-B; 14-B (`runsPath`, stubs), 14-C (`usePaletteActions`, `usePageOverflowActions`), 14-D (`usePanel`, `openPanel`); 19-B (`useArrival`, `EmptyState` drawings, `Satellite`), 19-C (still `Skeleton`). With fallbacks until they land: 15-K, 15-A and 15-G (`ThreadSummary`, `toPlainText`, `threadKey`, `turnSatellite`, the agent `Avatar`; no thread card until then), 16-F (no shelf; today's report link), 17-A, 17-H and 17-E (`seen`, `files[].veiled`, `Veil`; until then no study door, the Findings block of a study's audit run is left out, and a file without `veiled` is treated as not veiled; the mock serves all three first) | the run page at 1280, 1000 and 390, both themes, every state in 2.1 against the mock (including the share link, the no-baseline run and the audit run before and after `Show the findings`); `shell.cjs` runFold, healthAnchor, baselineLine, detailsAnchors and runAside run locally against the mock. Knowingly breaks until 18-J: `shell.cjs` runHeader, healthAnchor, runFold; `browser_check.cjs` health() (run page part), shared run (`:330-337`); `contrast.cjs` OPENED for the run page. Once the shelf shows on a share link, the run share check's `runAllowed` (`:326`) fails on `/api/shared/{token}/runs/{slug}/reports` until 16-K adds that path (16's hunk, not 18-J's) | L |
| 18-D | Sample page frame | web | `web/src/pages/SamplePage.tsx`, `web/src/pages/sample/OutcomeStrip.tsx`, `CompareWith.tsx`, new `CompareWithDialog.tsx`, new `SampleDetails.tsx` (pure; with `HighlightsHere`; `SideRail.tsx` left as it is), new `side.ts`, `HealthBlock.tsx`, `SideBlocks.tsx`, `stickyTop.ts`; `web/src/lib/outcome.ts`, `web/src/lib/outcome.test.ts`; `web/src/styles/pages/sample.css` | none | 18-0; 14-B, 14-C, 14-D (14-B's stubs until 14-D lands); 19-B | header, outcome line, sample bar and slot, ⋯, `sampleDetails` against a fixture, the four non-transcript tabs' panel, 1280 and 390, both themes. Knowingly breaks until 18-J: `reading.cjs` sample structure, phone health; `browser_check.cjs` readingTools (Compare with…); `contrast.cjs` OPENED `compare-with-open` | M |
| 18-E | Reading-first transcript | web | `web/src/pages/sample/TranscriptTab.tsx`, new `BranchPath.tsx`, new `ThreadMarker.tsx`, `web/src/pages/sample/Highlights.tsx`, `web/src/pages/sample/SideRail.tsx` (share links only; uses `sampleDetails`), `web/src/pages/sample/rail.ts`; new `web/src/lib/branchPath.ts` and test, new `web/src/lib/toolCalls.ts` and test; `web/src/components/MessageCard.tsx`, `EventCards.tsx`, `DiffRows.tsx`, `Badges.tsx` (`StatusDot`); `web/src/styles/pages/transcript.css` (after 19-A's §3 blocks; the thread marker's rules too). `AuthorChip`, `InterventionCard`, `AuditorTurnCard`, `QuietTurns` keep their exports and props | none | 18-A, 18-D (`side.ts`, `SampleBarSlot`, `sampleDetails`); 14-D (`usePanel` with `threadsAfter` and `transcript`); 19-A, 19-B. With fallbacks until they land: 15-K (`ThreadSummary` and its mock; until then the marker counts comments as today), 15-G (`threadKey`, `ThreadsTab`; until then the key is built the same way inline and Highlights here is the interim Details section of 2.2) | 2.2's table of sizes measured in the browser; keys; range; blind frame on the judge audit item; share-link rail; virtual list with 5,000 messages; touch actions; `reading.cjs` locally against the mock. Knowingly breaks until 18-J: `reading.cjs` message actions, rail and sheets, key overlay, sticky, touch sizes; `browser_check.cjs` comments and phone (transcript side), highlightFlow, interactions (swarm, `.branch-strip`), judgeAuditFlow; `contrast.cjs` OPENED `sample-rail-details` and the phone sheets; `make_guide_shots.cjs` comments shot | L |
| 18-F | Other sample tabs | web | `web/src/pages/sample/BranchesTab.tsx`, `DiffTab.tsx`, `ExposureTab.tsx`, `TimelineTab.tsx`, `AgentLanes.tsx`; `web/src/styles/pages/branches.css`, `diff.css`, `exposure.css`, `timeline.css` | none | 18-E (compact rows, `InterventionCard`); 19-B | the four tabs at 1280 and 390, both themes; `reading.cjs` agentLanes unchanged. Breaks no check | M |
| 18-G | Runs list | web | `web/src/pages/RunsPage.tsx` (`RUNS_KEYS`, `FirstRun`, no `WelcomeCallout`), `web/src/styles/pages/runs.css` | none | 18-A; 14-B (`RUNS_KEYS`, routes); 14-E (`components/FirstRun.tsx`); 19-B | the list with filters, rail, study groups, empty project, phones. Knowingly breaks until 18-J: `browser_check.cjs` health() (runs list `.run-health`), healthPhone | S |
| 18-H | Lists and compare | web | `web/src/pages/InterventionsPage.tsx`, `web/src/pages/HighlightsPage.tsx` (with its `runsPath` call site), `SearchPage.tsx`, `SearchShared.tsx`, `ComparePick.tsx`, `RunComparePage.tsx`, `web/src/components/Highlights.tsx`; `web/src/styles/pages/interventions.css`, `highlights.css` (after 19-A's §3 block), `search.css`, `run-compare.css`; then, after 18-E merges, `web/src/pages/TranscriptComparePage.tsx` | none | 18-A (strips); 14-B; 19-A, 19-B; 18-E for the Compare transcripts part | each page, every state, 1280 and 390, both themes. Knowingly breaks until 18-J: `contrast.cjs` graphics coverage on Compare runs (`.health-seg` becomes `.strip-star`) | M |
| 18-I | Restyle-only pages | web | `web/src/styles/pages/settings.css`, `admin.css`, `guide.css`, `share.css`, `setup.css`; `web/src/pages/NotFound.tsx` (`ItemNotFound` with `away`); the empty labels of spec 19 §2.5 marked 18 in `web/src/pages/AdminPage.tsx`, `AdminProjectsPage.tsx`, `TokensPage.tsx`, `GitHubSetupPage.tsx`, `ConsentPage.tsx` | `web/src/styles/pages/account.css` (shared with 15): the tokens, notifications and feedback rules; `web/src/styles/pages/dev-kit.css` (after 19-B) and `web/src/pages/DevKitPage.tsx` (after 19-B and 14-K, its own hunk): the star, strip, level star and branch path sections; `web/src/pages/ProjectSettingsPage.tsx`: the three empty labels (`:319`, `:518`, `:676`), after 14-B, 16-J and 15-I; `web/src/pages/AdminFeedbackPage.tsx`, `web/src/pages/MyFeedbackPage.tsx` (14-B's files): their empty labels; `web/src/pages/SharedApp.tsx` (14-B's file): the empty labels at `:96`, `:111`, `:136`. No hunk in `styles/ui/overlay.css` | 18-A; 14-B, 14-K; 19-B, 19-C; 15-I; 16-J | the 2.6 list in both themes at 1280 and 390; `contrast.cjs` locally. Breaks no check | M |
| 18-K | Share-page threads, the interim highlights and the old comment components | web | delete `web/src/components/Comments.tsx` and `web/src/pages/sample/CommentPanel.tsx` | `web/src/pages/run/RunAside.tsx` (18-C's file): spec 15's `ThreadList readOnly` in the share slot; `web/src/pages/sample/SideRail.tsx` (18-E's file): the same in the Notes tab; `web/src/pages/sample/SampleDetails.tsx` (18-D's) and `web/src/pages/sample/TranscriptTab.tsx` (18-E's): the interim Highlights section and the `interim` parameter go; `web/src/mock/threads.ts` (15-K's file) and `web/src/mock/fixtures.ts`: the threads of 6.4; `web/src/mock/studies.ts` (17-E's file): the audit run's finding | 18-C, 18-D, 18-E; 15-G (`ThreadList`, `ThreadsTab`), 15-I (deletes `ProjectAgentsTab.tsx`, the last other importer of `Comments.tsx`), 15-K; 16-F (shared shelf); 17-E (mock study) | `tsc` with no import of either file left; the shared run and sample in mock mode with comments at 1280 and 390, both themes; the run aside's thread card picks the `mentions_me` thread; Highlights here under the Threads list and not in Details. Knowingly breaks until 18-J: `browser_check.cjs` shared run and shared sample comment selectors | S |
| 18-J | Checks and docs | checks-docs | none (every file it edits is shared) | `scripts/browser_check.cjs`, `scripts/browser_checks/shell.cjs`, `reading.cjs`, `contrast.cjs` (including the `OWNED` B line and the graphics selector): the hunks of 6.2, including the shared sample hunk (`browser_check.cjs:286-300`); `scripts/make_guide_shots.cjs` and `web/src/lib/guide-shots.json` (14-F's): the comments shot; `web/src/pages/GuidePage.tsx` (14-B's): the prose of 2.6; `docs/SPEC.md` (6.6), `docs/ui.md`, `CHANGELOG.md` (an appended entry, no Deploy notes). `scripts/smoke_stack.py`: no hunk (6.5) | 18-0, 18-A, 18-B, 18-C, 18-D, 18-E, 18-F, 18-G, 18-H, 18-I, 18-K; 19-D and 14-F (their hunks in these files land first). 15-L, 16-K, 17-F and 19-E come after this package | the full browser check and contrast suite green in mock and stack modes, one heavy check at a time, except the run share check's `runAllowed` paths for the shelf, which 16-K adds after this package | L |

Order: 18-0 at once. 18-A after 19-A and 14-B. Then 18-B, 18-D, 18-G, 18-I and 18-H's first part in parallel.
18-C builds its new files at once and edits `RunPage.tsx` after 18-B merges. 18-E after 18-D. 18-F and 18-H's
Compare transcripts part after 18-E. 18-K after 18-C, 18-D, 18-E and spec 15's 15-G, 15-I and 15-K. 18-J
last, in the check-script order 19-D, 14-F, 18-J, 15-L, 16-K, 17-F, 19-E. A package that changes a page runs
the browser checks of that page locally against the mock and lists the ones it breaks; only 18-J commits
check changes.

## 11. Decisions

Each with its reason. Every open question of the first draft is settled by `redesign/RULINGS.md`; none is left open.

1. No API change for the star strip: it is drawn from `health.samples` counts in level order, as the Main board
   draws it. Reason: grid order on a list adds a query per run for no reading gain.
2. Stars are drawn with shapes as well as colours (notice ring, dirty diamond, fail and rejected ring and dot),
   every shape inside its own box. Reason: WCAG 1.4.1, and two meanings never draw in the same place.
3. No glow on ordinary stars, only on the selected one, against the board's glow on every star. Reason: the
   brief's "Glow is rare".
4. The sample board's outcome sentence becomes a line of labelled facts; "Needs a look" rows are flag labels
   with counts, not sentences. Reason: Principle 1.
5. A clean sample is starlight (`--star-clean`, the neutral star colour), not green; notice is amber, dirty is
   red; not started is a dim outline and running is aurora (reserved). The clean count in the header is plain
   `--fg-2`. Green stays for explicit marks: a score's pass and applied ops. Reason: the ruling ("Open
   questions settled"); the sky reads as white stars with the few that need a look in colour.
6. The counted header's numbers are the grid's health filter, and always count the whole run. Reason: fewer
   controls, every number opens its evidence (Principle 3), and a number that changed with the narrowing would
   no longer be the run's fact.
7. Colour by, score pickers, axes and the tag filter move into one grid view popover whose label says what the
   stars show. Reason: the board's single control; the URL keys are unchanged.
8. The readout line replaces a floating tooltip for a star's facts, and a hovered star does not scale. Reason:
   no clipping in the scrolling grid, nothing moves over the grid, and the brief asks only that it brightens.
9. The branch's highlights sit under the Threads tab's list as "Highlights here" (`sample-highlights`, passed
   as spec 14's `threadsAfter`), not in Details. Reason: the ruling ("Second round"); they are notes people
   left on the transcript, read beside its threads, and they are not threads (spec 15 renders the node as it
   is).
10. Message actions hide at rest on pointer devices and always show on touch, reversing the "never faded"
    check on purpose. Reason: the brief's "actions appear on hover or focus and are always reachable by
    keyboard".
11. Transcript text at `--text-16`/26 px and 68ch, not the board's 14.5 px. Reason: 14.5 is not on the type
    scale, and 16 is the larger reading size the brief asks for.
12. The auditor's words inside the transcript (op reasons, auditor turns, fork reasons) are Geist 14 with a
    byline or the violet mark; serif is used on these pages only for finding titles. Reason: spec 19 §2.9
    (serif never under 20 px, never in the transcript) and restraint.
13. Tool calls stay visible when they carry what a model said or did; only long arguments of a message that
    has its own text fold after three lines. Reason: in Orbit a model speaks through `channel_post`, and the
    evidence must stay one step away (Principle 3).
14. Share links keep today's rail and sheet on the sample page, and inline sections on the run page, since
    spec 14 shows no panel there; spec 15's read-only list sits in the rail's Notes and in the run's aside.
    Reason: no feature is lost, and on phones the shared threads stay one press away, as today.
15. Facet rails and the PR rail stay at 721 px and over. Reason: no check or habit changes for a layout that
    still fits beside the 56 px rail.
16. `pending` and `running` star marks, the `n of N` count and a `running` status are built now and unused.
    Reason: the brief's "Live runs" asks for room so the live-runs thread does not redesign the marks; they
    differ from done stars by colour and the fixed smallest size, and say their state in the star's name.
17. On a study's audit run the aside opens with the study door while the viewer may still review the study
    blind (spec 17's `blind` not `closed` and a claim unanswered; it starts blind review), and the Findings block
    shows spec 17's `Veil` and the Files tab lists veiled files without links only while the viewer reviews the
    study blind (`seen` false, RULINGS "Sixth round").
    Reason: Principle 4 and the ruling ("Second round"): blind review before conclusions; one veil rule,
    asked and not decided here.
18. The newest thread card shows the newest open thread that mentions the viewer, else the newest open thread,
    with its first comment and that comment's author. Reason: the ruling; spec 15's `ThreadSummary` carries
    `first` and `mentions_me` but not the last comment, and a byline must belong to the text under it.
19. Class names change only where the element changed (6.1); everything else keeps its name. Reason: about
    300 names are a contract for the checks.
20. Details section ids are this spec's (`run-findings`, `sample-scores`, …), opened through spec 14's
    `openPanel(tab, target)` with no extra arguments. Reason: spec 14 owns the call, this spec owns the page's
    sections; one signature for both.
21. Status rows (the run header, the runs list's Run cell) carry an empty marks slot after the status. Reason:
    a later "steered · n" mark fits without a redesign (brief, "Live runs" (b)).

## 12. Seams with other specs

- **14 (owner of the shell, routes, palette, side panel):** `runsPath` and `RUNS_KEYS` from `lib/projects.ts`
  at the call sites of 5.1 (14-B owns the file; 18-G deletes `KEYS`); `usePanel` (with `threadsAfter` and
  `transcript: TranscriptFacts` on the sample page), `openPanel(tab, target?, opts?)`, `closePanel`,
  `usePaletteActions` and `usePageOverflowActions` exactly as 14 §5.5 writes them, from
  `web/src/lib/sidePanel.ts` and `lib/palette.ts`; the run page's Details section ids (`run-health`,
  `run-warnings`, `run-findings`, `run-meta`, `run-factors`) are this spec's, and `#finding-{index}` past the
  second opens `run-findings`; the run and sample ⋯ menus render `usePageOverflowActions()` after their own
  items; no panel on share links, so 18 keeps the rail there (2.2) and inline sections on the run (2.1);
  `StarStrip` at 132 px on Home's rows (14-E depends on 18-A); `components/FirstRun.tsx` (14-E) rendered by
  the runs list and `WelcomeCallout` removed from it; the panel toggle in `PageHeader`'s `aside` slot; 14-B's
  scaffold creates `pages/stars.css` and `pages/grid.css` with their `index.css` imports; `tokens.css` order
  19-A, 14-B, then 18-A's block; `keys.ts` and `Shortcuts.tsx` after 14-C; `DevKitPage.tsx` after 19-B and
  14-K; `make_guide_shots.cjs`, `guide-shots.json` and `GuidePage.tsx` hunks by 18-J after 14-F and 14-B.
- **15 (owner of threads, Markdown, the live feed, Ask, Agents):** the Threads and Ask tabs inside spec 14's
  panel; `GET /api/threads?run=` and `?sample=` (`ThreadSummary` with `mentions_me`, `first`, `comments`,
  `participants`, `live`) for the thread card and markers; `toPlainText` for the excerpt; `threadKey` from
  `lib/threads.ts` for every `openPanel("threads", …)`; `turnSatellite` from `lib/agents.ts` and the kit
  `Avatar` with `kind: "agent"` (size 20) on the card; `useStream("sample:<id>", …)` from
  `lib/liveStream.ts` for the markers' refetch; the read-only `<ThreadList readOnly scope />`
  (`section.thread-list.is-readonly`, 15 §2.14) placed by this spec on share pages; `ThreadsTab` renders this
  spec's Highlights here (`threadsAfter`) under its list and takes `transcript`. `Comments.tsx` and
  `CommentPanel.tsx` are deleted by 18-K after 15-G and 15-I (15-G does not delete them); the `.msg-comments`
  marker rules move from `pages/comments.css` to `pages/transcript.css` (18-E), so 15-G drops them from
  `comments.css` and 18-E makes no hunk there. 18-J's check hunks merge before 15-L; the shared sample
  check's hunk (`browser_check.cjs:286-300`) is 18-J's, with 15 §6.1's selectors.
- **16 (owner of the reports shelf and report views):** `ReportsShelf density="cards" heading="Made by this
  run" limit={3}` with `allHref` the Files tab (`?tab=files`), from `GET /api/runs/{slug}/reports`, in the
  aside and on a run's share page when the link has `include_files`; `reportHref(run, file)` for ⋯ › Open
  report and the Files tab's `report`, `image` and `markdown` rows; 16-G's run unfurl uses `StarStrip`; 16-J
  edits `mock/fixtures.ts` after 18-0.
- **17 (owner of the veil, claims, blind review):** the blind frame (2.2) used by judge audit items and 17's run
  frame (17 places the aside above the transcript under 1100 px); the study door reads `seen` from the study
  list and links to `/studies/:slug/review`; the Findings block of a study's audit run shows 17's `Veil`
  (`label="Shows the auditor's conclusions"`, `button="Show the findings"`, `blindLink`) only while the member
  reviews the study blind; the
  Files tab reads `files[].veiled` (17-H) and gives a veiled file no link; `Audit this judge` stays on the
  Results tab and in the palette; the audit run's page and file names are not veiled, its shelf, report
  views and Findings block are (16 and 17). The server side of the Findings veil (`run_detail` sending no
  `findings` for a study's audit run to a member reviewing it blind) belongs with 17-H's `files[].veiled`
  in `api/runs.py`; this spec makes no backend change. 18-K adds one finding to 17-E's `mock/studies.ts`.
- **19 (owner of motion and type tokens):** M2 (`useArrival`), M3, M4 (the readout `.grid-legend`, no scale),
  M5 (`.3`), M6 (`a.sample-star.is-selected`, `.star-selected` and `data-live` on the mark, `--glow-star`,
  `useLiveSlot("star")` from `lib/live.ts`), M9, M10, M20; the selection language of §2.6 for the landed
  message and the cursor; `data-reading` on the Transcript and Diff panels and the blind transcript; the
  empty labels and drawings of §2.5 marked 18, `away` inside `ItemNotFound`; `Satellite` at 20 on the thread
  card; running stars still in `--aurora`, outside the slot; a veil lifts at once. `--agent-1` is 19's
  apricot (`#ff9b57` night, `#b4460c` daylight); this spec's `--agent-1-soft` follows it through
  `color-mix`. 19-D lands on the check scripts before 18-J.
