# Web UI: tokens, kit and styles

How the web app's styles are organised, how to build a page with the kit, and how the style rules are checked
(SPEC.md, "v2: UI refresh").

## Stylesheets and cascade layers

`web/src/main.tsx` imports `web/src/styles/index.css`, which declares the layers once and imports every file:

```css
@layer tokens, base, ui, shell, pages, print, motion;
```

A later layer wins over an earlier one whatever the selectors' specificity, so a page rule beats a kit rule
and a kit rule beats a base rule. Each file wraps all of its rules in its layer (`@layer pages { ... }`).

| Layer | Files | What goes there |
|---|---|---|
| `tokens` | `tokens.css` | custom properties per theme; the only file with literal colours |
| `base` | `base.css` | element defaults, focus, code, small utilities (`.muted`, `.small`, `.sr-only`, `.show-sm`) |
| `ui` | `ui/*.css` | the kit: button, badge, chip, avatar, overlay (popovers, menus, dialogs, peeks), page (frame, widths, header), forms, tabs, column (the column handle), panel, table, states, icon, toast |
| `shell` | `shell.css`, `palette.css`, `side-panel.css` | `shell.css`: the sidebar and rail (brand, project switcher, Search or ask, places, Pinned, Inbox row, account menu, toggle), the overlay sidebar, the phone bar and Menu sheet, the focused chrome, the shells (focused, account, site admin, project settings), the feedback dialog; `palette.css`: the command palette; `side-panel.css`: the side panel, its drawer, sheet and Details blocks (docs/specs/14) |
| `pages` | `pages/*.css` | one file per page or area; `vendor/xyflow.css` (React Flow, loaded with the branch tree) |
| `print` | `print.css` | paper only: every rule but `@page` sits in `@media print` (see "Paper"); no motion |
| `motion` | `motion.css` | every `@keyframes` and every `animation` in the app, the motion utility classes and the overlays' entries (see "Motion"); imported last, so no other layer can remove a glow, a twinkle or an arrival |

A rule goes in the file of the thing it styles. Do not fix a cascade problem with `!important` or a longer
selector: move the rule to the right layer.

`pages/dev-kit.css` is imported by `pages/DevKitPage.tsx` only, so it ships with that page's chunk.

## Tokens

`tokens.css` is the only file with literal colours. It has two tiers:

1. **Semantic roles**, with a value per theme: surfaces, text, borders, the accent, the status quads and the
   overlays. Use these.
2. **Domain aliases**, which name a meaning: authorship (`--author-*`), health (`--health-*`), op outcomes
   (`--op-*`), branch statuses (`--st-*`), the diff, tag dots (`--tag-*-dot`), agent hues (`--agent-1..6`),
   timeline kinds (`--timeline-*`), the results ramp (`--rate-0..4`) and the brand mark (`--brand-ring`,
   `--brand-dot`). Most point at a role.

The names before the refresh (`--text`, `--muted`, `--link`, `--warn`, `--radius`, `--agent-*`, `--amber-*`,
`--violet-*` and the like) are gone: use the role or the alias that names the meaning.

The dark values are written twice, under `@media screen and (prefers-color-scheme: dark)` for
`:root:not([data-theme="light"])` and under `@media screen` for `:root[data-theme="dark"]`, the theme someone
picked; `styles.test.ts` fails when the two blocks differ. Change both. Dark is for screens only: on paper
neither block applies, so print resolves every token to its daylight value ("Paper"). The app is dark first:
with no stored choice `public/theme-init.js` sets `data-theme="dark"` before first paint (`lib/theme.ts`'s
`loadTheme` answers `dark`), and Auto is stored as `system`, which leaves `data-theme` off so the system's
setting decides. The browser checks run each configuration in its own colour scheme, so every context they make
picks Auto first (`scripts/browser_checks/theme.cjs`, `followSystemTheme`).

| Role | Light | Dark | For |
|---|---|---|---|
| `--bg` | `#f5f6fa` | `#070a14` | the page (ink in dark) |
| `--surface` / `-2` / `-3` | `#ffffff` `#eef0f6` `#e3e7f0` | `#0f1528` `#131a30` `#1a2340` | panels; hover, table heads, disabled; tracks, skeletons |
| `--surface-raised` | `#ffffff` | `#161e38` | dialogs, sheets, popovers, menus (with `--border-raised`) |
| `--surface-selected` / `--surface-hover` | `#eceffb` `#eef0f6` | `#1a2444` `#182040` | the selected row or item; hover on raised layers |
| `--border` / `--border-strong` | `#dce0ea` `#c3c9d8` | `#1e2742` `#313c63` | hairlines; buttons, chips |
| `--border-field` | `#828ba3` | `#6672a0` | the edge of inputs, selects and textareas (3:1) |
| `--fg` / `--fg-2` / `--fg-muted` | `#0e1326` `#3d4763` `#5b6582` | `#eceffa` `#b7bfd9` `#8d97b7` | text; secondary text; metadata (4.5:1 on every surface) |
| `--accent` / `--accent-hover` | `#141c40` `#26306a` | `#e3e9ff` `#c8d3f5` | primary buttons (ink navy in light, starlight in dark, with `--on-accent` `#ffffff` / `#0a1024` text), selection edges; hover moves toward the surface |
| `--accent-fg` / `--accent-soft` | `#2f47c2` `#e8ecfb` | `#afc3ff` `#1a2444` | links and selected text; selected fills |
| `--focus` | `#3d5ae0` | `#c7d6ff` | the 2px focus outline (starlight in dark: 13.6:1 on `--bg`); it never animates or blurs |
| `--selection` | `#cfd9ff` | `#2b3966` | `::selection` behind `--fg` text (inside a toast: `--bg`) |
| `--skeleton` | `#e3e7f0` | `#161e38` | still placeholders, one step above `--surface-2`, so they read on `--bg`, `--surface` and `--surface-2` |
| `--ok-*`, `--notice-*`, `--danger-*` | `fg` `bg` `solid` `on-solid` | ok `#63d69a`, notice `#f0b95b`, danger `#ff8791` (`-fg`) | status: text, soft fill, solid fill, text on the solid fill |
| `--info-*`, `--neutral-*` | aliases | | info is the accent; neutral is the grey of `--fg-muted` |
| `--shadow-1` / `-pop` / `-overlay` | | | cards on hover; popovers and menus; dialogs and sheets |
| `--scrim` | `rgb(15 20 30 / 40%)` | `rgb(3 5 12 / 65%)` | every dialog's `::backdrop` (one rule, `ui/overlay.css`) |
| `--toast-ok` / `--toast-danger` | `#5fcf8e` `#ff7b84` | `#1d7a46` `#b4232c` | a toast's icon, on its inverted (`--fg`) fill |
| `--rate-0` … `--rate-4` | `--surface` `#ebeffb` `#d8def8` `#c0cbf3` `#a7b5ef` | `--surface` `#18213d` `#1f2b52` `#273668` `#30427e` | a Results cell's fill by k/n (spec 11), from the surface toward periwinkle; the counts and every label on it stay in `--fg` (9.2:1 on `--rate-4` in light, 8.3:1 in dark) |
| `--aurora` / `--aurora-soft` | `#0b7f78` `#ddf5f3` | `#6fe7dd` `#0d2a30` | live: a working agent's satellite and a running sample's star; nothing else is teal |
| `--agent-1` | `#b4460c` | `#ff9b57` | the first model's hue: apricot, away from aurora teal so no model reads as live (`--agent-2` to `-6` blue, pink, cyan, lime and slate) |
| `--glow-brand` | `none` | `drop-shadow(0 0 2.5px rgb(199 214 255 / 90%))` | the brand star (a `filter`) |
| `--glow-star` | `0 0 0 3px rgb(20 28 64 / 16%)` | `0 0 10px 0 rgb(199 214 255 / 70%)` | the selected star's halo and the current claim's mark (a `box-shadow`); glow is for these and the brand star only |
| `--sky-star` | `transparent` | `rgb(236 239 250)` | the sky's four twinkling stars (`.sky-star`, their opacity animates) |
| `--satellite-path` / `--satellite-rest` | `rgb(11 127 120 / 40%)` `rgb(20 28 64 / 25%)` | `rgb(111 231 221 / 40%)` `rgb(164 184 255 / 30%)` | a working agent's ring (aurora at 40 %); an idle one's still ring |
| `--brand-ring` / `--brand-dot` | `var(--fg)` `var(--accent)` | `#c7d6ff` `#ffffff` | the brand mark: an ink ring and star in daylight, a starlight ring and a white star in dark |
| `--side-a` / `--side-b` | `#3d5ae0` `#a23ab0` | `#9db1ff` `#e08ae6` | the two sides of a comparison (blind review, spec 16's figures): periwinkle and an orchid kept 30° or more from `--notice-fg` and `--danger-fg` and away from aurora teal, each at least 3:1 on `--surface` and `--surface-2` as graphics; spec 19's parity pass may move the values, not the names |
| `--sky-glow` | `none` | two faint glows (starlight top right, periwinkle bottom left, each at most 8 %, never aurora) | the night sky's glows, painted by `base.css` on a fixed `body::before` behind every page (body keeps a solid `--bg`, and no element with text gets an image, which `contrast.cjs` would stop auditing) |
| `--sky-stars` | `none` | twelve 1 to 1.4px stars, each at most 40 % | the still stars, painted on a fixed `body::after` only while the root carries `data-sky="open"` (`useOpenSky` in `lib/sky.ts`: the focused and review shells, `/setup`, a page that is not found there; never in the app shell, a project's first run and share links included), and only above 1100px; stars never sit behind text or data, and keep to the side margins (x at most 16% or at least 84%). The rules live in [`specs/redesign/RULINGS.md`](specs/redesign/RULINGS.md) (fourth round), `base.css` (`body::before` and `body::after`) and `lib/sky.ts` |
| `--report-paper` | `#ffffff` | `#ffffff` | the paper under an uploaded page, an image view and the auditor's figure (spec 16): they bring their own light surfaces |
| `--show-light` / `--show-dark` | `block` `none` | `none` `block` | `display` of an image made for one theme (the guide's screenshots: `.guide-shot-light`, `.guide-shot-dark`), so a page never asks `prefers-color-scheme` itself |
| `--star-clean` / `-pass` / `-notice` / `-dirty` | aliases | aliases | the run grid's star marks (spec 18): clean is `--accent` (starlight in dark, ink in light), pass is `--health-clean`, notice and dirty their health; a rejected op's star takes `--star-dirty` and an applied-only star `--star-pass` (`--op-rejected`, the dark solid, is under 3:1 on a selected tile in dark) |
| `--star-none` | `#7c859e` | `#56628f` | a star without a value (dim, 3:1 as a graphic on `--bg` and `--surface`) |
| `--star-1` … `--star-4`, `--star-strip` | `8px` `11px` `14px` `16px`, `5px` | the same | a star's box by its sample's branches (1, 2, 3, 4 or more), each centred in a 20px slot; a strip's star |

Notice solid fills take dark text (`--notice-on-solid`, 5:1): white on amber is 3.6:1. In dark the ok and
notice solids also take ink text (`#070a14`).

**One colour, one meaning.**

| Colour | Means | Never |
|---|---|---|
| accent (starlight, ink navy in light; links blue) | an action, a link, the current selection | a status |
| ok (green) | clean, applied, approved, done | decoration |
| notice (amber) | needs a look: notice health, stalled, pending, off-seat, a limit | a label for metadata |
| danger (red) | dirty, failed, rejected, destructive actions | emphasis |
| neutral (grey) | metadata: adapters, layouts, models, roles, mock, triaged, won't fix | a state that needs action |
| amber and violet edges | authorship only: the auditor writing as an agent, the auditor | anything else |
| tag dots, agent hues | the colour someone gave a tag; telling agents apart | status |
| starlight (`--star-clean`) | a clean sample's star, the run grid's default | a pass (green is only an explicit pass or an applied op) |

**Star marks** (`pages/stars.css`, spec 18). A sample's star says its level by shape as well as colour, so it
reads without colour: clean, a score's value, a pass and applied ops only are a filled disc; notice is an open
ring (1.5px; 1px in a strip); dirty is a diamond (a square at 45 degrees inside the box); a fail and a rejected
op are a ring with a centre dot; not started is a thin ring, running a disc in `--aurora`. The mark's colour is
its `currentColor`, and `contrast.cjs` checks every `.star-mark`, `.strip-star` and `.level-star` at 3:1
against what is behind it. Glow (`--glow-star`) is only for the selected star.

Metadata badges are neutral outlines; status badges are soft fills; solid badges are counts that need action.
Selection is a soft accent fill with an accent edge, never a ring: a ring only ever means keyboard focus.

**Type.** Geist at 400, 500 and 600 (`--font`; its 600 face also answers 700), Instrument Serif 400 and its
italic (`--serif`, for authored display type only) and IBM Plex Mono 400 and 500 (`--mono`) for identifiers,
code and keys, all self-hosted from `web/src/assets/fonts` (Latin subset; the OFL licences ship with the app
from `web/public/licenses/`: `OFL-Geist.txt`, `OFL-InstrumentSerif.txt`, `OFL-IBMPlexMono.txt`), the system
fonts as fallbacks. Sizes are
`--text-11` to `--text-24` with matching `--lh-*` line heights (11/16, 12/16, 13/18, 14/20, 16/22, 20/28,
24/32), and `--text-32` (38) and `--text-40` (44) for authored serif display only; the body is 14/20, tables and controls 13, the page title 20/600. `--text-code` (0.92em) sizes inline
mono to its text. The transcript (spec 18) reads at 16 on `--lh-prose` 26 (`--text-16`), at most 68ch wide,
with no box around a message and no serif inside it; its meta line (`#n`, author, route, `rN`) is 12/16 and a
tool call's line 13 in mono; the branch path's facts are 12/16 in `--fg-muted`; `--lh-prose-14` (22) is
prose at 14, as in a fork reason. `body` has tabular figures, so every counted number lines up (`.num` stays, as an alias that changes
nothing); authored text (`.prose`, `.serif`) resets to proportional figures. Plex has no
bold: its Medium face also answers 600 and 700 and mono text has `font-synthesis-weight: none`, so the browser
never draws a fake bold; identifiers in titles and in `<strong>` are mono 500.

**Authored text** (`base.css`; serif means somebody wrote this). `.serif` is authored display (a claim, a
finding, an agent answer's lead, a write-up heading): Instrument Serif 400, balanced, at `--text-20`,
`--text-24`, `--text-32` or `--text-40` only, never under 20px, never bold, never on a control, a label, a
count or anything cosmos computed. `.prose` is authored body (comments, agent answers; spec 15's Markdown
renders into it): 14 on `--lh-prose-14`, at most 68ch wide, paragraphs `--s-12` apart; `.prose-lg` (the
write-up) 16 on `--lh-prose`, paragraphs `--s-16` apart. Authored text is never rewritten (no smart quotes or
dashes): quotes are checked against transcripts character for character. Transcript text stays plain text.

**Focus, selection, scrollbars.** `:focus-visible` is a 2px `--focus` outline 2px out (fields keep their inset
ring), round on a star; a ring means keyboard focus only, and the marks that are not focus (the message a link
landed on, the auditor-event cursor) are a 2px `--accent` left bar on `--surface-selected`; the outline's
section being read (`.doc-outline a[aria-current="location"]`) is the same 2px `--accent` bar without the fill.
One focus look is not the ring: a column handle (`.column-handle`, a `role="separator"`) has no outline and
draws its 2px line in `--focus` at once, as fields keep their inset ring. `::selection` is
`--selection` behind `--fg`. Scrollbars are thin in `--border-strong` on the page and the kit's scroll
containers (one rule in `base.css`); nothing scrolls smoothly.

**Space and size.** Spacing is `--s-2` to `--s-48`; radii `--r-3`, `--r-4`, `--r-6` (8px: controls; the step
keeps its name), `--r-10` (overlays; the checks expect 10px), `--r-14` (panels and cards, `ui/panel.css`) and
`--r-full`; control heights `--h-sm` 26, `--h-md` 30, `--h-lg` 36, and under `(hover: none)` `--h-touch` 40 for
buttons and `--h-touch-sm` 32 for small buttons, chips, segments and list items; table rows `--h-row` 40 and
`--h-row-dense` 32 (floors, over 720px); widths `--w-wide` 1440, `--w-reading` 960,
`--w-form` 560, `--w-rail` 320, `--w-nav` 200. Breakpoints are 480, 720 (phone layout, sheets) and 1100 only.

**Resizable columns.** Three columns take a width from the person (`ColumnHandle`, "The kit"): the side panel
(`--w-panel`, `clamp(440px, 34vw, 520px)` by default), the reports rail of the Write-up tab and the report view
(`--w-reports-rail` 340) and the share link's notes rail (`--w-rail` 320). The person's widths are
`--col-panel`, `--col-reports` and `--col-notes` on `:root`, which `lib/columns.ts` writes with
`style.setProperty` from localStorage (`cosmos.column.panel`, `.reports`, `.notes`) before the first paint
(`main.tsx`). Each column's own rule clamps its property, so the limits are written once, in CSS: a rail from
`--w-col-min` 280 to `--w-col-max` 560, the panel from `--w-panel-min` 360 to `--w-reading`, and never wider
than its default if that would leave the reading column beside it under `--w-read-min` 480 (`side-panel.css`,
`reports.css` and `writeup.css`'s `--reports-w`, `sample.css`). At 1100px and under no
column is resizable and the stored widths change nothing.

**The reports rail** (`components/reports/ReportRail.tsx`) is the column plus its body: `aside.report-rail`
(id `reports-rail` when resizable) holds the `ColumnHandle` as its first child and one `div.report-rail-body`
with the outline, the shelf and the thread. The aside carries the edge and the handle the whole height of the
text (on the Write-up tab it has `align-self: stretch`); above 1100px the body is sticky (`top` the top bar
plus `--s-16`), at most the viewport's height less `--s-32`, and scrolls within itself, so a long shelf never
takes the outline or the handle out of view. At 1100px and under the body is static with no max height. Above
1100px the Write-up tab's panel (`.study-panel-writeup:has(> .writeup-layout)`) has no max width, so the
write-up and its rail take the study page's width as the Claims tab does.

**Reading mode** (`components/ReadingMode.tsx`, `lib/reading.ts`) is one attribute, `data-reading-mode` on
`div.app` (and on `div.app-shared` on a share link), distinct from `data-reading`. Under it `shell.css`,
`side-panel.css` and `reports.css` hide `.app-nav`, `.side-panel`, `.side-panel-scrim` and `.report-rail`; a
report view's main column is capped at `calc(var(--w-reading) + 2 * var(--s-20))` and centred, while an HTML
frame view (`.report-page-frame`) keeps the whole width; the study page is centred the same way (`study.css`).
It is never drawn on phones and nothing in it moves. The header's toggle is a ghost icon button with
`aria-pressed` that adds the kit's `btn-active` while pressed.

**Brand.** The mark (`components/BrandMark.tsx`, `.brand-mark`: `.brand-ring` and `.brand-dot` in a 16-unit
box, drawn at 22px, 18 in the phone bar) is a ring with a star (`--brand-ring`, `--brand-dot`): ink and the
accent in daylight, a starlight ring and a white star with `--glow-brand` in dark. It sits in the sidebar, the
rail, the focused chrome, share pages, the phone bar and the welcome page's larger mark (`.hero-mark`); while a
route loads for more than 300ms its star turns (M7). The server's own pages draw the same mark without the
glow. The favicon (`web/index.html`)
is the mark in starlight on an ink disc: a `#c7d6ff` ring and a white dot.

**Project avatars** take one of seven hues from the slug, none amber (30 to 60 degrees) or in the violet
family (235 to 295), which mean authorship, and none green (100 to 170) or red (350 to 20), which mean ok
and danger (`components/Projects.tsx`).

## Motion

The app is a quiet sky: a few movements, each of which means live, selected, arrived or done
([`specs/19-motion-detail.md`](specs/19-motion-detail.md) is the whole list).

**Rules.**

- Only `transform` and `opacity` animate; the drawn check animates its `stroke-dashoffset`, and controls ease
  their hover and press colours (`background-color`, `border-color`, `color`, `fill`, `stroke`). No height,
  width, position, margin, padding, shadow, filter or background moves, and nothing shifts the layout.
- Durations, easings and travel are tokens. Travel is 4px (arrivals, overlays, rows) or 8px (the side panel,
  sheets), never more. No bounce, overshoot or spring.
- Numbers never count up, tick or roll; text never types itself out.
- At rest a page is still, apart from the sky's twinkle and at most one live indicator: a working agent's
  satellite, else the selected star (the live slot, below).
- Glow only on the brand star, the selected star and the current claim's mark.
- Under `prefers-reduced-motion: reduce` every duration and travel token is `0ms` / `0px`, no loop is declared
  and the theme switch has no view transition: every state still changes, at once.
- Daylight has the same motion without the sky's stars and without blurred glows.
- No sound, confetti, sparkles, shooting stars, parallax, cursor effects, gradient text, shimmer, pulsing
  badges, smooth scrolling or attention loops.
- A new page starts at the top; Back, Forward and reload return to the place and, after keyboard use, the
  control you left (`components/ScrollMemory.tsx`, `lib/scrollMemory.ts`), with an instant scroll. While the
  page draws, the frame keeps the old height (`--restore-h` on `.app`) and `main` waits out of sight
  (`:root[data-restoring="hold"]`); it shows at its place (`"pin"`), so nothing slides into view.

**Tokens** (`tokens.css`, the motion block of `:root`, the same in both themes):

| Token | Value | For |
|---|---|---|
| `--dur-120` | `120ms` | control responses (hover and press colours, chevrons, row actions, star hover, dimming), `.leave` |
| `--dur-140` | `140ms` | overlays in (palette, menus, popovers, dialogs, toasts, the Highlight button), a trace step, `.arrive-fade`, a sample star |
| `--dur-180` | `180ms` | the side panel in and out, sheets, the sliding tab and sidebar markers, the brand star's return |
| `--dur-200` | `200ms` | content arrival (`.arrive`), the theme cross-fade, the drawn check |
| `--dur-300` | `300ms` | a figure drawn from the logs rising from its baseline |
| `--dur-600` | `600ms` | a satellite's ring fading once as an answer lands; the brand star's shortest loading turn |
| `--stagger-step` | `20ms` | the sample stars' eight delay buckets (0 to 140ms) |
| `--period-busy` | `1.2s` | one turn of `.spinner` |
| `--period-load` | `2.4s` | one turn of the brand star while a route loads |
| `--period-orbit` | `6s` | one turn of a working agent's satellite |
| `--period-twinkle` | `3.2s` | the selected star's halo |
| `--period-sky` | `9s` | the sky's twinkle (its four stars at 0.8, 1, 1.2 and 1.45 of it, out of phase) |
| `--ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | everything that arrives or responds |
| `--ease-in-out` | `cubic-bezier(0.45, 0, 0.55, 1)` | twinkles, cross-fades, the theme switch |
| `--travel-4` / `--travel-8` | `4px` / `8px` | arrivals, overlays and rows / the side panel and sheets |

The `@media (prefers-reduced-motion: reduce), print` block sets every `--dur-*` and `--stagger-step` to `0ms`
and every `--travel-*` to `0px`, so paper is at rest too; the periods are left alone because their loops are
not declared under reduce. `linear` is the easing of rotation.

**`motion.css`** holds every `@keyframes` (`rise-in`, `fade-in`, `fade-out`, `slide-in-end`, `slide-out-end`,
`slide-in-start`, `sheet-in`, `rise-from-baseline`, `draw-check`, `twinkle`, `orbit`, `brand-orbit`,
`ring-land`) and every `animation` declaration, in the last layer. Its utility classes, which other files put
on their elements: `.arrive` (content arrival), `.arrive-row` (a trace step), `.arrive-fade`, `.leave` (the
owner removes the element on `animationend`, or at once when `getAnimations()` is empty), `.arrive-star` with
`.arrive-d0` to `-d7`, `.star-selected` (the halo, on `::after`; it twinkles only with `data-live="on"`),
`.check-draw` (a path with `pathLength="1"`), `.rise-from-baseline` with `.is-drawing`, `.sky` and
`.sky-star-1` to `-4`, `.brand-mark[data-loading] .brand-dot`, `.satellite` and its parts, and the overlays'
entries (`.popover-panel`, `.peek`, `.bell-menu`, `.dialog[open]`, sheets, the palette, the overlay sidebar,
the side panel and its `data-closing` exit, `dialog[open]::backdrop`, `.toast-enter`, `.toast-moved`,
`.hl-float`). Other files do not set `animation`, `box-shadow`, `opacity` or `transform` on these classes.
Transitions (a control's colours, a chevron, a marker) stay in the file of what they style, under the token
rules. Every loop sits inside `@media (prefers-reduced-motion: no-preference)`, and every one-shot fills
`backwards` (`.leave` and the panel's exit `forwards`, since their elements go), so at rest no element keeps a
transform or a lowered opacity.

**The movements**, by the ids the specs cite: M1 the sky's twinkle (`.sky-star`: dark, above 1100px, in an open
layout, never while the page has `[data-reading]`; reading mode opens no sky); M2 content arrival; M3 the
sample stars coming out; M4 star hover; M5 a group's dim; M6 the selected star; M7 the brand star while a route
loads; M8 still placeholders; M9 the sliding tab and sidebar markers; M10 overlays in; M11 the side panel,
sheets and the overlay sidebar; M12 a working agent's satellite; M13 an answer landing; M14 a trace step
arriving; M15 a thread folding and unfolding; M16 a blind review answer; M17 a figure drawn from the logs; M18
the theme cross-fade; M19 Copied; M20 a control's response; M21 busy (`.spinner`). M10 includes the evidence
peek (`.peek`); M20 includes a column handle's line (its colour after `--dur-200` on hover, at once on focus
and drag). Overlays close at once; only the side panel has an exit. Reading mode, the outline's mark, a resize
and paper add no movement. Nothing else moves, in CSS or in script.

**Kit parts.**

- `useArrival(ready, key?)` (`components/ui/arrival.ts`) returns `"arrive"` from the first render with data
  for `key` until `key` changes; a tab switch, a refetch or polling replays nothing. Put it on the element
  that replaces the placeholder (the page root: `<div className={cx("page", useArrival(ready, key))}>`), never
  on one that was showing while loading. Its pure core is `nextArrival`.
- `Skeleton` is still (`--skeleton`, no shimmer) and hidden for its first 200ms (`.skeleton-wait`, holding its
  space), so a quick load shows no placeholder at all. A placeholder takes the space of what replaces it, so
  nothing moves when the content lands (`motion.cjs` gates the shift at 0.02): the rows and heights of the
  real block, `PageHeader`'s `metaLoading` holding the meta line while its count loads, a row of tags held
  (`TagsPlaceholder`) when the run or sample says it has some, a `FacetList` with `loading` rows while its
  values load, a `FilterChip` with `countHeld` figures while its count loads. It registers each placeholder with `routeLoads`
  (`lib/loading.ts`); `RouteMark` records each navigation, and `BrandMark`'s star turns once a route's loads
  have run 300ms, for at least 600ms, then glides home.
- `useSlidingMarker(container, axis)` (`components/ui/marker.ts`) moves `.tabs-marker` (kit `Tabs`) and the
  sidebar's `.nav-marker` to the current item with `transform`, writing the measured values with
  `style.setProperty`; the first placement does not slide.
- `Satellite` (`state` `working`, `idle`, `away` or `done`; `avatarSize` 20 beside a line of text, 28 in a list
  row, 40 on a card or page) rings an agent's avatar; `working` orbits while it holds the live slot, and a
  `working` turn that receives `done` lands once (`satellitePhase`). It is decorative: the state is in the
  words beside it.
- The live slot (`lib/live.ts`, `useLiveSlot(kind, active)`): at most one live indicator moves; any active
  satellite outranks the selected star. The holder renders `data-live="on"`, the rest stay still.
- `switchTheme(choice)` (`lib/theme.ts`) cross-fades the themes with a view transition where the browser has
  one and motion is allowed (setting `data-theme-switching`, which turns every transition off meanwhile), and
  switches at once otherwise. Every theme control calls it.

**Adding a movement.** You cannot without changing the list in spec 19 first: a new movement needs a meaning
the list lacks. Otherwise reuse a class above.

## Paper

`styles/print.css`, in the `print` layer after `pages` and before `motion`, draws a write-up, a Markdown
report, an image and a page as daylight paper whatever the theme: the dark token blocks are screen only, so
every token resolves to its light value, and the motion tokens are at rest. One `@page` rule sets the page box
(`size: auto; margin: 16mm 18mm`, the one place a length is not a token); everything else is under `@media
print`. On paper a document is its header (crumbs as text and the title), its byline with dates (`PrintedTime`
in `components/Print.tsx`: the screen's "3d ago" in `.screen-only`, a date in `.print-only`), its checks line,
the authored text, its figures with captions, the margin's checks in words, and one source line at the end
(`PrintSource`, `.print-source`). Hidden: the sidebar, the top bar, the side panel, the reports rail, the
column handle, the outline (`.doc-outline`, `.doc-outline-fold`), any `.peek`, toasts, the sky, dialogs and
popovers, the header's actions and tabs, the write-up's controls, a margin's thread line
(`.margin-note-thread`), the share banner, the image's actions, the figure's unpressed drawing, an uploaded
page's frame (`.report-frame-box`) and anything `.screen-only`. `.print-only` (hidden on screen by `base.css`)
shows. The write-up's narrow layout applies at any paper width (`writeup.css`'s 720px block also reads
`print`), so the notes follow their block. An external link prints its address after its text (`::after`,
unless it has `data-bare`, set where the label is the address); an in-app link is plain text, and only a number
that differs from the logs keeps its dashed `--danger-fg` underline. On a figure, side B's bars and swatch
carry a 1px `--fg` edge, so the two sides stay apart where their hues print as one grey. Before any print (the
menu's or the browser's own), `installPrintPrep` (`main.tsx`) loads lazy images and opens each
`details[data-print-open]` (a margin's `n more checks`), and closes them after. The browser's own headers and
footers print the page's address, which on a share link holds its token; the source line itself reads `cosmos ·
shared link` there.

## The kit

Every primitive lives in `web/src/components/ui/` and is exported from `components/ui/index.ts`:

- **Actions**: `Button`, `ButtonLink`, `buttonClass`, `IconToggle`
- **Labels**: `Badge`, `IdentityChip`, `FilterChip`, `Kbd`, `Avatar`, `Icon` (`ICON_NAMES`), `CitationChip`
- **Navigation**: `Tabs`, `Segmented`, `SectionNav`, `FacetList`, `PageHeader`, `Crumbs`, `ColumnHandle`
  (`probeLimits`)
- **Containers**: `Panel`, `Card`, `Callout`, `EmptyState`, `Skeleton`
- **Text**: `Markdown` (comments, agent answers and Ask messages as spec 15's safe Markdown subset, through
  `lib/markdown`; transcripts stay plain text)
- **Forms**: `Field`, `Input`, `Select`, `Textarea`, `Checkbox`, `FilterBar`
- **Overlays**: `Dialog`, `Sheet`, `ConfirmDialog`, `Popover`, `Menu`, `OverflowMenu`, `ToastProvider`,
  `useToast`, `useConfirm`, `usePeek`, `PeekLoad`

The domain wrappers keep their files and names: `HealthBadge`, `HealthGlyph` and `HealthBar` (it stretches to
its container, in a row taking the room its neighbours leave; `wide` spans a panel at 8px; `compact` is 64px) in
`components/Health.tsx`; `OutcomeBadge`, `RunStatusBadge`, `BranchStatus`, `MetaBadge` and `CountBadge` in
`components/Badges.tsx`; `RoleBadge` and `ProjectAvatar` in `components/Projects.tsx`; and spec 18's star marks
in `components/Stars.tsx`: `StarMark` (one sample's mark, `mark` and its branch `step` 1 to 4; `size` `grid`,
`strip` or `level`), `StarStrip` (a run's samples as 5px stars in level order, twelve to a row, to scale over
`max`; running and not started stars after them) and `LevelStar` (one 8px star for a level: the runs list's
phone rows, Needs a look).

Their props are a contract: they only grow. `/dev/kit` (in `npm run dev` and in mock builds) shows
each one in its variants and states.

Every primitive is styled in `ui/*.css`. A few older class names that pages still write by hand get the same
look as the kit's part (`.notice` and `.notice-warn` as an info and a notice Callout, `.error-box` as a danger
one, `.field` and `.field-label` for an inline field, `.menu-*` inside a Menu, `.popover-panel`, the status
badge classes); prefer the component in new code.

What the kit adds for pages:

- **Badge**: tones `neutral`, `info`, `ok`, `notice`, `danger`; variants `soft` (status), `outline`
  (metadata) and `solid` (counts that need action); sizes `sm` and `md`.
- **Button**: `primary`, `secondary`, `ghost`, `danger` (solid, for confirmations) and `danger-ghost` (row
  actions: muted until hover). Disabled is one look for every variant, ghost and danger-ghost included (a
  grey fill and edge, no opacity), so a disabled row action never reads as clickable. A disabled checkbox or
  radio is drawn as a grey box with a muted mark in both themes.
- **Field**: label, control, hint and error stacked (`.ui-field`); two fields in a row keep 16px apart.
  `Input` and `Select` take `size="sm" | "lg"`.
- **FilterBar**: on a wide screen a "Filters" label, the query, up to four controls, "More filters (n)" and
  "Clear" at the row's end, with the active filters as removable FilterChips under it. Its selects are at most
  192px (`calc(var(--s-48) * 4)`), so a long value (an L2 scenario) ends in an ellipsis instead of wrapping the
  row; `Select` puts the chosen option's text in its title when the caller gives none. Under 720px it is the
  query and a "Filters (n)" button that opens a Sheet with the controls (`count` sets n when the caller knows
  better than the active chips). `useMediaQuery(PHONE_QUERY)` is the same switch for pages.
- **Tables** (CSS): `.table` rows are at least 40px (`.table-dense` 32): a cell height, which works as a floor,
  with 9px of padding (5 dense), so a row of several lines grows only by its text. The floor is for wide
  screens only: under 720px pages often turn rows into cards, where a cell's height would be its height, and
  cells have 10px sides there (12 otherwise). `.num` cells are right-aligned and
  tabular, `.row-selected` is the selected row, `.row-actions` is a last cell of ghost buttons that shows on
  hover or focus (always on touch screens), and `.table-stack` turns rows into cards under 720px, each cell
  labelled by its `data-label`.
- **Forms** (CSS): `.form-section-title` (16/600 with a hairline above) separates the sections of a long form.
- **Tag colours**: `FilterChip`'s `dot` draws `<span class="chip-dot tag-dot-<name>">`; use the same classes
  for a tag's dot elsewhere. A tag's hue (`--tag-<hue>-*`) belongs to that tag's own rules (`.tag-<hue>`,
  `.tag-dot-<hue>`); a rule that shows a tag's colour reads the generic `--tag-fg`, `--tag-bg` and `--tag-edge`
  those classes set. Anything else stays off the tag hues: the @-mention bots, for one, are neutral (an outline
  `badge-agent`, a grey mention chip and reply rail), since their violet read as the auditor's.
- **EmptyState**: `heading` (`"h1"`, `"h2"` or `"h3"`) makes the title a heading; a page that is only an
  empty state (a not-found or gone page) uses `h1`. `components/States.tsx`'s `Empty` passes it through, and
  `pages/NotFound.tsx`'s `ItemNotFound` is the not-found page for a run or sample (`EmptyState` page, the
  `away` drawing, `h1`, a way back).
  `drawing` (`EmptyDrawingName`: `clear`, nothing waiting for you; `first`, nothing made yet; `nomatch`,
  nothing matches; `pair`, nothing to compare; `done`, you finished; `away`, not here or gone) puts a still
  constellation (`EmptyDrawing`, an `aria-hidden` SVG) in the same 40px `.empty-state-icon` box in place of
  the icon; `Empty` takes it too. The label is short and never ends in a full stop; "Clear sky" is only for the
  inbox and its bell panel. Spec 19 §2.5 lists every empty place with its label and drawing.
  Spec 15's empty places and their drawings (spec 19 §2.5): "No threads here" (`clear`), "This thread is gone"
  (`away`), the Ask tab's "Ask about <context.label>" (`first`), "No agents in this project" (`first`), "Every
  agent is switched off" (`away`) and "No agents yet" (`first`).
- **ColumnHandle** (`kind` `panel`, `reports` or `notes`; `controls`, the column's id): the first child of the
  column it resizes, a 9px strip (20px under `(hover: none)`) centred on the column's left edge
  (`ui/column.css`), `role="separator"`, `aria-orientation="vertical"`, labelled `Side panel width`, `Reports
  width` or `Notes and details width`, with `aria-valuenow`, `-min`, `-max` and `-text` (`{w} px`) measured.
  Nothing shows at rest; hover draws a 2px `--border-strong` line after `--dur-200`, focus a `--focus` line at
  once (no ring), a drag an `--accent` line. A pointer drag writes the width each frame and keeps it on
  release; Escape during a drag puts the old width back. With focus, ArrowLeft and ArrowRight widen and narrow
  by 16px (64 with Shift), Home and End go to the limits, Enter or a double-click returns to the default
  (the stored width is removed); with Alt, Ctrl or Meta those keys stay the browser's. `probeLimits(column,
  cssVar)` measures the CSS clamp by setting the property to 0 and to a huge width and reading the column, on
  the first press of a key and on focus, never per move. While a drag runs `:root[data-resizing]` keeps the
  resize cursor everywhere, stops text selection and lets the pointer cross an iframe. Its containing block
  is `:where(:has(> .column-handle)) { position: relative }`, at zero specificity in the `ui` layer, so a
  page's own position for the column wins. No handle at 1100px and under or on paper.
- **Peeks** (`components/ui/Peek.tsx`, `lib/peek.ts`): `usePeek(card)` returns `trigger`, props to spread on
  a link, and `layer`, rendered beside it: a card (`.peek`, `role="tooltip"`, the trigger's
  `aria-describedby` while open) after 400ms of hover (`PEEK_OPEN_MS`; at once while another card the pointer
  held is open or within 300ms of its closing, `PEEK_WARM_MS`), or at once on keyboard focus (`:focus-visible`,
  never a focus `ScrollMemory` gives back, `restoringFocus()`). It closes 150ms after the pointer leaves both
  trigger and card (`PEEK_CLOSE_MS`), at once on Escape (one capture-phase `keydown` listener on `window`, held
  only while a card is open, which calls `preventDefault`), on a press, on a resize, on focus moving anywhere
  but the trigger and the card, and on an outside scroll; a card held by keyboard focus is placed again on
  scroll while its trigger stays in the window. One card at a time; nothing in it is focusable; none on touch
  (`pointerType` `touch`). It is portalled to `body`, or into the open modal `<dialog>` that holds the
  trigger, `position: fixed`, at most 360 by 320 and 12px inside the window's edges (`PEEK_GUTTER`), 4px from
  the trigger's line (`PEEK_GAP`): below it when it fits, else above, else on the side with more room,
  its height capped to that room; `usePeek` writes `--peek-x`,
  `--peek-y` and `--peek-max-h` with `style.setProperty` and places it again when the card's size changes.
  A card placed again keeps the side it stands on while it fits there, so the edge at the trigger holds still
  and only the far edge moves; it is measured at its own height, without the last room's cap. While its
  content loads (a `.peek-loading` inside a box with a `max-height`), the side is chosen for the tallest that
  box may become, so the card does not change sides when the content lands (`placePeek`'s `grows` and `keep`).
  The trigger carries no native `title`. `PeekLoad` (`load(signal)`, `children(value)`, `failed`) draws three
  still `.skeleton` rows in a 240px `.peek-loading` while it loads, aborts on close and reads `load` once; the
  caller caches. A window-level Escape handler elsewhere skips an event already `defaultPrevented`, so an
  open card closes first.
  The cards that use it: a checked number's (`components/reports/NumberPeek.tsx`, the margin note's look via
  `MarginNote`), a reference chip's (`RefChip` with `peek`, `UnfurlBlock` with `card`) and a message citation's
  (`components/CiteChip.tsx`, used by `lib/markdown/render.tsx` and `Trace.tsx`). A message card is
  `.peek-message` (`ui/overlay.css`): 320px wide (less on a narrow window) and as tall as what it holds, at
  most `20px + var(--s-8) + 6 * var(--lh-13)`; while it loads, `20px + var(--s-8) + 2 * var(--lh-13)`, and
  the kit's `Peek` places it again when the text lands; its head
  (`.peek-message-head`, 20px) holds the author as an `IdentityChip` in `lib/authors` words, `Auditor rewrite`
  when the auditor rewrote the post, and the place (`.peek-message-place`, mono, cut with an ellipsis), both
  giving way inside the width; the text (`.peek-message-text`) is plain text clamped at six lines; the failed
  line (`.peek-message-failed`) is `--fg-muted`.
- **Disclosures**: `DisclosureIcon` (`components/ui/Icon.tsx`) is the one disclosure glyph, a chevron that
  turns down when its `<details>` is open or its button is `aria-expanded="true"`; a `<summary>` that holds it
  drops the browser's own marker.
- **Overlays**: Dialog, Sheet and ConfirmDialog are raised (radius 10, `--shadow-overlay`) over the `--scrim`;
  under 720px every dialog is a bottom sheet with a sticky footer of 40px buttons. A Sheet is 680 wide and
  bottom-anchored on larger screens. The footer's `hint` is a keyboard hint ("Ctrl+Enter to save") or the
  footer action's status or error, next to the button that caused it (on a phone the sheet's sticky footer is
  where the person looks after pressing it). On touch screens a keyboard hint is hidden and the actions take
  the footer; a hint that holds `role="alert"`, `role="status"` or `.error-text` stays, so give an error one of
  them. A hint too long to sit beside the actions gets its own row above them.
- **Popovers** draw their panel's content only while open (Chromium gives a closed `<details>` content a
  box anyway), so a check waits for something inside `.popover-panel`, or uses `checkVisibility()`, not
  the panel itself.
- **Menus**: when a Popover's panel holds a `role="menu"`, opening it moves focus to the first item (Escape
  returns it to the button); with `menu` (OverflowMenu and the account menu pass it) the
  button says `aria-haspopup="menu"` and ArrowDown and ArrowUp on it open it at the first and the last item.
  Choosing an item that moves focus nowhere (Copy link, a link in a new tab) closes the menu and gives focus
  back to the button. A `Menu` entry can be a radio group (`MenuRadios`: `menuitemradio` buttons in a
  `role="group"` inside the menu, reached by the arrow keys like any item, the menu staying open); the account
  menu's theme choice is one.
- **Focus after a control goes away**: a control that replaces itself (the run page's "Two samples of this run…"
  that becomes a pick bar, "Approve…" that becomes a form, "Mark all read" once nothing is unread, a revoked link's Revoke) hands
  focus to what replaces it (the first field, the new link's Copy button, the list or row with
  `tabIndex={-1}`), and back to the control on Cancel.
- **FacetList**: `alert` marks a count that needs someone's action (items waiting for review) as a solid
  accent count, like `CountBadge needsAction`; amber stays for notices.
- **Tabs**: on overflow the component (`.ui-tabs`) fades the cut-off edge; the old `.tabs` markup (no script)
  gets a CSS-only shade there instead (covers that scroll with the tabs over shades fixed at the edges), which
  assumes the strip sits on `--bg` (`--tabs-bg`; inside `.panel`, `.card` and `.table-wrap` it is `--surface`,
  inside dialogs, popovers and menus `--surface-raised`; set `--tabs-bg` elsewhere). Under 720px tabs have 6px
  sides and no gap, so five fit at 390.

Two details of the contract:

- `Badge` has no outer margin (today's `.badge` has `margin-left: 6px`); its parent sets the gap.
  `PageHeader` keeps today's 8px between the title and its badges.
- Button `Tabs` give each tab the id `tabId(panelId, id)` (`${panelId}-tab-${id}`), for the panel's
  `aria-labelledby`; without a `panelId` the prefix is unique to the list, so two tab lists never share an id.

- **PageHeader**: the source order, and so the reading and focus order, is the title, the meta line, then the
  actions, on every width. On wide screens the title's row holds the h1 with its badges at the left and the
  pin, at most two actions and the "⋯" menu at the right, centred on the title's line, with the meta line under
  that row; a title too long to share the row pushes the actions onto a row of their own, at the right, so the
  title is never squeezed. On phones the meta line comes right under the title and the actions after it, from
  the left (beside the title, at the right, when there is no meta line and they fit). A header with one short
  action (Export, New project…) passes `compact`: on phones that action stays on the title's row, above the
  meta line. The tabs come last.
- **SectionNav**: one item is current, by one rule (`sectionNavSelected`) for the links and the phone select
  alike: an exact match, then an item's `also` paths, then the item whose path is the longest prefix of the
  page's, by whole segments, leaving out the `end` items (Overview at `/admin` is current there only). The
  current link has `class="active"` and `aria-current="page"`, also when it is current through `also`.
  `current` defaults to the location's path. The select shows each count as "Feedback (3)"; `alert` makes an
  item's count the solid accent one, as in FacetList.
- **Flush panels**: a `.table-wrap` inside `Panel flush` runs edge to edge under the title row's hairline
  (the non-flush panel's wrap bleeds into its padding instead).
- **Media queries in code**: `usePhone()` (or `useMediaQuery(PHONE_QUERY)`, `(max-width: 720px)`) and
  `COLUMNS_QUERY` (`(width > 1100px)`, the exact complement of the CSS's `(max-width: 1100px)`, so a
  fractional width under zoom matches one of the two: a side column beside the content), and `useTouch()`
  (`TOUCH_QUERY`, `(hover: none)`, where the CSS raises touch targets) from the kit, never a
  literal query, so a page switches where the CSS does. This is the app's only `useMediaQuery`.
- **Disabled controls** are drawn by the tokens alone (`--fg-muted` on `--surface-2`, 5.1:1 light, 5.9 dark);
  `base.css` sets `opacity: 1` on them, which undoes the browser's own fade of a disabled select (Chromium's
  0.7 takes its text under 3:1). The lint allows that reset and no other opacity on `:disabled`.
- **Icons**: `log-out` is the account menu's Sign out.

### Toasts and confirmations

Mount `ToastProvider` once per app shell: `Layout` (B) and `SharedApp` (C). One mounted inside another
passes through to the outer one, so there is never a second stack. Then:

- `const toast = useToast(); toast("Saved")`, or `toast({ message, action: { label: "Undo", onClick },
  tone, duration })`. Say what an action did, in a few words, after it worked: "Saved", "Copied", "Token
  created", "Deleted" with Undo. `tone: "ok"` adds a check; `tone: "danger"` is a failure ("Couldn't copy")
  with its icon, announced at once (`role="alert"`). A toast stays 4 s (6 s with an action), at most three
  show (the oldest goes), and the same plain note twice is one toast. The clock stops while the pointer or the
  keyboard focus is on the toasts and runs again as soon as neither is, also when the focused toast goes (its
  Undo pressed from the keyboard, a newer toast pushing it out); focus then goes back to where it was before
  it entered the toasts. They sit bottom right; on phones they are one full-width stack inside the 16px
  gutters. Every toast is as tall as the others, with or without an action (36px, 40px on touch screens). A
  page with something fixed at the bottom of the screen lifts them with `--toast-lift` on `:root` or `body`.
- While a modal dialog is open the page behind it is inert (and hidden from screen readers), so the toasts
  move into the topmost open dialog: above its backdrop, clickable and announced. In a phone's bottom sheet
  they go to the top of the screen, off the sheet's buttons. A toast that moves this way is the same toast:
  it appears in place (a quick fade on phones), with no entry animation, and a failure is not announced again.
- `CopyButton` says "Copied" in place. When the browser refuses the clipboard it toasts the cause with the
  text in a read-only field that selects itself on focus (`copyFailed(text)`, 12 s), since most copy buttons
  copy a link that is not on the page.
- `const confirm = useConfirm(); if (await confirm({ title, body, confirmLabel, danger, typeToConfirm }))
  …`: the kit's ConfirmDialog (the consequence, Cancel, a danger primary; `typeToConfirm` for the worst
  ones: focus starts in its field, and Enter there confirms once the name matches), answered true or false;
  focus goes back to the control that asked. A second question while one is
  open answers the first with false. Outside a provider it falls back to `window.confirm`.
- Not for: errors a person must act on (a form's error goes next to its field, a failed load is an
  `ErrorBox`), anything that must stay on screen, or the outcome of a dialog's own action while the dialog
  stays open (use its footer `hint`). `CopyButton` keeps its in-place "Copied" and toasts only a failure.

### Using the kit: what each part is for

| Part | Use it for | Do | Don't |
|---|---|---|---|
| `Button` | an action | one `primary` per view (the main action); `secondary` for the rest; `ghost` in toolbars and dialog footers (Cancel); `danger` only as a confirmation's primary; `danger-ghost` for row actions (Remove, Revoke) that open a ConfirmDialog; `iconOnly` with an `aria-label` | colour a button by hand; put a destructive action outside a confirmation; disable a button without saying why nearby |
| `ButtonLink` | navigation that looks like a button (a page's "New project…") | use it when the target is a route | use it for an action that changes data |
| `Badge` | a short label | `soft` for status (tone ok, notice, danger, info), `outline` for metadata (neutral: adapter, model, role), `solid` for a count that needs action; a `glyph` with a status | use amber or violet for anything but notice (amber) and authorship (violet); give it a margin (its parent sets the gap) |
| `IdentityChip` | who or what: an author, an agent, a revision, a code slug, a key | the `author` tones are the authorship colours; `agent` takes its hue dot from the roster | use it for a status or a filter |
| `FilterChip` | one filter value that can be on or off, or an active filter with × | `active` for the selection (soft accent fill and edge), a `count`, a tag `dot`, `onRemove` with a `removeLabel` | draw a ring for selection (rings are focus); use it for mutually exclusive views (that is `Segmented`) |
| `Segmented` | two to four mutually exclusive views of the same content | short labels; keep the choice in the URL when it is shareable | use it for filters or navigation between pages |
| `Tabs` | sections of one object (Transcript, Branches, Diff) or one area | counts as numbers; link tabs (`to`) when each tab has a URL; `panelId` for button tabs | nest tabs in tabs; use them for filters |
| `SectionNav` | the sections of a settings-like area (account, site admin, project settings) | groups with labels; `end` on an overview item; `alert` on counts waiting for someone | use it for list filters (that is `FacetList`) |
| `FacetList` | a list page's left rail of filter values with counts, and saved searches | one section per dimension; `alert` on counts that need action | put more than one control per row |
| `FilterBar` | the filters above a list | the query first, up to four controls, the rest under More filters; active filters as removable chips; `count` when you know better | build a row of selects by hand; let it wrap at 1280 |
| `PageHeader`, `Crumbs` | the top of every page | crumbs from the area down (no database ids), the h1, at most two actions and an `OverflowMenu`, the meta line | put a fourth button in the header; repeat the crumbs' project in the title |
| `Panel`, `Card` | a group of content; a whole-card link | `title`, `meta` and `actions` in the header; `flush` for a table; `Card` when the whole box goes somewhere | nest panels; give a resting panel a shadow |
| `Callout` | a message about the page or a section (info, ok, notice, danger) | a `title` when it has more than a line; `lg` for a verdict | use it for a field's error (that goes under the field) |
| `EmptyState` | nothing to show yet, or not found | one line of why and one way on (`action` or `command`); `variant="page"` and `heading="h1"` when it is the whole page | a dashed box (dashed borders are for drop targets) |
| `Skeleton` | loading where the layout is known | the variant that matches what comes (`table`, `rows`, `transcript`) | spin a spinner for a whole page |
| `Field` + `Input`, `Select`, `Textarea`, `Checkbox` | every form control | a visible label, a `hint`, an `error` with the field; `size` to match a toolbar | a placeholder as the only label; a border colour of your own |
| `Dialog`, `Sheet`, `ConfirmDialog` | a task that needs the person's attention; a phone's secondary panels | a title, a body that scrolls, Cancel then the primary in the footer, a keyboard `hint`; `Sheet` for phone panels | open a dialog from a dialog; build a modal by hand (one backdrop rule, one look) |
| `Popover`, `Menu`, `OverflowMenu` | a small panel or a list of commands under a button | `menu` when the panel is a `Menu`; icons and `kbd` hints on items; `danger` items that confirm | put a form of several fields in a menu (use a Dialog) |
| `ToastProvider`, `useToast`, `useConfirm` | what an action did; asking before a destructive one | see "Toasts and confirmations" | toast an error a person must fix |
| `Avatar`, `Kbd`, `IconToggle` | a person or project; a key; a pressed state (Pin, Star) | `IconToggle` with a `label` and `pressedLabel` | colour a person's fallback avatar (it is neutral) |
| `Icon` | every glyph | `title` when the icon alone carries meaning, otherwise it is decorative | draw an SVG or use a Unicode glyph as an icon |
| `ColumnHandle` | a column beside the reading column whose width the person sets | a kind in `lib/columns.ts` with its storage key and label; the limits in the column's CSS clamp | write a limit in script; give it a ring |
| `usePeek`, `PeekLoad` | the evidence behind a link, shown without leaving the page | the card as the trigger's description; a cache in the caller for fetched content | put a link or a button in the card; peek where the evidence is already printed beside the text |

## Checks

- `web/src/lib/styles.test.ts` checks the style rules: literal colours only in `tokens.css`; no
  `--violet-*` or `--amber-*` outside it; `--author-*` only in the authorship files; font sizes only
  `--text-*`; weights 400, 500 and 600; radii `--r-*`, `0` or `50%`; spacing `--s-*`, `0`, `auto`, a 1px
  hairline, or `calc()`, `min()` and `max()` of those; the three breakpoints; no `filter: brightness`, no
  opacity on `:disabled`, one `::backdrop` rule; no `dangerouslySetInnerHTML`; inline styles only for values
  from data or a measurement and never a colour (the strings in a `style={{ }}` are scanned, and the test
  checks that scanner on examples). `INLINE_ALLOWED` lists them per file: the health bar's segments, the
  project avatar's hue and the usage bar's width, React Flow's edge labels and the flow's height, the
  virtualized transcript's height and rows, the floating Highlight button, the agents timeline's ticks, bars
  and post dots at their times, and the study's budget bar's fill. Measured values written with
  `style.setProperty`, not `style={{ }}`, are not inline styles: the sliding markers' position and size, the
  column widths `--col-panel`, `--col-reports` and `--col-notes` on `:root` (`lib/columns.ts`, `ColumnHandle`),
  a peek's `--peek-x`, `--peek-y` and `--peek-max-h`, and `--restore-h` on `:root` while `ScrollMemory` holds
  a place (`data-restoring`, `hold` then `pin`, is on `:root` only during a restore, as `data-resizing` only
  during a drag). A tag's hue
  (`--tag-<hue>-*`) is only for that tag's rules. Every rule holds in every file: a break anywhere fails the
  test, which names the file, the rule and the count. Where a rule is wrong for a real case, narrow the rule
  in the test with a comment (a hanging indent in `em`, a padding the rule's negative `text-indent` takes
  back, is one; a page box's margins in `mm` inside `@page` are another) rather than work around it in the
  CSS. It also fails when the two dark token blocks differ, when `package.json` gains a runtime dependency that
  `RUNTIME` does not name, or when any dependency is not pinned to one exact version. Paper has
  two cases of its own: `keeps the dark theme off paper` (both dark blocks under `@media screen`, the
  reduced-motion block also reading `, print`) and `keeps paper rules on paper` (one `@page` rule, every other
  rule of `print.css` under `@media print`, `.print-only` hidden on screen at every width, and `print` the
  layer before `motion`). A font face's descriptors (`@font-face`) are not checked.
- The same test checks motion ("Motion"), each rule with a self-test on examples: `duration not a --dur-* or
  --period-* token` (a literal time in `transition*` or `animation*` outside `tokens.css`; `0s`, `0ms` and a
  `calc()` of a token pass), `easing not a token` (`cubic-bezier(`, `steps(`, `ease`, `ease-in`, `ease-out`,
  `ease-in-out`; `linear` passes), `transition of a property that moves layout` (anything but `opacity`,
  `transform`, `color`, `background-color`, `border-color`, `fill` and `stroke`; `all` and the `background`
  shorthand too), `animation outside motion.css`, `@keyframes outside motion.css`, `keyframes animate more
  than transform and opacity` (`stroke-dashoffset` in `draw-check` only), `endless animation outside
  reduced-motion: no-preference`, `motion class styled outside motion.css`, `scroll-behavior: smooth` and
  `smooth scroll in script` (`behavior: "smooth"` in any `.ts` or `.tsx` but a test). It also checks that
  the reduce block zeroes every `--dur-*`, `--stagger-step` and `--travel-*` token, and the sky's budget in
  both dark blocks: every star in `--sky-stars` at most 40 %, every glow in `--sky-glow` at most 8 % and none
  in the aurora's colour, the stars only under `data-sky="open"` and only in the side margins.
- `scripts/browser_checks/{kit,shell,palette,panel,reading,contrast,motion,reports,print}.cjs` run inside
  `scripts/browser_check.cjs`, once per configuration (light and dark, 1280 and 390), with the tour's page
  list in `ctx.pages`. Every browser context they make comes from `checkContext` (`theme.cjs`): reduced motion
  on and the system's theme followed, so a screenshot of a page is the same picture each time; only
  `motion.cjs`'s parts 2 and 3 turn motion on.
  - `motion.cjs` proves the app is still: (1) under reduced motion, in every configuration and on every page of
    contrast.cjs's list, nothing runs, no animation or transition takes time and no view transition starts,
    after the load and after each step the page offers (the palette, the first menu, the side panel, a tab
    with ArrowRight, a sample star hovered and focused, a blind review answer, the other theme), while each
    step's state still changes; (2) at rest with motion on, a second after a page settles only the sky's four
    twinkles (none in light, at 390 or beside `[data-reading]`) and at most one live loop run, the layout
    shift from settle to rest is under 0.02, and the shift from the placeholder to the content is at most 0.02
    (a page left over it is in `SHIFT_ALLOWED` with its configuration, number and reason); (3) in every configuration, the movements run with their
    keyframes and tokens (an arrival once, menus, dialogs, sheets, the palette, the side panel, the tab
    marker, the drawn figure, the theme's view transition, the sample stars' stagger, a still sky beside
    reading).
  - `reports.cjs` checks spec 16's reports: the shelves, the framed report, the image view, the write-up and
    its margin, pages and the veil on them.
  - `print.cjs` checks paper (spec 16 §2.11) under the print media type on the Write-up tab, an image, a page
    and an HTML frame view, a member's and a share link's: what stays on screen is hidden, the paper is white
    in both themes, the source line comes last, external links print their address, and the Print command
    of the ⋯ menu and the palette prints once.
  - `kit.cjs` checks that the server's build does not serve `/dev/kit`, then, when a mock build is there
    (`npm run build:mock`, or `KIT_DIST`), serves it on a free loopback port and checks `/dev/kit`: no console
    error and no request to another host, unique ids, the tabs, the section nav, no sideways scroll with each
    dialog, sheet, popover and menu open, every dialog's radius, shadow and backdrop, Esc and focus return,
    bottom sheets under 720px, the filter bar's sheet, a 2px focus outline on a button, link, tab, FilterChip
    and menu item, the touch heights (buttons, chips, segments, facets and the saved searches' buttons), the
    overflow menu from the keyboard (Enter, ArrowDown, Esc, ArrowUp), the toasts (at most three; the clock
    stopped under the pointer; a failure as one `role="alert"` toast with its icon; inside an open dialog on
    top of it and, on a phone, off the sheet's buttons; back on the page when it closes, drawn in place; after
    a keyboard Undo focus back on its button and the next toast gone on time; one height with or without an
    action, full width inside the gutters on phones), `useConfirm` (Cancel answers it, focus returns), a
    type-to-confirm dialog (focus in its field, Enter confirms only once the name is typed), the section nav's
    phone select (current item, counts) and its alert count, PageHeader's actions on the title's row with the
    meta line under it (under the meta line on phones, unless the header is compact), a table in a flush
    panel edge to edge, and contrast with zero failures on the page, in every dialog and on the toasts. It
    first runs contrast.cjs's self-test of the gate's logic. It saves `kit-<config>.png`.
  - `contrast.cjs` audits text (4.5:1, 3:1 when large; text hidden with `aria-hidden` is decoration),
    including the text of form controls (a select's chosen option, the value of an input or textarea, else
    its placeholder in the `::placeholder` colour; disabled controls too), each painted as the browser does
    (every element on the way a group faded by its opacity, so a faded control fades its fill and its text
    together), field edges (3:1 against the fill and the background around; disabled fields
    are exempt) and the health, toast, status, chip and tag graphics (3:1). In every configuration it audits
    the pages of the contrast list (`PAGES`), the parts that show only after a click (`OPENED`: the switcher,
    account menu and Inbox panel, the palette, the side panel, the phones' Menu sheet, the overlay sidebar at
    1000px, the feedback, share, Reproduce, highlight and keyboard dialogs, the sample's
    "⋯" menu, Compare with…, its Details rail and, on phones, its Notes and Details sheets and the runs
    filter sheet, Settings › Agents with a disabled agent's Manage panel open, the write-up's outline fold
    opened at 390 (`writeup-outline-fold`), a checked number's and a reference chip's peek and a message
    card at 1280, and four pages with the other
    theme picked, so a rule that reads the system's theme instead of the tokens shows), and the shared sample
    signed out (with its Notes sheet on phones). A part in a dialog is read alone, since the page behind is
    inert. To add a part, give its page's label, the steps that open it and the root to read. A page or part
    that cannot be audited (it does not load or open, or the tour has no page by its label) is a problem, so
    coverage cannot shrink unseen.
  - Each failure is traced to the rules that decide it (the text's colour, an opacity on the way, the
    background behind it, a field's edge), through the cascade (layers, specificity, order) and the build's one
    `@layer` block per stylesheet, to the stylesheet and so the package that owns it: a failure is a page's
    (B or C) when one of its rules takes part, else the kit's (A). `contrast-<config>.txt` lists the failures
    by owner, each with its rules (`colour pages/run.css .seg-count = var(--fg-muted) · opacity …`),
    `contrast-<config>.json` has the same as data, and `contrast-summary.txt` folds the configurations of this
    run (named in its first line; reports of other runs in the folder are left out) into one list per owner.
    Every failure is a problem: `CONTRAST_GATE` defaults to `all` (A, B, C and a rule in a stylesheet no list
    names); a list such as `A` narrows it while you work on one area, and one owned by B and C together
    (`B+C`) is gated by either. The app has none in any configuration.
  - Without a server: `npm run build:mock`, then `node scripts/browser_checks/contrast.cjs` (`--dist DIR`,
    `--out DIR`, `--configs light-1280,…`, `--only REGEX`, `--gate A,B,C`) audits the mock app's pages of
    the same list and parts (`MOCK_PAGES`), and `node scripts/browser_checks/kit.cjs` runs the gallery
    checks; each exits 1 on a problem. `mock.cjs` serves the build for both.
  - `node scripts/browser_checks/motion.cjs` (`--dist DIR`, `--configs …`, `--only REGEX`, `--parts 1,2,3`) and
    `reading.cjs` and `reports.cjs` (`--dist`, `--out`, `--configs`) run alone on the mock build too.
  - `contrast.cjs` also checks the sky's budget in the dark configurations: the computed glows and stars
    within their alphas, no glow in aurora, and `--fg-muted` over `--bg` under the brightest glow at 4.5:1;
    `motion.css` is owned by A.
  - `node scripts/browser_checks/shell.cjs --guide` runs the guide's checks alone on the mock build (both
    guide pages, the account menu's link, the welcome callout's dismissal) in the four configurations, and
    `--shell` the shell's checks (the sidebar, rail, phone bar, menus, Home, the studies list) and `--run` the
    run page's;
    `node scripts/browser_checks/palette.cjs` and `panel.cjs` run alone on the mock build the same way.
  - On touch configurations `shell.cjs` checks 44px controls in the phone bar and the Menu sheet and 32px run page actions, and
    `reading.cjs` 32px controls in the sample header, the transcript toolbar, a note's "Show the replayed ops",
    the timeline's rows and the branch tree's zoom buttons (an inline link in a sentence is exempt).
- The server writes a few pages itself (the share link's 404, sign-in and access pages, the OAuth error page).
  `src/cosmos/page_style.py` gives them the app's dark colours (the default; they cannot read a theme picked in
  the app), the brand and the EmptyState layout,
  all inline, and each ends with its one next step as a button (`page_style.button`; `html_page(...,
  action=)` in `api/auth.py`); a page with a list is left-aligned. `tests/test_page_style.py` checks the
  colours against `tokens.css`, the action buttons and that nothing is fetched.

## Ownership

The refresh was built in three packages, and the split still says where a change belongs and which
`browser_checks` module checks it:

| Package | Owns |
|---|---|
| A: tokens, kit, checks | `styles/index.css`, `tokens.css`, `base.css`, `motion.css`, `print.css`, `ui/*.css`, `pages/dev-kit.css`; `components/ui/*` and the generic components (`Badges`, `Health`, `States`, `Forms`, `CopyButton`, `Command`, `Pager`, `DebouncedInput`, `Projects`); `pages/DevKitPage.tsx`; `lib/theme.ts`, `lib/wrap.tsx`, `lib/format.ts`, `lib/styles.test.ts`; `scripts/browser_checks/kit.cjs` and `contrast.cjs`; this file |
| B: shell, lists, run, settings, admin, account | `shell.css`, `palette.css`, `side-panel.css`; `pages/{home,projects,studies,runs,run,run-compare,interventions,search,inbox,settings,admin,account,setup,guide}.css`; `App.tsx`, `hooks.ts`, `api.ts`, `mock/*`, `Layout.tsx` and the pages of those areas; `scripts/browser_checks/shell.cjs`, `palette.cjs` and `panel.cjs` |
| C: reading | `pages/{sample,transcript,diff,branches,timeline,exposure,highlights,share,comments}.css` and `vendor/xyflow.css`; the sample page, its tabs, the transcript compare, highlights and shared pages and their components; `scripts/browser_checks/reading.cjs` |

The kit's props are a contract: they only grow. `contrast.cjs` names the owner of each failure by these lists
(`OWNED`).
