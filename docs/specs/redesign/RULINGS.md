# Rulings across specs 14 to 19

Decisions by the design owner where two specs disagreed or left a question open. A ruling wins over any spec
text. Each spec is edited to agree; this file stays as the record until the build ends.

## Who owns what (the owner's definition wins; the others follow it word for word)

| Thing | Owner | Others |
|---|---|---|
| Shell, routes, sidebar, palette, action registry, side panel frame, `web/src/lib/sidePanel.ts` (`usePanel`, `openPanel`) | 14 | 15 to 18 call it exactly as 14 §5.5 writes it |
| Threads, the Markdown parser and `<Markdown>`, citation chips, agent step events, the live feed (`cosmos.live`, `/api/live`, the web client `web/src/lib/liveStream.ts`), Ask, Agents page | 15 | |
| Reports shelf (`ReportsShelf`, prop `density`), images, frames, write-up page, report docs, pages, block anchors | 16 | 14 and 18 place the shelf; they write `ReportsShelf density="cards" limit={n}` |
| The veil (`studies.has_seen`, `study_reveals`, the `Veil` component), claims, blind review, `--side-a` / `--side-b`, `cosmos.quotes` | 17 | 14, 16, 18 ask the veil; they never decide it |
| Run, sample, list pages, `StarStrip`, the constellation grid | 18 | |
| Motion and type tokens, shared keyframes and utility classes, `BrandMark`, `Satellite`, `EmptyState` drawings, `useArrival`, `useSlidingMarker`, `switchTheme`, the reduced-motion check | 19 | every spec uses 19's names |

Names settled:
- The component is `ReportsShelf` with `density` (`"cards"` or `"list"`) and `limit`. Not `ReportShelf`, not `variant`.
- The panel hook lives in `web/src/lib/sidePanel.ts`. `usePanel` takes a `hold?: ReactNode` field (17 needs it):
  when set it replaces the Threads and Ask content and removes the palette's Ask row for that page.
  `openPanel(tab, target?, opts?)`: `target` is a Details section id or a thread key; 18 uses that, not
  separate `section` and `thread` arguments.
- The live feed's web client is 15's `web/src/lib/liveStream.ts`. 19's `useLiveSlot` (the one-live-thing rule)
  stays in `web/src/lib/live.ts`, as 15 and 19 both already write.
- The sidebar's sliding marker is `.nav-marker` (the element is in 14's shell.css; the hook is 19's).
- The glow token is `--glow-star`. Panel slide is `--dur-180`.
- Spec 18's file is `18-run-sample-pages.md`.
- `cosmos.quotes` is created once, by package 17-B's author, with the interface of 17 §4.4 and 16's detection
  rules folded in; 16 imports it.

## The veil (human first)

Replaced by the sixth round below: conclusions show by default, and the veil holds only during blind review.

One rule everywhere: **before a person has seen a study's conclusions, Cosmos does not show them; one press
shows them, and that press is recorded.** A person has "seen" a study when they have answered every claim
blind, or pressed a reveal. `study_reveals` records it per person and study, with a `via` column
(`answered`, `chose`, and room for later causes such as opening a live audit) so features built later can
record a reveal for their own reasons.

- Veiled until seen: claim outcomes (the auditor's verdict, the recount, teammates' answers), the Write-up
  tab and write-up page, report views of the study's audit run (HTML reports, figures, Markdown), and on any
  shelf the facts that give results away (cards show kind, title and author only; figure thumbnails are a
  fixed glyph).
- Not veiled: the Brief, Search, Ledger and Transcript tabs, the audit run's own page and its file list (names
  only), experiment runs and their samples. These are the raw record. 17 lists this under "Known and accepted".
- Home keeps both doors. "Review them blind" is the primary button. "Read the write-up" is second and opens the
  write-up page, which shows the veil in place: the fixed line "Shows the auditor's conclusions", the button
  "Show the write-up" and the link "Review them blind first". After seen, Home's first door reads "See the
  claims".
- The veil is one component (17's `Veil`, label passed in) and one server rule (`studies.has_seen`). The server
  enforces it: no response sends veiled facts to a member who has not seen the study. Share links follow 16's
  reach rule and are never veiled (a share link is a deliberate showing).
- Threads and Ask on a study are held (14's `hold`) until seen. Agents stay out of blind review entirely.

## Open questions settled

- Sidebar shows Studies always, also for a project with none (the list page has an empty state). Navigation
  does not change shape between projects.
- Sample stars: a clean sample is starlight (the neutral star colour), not green. Notice is amber, dirty is
  red. Not started is a dim outline; running is aurora teal (for live runs, later). The sky reads as white stars
  with the few that need a look in colour. Counted labels ("11 clean") are plain text in `--fg-2`; green stays
  for explicit marks (checked, supported, applied).
- Run aside thread card: the newest open thread that mentions the viewer if there is one, else the newest open
  thread.
- "Open in a new tab" on a framed report keeps the 8-hour frame URL (16's default).
- Pages are edited in place with a version number and no history, for now.
- Private Ask conversations are kept until the person deletes them. Project admins see nothing of a private
  ask beyond what 15 already shows the agent's owner.
- The veil's server names are 17's: whatever 17 §4 calls the function (`studies.has_seen`) and the flag on
  API shapes (`seen`). 15's `veiled_claims` and any other spelling change to 17's.
- Dark `--agent-1` moves away from aurora teal (19's parity pass picks the hue; AA holds).

## Schema and shared files

- The migration chain is linear: 0024 (14), 0025 to 0027 (15), 0028 to 0030 (16), 0031 (17). One build
  package, `00-schema`, writes `src/cosmos/models.py` and all eight migrations from the specs, with the
  migration test passing, before any backend package starts. No other package edits `models.py` or adds a
  migration. Each spec's own schema package shrinks to nothing or to its non-schema files.
- Live runs and steering (cosmos PR #18) take 0032 and up.
- Files many packages add to (`web/src/api.ts`, `web/src/mock/server.ts`, `web/src/App.tsx`,
  `web/src/styles/index.css`, `web/src/styles/tokens.css`, `web/src/components/ui/index.ts`,
  `src/cosmos/api/app.py`, `docs/SPEC.md`, the browser check scripts, `CHANGELOG.md`): the build plan gives
  each a single owner per wave, or a scaffold package that lands the shared lines first. A spec's package list
  names its hunks in those files; it does not claim the file.

## Room for features built later (from the brief's "Live runs" section)

- 15: the thread composer takes its destination as a prop (today always the thread). Stream kinds for
  `cosmos.live.emit` are an open set; the write path accepts writer-sent sequence numbers so a retried batch
  is safe; payloads are opaque JSON; the secret scan runs on every batch; SSE only says a stream moved.
- 14: the palette's action registry and the overflow menu accept actions registered by any feature; status
  rows in lists take extra marks after the status (a later "steered · n").
- 17: the study page's tab list is data (a later "Hypotheses" tab after Claims); reveals carry `via`.
- 18: run status and sample stars allow not started, running and done; counted headers read correctly while a
  run is in progress ("12 of 18 samples").
- Project settings sections are a list a later feature can add to ("Runners").

## Second round (after the first integration pass)

- The veil's server function is exactly 17's: `has_seen(db, user_id, study)`. 15 and 16 use that argument
  order. Nothing is named `veiled_claims`.
- 15 §5.3 and §5.4 follow 14 §5.5 (scope, context, targets, threadsLead, threadsAfter, transcript, hold;
  positional `openPanel`; `takeAsk`). No `PanelSubject`, no `subject`, no `components/threads/AgentsBlock.tsx`.
  14's `usePanel` code block shows every field its prose names, `hold` included.
- Markdown renderer: 15 offers `parseMarkdown` and `renderBlocks` with the overrides `renderText`,
  `renderLink` and `renderImage`, which 16 uses. The `spans` option, the `span` node and `renderSpan` are
  removed from 15 (nobody uses them).
- Home after seen: "See the claims" is the primary button and "Read the write-up" stays second. Before seen,
  "Review them blind" is primary. One primary button on the card at any time. 14 and 17 write it so.
- Sample page: "Highlights here" sits under the thread list through 14's `threadsAfter`. It is not in Details.
  18 follows.
- Satellite sizes are 19's: 20 beside a turn, 28 in a list row (Home's Agents block), 40 on a card or page.
- Overflow menus: every page that has a ⋯ menu (16, 17, 18) renders 14's `usePageOverflowActions()` after its
  own items.
- A study's Threads and Ask before seen show 17's `Veil` through 14's `hold`, and nothing of 15's mounts.
  15's "Agents are off until you see the verdicts" empty state is dropped. The blind review page has no panel.
- Audit run files: 17-H stands. For a member who has not seen the study the server refuses the content of the
  audit run's result files (claims.json, review.json, the write-up, figures, reports) and keeps the raw record
  open (.eval logs, manifest.json, brief, launches, proposed, ledger, decisions). 16's veil on the kinds it
  owns uses the same rule and the same 409 shape. The Findings block of a study's audit run page shows the
  `Veil` until seen (18).
- Brief tab: open, except the sections that state conclusions ("The auditor's conclusions", "Review of the
  audit"), which 17 veils.
- Pages on a study are veiled until seen (16's reading stands). Pages on a run are not.
- MCP tools stay outside the veil (17's decision 11): the veil protects a person's own reading in the app.
  Listed under "Known and accepted"; the owner can change it.
- Check scripts and contract docs are edited in one order, at the end, by one package after another:
  19-D (the context and reduced-motion harness), 14-F, 18-J, 15-L, 16-K, 17-F, 19-E. A page package never
  edits `scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md`
  or `CHANGELOG.md`; it lists what its checks package must change. Each web package still runs the existing
  checks it can and says which ones it knowingly breaks until its checks package lands.
- Names that the steering specs (20 to 26, PR #18) point at: the focused page layout is 14's "review layout"
  (`shellLayout === "review"`), account settings sections are a list in 14, the composer destination prop is
  15's `ComposerDestination`, the drawn check is 19's `.check-draw` (M15).

## Third round: last fixes (builders follow these where a spec still says otherwise)

- Findings of a study's audit run are veiled on the server too. `run_detail` sends `findings: []` for a
  study's audit run to a member for whom `has_seen` is false (package 17-H), and 14's find endpoint leaves
  the findings of such runs out of its results for that member (package 14-A; until 17-A lands it uses the
  same interim rule as `HomeStudy.seen`).
- A document key's access check is `cosmos.reports.access.reaches_doc(db, caller, doc_key) -> bool` (package
  16-L). 16's `GET /api/comments?doc=` and 15's `GET /api/threads?doc=` both call it; 15-B imports it inside
  the doc branch so it can land first, and its doc-scope tests skip until 16-E lands.
- 16 §2.3: the veil covers report views of any audit run of the study, not only the current one (as 16 §2.8
  and 17 §4.1 say).
- 14 §4.2: the current audit run is `studies.current_audit`, spec 16 §4.10.
- 18 §12: the two "asks of 14" are met (`openPanel("details", "run-findings")` and `transcript`); ignore them.
- `web/src/styles/ui/overlay.css` is edited by 14-K and then 15-A only. `web/src/App.tsx` rows: 14-B first,
  then 15-I, 16-F and 17-D. `web/src/pages/DevKitPage.tsx`: 19-B first, then 14-K, then 15-A, 17-E and 18-I
  each in its own section, in any order.
- The thread card on the run page uses `turnSatellite(live[0].status)` from 15's `lib/agents.ts` (it has a
  mention status, not an agent activity).

## Fourth round: the sky keeps clear of text

- Decorative stars never sit behind text or data. In Cosmos the stars are the samples.
- The stars (the still starfield and the four twinkling ones, M1) show only in open layouts: the focused and
  review shells (a page not found there included: `NotFound` and `ItemNotFound` open nothing themselves) and
  `/setup`. They set `data-sky="open"` on the root while mounted (`useOpenSky`, `web/src/lib/sky.ts`). The app shell
  never opens the sky: every page of it, a project's first run, share links and its not-found pages included, keeps
  the two faint glows only.
- `--sky-image` is split into `--sky-glow` (the two glows, painted on `body::before` everywhere) and
  `--sky-stars` (the twelve still stars, painted on `body::after` under `:root[data-sky="open"]`). Light keeps
  `none` for both. The budget holds for both tokens.
- The stars keep to the side margins (x at most 16% or at least 84%), so a centred column never has one behind it.
- The stars show only above 1100px; at 1100px and below (where blind review's column covers more than 80% of the
  width) only the glows are painted.

## Fifth round: where the build left spec 18 (2026-11-13)

- Run grid, coloured by ops: a rejected op's star is drawn in `--star-dirty` and an applied-only star in
  `--star-pass`, not `--op-rejected` and `--op-applied`, because `--op-rejected` is under 3:1 on a selected tile
  in dark (`styles/pages/stars.css`, docs/ui.md). Spec 18 §2.1's table says so.
- The facet rails of the Runs, Interventions, Search and Highlights pages are `var(--w-nav)` (216px, the
  sidebar's width), not 220px, so every page title shares one left edge. Spec 18 §2.3 and §2.4 say so.

## Sixth round: conclusions show by default (the owner's decision, 2026-11-13)

The owner chose it on the pull request's open question: a study's conclusions show at once, and blind review
is a choice per study, as before the redesign. This round replaces "The veil (human first)" above and every
spec line that says a study is veiled until seen. The veil stays, as what a person reviewing blind is kept
from, so the one component, the one server rule, the 409 shape and every place that asks the rule stay.

- **The rule.** A study's conclusions show to a member unless that member is reviewing it blind. A member is
  reviewing a study blind from the moment they start blind review of it until they have answered every claim
  or pressed a reveal. Nothing is hidden from a member who never started.
- **Stored.** A new table `study_blinds` (`study_id`, `user_id`, `started_at`; primary key both; both foreign
  keys `ON DELETE CASCADE`; an index on `user_id`), model `StudyBlind`, records the start. It is added to
  migration `0031` (not on `main` yet, never deployed), whose docstring names both tables; no `0032`.
  `study_reveals` keeps its meaning and its `via` values.
- **`has_seen(db, user_id, study)`** keeps its name, argument order and callers. It is true when `user_id` is
  `None`; true when the member has no `study_blinds` row for the study; otherwise the rule of 17 §4.1 as built
  (a reveal row, every claim answered, or no claims with the claims read). `seen_studies`, `veiled_idx`,
  `veiled_file` and `note_seen` follow from it and stay in step. `seen` on every API shape keeps its name and
  now reads "the conclusions show to you".
- **Starting.** `POST /api/studies/{slug}/blind`: the same callers as `POST …/reveal` (a member's session or
  full token; the answers for an agent token, an upload token and a share link are the ones `…/reveal` gives).
  It inserts the member's `study_blinds` row if there is none (`ON CONFLICT DO NOTHING`) and answers
  `200 {seen, blind}`. It writes nothing when the member has a reveal row for the study, has answered every
  claim, or the study has no claims. A member cannot start again after a reveal.
- **`blind`** is sent beside `seen` wherever `seen` is sent: `"none"` (never started: everything shows),
  `"open"` (started and not seen: the veil holds), `"closed"` (started and seen).
- **`POST …/reveal`** with `blind: "none"` writes nothing and answers 200 with its usual shape.
- **Answers.** Unchanged in words: an answer is blind when the client says so, `has_seen` was false when the
  request arrived and it is the member's first answer to the claim. Since `has_seen` is false only while blind
  review is open, an answer given from the study page without starting is never blind.
- **Web.** With `blind: "none"` every page shows what it showed after seen: the Claims tab of 17 §2.2, the
  write-up, the reports, the findings, threads and Ask. The study header keeps `Review blind` and Home keeps
  both doors in the same order, `Review them blind` first; `Read the write-up` opens the write-up, shown.
  Every control that leads to blind review (Home's door, the study header, the palette's command, the unanswered
  rows' links) calls `api.startBlind(slug)` and then opens `/studies/:slug/review`; the review page calls it
  itself when opened directly with `blind: "none"` and a claim still unanswered. While `blind` is `"open"` the
  veil shows exactly where and as 17 §2.3 says, with the same labels; its link reads `Continue blind review`
  in place of `Review them blind first`. Home's first door reads `See the claims` when `blind` is `"closed"` or
  the member has answered every claim. The side panel's `hold` applies only while `blind` is `"open"`.
- **Blind review itself** does not change: one claim at a time, agents kept out, no reveal table after an
  answer, citations that do not link out.
- **Outside the veil**, as before: share links, MCP tools, agent tokens.
- **Mock.** The fixture study opens shown (`blind: "none"`). `?mock_blind=1` opens it with blind review open
  (the veil); `?mock_seen=1` opens it with blind review closed.
- **Principle 4** of the brief reads: a person's independent judgement is offered first. Home's first door is
  blind review, and a person reviewing blind sees no conclusion and no agent until they are done.

## Seventh round: six comforts (the owner asked for them, 2026-11-13)

The owner saw the redesign and asked for six additions: resizable columns, an evidence peek, reading mode, an
outline for long write-ups, picking up where you left off, and print. Each was designed against the code and
then corrected by a critic; the build follows that corrected design. The rulings below settle its open
questions and what the designs share. The same restraint holds: each addition is one mechanism in the kit or
`web/src/lib`, used by every surface that needs it, and at rest none of them is seen.

- **Resizable columns.** One kit component, `ColumnHandle`, and `lib/columns.ts`. Three columns have it: the
  side panel (`panel`), the reports rail of the study's Write-up tab and of the report view (`reports`, one
  remembered width for both homes), and the share link's notes rail (`notes`). Not the left sidebar, the
  study's and the run's asides, the drawer, phone sheets or the review layout. Limits live in CSS only (the
  handle measures them); the reading column beside a handle keeps 480px (`--w-read-min`); the reports rail
  opens at 340px (`--w-reports-rail`) on both homes; the panel stops at `--w-reading`. Nothing changes at
  1100px and under.
- **Pick up where you left off.** `ScrollMemory` and `lib/scrollMemory.ts`: Back, Forward and reload return to
  the place and, after keyboard use, the focus; a fresh navigation starts at the top. The old place is held
  while content arrives (the hold on `.app`), with `main` out of sight until it shows at its place, so no page
  goes to top-then-jump. No data router.
- **Evidence peek.** One kit hook, `usePeek`, and `lib/peek.ts`: a card on hover intent or focus, one at a
  time, no links inside, closed by Escape, scroll or leaving; none on touch, none in blind review, none where
  the evidence is already printed beside the text (quotes' margin notes, the Claims tab's citations). First on
  checked numbers and reference chips in write-ups, Markdown reports and pages, from data in hand. Then on
  message citations in threads, agent answers and trace steps, which need one message by its place: the read
  route `GET /api/samples/{id}/branches/{key}/messages/{seq}` and its share twin are added for it (package
  E-7; content capped at 4,000 characters; the same access rules as the messages list; plain text in the
  card, never HTML).
- **Outline.** `lib/outline.ts`, `DocOutline`, `useReadingRow`: first in the reports rail, from three
  headings, two levels, the reading row marked with `aria-current="location"`; a fold at the top where the
  rail is not beside the text. The rail's body holds still with its own scroll above 1100px on both homes.
- **Reading mode.** `lib/reading.ts`, `ReadingMode.tsx`: the key `f`, a quiet toggle in the page header and a
  palette command, on write-ups, report views (the HTML frame included, at full width) and pages. It is one
  attribute on the mounted shell, never a third layout; it hides the sidebar, the panel and the rail, keeps the
  header, and shows the outline's fold. No sky. Not on phones. `useRailShowing()` is the one place that says
  whether a rail shows.
- **Print.** `styles/print.css` in a `print` layer before `motion`, `lib/print.ts`, `Print.tsx`: write-ups,
  Markdown reports, images and pages print as light paper whatever the theme, marks legible without colour,
  one source line at the end; `Print` in the document's menu and the palette. An uploaded HTML page is not
  printed from Cosmos (`Uploaded page not printed`). `docs/ui.md` and the share dialog's help say that the
  browser's own header and footer print the address, which on a share link holds its token.
- **Fixed labels** are the designs' lists, word for word: `Side panel width`, `Reports width`,
  `Notes and details width`; `Matches the logs`; `Outline`; `Reading mode`, `Leave reading mode`,
  `Enter or leave reading mode`; `Print`, `Uploaded page not printed`.
- **Shared files.** Each package touches a shared file only in its own small hunk. `StudyWriteup.tsx`,
  `ReportPage.tsx`, `WriteupView.tsx`, `reports.css` and `writeup.css` are edited by several: the outline's
  rail rules land first in their track, the rail (`ReportRail`) is the column with the handle and its body
  (`.report-rail-body`) has the sticky `position`, `top`, `max-height` and `overflow`. `main.tsx`
  gains the column widths, `installPrintPrep` and a `ScrollMemory` in each router. The peek does not open on a
  focus that `ScrollMemory` gives back
  (`restoringFocus()`); the handle and the peek are hidden on paper.
- **Checks and docs.** The page packages (E-1 to E-6) prove their work with vitest, a throwaway browser probe
  and screenshots, and list the assertions they need; they do not edit `scripts/browser_check*.cjs`,
  `docs/ui.md`, `docs/SPEC.md`, `CHANGELOG.md` or the specs. Package E-8 adds those assertions, `print.cjs`,
  the docs, and the spec sections (resizing and the restored place in 14, the peek, outline, reading mode and
  print in 16, the motion notes in 19) as built.

## Eighth round: deleting an agent (the owner asked for it, 2026-11-15)

Until now an agent could only be switched off: it stayed in the list for good and counted towards the
project's 50. The owner asked for a way to delete one. As built (spec 15 §2.13 and §4.18):

- **Who and where.** Its owner or a project admin, from a "Delete" disclosure on the agent's page, the last
  one, after "Switch off": the step that cannot be undone sits after the one that can. One confirmation in the
  kit's dialog, then the Agents list. No delete button on the list's cards: fewer buttons, and nobody deletes
  an agent by a slip of the pointer.
- **What it wrote stays under its name.** A thread must still say who answered and show the trace of what it
  read once the agent is gone, so the row stays (`agents.deleted_at`) and its comments, answers, pages,
  highlights, tags and asks keep their author, marked `deleted` in the JSON and "· deleted" in the byline.
  Removing the row would have turned its answers into nobody's (the foreign keys set the author to null) and
  dropped their traces (mentions cascade).
- **Everything that lets it act goes.** Its tokens, key, use counts, webhook secret and settings (its
  instructions among them) are removed, its open mentions end ("Not woken · deleted"), and it cannot be
  mentioned, asked again or switched on. Auto-triage that named it is switched off, not left pointing at
  nothing.
- **The handle is free.** A new agent may take it and is a different agent: the old turns stay with the old
  one. The handle is unique among live agents only (`uq_agents_live_handle`, migration `0032`).
- **`POST …/agents/{handle}/delete`, not a new meaning for `DELETE`.** `DELETE` has switched an agent off
  since spec 05, is deployed and may be scripted; changing it to something that cannot be undone would break
  the one caller who relied on it in the worst way.
- **Fixed labels:** `Delete`, `Delete @<handle>`, `Delete @<handle>?`, `Deleted @<handle>`, `deleted`. The
  dialog's two sentences and the line "What it wrote stays under its name." are help text, as "Switch off"'s
  are.
- **Migrations.** `0032_agents_deleted` revises `0031`. The live-runs branch (PR #19) also carries a `0032`
  and a `0033` that revise `0023`: whichever of the two pull requests merges second renumbers its own and
  re-points `down_revision`.
