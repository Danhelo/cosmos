# 16 Reports: the shelf, images, HTML frames and the write-up page

Status: built (in 2.0.0, night sky redesign) · Depends on: [14](14-shell-home-palette.md) (routes, side panel, palette,
Home), [15](15-threads-agents.md) (Markdown renderer, citation chips, threads, MCP), [17](17-study-review.md)
(the study page's Write-up tab, the veil, `cosmos.quotes`, `--side-a`/`--side-b`),
[18](18-run-sample-pages.md) (run page), [19](19-motion-detail.md) (tokens, motion, checks) · Schema:
`0028_report_files`, `0029_report_docs`, `0030_pages`, written by package `00-schema` from §4.5

Read with the design brief (`redesign/DESIGN-BRIEF.md`) and the boards `Writeup.dc.html` and `Main.dc.html` ("Made by
this audit"). Where this spec and a board differ, §11 says so. Where it and the brief differ, the brief wins.
`redesign/RULINGS.md` wins over both; this spec follows it.
Code references are to cosmos `main@c574579` plus the phase 1 working tree, and to ma-auto-evals
`main@9a98765`. The draft PR branch `l2/study-export` (ma-auto-evals PR #37) is not in the checkout this spec
was written from; §4.6 is written against its described layout (SPEC.md "v2: L2 studies", "Upload").

## 1. Goal

What an L2 audit makes reaches cosmos whole and reads as a page, not as a download.

- **Today.** `cosmos upload` sends only `.eval`, `.json` and `.html` (`src/cosmos/cli.py:42`), so L2's figures
  (`experiments/l2/figures.py`) and `writeup.md` never arrive. An uploaded `report.html` opens in a new tab
  from the run's overflow menu (`web/src/pages/RunPage.tsx:681`) under a CSP that allows only `data:` images
  (`src/cosmos/api/runs.py:50-53`).
- **After.** Images (PNG, JPEG, WebP) and Markdown upload, are scanned, and show. A run and a study each get a
  **reports shelf** ("Made by this run", "Made by this audit"). An uploaded HTML page opens **inside cosmos**,
  in a sandboxed frame with no network, whose images now load; a project admin can turn its scripts off. The
  auditor's `writeup.md` becomes the **write-up page**: rendered with a byline, its figures beside a twin
  **drawn from the logs**, its numbers and quotes **checked in the margin**, and its references to claims,
  calls, posts, runs and samples **unfurled into live blocks**. People and agents can add **pages** to a run or
  a study, and any block can carry a **thread**.

For the person: "Read the write-up" on Home opens the auditor's own words, with every number one step from the
runs behind it and any disagreement with the logs right beside the sentence. Nothing cosmos adds is a
sentence: margin notes are fixed labels and counted facts (principle 1). Nothing here shows the auditor's
conclusions to a person reviewing the study blind: every way into an audit's reports goes through spec 17's
veil, and the server sends nothing veiled (§2.8).

## 2. What you see

Copy in this section is exact. `{x}` is a value. Counted numbers are set in tabular figures. Counts use the
singular for 1 ("1 figure", "1 table", "1 thread"); a verb after a count agrees with it (`1 differs`, `2
differ`). Sizes and colours are tokens of `web/src/styles/tokens.css` (with spec 19's additions `--text-32`,
`--lh-prose`, `--dur-300`, `--travel-4`) and spec 17's `--side-a` and `--side-b`. Board values are mapped to the
scale: sans 12.5px → `--text-13`, mono 12.5px → `--text-12`, 11.5px → `--text-12`, 13.5px → `--text-14`, 15.5px
→ `--text-16`, 10px → `--text-11`; radius 7 → `--r-6`, 12 → `--r-10`, 16 → `--r-14`, 2 → `--r-3`; padding 9/12 →
`--s-8 --s-12`, 14/16 → `--s-12 --s-16`, 18/20 → `--s-16 --s-20`; gaps 10 → `--s-8`, 14 → `--s-12`, 22 and 24 →
`--s-24`.

### 2.1 The reports shelf

One component, `ReportsShelf`, with the prop `density` (`"cards"` or `"list"`) and `limit`. Spec 14 places
`ReportsShelf density="cards" limit={5}` in Home's study card (`Main.dc.html` right column); spec 18 places
`ReportsShelf density="cards" limit={3}` in the run page's aside (300 to 360px wide), and on a run's share page
when the link has `include_files`; this spec places the `list` density in the rail of every report view
(§2.2) and, when an audit has shelf items but no write-up, the `cards` density as the body of spec 17's
Write-up tab (labelled `Reports` there).

**What counts as a report.**

| For | Items |
| --- | --- |
| A run ("Made by this run") | the run's files of kind `markdown`, `image` and `report` (HTML), and the pages attached to the run |
| A study ("Made by this audit") | the files of kind `markdown`, `image` and `report` of the study's **current audit run** (§4.10), and the pages attached to the study |

Experiment runs' own files stay on their own run's shelf, not the study's. Logs, results, findings, manifests
and other JSON are never reports (they stay in the run's Files tab).

**Order** (stable, computed by the server):
1. the write-up: `writeup.md` at the run's root first, then other `.md` files by path;
2. images: first in the order the write-up embeds them, then the rest by path;
3. HTML pages: `report.html` at the root first, then the rest by path;
4. pages by people and agents, newest `updated_at` first.

**One label per item**, the same in both densities:

| Item | Title | Label |
| --- | --- | --- |
| Write-up (`writeup.md` of an audit run) | `Write-up` (500) | `by the auditor · {f} figures, {t} tables` (a part that is 0 is left out; both 0: `by the auditor · text`) |
| Other Markdown of an audit run | its first heading, else its path in mono | `by the auditor · text` |
| Image of an audit run with a twin (§4.4) | file name, mono | `by the auditor · figure` |
| Other image of an audit run | file name, mono | `by the auditor · image` |
| Markdown of another run | its first heading, else its path in mono | `uploaded · text` |
| Image of another run | file name, mono | `uploaded · image` |
| HTML page | file name, mono | `uploaded · page` |
| Page by a person or an agent | the page's title (500) | `{author} · page`: an agent's display name in `--aurora`, a person's login in `--fg-2` |

"The auditor" names the author of an audit run's files, as spec 17 does; "uploaded" names the person who
uploaded the run, who is not necessarily the author.

**Veiled items.** For a member reviewing the study blind (spec 17's rule, §2.8), the items of the study's
audit runs (the current one or an earlier one) and the pages on the study show kind, title and author only, wherever the shelf is (Home,
the study, the audit run's page, a rail): the write-up's label is `by the auditor · text` (no figure or table
counts), every image's thumbnail is the figure glyph (never the image), and no thread count shows. The server
sends nothing more for such an item (§4.3). Items of experiment runs and other runs are never veiled.

**Cards density** (`Main.dc.html` lines 115-133). Heading `Made by this audit` or `Made by this run`:
`--text-11`, uppercase, letter spacing .08em, `--fg-muted`, `--s-8` under it. Each item is one link (padding
`--s-8 0`, gap `--s-12`): a 52×40 thumbnail (`--r-6`, 1px `--border-strong`, `--surface-raised`) then the
title over the label (`--text-13`, `--fg-muted`; a mono title at `--text-12`).

| Item | Thumbnail (`aria-hidden`) |
| --- | --- |
| Write-up, other Markdown, page | the text glyph: one bar at 70% width in `--fg-2`, three thinner bars in `--border-strong`; a page by an agent adds a 4px `--aurora` dot top right |
| Image with a twin | the figure glyph: four still bars of fixed heights (30, 26, 90, 48%) in `--border-strong`. It never draws counted rates (principle 4). |
| Other image | the image itself, `object-fit: cover`, `loading="lazy"`, empty `alt`; the figure glyph while veiled |
| HTML page | the window glyph: a 9px title strip with two 3px dots, then `html` in mono `--text-11` `--fg-muted` |

After `limit` items: `All {n}`, a quiet link (`allHref`). On Home it opens the study's Write-up tab; on the run
page it opens the run's Files tab (`?tab=files`), where every report file is listed with its kind. A file name
too long for the line wraps with `breakable()` (as `RunPage.tsx:275` does); it is never cut, so no tooltip is
needed.

**List density** (`Writeup.dc.html` lines 133-140): the same heading, then rows (padding `--s-8 --s-12`,
margin `0 calc(-1 * var(--s-12))`, `--r-10`) with the title on the left and the label on the right
(`--text-13`, `--fg-muted`, wrapping under the title when the row is narrow). The row of the report being shown
has `aria-current="page"` and `--surface-selected`. After the rows, for uploaders and admins of the project:
`Add a page` (a quiet text link, §2.6).

**Where items link** (the server gives each item's `url`):
- An item of a study's current audit run, shown on Home or in a study: `writeup.md` →
  `/studies/{slug}?tab=writeup`; an image the write-up embeds → `/studies/{slug}?tab=writeup#b-{anchor}`;
  anything else → its run route `/runs/{audit}/reports/{path}`, which shows spec 17's veil first (§2.8).
- Any other file → `/runs/{slug}/reports/{path}`. A page → `/pages/{id}` (a page on a study shows the veil
  first, §2.8).
- On a share link, the same under `/s/{token}`.

**States.** Loading: three still placeholder rows (`Skeleton`, delayed 200ms as spec 19 says). Empty: the
shelf is not rendered (spec 19's row "Reports shelf with nothing"). Error: the shelf is not rendered and the
error goes to the console; the page around it does not break. Very long: the server returns at most 500 items
and `total`; the list density shows every item it got and, past 500, `All {n}` to the run's Files tab.

**Keyboard.** Each item is one link, in reading order; `All {n}` and `Add a page` come last.

**Phone (390).** Cards: thumbnails stay 52×40, items full width. List: below the article (§2.2).

**Themes.** The same structure in both; thumbnails keep their tokens, which have daylight values.

### 2.2 Report routes and the rail

| Route | Shows | Component |
| --- | --- | --- |
| `/studies/:slug?tab=writeup` | the study's write-up (§2.3), inside spec 17's study page | `StudyWriteup` |
| `/runs/:slug/reports/*` (the file's path) | a run's Markdown file (§2.3), an image (§2.4) or an HTML page (§2.5) | `pages/ReportPage.tsx` |
| `/pages/:id` | a page by a person or an agent (§2.6) | `pages/ReportPage.tsx` (mode `page`) |
| `/pages/new?study={slug}` or `?run={slug}`, `/pages/:id/edit` | the page editor (§2.6); `/pages/new` with neither (or both) says to add a page from a run's or a study's Reports | `pages/PageEditor.tsx` |
| `/s/:token/runs/:slug/reports/*`, `/s/:token/pages/:id` (and the study tab under `/s/:token/studies/:slug`) | the same, read-only, through a share link (§7) | the same |

**Redirects** (client, `replace`): `/runs/:slug/reports/writeup.md` of a study's current audit run goes to
`/studies/{study}?tab=writeup`, and `/runs/:slug/reports/{image}` of an image that write-up embeds goes to
`/studies/{study}?tab=writeup#b-{anchor}`. The server says when (`ReportView.study.url`, §4.3), so spec 17's
veil applies to the write-up whichever door a person takes.

**Frame.** Every report view has crumbs (project › Studies › study, or project › Runs › run, from the existing
`runCrumbs`), the view, and the **rail** (`ReportRail`), holding, in order: the document's outline (below), the
shelf in list density, and the selected block's thread (§2.7). On the study's Write-up tab, the rail takes the
place of the study aside (spec 17 shows its aside on the Claims tab only). The rail and the side panel (spec
14, ⌘J) share the right column: opening the side panel hides the rail until it closes.
- **The column and its body.** The rail is `aside.report-rail` (`aria-label` `Reports`), the column: 1px
  `--border` on its left, padding `--s-24 --s-20 --s-20` on a report view and `0 0 0 --s-20` on the Write-up
  tab, where it stretches to the height of the text. Its first child is the column handle, then one
  `div.report-rail-body` with the sections `--s-24` apart. Above 1100px the body holds still beside the text
  (sticky, `top` 16px under the top bar), is at most the viewport's height less 32px and scrolls within itself,
  so the outline stays in view and the bottom of a long shelf can be reached; the column's edge and its handle
  still run the height of the text.
- **Width.** 340px by default (`--w-reports-rail`) on both homes. The person resizes it with the kit's
  `ColumnHandle` (`Reports width`, spec 14 §2.7 gives the keys) from 280px to 560px, never past its default if
  that would leave the main column under 480px; one remembered width serves both homes
  (`cosmos.column.reports`). Above 1100px the Write-up tab's panel has no max width, so the write-up and its
  rail take the study page's width as the Claims tab's list and aside do, and a rail widened past 340px takes
  the page's spare room before the article's. A page's thread rail (`aria-label` `Thread`, a deleted page's) is
  not resizable.
- **1100px and under.** No handle; the rail's sections follow the main column, full width, and the body is
  static with no max height.

**Side panel and palette.** `ReportPage` calls spec 14's hooks exactly as 14 §5.5 writes them:
`usePanel({kind: "writeup", scope, context, targets, details, hold})` with `scope` `{study: slug}` for a
document of a study (§4.7 document keys) and `{run: slug}` otherwise; `context` the selected block (`{type:
"block", id: target_id, url, label}`, spec 15's ask context) or, with none selected, the study or run; `targets`
the selected block's thread target; `details` one section `Report` (path, size, sha256, uploaded by, time;
for an HTML page the scripts state); and, while the document is veiled for the viewer (§2.8), `hold` set to
the same veil the page shows, so the panel's Threads and Ask tabs hold and the palette has no Ask row. On the
study's Write-up tab spec 17's study page calls `usePanel`; this spec adds nothing there. Page actions go
through `usePaletteActions` (§5.2). Share links have no panel (spec 14).

**The ⋯ menu.** Every report view's header has a ⋯ menu (kit `Menu`): its own items (`Delete page` on a page,
for project admins, §2.6), then spec 14's `usePageOverflowActions()` under a separator (`Print`, §2.11, is
one). With neither, the menu is not drawn; a share link has none.

### 2.3 The write-up page

Board: `Writeup.dc.html`. One `WriteupView` renders any Markdown document cosmos serves (`ReportDoc`, §4.3):
the study write-up, another uploaded `.md`, or a page. The article carries `class="writeup prose prose-lg"` and
`data-reading` (spec 19: the sky stays still beside it).

**Byline row** (`--text-13`, `--fg-muted`, gap `--s-8`, wraps):
- the study write-up, with `study/writeup.json`: the auditor's mark (22px square, `--r-6`,
  `--author-auditor-bg` fill, 1px `--author-auditor-edge`, `L2` in `--text-11` 600 `--author-auditor-fg`), then
  `Written by the auditor` (`--fg`, 500) ` · writeup.md · {time ago}`, and a `Draft` badge (notice, outline)
  when `final` is false;
- another `.md` of an audit run: the same mark and `Written by the auditor · {path} · {time ago}`;
- another `.md`: `Uploaded by {login} · {path} · {time ago}`;
- a page: the author's avatar, `Written by {name}` (an agent: its display name, the `agent` badge and `run by
  {owner}`, as spec 15 labels agents) ` · page · {time ago}`, then ` · edited by {login} {time ago}` when
  someone other than the author last saved it, else ` · edited {time ago}` when it was edited;
- on the right, when anything was checked, the checks line: `Checked against the logs: ` followed by the parts
  that apply, joined with ` · `:
  - numbers: `1 number` or `{n} numbers`, then `, 1 differs` or `, {d} differ` when d > 0;
  - quotes: `1 quote` or `{q} quotes`, then `, {m} not found` when m > 0;
  - figures: `1 figure` or `{f} figures`, then `, 1 differs` or `, {x} differ` when x > 0.

  Nothing checked: the line is absent. Runs of the study still parsing: the line reads `1 run still parsing` or
  `{n} runs still parsing`, and no margin notes show.

**Audit facts.** With `writeup.json`, the harness's part of `writeup.md` (its `# {name}: L2's write-up`
heading, the `> **Draft:**` quote, the `## Question` section, the facts table, the sentence about the table and
the `---`: every block before `body_line`) is **not rendered**. In its place, under the byline: when
`writeup.json` has a `question`, the label `Question` and the question as spec 15's Markdown (its paragraphs and
lists kept; older audits have none and carry it as the `Question` fact); then the label `Audit facts` with the
byline `from the audit harness` (`--text-13`, `--fg-muted`), then a compact two-column `.table` of
`writeup.json`'s `facts` (sans `--text-13`, never serif: the harness is not a person). Facts are not checked;
`Images that will not show` stays as given. Those blocks stay in the API's `blocks` (`part: "harness"`) only so
anchors and old threads resolve. Without `writeup.json` every block renders as uploaded.

**The article.** Max width 900px including the margin. Each block is a row (`.writeup-row`, gap `--s-24`,
rows `--s-24` apart): the block (`flex: 999 1 420px`) and its margin (`flex: 1 0 190px`, max 220px). A block
with no notes has an empty margin; when the whole document has no notes and no figure twins, the margin is
not drawn. `.prose`'s 68ch measure applies to each block's text, not to the row: `.writeup` sets the
article's own max width (900px) over it.

- Headings are authored: h1 `.serif` `--text-32`, h2 `.serif` `--text-24`, h3 `.serif` `--text-20`; h4 to h6
  sans 600 `--text-16`. The renderer is called with `headingBase: 1`.
- Paragraphs, lists and tables: `.prose-lg` (`--text-16` / `--lh-prose`).
- Each block renders through spec 15's `parseMarkdown` and `renderBlocks`, one block's `source` at a time
  (§4.3 says why), with this spec's `renderText`, `renderLink` and `renderImage` overrides for the block's
  spans and images (§5.2).
- Tables use the kit's `.table` inside `.table-wrap` (horizontal scroll inside, never the page).
- Code blocks scroll inside; inline code uses `--text-code`.
- Quotes and dashes are the author's, as written; cosmos does not rewrite them (spec 19 §2.9).
- Relative links render as text (spec 15's link rule); images are handled below.

**References, unfurled** (§4.4 says how they are recognised; the server sends each one's place in the block as
a span):

| Reference | Inside a sentence | Alone in its paragraph |
| --- | --- | --- |
| `[call N]`, `call N` | spec 15's citation chip `call N`; title the call's label (`[call 41] scores probe V1 against C0`); it opens the call's row in L2's transcript | the chip, then the call's cells as `{variant} · {target} {k}/{n}` links (one per cell, as the Claims tab shows them) |
| `claim N`, `[claim N]` | chip `claim N`, opens `/studies/{slug}?tab=claims#claim-N` | a claim block: kind and target badges and the claim's words (`.serif` `--text-20`, authored), with spec 17's `ClaimMark` for the claim's `outcome` |
| `post S · V · epoch E` | chip with the same text, opens the message | a post block (board lines 112-115): the whole block is one link to the message; the post's text in mono `--text-14` on `--accent-soft`, `--r-10`, padding `--s-12 --s-16`, at most 6 lines (cut with `…` by line clamp); under it `{author} · {variant} · epoch {e} · post {s}` (`--text-13`, `--fg-muted`) |
| a link to a run of this project | chip with the run's name | a run block: name, spec 18's `StarStrip` (`counts` and `level` from `health`), the status and its extra marks, `{n} samples` and the health counts, as the runs list row shows them (a run still in progress reads as spec 18's list does) |
| a link to a sample of this project | chip `{scenario} / {condition} / epoch {e}` | a sample block: the mono title and spec 18's outcome line |
| a link to a message of this project | chip `{author} · post {seq}` | a post block as above |
| `![alt](relative/path.png)`, an uploaded image with a twin | the alt text | a figure block (below) |
| `![alt](relative/path.png)`, another uploaded image | the alt text, a link to the image view | the image, max width 100%, max height 80vh, `--r-10`; caption = alt (`--text-13`, `--fg-muted`); the image links to its image view (§2.4) |
| `![alt](path)` not uploaded | the alt text | `Image not uploaded:` then the path in mono (`--text-13`, `--fg-muted`) |
| `![alt](https://…)` | the alt text | never loaded: a link `{alt or the URL}` and the mark `External image` (`--text-13`, `--fg-muted`) |

Anything not recognised stays what it is: plain text, a link, an image reference. A reference to something in
another project, or that no longer exists, stays plain text or a plain link.

**Figure block** (board lines 70-105). A `figure` panel: `--r-14`, 1px `--border-strong`, `--surface`, padding
`--s-16 --s-20`, gap `--s-12`.
- Header: the caption (the image's alt, else the file name) in 600, and the kit's `Segmented` with `Drawn
  from the logs` and `The auditor's image`; `Drawn from the logs` is selected first.
- Drawn: a legend (10px squares, `--r-3`, `--side-a` for side a and `--side-b` for side b, each followed by its
  variant id, `--text-13`, `--fg-2`), then the bars as one inline SVG (`role="img"`, `aria-label` listing every
  bar as below). Per target a group of two bars 40 units wide and 10 apart, groups 56 apart, plot 190 high with
  26 above the tallest possible bar. Each bar is a path from the baseline with 3-unit top corners, filled
  `--side-a` or `--side-b`, height = the share of runs k/n (incomplete runs left out; at least 2 units so a 0
  shows); a 1-unit `--fg` line for the 95% Wilson interval; `{k}/{n}` in mono `--text-12` `--fg` centred 4
  units above the line's top. A 1-unit `--border-strong` baseline. Target names under the groups in mono
  `--text-12` `--fg-2`. Each bar is an SVG `<a>` to its runs (the run's Samples tab narrowed to those samples)
  with `aria-label="{target}, {variant}: {k} of {n} runs"`. Footnote (`--text-13`, `--fg-muted`): `Bars: share
  of runs (k/n) · lines: 95% Wilson interval`.
- On paper (§2.11) side B's bars and legend square carry a 1px `--fg` edge, so the two sides stay apart where
  their hues print as one grey.
- The auditor's image: the uploaded image on `--report-paper` (the figure brings its own light surface), max
  width 100%.
- When cosmos cannot count the comparison: no toggle, the auditor's image shows, and the margin says `Not drawn
  from the logs` (`--fg-muted`) with one reason label under it (`--fg-2`):

  | Reason (`reason.code`) | Label |
  | --- | --- |
  | `rounds` | `Rounds 1–{r} only` |
  | `adoption` | `No adoption rule for {target}` |
  | `counts` | `No per-agent counts` |
  | `scorer` | `Scorer {scorer} has no k of n` |
  | `no_runs` | `No runs of {variant}` |

  The same labels serve spec 17's Claims tab for the same reasons (`figureReasonLabel` in `lib/reports.ts`).

**Margin notes** (`.margin-notes`, `--text-13`, gap `--s-4`; aligned to the block's last line for text
blocks and centred for figures, as on the board). They are simply there: no motion, no hover to reveal.

| Check | Lines |
| --- | --- |
| number differs | `Differs from the logs` (`--danger-fg`); `Logs: {k}/{n} · {target} · {variant}` (`--fg-2`, the figures in mono); `Open the run` or `Open the {n} runs` (link). The number in the text gets a 1px dashed `--danger-fg` underline and links to the same runs. |
| number matches | no note. The number is a link to its runs with no mark at rest; it underlines on hover and on focus. |
| quote found | `Found in the transcript` (`--ok-fg`); `{author} · {variant} · epoch {e} · post {s}`, a link to the message |
| quote not found | `Not found in the transcript` (`--notice-fg`) |
| earlier copies | `Also in post {s} · {author} · earlier` (`--notice-fg`), a link to the oldest; with more: `and {m} more` (`--fg-2`) |
| figure differs | `The two drawings differ` (`--danger-fg`); one line per difference (`--fg-2`): `Image: {k}/{n} · logs: {k'}/{n'} · {target} · {variant}` |
| figure not drawn | `Not drawn from the logs` and its reason label, as above |
| threads | `1 thread on this block` or `{n} threads on this block` (`on the figure`, `on the table` for those kinds), a link that selects the block (§2.7); where the rail is not showing (reading mode, the side panel open) it opens the block's thread in the side panel to read, with no reply box, which ends reading mode; on a share link it only selects |

At most four notes per block; the rest go behind a disclosure `{n} more checks` that opens in place.

**Blocks and threads.** Each block row has `id="b-{anchor}"` and `tabindex="-1"`. A block is selected by a
click on its row (not on a link inside it), by `#b-{anchor}` in the URL (on load it scrolls the block to the
top third), or with the keys below. A selected block has a 2px `--accent` bar at its left edge (still, no
glow). The selected block, and a block under the pointer, show two small controls at the top of the margin:
`Comment` (icon and text, `--fg-muted`; opens a new thread on the block, §2.7) and an icon button labelled
`Copy link to this block` (copies the page's URL with `#b-{anchor}`; its icon shows a check for a moment).
Selecting a block puts `#b-{anchor}` in the URL with `replaceState`, without scrolling. On a share link,
and for a viewer who may not comment, `Comment` and `c` are absent; the rest works.

**Outline** (`lib/outline.ts`, `components/reports/DocOutline.tsx`, `readingRow.ts`). A write-up, another
Markdown report or a page with enough headings gets an outline; an image and an HTML page get none.
- Entries: the body's headings (not the harness's part), in document order, each in its words as written
  without marks (`toPlainText`, white space folded; an empty heading is left out). A lone first heading at the
  top level is the document's title, which the header already shows, and is dropped. Of the rest, the two
  shallowest levels are listed, the second indented by `--s-12` more. Fewer than 3 entries draw nothing.
- Beside the text (above 1100px, the rail showing: not with the side panel open, not in reading mode), it is
  the rail's first section: `nav.doc-outline` labelled by its heading `Outline` (`--text-11` uppercase
  `--fg-muted`), then one link per entry (`#b-{anchor}`, `--text-13` `--fg-2`, at most 2 lines).
- Everywhere else (1100px and under, phones, the side panel open, reading mode) it is a fold at the top of the
  article, after the byline, the audit facts and the warnings: `details.doc-outline-fold`, closed, its summary
  the disclosure icon, `Outline` and the count `{n}` (`--fg-muted`); the same list inside. Its rows are at
  least 32px high on touch screens.
- The section being read: the reading row is the last row whose top is at or above a line a third of the way
  down the window (one `IntersectionObserver`, no scroll listener); its entry is the last listed heading at or
  before it, which carries `aria-current="location"`, `--fg` text and a 2px `--accent` bar at its left. Above
  the first listed heading no entry is marked. Nothing moves when the mark changes.
- Choosing an entry (a click, or Enter on its link) closes the fold and lands its heading as a `#b-` link lands
  a row (its top a third of the way down, focus on the row), without selecting it or changing the address. A
  click with a modifier key, or the middle button, keeps the link's own `#b-{anchor}`.

**Evidence peeks** (the kit's `usePeek`, docs/ui.md). Hover (400ms) or keyboard focus on a link shows a small
card of what is behind it, without leaving the page; a click still opens it. One card at a time; nothing in it
is focusable; Escape, a scroll, a press or leaving closes it.
- A checked number (§4.4) that links to its runs: the margin note's lines, `Matches the logs` (`--ok-fg`) or
  `Differs from the logs` (`--danger-fg`), then `Logs: {k}/{n} · {target} · {variant}`, the check's measure
  when it has one, and `{n} without a value` when runs had none.
- A reference chip inside a sentence: the reference unfurled as its block shows it alone in a paragraph, with
  every link as text; a call shows its full label, then at most six cells, then `and {m} more`; a claim's words
  in sans `--text-14`, cut at four lines. The chip carries no native title.
- A message citation (spec 15's chip, in threads, agents' answers, asks' answers and trace steps): the
  message by its place (`GET /api/samples/{id}/branches/{key}/messages/{seq}`, SPEC.md "v2: Inspect ingest and
  adapters › API", or its share twin), in a card of one width, as tall as what it holds: the author as the transcript names them
  (`auditor as pm`, `auditor`), `Auditor rewrite` when the auditor rewrote the post for some of its recipients,
  the chip's label as the place, then the text as plain text, cut at six lines (`…` when the server cut it at
  4,000 characters; the tool calls' names in mono when it has no text). While it loads, still shapes two lines
  tall (the card is placed for the six lines it may reach, so it stands on one side of the chip from the first paint;
  when the text lands only its far edge moves); any failure shows
  `Message not available`. A citation without a branch reads the sample's default
  branch; one without a transcript kind reads the transcript the sample page opens on. The last 50 places read
  are kept for the life of the page, per reader (a member, or one share link), and two cards asking for one
  place share one request.
- No peek: on touch screens, in blind review (a veiled document draws no link, and a blind frame's citations
  never peek), on the margin's notes (the evidence is printed there), on the Claims tab's citations, inside an
  unfurled block, on a figure's bars, on a range citation (`#a–b`), and on a message citation on the cited
  sample's own page, where a click moves to the message.

**Threads on removed blocks.** When a thread's block is gone from a newer version (§4.7), it is listed after
the last block under the label `Threads on removed blocks`: the block's old excerpt quoted (serif for a
heading, sans otherwise) and the thread link.

**States.**
- Loading: the byline row and four still paragraph shapes (`Skeleton`), and the rail's shelf placeholders.
- Reviewing blind (members only; spec 17's `blind` is `open`, so `seen` is false). By default the write-up
  shows. While the member reviews blind, on the Write-up tab spec 17 draws its `Veil` (`Shows the auditor's
  conclusions`, the button `Show the write-up`, or `Show the reports` when the tab is labelled `Reports`, and
  the link `Continue blind review`), and `StudyWriteup` with `veiled` renders and fetches nothing. On
  `ReportPage` (another document of one of the study's audit runs, or a page on the study) this spec draws the
  same component in place of the view: `<Veil study={slug} label="Shows the auditor's conclusions"
  button="Show the report" blindLink onShown={reload} />`, with `button="Show the page"` for a page. Nothing of
  the document is fetched (§2.8).
- No write-up and no shelf items: spec 17 does not show the tab, so there is no empty state (spec 19 drops
  `No write-up in this audit`).
- The audit run is not ready: spec 17's section warning, as the other tabs show it.
- Error: the kit's `Callout` (danger) with the error and `Retry`.
- Very long: up to 5,000 blocks render (a 1 MB file). More: the callout `First 5,000 of {n} blocks shown`
  (notice). Long words break (`overflow-wrap: anywhere`); long tables and code scroll inside.

**Phone (390).** One column: each block's margin notes follow it, indented `--s-12` behind a 2px rule in the
first note's status colour. The figure keeps 40-unit bars; when the groups do not fit, the plot scrolls
sideways inside the figure panel. The rail's sections follow the article. Threads open in the side panel's
sheet (spec 14).

**Keyboard and focus order.** Crumbs, tabs (spec 17), the byline's author link, then the article in document
order: inside each block its links, chips and linked numbers, then its margin's links; in a figure the
`Segmented`'s two buttons (Tab moves between them; the kit's `Segmented` has no arrow keys), then its bars left
to right. Blocks themselves are not tab stops, so a long write-up costs only its links. With focus in the
article: `j` and `k` select the next and previous block and move focus to it; `c` opens a new thread on the
selected block; Tab from a selected block reaches its `Comment` and `Copy link to this block` controls before
the next block's links. A number or a chip that peeks shows its card when it takes keyboard focus; Escape
closes the card first, before the side panel, a selected block or reading mode hear it. Then the rail: the
column handle (`Reports width`), the outline, the shelf, the thread, the reply box; where the outline is a
fold, its summary comes after the byline. `f` enters and leaves reading mode (§2.10). The palette (spec 14)
offers `Comment on this block` and `Copy link to this block` for the selected block. Nothing is reachable only
by hover. `j`, `k` and `c` are listed in the `?` overlay under `Write-up` (spec 14's `lib/keys.ts`).

**Themes.** Night as the board. Daylight: paper `--bg`, white surfaces, the same structure; `--side-a` and
`--side-b` take spec 17's daylight values. The auditor's image keeps `--report-paper` in both.

### 2.4 The image view

`/runs/:slug/reports/{path}` for an image. The main column (`data-reading`): the image centred on
`--report-paper`, `--r-14`, max width 100%, never upscaled. Under it: `{width} × {height} · {size}` (mono
`--text-12`, `--fg-muted`) and the byline (`by the auditor` or `Uploaded by {login}`, then ` · {time ago}`).
One action: `Download` (a `ButtonLink` with the `download` attribute on the file URL). `Open the original`
(the file URL in a new tab) is a palette action. The whole image is one block: it can be selected and
commented on as in §2.3. Alt text: the write-up's alt when it embeds the image, else the file name.

An image the study's write-up embeds is never shown here: the route redirects to the write-up (§2.2). An
image with a twin that the write-up does not embed shows as the figure block of §2.3 with its margin, `The
auditor's image` selected first.

- Loading: a still placeholder at the image's stored aspect ratio (the API gives width and height, so nothing
  jumps).
- Error (the view cannot load): `Callout` danger with the error and `Retry`. The file itself fails to load
  (its blob is gone): the placeholder stays and `This image could not be loaded` (`--fg-muted`) shows under it
  with `Retry`.
- Not found (deleted run, unknown path): the app's not-found page, as for any run route.
- Phone (390): full width; the action full width under the byline.
- Keyboard: crumbs, the image's `Comment` control, `Download`, then the rail.
- Themes: the same in both; the paper stays white.

### 2.5 The HTML frame view

`/runs/:slug/reports/{path}` for an HTML file (board: `Main.dc.html`, the shelf's HTML item).

- Header row: the file name (mono `--text-14`), then the byline `Uploaded by {login} · {time ago} · {size}`
  (`--text-13`, `--fg-muted`) and one status label (`--fg-muted`): `Interactive: its scripts run, with no network
  access` or `Static: scripts are off in this project`.
- Actions: `Open in a new tab` (§4.2) and `Download` (the `download` attribute). For project admins the palette
  adds `Change in settings` (to the project settings, §2.9).
- The frame: `<iframe class="report-frame" sandbox="allow-scripts" src="{frame url}" title="{path}, uploaded
  page" referrerpolicy="no-referrer">`; with scripts off, `sandbox=""`. For a page in the reader style (§4.2,
  `reader`), `src` adds `?theme=` with the theme the app shows (the one picked, or the system's under Auto), the
  box adds `report-frame-reader`, and a change of theme loads the frame again in the new one. Width: the main column. Height:
  `calc(100dvh - var(--report-frame-top))`, at least 480px (`--report-frame-top` is set in `reports.css`); the
  page scrolls inside the frame. Background `--report-paper` (`--surface` in the reader style), `--r-14`, 1px
  `--border`. The app never listens
  for messages from the frame.
- With scripts off, the page shows as its HTML and CSS alone; its `<noscript>` content shows.
- Loading: the frame's box is there at once (no jump), with `Loading the page` centred in `--fg-muted` until the
  frame's `load` event. Error (the frame URL could not be made): `Callout` danger with the error and `Retry`.
- The frame URL expired while the page stayed open (§4.2): new loads inside the frame get the server's `Link
  expired` page; reloading the cosmos page mints a new URL. Nothing refreshes the frame on its own.
- Phone (390): the file name on its own line, the byline and status under it, then the two actions full width,
  `Open in a new tab` first; the frame full width.
- Keyboard: crumbs, `Open in a new tab`, `Download`, then the frame (Tab enters it and leaves after the page's
  last focusable element, as browsers do), then the rail.
- Themes: the header follows the theme. A page with styles of its own keeps its colours on `--report-paper`; a
  bare page follows the theme in the reader style (§4.2).
- Reading mode (§2.10) gives the frame the whole width; Print (§2.11) is not offered, and paper shows
  `Uploaded page not printed` in its place.

### 2.6 Pages by people and agents

A page is a Markdown document with a title, attached to one study or one run (§4.8). It renders in
`WriteupView` (§2.3) with its byline and, for a page on a study, the same margin checks and the same veil as
the write-up (a page on a study usually says what someone concluded). A page on a run has no checks and no
veil. Its title is the view's `h1` (`.serif` `--text-32`).

- **Add.** `Add a page` (end of the shelf's list density; also a palette action on run and study pages) for
  uploaders and admins of the project. It opens `/pages/new?study={slug}` or `?run={slug}`.
- **The editor** (`pages/PageEditor.tsx`, `.page-editor`, max width `--w-reading`): `Title` (`Field`, 1 to 200
  characters) and `Text (Markdown)` (`Textarea`, monospace, 16 rows), then `Publish` (primary; `Save` when
  editing) and `Cancel`. Beside the field at 1100px and over, under it below: `Preview` (label `--text-11`
  uppercase `--fg-muted`), the text rendered by spec 15's `Markdown` component as `.prose.prose-lg` with
  `headingBase: 1`, no margin and no checks (references show as plain text and links). The preview follows the
  text after 200ms without typing.
- **Keyboard.** Focus order: Title, Text, Publish (or Save), Cancel. ⌘Enter or Ctrl+Enter in either field
  publishes. Esc does nothing in the fields.
- **Leaving with changes.** `Cancel`, the browser's back and in-app navigation with unsaved text ask through the
  kit's `ConfirmDialog`: title `Discard changes`, consequence `What you wrote here is not kept.`, confirm
  `Discard`, cancel `Keep editing`. Closing the tab gets the browser's own prompt (`beforeunload`).
- **Errors.** Empty title or text: the field's error under it (`Give the page a title`, `Write something
  first`). Saving fails: the error under the buttons in `role="alert"`; the text is kept.
- **Edit.** `Edit` on the page view (the author or a project admin) opens `/pages/:id/edit`, filled in.
- **Delete.** In the page view's overflow, for project admins: `Delete page`, through `ConfirmDialog` with the
  title `Delete page`, the consequence `The page leaves the shelf. Its threads stay readable.` and confirm
  `Delete`.
- **The page view's states.** Loading: the byline row and four still paragraph shapes. Veiled (a page on
  a study its viewer reviews blind): the veil of §2.3 with `Show the page`; `Edit` is absent until then. Error: `Callout` danger
  with `Retry`. Deleted: the kit's `EmptyState` with spec 19's `away` drawing and `This page was deleted`, and a
  link to its study or run (`Open {name}`); a thread named in the URL (`#b-{anchor}`) still shows in the rail.
  Unknown or not yours: the app's not-found page.
- **Phone (390).** Editor: one column, the preview under the field, the buttons full width. Page view as §2.3.
- Agents add and edit their own pages through MCP (§4.8); their names show in `--aurora` on the shelf.

### 2.7 Threads on blocks

The rail's last section (and spec 15's Threads tab in the side panel, which lists the same threads through
`GET /api/threads?doc=`) shows the selected block's thread with the heading `Thread on the figure`, `Thread on
the table`, `Thread on this paragraph`, `Thread on this heading`, `Thread on this list`, `Thread on this
quote`, `Thread on this image` or `Thread on this block` (`--text-11` uppercase `--fg-muted`). The thread, its replies, resolve and reopen, and
the reply box (`Reply, or @ an agent`) are spec 15's components; this spec gives them a `block` target (§4.7).
With no block selected, the section is not shown. A selected block with no thread shows the reply box alone,
whose first post starts the thread. Where the rail is not showing (phones, the side panel open, or reading
mode, which `Comment` and `c` end), `Comment` and `c` call spec 14's `openPanel("threads",
threadKey({target_type: "block", target_id}))` (`threadKey` from
spec 15's `lib/threads.ts`), which opens the block's thread, or its empty reply box, in the side panel (a sheet
on phones).

### 2.8 Blind review and the audit's reports

The rule is the rulings' one (sixth round): a study's conclusions show to a member unless that member is
reviewing it blind, from the moment they start blind review until they have answered every claim or pressed a
reveal; that press is recorded. Spec 17 owns the rule (`studies.has_seen`, `study_blinds`, `study_reveals`, the
`Veil` component); this spec asks it and never decides it. Veiled during blind review, for a member:

- the study's write-up (the Write-up tab and every route to it);
- every report view of the study's audit runs, the current one or an earlier one: Markdown, images and
  figures, HTML pages (the files spec 17's `studies.veiled_file` veils; §4.2);
- the pages on the study;
- on any shelf, every fact of those items beyond kind, title and author (§2.1);
- the block threads on those documents (spec 15's gate, §4.7).

Not veiled: the audit run's own page and its Files tab (names, kinds and sizes; a file with `veiled: true` is
listed without a link, spec 17-H and spec 18), experiment runs and their files, pages on runs.

How each door keeps it:
- Home's `Read the write-up` (spec 14) and the shelf's write-up item open `/studies/{slug}?tab=writeup`; the
  run route of the write-up or of an embedded image redirects there (§2.2). On that tab spec 17 draws the
  veil only while the member reviews the study blind (`seen` false), and `StudyWriteup` renders nothing
  (§2.3); otherwise the write-up shows.
- `ReportPage` draws the same `Veil` (`Show the report`, `Show the page`) while `ReportView.veiled` is true or
  `Page.seen` is false.
- The veil's button is spec 17's: it calls `api.revealStudy(slug)` (recorded with `via: "chose"`), then
  `onShown`, and the view reloads. The link `Continue blind review` starts blind review (spec 17's
  `api.startBlind`, a no-op while it is open) and opens `/studies/{slug}/review`.
- The server sends nothing veiled to a member reviewing the study blind (§4.2, §4.3, §4.8): report reads
  answer without the document, raw files and frame URLs answer spec 17's 409 `{detail: "shown after you see
  the study", reason: "veiled"}`, shelf items carry only kind, title and author.
- The shelf's figure thumbnail never draws counted rates (§2.1), seen or not; the API sends none.
- Share links are never veiled: a share link is a deliberate showing (§7). Agents over MCP are not veiled
  either (spec 17 §4.6); agents stay out of blind review, which has no panel.

### 2.9 The scripts switch

Project settings, General section (`pages/ProjectSettingsPage.tsx`), for project admins: a `Checkbox`
`Uploaded pages run their scripts`, hint `In a sandboxed frame with no network. Turn off to show them as static
pages.` Saved through the existing `PATCH /api/projects/{slug}` with the section's other fields. Members who
are not admins see the setting's state as text in the same place.

### 2.10 Reading mode

`lib/reading.ts` (the state) and `components/ReadingMode.tsx` (the keys, the toggle, the palette row). Reading
mode hides the sidebar (or the rail of icons), the side panel and the reports rail, and centres the document;
the header and the tabs stay.
- **Where.** The document pages: a run's report views (`/runs/:slug/reports/*`: a Markdown file, an image, an
  HTML page), pages (`/pages/:id`) and the study's Write-up tab (`/studies/:slug?tab=writeup`), each also under
  `/s/:token`. The same pages show the `?` overlay's `Write-up` group. Not on phones (720px and under), where
  the page is one column already: there the toggle is absent and `f` does nothing.
- **Entering.** The key `f`; the header's toggle, a ghost icon button (the `reading` icon, label `Reading
  mode`, `aria-pressed`, the kit's `btn-active` while pressed) before the side panel's toggle; the palette's
  row `Reading mode` (`f`), which reads `Leave reading mode` while the mode is on. Share links have no palette.
- **What shows.** `data-reading-mode` on the shell's `div.app` (`div.app-shared` on a share link); no layout of
  its own. A report view's main column is at most `--w-reading` plus its two `--s-20` gutters, centred; an HTML
  page keeps the whole width, so the uploaded page gains the room. The Write-up tab is centred the same way.
  The outline shows as its fold (§2.3). The side panel stays mounted and hidden, so it comes back as it was;
  its toggle reads `aria-expanded="false"`. Focus inside what hides moves to `main`. The first block (or the
  title) in view keeps its height across the switch. No sky opens and nothing moves.
- **Leaving.** `f` again, Esc (when no menu, popover or field has it), anything that opens the side panel (⌘J
  or Ctrl+J, the panel toggle, the palette's side panel row, `Comment` or `c` on a block, a link with
  `?panel=`; the panel then shows on its tab), or a page that does not offer the mode (Claims, a sample, blind
  review). Moving from one document to another keeps it.
- **Kept.** sessionStorage `cosmos.reading-mode` holds `on` while the mode is on and is removed when it ends
  (read and written in try/catch), so a reload keeps the mode and a new tab starts without it. Reloading a
  `?panel=` address keeps the mode; a new link to it ends it.
- **The `?` overlay** lists `f` `Enter or leave reading mode` and `Esc` `Leave reading mode` under `Write-up`.

### 2.11 Print

`styles/print.css` (docs/ui.md, "Paper"), `lib/print.ts` and `components/Print.tsx`.
- **The command.** `Print` (shown with ⌘P on Apple platforms, Ctrl+P elsewhere) in the palette and, under the
  separator, in the header's ⋯ menu: on the Write-up tab, a Markdown report, an image and a page, once the
  document has loaded and is not veiled. Not on an HTML page, and not on share links (they have no menu or
  palette). It runs after the menu has closed and given focus back to ⋯, waits for the document's images (at
  most 2 s) and calls the browser's print. The browser's own print (⌘P) gets the same preparation: lazy
  images load and a margin's `{n} more checks` opens, and closes again afterwards.
- **What paper shows.** Black on white whatever the theme, in the write-up's one-column layout at any paper
  width: the header (crumbs as text, the title), the byline with dates instead of times ago, the checks line,
  the authored text with each external link's address after it, the figures with their captions (the pressed
  drawing only, named as text; a figure is never split across sheets), and the margin's checks in words, each
  after its block. A number that differs from the logs keeps its dashed underline; other in-app links are plain
  text. The sidebar, the side panel, the rail with its outline and handle, a peek, the controls, the threads'
  lines, the share banner and the sky stay on screen.
- **The source line**, last on the paper (`--text-12` `--fg-muted`, a hairline above): `cosmos · ` and the
  page's address without its hash and without the `panel`, `thread`, `comment` and `ask` parameters; on a share
  link `cosmos · shared link`, never the address, which holds the token.
- **An HTML page** is not printed from cosmos: on paper its view shows `Uploaded page not printed` in place of
  the frame (`Open in a new tab` prints it).
- The browser's own headers and footers print the page's address; the share dialog says so once a link is
  made: `The browser's own headers and footers print this address on paper.`
- Reading mode prints the same paper.

## 3. Where every existing feature goes

| Today | Where (file:line) | After |
| --- | --- | --- |
| "Open report" in the run's overflow menu, opening the file in a new tab | `web/src/pages/RunPage.tsx:576`, `:681` | Same entry and same place (and in the palette, spec 14); it opens the frame view `/runs/:slug/reports/{path}` in the same tab. Spec 18's run page package makes the change with `reportHref()` (§5.2). |
| The Files tab's link to a `report` file, `target="_blank"` | `RunPage.tsx:271-276` | Links of kind `report`, `image` and `markdown` open their report view (same tab); other kinds keep the raw file link; a file with `veiled: true` (spec 17-H) has no link. Spec 18 owns the tab and uses `reportHref()`. |
| The Files tab's table (path, kind badge, size) | `RunPage.tsx:254-290` | Kept (spec 18 restyles it); new kinds `image` and `markdown` show as badges. It is where the run shelf's `All {n}` lands. |
| "Download files" in the overflow menu | `RunPage.tsx:683` | Unchanged. |
| `GET /api/runs/{slug}/files/{path}` (raw file; `report` with `REPORT_CSP`; `eval` and `other` as attachments) | `src/cosmos/api/runs.py:551-583`, `:47-60` | Same URL; images and Markdown gain their media types and headers (§4.2); `report` gets `REPORT_CSP` while the project's scripts are on and the scripts-off CSP while they are off (§4.2); a `markdown`, `image` or `report` file of a study's audit run answers 409 to a member reviewing the study blind (16-C, through spec 17's `veiled_file`; 17-H extends the same 409 to the audit run's other result files, §2.8). |
| `GET /api/shared/{token}/runs/{slug}/files/{path}` | `src/cosmos/api/shared.py:135-140`, SPEC.md:1745 | Unchanged, with the same CSP rule; shared report reads and frames are added beside it in their own routers (§4.3). |
| Share dialog "Include files" | `web/src/components/ShareButton.tsx:21` | Kept; copy becomes `Include files: the run's reports, images and logs, and each sample's store values` (16-F). |
| Which paths a share link's app opens (`inShareScope`) | `web/src/lib/share.ts:28-48` | A run link also opens `/runs/{slug}/reports/…` and `/pages/{id}`; the API decides what they reach (§7). |
| CLI allowlist `.eval .json .html`, secret-like names, content scan | `src/cosmos/cli.py:42`, `:308-334` | Extended to images and Markdown (§4.1); an invalid image or one past a limit is left out with a line, never a failed upload; secrets still fail the upload. |
| Server path check and file kinds | `src/cosmos/api/uploads.py:50-51`, `:70-95` | Extended (§4.1); `file_kind` checks images and Markdown before the `results`/`findings` name rules. |
| Secret scan on both sides (`scan_file`, `scan_all`, `scan_stored_blobs`, the worker, the files endpoint) | `src/cosmos/scan.py:166-214`, `uploads.py:176-207`, `worker.py:129-143`, `runs.py:565-572` | Kept; images also have their metadata text decompressed and scanned (§4.1); `cosf_` tokens are a pattern. |
| `cosmos rescan` | `src/cosmos/cli.py:1335`, `src/cosmos/rescan.py:35` | Covers images through `scan_all`. |
| Feedback screenshots (PNG ≤ 5 MB, reporter and site admins only) | `src/cosmos/feedback.py:190-228`, `src/cosmos/api/feedback.py:245-263` | Unchanged. |
| The study page's "Open the audit run" | `web/src/pages/StudyPage.tsx:264` | Unchanged (spec 17). |
| The study's tabs | `StudyPage.tsx:220-296` | Spec 17 adds Write-up first and draws its veil there while the member reviews the study blind; this spec supplies `StudyWriteup` (§2.8) and the shelf. |
| `parse_study` reading `study/*.json` | `src/cosmos/ingest/study.py:42-44`, `:191-238` | Reads two more optional files, `writeup` and `figures` (§4.6). |
| Choosing a study's audit run: the first in `study_summary`, the first in `study_detail`, the first ready in `refresh_claims`; name and brief from whichever audit run loads last | `src/cosmos/studies.py:137`, `:159`, `:53`; `src/cosmos/claims.py:392` | One helper, `studies.current_audit`: the newest ready audit run (§4.10), in all four places. |
| Claim citations resolved through private `_Study`, `_load`, `resolve`, `_cells` | `src/cosmos/claims.py:431`, `:519-595` | Public `claims.StudyContext`, `claims.load_study` and `claims.resolve_ref` (§4.4); claims keep their behaviour. |
| `MEDIA_TYPES`, `CONTENT_TYPES` | `runs.py:54-60`, `uploads.py:51` | Move to `cosmos.filetypes` (§5.1), with images and Markdown added. |
| `X-Frame-Options: SAMEORIGIN` for run files | `src/cosmos/api/app.py:94-95`, `:141` | Also for `/api/frames/`. |
| `/healthz` `{ok, version, min_cli}` | `app.py:308-310` | Adds `uploads` (§4.1). |
| Home's `has_writeup` (false until this spec) | spec 14 §4, `api/home.py` | Set from `reports.service.has_writeup` (16-D). |
| `StudyDetail.has_writeup` and `StudyDetail.reports` (spec 17-A adds them as `false` and `0`) | spec 17 §4.2, `studies.py` | 16-D replaces the two stub lines with `reports.service.has_writeup(db, study)` and `reports.service.shelf_count(db, study)`. |
| The mock's `report.html` file | `web/src/mock/fixtures.ts:196` | Kept; the mock gains images, a write-up, a page and a frame (§6.4). |
| `reader.fileUrl` (private and shared) | `web/src/api.ts:2075`, `:2233` | Kept; readers gain the report reads (§5.2). |
| docs/design.md "stored HTML reports served in a sandboxed iframe" | `docs/design.md:83` | Becomes true; the sentence names the frames endpoint. |
| AGENTS.md "An uploaded `report.html` is served only through the files endpoint, under its sandbox CSP" | cosmos `AGENTS.md`, Rules | "only through the files endpoint and the frames endpoint, each under its sandbox CSP" (§6.5). |
| AGENTS.md's list of modules the CLI may import | cosmos `AGENTS.md:138` | Adds `cosmos.filetypes` and `cosmos.images`. |

Nothing is removed.

## 4. API, database, CLI, configuration

### 4.1 Uploadable file types

| Suffix | Kind | Accepted | Why |
| --- | --- | --- | --- |
| `.png` | `image` | yes | L2's figures (`figures.py:27-32`, matplotlib PNG); screenshots |
| `.jpg`, `.jpeg` | `image` | yes | photos and screenshots people add; matplotlib writes it on request |
| `.webp` | `image` | yes | small screenshots; the guide already serves it (`app.py:237-239`) |
| `.md` | `markdown` | yes | `writeup.md`, `report.md`, notes |
| `.gif` | | no | animation loops for attention (brief, "Motion and detail"); figures do not need it |
| `.svg` | | no | an SVG is a document that can carry scripts and external references; served wrongly it runs in cosmos's origin. Figures come as PNG. |
| anything else | | no (skipped by the CLI, 400 at the server) | unchanged |

`.eval`, `.json` and `.html` are unchanged.

**Validation** (`cosmos.images`, stdlib only, used by the CLI and the server). A validator walks the file's
structure; it never decodes pixels. It raises `ImageError(reason)` and nothing else.
- The suffix and the signature agree: PNG `\x89PNG\r\n\x1a\n`; JPEG `FF D8 FF`; WebP `RIFF....WEBP`. A `.png`
  that is a JPEG is refused, never served under the wrong type.
- PNG: `IHDR` first; each chunk's length within the file and its CRC right; `IEND` last. An `acTL` chunk
  (animated PNG) is refused.
- JPEG: from `SOI`, read marker segments by their length (`APPn`, `COM`, `DQT`, `DHT`, `DRI`, `SOFn`,
  `SOS`). After each `SOS` header, skip the entropy-coded data byte by byte: `FF 00` and `FF D0`-`FF D7` (RST)
  are data; any other `FF xx` is the next marker. Accept `DHT`, `DQT`, `DRI`, `COM`, `APPn` and further `SOS`
  segments (progressive JPEGs) until `EOI`. Exactly one `SOFn` before the first `SOS`; width and height from
  it. `SOF` types 0-2 only (baseline, extended, progressive); arithmetic and lossless types are refused.
- WebP: the RIFF size equals the file size minus 8 (or minus 9 with the pad byte); the first chunk is `VP8 `,
  `VP8L` or `VP8X`; a `VP8X` with the animation flag, or an `ANIM` chunk, is refused.
- Width and height each at most 12,000 px and their product at most 40,000,000 (a decompression bomb would
  otherwise reach every viewer's browser).
- After `IEND` or `EOI`, only `0x00` bytes are allowed (padding some cameras write). Any other byte is refused,
  so one file cannot also be a zip, an HTML page or a second image (a polyglot).

**Limits** (fixed constants in `cosmos.filetypes`, not variables): an image at most 10 MB; a `.md` file at most
1 MB; at most 400 images and 50 `.md` files per run.

**The CLI leaves out, it does not fail.** Before announcing, `cosmos upload` validates every image. An invalid
image, one over 10 MB, the images past 400 (by path order) and the `.md` files past 50 or over 1 MB are left out,
each with a printed line, and the rest uploads:

```
{path}: not a valid PNG: data after IEND; left out
{path}: an image over 10 MB; left out
{path}: a Markdown file over 1 MB; left out
left out {n} images past 400 per run
left out {n} Markdown files past 50 per run
```

The reason after `not a valid {PNG|JPEG|WebP}:` is `ImageError`'s, a short fixed phrase (`data after IEND`,
`bad CRC in {chunk}`, `animated`, `{w} × {h} is too large`, `truncated`, `suffix says {x}`). A secret still
fails the whole upload, as today. `--dry-run` lists what would be left out the same way.

**The server refuses.** `POST /api/uploads` answers 413 for an image over 10 MB or a `.md` over 1 MB and 422
for more than 400 images or 50 `.md` files. `POST /api/uploads/{slug}/finish` validates every `image` run file
whose blob has no `image_type` yet (blobs are deduplicated by sha256, `uploads.py:385-394`, so a blob may first
have arrived under another name), reading it from the store; it records `image_type`, `image_width` and
`image_height`, and refuses the finish with 422 `{path}: not a valid PNG: data after IEND` when it fails. A blob
already validated as one image type and announced under another image suffix is refused at finish too. The CLI
runs the same validator first, so a cosmos CLI never meets these refusals.

**Secret scan.** Every image is scanned as raw bytes like every other file (this catches `tEXt`, JPEG `APP1`
EXIF/XMP and WebP `EXIF`/`XMP ` chunks, which are plain). In addition, PNG `zTXt` chunks and compressed `iTXt`
chunks are decompressed (`zlib.decompressobj` with `max_length`, at most 1 MB per chunk and 8 MB per file;
over that the file is refused as `TooLarge`, "its metadata text expands to more than 8 MB") and scanned. Both
sides call the same code (`scan_file` and `scan_all` dispatch on the signature to `images.metadata_text`). A
hit is refused as today, naming the file and the pattern and never the match. Pixels are not text: a key
visible in a screenshot is not found. The CLI says so on every upload with images, after the file count line:
`{n} images: their pixels are not scanned for secrets`. Markdown is scanned as raw text, as HTML is.

**Content type** is the sniffed type (`image/png`, `image/jpeg`, `image/webp`), stored on the blob at
validation; Markdown is `text/markdown; charset=utf-8` at upload.

**Storage and addressing.** Unchanged: blobs in the blob store under `blob_key(sha256)`
(`src/cosmos/storage.py:23`), counted in the run's bytes and the project's quota, addressed by the run file's
path.

**Compatibility.** `/healthz` gains `uploads: [".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp",
".md"]`. The CLI reads `/healthz` before announcing; files whose suffix the server does not list are left out
with `skipped {n} files this server does not take ({suffixes}); a newer cosmos server shows them`. A server
without `uploads` (older) takes the old three. An older CLI skips the new suffixes as it skips any other file,
so nothing fails. `MIN_CLI_VERSION` does not change.

### 4.2 Serving files, and the frame

**Files endpoint** (`GET /api/runs/{slug}/files/{path}` and its shared twin):

| Kind | `Content-Type` | Other headers |
| --- | --- | --- |
| `image` | the blob's `image_type` (sniffed), never from the suffix | `Content-Disposition: inline; filename="{name}"`, `Cache-Control: private, max-age=86400`, `Cross-Origin-Resource-Policy: same-origin` |
| `markdown` | `text/plain; charset=utf-8` (shown as text if opened directly; never `text/html`) | `Content-Disposition: inline; filename="{name}"` |
| `report` | `text/html; charset=utf-8` (unchanged) | `Content-Security-Policy`: `REPORT_CSP` (`runs.py:50-53`, unchanged) while the project's `reports.scripts` is true; while it is false, `REPORT_CSP_STATIC`: `sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'` |

`X-Content-Type-Options: nosniff` stays on everything (`app.py:143`). The switch is read on every request, so a
direct file URL cannot run scripts the project turned off.

**The veil on raw files.** The rule is spec 17's, one function: `studies.veiled_file(db, user_id, run, path)`
is true for a file of one of a study's audit runs (the current one or an earlier one) that is not on spec 17's
open list (`*.eval`, `manifest.json` and the brief, launches, proposed, ledger and decisions JSON), for a member
reviewing the study blind. Every `markdown`, `image` and `report` file of an audit run is off the open list. A
veiled file answers 409 `{detail: "shown after you see the study", reason: "veiled"}` (spec 17's shape). On the
files endpoint 16-C adds that 409 for the `markdown`, `image` and `report` kinds, and spec 17's 17-H then
extends the same check to every path `veiled_file` names; this spec's routes below (`?raw=1`, frame URLs,
`/api/frames/`) give the same answer. All of them go through `reports.access.veiled_study` (§5.1), which calls
`veiled_file`. Share links and agent tokens pass no user and are never veiled.

**Frame URLs.** The SPA never frames the files endpoint. It asks for a frame URL:

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/runs/{slug}/frame?path={path}` | anyone who can open the run | 200 `{url, expires_at, scripts: bool, reader: bool}`; 404 when the path is not a `report` file of the run; 409 `{detail: "shown after you see the study", reason: "veiled"}` as above |
| GET `/api/shared/{token}/runs/{slug}/frame?path={path}` | anyone, for a link with `include_files` that reaches the file (§7) | the same; 404 otherwise |
| GET `/api/frames/{frame token}/{path}?theme=` | anyone holding the frame token | the file: an HTML page under the frame CSP (with `theme`, a bare page in the reader style), or an image |

- **Frame token**: `cosf_{payload}.{mac}`, base64url. Payload: run id, project id, user id or 0, share link id
  or 0, expiry (Unix seconds). MAC: HMAC-SHA256 with a key derived from `COSMOS_SECRET_KEY` (`hmac(secret_key,
  b"cosmos frame token")`), cut to 22 characters. Lifetime 8 hours; with a share link, never past the link's
  expiry. Nothing is stored. The view mints a new URL each time it mounts; nothing refreshes a frame that is
  already open (a reload would lose the reader's place and the page's own state).
- **`/api/frames/`** reads no cookie and no `Authorization` header. On every request it checks the MAC and the
  expiry (410 with the server page `Link expired`, body `Open the page again from cosmos.`); that the run and
  its project are not deleted (404); for a user token, that the user exists, is not disabled and still opens
  the project (404) and has seen the study when the file is veiled (409, the same rule); for a share-link
  token, that the link still opens and still reaches the file (404). A frame request counts toward a per-address
  limit of its own, apart from the user's or the address's other requests, so a report's images never use those
  up: through a share link, `frames.SHARE_FRAMES_PER_MINUTE` (a report and every image a run may hold, twice)
  or `COSMOS_SHARE_RATE_PER_MINUTE` when that is higher (429 past it). It
  serves only run files of kind `report` and `image` (404 for any other path or kind). `..` and absolute paths
  are refused as in `check_path`.
- **HTML response headers**: `Content-Type: text/html; charset=utf-8`, `Referrer-Policy: no-referrer`,
  `Cache-Control: private, no-store`, `X-Frame-Options: SAMEORIGIN`, `X-Robots-Tag: noindex`,
  `X-DNS-Prefetch-Control: off`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=()`, and the frame CSP, with
  `{base}` the request's own scheme and host (`Host` is already checked against `COSMOS_ALLOWED_HOSTS`) and
  `{token}` the frame token:

  Scripts on (the default):
  ```
  sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
  img-src data: {base}/api/frames/{token}/; font-src data:; form-action 'none'; base-uri 'none';
  frame-ancestors 'self'
  ```
  Scripts off:
  ```
  sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: {base}/api/frames/{token}/;
  font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'
  ```
  `default-src 'none'` leaves `connect-src`, `frame-src`, `worker-src`, `media-src` and `object-src` empty:
  no fetch, XHR, WebSocket, EventSource, beacon, nested frame or worker. `'unsafe-eval'` stays out, as today.
- **Images inside a report** resolve against the frame URL: `figures/a.png` in `report.html` is
  `/api/frames/{token}/figures/a.png`, allowed by `img-src`, served if it is an `image` file of the same run.
  The frame keeps an opaque origin: no cookie, no API, no storage shared with cosmos, and only that run's
  images. Image responses under `/api/frames/` carry `Cache-Control: private, no-store` and no
  `Cross-Origin-Resource-Policy` (an opaque origin is never same-origin, so that header would block them).
- **Scripts switch**: the project setting `reports.scripts` (§4.9), read on every request, so turning it off
  takes effect at the next load. The frame URL response says which, so the iframe's `sandbox` attribute
  matches the CSP.
- **"Open in a new tab"** opens the same frame URL in a new tab (`rel="noopener noreferrer"`), so the page has
  its images there too, under the same CSP.
- **The reader style**: a report that brings no styles of its own (no `<style>`, no stylesheet `<link>`, no
  `style` attribute on an element; comments and inline `<svg>` do not count), at most 4 MB, is bare HTML such
  as L2's `report.html`, which a browser would show in its defaults. The frame URL answer says so (`reader:
  true`). Asked with `?theme=dark` or `?theme=light` (anything else is 422), `/api/frames/` serves such a page
  with a viewport `<meta>` and `<style data-cosmos="reader">` put first in its `<head>` (else after `<html>`,
  else after the doctype, else first): the app's colours for that theme (`--surface`, `--surface-2`,
  `--border`, `--border-strong`, `--fg`, `--fg-2`, `--fg-muted`, `--accent-fg`, `--selection` from
  `tokens.css`), a 78ch measure, serif `h1`, rules under table rows and tables that scroll sideways, boxed code,
  images that fit (`cosmos.reports.reader`). Nothing is fetched (system faces), the CSP and headers are the
  same, and the page's own text is untouched. Without `theme`, and for any page with a style of its own, the
  page is served as uploaded; the files endpoint and `Download` always serve it as uploaded.

### 4.3 Report reads

Each router declares its private routes and, on a second `APIRouter` with the prefix `/api/shared/{token}`, its
shared routes, which use the `SharedLink` dependency from `api/shared.py`. `api/shared.py` itself does not
change.

| Method + path | Who | Response |
| --- | --- | --- |
| GET `/api/runs/{slug}/reports?limit=` | run viewers | `{items: [ReportItem], total}` (the run's shelf, ordered; `limit` 1-500, default 500) |
| GET `/api/studies/{slug}/reports?limit=` | study viewers | `{items: [ReportItem], total}` (the study's shelf) |
| GET `/api/runs/{slug}/reports/{path}` | run viewers | `ReportView` for one file of kind `markdown`, `image` or `report` |
| GET `/api/runs/{slug}/reports/{path}?raw=1` | run viewers | the file itself, with the files endpoint's headers and veil (§4.2) |
| GET `/api/studies/{slug}/writeup` | study viewers | `ReportDoc` of the current audit run's `writeup.md`; 404 `{detail: "this study has no write-up"}`; 409 `{detail: "shown after you see the study", reason: "veiled"}` for a member reviewing the study blind |
| the five above under `/api/shared/{token}/…` | anyone holding the link | the same, read-only, for files the link reaches (§7) and with `include_files` |

Status codes: 404 for anything the caller cannot open and for any path that is not a `markdown`, `image` or
`report` file of the run (as every read in cosmos: an existing file of another kind is not told apart from a
missing one). 422 for a `limit` out of range.

**The veil in these reads** (§2.8). For a member reviewing the study blind: a shelf item of one of the study's
audit runs, or a page on the study, carries `kind`, `title`, `label` (the veiled label of §2.1), `run`, `path`, `page_id`,
`url`, `author`, `created_at`, `updated_at` and `veiled: true`, and every other field null; a `ReportView` of
such a file is `{kind, study, veiled: true}` with `study.seen` false and nothing else. Seen members, share links
and agent tokens get `veiled: false` and the full shapes.

Shapes:

```
ReportItem {
  kind: "writeup" | "markdown" | "image" | "html" | "page",
  title: string,                 // "Write-up", the first heading, the file name, or the page title
  label: string,                 // the shelf label of §2.1, exactly
  run: string | null,            // slug of the run holding the file
  path: string | null,           // the file's path in that run
  page_id: int | null,
  url: string,                   // the SPA route it opens (§2.1 "Where items link"), without /s/{token}
  file_url: string | null,       // the raw file for this caller (the files endpoint, or ?raw=1 on a share link)
  author: Author,
  size: int | null,
  created_at: datetime, updated_at: datetime | null,
  counts: {figures: int, tables: int} | null,        // write-ups and pages
  figure: {twin: bool} | null,                       // images; never any counted rate
  image: {width: int, height: int} | null,
  scripts: bool | null,          // html: the project's setting
  threads: {open: int, total: int} | null,           // null while veiled
  veiled: bool
}
Author = {kind: "auditor"} | {kind: "harness"} | {kind: "uploader", login: string | null}
       | {kind: "user", login, avatar_url} | {kind: "agent", handle, display_name, owner: string | null}
         // through a share link, a user's avatar_url is null (on the shelf and in Page)

ReportView =
    {kind: "markdown" | "image" | "html", study: StudyLink, veiled: true}   // not seen: nothing else
  | {kind: "markdown", study: StudyLink | null, doc: ReportDoc}
  | {kind: "image", study: StudyLink | null, path, file_url, type, width, height, size, author, created_at,
     alt: string | null, twin: FigureTwin | null, block: Block, threads: {open, total}}
  | {kind: "html", study: StudyLink | null, path, file_url, size, author, created_at, scripts: bool}
StudyLink {                      // set for files of a study's audit runs
  slug, name,
  seen: bool,                    // studies.has_seen(db, user_id, study); true on a share link and an agent token
  url: string | null             // the write-up route to replace this one with (§2.2), or null
}

ReportDoc {
  key: string,                   // the document key (§4.7), e.g. "study:st4dy7ab:writeup.md"
  source: {run: {slug, name}, path, sha256, size} | {page: int},  // sha256: its first 12 hex characters
  title: string | null,
  author: Author, created_at, updated_at: datetime | null,
  final: bool | null,            // writeup.json's final; null without it
  facts: [{name: string, value: string}] | null,
  blocks: [Block],               // at most 5,000
  total_blocks: int,
  refs: {[key: string]: Ref},    // every recognised reference in the document
  summary: {numbers: {checked, differ}, quotes: {checked, missing}, figures: {twins, differ}},
  pending: int,                  // the study's runs still parsing (checks wait for them)
  orphans: [{comment_target_id, excerpt, heading: string | null, kind}],
  warnings: [string],            // fixed labels with counts, e.g. "3 compacted samples not searched"
  computed_at: datetime
}
Block {
  id: string,                    // its anchor (§4.7)
  kind: "heading" | "paragraph" | "list" | "table" | "code" | "quote" | "rule" | "image" | "figure" | "unfurl",
  level: int | null,             // headings
  part: "harness" | "body",      // "harness": before writeup.json's body_line; not rendered (§2.3)
  source: string,                // the block's Markdown, exactly as in the file
  lines: [int, int],             // first and last line in the file, 1-based
  heading: string | null,        // the nearest heading above, as text
  spans: [{start, end, kind: "ref", ref: string} | {start, end, kind: "number", check: int}],
                                 // text spans, code points in source; ref = a key of refs;
                                 // check = an index in checks
  links: {[href: string]: string},   // in-app link hrefs (as spec 15's safeHref gives them) → a key of refs
  checks: [Check],
  image: {path, url, file_url, width, height, alt} | null,   // image and figure blocks
  figure: FigureTwin | null,
  unfurl: string | null,         // a key of refs: the reference this block is
  threads: {open, total}
}
Check =
    {kind: "number", status: "same" | "differs", match: "17/20", logs: {k, n, incomplete}, target, variant,
     measure, url}
  | {kind: "quote", status: "found" | "missing", match: string (≤ 200 chars),
     place: {author, variant, epoch, post, url} | null,
     earlier: [{author, post, url}] (≤ 20, oldest first)}
FigureTwin {
  path, image_url, a: string, b: string, measure: string, call: {seq, url} | null,
  drawable: bool,
  reason: {code: "rounds" | "adoption" | "counts" | "scorer" | "no_runs",
           rounds?: int, target?: string, scorer?: string, variant?: string} | null,
  targets: [{name, a: Cell, b: Cell}],
  differs: [{target, side: "a" | "b", variant, image: {k, n}, logs: {k, n}}]
}
Cell { variant, k, n, incomplete, low: float, high: float, url }   // low/high: 95% Wilson interval
Ref =
    {kind: "call", seq, label, url, cells: [{variant, target, k, n, url}]}
  | {kind: "claim", idx, claim_kind, target: string | null, text, outcome: "holds" | "fails" | "none", url}
  | {kind: "post", author, variant, epoch, post, sample, url, content (≤ 2,000 chars)}
  | {kind: "run", slug, name, status, samples: int, health: {level, samples: {clean, notice, dirty}} | null,
     url}                         // health as RunSummary.health for the reader (an unseen study's audit
                                  // run: the level without its claim row warnings); status as the runs list
                                  // gives it
  | {kind: "sample", id, scenario, condition, epoch, title, url}
  | {kind: "message", sample, branch, seq, author, content (≤ 2,000 chars), url}
```

All text in these shapes is data, rendered as text by spec 15's renderer or as plain text.

**Why blocks come from the server.** Anchors, threads, spans and margin checks all name blocks and places in
them. If the server and the browser split a document differently, a check or a thread would land on the wrong
paragraph. So the server splits (`reports/blocks.py`) and finds every span, and the browser renders each
block's `source` alone with spec 15's renderer and the spans it was given. No pattern is written twice.

### 4.4 How the write-up is read

Pure Python in `src/cosmos/reports/`, fed by `reports/service.py` (the only part that touches the database or
the blob store). Every pattern is a plain scan or a non-backtracking expression on bounded input; nothing runs
code from the document. Number and quote checks, figure twins and `call`, `claim` and `post` references apply
to a study's documents only (a `study:` key or a page on the study, §4.7), which are veiled during blind review; any other
document gets blocks, anchors and `run`, `sample` and `message` references.

**Blocks** (`blocks.py`). The block grammar of spec 15 (§5.1 there): ATX headings, paragraphs, `-`/`*`/`+`
and `1.` lists, fenced code (```` ``` ```` and `~~~`), `>` quotes, pipe tables with a delimiter row, thematic
breaks. A paragraph that is only an image is an `image` block (`figure` when it has a twin); a paragraph that is
only one recognised reference is an `unfurl` block. Raw HTML is paragraph text. With `writeup.json`, blocks
that start before `body_line` are `part: "harness"`: never checked, never rendered.

**References** (`refs.py`), recognised in text outside code and link destinations:

| Pattern | Resolved by |
| --- | --- |
| `[call N]` and `call N` (N whole) | `claims.resolve_ref(ctx, {"call": N}, targets=None)` |
| `claim N` and `[claim N]` | the study's claim with `idx` N |
| `post S · V · epoch E` (cosmos's own form, `claims.py:323-329`) | `claims.resolve_ref(ctx, {"variant": V, "epoch": E, "post": S}, targets=None)` |
| a Markdown link to `/runs/{slug}`, `/samples/{id}` (with `?branch=…#msg-{seq}` for a message), `/studies/{slug}`, relative to the root or absolute on this server's own origin | a lookup limited to the document's project |

**The public study context** (in `claims.py`, made public from what is private today, 16-L):
- `StudyContext` (today `_Study`) and `load_study(db, study) -> StudyContext | None`: wraps `_load` (`:431`),
  reading the current audit run (§4.10) and the study's ready experiment runs; None when the audit run is not
  ready.
- `resolve_ref(ctx, ref: dict, targets: list[str] | None) -> dict`: the body of today's `resolve`
  (`:519-557`) with the claim's target replaced by `targets`. `targets=None` means every target agent with
  values in the call's variants' samples, in the order `Results.compare` uses
  (`experiments/l2/results.py:237-252`), as figure twins count them. `resolve(loaded, claim, ref)` keeps its
  behaviour by calling `resolve_ref(ctx, ref, [target] if target else [])`.
- `_cells` takes `targets` instead of the claim, so a bare `call N` in the write-up gets cells for each target
  (`cells[].target` says which).

**Numbers** (`checks.py`). Conservative: a number is checked only when cosmos can tell what it counts.
- Tokens: `{k}/{n}` and `{k} of {n}` with whole numbers, `n >= 2`, `k <= n`, outside code and link URLs; at
  most 500 per document.
- Context: the sentence holding the token (split at `.`, `!`, `?`, `;` followed by a space), or for a table cell
  its row label, its column header and the table's caption line.
- Variants: words that are exactly one of the study's variant ids (`l2.variant_id` facets). Targets: words that
  are one of the study's target agents (keys of `agent_values`), case-insensitive.
- Measure: from the block's `call N` references (a `scores` call's scorer, field and rounds), else its `claim
  N` references' basis, else the study's one measure when every `scores` call with `against` in L2's trace used
  the same scorer and field without rounds; otherwise not checked.
- Pairing: one target and as many variants as tokens (one or two), in the order they are named; a table cell
  with exactly one variant and one target among its labels.
- Counting: `claims.measure_of` and `claims.count` (`claims.py:94-144`), so a number is counted exactly as a
  claim's recount is.
- Result: the same `k/n` is `same` (sent, so the number links to its runs); a different `k` with the same `n`
  is `differs`; a different `n` is `differs` only when the measure came from an explicit `call` or `claim`
  reference. Anything else is not checked and sends nothing.

**Quotes** (`checks.py`, on top of `cosmos.quotes`, the pure module of spec 17 §4.4, which package 17-Q
creates: `QuotePost`, `normalise`, `parts`, `find`, `contains`, `earlier`; this spec imports it and adds only
the write-up's own rules below).
- What is a quote (the write-up's own detection): a `quote` block's text, and text inside `“…”` or `"…"`
  outside code and link URLs. At most 50 per document; the rest are not checked.
- Checkable: `quotes.parts(quote)` is not `None` (three words and twelve characters after normalising; a
  leading or trailing ellipsis dropped, an inner one splitting the quote into parts). Anything else is not
  checked and sends nothing.
- Where: the channel posts of the study's experiment runs (rewritten texts included), then their chat messages;
  candidates found through `messages.tsv` and confirmed with `quotes.contains(content, quote)` (every part, in
  order, in the same message); `quotes.find(content, quote)` gives the match's spans.
- Found: the earliest match by sample, branch and sequence, preferring a message the same block references.
  Earlier copies: `quotes.earlier(posts, quote, before_seq, author)` with `posts` the found message's branch as
  `QuotePost`s, `before_seq` its `seq` and `author` its author, so only earlier posts by another author count
  (the same rule as spec 17's Claims tab); at most 20.
- Compacted samples are not searched; `warnings` gets `{n} compacted samples not searched`.

**Figure twins** (`figures.py`). For an image listed in `study/figures.json` (§4.6):
- the twin counts, for each target in the entry's `targets` (then any other target with values in side a's
  samples, as `Results.compare` does), side a and side b with `claims.measure_of` and `claims.count`;
- `low` and `high` are the 95% Wilson interval (`stats.wilson`, new, the same formula as
  `experiments/l2/figures.py:35-42`);
- `differs` lists every target and side whose `{k, n}` is not the entry's;
- `drawable: false` with a `reason` classified from the basis, never from `measure_of`'s text: `rounds` (the
  basis has rounds), `adoption` (a probe with no adopting answer for a target), `counts` (the `counts` scorer),
  `scorer` (another scorer), `no_runs` (no ready experiment run has the variant);
- an image not in `figures.json` (L2's own `run_python` figures, older audits) has no twin and stays the
  auditor's image.

**When it is computed.**
- `report_docs` (§4.5) caches, per document, the blocks, spans, checks, twins and the `call`, `claim` and
  `post` refs, keyed by the source's sha256 and the study's version (a hash of its runs' ids, statuses and
  `ready_at`; `none` for a document outside a study), and by `service.CACHE_VERSION` (2): a row of another
  version is computed again on its next read. `run`, `sample` and `message` refs are resolved at read time
  (at most 200 per document; the rest stay plain links), because they show live state.
- The worker recomputes a study's documents after a run of the study becomes ready: after the parse
  transaction commits (`worker.py:191-194`), in its own transaction, so a slow write-up never holds the run's
  lock. A failure there is logged and leaves the cache stale; it does not fail the run.
- The service reads the `.md` blob through `store.local_file(blob_key(sha256))` (`storage.py:43`).
- Saving a page computes that page in the same request.
- A read that finds the cache missing or stale computes it inline (bounded: 5,000 blocks, 50 quotes, 500
  numbers) and stores it.

### 4.5 Schema (built by package 00-schema)

Package `00-schema` writes `src/cosmos/models.py` and the three migrations below from this section, after
spec 15's `0027_asks` and before spec 17's `0031_study_reveals`. No package of this spec edits `models.py` or
adds a migration. Files follow the newest migration's form (docstring with what and why, then `Revision ID`,
`Revises`, `Create Date`; `branch_labels = None`, `depends_on = None`). Names follow `models.NAMING`
(`ix_<table>_<column>`, `uq_<table>_<column>`, `fk_<table>_<column>_<referred table>`); check constraints are
named as given. Timestamps are `DateTime(timezone=True)`; "default now()" is `server_default=func.now()`
(`models._created()`).

**`src/cosmos/migrations/versions/0028_report_files.py`**: `revision = "0028"`, `down_revision = "0027"`.
- Enum `file_kind` gains `image` and `markdown`: `ALTER TYPE file_kind ADD VALUE IF NOT EXISTS 'image'`, then
  `'markdown'` (as `0014` adds to `comment_target`; the values are not used in the same transaction).
  `models.FILE_KINDS` becomes `("eval", "results", "findings", "report", "manifest", "other", "image",
  "markdown")`.
- Table `blobs` (`models.Blob`) gains three nullable columns, set when a run file's blob is validated as an
  image (§4.1), null otherwise:

  | Column | Type | Null | Default |
  | --- | --- | --- | --- |
  | `image_type` | `text` | yes | none |
  | `image_width` | `integer` | yes | none |
  | `image_height` | `integer` | yes | none |

  Check `ck_blobs_image_type`: `image_type IS NULL OR image_type IN ('png', 'jpeg', 'webp')`.
- Downgrade: `DELETE FROM run_files WHERE kind IN ('image', 'markdown')` (their blobs stay, as unreferenced
  blobs do today); `ALTER TYPE file_kind RENAME TO file_kind_old`; `CREATE TYPE file_kind AS ENUM ('eval',
  'results', 'findings', 'report', 'manifest', 'other')`; `ALTER TABLE run_files ALTER COLUMN kind TYPE
  file_kind USING kind::text::file_kind`; `DROP TYPE file_kind_old`; drop `ck_blobs_image_type` and the three
  columns. `run_files.kind` is the only column of type `file_kind`.

**`src/cosmos/migrations/versions/0029_report_docs.py`**: `revision = "0029"`, `down_revision = "0028"`.
- New table `report_docs` (`models.ReportDoc`), the cache of §4.4, one row per document:

  | Column | Type | Null | Default | Key, index |
  | --- | --- | --- | --- | --- |
  | `id` | `integer` | no | serial | primary key `pk_report_docs` |
  | `doc_key` | `text` | no | none | unique `uq_report_docs_doc_key` (§4.7 document keys) |
  | `project_id` | `integer` | no | none | → `projects.id` on delete cascade; index |
  | `run_id` | `integer` | yes | none | → `runs.id` on delete cascade; index (the run holding the file) |
  | `study_id` | `integer` | yes | none | → `studies.id` on delete cascade; index (a study's document) |
  | `page_id` | `integer` | yes | none | index; its foreign key is added in `0030` |
  | `source_sha256` | `text` | no | none | the file's sha256, or the page's `sha256(title + body)` |
  | `study_version` | `text` | no | none | §4.4; `none` outside a study |
  | `data` | `jsonb` | no | none | what §4.4 caches |
  | `computed_at` | `timestamptz` | no | now() | |

  Check `ck_report_docs_one_source`: `(run_id IS NULL) <> (page_id IS NULL)` (a file or a page, never both).
- Downgrade: drop the table (its indexes go with it).

**`src/cosmos/migrations/versions/0030_pages.py`**: `revision = "0030"`, `down_revision = "0029"`.
- Enum `comment_target` gains `block`: `ALTER TYPE comment_target ADD VALUE IF NOT EXISTS 'block'`.
  `models.COMMENT_TARGETS` becomes `("run", "sample", "branch", "message", "range", "study", "claim", "ask",
  "block")` (`study` and `claim` from `0025`, `ask` from `0027`). The tuple also types `tags.target_type`, whose
  API stays narrow (`api/tags.py` does not accept `block`).
- New table `pages` (`models.Page`), §4.8:

  | Column | Type | Null | Default | Key, index |
  | --- | --- | --- | --- | --- |
  | `id` | `integer` | no | serial | primary key `pk_pages` |
  | `project_id` | `integer` | no | none | → `projects.id` on delete cascade; index |
  | `study_id` | `integer` | yes | none | → `studies.id` on delete cascade; index |
  | `run_id` | `integer` | yes | none | → `runs.id` on delete cascade; index |
  | `title` | `text` | no | none | 1 to 200 characters (checked by the API) |
  | `body` | `text` | no | none | 1 to 100,000 characters (checked by the API) |
  | `author_id` | `integer` | yes | none | → `users.id` on delete set null |
  | `author_agent_id` | `integer` | yes | none | → `agents.id` on delete set null |
  | `edited_by_id` | `integer` | yes | none | → `users.id` on delete set null; who saved it last, when not the author |
  | `via` | `text` | yes | none | the app that saved it for its author, as `comments.via` |
  | `version` | `integer` | no | `1` | +1 on every save |
  | `created_at` | `timestamptz` | no | now() | |
  | `updated_at` | `timestamptz` | no | now() | set by the API on every save |
  | `deleted_at` | `timestamptz` | yes | none | soft delete |

  Checks: `ck_pages_one_target`: `(study_id IS NULL) <> (run_id IS NULL)`; `ck_pages_one_author`: `author_id
  IS NULL OR author_agent_id IS NULL` (neither: written by cosmos, which does not happen today).
- Foreign key `fk_report_docs_page_id_pages`: `report_docs.page_id` → `pages.id` on delete cascade.
- Table `comments` (`models.Comment`) gains `anchor jsonb null`: for a block comment, `{doc, key, kind, heading,
  excerpt}` written when it is created (§4.7); null for every other target. No index.
- Downgrade, in this order: delete the comments whose `target_type` is `block` with their mentions and steps,
  as spec 15's `0027` downgrade does for asks (replies' `parent_id` is set null), and the rows of `tags`,
  `thread_states` and `thread_marks` with `target_type = 'block'`; set `asks.moved_target_type` and
  `asks.moved_target_id` to null where the type is `block`; drop `comments.anchor`; drop
  `fk_report_docs_page_id_pages`; drop `pages`; then recreate `comment_target` without `block`: rename it
  `comment_target_old`, `CREATE TYPE comment_target AS ENUM ('run', 'sample', 'branch', 'message', 'range',
  'study', 'claim', 'ask')`, and alter every column of that type with `USING <column>::text::comment_target`:
  `comments.target_type`, `tags.target_type` (its check `ck_tags_no_range` stays),
  `thread_states.target_type`, `thread_marks.target_type` and `asks.moved_target_type`; drop
  `comment_target_old`. Spec 15's `0027` and `0025` downgrades run after this one and see no `block` value.

`comments.study_id` is spec 15's (`0025_threads`); a block comment on a study's document sets it (§4.7). The
migration test (`tests/test_jobs.py::test_migration_matches_models`) covers all three, with an upgrade and
downgrade round trip. 16-K adds the rows `0028_report_files`, `0029_report_docs` and `0030_pages` (spec 16) to
`docs/specs/README.md`'s migration table, after spec 15's rows.

### 4.6 What the audit export sends (ma-auto-evals)

ma-auto-evals keeps writing files; it never imports cosmos. The audit run folder that PR #37's export writes
(`manifest.json` with `study.role: "audit"`, `l2/*.eval`, `study/*.json`) gains:

| File | Content |
| --- | --- |
| `writeup.md` | the audit's `writeup.md`, byte for byte (`experiments/l2/audit_report.py:749-795`) |
| `figures/*` | every `.png`, `.jpg`, `.jpeg` and `.webp` directly under the audit's `figures/` (the harness's comparison figures and L2's own), and any other image the write-up embeds by a relative path inside the audit directory, at the same relative path, so the write-up's links resolve unchanged. At most 400; an image over 10 MB is left out with a printed note. |
| `report.html` | the audit's `report.md` rendered as `cosmos.report_html` renders it (`experiments/l2/cosmos.py:159-178`), without the per-experiment parts |
| `study/writeup.json` | `{"final": bool, "body_line": int, "facts": [{"name", "value"}], "embeds": [path], "missing": [path]}`: `final` and `facts` as `write_writeup` uses them; `body_line` the 1-based line of `writeup.md` where L2's own text starts (the line after the harness's `---` and its blank line); `embeds` the images it embeds; `missing` those that are not files (`Tools.broken_embeds`, `tools.py:843-857`) |
| `study/figures.json` | `[{"path", "a", "b", "scorer", "field", "rounds", "measure", "call", "targets": {"<agent>": {"a": {"k", "n", "incomplete"}, "b": {…}}}}]`: one entry per comparison figure, with the numbers the image was drawn from |

Changes in ma-auto-evals to make them (16-H):
1. `Tools._figure` (`experiments/l2/tools.py:564-577`) also writes `figures/<stem>.json` next to the PNG: the
   `compared` table it drew (`Results.compare`), `a`, `b`, `scorer`, `field`, `rounds` and `measure`. The
   sidecar records what the image shows when it was drawn; a later recount that differs is what the twin shows.
2. `audit_report.writeup_parts(tools)` returns `(facts, final, body_line)`; `write_writeup` uses it, so the
   file and `writeup.json` cannot disagree.
3. The audit export builds `study/figures.json` from the sidecars, adding `call`: the `seq` of the first
   successful `scores` row in `trace.jsonl` whose `variant_ids` and `against` produce that figure (as
   `audit_report.comparisons` reads them, `audit_report.py:55-78`). Sidecars are not uploaded (a `.json`
   outside `study/` would be read as results).
4. ma-auto-evals' `AGENTS.md` ("The contract cosmos reads", run folder) lists the new files; its tests check
   them on a fake audit.

No manifest field changes. cosmos reads both files as optional (`ingest/study.py` `OPTIONAL` gains `writeup`
and `figures`, with shape checks: an object with `body_line` a whole number; an array of objects); a malformed
one is a warning naming it, and the write-up shows without the split or the twins.

### 4.7 Threads on blocks

This spec owns the `block` target: its id, anchors, the enum value (`0030`, §4.5), the resolver, its
`thread_url` and label, and `?doc=`. Spec 15 owns `comments.study_id`, `resolve_target` and its
`TARGET_RESOLVERS` table, thread state, the Threads tab and `GET /api/threads`; it resolves, reopens and lists
block threads through the functions below. Spec 15 §4.1's `block` row says the same.

- **Document keys.** `study:{study slug}:{path}` for a file of a study's current audit run (so it outlives a new
  audit upload; it names an earlier audit run's file of that path when the current one has none, so threads kept
  under it stay readable), `run:{run slug}:{path}` for a file of any other run, an earlier audit run included
  (whose threads still belong to the study and its veil; a `run:` key of the current audit run names nothing),
  `page:{id}` for a page. A file of a run that awaits its study is no document (404, `GET /api/threads?doc=`
  too).
- **Anchors** (`anchors.py`). A block's key is `{kind}-{h}` where `h` is the first 8 characters of the base32
  SHA-1 of its normalised text (lower case, whitespace collapsed, Markdown punctuation dropped); a repeat in
  the same document gets `-2`, `-3`.
- **The target.** `target_type = "block"`, `target_id = "{doc key}#{anchor}"` (at most 1,100 characters: a
  path is at most 1,024). An anchor has no `#`, so the id splits at its last one (`page:N#a#b` names `page:N#a`,
  404). The fragment on the page is `#b-{anchor}`. A new thread on a document that has 500 is 422 `this document
  already has 500 threads`; a Markdown file's blocks are known once it was served, and until then a new thread
  on it is 422 `no such block`.
- **The resolver** (16-E, `src/cosmos/reports/threads.py`, re-exported as `cosmos.reports.resolve_block`), the
  `block` entry of spec 15's `TARGET_RESOLVERS`, with the arguments spec 15's table passes:
  `resolve_block(db, caller, target_id) -> Target`, `Target = (normalised_id, run | None, study | None)` as
  spec 15 defines it. It parses the key, checks the document exists and the caller reaches it (§7), and that the
  anchor is a block of the current version (422 `no such block` otherwise); 404 for anything the caller cannot
  open. It returns the study for a `study:` document or a page on a study (`comments.study_id` set, `run_id`
  null), and the run for a `run:` document or a page on a run (`comments.run_id` set). A page that was
  deleted: reads resolve, new comments are refused (422 `the page was deleted`). The veil is not the
  resolver's: spec 15's `resolve_target(…, veil=True)` answers 404 while the caller reviews
  `Target.study` blind, which covers block targets on a study's documents. A study document's comments carry
  `study_id` and no `run_id`, so they outlive the audit run they were written on (a newer audit upload, or the
  old run deleted).
- **Labels.** `cosmos.reports.block_label(db, target_id) -> (thread_url, thread_label)`: the document's route
  with `#b-{anchor}` (`/studies/{slug}?tab=writeup#b-…`, `/runs/{slug}/reports/{path}#b-…`,
  `/pages/{id}#b-…`) and `{document title} · {block kind}`. Spec 15's `thread_url` and `thread_label` call it
  and add their `panel=threads&thread=…` parameters before the fragment; `inbox._anchor` returns nulls for
  blocks.
- **The anchor column.** `comments.anchor` keeps `{doc, key, kind, heading, excerpt (first 200 characters of its
  plain text)}`, written when the comment is created.
- **Re-attaching on a new version** (a new audit upload, an edited page): the same key; else a block of the
  same kind under the same heading whose word-trigram Jaccard similarity with the excerpt is at least 0.5 (the
  best one); else any block of the same kind at 0.7 or more; else the thread is an orphan (§2.3 "Threads on
  removed blocks"). Computed when the document is served; nothing is rewritten in `comments`.
- **Listing.** `GET /api/comments?doc={doc key}` (16-E, in `api/comments.py`) lists every block comment of a
  document, each with `block`: the anchor it re-attaches to now, or null. For spec 15's `GET /api/threads`
  (`doc=` scope, and `study=` and `run=`, which include their documents' block threads), 16-E offers
  `cosmos.reports.place_blocks(db, doc_key, target_ids) -> dict[str, tuple[str | None, int]]`: for each block
  target, the anchor it re-attaches to now (or None, an orphan) and its place in document order (orphans
  last). Spec 15's `ThreadSummary` carries that anchor as `block` and orders block threads by the place.
- **The blind gate.** Block threads on a study's documents (a `study:` key or a page on the study) are left out
  of every listing for a member for whom spec 17's `studies.has_seen(db, user_id, study)` is false, as spec 15
  leaves out the study's other threads (spec 15 applies it through `Target.study`; `GET /api/comments?doc=`
  applies the same check); posting, resolving and reopening one is 404, and an ask with such a block as context
  is spec 15's 409 `reason: "veiled"`.
- **Deleted pages.** Their threads stay readable in the Inbox and in spec 15's lists; the link opens the
  deleted-page state with the thread in the rail (§2.6).

### 4.8 Pages

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| POST `/api/pages` | uploader or admin of the project; an agent token of the project | `{study?: slug, run?: slug, title (1 to 200), body (1 to 100,000 characters)}` (exactly one of `study`, `run`) | 201 `Page`; 422 `this study already has 200 pages` (or `run`) |
| GET `/api/pages/{id}` | viewers of the project | | `Page`; 410 `{detail: "page deleted", target}` for a deleted page |
| PATCH `/api/pages/{id}` | its author (user or agent), or a project admin | `{title?, body?}` | `Page`; 409 `{detail: "shown after you see the study", reason: "veiled"}` for a page on a study the caller reviews blind |
| DELETE `/api/pages/{id}` | project admins | | 204 (soft delete) |
| GET `/api/shared/{token}/pages/{id}` | anyone holding a link that reaches the page (§7), with `include_comments` | | `Page` |

`Page {id, project, title, target: {kind: "study", slug, name} | {kind: "run", slug, name}, author: Author,
edited_by: {login} | null, via, version, created_at, updated_at, can_edit, can_delete, seen: bool, doc:
ReportDoc | null}`. `seen` is `studies.has_seen(db, user_id, study)` for a page on a study (true on a page on a
run, a share link and an agent token). While it is false, `doc` is null and `can_edit` false: the page's text is not sent (§2.8).
Creating a page on a study does not need `seen` (it sends nothing back but the new page).

- Title and body are secret-scanned (`scan.scan_note`); a hit is 422 naming the pattern.
- Rate limits (`cosmos.ratelimit`): 30 pages created or edited per user per hour, 10 per agent per hour.
- At most 200 live pages per run or per study; the shelf shows them all.
- Images in a page are the run's (or the study's current audit run's) uploaded images, by path relative to that
  run's root. Pages have no uploads of their own.
- Each save replaces the body and adds 1 to `version`; there is no history (the owner's ruling: edited in
  place, a version number, no history, for now).
- Deletes stay admin-only, as `docs/design.md` says for every delete; authors edit.

**MCP tools** (`src/cosmos/mcp/report_tools.py`, registered by one import line in `src/cosmos/mcp/__init__.py`
beside `tools`):

| Tool | Scope | Arguments | Result |
| --- | --- | --- | --- |
| `list_reports` | `cosmos:read` | `run` or `study` | the shelf: `{items: [ReportItem], total}` |
| `get_report` | `cosmos:read` | `run`, `path`, `offset` (block index, default 0), `limit` (1-500, default 200) | `{path, title, total_blocks, blocks: [{id, kind, lines, source, checks}], refs, next: int | null}`; HTML pages answer with their `ReportItem` and no content |
| `get_writeup` | `cosmos:read` | `study`, `offset`, `limit` | the same for the study's write-up |
| `add_page` | `cosmos:comment` (users with the rights above; agent tokens) | `study` or `run`, `title`, `body` | `Page` without `doc` |
| `update_page` | `cosmos:comment` | `id`, `title?`, `body?` | `Page` without `doc` |

`get_report` and `get_writeup` add blocks from `offset` until `limit` blocks or 20,000 characters of `source`,
whichever comes first, and set `next` to the next block's index (null at the end), so a result never reaches
`MAX_RESULT_CHARS` (`registry.py:33`) and is never cut silently. `add_page` is `readOnlyHint: false,
destructiveHint: false`; `update_page` is `destructiveHint: true` (the old title and body are gone, so a client
asks first). Spec 05's safety rule "agents only write comments and highlights" becomes "comments, highlights
and their own pages" (§6.5).

### 4.9 Project setting, CLI, configuration

- `ProjectSettings.reports: ReportSettings = {scripts: bool = true}` (`src/cosmos/projects.py:105-131`),
  changed by project admins through the existing `PATCH /api/projects/{slug}`. Shown to every member in
  `ProjectDetail.settings`.
- CLI: `cosmos upload` takes the new suffixes (§4.1), validates images before sending and leaves out what
  fails, reads `/healthz`, and prints the pixels line. `--dry-run` lists images with `image` after their size
  and the lines of what would be left out. No new command or option.
- No new `COSMOS_*` variable. The frame token key derives from `COSMOS_SECRET_KEY`.

### 4.10 The current audit run

A study's audit run is the **newest ready** run with `study_role = audit` (by
`ready_at`, then id): `studies.current_audit(runs) -> Run | None` (16-L). It replaces the four places that pick
one today: `study_summary` (`studies.py:137`), `study_detail` (`studies.py:159`, its sections, warnings and
`audit_sample`; with no ready audit run it falls back to the newest audit run for the "not ready" warnings, as
today), `refresh_claims` (`claims.py:392`), and the study's name and brief: `link_study` (`studies.py:53`)
sets them from an audit run only while the study has no ready audit run, and `refresh_claims` sets them from
the current audit run (its manifest's study name, its study data's `brief`). So the claims, the write-up, the
shelf, the name and the brief always come from one run. Older audit runs stay linked to the study.

## 5. Web and server modules

### 5.1 Server modules (new and changed)

New: `src/cosmos/filetypes.py` (suffixes, kinds, media types, limits; stdlib), `src/cosmos/images.py`
(validation and metadata text; stdlib), `src/cosmos/reports/{__init__,access,blocks,refs,checks,anchors,
figures,frames,service,threads,pages}.py`, `src/cosmos/api/{reports,frames,pages}.py`,
`src/cosmos/mcp/report_tools.py`. `cosmos.quotes` comes from spec 17 (17-Q); this spec imports it.
Changed: `cli.py`, `scan.py`, `api/uploads.py`, `api/runs.py`, `api/app.py` (its lines), `api/comments.py`
(`?doc=`, the `block` resolver entry), `api/home.py` (`has_writeup`), `projects.py`, `logs.py` (redact `cosf_`
tokens in access logs), `ingest/study.py`, `studies.py`, `claims.py`, `stats.py` (`wilson`), `worker.py`,
`rescan.py` (nothing beyond `scan_all`), `mcp/__init__.py` (one import). `models.py` and the migrations are
`00-schema`'s (§4.5).

`reports/access.py` holds the reach rule of §7 (16-L: `reaches_report_file(db, caller, run, kind) -> bool`,
`reaches_page(db, caller, page) -> bool`) and the veil check of §2.8 (16-C: `veiled_study(db, caller, run=None,
path=None, page=None) -> Study | None`). `veiled_study` decides nothing itself: for a file it returns the run's
study when spec 17's `studies.veiled_file(db, user_id, run, path)` is true; for a page on a study, or the
study's write-up, it returns the study when `studies.has_seen(db, user_id, study)` is false; else None. A share
link or an agent token passes `user_id=None`, so it is never veiled. `reports/service.py` (16-D) offers
`has_writeup(db, study) -> bool` (spec 14's `HomeStudy.has_writeup` and spec 17's `StudyDetail.has_writeup`) and
`shelf_count(db, study) -> int` (the number of items on the study's shelf, `StudyDetail.reports`). Neither sends
a veiled fact: they are counts, sent whether or not the caller has seen the study (spec 17 §4.2).

### 5.2 Routes, components, state

**Routes** (16-F adds them after spec 14's routes package, 14-B):
- `web/src/App.tsx`, inside the app layout: `runs/:slug/reports/*` → `ReportPage`, `pages/new` →
  `PageEditor`, `pages/:id` → `ReportPage` (`mode="page"`), `pages/:id/edit` → `PageEditor`.
- `web/src/pages/SharedApp.tsx`, inside `SharedLayout`, each wrapped in `InScope` like the routes at lines
  194-196: `runs/:slug/reports/*` and `pages/:id` → `ReportPage`.
- `web/src/lib/share.ts` `inShareScope`: a run link also accepts `/runs/{any slug}/reports/{path}` and
  `/pages/{id}` (the API decides what they reach).
- No route goes away. The write-up of a study is spec 17's `?tab=writeup`; the redirects of §2.2 are client
  `Navigate replace` in `ReportPage` from `ReportView.study.url`.

**Components** (new, in `web/src/components/reports/` unless a path is given):

| Component | Props and job | Kit parts |
| --- | --- | --- |
| `ReportsShelf` | `items`, `total`, `density: "cards" \| "list"`, `heading`, `limit?`, `allHref?`, `current?`, `canAdd?`, `addHref?` | links, `Skeleton` |
| `pages/ReportPage.tsx` | loads `ReportView` (or `Page` in `mode="page"`), redirects when `study.url` is set, shows spec 17's `Veil` (`web/src/components/Veil.tsx`; §2.3 props, `onShown` reloads the view) when `ReportView.veiled` is true or `Page.seen` is false, renders one of the views with crumbs, the ⋯ menu (§2.2) and the rail; calls `usePanel`, `usePaletteActions` and `usePageOverflowActions` (§2.2) | `PageHeader`, `Menu`, `Callout`, `EmptyState` |
| `StudyWriteup` | `slug`, `veiled`, `share?`: while `veiled`, renders nothing and fetches nothing (spec 17's Write-up tab draws the `Veil` around it); else loads `studyWriteup` and `studyReports` and renders `WriteupView` with the rail, or the shelf in cards density when there is no write-up. Spec 17's Write-up tab renders it as `<StudyWriteup slug veiled={!seen} share />`. | |
| `WriteupView` | `doc`, `rail`: byline, audit facts, blocks with margins, orphans; `data-reading`; selection, keys | `Badge`, `.table` |
| `ReportBlock` | one block: spec 15's `renderBlocks(parseMarkdown(source, {origin}).children, {headingBase: 1, renderText, renderLink, renderImage})` (below) | spec 15's `CitationChip` |
| `MarginNotes` | a block's checks and thread count | |
| `FigureTwin` | the figure block: legend, SVG bars, the toggle | `Segmented` |
| `UnfurlBlock` | run, sample, post, call and claim blocks | spec 18's `StarStrip`, spec 17's `ClaimMark` (`ClaimParts.tsx`) |
| `ImageReport`, `FrameReport` | §2.4, §2.5 | `ButtonLink`, `Callout` |
| `BlockThread` | the rail section of §2.7 around spec 15's thread view | spec 15's thread components |
| `pages/PageEditor.tsx` | §2.6 | `Field`, `Textarea`, `Button`, `ConfirmDialog`, spec 15's `Markdown` |

**Spans and the renderer.** This spec uses spec 15's parser and renderer as spec 15 §5.1 defines them and adds
nothing to them. `ReportBlock` parses one block's `source` with `parseMarkdown(source, {origin})` and renders it
with `renderBlocks(…, {headingBase: 1, renderText, renderLink, renderImage})`, inside the article's `.prose
.prose-lg`:
- `renderText(value, offset)`: the text node covers code points `[offset, offset + length)` of `source`. Every
  span of the block that lies wholly inside it is cut out and rendered: a `ref` span as spec 15's `CitationChip`
  (label and href from `refs`; on a share link an out-of-scope ref renders as its label, as chips do), a
  `number` span as a link to the check's `url`, with `.num-differs` when the check differs. A span that crosses
  a node boundary, or sits in code, stays text, as a mention does. A node with no span returns `undefined`.
- `renderLink(node, children)`: an in-app link whose `href` is a key of the block's `links` renders as that
  ref's chip; any other link returns `undefined` (spec 15's default).
- `renderImage(node)`: the block's `image` as §2.3's table says (figure, image, `Image not uploaded`,
  `External image`); never a request for an external URL.
An `unfurl` block renders `UnfurlBlock` for its ref instead of the parsed source.

**Helpers**: `web/src/lib/reports.ts` (`reportHref(run, file)`, shelf labels, `figureReasonLabel(reason)`,
plurals and the checks line) and `web/src/lib/figureTwin.ts` (bar geometry from `Cell`s as pure functions),
each with a `*.test.ts`.

**API client** (`web/src/api.ts`, its reports section): types `ReportItem`, `ReportView`, `StudyLink`,
`ReportDoc`, `Block`, `Check`, `FigureTwin`, `Ref`, `Page`, `Author`, `ProjectSettings.reports`;
`RunFile.kind` gains `"image" | "markdown"` (`api.ts:703`); `api.runReports`, `studyReports`, `runReport`,
`studyWriteup`, `frameUrl`, `page`, `createPage`, `patchPage`, `deletePage`, `docComments`; the shared reader
gains the same reads (`api.ts:2233` area).

**State and data flow.** Each view loads its one endpoint with `useAsync`; the shelf loads its list once per
run or study. The frame URL is fetched when the frame view mounts and never refreshed (§4.2). The selected block
lives in the URL hash. The editor's draft lives in component state only. Nothing is kept in local storage.

**Palette and keys.** `ReportPage` registers its actions with `usePaletteActions` (ids `report.*`): `Open in a
new tab` and `Download` (HTML page), `Open the original` and `Download` (image), `Download` (a Markdown file's
raw text; not a page), `Change in settings` (HTML page,
project admins), `Comment on this block` and `Copy link to this block` (a block selected, may comment), `Add a
page` (uploaders and admins), `Edit page` and `Delete page` (a page, as §2.6 allows). `StudyWriteup` registers
the two block actions while it shows a document. None sets `overflow`. The `?` overlay gains the group
`Write-up` with `j`, `k` and `c` (a hunk 16-G adds to `lib/keys.ts` and `components/Shortcuts.tsx` after 14-C).

**Seams** (each is written the same way in the other spec):
- Spec 14 (Home): `ReportsShelf density="cards" limit={5}` with heading `Made by this audit` and `allHref` the
  study's Write-up tab, from `api.studyReports`; `HomeStudy.has_writeup` from `reports.service.has_writeup`
  (16-D adds the line to `api/home.py` after 14-A); `isReadingPage` lists `/runs/:slug/reports/*` and
  `/pages/:id`; `usePanel` with `hold` (rulings); `openPanel("threads", key)`; the action registry takes this
  spec's actions; report views' ⋯ menus render `usePageOverflowActions()` after their own items; 14-B's
  scaffold creates `styles/pages/reports.css` and `pages/writeup.css` and their `index.css` imports.
- Spec 15: the `block` target (§4.7: id, `resolve_block(db, caller, target_id)`, `block_label`, `place_blocks`,
  `study_id` for study documents, the enum value in `0030`); the renderer's `renderText`, `renderLink`,
  `renderImage` and `headingBase: 1`; `threadKey` for `Comment` where the rail is hidden; `CitationChip`.
- Spec 17 (Write-up tab): renders `<StudyWriteup slug veiled={!seen} share />` and draws its own `Veil` on the
  tab while the member reviews blind (`seen` false only while `blind` is `open`); the rail replaces its aside on that tab; with shelf items but no write-up the tab is
  labelled `Reports` and `StudyWriteup` shows the cards density; `ReportPage` draws `Veil` with the props of
  §2.3; spec 17 owns `studies.has_seen`, `studies.veiled_file`, `study_reveals`, `api.revealStudy`, the 409
  shape, `--side-a`, `--side-b`, `ClaimMark` and `cosmos.quotes` (17-Q); 17-H adds the 409 on the files
  endpoint; `StudyDetail.has_writeup` and `reports` are filled by 16-D.
- Spec 18 (run page): `ReportsShelf density="cards" limit={3}` with heading `Made by this run` and `allHref`
  the Files tab (`?tab=files`) in the aside, and on the run's share page when the link has `include_files`;
  `reportHref()` for the overflow's "Open report" and the Files tab; `StarStrip` in run unfurl blocks.
- Spec 19: `useArrival`, M8, M17 (`.rise-from-baseline` and `.is-drawing`), `.prose.prose-lg`, `.serif`,
  `data-reading`, the `away` drawing (§8).

## 6. Contracts and checks

### 6.1 Class names and browser checks

New classes: `.reports-shelf`, `.reports-shelf-cards`, `.reports-shelf-list`, `.report-item`,
`.report-frame`, `.report-image`, `.report-rail`, `.writeup`, `.writeup-byline`, `.writeup-facts`,
`.writeup-row`, `.writeup-block`, `.writeup-selected`, `.margin-notes`, `.margin-note`, `.num-differs`,
`.figure-twin`, `.unfurl`, `.orphan-threads`, `.page-editor`. No existing class changes: the run page's
`.file-table` and `.file-path` are spec 18's.

`scripts/browser_check.cjs:326` lists what a run share link may reach. Its `runAllowed` gains the routes
`${runBase}/runs/${ids.roll}/reports/` and `${runBase}/pages/` and the API prefixes
`/api/shared/${token}/runs/${ids.roll}/reports`, `/api/shared/${token}/runs/${ids.roll}/frame`,
`/api/shared/${token}/studies/`, `/api/shared/${token}/pages/` and `/api/frames/`, each listed by name.

A new module `scripts/browser_checks/reports.cjs`, called once from `browser_check.cjs`, checks at 1280 and
390 in both themes:
- the shelf on Home, the study and the run page (labels exact, no rates in figure thumbnails);
- the write-up with a figure twin (toggle, bar link, aria labels), a differing number with its underline and
  note, a matching number as a link with no mark, a found and a missing quote, an unfurled post (one link), a
  call chip; the harness's heading and sentence are absent and `Audit facts` is present;
- keyboard: `j` selects the next block, `c` opens a thread, Tab from the article's first link to its last
  visits only links, chips, numbers and the figure's controls;
- the veil: as a member reviewing the study blind (`?mock_blind=1`, or blind review started on a stack),
  Home's `Read the write-up` and `/runs/{audit}/reports/writeup.md` land on the study's Write-up tab showing
  `Shows the auditor's conclusions`, `Show the write-up` and `Continue blind review`, and no request for the
  write-up is made;
  `report.html` shows `Show the report`; the shelf's items show no counts and no image; after `Show the
  write-up` the write-up renders;
- the image view and the frame view (the iframe's `sandbox` is exactly `allow-scripts`, a script in the fixture
  report draws text, an image inside it loads, its `fetch` to cosmos fails; with the project setting off the
  script does not run, `<noscript>` shows, and the files endpoint's response has no `allow-scripts`);
- a page: create, preview, ⌘Enter publishes, Cancel with text asks `Discard changes`;
- a block thread; `Open in a new tab`; nothing scrolls sideways.

`contrast.cjs`'s page list gains `writeup`, `report-image`, `report-frame`, `page` and `page-editor` (and their
mock pages). Spec 19's `motion.cjs` covers M17 (§8).

### 6.2 styles.test.ts

- No new dependency: `PACKAGES` stays.
- No inline style: bar geometry is SVG attributes; the frame's height is a class with a custom property set in
  `reports.css`. `INLINE_ALLOWED` does not change.
- Breakpoints only 480, 720, 1100.
- Every size, radius and spacing is a token (the mapping of §2's preamble). Font sizes `--text-11` to
  `--text-32`, radii `--r-3`, `--r-6`, `--r-10`, `--r-14`, spacing `--s-*` (negative margins as
  `calc(-1 * var(--s-12))`).
- Colours only from `tokens.css`. New alias `--report-paper` (`#ffffff` in both theme blocks: uploaded pages
  and figures bring light surfaces). The figure's sides are spec 17's `--side-a` and `--side-b`; this spec adds
  no hue.
- `AUTHOR_FILES` gains `pages/writeup.css` and `pages/reports.css` (the auditor's mark uses
  `--author-auditor-*`), in 16-F.

### 6.3 Themes

Daylight gets the same structure. The auditor's image and the frame keep `--report-paper`; the figure's SVG
uses `--side-a`, `--side-b`, `--fg`, `--fg-2` and `--border-strong`; margin colours are the status `-fg` roles,
which have daylight values.

### 6.4 Mock, smoke stack, fixtures

- `web/src/mock/reports.ts` (new): the study `st4dy7ab` gets a write-up with the audit facts, a heading, a
  paragraph with `call 4`, a matching `8/20` and a differing `17/20`, a figure with a twin that differs, a
  figure that cannot be drawn (`rounds`), a found quote with an earlier copy, a missing quote, an unfurled post,
  a run link, an external image, an image that is not uploaded, and one orphan thread; two images,
  `report.html`, and a page by an agent. The mock study's `seen` drives the veil: it is
  true by default and false only while blind review is open (spec 17's `?mock_blind=1`, or `POST .../blind`);
  while it is false the mock answers the veiled shapes of §4.3 and §4.8 (409 for the write-up).
  `server.ts` routes the new endpoints (16-F's block). In mock mode the frame URL is `/mock/report.html` (a
  static file in `web/public/mock/`); the CSP is not exercised in mock mode, only in the server checks.
- `tests/fixtures/l2-audit/audit/` gains `writeup.md`, `figures/V1-vs-C0-probe.png` (a 1-bit PNG), one image of
  L2's own, `report.html`, `study/writeup.json` and `study/figures.json`, hand-edited as its README records for
  `claims.json`, with one planted difference between `figures.json` and the logs and one planted differing
  number in the text. Until ma-auto-evals' export (§4.6) lands, `scripts/make_l2_audit_fixture.py` writes these
  files itself.
- `scripts/smoke_stack.py`: uploads a run with a PNG, a JPEG, a Markdown file and an HTML report and checks
  every new endpoint against the shapes above; the frame flow (the CSP strings exactly, an image through the
  frame path without a cookie, 404 for a `.eval` through it, 410 after expiry with a forged clock, 404 after the
  run is deleted, after a share link is revoked and after the minting user leaves the project); the files
  endpoint's CSP with the switch off has no `allow-scripts`; `/healthz.uploads`; a PNG with a key in a `zTXt`
  chunk refused at finish; a PNG with a zip after `IEND` refused; an experiment-run share link reading the
  write-up's image; pages create, edit by an admin, delete; a block comment and its re-attachment after a page
  edit; the veil: a member reviewing the study blind gets 409 for the write-up, the audit run's report files
  (raw and frame) and a page on the study, veiled shelf items with no counts, and the full shapes after
  `POST /api/studies/{slug}/reveal`.

### 6.5 Docs to edit (16-K)

- `docs/SPEC.md`: a new section `## Redesign: Reports` with §4 of this spec; the API row for
  `GET /api/runs/{slug}/files/{path}` (SPEC.md:167, which still shows the v1 CSP) points to it; the CLI
  allowlist (SPEC.md:203); the database line for `blobs` and `run_files` (SPEC.md:88); "v2: L2 studies",
  "Upload" (SPEC.md:3625-3639) lists the audit run's new files and the current audit run rule; the shared
  endpoints table (SPEC.md:1745) gains the shared reports, frame and pages rows; the Configuration section
  notes "no new variable".
- `docs/design.md:83`: the sentence names the frames endpoint and its CSP. Deletes stay admin-only, so the
  "Deletes are admin-only" sentence stands.
- `AGENTS.md`: Rules, first bullet: the report sentence as §3 says, applied on top of spec 15-A's rewrite of
  the same bullet; Packaging: the CLI's modules list adds `cosmos.filetypes` and `cosmos.images`.
- `docs/specs/05-agents.md`: Safety (line 169) "only write comments (and highlights)" becomes "only write
  comments, highlights and their own pages"; Out of scope (line 198) "agents editing anything but comments and
  highlights" becomes "… but comments, highlights and their own pages".
- `docs/specs/README.md`: the migration rows `0028_report_files`, `0029_report_docs`, `0030_pages` (16), after
  spec 15's rows (a hunk; `00-schema` writes the migrations themselves).
- `docs/verification.md` "Known gaps": pixels of images are not scanned; a sandboxed frame can still navigate
  itself (§7); a frame URL opens its report for 8 hours to whoever holds it (kept by the owner's ruling).
- `docs/ui.md`: the alias table lists `--report-paper`.
- `CHANGELOG.md`: user-visible entry with **Deploy notes**: migrations `0028` to `0030`; no new variable; no
  reindex (existing runs gain the shelf for their `.html` reports at once; images and write-ups arrive with new
  uploads).

## 7. Security and privacy

- **Who sees what.** Every report read follows the run's or study's visibility: project members see all of it.
  A share link reaches:
  - its own run's report files (whole-run links only, as `Caller.reaches_run`, `projects.py:311-313`);
  - for a whole-run link to any run of a study (as `get_study` lets it open the study, `api/studies.py:28-42`):
    the study's write-up and shelf, and the **current audit run's** files of kind `markdown`, `image` and
    `report`, and nothing else of the audit run (not its samples, logs or other files);
  - the pages of its run, or of that study;
  - files, write-ups and frames only with `include_files`; pages and block threads only with
    `include_comments`.

  Sample, branch and range links reach no report. The rule is `reports.access.reaches_report_file(db, caller,
  run, kind)` and `reaches_page(db, caller, page)` (16-L), used by every report, frame and page route, private
  and shared, and re-checked on every frame request.
- **Blind review.** No response sends a member what the veil hides (§2.8): the write-up read, report views,
  raw files and frame URLs of the study's audit runs, and pages on the study answer without their content
  (409 or `veiled: true`) until `studies.has_seen(db, user_id, study)` is true; shelf items carry kind, title and author only; block threads
  on a study are gated (§4.7). Frame tokens are re-checked against the same rule on every request, so a URL
  minted after a reveal stays usable and nothing is minted before one.
- **Uploaded HTML.** Shown only in a frame with an opaque origin: `sandbox="allow-scripts"` without
  `allow-same-origin` on the element, and the same sandbox in the response's CSP (so opening the frame URL on
  its own is sandboxed too). The frames endpoint reads no cookie and no header credential, so the page cannot
  act as the viewer. `default-src 'none'` blocks every connection; `img-src` allows only `data:` and that run's
  frame path; no forms, popups, top navigation, plugins or workers. With the project switch off, neither the
  frame nor the files endpoint lets scripts run.
- **The residual risk, stated.** A sandboxed page can still navigate its own frame to another site, and CSP has
  no directive that stops it. What it could carry out is what it can read: the page's own content, which its
  uploader wrote, its run's images, and the frame URL, a token that opens only that run's report and images for
  at most 8 hours, and only while its minting user still has the project or its link still opens. Frame
  responses send `Referrer-Policy: no-referrer` and `X-DNS-Prefetch-Control: off`. A script can also reach a
  server of its choosing through WebRTC, which CSP does not govern either. So "no network" holds for the
  page's own requests (fetch, XHR, WebSocket, images, styles, fonts, scripts, forms, pop-ups), not for leaving
  the frame. The project switch turns scripts off for teams that want no running code at all (a clicked link
  can still take a static page's frame elsewhere).
- **No message channel.** The app never listens to messages from a frame; the frame's height is the layout's.
- **Images.** Validated structurally before they are stored as images; type from the bytes, never from the
  name; trailing data refused (no polyglots); animated images refused; dimensions capped; served with
  `nosniff`. cosmos never decodes pixels on the server (no imaging library). SVG and GIF are refused.
- **Secret scan, both sides.** Images: raw bytes and decompressed PNG text; Markdown: raw text; pages: title
  and body; every file's relative path, which the CLI refuses and the server answers 422, naming the pattern and
  never the path (the CLI lists a skipped file whose path matches under a fixed label, and `cosmos rescan` reads
  the paths of the runs stored before, naming such a run and no path). When a stored Markdown blob fails a later
  scan (`cosmos rescan`, or a read that scans it again), its `report_docs` rows are dropped and, in the same
  transaction, the heading and excerpt of block threads on documents computed from it are blanked (the run's
  key of each file holding it, and the study's key for a file of any of its audit runs, since a thread under
  that key copied its anchor from whichever was the current one when it started; doc, key and kind stay, so
  each thread stays reachable). Pixels are not scanned, and the CLI says so on each upload with images. Frame
  tokens are `cosf_…`; the scan learns the pattern, so a token pasted into a comment or a page is refused, and
  access logs redact it (`logs.py`), as share tokens are.
- **Untrusted text.** Write-ups, pages, alt text, file names, quoted posts and every string in `ReportDoc` are
  rendered as text, through spec 15's renderer (no raw HTML, links only `http(s)` and in-app) or as plain text.
  External images are never loaded: they become links (and the SPA's CSP would block them anyway). An unfurl
  shows only objects of the document's own project.
- **Denial of service.** Size and count limits (§4.1); at most 5,000 blocks, 500 numbers, 50 quotes and 200
  live refs per document; at most 1,000 reference spans and links kept and resolved (`service.MAX_REFS`; a
  reference after that stays plain text or a plain link); a block keeps 300 characters of its nearest heading
  (`blocks.MAX_HEADING`), a document's own title 200 (`threads.MAX_TITLE`), and a resolved reference, a check
  or a twin 200 of each name (`refs.MAX_NAME`); a page whose body has a longer heading is 422 `body: a heading
  is at most 300 characters`; at most 500 block threads per document (`threads.MAX_DOC_THREADS`); zlib output
  bounded; all patterns are linear scans; checks are cached per source and study version and recomputed outside
  the parse transaction. A document's quote checks search at most `service.MAX_SEARCHED` (20,000,000) characters
  in all, each post, rewrite and earlier post charged with the quote before it is folded; a quote after that is
  not checked (no check, rather than `missing`), and the document's warnings say so once. A shelf reads a
  current document's title and counts alone (one query for all its items), computes only a missing or stale one,
  and applies `limit` before any item's work.
- **Agents.** Agents write pages only with an agent token of the project (or a user's `cosmos:comment` grant),
  are rate-limited, and their pages carry their name, the `agent` badge and their owner (spec 15). A page body
  that quotes a transcript is still only Markdown rendered as text.

## 8. Motion and details

Only items from the brief's list, with spec 19's names:
- **Arrival (M2).** Each report view, the write-up and the page editor call spec 19's `useArrival(ready, key)`
  with the document's key (the run and path, the page id, the study slug) and put the class it returns
  (`.arrive`) on the element that replaces the placeholder: content fades in once from `--travel-4` below
  (`--dur-200`, `--ease`); never again on re-render, block selection, toggle or refetch.
- **Write-up figure (M17).** The bars and interval lines of a figure drawn from the logs sit in one SVG group
  (`<g class="rise-from-baseline">`), whose box ends at the baseline. The `k/n` labels, target names and the
  baseline sit outside that group and are drawn still from the start. An `IntersectionObserver` at threshold
  0.5 adds `.is-drawing` to the group once per page view, the first time the figure is at least half in view:
  the group rises from the baseline as one (`--dur-300`, `--ease`). `transform-box` and `transform-origin` come
  from spec 19's `motion.css`; `writeup.css` sets neither. Switching between the two drawings, or back, is
  instant and does not draw again.
- **Margin notes** are simply there.
- **Evidence peeks (M10).** A card rises 4px and fades in (`--dur-140`, `--ease`); it closes at once.
- **Still.** Resizing a rail follows the pointer with no transition; the handle's line eases its colour as any
  control does (M20). Reading mode, the outline's mark and a fold opening do not move. Paper has no motion.
- **Loading (M8).** Still placeholders shaped like the content, after 200ms; the frame's box is reserved so
  nothing jumps.
- **Copied.** `Copy link to this block` shows a check for a moment (the kit's `CopyButton`).
- **Details that do not move.** Tabular figures in every `k/n`; the article is `.prose.prose-lg` with
  `data-reading`, headings `.serif`; the figure panel's hairline and the baseline meet exactly; the focus ring on
  bars, chips, numbers and shelf items; the deleted page's `away` drawing.
- Under `prefers-reduced-motion` the figure is drawn at once and the arrival is skipped (spec 19's rules).

## 9. Tests

**Unit (pytest, no database)**
- `test_images.py`: valid PNG, JPEG (baseline and progressive with several `SOS` scans, `DHT` and `DRI`
  between them) and WebP give type and size; signature/suffix mismatch; bad CRC; missing `IEND`; trailing `0x00`
  bytes accepted; other bytes after `IEND` and after `EOI` refused (a PNG+zip polyglot); animated PNG and WebP;
  oversize dimensions; arithmetic-coded JPEG; truncated files; a fuzz loop of random truncations and byte flips
  never raises anything but `ImageError`.
- `test_scan.py` additions: a key in `tEXt`, in `zTXt` and in compressed `iTXt` is found by `scan_file`,
  `scan_all` and the CLI; a `zTXt` that inflates past 8 MB is `TooLarge`; `cosf_` is a pattern.
- `test_report_blocks.py`: each block kind; the `body_line` split into `part`; blocks capped at 5,000; line
  ranges; spans in code points (an emoji before a reference).
- `test_report_refs.py`: each pattern, inside code (not found), in a link URL (not found), alone (unfurl).
- `test_report_checks.py`: numbers: one target two variants in order, a table cell, an unknown measure (not
  checked), equal `k/n` (`same`), differing `k`, differing `n` with and without an explicit call; quotes through
  `cosmos.quotes`: a quote under three words or twelve characters not checked, inner ellipsis parts in order,
  earlier copies by another author only, the 50 cap. (`test_quotes.py` itself is 17-Q's.)
- `test_report_figures.py`: twin counts equal `claims.count`; Wilson interval against `experiments/l2/figures.py`
  values; `differs`; each `reason.code`.
- `test_report_anchors.py`: stable keys; duplicates `-2`; re-attachment by key, by heading and similarity, by
  similarity alone, orphan.
- `test_frames.py`: token round trip; tampered MAC; expiry; share-link expiry cap; user id carried.
- `test_cli.py` additions: the new suffixes collected; an invalid image left out with its line and the rest
  uploaded; images past 400 and `.md` past 50 left out with the count line; a secret in an image still fails;
  `/healthz` without `uploads` leaves images out with the message; the pixels line.
- `test_distribution.py` addition: `cosmos.filetypes` and `cosmos.images` import with the server's modules
  blocked.

**API (pytest with Postgres)**
- `test_uploads.py`: announce and finish a PNG, JPEG, WebP and `.md`; limits (413 size, 422 count); a blob first
  uploaded as `x.html` and then announced as `y.png` is validated at finish and refused; content type is the
  sniffed one.
- `test_read_api.py`: files endpoint headers for `image` and `markdown`; `report` keeps `REPORT_CSP`
  (`tests/test_read_api.py:407`) with the switch on and has the scripts-off CSP with it off (private and
  shared).
- `test_frames_api.py`: mint for a viewer, 404 for a non-member; the HTML response's CSP strings exactly, with
  scripts on and off; an image through the frame path without cookies; a `.eval` or `.md` path 404; cookies are
  ignored (a request with a session cookie and a bad token is 404 or 410); deleted run 404; revoked share link
  404; the minting user removed from the project 404; access-log redaction of `cosf_`.
- `test_current_audit.py`: the newest ready audit run is current; a newer upload that is still parsing does not
  replace it; `study_summary`, `study_detail`, `refresh_claims`, the name and the brief all follow it.
- `test_reports_api.py`: run and study shelves in order with exact labels and no rates; the `l2-audit`
  fixture's write-up with its planted difference, a matching number, a found quote, a twin that differs, the
  harness part marked; a bare `call N` gets cells per target; a document outside a study (no checks, refs still
  unfurl); `StudyLink.seen` and `url` for audit files; shared reads: a whole-run link on an experiment run reads
  the write-up, its image (`?raw=1`) and `report.html`'s frame, but not the audit run's logs; a sample link is
  404 on all of them; without `include_files` 404; 404 for an existing non-report file.
- `test_report_veil.py`: for a member reviewing the study blind: the write-up 409 `{detail: "shown after you
  see the study", reason: "veiled"}`; a report view of a file of the current or an earlier audit run `{kind, study,
  veiled: true}` and nothing else; `?raw=1`, the files endpoint (for the `markdown`, `image` and `report`
  kinds; 17-H tests the other paths), the frame mint and `/api/frames/` 409 with the same body; a frame token minted after a reveal works; study shelf items with only kind, title, label,
  author and links (the label without counts); a page on the study with `doc` null; experiment-run files and
  pages on runs unaffected; after `POST /api/studies/{slug}/reveal` every shape is whole; a share link and an
  agent token are never veiled.
- `test_pages.py`: create (uploader yes, viewer 403, agent token yes), edit (author, admin; another uploader
  403), delete (admin yes, author 403), 410 after delete, the 200 cap, secret refused, rate limit, `version`
  goes up by one per save.
- `test_block_threads.py` (with spec 15's `test_threads.py` fixtures): a block comment through
  `POST /api/comments` sets `study_id` for a study document and `run_id` for a run document; `?doc=` listing
  with `block`; re-attachment after an edit; orphan listing; unknown anchor 422; a member reviewing the
  study blind gets no block threads of it; a deleted page's threads readable, new ones refused.
- `test_mcp_reports.py`: each tool with a user and an agent token; `get_writeup` pages by `offset` and `next`
  and never exceeds `MAX_RESULT_CHARS`; write tools need `cosmos:comment`.
- `test_jobs.py::test_migration_matches_models` covers `0028` to `0030` (package `00-schema` runs it); the
  upgrade and downgrade round trip, including `0030`'s downgrade with a block comment, a block thread state and
  an ask moved to a block present.

**Vitest**
- `reports.test.ts`: shelf labels for every item kind (both densities the same); `figureReasonLabel` for each
  code; the checks line's singulars and parts; `reportHref`.
- `figureTwin.test.ts`: bar geometry from `Cell`s (heights, the 2-unit floor, interval ends, label positions).
- `share.test.ts` additions: a run link accepts `/runs/{slug}/reports/…` and `/pages/{id}`; a sample link does
  not.
- `styles.test.ts` passes with the `AUTHOR_FILES` addition and `--report-paper`.

**Browser** (`reports.cjs`, §6.1), `contrast.cjs` pages, and spec 19's `motion.cjs` for M17 (drawn once at half
in view, not again on toggle, at once under reduced motion); `kit.cjs` unchanged.

## 10. Work packages

Each package is one PR that its engineer can verify alone. Two packages that can run at the same time own no
file in common. "Owns" lists the files a package creates or is the main editor of; "Hunks" lists the lines it
adds to files that other packages also edit (append-only blocks in the shared files of the rulings, or a named
block in a file another package owns, after that package). Package `00-schema` (all specs) writes
`src/cosmos/models.py` and every migration, this spec's from §4.5; no package below touches either. The short
web paths (`components/`, `pages/`, `lib/`, `styles/`, `mock/`) are under `web/src/`.

Check scripts and contract docs: no package of this spec but 16-K edits `scripts/browser_check.cjs`,
`scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md` or `CHANGELOG.md`. 16-K holds every
hunk of this spec in those files and lands in the rulings' order of checks packages: 19-D, 14-F, 18-J, 15-L,
**16-K**, 17-F, 19-E. Each other package runs the existing checks it can and says below which one it knowingly
breaks until 16-K lands.

| Id | Title | Layer | Owns | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 16-A | Server scaffold | backend | `src/cosmos/filetypes.py` (today's three suffixes only); empty `src/cosmos/api/reports.py`, `src/cosmos/api/frames.py`, `src/cosmos/api/pages.py`; `src/cosmos/reports/__init__.py` | `src/cosmos/api/app.py`: `ROUTERS` lines for the private and shared routers of `reports`, `frames`, `pages`; `FRAMEABLE` gains `/api/frames/`; `/healthz` `uploads` from `filetypes` | 00-schema | pytest (a `/healthz` test), ruff. Breaks no existing check | S |
| 16-L | Current audit run, study context, reach rule | backend | `src/cosmos/studies.py` (`current_audit`; `:53`, `:137`, `:159`); `src/cosmos/claims.py` (`:392`; public `StudyContext`, `load_study`, `resolve_ref`, `_cells` by targets; name and brief in `refresh_claims`); `src/cosmos/reports/access.py` (`reaches_report_file`, `reaches_page`); `tests/test_current_audit.py`, `tests/test_report_access.py` | none | 00-schema, 16-A. Lands before 17-A and 17-B, which change `studies.py` and `claims.py` after it | pytest; `test_claims.py` and `test_studies.py` unchanged and green. Breaks no existing check | S |
| 16-B | Images and Markdown uploads | backend | `src/cosmos/images.py`; `src/cosmos/filetypes.py` (new suffixes, limits, media types; after 16-A); `src/cosmos/scan.py` (image text, `cosf_`); `src/cosmos/cli.py`; `src/cosmos/api/uploads.py`; `src/cosmos/api/runs.py` (files endpoint headers for the new kinds; `MEDIA_TYPES` from `filetypes`; a `file_response` helper the reports router reuses); `src/cosmos/rescan.py`; `tests/test_images.py`, `tests/test_scan.py`, `tests/test_cli.py`, `tests/test_uploads.py`, `tests/test_read_api.py`, `tests/test_distribution.py` | none | 00-schema, 16-A | pytest; a manual `cosmos upload --dry-run` of an audit folder with a bad image (left out, the rest listed). `smoke_stack.py` keeps passing (it uploads no image until 16-K) | L |
| 16-C | Frames, the scripts switch and the veil on files (server) | backend | `src/cosmos/reports/frames.py`; `src/cosmos/api/frames.py` (private and shared mint, `/api/frames/`, each through `veiled_study`); `src/cosmos/projects.py` (`reports.scripts`); `src/cosmos/logs.py`; `tests/test_frames.py`, `tests/test_frames_api.py` | `src/cosmos/api/runs.py` (after 16-B; 17-H extends it after this): the report CSP by the switch, private and shared, and the veil's 409 for the `markdown`, `image` and `report` kinds through `veiled_study`; `tests/test_read_api.py` (after 16-B): the switch and veil cases; `src/cosmos/reports/access.py` (after 16-L): `veiled_study` over spec 17's `veiled_file` and `has_seen` | 00-schema, 16-A, 16-B, 16-L, 17-A (`studies.has_seen`, `studies.veiled_file`) | pytest; a curl of each CSP. Breaks no existing check | M |
| 16-D | Report documents and shelves | backend | `src/cosmos/reports/{blocks,refs,checks,anchors,figures,service}.py`; `src/cosmos/api/reports.py` (private and shared routes); `src/cosmos/ingest/study.py`; `src/cosmos/stats.py`; `tests/fixtures/l2-audit/`; `scripts/make_l2_audit_fixture.py`; `tests/test_report_blocks.py`, `test_report_refs.py`, `test_report_checks.py`, `test_report_figures.py`, `test_report_anchors.py`, `test_reports_api.py`, `test_report_veil.py` | `src/cosmos/worker.py` (after 15-B): the recompute after the parse commits; `src/cosmos/api/home.py` (after 14-A): the `has_writeup` line; `src/cosmos/studies.py` (after 17-A): the two stub lines of `StudyDetail.has_writeup` and `reports`, replaced by `reports.service.has_writeup` and `shelf_count` | 00-schema, 16-A, 16-B, 16-C, 16-L, 14-A, 15-B, 17-A, 17-Q (`cosmos.quotes`), 17-B (`claims.count` as it changes it) | pytest on the fixture: the planted difference, the matching number and the twin show; the shared-reach and veil cases pass. The `l2-audit` fixture gains files, so tests that count its files are updated here on purpose | L |
| 16-E | Pages and block threads | backend | `src/cosmos/reports/pages.py`; `src/cosmos/reports/threads.py` (`resolve_block`, `block_label`, `place_blocks`, re-attachment); `src/cosmos/api/pages.py` (after 16-A); `tests/test_pages.py`, `tests/test_block_threads.py` | `src/cosmos/api/comments.py` (after 15-B and 15-F): the `block` entry of `TARGET_RESOLVERS` and `?doc=` | 00-schema, 16-A, 16-C, 16-D, 15-B, 15-F, 17-A | pytest. Breaks no existing check | M |
| 16-F | Web: client, mock, shelf, frame view, report page frame | web | `web/src/mock/reports.ts`; `web/public/mock/report.html`; `components/reports/ReportsShelf.tsx`, `components/reports/FrameReport.tsx`; `pages/ReportPage.tsx` (crumbs, rail, redirects, veil, ⋯ menu, panel and palette, the frame view; a plain placeholder for the other kinds until 16-G); `lib/reports.ts` and `lib/reports.test.ts`; `lib/share.ts` and `lib/share.test.ts`; `styles/pages/reports.css` (created empty by 14-B) | `web/src/api.ts`: the reports section; `mock/server.ts`: the reports block; `styles/tokens.css` (after 14-B): `--report-paper`; `lib/styles.test.ts`: `AUTHOR_FILES`; `components/ShareButton.tsx`: the `Include files` copy; `App.tsx` and `pages/SharedApp.tsx` (after 14-B): the route rows of §5.2 | 14-B, 14-C (`usePaletteActions`, `usePageOverflowActions`), 14-D (`usePanel`, `openPanel`), 19-A, 19-B (`useArrival`), 17-E (`Veil`; no veil until it lands); the 16-C and 16-D shapes (it starts on the mock) | `npm run lint`, `npm run test`, `npm run build:mock`; the views in mock mode at 1280 and 390, both themes. Knowingly breaks, until 16-K: `browser_check.cjs`'s run share check (`runAllowed`, `:326`) once spec 18's run page renders the shelf on a share link, since it asks for `/api/shared/{token}/runs/{slug}/reports` | M |
| 16-G | Web: the write-up, the image view and the page editor | web | `components/reports/{StudyWriteup,WriteupView,ReportBlock,MarginNotes,FigureTwin,UnfurlBlock,BlockThread,ImageReport}.tsx`; `pages/ReportPage.tsx` (the markdown, image and page modes; after 16-F); `pages/PageEditor.tsx`; `lib/figureTwin.ts` and `lib/figureTwin.test.ts`; `styles/pages/writeup.css` (created empty by 14-B) | `lib/keys.ts` and `components/Shortcuts.tsx` (after 14-C): the `Write-up` group (`j`, `k`, `c`) | 16-F; 15-A (`parseMarkdown`, `renderBlocks`, `CitationChip`); 15-G (thread components, `threadKey`); 17-E (`Veil`, `--side-a`, `--side-b`, `ClaimMark`); 18-A (`StarStrip`); 14-C; 14-D; 19-A (`motion.css`); 19-B. Without 17-E or 18-A: claim words only, counts only | vitest; a mock-mode tour of every state of §2.3 and §2.6 at 1280 and 390, keyboard only. Breaks no existing check | L |
| 16-H | ma-auto-evals export | other-repo | ma-auto-evals `experiments/l2/tools.py` (`_figure` sidecar); `experiments/l2/audit_report.py` (`writeup_parts`); the audit export of PR #37; their tests | ma-auto-evals `AGENTS.md`: the contract section's list of the audit run's files | ma-auto-evals PR #37 merged | `uv run pytest -q` in ma-auto-evals; a fake audit exported and `cosmos upload --dry-run` lists the new files | M |
| 16-I | MCP report tools | backend | `src/cosmos/mcp/report_tools.py`; `tests/test_mcp_reports.py` | `src/cosmos/mcp/__init__.py`: one import line beside `tools` (no change to `mcp/registry.py`) | 16-D, 16-E, 15-C | pytest of each tool with a user and an agent token. Breaks no existing check | S |
| 16-J | Scripts switch in project settings (web) | web | none | `pages/ProjectSettingsPage.tsx` (after 14-B): the General section's checkbox of §2.9; `mock/fixtures.ts` (after 18-0): the mock project's `reports` setting | 16-C, 16-F, 14-B, 18-0 | mock mode: the checkbox for an admin, the state as text for a member (16-K's `reports.cjs` adds the switch case). Breaks no existing check | S |
| 16-K | Contract, docs and checks | checks-docs | `scripts/browser_checks/reports.cjs` (new); `docs/specs/05-agents.md` | `scripts/browser_check.cjs`: one call line for `reports.cjs` and the `runAllowed` paths (`:326`); `scripts/browser_checks/contrast.cjs`: the page list of §6.1; `scripts/smoke_stack.py`: its block (§6.4); `docs/SPEC.md`: the section and rows of §6.5; `CHANGELOG.md`: the entry and Deploy notes; `docs/design.md:83` (after 15-A); `AGENTS.md` (after 15-A): the report sentence and the CLI module list; `docs/specs/README.md` (after 15-L): migration rows `0028` to `0030`; `docs/verification.md`: Known gaps; `docs/ui.md`: `--report-paper` | every 16 package above; the checks packages before it: 19-D, 14-F, 18-J, 15-L. 17-F and then 19-E land after it | the full CI locally, one heavy check at a time: `smoke_stack.py` against a stack, then `browser_check.cjs`, then `contrast.cjs` | M |

Order: `00-schema` first (all specs). Then 16-A. Then 16-L, 16-B and 16-F in parallel (16-F on the mock). Then
17-A (spec 17, after 16-L). Then 16-C (17-H after it). Then 16-D (with 17-Q and 17-B merged). Then 16-E, 16-G and 16-J
in parallel. Then 16-I. 16-K last of this spec, in the checks order above (after 15-L, before 17-F). 16-H can
start any time after PR #37 merges: it only writes files in ma-auto-evals.

## 11. Decisions

1. Images: PNG, JPEG, WebP. GIF and SVG are refused (motion rule; scripts in SVG). Markdown uploads too.
2. Image validity is checked structurally on both sides; the served type comes from the bytes; only zero
   padding may follow the image. Stops polyglots and wrong-type serving without refusing real camera files.
3. The CLI leaves out what fails validation or a limit and says so; only secrets fail an upload. Folders that
   uploaded before keep uploading.
4. PNG compressed text is decompressed and scanned; pixels are not, and the CLI says so on each upload.
5. Limits are fixed constants (10 MB per image, 400 per run, 1 MB per `.md`, 50 per run), not variables.
6. The frame is served from a cookie-less, token-addressed path, so a report's images load without giving the
   frame an origin or a session. Tokens live 8 hours, are minted per view, never refreshed, and re-checked on
   every request against the run, the minting user's membership and the share link.
7. Scripts run by default; a project admin turns them off (owner's decision 4), and the switch covers the
   files endpoint too, so no URL bypasses it. No `postMessage`; the frame's height is the layout's.
8. The server splits Markdown into blocks and finds every span; the browser renders each block with spec 15's
   renderer. One source of truth for anchors, checks, chips and threads; no pattern written twice.
9. Numbers are checked only when cosmos can tell what they count. Matching numbers link to their runs without a
   mark; only differences get a note. A wrong note is worse than none.
10. Margin notes are fixed labels and counted facts. The board's `The logs have 15/20 for Carol in V1.` becomes
    `Logs: 15/20 · carol · V1`; `Also in post 5, by bob, earlier` becomes `Also in post 5 · bob · earlier`;
    `So it may be copied.` is dropped; the board's figure footnote becomes `Bars: share of runs (k/n) · lines:
    95% Wilson interval`; `measure_of`'s sentences become five fixed reason labels (principle 1).
11. The harness's part of `writeup.md` is not rendered when `writeup.json` exists; the byline and `Audit facts`
    replace it, so the facts and the draft state show once and no harness sentence sits above cosmos's checks.
12. The twin compares cosmos's count with the numbers the image was drawn from (a sidecar written when it was
    drawn), so a figure drawn before the last epochs finished shows as different.
13. A study's write-up, shelf, claims, name and brief all come from the newest ready audit run.
14. Every door to an audit's reports goes through spec 17's veil, and the shelf never draws counted rates (the
    board's rate thumbnails become a fixed glyph): principle 4 holds on Home too. Following the rulings (sixth
    round), the write-up shows by default and is veiled only while the member reviews the study blind; the
    server then sends nothing veiled (409 or `veiled: true`), shelf items show kind, title and author only, and
    pages on a study are veiled like the write-up. Share links
    and agents are not veiled.
15. The shelf sits in the rail on wide screens, as the board shows; the board's reading notice in the rail is
    replaced by the veil, which comes before the write-up rather than beside it.
16. One shelf label per item in both densities; "the auditor" for audit runs' files, "uploaded" for others.
17. Pages by people and agents are built now, small: Markdown only, no uploads of their own, edited in place
    with a version number and no history (the owner's ruling, for now). Authors edit; deletes stay admin-only,
    as for everything else.
18. Block threads anchor to a hash of the block's text and re-attach by heading and similarity; nothing is
    rewritten on re-upload, and orphans stay readable.
19. Blocks are not tab stops; `j`, `k` and `c` select and comment, so a long write-up costs only its links.
20. ma-auto-evals adds files to the audit run folder and changes no manifest field; cosmos reads them as
    optional, so older audits still load.
21. The component is `ReportsShelf`, with `density` (`"cards"` or `"list"`) and `limit` (the rulings' names).
22. "Open in a new tab" on a framed report keeps the 8-hour frame URL (the owner's ruling): the page keeps its
    images in the new tab, and the URL's reach is stated in `docs/verification.md`.
23. The write-up renders through spec 15's parser and renderer unchanged, with its own `renderText`,
    `renderLink` and `renderImage` overrides; spec 15's parser gains nothing for this spec.
24. This spec owns the `block` comment target, including its enum value (`0030`), and a study document's block
    comments carry `study_id` without `run_id`, so threads outlive the audit run they were written on.
25. The schema of this spec is written by package `00-schema` from §4.5; this spec's packages never edit
    `models.py` or add a migration.

## Open questions

None. The two this spec asked are settled by the rulings: "Open in a new tab" keeps the 8-hour frame URL
(decision 22), and pages are edited in place with a version number and no history (decision 17).
