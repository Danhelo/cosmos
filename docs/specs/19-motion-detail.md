# 19 Motion and detail

The shared motion and detail system of the "night sky" redesign: the motion tokens, the one list of movements
and where each is used, reduced motion, the sky, loading and empty states, focus, selection, scrollbars,
numbers and authored type, the theme switch, the browser check that proves the app is still, and the polish
bar reviewers hold. Written 2026-11-12 against the brief (`redesign/DESIGN-BRIEF.md`, "Motion and detail"),
the eight boards, and the cosmos working tree on branch `claude/project-thread-c42a5f` (main@c574579 plus the
uncommitted phase 1: new tokens, self-hosted fonts, the starfield, dark first, `scripts/browser_checks/
theme.cjs`), and agreed with specs 14 to 18 under `redesign/RULINGS.md`. Where this spec and a board differ, the
brief wins, then this spec; a ruling wins over both. RULINGS gives this spec the motion and type tokens, the
shared keyframes and utility classes, `BrandMark`, `Satellite`, the `EmptyState` drawings, `useArrival`,
`useSlidingMarker`, `switchTheme`, `useLiveSlot` (`web/src/lib/live.ts`) and the reduced-motion check; every
other spec uses the names written here. Specs 14 to 18 each have a short "Motion and details" section; each
movement they name is one of M1 to M21 here, under the class and token names here (§10.1 lists the names
settled with them). None adds a movement.

This spec makes the app calmer than it is today: it removes five movements, slows nothing down and adds fewer
things that move than the brief allows.

## 1. Goal and what changes for the person using it

- **Goal.** A quiet, exact sky. A few movements, each of which means live, selected, arrived or done. Care
  spent on type, spacing, alignment and states before anything moves. Under `prefers-reduced-motion` nothing
  moves and every state still changes, at once.
- **What changes for the person.**
  - Pages no longer shimmer while they load; still shapes of the content stand where it will be, and the brand
    mark's star turns slowly while a route takes longer than 300 ms.
  - A page's content fades in once, 4 px, when its data first lands. Menus, dialogs and the palette rise 4 px
    in 140 ms and close at once. The side panel slides 8 px in 180 ms, in and out. Tab underlines and the
    sidebar's marker slide to the new place.
  - At rest a page is still: four stars of the sky twinkle (dark, wide screens, not on reading pages), and at
    most one thing on the page is live (a working agent's satellite, or else the selected star).
  - Every counted number has tabular figures. The focus ring is starlight. Text selection, scrollbars and empty
    places are drawn with the same care in both themes. Empty places show a small still constellation and a
    short label ("Clear sky" for an empty inbox).
  - Night and daylight cross-fade in 200 ms instead of snapping.
  - The first model's hue (`--agent-1`) is apricot instead of teal, so no model is read as live.
- **What does not change.** No API, table, migration, CLI command or `COSMOS_*` variable. No npm dependency.
  No feature is removed (§3). The server's own pages (`src/cosmos/page_style.py`) follow the new dark focus
  colour and brand mark.

## 2. What you see

### 2.1 Rules every movement obeys

1. **Meaning.** A movement says live, selected, arrived or done. Nothing moves to decorate, loops for
   attention, or moves over or beside text someone is reading.
2. **Properties.** Only `transform` and `opacity` animate. Two exceptions, both named: the drawn check
   (`stroke-dashoffset`, M15) and a control's hover and press colours (`background-color`, `border-color`,
   `color`, `fill`, `stroke`; M20), which ease but do not move (D16). No height, width, top, left, margin,
   padding, box-shadow, filter or background-position animates. No layout shift.
3. **Durations and easing** come from tokens (§2.2.1): 120 to 200 ms for controls and overlays, 300 ms for the
   one drawn figure, 600 ms for the one fading ring; loops are slow (1.2 s for a busy control, 2.4 s and
   longer for everything else). One easing for everything that arrives or responds (`--ease`), one for
   symmetric fades and twinkles (`--ease-in-out`), `linear` for rotation. No bounce, overshoot or spring.
4. **Travel** is 4 px (arrivals, overlays, rows) or 8 px (side panel, sheets). Nothing travels further.
5. **Numbers are facts.** They never count up, tick or roll. A count that changes because live data arrived
   swaps its digits at once, with no roll and no flash. Text never types itself out; an agent's answer
   appears whole (spec 15).
6. **At rest a page is still**, apart from the sky's twinkle (M1) and at most one live indicator: a working
   agent's satellite (M12) or, when no satellite holds the slot, the selected star (M6).
7. **Glow is rare**: the brand star, the selected star and the current claim's mark in blind review (it is the
   selected star of that page). Never on cards, buttons, text, status dots, unselected sample stars, sky stars
   or satellites. The focus ring is bright, not blurred (D5).
8. **Reduced motion.** Under `prefers-reduced-motion: reduce` every duration and travel token is `0ms` / `0px`,
   loops are not declared at all and view transitions are skipped. State changes at once and stays legible: a
   working agent shows a still satellite at twelve o'clock, the selected star keeps its glow, the brand mark's
   star stays centred.
9. **Daylight** has the same motion without the sky (no M1) and without blurred glows (§2.6).
10. **No** sound, confetti, sparkles, shooting stars, parallax, cursor effects, gradient text, count-up, typing
    effects, shimmer, pulsing badges, smooth scrolling or attention loops.

### 2.2 The motion system

#### 2.2.1 Tokens (`tokens.css`, the "motion" block in `:root`, the same in both themes)

| Token | Value | For |
| --- | --- | --- |
| `--dur-120` | `120ms` | control responses: hover and press colours, chevrons, row actions, star hover, dimming, fade-outs (`.leave`) |
| `--dur-140` | `140ms` | overlays in: palette, menus, popovers, dialogs, toasts, the floating Highlight button; a trace step arriving; quick fades in (`.arrive-fade`) |
| `--dur-180` | `180ms` | the side panel in and out; sheets in; the sliding markers (tabs, sidebar); the brand star's return to centre |
| `--dur-200` | `200ms` | content arrival (`.arrive`); the theme cross-fade; the drawn check |
| `--dur-300` | `300ms` | a figure drawn from the logs (bars rise from the baseline) |
| `--dur-600` | `600ms` | the satellite's ring brightening once as an answer lands; the brand star's shortest loading turn |
| `--stagger-step` | `20ms` | the sample stars' delay buckets (8 buckets, 0 to 140 ms) |
| `--period-busy` | `1.2s` | one turn of the busy ring (M21) |
| `--period-load` | `2.4s` | one turn of the brand star while a route loads |
| `--period-orbit` | `6s` | one turn of a working agent's satellite |
| `--period-twinkle` | `3.2s` | the selected star's halo twinkle |
| `--period-sky` | `9s` | the sky's base twinkle; the four stars run at 0.8, 1, 1.2 and 1.45 of it |
| `--ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | everything that arrives or responds (kept from today, `tokens.css:70`) |
| `--ease-in-out` | `cubic-bezier(0.45, 0, 0.55, 1)` | twinkles, cross-fades, the theme switch |
| `--travel-4` | `4px` | arrivals, overlays, trace rows |
| `--travel-8` | `8px` | side panel and sheets |

- `--dur` (`140ms`, `tokens.css:69`) is removed; its eight users (§3) move to the numbered token their row
  names. A sibling spec that wrote `--dur` means `--dur-140` for an overlay and `--dur-120` for a control.
- The reduced-motion block (`tokens.css:86-90`, today `--dur: 0ms` only) becomes: every `--dur-*` and
  `--stagger-step` is `0ms`, every `--travel-*` is `0px`. Periods are not zeroed: the loops that use them are
  never declared under reduce (§2.2.3).
- Naming follows the scale tokens (`--s-8`, `--r-6`, `--text-14`): a value-named duration scale, role-named
  periods and easings. `styles.test.ts` checks that every `--dur-*`, `--stagger-step` and `--travel-*` token
  is zeroed in the reduce block (§6.2).

#### 2.2.2 Detail tokens (per theme; dark values written twice as `tokens.css` requires)

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `--focus` | `#3d5ae0` (unchanged) | `#c7d6ff` (was `#9db1ff`) | the 2px focus ring: starlight on the night sky (13.6:1 on `--bg`, 12.5:1 on `--surface`) |
| `--selection` | `#cfd9ff` | `#2b3966` | `::selection` background; text keeps `--fg` (13:1 light, 9.7:1 dark) |
| `--skeleton` | `#e3e7f0` | `#161e38` | still placeholders: one step above `--surface-2` in both themes, so they read on `--bg`, `--surface` and `--surface-2` |
| `--glow-brand` | `none` | `drop-shadow(0 0 2.5px rgb(199 214 255 / 90%))` | the brand star (a `filter` value) |
| `--glow-star` | `0 0 0 3px rgb(20 28 64 / 16%)` | `0 0 10px 0 rgb(199 214 255 / 70%)` | the selected star's halo and the current claim's mark (a `box-shadow` value) |
| `--sky-star` | `transparent` | `rgb(236 239 250)` | the four twinkling stars (their opacity animates) |
| `--satellite-path` | `rgb(11 127 120 / 40%)` | `rgb(111 231 221 / 40%)` | a working agent's ring (aurora at 40 %) |
| `--satellite-rest` | `rgb(20 28 64 / 25%)` | `rgb(164 184 255 / 30%)` | an idle satellite's still ring (a ready agent, a turn that is not working) |
| `--brand-ring` | `var(--fg)` (unchanged) | `#c7d6ff` (was `var(--fg)`) | the brand mark's ring, starlight in dark as on every board |
| `--brand-dot` | `var(--accent)` (unchanged) | `#ffffff` (was `var(--accent)`) | the brand star |
| `--agent-1` | `#b4460c` (was `#0f766e`) | `#ff9b57` (was `#3fd9c6`) | the first model's hue (the parity pass of RULINGS) |

`--agent-1` was teal in both themes, next to `--aurora` (`#0b7f78` light, `#6fe7dd` dark), the colour that means
live. Apricot (hue 21 light, 24 dark) is the widest gap on the wheel the app leaves free: green is status ok,
violet the auditor, amber notice and "as", coral danger, and the other five models hold blue, pink, cyan, lime
and slate. Contrast: dark `#ff9b57` is 7.9:1 or more on `--bg`, `--surface`, `--surface-2` and `--surface-raised`;
light `#b4460c` is 4.8:1 or more on white, `--bg` and `--surface-2`. Spec 18's `--agent-1-soft` follows it
through `color-mix`. `--agent-2` to `--agent-6` do not change.

Type scale additions (both themes): `--text-32` / `--lh-32` `32px` / `38px` and `--text-40` / `--lh-40`
`40px` / `44px`, for authored serif display only (§2.9); `--lh-prose` `26px` and `--lh-prose-14` `22px` for
authored body text.

#### 2.2.3 `motion.css`: every animation in one file, in its own last layer

`web/src/styles/motion.css` (new) holds every `@keyframes` and every `animation` declaration in the app (two
lint rules, §6.2), so a reviewer reads all motion in one place. `index.css` declares a sixth cascade layer
after the others, `@layer tokens, base, ui, shell, pages, motion;`, imports `motion.css` last, and the file
wraps its rules in `@layer motion { … }`. Because the motion layer comes last, no page, shell or kit rule can
silently remove a glow, a twinkle or an arrival: a later layer wins whatever the specificity. The rule that
goes with it: page, shell and kit CSS do not set `animation`, `box-shadow`, `opacity` or `transform` on the
classes this file owns (`.arrive*`, `.leave`, `.star-selected`, `.satellite*`, `.sky*`, `.check-draw`,
`.rise-from-baseline`, `.brand-dot`); they put those classes on their elements and leave the rest to this
file. Transitions (M9, M20) stay in the file of what they style, under the token lint. Loops sit only inside
`@media (prefers-reduced-motion: no-preference) { … }`.

| Keyframes | Frames | Used by |
| --- | --- | --- |
| `rise-in` | from `opacity: 0; transform: translateY(var(--travel-4))` | M2, M10, M14, M16 results |
| `fade-in` | from `opacity: 0` | backdrop, toast moved, M15 reopen, M16 fill and next claim |
| `fade-out` | to `opacity: 0` | M13 satellite dot, M15 body, M16 old claim |
| `slide-in-end` / `slide-out-end` | from / to `opacity: 0; transform: translateX(var(--travel-8))` | M11 side panel |
| `slide-in-start` | from `opacity: 0; transform: translateX(calc(var(--travel-8) * -1))` | M11 the overlay sidebar (721 to 1100 px) |
| `sheet-in` | from `opacity: 0; transform: translateY(var(--travel-8))` | M11 sheets and dialogs under 720 px |
| `rise-from-baseline` | from `transform: scaleY(0)` (the class sets `transform-box: fill-box; transform-origin: bottom`) | M17 |
| `draw-check` | from `stroke-dashoffset: 1` (the path has `pathLength="1"` and `stroke-dasharray: 1`) | M15 |
| `twinkle` | `0%, 100% { opacity: var(--twinkle-low) } 50% { opacity: var(--twinkle-high) }` | M1 (`.15`/`.6`), M6 halo (`.55`/`1`) |
| `orbit` | to `transform: rotate(360deg)` | M12, M21 |
| `brand-orbit` | from `rotate(0deg) translateY(-3px)` to `rotate(360deg) translateY(-3px)` (in the mark's 16-unit box, `transform-box: view-box; transform-origin: 8px 8px`) | M7 |
| `ring-land` | from `opacity: 1` to `opacity: 0` | M13 |

Utility classes (each spec puts them on its own markup):

| Class | Rule |
| --- | --- |
| `.arrive` | `animation: rise-in var(--dur-200) var(--ease) backwards` (M2, M16 results) |
| `.arrive-row` | `animation: rise-in var(--dur-140) var(--ease) backwards` (M14) |
| `.arrive-fade` | `animation: fade-in var(--dur-140) var(--ease) backwards` (M15 reopen, M16 fill and next claim) |
| `.leave` | `animation: fade-out var(--dur-120) var(--ease) forwards`; the owner removes the element on `animationend`, or at once when `getAnimations()` is empty (as under reduce) |
| `.arrive-star` with `.arrive-d0` … `.arrive-d7` | `animation: fade-in var(--dur-140) var(--ease) backwards; animation-delay: calc(N * var(--stagger-step))` |
| `.star-selected` | (the star's own CSS gives it `position: relative` or `absolute`; this file sets no position) `::after { content: ""; position: absolute; inset: 0; border-radius: 50%; box-shadow: var(--glow-star); pointer-events: none }`; inside no-preference, `.star-selected[data-live="on"]::after` adds `animation: twinkle var(--period-twinkle) var(--ease-in-out) infinite` with `--twinkle-low: .55; --twinkle-high: 1`. `data-live` goes on the same element as `.star-selected`. The star's own opacity is never animated here (M4, M5 own it), and no other file sets `box-shadow` on it (the lint of §6.2) |
| `.sky`, `.sky-star`, `.sky-star-1` … `-4` | §2.3 |
| `.brand-mark[data-loading] .brand-dot` | §2.4 |
| `.satellite` and its parts | §2.2.6 |
| `.check-draw` | `stroke-dasharray: 1; animation: draw-check var(--dur-200) var(--ease) backwards` |
| `.rise-from-baseline` | `transform-box: fill-box; transform-origin: bottom` (on the SVG group that holds a figure's bars and interval lines, whose box ends at the baseline) |
| `.rise-from-baseline.is-drawing` | `animation: rise-from-baseline var(--dur-300) var(--ease) backwards` |
| `::view-transition-old(root)`, `::view-transition-new(root)` | `animation-duration: var(--dur-200); animation-timing-function: var(--ease-in-out)` (the browser's own cross-fade) |
| `:root[data-theme-switching] *` | `transition: none` (§2.10) |

Component targets in the same file (the element's owner names the class; the animation lives here):

| Selector | Animation | Id |
| --- | --- | --- |
| `.popover-panel`, `.peek` (the evidence peek), `.bell-menu` (14), `dialog.palette[open]` over 720 px (14) | `rise-in var(--dur-140) var(--ease) backwards` | M10 |
| `.dialog[open]` over 720 px | `rise-in var(--dur-140) var(--ease) backwards` | M10 |
| `.dialog[open]` at 720 px and under, `.dialog.sheet[open]`, `dialog.palette[open]` at 720 px and under | `sheet-in var(--dur-180) var(--ease) backwards` | M11 |
| `.app-nav-overlay` (14) | `slide-in-start var(--dur-180) var(--ease) backwards`; it closes at once | M11 |
| `dialog[open]::backdrop` | `fade-in var(--dur-140) var(--ease) backwards` | M10 |
| `.toast-enter` / `.toast-moved` | `rise-in` / `fade-in`, `var(--dur-140) var(--ease) backwards` | M10 |
| `.hl-float` | `rise-in var(--dur-140) var(--ease) backwards` | M10 |
| `.side-panel` (14) / `.side-panel[data-closing]` | `slide-in-end var(--dur-180) var(--ease) backwards` / `slide-out-end var(--dur-180) var(--ease) forwards` | M11 |
| `.spinner` | inside no-preference: `orbit var(--period-busy) linear infinite` | M21 |

`backwards` fill everywhere except `.leave` and the panel's exit, whose elements are removed at the end: at
rest no element keeps a transform or a reduced opacity from a finished animation, so text is never left on a
compositor layer with a sub-pixel offset.

#### 2.2.4 The one live slot (`web/src/lib/live.ts`, new)

At rest at most one live indicator moves. `live.ts` exports a pure store and a thin hook:

- `createLiveSlots()` returns `{ register(kind: "satellite" | "star"): number; setActive(id, active: boolean):
  void; unregister(id): void; holder(): number | null; subscribe(listener): () => void }`. Rules: any active
  satellite outranks any active star; among equals the first registered holds it; when the holder goes or
  becomes inactive the next one takes the slot before listeners are told. `liveSlots` is the app's instance.
- `useLiveSlot(kind, active): boolean` registers on mount, updates `active`, unregisters on unmount, and reads
  `holder() === id` with `useSyncExternalStore`.

The holder renders `data-live="on"`; every other instance renders still (a satellite at twelve o'clock, a
selected star with its glow and no twinkle). The sky (M1) is not in the slot.

**Live runs** (planned, brief "Live runs"; spec 18 reserves the states). A sample star or run status mark that
has not started is a still dim outline; one that is running is drawn still in `--aurora`; neither twinkles or
orbits, and neither enters the slot. A count that rises with live data swaps its digits at once ("12 of 18
samples"). Marks that later features add after a status (a "steered · n") are still too. If a live-run
indicator that moves is ever proposed, it registers as `"satellite"` rank and so shares the one slot.

#### 2.2.5 The movements (the whole list)

Ids are what page specs cite. "Spec" is where the element is built; "kit" means this spec builds it.

| Id | Movement | Trigger | Element | What happens | Timing | Spec | Reduced motion |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | Sky twinkle | an open layout (`data-sky="open"` on the root, RULINGS fourth round), dark theme, viewport over 1100 px, no `[data-reading]` in the page | `.sky-star` (4) | opacity `.15` ↔ `.6`, out of phase | `--period-sky` × 0.8, 1, 1.2, 1.45; `--ease-in-out`; infinite; negative delays as fractions of the period (§2.3) | 19 (mounted once for every shell; shown only in open layouts) | still at `.35` |
| M2 | Content arrival | the element that holds a page's content first renders with its data (`useArrival`, §2.4) | that element, `.arrive` | fades in from 4 px below, once per page view and object; never on re-render, refetch, polling or a tab switch inside the page | `--dur-200`, `--ease` | kit hook; every page of 14 to 18 applies it | none |
| M3 | Sample stars come out | the run's constellation renders with data for the first time on this page view, unless the reader is coming back from one of its samples (spec 18's `cosmos:last-sample:<run slug>` is set in this tab) | each sample star, `.arrive-star.arrive-dN`, N = `floor(i × 8 / n)` | opacity 0 → 1; no scale | each `--dur-140`; delay N × `--stagger-step`; whole stagger ≤ 280 ms for any n | 18 (run page only) | all at once |
| M4 | Star hover | pointer over or keyboard focus on a star or dot | the star; its facts | a star resting at `.85` goes to `1`; no scale, no ring, no glow; its facts show where the page keeps them, in a line that holds its height (the run grid's readout, `.grid-legend`; blind review's `.evidence-facts`); no tooltip. Marks that rest at full opacity (17's evidence dots) change only the facts line | `--dur-120`, `--ease` (a transition on `opacity`) | 18 (run grid, Home and runs-list star strips); 17 (evidence dots) | instant |
| M5 | Group dim | pointer over or focus on a scenario row label or condition column head | the other stars | the group's stars keep their strength, all others go to opacity `.3`; nothing is drawn, nothing moves | `--dur-120` (a transition on `opacity`) | 18 | instant |
| M6 | Selected star | a sample star is selected (the sample you came from, or the grid's keyboard selection) | `.star-selected` on the star's mark, with `data-live` on the same element | static halo `--glow-star`; the halo (not the star) twinkles `.55` ↔ `1` only while it holds the live slot | `--period-twinkle`, `--ease-in-out` | 18; 17 uses the static halo on the current claim's mark | halo, no twinkle |
| M7 | Route loading | a route load lasts over 300 ms (§2.4) | the brand mark's star | orbits the centre at 3 units; when the load ends it glides back to centre | turn `--period-load`, `linear`; on for at least `--dur-600` once started; return `--dur-180`, `--ease` | 19 (`BrandMark`), placed by 14 | star stays centred |
| M8 | Placeholders | a load shows nothing for 200 ms | the kit's `Skeleton` | still, dim shapes of the content to come; content replaces them, then arrives (M2) | appear after 200 ms; no fade | kit; every page | same |
| M9 | Navigation markers | the active tab or sidebar item changes | `.tabs-marker` (kit Tabs), `.nav-marker` (14's sidebar) | slides to the new item: `translateX` and `scaleX` (tabs), `translateY` and `scaleY` (sidebar); the first placement does not slide | `--dur-180`, `--ease` (a transition on `transform`) | kit; 14 | jumps |
| M10 | Overlays in | the palette, a menu (the account menu and the bell panel too, which open upward in the sidebar), the project switcher, a popover, an evidence peek (`.peek`, spec 16 §2.3), a dialog over 720 px, a toast or the floating Highlight button opens | §2.2.3 component targets; `dialog::backdrop` | rise 4 px and fade in; the backdrop fades in; closing is instant | `--dur-140`, `--ease` | kit; 14 (palette, account menu, switcher, bell panel) | instant |
| M11 | Side panel and sheets | the side panel (⌘J) opens or closes; a sheet, the palette or any dialog under 720 px opens; the overlay sidebar opens (721 to 1100 px) | `.side-panel` (14), `.dialog.sheet`, `.dialog[open]` and `dialog.palette[open]` under 720 px, `.app-nav-overlay` (14) | the panel comes in 8 px from the right with a fade, and leaves the same way (`data-closing`); a sheet comes in 8 px from below; the overlay sidebar comes in 8 px from the left. Sheets and the overlay sidebar close at once, like every modal surface (D4). Full width on/off: instant | `--dur-180`, `--ease` | 14 (panel frame, overlay sidebar, Menu and panel sheets); kit (sheets) | instant |
| M12 | Satellite | a project agent is working and its satellite holds the live slot | `.satellite[data-state="working"][data-live="on"] .satellite-orbit` | the ring's dot turns once per period | `--period-orbit`, `linear` | kit primitive (§2.2.6); used by 15 (thread turns, Agents block, agent cards, agent page) and 14 (Home's panel) | still dot at twelve o'clock |
| M13 | Answer lands | a `Satellite` rendered `working` receives `done` (spec 15: the mention the turn was waiting on is answered) | `.satellite[data-state="landing"]` | the dot stops where it is and fades; the ring brightens to full aurora at once and fades to nothing, once; then the avatar stands alone | dot `--dur-120`; ring `--dur-600`, `--ease` | kit; 15 (thread turns only) | no ring at once |
| M14 | Trace step arrives | a step event is rendered live (not on first load of a finished answer) | the new row, `.arrive-row` | rises 4 px and fades in; older rows do not move except to make room below | `--dur-140`, `--ease` | 15 | instant |
| M15 | Thread folds / unfolds | Resolve / Reopen | the thread | Resolve: the body fades out (`.leave`), then the thread is one line at once (no height animation) and its check draws (`.check-draw`). Reopen: the body replaces the line at once and fades in (`.arrive-fade`) | out `--dur-120`; check `--dur-200`; in `--dur-140` | 15 | swaps at once, check drawn |
| M16 | Blind review answer | an answer is given or the claim is set aside (click or keys 1, 2, 3, e) | the progress mark; the claim area; the results | the answered mark's fill fades in (`.arrive-fade`); the old claim fades out (`.leave`) and the next fades in in place, no travel (`.arrive-fade`); after the last answer the results arrive (`.arrive`) | fill `--dur-140`; out `--dur-120`, in `--dur-140`; results `--dur-200` | 17 | instant |
| M17 | Figure drawn from the logs | the figure is at least half in view for the first time on this page view (an `IntersectionObserver` at threshold 0.5 adds `.is-drawing` once) | the group of its bars and interval lines, `.rise-from-baseline` | the marks rise together from the baseline, once; axes, gridlines and every text (the `k/n` labels, tick labels, captions) are drawn still from the start, outside the group. Switching between the two drawings, or back, is instant and does not draw again | `--dur-300`, `--ease` | 16 | drawn |
| M18 | Theme | Theme is changed in the account menu, the palette or a shell's theme control | the whole page | a view transition cross-fades the two themes; without one, the switch is instant | `--dur-200`, `--ease-in-out` | 19 (`switchTheme`); called by 14 and the focused and shared shells | instant |
| M19 | Copied | a copy control succeeds | the control | its label becomes "Copied" with a check for 1500 ms (today's timer, `CopyButton.tsx:64`); the button keeps its width; nothing moves | none | kit | same |
| M20 | Control response | hover, press, open | buttons, chips, cards, nav items, segmented thumb; chevrons and disclosure icons; row actions; a column handle's line (`.column-handle::after`) | colours ease; chevrons turn (`rotate`); row actions fade in on hover or focus; a column handle's line takes its colour after `--dur-200` on hover and at once on focus and drag | `--dur-120`, `--ease` | kit | instant |
| M21 | Busy | an action is running: a `Button` in its loading state, or a status line of a running action (the feedback screenshot, `Feedback.tsx:328`) | `.spinner` | a quarter ring turns | `orbit`, `--period-busy`, `linear` | kit | still quarter ring |

M20 and M21 exist today and are kept because each says something (the control answers you; this action is
still running). Neither runs at rest. Nothing else moves in cosmos, in CSS or in script: no `scrollIntoView`
or `scrollTo` is smooth (§6.2).

#### 2.2.6 The satellite (`components/ui/Satellite.tsx`, new)

`<Satellite state="working" | "idle" | "away" | "done" avatarSize={20 | 28 | 40}>{avatar}</Satellite>` wraps
an avatar. The box is the avatar plus 12 px (32, 40 or 52 px), the avatar centred in it. The sizes follow RULINGS: 20
beside a line of text (spec 15's thread turns, and the agent's avatar in the last line of spec 18's run-aside
thread card), 28 in a list row (the Agents block on Home's panel, spec 14), 40 on a card or page (spec 15's
agent cards and agent page). `avatarSize` is required. Markup:

```html
<span class="satellite" data-state="working" data-live="on" aria-hidden="true">  <!-- the ring box -->
  <span class="satellite-ring"></span>                 <!-- 1 px circle, inset 0 -->
  <span class="satellite-flare"></span>                <!-- M13's bright ring, opacity 0 at rest -->
  <span class="satellite-orbit"><i class="satellite-dot"></i></span>
  …avatar…
</span>
```

| State | Ring (`.satellite-ring`, 1 px, `border-radius: 50%`) | Dot (`.satellite-dot`, 5 px, centred on the ring at twelve o'clock) | Moves |
| --- | --- | --- | --- |
| `working` | solid `--satellite-path` | `--aurora` | `.satellite-orbit` turns (M12) while `data-live="on"`; otherwise still at twelve |
| `idle` | solid `--satellite-rest` | `--fg-2`, still at twelve | none |
| `away` | dashed 1 px `--border-strong` | none | none |
| `done` | none: the avatar stands alone | none | none |
| `landing` (transient, `--dur-600`; not a prop) | `.satellite-flare`: solid `--aurora` at full strength, `ring-land` over `--dur-600`; the path ring is gone | the orbit's animation is paused where it is (`animation-play-state: paused`) and the dot fades out (`fade-out`, `--dur-120`) | M13 once |

- `landing` is entered by `Satellite` itself, only when it rendered `working` and then receives `done`. After
  `--dur-600` (read from the computed token, so at once under reduce) it is `done`. A satellite mounted
  already `done`, or one that reaches `done` from `idle` or `away`, shows `done` at once. The rule is a pure
  function exported for `kit.test.ts`: `satellitePhase(prev: SatelliteState | undefined, next:
  SatelliteState): SatelliteState | "landing"`.
- Every other change of state is at once, with no M13: a mention that ends `stopped`, `failed`, `expired` or
  `acked` goes from `working` to `idle` in one frame.
- `working` registers `useLiveSlot("satellite", true)`; every other state is inactive in the slot.
- The ring, dot and flare carry no meaning on their own: the state is in the text beside them (spec 15's
  status words), so they are decorative (`aria-hidden`) and not audited as status graphics. No glow in either
  theme.
- Mapping. In a thread turn (spec 15 §2.6), by mention status: `delivered` and `working` → `working`;
  `answered` → `done`; `pending`, `stopped`, `failed`, `expired`, `acked` → `idle`. Wherever an agent itself is
  shown (the Agents block, the agent cards, the agent page), by its activity: `working` → `working`; `ready` →
  `idle`; `away`, `needs_key`, `off` → `away`. Only a turn reaches `done`, so only a turn lands (M13). Spec 15
  writes these two mappings once, as `turnSatellite(status)` and `satelliteState(activity)` in
  `web/src/lib/agents.ts`; every caller (15's turns, cards and agent page, 14's Agents block, 18's thread card)
  uses them.

### 2.3 The sky

**As built in phase 1.** `base.css:85-95` paints `--sky-image` on `body::before`, a fixed layer at
`z-index: -1` behind the page; `tokens.css:376-389` and `:519-532` (dark only; `--sky-image: none` in light,
`tokens.css:246`) hold twelve stars (1 to 1.4 px, 30 to 45 % alpha) and two glows (aurora teal at 7 % top
right, periwinkle at 6 % bottom left). `body` keeps a solid `--bg`, and no element that holds text gets an
image (the comment at `base.css:85-87`). Nothing twinkles yet.

**Keep.** The fixed layer, the twelve positions and the bottom-left glow. It is painted once, composited, and
costs nothing per frame.

**Stars only in open layouts (RULINGS, fourth round).** Decorative stars never sit behind text or data. The
token splits into `--sky-glow` (the two glows) and `--sky-stars` (the twelve stars); light keeps `none` for
both. `body::before` paints `--sky-glow` on every page. The still stars paint on `body::after` (a second fixed
layer at `z-index: -1`) only under `:root[data-sky="open"]`, and so does `.sky`. `useOpenSky()`
(`web/src/lib/sky.ts`, counted) sets `data-sky="open"` while it is mounted; the focused and review shells
(a page not found there included), `/setup` and a project's first run call it. Every page of the app shell,
share links and its not-found pages included, shows the two glows only.

**Change, in both dark blocks.**
- The three stars at 45 % (`6% 38%`, `66% 33%`, `95% 24%`) go to 40 %, so no still star is brighter than a
  twinkling one at rest.
- The stars keep to the side margins (RULINGS, fourth round): every one of the twelve sits at x at most 16 % or
  at least 84 % and below the top 8 %, spread unevenly down both sides (no two on one side within 6 % of each
  other in height, the twinkling four included). As placed they keep to 10 % and 90 %, so blind review's
  856 px of content clears them at 1100 px too. Left: `6% 38%`, `9% 71%`, `2% 54%`, `4% 90%`, `8% 12%`, `5% 29%`;
  right: `92% 84%`, `96% 33%`, `91% 58%`, `98% 46%`, `94% 76%`, `95% 24%`, each keeping its size and alpha.
  `66% 33%` is now `96% 33%`. `styles.test.ts` checks the bound.
- The top-right glow becomes starlight: `radial-gradient(ellipse 55% 45% at 92% 4%, rgb(199 214 255 / 6%),
  transparent 70%)`. Aurora teal means live (the brief reserves it for project agents and anything live); a
  permanent teal cloud beside a teal satellite would blur that. The boards' teal glow is overruled.

**Add the twinkle (M1).** A new component `Sky` (`web/src/components/Sky.tsx`), rendered once inside each
`BrowserRouter` in `main.tsx` (both branches); it shows only in an open layout:

```html
<div class="sky" aria-hidden="true">
  <i class="sky-star sky-star-1"></i><i class="sky-star sky-star-2"></i>
  <i class="sky-star sky-star-3"></i><i class="sky-star sky-star-4"></i>
</div>
```

- `.sky`: `position: fixed; inset: 0; z-index: -1; pointer-events: none; contain: strict; display: none`;
  under `:root[data-sky="open"]`, `display: var(--show-dark)` (none in daylight, from the existing token).
- `.sky-star`: `position: absolute; width: 2px; height: 2px; border-radius: 50%; background: var(--sky-star);
  opacity: .35`. No glow.
- Positions (in the side margins, RULINGS fourth round): 1 at `left: 91%; top: 10%`, 2 at `97%` / `65%`,
  3 at `3%` / `63%`, 4 at `8%` / `81%`.
- Inside no-preference only, star N: `animation: twinkle calc(var(--period-sky) * K) var(--ease-in-out)
  calc(var(--period-sky) * P) infinite` with `--twinkle-low: .15; --twinkle-high: .6`, where K = 0.8, 1, 1.2,
  1.45 and P = −0.12, −0.48, −0.88, −0.29 (negative delays: out of phase from the first frame, no
  synchronised start). No literal time appears, so the token lint holds.
- `@media (max-width: 1100px) { :root[data-sky="open"] .sky { display: none } }`, and the same for
  `:root[data-sky="open"] body::after` in `base.css`: at 1100px and below a centred column (blind review's
  covers more than 80% of the width) reaches the margins, so a star would land beside text; only the two glows
  are painted (RULINGS fourth round).
- `:root:has([data-reading]) .sky-star { animation: none }`: while any element on the page carries
  `data-reading`, the sky is still. Who sets it:
  - spec 14's shell, on its root element `div.app`, whenever `isReadingPage(pathname)` is true (`/samples/:id`,
    `/compare`, and spec 16's `/runs/:slug/reports/*` and `/pages/:id`: the pages that start as the rail), so
    one rule decides both the rail and the still sky;
  - spec 16 on the write-up's article (`.writeup`, also when spec 17's Write-up tab renders it) and on the
    image view's main column;
  - spec 17 on the run frame's transcript (`.review-frame`), on blind review's `main.review` and on the study
    page's Write-up tab panel;
  - spec 18 on the sample page's Transcript and Diff tab panels and on the blind transcript.
  These overlap on purpose: a surface that can be shown inside another page carries its own mark.

**Cost.** Two fixed layers, no image file, no canvas, no script per frame. The twinkle animates the opacity of
four 2 px elements (compositor only). Under reduce, zero animations.

**Contrast over the sky.** `contrast.cjs` reads the background behind text by walking the text's ancestors and
gives up when one has a background image (`contrast.cjs:432-447`). The sky is `body::before`, `body::after`
and `.sky`, none an ancestor of any text, so text is audited against the solid `--bg`. That is right only while the sky
stays within a budget, which `styles.test.ts` and a `contrast.cjs` self-test enforce (§6.2, §6.3): every star
in `--sky-stars` at most 40 % alpha, every glow at most 8 %, no glow in the aurora hue, and `--fg-muted` on
`--bg` with the brightest glow composited at its alpha at least 4.5:1 (6.2:1 under the new starlight glow,
6.8:1 on bare `--bg`). The rule that makes the budget sufficient: text sits either on an opaque surface or
directly on `--bg`; no translucent surface holds text (the boards' `rgba(10,14,28,.7)` sidebar becomes opaque
`--surface`, as spec 14 builds it).

### 2.4 Loading and arrival: the brand mark, placeholders, `useArrival`

**The brand mark** (`web/src/components/BrandMark.tsx`, new; spec 14 places it in the sidebar (22 px), the
rail, the focused chrome, `SharedApp.tsx`, and the phone bar (18 px)). Today it is an 18 px SVG in `Brand()` (`Layout.tsx:24-39`):
ring `r 5.5`, dot `r 1.8`. The boards draw a 22 px ring filling the box with a 5 px star. New geometry,
`viewBox="0 0 16 16"` drawn at `size` (default 22, 18 where 14 asks): ring `r 7.45`, stroke `1.1` (1.5 px at
22 px), class `.brand-ring`, stroke `--brand-ring`; dot `r 1.8` (2.5 px), class `.brand-dot`, fill
`--brand-dot`, `filter: var(--glow-brand)` (dark only). The SVG has class `.brand-mark` and is `aria-hidden`;
the link around it keeps its name ("cosmos home"). Prop `loading?: boolean` forces the loading turn (the dev
kit's toggle); without it the mark follows the route-load store.

**Route load** (`web/src/lib/loading.ts`, new). A pure store with an injected clock, so it is tested without a
DOM:

- `createRouteLoads({ now, setTimer, clearTimer, nextFrame })` returns `{ navigate(path: string): void;
  begin(): () => void; loading(): boolean; subscribe(listener): () => void }`. `routeLoads` is the app's
  instance (`performance.now`, `setTimeout`, `requestAnimationFrame`).
- `navigate(path)`: when `path` differs from the last one it opens a new route window (a sequence number).
- `begin()`: a load that starts while the window is open counts toward the route load; the returned function
  ends it. The window closes the first time the count is zero at the end of a frame after the navigation, so
  a gate's placeholder that hands over to the page's placeholder in the same commit stays one load, and a
  section that starts loading after the route has settled does not count.
- `loading()`: true once a counted load has run for 300 ms; it stays true for at least 600 ms from then, and
  turns false when the count is zero (or the window closed) and the 600 ms have passed.
- **One place records navigation:** `RouteMark` (`components/RouteMark.tsx`, new, renders nothing), rendered
  first inside each `BrowserRouter` in `main.tsx`, calls `routeLoads.navigate(location.pathname)` in a
  `useLayoutEffect` keyed on `location.pathname` (search and hash changes are not navigations). Layout effects
  run before any passive effect of the same commit, so the navigation is recorded before any placeholder
  registers, wherever the brand mark sits in the tree.
- **One place registers loads:** the kit's `Skeleton` calls `routeLoads.begin()` in its mount effect and ends
  it on unmount. `Loading` and `Async` render `Skeleton` and do not register themselves, so every placeholder
  counts once, including the 15 files that render `<Skeleton>` or `<Loading>` directly and the Suspense
  fallback (`App.tsx:167`).
- **The mark.** `BrandMark` reads `loading()` with `useSyncExternalStore` and drives the attribute itself, not
  through JSX, so React never removes it under the animation. On true: `svg.setAttribute("data-loading", "")`;
  under no-preference `.brand-mark[data-loading] .brand-dot { animation: brand-orbit var(--period-load) linear
  infinite }`. On false, in this order and in one task: read `getComputedStyle(dot).transform` while
  `data-loading` is still set; remove the attribute; start `dot.animate([{ transform: <read value> },
  { transform: "none" }], { duration, easing })` with `--dur-180` and `--ease` read from the computed tokens.
  The star glides home instead of jumping. Under reduce (the computed transform is `none`) only the attribute
  is removed. An error ends the load like data does. A quick route (under 300 ms) shows nothing at all.

**Placeholders** (the kit's `Skeleton`, `components/ui/Skeleton.tsx`; `ui/states.css:13-74`). Today they
shimmer (`ui/states.css:17-31`). After:

- Still: `background: var(--skeleton)`, radius as today, no gradient, no animation.
- Delayed: `Skeleton` renders with `.skeleton-wait` (`visibility: hidden`, still taking its space) for 200 ms,
  then without it. A load under 200 ms shows no placeholder at all; space is held either way.
- Shaped: the variants stay (`text`, `rows`, `table`, `card`, `transcript`) and pages pick the one shaped like
  what comes, with row counts close to the content's height. Page specs give their skeleton's rows (14 to 18).
  No new variant is needed by this spec.
- The class `.skeleton` and the `role="status"` with the screen-reader text "Loading…" stay (checks wait for
  `.skeleton` to go: `browser_check.cjs:868`, `contrast.cjs:924`).
- No spinner page anywhere: a whole page or panel that loads shows placeholders; `.spinner` means an action is
  running (M21).

**Content arrival (M2)** (`components/ui/arrival.ts`, new, in the kit). `useArrival(ready: boolean, key?:
string): string | undefined` returns `"arrive"` from the first render in which `ready` is true and keeps
returning it until `key` changes; then it returns `undefined` until `ready` is true for the new key. The page
puts the class on the element that replaces its placeholder: the `.page` itself when the whole page waited,
otherwise the content root under a header that was already showing. Never on an element that was visible
while loading (it would blink out). `ready` means the data for `key` is there; `key` is the object the page
shows (the run's slug, the sample's id), never a tab. So:

- the content fades in once when its data lands, whether or not a placeholder showed;
- a tab switch, a refetch, polling and stale-while-revalidate keep the class and replay nothing (the animation
  name does not change);
- moving from run A to run B on the same mounted page replays it once, when B's data lands;
- a reload is a new page view and arrives once; a gate's own loading frame (`App.tsx:50`, `:77`,
  `Shells.tsx:70-74`, `HomePage.tsx:153`, `:160`) never arrives, so nothing arrives twice.

- a veil that lifts (spec 17's `Veil`) shows what it hid at once: the key has not changed, so nothing arrives.

The pure core, `nextArrival(prev: { key?: string; on: boolean }, ready, key)`, is exported for `kit.test.ts`.
A page without data to wait for calls `useArrival(true)`. What specs 14, 16 and 18 call "the kit's `.page`
frame (M2)" is this: the page root `<div className={cx("page", useArrival(ready, key))}>`.

### 2.5 Empty places

`EmptyState` (`components/ui/EmptyState.tsx:12-27`) draws an icon in a 40 px circle today. It gains
`drawing?: EmptyDrawingName`; when set, the same `.empty-state-icon` box (40 px, so nothing shifts) holds a
still inline SVG constellation instead of the icon, with no circle fill. `icon` keeps working. `Empty`
(`components/States.tsx:14-22`) has no icon box today; it gains the same prop, and with `drawing` it renders
`<span class="empty-state-icon" aria-hidden="true"><EmptyDrawing name={drawing} /></span>` before the title:
40 px plus a `--s-12` gap above the title. The drawing is there from the first render of the empty state, so
nothing shifts. The drawings are `EmptyDrawing` (`components/ui/EmptyDrawing.tsx`, new): `viewBox="0 0 40 40"`,
`aria-hidden="true"`, class `.empty-drawing`; stars are circles with class `.ed-star` (`fill:
var(--fg-muted)`) or `.ed-star-bright` (`fill: var(--fg-2)`), lines `.ed-line` (`stroke: var(--border-strong)`,
`stroke-width: 1`, round caps), rings `.ed-ring` (`stroke: var(--fg-muted)`, `stroke-width: 1.25`, no fill).
Nothing in them moves.

| Name | Means | Drawing (40 × 40) |
| --- | --- | --- |
| `clear` | nothing is waiting for you, and that is fine | stars at (9, 27) r 1.5, (20, 12) r 2 bright, (31, 24) r 1.5; no lines |
| `first` | nothing has been made or recorded yet | one bright star (20, 20) r 2; faint stars (8, 31) r 1.25 and (32, 9) r 1.25; no lines |
| `nomatch` | nothing matches the query or filters | stars (8, 26), (17, 14), (27, 20) r 1.5 and (33, 9) r 1.25; lines (8,26)–(17,14) and (17,14)–(27,20) solid, (27,20)–(33,9) dashed `2 2` |
| `pair` | nothing to compare | stars (12, 20) and (28, 20) r 2, bright; no line |
| `done` | you finished | stars (9, 21), (16, 28), (31, 11) r 1.75, bright; lines (9,21)–(16,28)–(31,11): a check made of stars |
| `away` | not here, gone, or not yours | an empty ring at (20, 20) r 9: the brand mark without its star |

**Labels.** Fixed UI copy: short, and never ending in a full stop (a label is not a sentence). The body line
under it is at most one short sentence of about 12 words, or is replaced by the action link; owning specs trim
longer ones (for example `App.tsx:66`, three sentences) when they rebuild the page. "Clear sky" is used only
where nothing is waiting for you personally (the inbox and its bell panel); work queues get a plain label.
The table holds every empty place agreed with specs 14 to 18; a page spec that finds another one adds a row
here, with a label and a drawing from this list, in the package that builds the page. Inline one-line empties inside a list ("No
comments yet." `Comments.tsx:107`, "No live links." `ShareButton.tsx:339`) stay plain muted text with no
drawing.

| Place | Today (file:line) | Label | Drawing | Built in |
| --- | --- | --- | --- | --- |
| Inbox, nothing at all | "Your inbox is empty." `InboxPage.tsx:166` | Clear sky | clear | 14 |
| Inbox, filtered to unread | "Nothing unread." `InboxPage.tsx:156` | Nothing unread | clear | 14 |
| Inbox, filtered by kind | "Nothing here." `InboxPage.tsx:156` | Nothing here | nomatch | 14 |
| Bell panel (kept: the sidebar's Inbox row opens it) | "Nothing yet." `Bell.tsx:175` | Clear sky (text only, in the panel) | none | 14 |
| Admin, project requests | "No requests waiting." `AdminProjectsPage.tsx:302` | No requests waiting | clear | 18 |
| Project not found | "Project not found." `App.tsx:61-70` | Project not found | away | 14 |
| Run, sample, study, judge audit or item not found | `ItemNotFound` (`NotFound.tsx:28`), used by `RunPage.tsx:927`, `SamplePage.tsx:466`, `StudyPage.tsx:311`, `StudyReviewPage.tsx:225`, `JudgeAuditPage.tsx:39`, `:249` | today's titles without the full stop (Run not found, Sample not found, Study not found, …) | away (set once inside `ItemNotFound`) | 18 |
| Threads tab of the side panel | new | No threads here | clear | 15 |
| A thread that is gone (deleted, or not yours) | new | This thread is gone | away | 15 |
| Ask tab, no conversation yet | new | Ask about <context.label> (spec 14's panel `context`, e.g. "this project") | first | 15 |
| Ask tab, no agents in the project | new | No agents in this project | first | 15 |
| Ask tab, every agent switched off | new | Every agent is switched off | away | 15 |
| Studies list | new | No studies yet | first | 14 |
| Projects list (no project) | "No projects." `HomePage.tsx:188` | No projects yet | first | 14 |
| Runs list, project with no run | the first-run panel (`.first-run`) | No runs yet (above the panel's steps) | first | 18 |
| Runs list, filters | "No runs match these filters." `RunsPage.tsx:443` | No runs match | nomatch | 18 |
| Run with no samples | "This run has no samples." `RunPage.tsx:176` | No samples in this run | first | 18 |
| Results tab, measure without values | `ResultsTab.tsx:55`, `:258` | No values for this measure / No targets picked | nomatch | 18 |
| Interventions, filters | `InterventionsPage.tsx:240` | No interventions match | nomatch | 18 |
| Interventions, none recorded | `InterventionsPage.tsx:250` | No interventions yet | first | 18 |
| Search, no hits | `SearchPage.tsx:272` | No messages match “q” | nomatch | 18 |
| Search, before a query | `SearchPage.tsx:252` | unchanged (a prompt, not an empty place; icon `search`) | none | 18 |
| Highlights, filters | `HighlightsPage.tsx:244` | No highlights match | nomatch | 18 |
| Compare runs | `RunComparePage.tsx:241` | Nothing changed / Nothing to compare | pair | 18 |
| Compare transcripts | `TranscriptComparePage.tsx:96` | Neither side has this conversation | pair | 18 |
| Sample, Branches | `BranchesTab.tsx:149` | No branches recorded | first | 18 |
| Sample, Diff | `DiffTab.tsx:33`, `:76`, `:77` | One branch, nothing to diff / Pick two branches / No messages of this kind | pair | 18 |
| Sample, Exposure | `ExposureTab.tsx:93` | The auditor changed no post here | clear | 18 |
| Sample, Timeline | `TimelineTab.tsx:53` | No timeline in this log | first | 18 |
| Sample, Transcript filtered empty | `TranscriptTab.tsx:1141` | No messages of this kind | nomatch | 18 |
| Study, experiments / ledger / transcript / brief | `StudyPage.tsx:110`, `:118`, `:167`, `:191` | No experiments yet / No ledger / Transcript not ready / No brief | first | 17 |
| Study, claims | `study/Claims.tsx:261` | No claims in this audit | first | 17 |
| Report page that was deleted | new | This page was deleted | away | 16 |
| Blind review finished | `StudyReviewPage.tsx:158` | Every claim answered | done | 17 |
| Judge audit finished | `JudgeAuditPage.tsx:74` | Every item labelled | done | 17 |
| Agents page, no agent | `ProjectAgentsTab.tsx:742` | No agents yet | first | 15 |
| Connected apps | `ConnectedAppsPage.tsx:128` | No connected apps | first | 15 |
| Tokens | `TokensPage.tsx:230` | No tokens yet | first | 18 |
| My feedback | `MyFeedbackPage.tsx:136` | No feedback yet | first | 18 |
| Admin feedback, filters / none | `AdminFeedbackPage.tsx:289`, `:299` | No reports match / No feedback yet | nomatch / first | 18 |
| Admin users | `AdminPage.tsx:246` | No users yet | first | 18 |
| Admin projects | `AdminProjectsPage.tsx:351` | No projects yet | first | 18 |
| Project settings: repositories, members, tags | `ProjectSettingsPage.tsx:319`, `:518`, `:676` | No linked repositories / No members yet / No tags yet | first | 18 |
| GitHub setup | `GitHubSetupPage.tsx:142`, `:250`, `:267`, `:345` | No repositories to show / No GitHub App yet / unchanged (a step) / No installation given | first, first, none, away | 18 |
| Consent | `ConsentPage.tsx:121`, `:140` | This request expired / This request is not valid / Nothing to approve | away / away / clear | 18 |
| Shared link pages | `SharedApp.tsx:96`, `:111`, `:136` | today's titles without the full stop | away | 18 |
| Not found | `NotFound.tsx:9`, `:31` | Nothing at this address | away | 18 |
| Site admins only | `Shells.tsx:100` | Site admins only | away | 14 |
| Command palette, no result | new | Nothing found (text only, in the list) | none | 14 |
| Reports shelf with nothing | new | the shelf does not render (spec 16) | none | 16 |
| Study, Write-up tab without a write-up | new | none: the tab is labelled Reports and shows the shelf (spec 16); with no shelf either, there is no tab | none | 16, 17 |
| Study's Threads and Ask tabs while reviewing blind | new | none: not an empty place; 17's `Veil` shows through 14's `hold`, and nothing of 15's mounts (RULINGS) | none | 17 |

A Details tab with nothing in it is hidden, and Home with no study leaves the study card out (spec 14); neither
is an empty place, so neither has a row.

### 2.6 Focus, selection, scrollbars, marks

- **Focus ring.** `:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px }` stays
  (`base.css:105-112`); fields keep the inset ring (`base.css:202-208`). Dark `--focus` becomes starlight
  `#c7d6ff`. The ring never animates (no transition on `outline`) and never blurs. A star's ring is round
  (`border-radius: 50%` on the star), and a link's keeps `--r-3`. A ring means only keyboard focus: selection
  is a fill and, for stars, a halo.
- **Marks that are not focus.** The message a link landed on (`.msg-highlight`, `pages/transcript.css:224-226`)
  and the auditor-event cursor (`.vrow-cursor`, `:671-676`) draw a ring in `--focus` today, which would look
  exactly like keyboard focus on an element that is not focused. They take the selection language: a 2 px
  left bar in `--accent` (`border-left-color` on `.msg`, which already has a left border; an inset 2 px
  `box-shadow` on the left edge for `.event` and `.event-quiet`) and the `--surface-selected` fill. Spec 18
  rebuilds the transcript and keeps this language.
- **Selection.** `::selection { background: var(--selection); color: var(--fg) }` in `base.css`; inside the
  inverted toast, `.toast ::selection { background: var(--bg); color: var(--fg) }`.
- **Scrollbars.** `:root { scrollbar-width: thin; scrollbar-color: var(--border-strong) transparent }`, and the
  same on the kit's scroll containers (`.dialog-body`, `.popover-panel`, `.table-wrap`, `.code`), in one rule
  in `base.css` so no kit file changes for it (scrollbar properties are not set anywhere else). The strips
  that hide theirs keep doing so (`ui/tabs.css:15-19`, `shell.css:201-206`). The element that scrolls the
  page is `:root` (spec 14 §5.3), and spec 14's `shell.css` gives it `scrollbar-gutter: stable`, so a page
  that grows a scrollbar while loading does not jump sideways.
- **No smooth scrolling.** `scroll-behavior` stays `auto`. The one smooth scroll today (`revealOnPage`,
  `Health.tsx:89`) becomes instant (`behavior: "auto"`): the flag it jumps to is opened and centred, which is
  the meaning; the glide adds none.
- **Back, Forward and reload** (spec 14 §2.7.1) return to the old place with one instant `window.scrollTo`, no
  smooth scroll and no animation. While the page draws, `main` is hidden (`:root[data-restoring="hold"]`)
  inside a frame that keeps the old height, and it appears at its place, so nothing is seen sliding or jumping;
  the same under reduced motion. An outline entry and `j`/`k` land a row with the same instant scroll.
- **What the six comforts add to motion.** An evidence peek is an overlay (M10): it rises 4px and fades in, and
  closes at once. A column handle's line is a control's response (M20); the width itself follows the pointer
  and the keys with no transition. Reading mode changes one attribute and nothing moves: no transition on the
  sidebar, the panel or the rail leaving, and no sky (M1 stays off on document pages, which carry
  `[data-reading]`). The outline's mark (a 2px `--accent` bar) moves with no transition. Paper (`print.css`)
  has no motion: the reduced-motion block of `tokens.css` also reads `print`, so every duration and travel
  token is 0 there.

### 2.7 Numbers

- `body` gets `font-variant-numeric: tabular-nums`, so every counted number in the UI lines up without each
  page remembering `.num`. `.num` (`base.css:294-297`) stays as a no-op alias, since many files and checks use
  it. Plex Mono is tabular by design.
- Authored text resets to proportional figures: `.prose, .serif { font-variant-numeric: normal }`.
- Counts are drawn with the number first in Plex Mono 500 or Geist 500, the unit after in `--fg-muted`
  ("14 samples"); a fraction is `k/n` with no spaces (spec 12's rule).
- Numbers never animate (§2.1.5).

### 2.8 Hairlines, alignment, shape

- Hairlines are 1 px `--border` (strong `--border-strong`) on whole pixels. Where two bordered things touch,
  one border is drawn, not two (a flush table's head under a panel's title row, the kit's existing rule).
  No `transform` at rest on anything with text or hairlines (that is why every animation fills `backwards`).
- Icons sit on the text's optical centre: in a flex row with text, `align-items: center`; inside a line of
  text, the kit's `Icon` gets `vertical-align: -0.125em`. Counted rows that mix Mono and Geist align on the
  baseline (`align-items: baseline`).
- Radius: 8 for controls (`--r-6`), 14 for panels and cards, 10 for dialogs (brief "Shape"; the kit and shell
  checks hard-code 10). Shadows only on what floats.

### 2.9 Authored text

Principle 2: serif means somebody wrote this. These rules live in `base.css` as classes that the specs use;
spec 15's Markdown renderer outputs `.prose`, spec 16's write-up uses `.prose.prose-lg`.

- **`.serif`** (authored display: a claim, a finding, an agent answer's lead, a write-up heading):
  `font-family: var(--serif); font-weight: 400; font-synthesis: none; text-wrap: balance;
  line-height: 1.2` (`1.15` at 32 and over). Sizes only `--text-20`, `--text-24`, `--text-32`, `--text-40`
  (boards: 21 to 26 px round to 20 or 24; 32 and 36 to 32; 44 to 40). Never under 20 px, never bold (Instrument
  Serif has only 400 and its italic, which is real), never on a control, a label, a count or anything cosmos
  computed. Its byline is Geist 12 or 13, `--fg-muted`, above or under it.
- **`.prose`** (authored body: comments, agent answers, the write-up): Geist `--text-14` / `--lh-prose-14`
  in threads and panels; `.prose-lg` `--text-16` / `--lh-prose` on the write-up page. The measure is
  `max-width: 68ch` in both; a wider column leaves the rest to the margin notes. `text-wrap: pretty`.
  Paragraph gap `--s-12` (`--s-16` in `-lg`). Inline code Plex at `--text-code`. Figures proportional.
- **Quotes and dashes.** cosmos never rewrites authored text: no smart-quote or dash conversion of what
  someone wrote, because quotes are checked against transcripts character for character. cosmos's own marks
  are typographic: it wraps a quotation it shows in “ ” (never `"`), its fixed labels use ’ and – / —
  correctly ("You’ve", "1–3"), and ranges in counts use an en dash.
- **Transcript text stays plain text** (brief decision 2): no `.prose`, no serif, its own styles in spec 18.

### 2.10 Theme cross-fade

`lib/theme.ts` (`theme.ts:15-25`) gains:

```ts
/** Applies a theme with a cross-fade where the browser has view transitions and motion is allowed. */
export function switchTheme(choice: ThemeChoice): void {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") return applyTheme(choice);
  const root = document.documentElement;
  root.setAttribute("data-theme-switching", "");
  const done = () => root.removeAttribute("data-theme-switching");
  document.startViewTransition(() => applyTheme(choice)).finished.then(done, done);
}
```

- `data-theme-switching` turns off every transition for the length of the cross-fade
  (`:root[data-theme-switching] * { transition: none }` in the motion layer), so the new snapshot does not
  show hundreds of controls easing their colours a second time.
- Every control that changes the theme calls `switchTheme`: the theme radios in the account menu and the
  focused and shared shells' toggle (today `Layout.tsx:43-58` and `:70`, rebuilt by spec 14), and the
  palette's "Switch to the light theme" (spec 14).
- The cross-fade is the browser's own root fade at `--dur-200` / `--ease-in-out` (`motion.css`). The sky is
  in the root snapshot, so stars fade with the ground; in daylight they are gone.
- **Fallback.** Without view transitions, or under reduce: an instant switch. Both themes are token flips on
  `<html>` in one frame; nothing loads (`shell.cjs:302-340` checks that), so there is no flash.
- **First paint.** `public/theme-init.js` sets `data-theme` before paint and the built CSS is
  render-blocking, so a dark visitor never sees a light frame. Unchanged.
- A change of the system theme while the app is open under Auto switches at once, without a transition.

### 2.11 Phone (390 px), keyboard, both themes, states

- **390 px.** The same movements, except: no sky twinkle (the still stars stay); dialogs and the palette are
  sheets that come in 8 px from below (M11) and close at once; the side panel and the Menu are kit sheets
  (spec 14's `dialog.panel-sheet` and `dialog.menu-sheet`). Stagger, arrival and overlays as on wide screens.
- **721 to 1100 px.** The overlay sidebar (spec 14's `.app-nav-overlay`) comes in 8 px from the left (M11) and
  closes at once on Escape, a backdrop click or a navigation.
- **Keyboard.** Motion never delays focus. When an overlay opens, focus moves into it at once (before its fade
  ends). Every modal surface (dialog, sheet, menu, palette) closes in the same frame as Escape or its close
  control, and focus is back on the trigger right after `close()`, as `Dialog.tsx:53-57` does today. The
  non-modal side panel is the only surface with an exit: on a close request spec 14's frame sets `inert` and
  `data-closing` on it, returns focus to the trigger at once (nothing else is inert, so this works), and
  unmounts it on `animationend` or at once when `getAnimations()` is empty. Tab order is not changed by
  anything here. Everything that shows on hover (row actions, star facts, message actions) also shows on
  focus.
- **Both themes.** §2.2.2 gives each detail token per theme. Daylight: no sky, no blurred glow (the brand star
  is ink, the selected star gets a soft ink disc from `--glow-star`), the same durations.
- **Very long content.** A constellation of 600 samples staggers in the same ≤ 280 ms (8 buckets). A trace of
  200 steps animates only the newest. Lists, tables and transcripts never animate per row.
- **Errors.** An `ErrorBox` appears without motion; the brand star returns home when the load errors.

### 2.12 Fixed copy in this spec's area

| Where | Copy |
| --- | --- |
| Skeleton, screen readers | Loading… (as today) |
| Copy control after success | Copied |
| Empty places | the labels in §2.5 |
| Theme choices | Auto, Light, Dark (unchanged) |
| Dev kit, Motion section | Motion (heading); Loading (the brand mark's toggle); Land the answer (the satellite's button) |

## 3. Where every existing feature goes

Every movement, transition and detail in the app today, and where it lives after. Nothing is lost; five
movements are removed because they break §2.1.

| Today | Where (file:line) | After |
| --- | --- | --- |
| Motion tokens `--dur` 140 ms, `--ease` | `tokens.css:68-70` | `--ease` kept; `--dur` replaced by `--dur-120` … `--dur-600` (§2.2.1) in its eight users: `ui/button.css`, `ui/chip.css`, `ui/icon.css`, `ui/panel.css`, `ui/table.css`, `ui/toast.css`, `shell.css`, `pages/transcript.css` |
| Reduced motion zeroes `--dur` | `tokens.css:86-90` | zeroes every `--dur-*`, `--stagger-step`, `--travel-*` |
| Per-file reduced-motion blocks | `ui/states.css:29`, `ui/icon.css:55-58`, `ui/toast.css:134-137`, `pages/highlights.css:174-177`, `pages/transcript.css:706-709`, `pages/home.css:177-180`, `shell.css:1064-1068` | removed: the tokens and the no-preference wrapper do it |
| Night sky on a fixed layer | `base.css:85-95`, `tokens.css:376-389`, `:519-532` | kept; three stars quieted to 40 %; teal glow becomes starlight; twinkle added (§2.3) |
| Skeleton shimmer | `ui/states.css:13-31` | **removed**; placeholders still on `--skeleton`, delayed 200 ms (§2.4) |
| Skeleton variants, `Skeleton`, `Loading` | `ui/states.css:32-74`, `Skeleton.tsx:6`, `States.tsx:10` | kept; `Skeleton` registers the route load |
| Suspense fallback of the dev kit | `App.tsx:167` | kept (its `Skeleton` registers) |
| Spinner (busy button) | `ui/icon.css:38-58` (`spin` 0.8 s; 2.4 s under reduce) | kept as M21: `orbit` at `--period-busy` inside no-preference; under reduce a still quarter ring |
| Spinner while the feedback screenshot is taken | `Feedback.tsx:328` | kept as M21 (an action is running) |
| Agent progress spinner in a mention | `.mention-state .spinner` (`Comments.tsx:83`), checked at `browser_check.cjs:517` | replaced by the satellite (M12) in spec 15 (15-G); 15-L updates that check |
| Chevrons and disclosure icons turn | `ui/icon.css:3-31`; `pages/transcript.css:576-581` | kept, `--dur-120` (M20) |
| Button, chip, card colour transitions | `ui/button.css:24-27`, `ui/chip.css:186-189`, `ui/panel.css:75-78` | kept, `--dur-120` (M20) |
| Feedback-kind colour transition | `shell.css:922-926` (`transition: background …`) | kept, `--dur-120`; the shorthand `background` becomes `background-color` (the lint allows only the longhand) |
| Row actions fade in | `ui/table.css:139-146` | kept, `--dur-120` (M20) |
| Project card hover lift and shadow | `pages/home.css:20-32`, `:177-184` (14-B then renames the file `pages/projects.css`) | **removed**: a card does not rise or cast a shadow at rest or on hover; hover is the `.card` look (border and background) |
| Toast entry and "moved" fade | `ui/toast.css:37-39`, `:96-106`, `:124-138` | kept: `rise-in` and `fade-in` at `--dur-140` (M10); the rules move to `motion.css` |
| Floating Highlight button pop | `pages/highlights.css:160-178` | kept as `rise-in` `--dur-140` (M10); the rule moves to `motion.css` |
| Flash on a linked message | `pages/transcript.css:224-233` (`.msg-highlight`, a box-shadow animation) | **removed**; the landed message keeps a still mark in the selection language (§2.6) |
| Ring on the auditor-event cursor | `pages/transcript.css:671-676` (`.vrow-cursor`) | kept as a still mark in the selection language (§2.6) |
| Flash on a linked range | `pages/transcript.css:660-668`, `:705-710` | **removed**; the range bar and its tint stay, still |
| Smooth scroll to a health flag | `Health.tsx:82-91` | **removed**: the flag is opened and centred at once (§2.6) |
| "Copied" in place | `CopyButton.tsx:44-70` (1500 ms) | kept, with a check and a fixed width (M19) |
| Theme toggle and the menu's radios | `Layout.tsx:43-58`, `:62-80` | move with the shell (spec 14): the account menu's radios, the Menu sheet, the palette's "Switch to…" rows and `ThemeToggle` all call `switchTheme` (M18) |
| Theme before first paint, dark default | `public/theme-init.js`, `lib/theme.ts:6-13` | kept |
| Focus ring | `base.css:105-112`, `:202-208` | kept; dark colour starlight |
| Server pages' focus colour and brand | `src/cosmos/page_style.py:16-36`, checked by `tests/test_page_style.py:43-47` | follow the token change: dark focus `#c7d6ff`, the new ring and dot (§5.2) |
| Tabular figures `.num` | `base.css:294-297` and 27 `tabular-nums` rules in `styles/` | default on `body`; `.num` kept as an alias; the page rules may stay or go |
| Highlight marker `mark` | `base.css:151-158` | kept |
| Skip link | `base.css:273-286` | kept |
| Tab underline (a border on the active tab) | `ui/tabs.css:52-60` and the `.active` rules | kept as the no-script look; the kit's Tabs add a sliding `.tabs-marker` (M9) |
| Tab strip edge fades | `ui/tabs.css:20-47` | kept |
| Hidden scrollbars on strips | `ui/tabs.css:15-19`, `shell.css:201-206`, `:496-503` | kept |
| Brand mark (ring and dot) | `Layout.tsx:24-39`, `shell.css:45-53` | `BrandMark` (§2.4), placed by spec 14; classes `.brand-mark`, `.brand-ring`, `.brand-dot` kept |
| Dev kit's copy of the brand SVG | `DevKitPage.tsx:802-808` | replaced by `<BrandMark>` with a Loading toggle (19-C) |
| Welcome page mark and satellite | `pages/home.css:118-125` (`.hero-mark`, `.hero-satellite`) | kept, still; they move with the projects page to `pages/projects.css` (spec 14) |
| Favicon | `web/index.html:7` | kept (already the night mark) |
| Empty states (icon in a circle) | `EmptyState.tsx:12-27`, `ui/states.css:131-185`, `States.tsx:14-22` | kept; `drawing` added to both; labels per §2.5 |
| Waits for animations in checks | `browser_check.cjs:1117`, `:1151`, `:1404`; `contrast.cjs:917` | removed: every check context runs under reduce (§6.3) |
| Finishing running animations before a contrast audit | `contrast.cjs:383-390` | kept (a belt under reduce) |
| Guide screenshots under reduce, animations disabled | `make_guide_shots.cjs:176`, `:196` | kept; the model for every check (§6.3) |

## 4. API, database, CLI, configuration

None. No endpoint, parameter, response shape, CLI command or `COSMOS_*` variable changes. The server's own
pages change only their inline colours and brand SVG (`src/cosmos/page_style.py`, §5.2), which no API exposes.

### 4.1 Schema (built by package 00-schema)

None. This spec adds no table, column, type, default, index, constraint or enum value, and no migration. It
takes no number in the chain (0024 spec 14; 0025 to 0027 spec 15; 0028 to 0030 spec 16; 0031 spec 17; live
runs from 0032). No package of this spec edits `src/cosmos/models.py` or `src/cosmos/migrations/versions/`,
and none depends on 00-schema.

### 4.2 Mock and smoke test

The mock (`web/src/mock/server.ts`) gains one knob, read once at load like `?mock_me=newcomer`
(`mock/fixtures.ts:988-991`): `?mock_slow=1` makes every mock request wait 800 ms instead of 120 to 240 ms
(`mock/server.ts:1515`), so a route load passes the 300 ms threshold and the brand star turns. Spec 15's mock
adds an agent in the `working` state, which §6.3's check uses when it is there. `scripts/smoke_stack.py`: no
change.

## 5. Web

### 5.1 Routes

None. `[data-reading]` is set by spec 14's shell root from `isReadingPage(pathname)`, and by specs 16, 17 and
18 on the surfaces listed in §2.3.

### 5.2 Files

| File | New / changed | What | Package |
| --- | --- | --- | --- |
| `web/src/styles/tokens.css` | changed | motion block (§2.2.1), detail tokens (§2.2.2) with `--agent-1` in both themes, type additions, reduce block, three star alphas, the starlight glow | 19-A |
| `web/src/styles/motion.css` | new | `@layer motion`: every `@keyframes` and `animation`, the utilities and component targets (§2.2.3), the sky, the brand orbit, the satellite (§2.2.6), view transition rules, `data-theme-switching` | 19-A |
| `web/src/styles/index.css` | changed | the layer list gains `motion` last; imports `motion.css` last | 19-A |
| `web/src/styles/base.css` | changed | `tabular-nums` on `body`, `::selection`, scrollbars (the root and the kit's scroll containers), `.serif`, `.prose`, `.prose-lg` | 19-A |
| `web/src/styles/ui/states.css` | changed | still skeleton on `--skeleton`, `.skeleton-wait`, `.empty-drawing` and `.ed-*`, `.empty > .empty-state-icon` spacing | 19-A |
| `web/src/styles/ui/icon.css`, `ui/toast.css`, `ui/button.css`, `ui/chip.css`, `ui/panel.css`, `ui/table.css` | changed | numbered tokens; animations and keyframes moved to `motion.css`; reduce blocks removed; the copy button's stacked label (`.copy-stack`) in `button.css` | 19-A |
| `web/src/styles/ui/tabs.css` | changed | `.tabs { position: relative }`, `.tabs-marker` (2 px, `--accent`, `transform` from `--marker-pos`/`--marker-size`, `transition: transform var(--dur-180) var(--ease)`), `.tabs[data-marker="ready"] > .active { border-bottom-color: transparent }` | 19-A |
| `web/src/styles/pages/transcript.css`, `pages/highlights.css`, `pages/home.css` (before 14-B renames it), `shell.css` | changed | only the blocks named in §3 | 19-A |
| `web/src/components/Health.tsx` | changed | `revealOnPage` scrolls with `behavior: "auto"` (one line) | 19-A |
| `web/src/lib/styles.test.ts` | changed | §6.2 | 19-A |
| `src/cosmos/page_style.py` | changed | `DARK["focus"] = "#c7d6ff"`; `DARK` gains `"brand-ring": "#c7d6ff"` and `"brand-dot": "#ffffff"`; `BRAND_SVG` ring `r="7.45"`, `stroke-width="1.1"`, `class="brand-ring"`; CSS `.brand-ring { stroke: var(--brand-ring) } .brand-dot { fill: var(--brand-dot) }` (no glow on server pages) | 19-F |
| `tests/test_page_style.py` | changed | the colour test already covers the new keys; one assertion that `BRAND_SVG` has `r="7.45"` | 19-F |
| `web/src/components/ui/marker.ts` | new | `useSlidingMarker(container, axis)`: measures the active item (`.active` or `[aria-current="page"]`) in a layout effect and on `ResizeObserver`, writes `--marker-pos` and `--marker-size` with `style.setProperty` (a measurement), sets `data-marker="ready"` after the first frame | 19-B |
| `web/src/components/ui/Tabs.tsx` | changed | renders `<span class="tabs-marker" aria-hidden="true">` last in the strip and uses `useSlidingMarker` | 19-B |
| `web/src/components/ui/EmptyState.tsx`, `EmptyDrawing.tsx` (new) | changed / new | `drawing` prop, the six drawings | 19-B |
| `web/src/components/ui/Satellite.tsx` | new | §2.2.6 | 19-B |
| `web/src/components/ui/arrival.ts` | new | `useArrival`, `nextArrival` (§2.4) | 19-B |
| `web/src/lib/live.ts`, `live.test.ts` | new | the live slot (§2.2.4) | 19-B |
| `web/src/components/ui/index.ts` | changed | exports `EmptyDrawing`, `Satellite`, `useSlidingMarker`, `useArrival`, `useLiveSlot` (additive lines) | 19-B |
| `web/src/components/ui/kit.test.ts` | changed | §9 | 19-B |
| `web/src/components/CopyButton.tsx` | changed | M19: the label is a `.copy-stack` grid cell holding both states, the hidden one `visibility: hidden`; the success state shows `Icon check` before "Copied"; `icon` buttons swap `link` for `check` in the same slot | 19-B |
| `web/src/pages/DevKitPage.tsx`, `styles/pages/dev-kit.css` | changed | a "Motion" section: the six drawings, a Satellite in each state (`working`, `idle`, `away`, `done`) with a "Land the answer" button that sends `working` to `done`, a selected star, tabs to click, a sheet to open, a CopyButton | 19-B |
| `web/src/components/Sky.tsx` | new | the twinkle layer (§2.3) | 19-C |
| `web/src/components/RouteMark.tsx` | new | records navigations (§2.4) | 19-C |
| `web/src/main.tsx` | changed | `<RouteMark />` first and `<Sky />` inside each `BrowserRouter` | 19-C |
| `web/src/components/BrandMark.tsx` | new | the mark and its loading orbit (§2.4) | 19-C |
| `web/src/lib/loading.ts`, `loading.test.ts` | new | the route-load store | 19-C |
| `web/src/components/ui/Skeleton.tsx` | changed | 200 ms `.skeleton-wait`; registers with `routeLoads` | 19-C |
| `web/src/components/States.tsx` | changed | `Empty` takes `drawing` | 19-C |
| `web/src/lib/theme.ts`, `theme.test.ts` | changed | `switchTheme` | 19-C |
| `web/src/mock/server.ts` | changed | the `?mock_slow=1` knob (the `delay` line only) | 19-C |
| `web/src/pages/DevKitPage.tsx` | changed | the brand copy (`:802-808`) becomes `<BrandMark>` with a Loading toggle; after 19-B | 19-C |
| `scripts/browser_checks/motion.cjs` | new | §6.3 | 19-D |
| `scripts/browser_checks/theme.cjs` | changed | `checkContext(browser, options)` (§6.3) | 19-D |
| `scripts/browser_checks/kit.cjs` | changed | contexts through `checkContext`; the Motion cases (§6.3) | 19-D |
| `scripts/browser_check.cjs`, `browser_checks/contrast.cjs`, `shell.cjs`, `reading.cjs` | changed | context creation, `REFRESH_CHECKS`, removed waits, exported page lists, the sky budget, `motion.css` in `OWNED.A` | 19-D |
| `docs/ui.md`, `docs/SPEC.md`, `CHANGELOG.md` | changed | §6.4 | 19-E |

Deleted: no file. Keyframes `flash`, `range-flash`, `shimmer`, `spin`, `hl-pop`, `toast-in`, `toast-fade`
are removed from their files; `rise-in`, `fade-in` and `orbit` in `motion.css` take their places.
`Dialog.tsx` and `styles/ui/overlay.css` do not change: modal surfaces close as they do today, and their
entry animations live in `motion.css`.

### 5.3 State and data flow

- `lib/loading.ts`: module store `routeLoads` (`{ seq, path, count, windowOpen, since, onAt }` and
  listeners); `RouteMark` writes navigations, `Skeleton` writes loads, `BrandMark` reads `loading()`. No
  context provider, so the store works in every shell.
- `lib/live.ts`: module store `liveSlots`, an ordered list of `{ id, kind, active }`; `useLiveSlot`
  subscribes and answers `holder() === id`.
- `useArrival`: a ref per hook call; no store.
- Figure "seen once" (M17) is spec 16's: an `IntersectionObserver` at threshold 0.5 adds `.is-drawing` to the
  figure's `.rise-from-baseline` group once per page view; no storage.
- The theme stays in `localStorage` (`cosmos-theme`) as today.

### 5.4 From the kit

`Tabs`, `Dialog`/`Sheet`, `Popover`/`Menu`, `Skeleton`, `EmptyState`, `CopyButton`, `Button` (busy), and the
new `EmptyDrawing`, `Satellite`, `useSlidingMarker`, `useArrival`, `useLiveSlot`. Kit props only grow: every
change above adds an optional prop or a class.

## 6. Contracts and checks

### 6.1 Class names the checks rely on

Unchanged and kept: `.skeleton` (`browser_check.cjs:868`, `contrast.cjs:924`), `.empty-title`
(`browser_check.cjs:66`, `:638-669`, `contrast.cjs:205-219`), `.empty-state-icon` (the drawing sits in the
same box), `.spinner`, `.toast-enter`, `.toast-moved`, `.hl-float`, `.msg-highlight`, `.brand`,
`.brand-mark`, `.brand-ring`, `.brand-dot`, `.tabs`, `.ui-tabs`, `.active`, `[role=tab]`, `.popover-panel`,
`.dialog`, `dialog[open]`. The kit check's 2px focus outline (`kit.cjs:105-122`) holds.
`.mention-state .spinner` (`browser_check.cjs:517`) is spec 15's to change (15-L: it becomes
`.agent-turn .satellite[data-state=working]`, after 15-G builds the turn).

Spec 14's names that `motion.css` targets (14 creates the elements): `.nav-marker`, `dialog.palette`,
`.bell-menu`, `.app-nav-overlay`, `aside.side-panel`, `dialog.panel-sheet`, `dialog.menu-sheet`.

New: `.sky`, `.sky-star`, `.sky-star-1` … `-4`, `.tabs-marker`, `.satellite`,
`.satellite-ring`, `.satellite-flare`, `.satellite-orbit`, `.satellite-dot`, `.star-selected`, `.arrive`,
`.arrive-row`, `.arrive-fade`, `.leave`, `.arrive-star`, `.arrive-d0` … `-d7`, `.check-draw`,
`.rise-from-baseline`, `.is-drawing`, `.empty-drawing`, `.ed-star`, `.ed-star-bright`, `.ed-line`, `.ed-ring`,
`.skeleton-wait`, `.copy-stack`, `.serif`, `.prose`, `.prose-lg`, `[data-reading]`, `[data-live]`,
`[data-loading]`, `[data-marker]`, `[data-closing]`, `[data-state]` on `.satellite` (`working`, `idle`,
`away`, `done`, `landing`), `[data-theme-switching]`.

### 6.2 `web/src/lib/styles.test.ts`

New rules, each counted per file like the existing ones (`styles.test.ts:162-178`), each with a small
self-test on examples, as "finds a colour in an inline style" has (`:279-289`):

| Rule | Fails on |
| --- | --- |
| `duration not a --dur-* or --period-* token` | a literal time other than `0s`/`0ms` (positive or negative) in `transition`, `transition-duration`, `transition-delay`, `animation`, `animation-duration`, `animation-delay`, outside `tokens.css`; a `calc()` of a token (the sky's delays) passes |
| `easing not a token` | `cubic-bezier(`, `steps(`, or the keywords `ease`, `ease-in`, `ease-out`, `ease-in-out` in those properties or `*-timing-function`, outside `tokens.css` (`linear` is allowed: rotation) |
| `transition of a property that moves layout` | a `transition` or `transition-property` naming anything but `opacity`, `transform`, `color`, `background-color`, `border-color`, `fill`, `stroke`; or `all`; or the shorthand `background` (`none` passes) |
| `animation outside motion.css` | an `animation` or `animation-name` declaration in any other file |
| `@keyframes outside motion.css` | any `@keyframes` in another file |
| `keyframes animate more than transform and opacity` | a property in a keyframe block other than `opacity` and `transform` (and `stroke-dashoffset` in `draw-check` only) |
| `endless animation outside reduced-motion: no-preference` | an `animation` with `infinite` whose rule's `@media` stack (the parser's `media`, `styles.test.ts:86`) lacks `prefers-reduced-motion: no-preference` |
| `motion class styled outside motion.css` | outside `motion.css`, a rule whose selector names `.arrive`, `.leave`, `.star-selected`, `.satellite`, `.sky`, `.check-draw`, `.rise-from-baseline` or `.brand-dot` and sets `animation*`, `box-shadow`, `opacity` or `transform` |
| `scroll-behavior: smooth` | any |
| `smooth scroll in script` | `behavior: "smooth"` or `behavior: 'smooth'` in any `.ts` or `.tsx` file under `web/src` except `*.test.ts` |

Plus tests: "zeroes every motion token under reduced motion" (the set of `--dur-*`, `--stagger-step` and
`--travel-*` names declared in `:root` equals the set set to `0ms`/`0px` in the `prefers-reduced-motion:
reduce` block), and "keeps the sky within its budget" (in both dark blocks, every `rgb(… / a%)` in
`--sky-glow` and `--sky-stars` has a ≤ 40 for a star (`0 1…px`) and ≤ 8 for an `ellipse` glow, and no glow's `rgb` equals the
dark `--aurora`). `INLINE_ALLOWED`, `PACKAGES`, the token scales and the three breakpoints are unchanged (the
markers write measured values with `style.setProperty`, not `style={{ }}`; `docs/ui.md`'s list of measured
values gains them).

### 6.3 Browser checks

**Every check context runs under reduce.** A new `checkContext(browser, options)` in
`scripts/browser_checks/theme.cjs` (19-D) creates the context with `reducedMotion: "reduce"` and applies
`followSystemTheme` (`theme.cjs:11-20`); `browser_check.cjs`, `contrast.cjs`, `kit.cjs`, `shell.cjs` and
`reading.cjs` use it in place of `browser.newContext` plus `followSystemTheme`. Screenshots pass
`animations: "disabled"` as `make_guide_shots.cjs:196` already does. Under reduce the sky's stars rest at a
fixed opacity, so a screenshot of the same page is the same picture. The `waitForTimeout` calls kept "for the
opening animation" (`browser_check.cjs:1117`, `:1151`, `:1404`, `contrast.cjs:917`) are removed. Only
`motion.cjs` parts 2 and 3 run with motion on.

**New: `scripts/browser_checks/motion.cjs`** (19-D). It runs inside `browser_check.cjs` (added to
`REFRESH_CHECKS`, `browser_check.cjs:44`, with `ctx.pages`) and alone on a mock build (`node
scripts/browser_checks/motion.cjs [--dist DIR] [--configs …] [--only REGEX]`, served by `mock.cjs`), over the
same page list as `contrast.cjs` (`PAGES` with a server, `MOCK_PAGES` alone; `contrast.cjs` exports both). A
page in the list that does not load is a problem, so coverage cannot shrink unseen. An init script on every
page records: `animationstart` and `transitionrun` events (target, name or property, computed duration), calls
to `document.startViewTransition`, and `layout-shift` entries with their time.

1. **Still** (`reducedMotion: "reduce"`, all four configurations, every page). Load and settle (network idle,
   the page's selector found, no `.skeleton`). Then, where the page has them: open and close the palette (⌘K,
   Escape), open and close the first `[aria-haspopup=menu]`, open and close the side panel (⌘J), press
   ArrowRight on the selected tab, hover and focus the first `.sample-star`, on blind review answer the
   current claim with `1` (mock build only), choose the other theme in the account menu. After each step, at once and again 50 ms later: `document.getAnimations().filter(a =>
   a.playState === "running")` is empty; no recorded `animationstart` or `transitionrun` had a duration over
   0; `startViewTransition` was not called; and the step's state changed (the palette is open, the tab is
   selected, `data-theme` flipped).
2. **At rest** (`reducedMotion: "no-preference"`, all four configurations, every page). Load the page twice in
   one context (the second load has fonts and data cached), settle, wait 1000 ms. The running animations may
   be only: up to four `twinkle` animations on `.sky-star` (zero in light, zero at 390, zero when the page has
   `[data-reading]`), and at most one of `orbit` on `.satellite[data-live="on"] .satellite-orbit` or `twinkle`
   on `.star-selected[data-live="on"]::after`. Anything else is a problem, named with its target and animation
   name (a loop that never stops, or a one-shot that was still running after a second). Until spec 15's 15-L
   lands, `.mention-state .spinner` is skipped (one line that 15-L deletes). **Layout shift:** the sum of
   `layout-shift` values without recent input, from settle to rest, is under 0.02 (a gate). The shift between
   the second navigation and settle (placeholder to content) is printed per page and gated too: at most 0.02,
   kept by each page's placeholder taking the space of what replaces it (its skeleton's rows, a held header
   line, a reserved height; §10.2). A page that cannot keep it without changing how it looks loaded is listed
   in `motion.cjs`'s `SHIFT_ALLOWED` with its configuration, its number and why, and may not shift more.
3. **Movements** (`no-preference`, `dark-1280` and `light-390`). Proof that the tokens are wired: on the run
   page and on Home, an element with `.arrive` ran `rise-in` for 200 ms after the data landed, once, and an
   ArrowRight to the next tab started no new `rise-in`; opening a menu ran `rise-in` 140 ms on
   `.popover-panel`; a dialog and the palette ran `rise-in` 140 ms at 1280 and `sheet-in` 180 ms at 390; the
   side panel ran `slide-in-end` 180 ms at 1280; on the write-up page, scrolling a figure drawn from the logs
   half into view ran `rise-from-baseline` 300 ms once on its `.rise-from-baseline` group, and switching to the
   auditor's image and back ran nothing; ArrowRight on a tab
   ran a 180 ms `transform` transition on `.tabs-marker`; choosing the other theme called
   `startViewTransition` once (where the browser has it) and no `transitionrun` fired while
   `data-theme-switching` was set; on the run page the stars ran `fade-in` with delays from 0 to 140 ms;
   on the sample page's Transcript tab and on the write-up page there are zero `twinkle` animations. Spec 15's
   mock agent in `working`, when present, shows `orbit` on one satellite only.

**`contrast.cjs`** (19-D). Unchanged audit logic. Added: `motion.css` in `OWNED.A` (`contrast.cjs:234`), so a
failure there is owned by tokens and kit, not "?". The sky budget self-test in the dark configurations (§2.3):
read the computed `--sky-glow` and `--sky-stars`, check the alphas and that no glow is aurora, and check `--fg-muted` over
`--bg` composited with the brightest glow at ≥ 4.5:1; a failure is owned by A (tokens).

**`kit.cjs`** (19-D, after 19-B builds the section). On `/dev/kit`'s Motion section: the tab marker's box matches the selected tab's left and
width within 1 px after ArrowRight; each of the six drawings is an `svg[aria-hidden=true]` inside
`.empty-state-icon`; at 390, Escape on the open sheet removes `dialog[open]` in the same frame and focus is on
the trigger; a CopyButton's box (width and height) does not change on success; placeholders on `--bg`,
`--surface` and `--surface-2` differ from their ground (a pixel sample) in both themes.

### 6.4 Mock, smoke test, SPEC.md, docs

- Mock: the `?mock_slow=1` knob (§4.2). `scripts/smoke_stack.py`: no change.
- `docs/SPEC.md`, "v2: UI refresh" (`SPEC.md:3277-3384`): a new bullet **Motion and detail** (the rules of
  §2.1, the tokens, the list M1 to M21 by name, reduced motion, the live slot, the sky and its budget, empty
  drawings, focus colour, selection, scrollbars, tabular figures by default); **Brand** (`SPEC.md:3316`: the
  starlight ring and white star in dark, the star's glow, the loading orbit; the server pages use the same
  mark without the glow); **Type** (sizes 11 to 40, `.serif` and `.prose`); **Checks** (the new lint rules,
  `motion.cjs`, every check context under reduced motion, the sky budget). Specs 14 to 18 write their own
  pages' behaviour in their sections and refer to M-ids.
- `docs/ui.md`: the layer list and the ownership table gain `motion` (`motion.css`, owned by tokens and kit);
  a new section "Motion" after "Tokens" (§2.1 rules, the token table, `motion.css` and its layer rule, the
  list, the live slot, `useArrival`, how to add a movement: you cannot without changing this list); the tokens
  table rows for `--focus`, `--selection`, `--skeleton`, `--glow-*`, `--sky-star`, `--satellite-*`, brand,
  and the new `--agent-1`;
  "EmptyState" gains `drawing`; "Checks" gains §6.2 and §6.3. (ui.md's colour table is stale since phase 1;
  19-E brings its rows to the phase-1 values while it is there.)
- `CHANGELOG.md`: under the unreleased version, "Motion and detail": still placeholders, a calmer set of
  movements under one list, the starlight focus ring, drawn empty states, the theme cross-fade. No deploy
  notes.
- `docs/design.md`: no change.

## 7. Security and privacy

- Nothing here renders uploaded or user-written text in a new way. `.prose` and `.serif` are styles; the
  renderer and its safety are spec 15's. Authored text is never rewritten (no smart quotes), so a quote cosmos
  shows is exactly the text it checked.
- No new network request: the sky is CSS gradients and four elements; the drawings are inline SVG in the
  bundle; fonts are already self-hosted. The checks keep failing on any request to another host. The server
  pages still fetch nothing (`test_page_style.py` checks).
- No inline script and no `dangerouslySetInnerHTML` (the CSP `script-src 'self'` holds; `startViewTransition`
  needs none).
- No new storage: the theme stays in `localStorage` as today; "seen" state for M17 and arrival are in memory
  for one page view. Nothing is sent about what a person looked at.
- Reduced motion is honoured everywhere, which is an accessibility requirement, not a preference we may skip.
- No secret-scan or token impact.

## 8. Motion and details

This spec is the motion system; its own surfaces use: M1 (sky), M2 (`useArrival`), M7 (brand orbit), M8
(placeholders), M9, M10 and M11 (kit parts), M12 and M13 (Satellite), M18 (theme), M19 (copy), M20 and M21
(controls), with the tokens of §2.2.1. Empty drawings, focus, selection, scrollbars, numbers and type do not
move.

## 9. Tests

**Python**

- `tests/test_page_style.py` (19-F): `test_colours_are_the_apps_dark_tokens` passes with `focus`, `brand-ring` and
  `brand-dot` equal to the dark tokens; `BRAND_SVG` has the new ring (`r="7.45"`, `class="brand-ring"`); the
  pages still fetch nothing.

**Vitest** (node environment, no DOM: every store is tested through its pure core)

- `styles.test.ts`: the new rules hold in every file; each rule's detector on examples (a `0.15s`, a `-1.1s`
  delay and a `cubic-bezier` caught; `var(--dur-120)`, `calc(var(--period-sky) * -0.12)` and `linear` not;
  `transition: height`, `transition: all` and `transition: background 1s` caught, `transition: none` not; an
  `infinite` loop outside and inside `@media (prefers-reduced-motion: no-preference)`; a `@keyframes` and an
  `animation:` in `pages/x.css`; `opacity` on `.star-selected` in `pages/x.css`; `stroke-dashoffset` allowed
  only in `draw-check`; `behavior: "smooth"` in a `.tsx` string); every motion token zeroed under reduce; the
  sky budget, including a teal glow caught.
- `theme.test.ts` (globals stubbed): `switchTheme` calls `startViewTransition` when it exists and motion is
  allowed, sets `data-theme-switching` and removes it when `finished` settles (resolved or rejected); applies
  at once when it does not exist or under reduce; stores the choice either way.
- `loading.test.ts` (`createRouteLoads` with a fake clock and frame): a load that ends before 300 ms never
  sets loading; one that lasts 400 ms sets it at 300 ms and clears at 900 ms (the 600 ms floor); one that lasts
  2 s clears at its end; a load that begins after the window closed does not count; a gate's load ending and
  the page's load beginning in the same frame stay one load; two loads overlap into one; a search-only change
  is not a navigation; an ended load whose window is still open does not reopen loading.
- `live.test.ts` (`createLiveSlots`): one holder at a time; a satellite takes the slot from a star; the next
  registrant takes it when the holder unregisters or turns inactive; a star alone holds it; inactive entries
  never hold it; listeners hear one change per handover.
- `kit.test.ts`: `EmptyDrawing` has exactly the six names and each has at least one star; `nextArrival`:
  `"arrive"` from the first ready render, kept through not-ready renders of the same key, cleared on a new key
  until ready again; `satellitePhase`: `working` → `done` lands, `idle` → `done`, `away` → `done` and a first
  render of `done` do not, `working` → `idle` does not.

**Browser**

- `motion.cjs` parts 1 to 3 (§6.3) in all four configurations, with a server and alone on the mock build.
- `kit.cjs` Motion section cases (§6.3).
- `contrast.cjs` sky budget; zero contrast failures after the token changes (starlight focus, selection,
  skeleton, brand) in all four configurations.
- `shell.cjs`'s theme switch check (`shell.cjs:302-340`) still passes; it flips `data-theme` directly, which
  is the fallback path.
- The existing tour in `browser_check.cjs` passes with every context under reduce and the waits removed.

## 10. Work packages

Order. **19-A** and **19-F** start at once. 19-A lands before any web package of 14 to 18 (each styles against
its tokens and `motion.css`). Then **19-B** and **19-C** run at the same time: they own different files,
and 19-C's one hunk in `DevKitPage.tsx` waits for 19-B's section. **19-D** follows them. 19-C lands before 14-B, which places
`BrandMark` and calls `switchTheme`. No page package of this spec (19-A, 19-B, 19-C, 19-F) edits
`scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md` or
`CHANGELOG.md`. **19-D** holds every hunk of this spec in the check scripts (`theme.cjs`'s `checkContext`,
`kit.cjs`'s Motion cases, `motion.cjs`, and the context creation in the others); **19-E** holds every hunk in
`docs/SPEC.md` and `CHANGELOG.md` (and `docs/ui.md`). They run in the RULINGS order of the checks packages,
one after another: **19-D**, 14-F, 18-J, 15-L, 16-K, 17-F, **19-E**. 19-D goes first because its
`checkContext` change touches every context the later ones use; 19-E goes last. 19-A, 19-B and 19-C run the
existing checks they can and name any they knowingly break until 19-D lands; none is expected (the class
names the checks read stay, §6.1, and the removed shimmer and flashes only shorten what the checks wait for). No
package of this spec depends on 00-schema (§4.1). Page packages of 14 to 18 adopt the movements and empty
labels in their own files (§10.1).

| Id | Title | Layer | Owns (creates or is the main editor of) | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 19-A | Tokens, the motion layer, CSS details, lint | web | `web/src/styles/motion.css` (new), `web/src/styles/base.css`, `web/src/styles/ui/states.css`, `ui/icon.css`, `ui/toast.css`, `ui/button.css`, `ui/chip.css`, `ui/panel.css`, `ui/table.css`, `ui/tabs.css` | `web/src/lib/styles.test.ts`: the §6.2 rules and tests (first; 16-F, 17-C and 17-D add their `AUTHOR_FILES` and `INLINE_ALLOWED` lines after); `web/src/styles/tokens.css`: the motion block, the detail tokens, `--agent-1` in every theme block, the type additions, the reduce block, the three star alphas and the starlight glow (first in the file; 14-B, 16-F, 17-E and 18-A append after); `web/src/styles/index.css`: `motion` last in the layer list and `@import "motion.css"` last (first; then 14-B's scaffold hunk adds every other import, and no later package edits it); `styles/pages/transcript.css`: the §3 blocks (`.msg-highlight`, `.vrow-cursor`, the range flash, the reduce block; before 18-E); `styles/pages/highlights.css`: the `.hl-float` block (before 18-H); `styles/pages/home.css`: the card lift and reduce blocks (before 14-B renames the file `pages/projects.css`); `styles/shell.css`: the `--dur` users, the feedback-kind transition and the reduce block (before 14-B); `web/src/components/Health.tsx`: the `revealOnPage` line | none | `npm run lint && npm run test && npm run build && npm run build:mock`; today's `contrast.cjs` and `kit.cjs` on the mock build, zero failures in four configurations | L |
| 19-F | Server pages' focus colour and brand | backend | `src/cosmos/page_style.py`, `tests/test_page_style.py` | none | none | `uv run ruff check src tests && uv run pytest tests/test_page_style.py` | S |
| 19-B | Kit motion parts | web | `web/src/components/ui/Tabs.tsx`, `ui/marker.ts` (new), `ui/EmptyState.tsx`, `ui/EmptyDrawing.tsx` (new), `ui/Satellite.tsx` (new), `ui/arrival.ts` (new), `web/src/lib/live.ts` and `live.test.ts` (new), `web/src/components/CopyButton.tsx` | `web/src/components/ui/index.ts`: the export lines for `EmptyDrawing`, `Satellite`, `useSlidingMarker`, `useArrival`, `useLiveSlot` (first; 14-K and 15-A add theirs after); `ui/kit.test.ts`: the Motion block (first; 14-K, 15-G and 17-E after); `web/src/pages/DevKitPage.tsx`: the Motion section (first; 14-K, 15-A, 17-E and 18-I after); `styles/pages/dev-kit.css`: the Motion section's rules (first; 18-I after) | 19-A | vitest; today's `kit.cjs` on the mock build still passes; a look at `/dev/kit`'s Motion section in both themes at 1280 and 390, with and without reduced motion (tab marker, drawings, sheet closes with focus back, copy width, placeholders; 19-D turns these into `kit.cjs` cases) | M |
| 19-C | Sky, route loading, theme | web | `web/src/components/Sky.tsx` (new), `components/RouteMark.tsx` (new), `components/BrandMark.tsx` (new), `web/src/main.tsx`, `web/src/lib/loading.ts` and `loading.test.ts` (new), `components/ui/Skeleton.tsx`, `components/States.tsx`, `web/src/lib/theme.ts`, `lib/theme.test.ts` | `web/src/mock/server.ts`: the `delay` line (`?mock_slow=1`); `web/src/pages/DevKitPage.tsx`: the brand copy (`:802-808`) becomes `<BrandMark>` with a Loading toggle, after 19-B's section | 19-A; 19-B (the `DevKitPage.tsx` hunk only) | vitest; the mock build in both themes: the twinkle runs in dark at 1280 only, stops on a sample page, nothing under reduce; with `?mock_slow=1` the brand star turns on a route change and glides home; the dev kit's Loading toggle | M |
| 19-D | The context and reduced-motion harness, the motion check | checks-docs | `scripts/browser_checks/motion.cjs` (new) | first checks package (RULINGS order: 19-D, 14-F, 18-J, 15-L, 16-K, 17-F, 19-E; the later ones edit after it). `scripts/browser_checks/theme.cjs`: `checkContext(browser, options)`; `scripts/browser_check.cjs`: context creation through `checkContext`, `motion.cjs` in `REFRESH_CHECKS` (`:44`), the waits at `:1117`, `:1151`, `:1404` removed; `scripts/browser_checks/contrast.cjs`: context creation, `PAGES` and `MOCK_PAGES` exported, the wait at `:917` removed, the sky budget self-test, `motion.css` in `OWNED.A` (`:234`); `scripts/browser_checks/kit.cjs`: contexts through `checkContext` and the Motion cases (§6.3); `scripts/browser_checks/shell.cjs` and `reading.cjs`: context creation | 19-A; 19-B (the dev kit's Motion section); 19-C (the brand mark and the sky that parts 2 and 3 read). Part 2 skips `.mention-state .spinner` until 15-L lands | `node scripts/browser_checks/motion.cjs` and `kit.cjs` on the mock build in four configurations; the existing tour in `browser_check.cjs` passes with every context under reduce; a deliberate `animation: x 1s infinite` added to `motion.css` makes part 2 fail, and a deliberate `transition: opacity 200ms` makes the lint fail | M |
| 19-E | Contract docs | checks-docs | none | last checks package (after 17-F, so after 14-F, 18-J, 15-L and 16-K). `docs/ui.md`: `motion` in the layer list and the ownership table, the "Motion" section, the token rows, `EmptyState`'s `drawing`, the Checks rows; `docs/SPEC.md`: the Motion and detail, Brand, Type and Checks bullets of "v2: UI refresh"; `CHANGELOG.md`: the "Motion and detail" entry | 19-A; 19-B; 19-C; 19-D; 19-F; 17-F | a read against §6.4; `npm run test` still passes (ui.md is not parsed) | S |

Shared files follow RULINGS ("Schema and shared files"): this spec's packages edit only the hunks named above,
each in its own commit, and go first where the table says so. 19-A, 19-B, 19-C, 19-D and 19-F own no file in
common; 19-B and 19-C meet only in `DevKitPage.tsx`, which 19-C edits after 19-B. No package of this spec
edits `web/src/components/ui/Dialog.tsx` or `web/src/styles/ui/overlay.css` (14-K, 15-A and 18-I order their
`overlay.css` hunks among themselves).

### 10.1 What the page specs build with this (seams)

| Spec | Merges after | Uses |
| --- | --- | --- |
| 14 shell, Home, palette | 19-A before 14-B and 14-E; 19-B before 14-K's kit hunks and before 14-B, 14-D and 14-E use `Tabs`, `useSlidingMarker`, `Satellite` and `useArrival`; 19-C before 14-B; 19-D before 14-F | `BrandMark` at 22 px (sidebar) and 18 px (phone bar) (M7); `.nav-marker` placed by `useSlidingMarker(list, "y")` (M9); `dialog.palette`, the account menu, the switcher and `.bell-menu` with M10, the palette a sheet under 720 px (M11); `.side-panel` with M11's exit contract (`data-closing`, `inert`, focus back at once, §2.11); `.app-nav-overlay` with `slide-in-start`, closing at once; the opaque sidebar (§2.3); `data-reading` on the shell root `div.app` from `isReadingPage` (§2.3); `switchTheme` from the account menu, the Menu sheet, the palette and `ThemeToggle` (M18); `scrollbar-gutter: stable` on `:root` in `shell.css`; `Satellite` at 28 in Home's Agents block, by agent activity (§2.2.6); the `.page` arrival on Home and Studies (M2); the empty labels of §2.5 marked 14 |
| 15 threads and agents | 19-A before 15-A; 19-B before 15-A's shared hunks, 15-G, 15-H and 15-I; 19-D before 15-L | `Satellite` with states `working`, `idle`, `away`, `done` at 20 (turns) and 40 (cards, agent page), mapped as §2.2.6; M13 by sending a turn's satellite from `working` to `done`; `useLiveSlot` from `web/src/lib/live.ts` (15's live feed client stays in `web/src/lib/liveStream.ts`); `.arrive-row` (M14); `.leave`, `.check-draw`, `.arrive-fade` (M15); `.prose`, `.serif`, `--lh-prose-14`; `browser_check.cjs:517` becomes `.agent-turn .satellite[data-state=working]` (15-L); a mock agent in `working`; the empty labels marked 15 |
| 16 reports | 19-A before 16-F; 19-B before 16-F and 16-G (drawings); 19-D before 16-K | `.prose.prose-lg` on `.writeup`, `.serif` headings (h1 `--text-32`); the `.page` arrival on each report view (M2); still placeholders (M8); M17 on the group of bars and interval lines, with `.is-drawing` from the observer; `data-reading` on `.writeup` and the image view's main column; the `away` drawing on a deleted page; its routes in 14's `isReadingPage`; a shelf with nothing renders nothing |
| 17 study and blind review | 19-A before 17-E; 19-B before 17-C, 17-D, 17-E's kit hunks and 17-G; 19-D before 17-F | `--text-32` / `--text-40`; the `.page` arrival on the study page (M2); M4 as a facts line, no scale, on evidence dots; M6's static `--glow-star` on `.review-mark-current`; M16 (fill `.arrive-fade` `--dur-140`; old claim `.leave` `--dur-120`; next claim `.arrive-fade` `--dur-140`; results `.arrive` `--dur-200`); a veil lifts at once and nothing arrives; `data-reading` on `.review-frame`, `main.review` and the Write-up tab panel; the `first` and `done` drawings and the labels marked 17 |
| 18 run, sample, lists | 19-A before 18-A and 18-E; 19-B before 18-B to 18-I; 19-D before 18-J | `.arrive-star.arrive-dN` (M3), skipped on a return from a sample; M4 with the readout, no scale; M5 dimming to `.3`; `.star-selected` with `data-live` on the star's mark and `useLiveSlot("star")` from `web/src/lib/live.ts` (M6), `.is-selected` kept on `a.sample-star`; `--glow-star` only, and no `box-shadow` on `.star-selected` in 18's CSS; not-started and running stars drawn still (§2.2.4); `<Satellite avatarSize={20} state={turnSatellite(status)}>` (spec 15's mapping) on the run aside's thread card (§2.2.6); the `.page` arrival on every page it ships; `ItemNotFound` with `away`; the transcript's landed-link and cursor marks in the selection language (§2.6); `data-reading` on the Transcript and Diff panels and the blind transcript; most empty labels of §2.5; `--agent-1`'s new hue (§2.2.2) for `--agent-1-soft` |

**Names settled with the page specs.** Each spec uses the right-hand column.

| Name another spec used | Settled as |
| --- | --- |
| `--dur` for overlays and controls | `--dur-140` (overlays, quick fades), `--dur-120` (controls, fade-outs) |
| `--dur-slide` | `--dur-180` |
| `.app-nav-marker` | `.nav-marker` (RULINGS) |
| `.brand.loading` | `.brand-mark[data-loading]`, set by `BrandMark` itself; 14 only places the mark |
| `--star-glow` | `--glow-star` (one token) |
| Satellite `ready` and the `landed` prop (this spec's draft) | the states `working`, `idle`, `away`, `done`; M13 plays on `working` → `done` (§2.2.6) |
| landing "rises and settles back, about 400 ms" | M13: the flare at full aurora, `ring-land` over `--dur-600`, then no ring |
| `.agent-turn.is-working .agent-orbit` | `.agent-turn .satellite[data-state="working"]` |
| a hovered star or dot scales (to 1.2, or with a tooltip) | M4: no scale; the facts show in a line that keeps its height |
| a header hover "lifts its stars 2 px" | M5: the others dim to `.3`; nothing moves |
| stars `scale(0.6)` → `scale(1)`, 300 ms | M3: opacity only, ≤ 280 ms |
| figure "bars, interval lines and `k/n` labels rise together" | M17: bars and interval lines rise as one group; labels and axes are drawn still |
| blind review mark fill at `--dur-120` | `.arrive-fade`, `--dur-140` |
| "No write-up in this audit" | dropped: the tab becomes Reports (spec 16) |
| "The auditor made no claims in this audit." | "No claims in this audit" |
| "Clear sky." | "Clear sky", no full stop |

Every page package also ticks the polish checklist (§10.2) for each page it ships.

### 10.2 The reviewer's polish checklist (per page)

Tick each for the page, in **dark 1280, light 1280, dark 390, light 390**:

- [ ] At rest nothing moves except the sky's twinkle (dark, wide, not on a reading page) and at most one live
      indicator.
- [ ] Every movement on the page is in the M-list, with its tokens; nothing bounces, glows on a card or button,
      counts up or types out.
- [ ] With reduced motion on, nothing moves and every state still changes and reads clearly.
- [ ] The content arrives once when its data lands; tab switches, refetches and polling do not re-animate it.
- [ ] Loading shows still placeholders shaped like the content, never a spinner page; nothing jumps when the
      content lands (`motion.cjs` gates the page at 0.02; no sideways scrollbar jump).
- [ ] Empty: the right drawing and label from §2.5, with at most one short body line. Error: an `ErrorBox`
      with Retry where it can help.
- [ ] Very long content: long names end in an ellipsis with the full text in a title or on focus; long text
      wraps; nothing is clipped or overlaps; 500+ items do not slow the page.
- [ ] Keyboard only: every control is reachable in reading order, shows the starlight (or ink) ring, and opens,
      closes and returns focus correctly; hover-only actions also show on focus.
- [ ] Hover and focus states on everything clickable, and nothing that looks clickable is not.
- [ ] A ring means focus only: selected and landed things use a fill or the left bar.
- [ ] Every counted number is tabular and aligned; fractions are `k/n`; units are muted.
- [ ] Serif only on authored statements, with a byline; Geist for the UI; Mono for identifiers and counts.
- [ ] Quotes cosmos adds are “ ”; fixed labels use ’ and dashes correctly; no sentence written by cosmos.
- [ ] Hairlines meet; one border where two things touch; icons centred on their text; radii 8 / 14 / 10.
- [ ] Contrast: `contrast.cjs` reports zero failures for the page in all four configurations.
- [ ] Nothing draws the eye without a reason. If unsure, it goes.

## 11. Decisions

- D1. One file, `motion.css`, holds every keyframe and every `animation`; loops exist only inside
  `no-preference`. Reason: a reviewer reads all motion in one place, and reduced motion cannot be forgotten.
- D2. Value-named duration tokens (`--dur-120` …) and role-named periods and easings. Reason: matches the
  existing scales; a page cannot invent a duration.
- D3. The side panel and sheets travel 8 px with a fade, not a full slide. Reason: the brief's travel rule (4
  to 8 px) holds without exception, and a 480 px slide would be the biggest motion in the app.
- D4. Every modal surface (dialog, sheet, menu, palette) closes instantly; only the non-modal side panel
  animates out. Reason: closing should not linger, and a modal's exit would hold focus inside an inert page.
- D5. The focus ring is a bright 2 px starlight outline with no blur. Reason: a box-shadow halo would clobber
  elements' own shadows, and the outline already glows against the ink.
- D6. No glow on status dots, unselected sample stars, sky stars or satellites, although several boards draw
  one. Reason: the brief limits glow to the brand star, the selected star and the focus ring.
- D7. The sky stays still on reading pages and phones, and the shell's `isReadingPage` sets `data-reading`.
  Reason: nothing moves beside text someone is reading; one rule decides both the rail and the still sky.
- D8. Arrival plays on the content when its data first lands (`useArrival`), not on the page frame's mount.
  Reason: a frame that fades in before its data shows an empty fade, then a snap.
- D9. Placeholders appear only after 200 ms, never shimmer, and sit on their own `--skeleton` token. Reason:
  fast loads show nothing; a slow one shows still shapes that read on every ground.
- D10. The brand star turns only for route loads over 300 ms, for at least 600 ms, and glides home; one
  component records navigations and only `Skeleton` registers loads. Reason: quick navigation stays still, and
  the count does not depend on where the mark sits in the tree.
- D11. One live slot, satellite before star, as a pure store. Reason: the brief's "at most one live
  indicator", enforced in one place and testable without a DOM.
- D12. Tabular figures by default on `body`, proportional in authored text. Reason: "tabular figures in every
  counted number" without relying on each page.
- D13. cosmos never converts quotes or dashes in authored text. Reason: quotes are checked against
  transcripts; only cosmos's own marks are typographic.
- D14. The sliding markers write measured values with `style.setProperty`. Reason: no re-render per frame;
  the values are measurements, like the Highlight button's position.
- D15. Removed: skeleton shimmer, the message and range flashes, the project card lift, the smooth scroll to a
  flag. Reason: each loops, moves beside text, decorates or glides without meaning.
- D16. Hover and press colours ease over `--dur-120`. Reason: the brief gives controls 120 to 200 ms; colour is
  not movement, and an instant snap reads harsher.
- D17. `motion.css` is its own last cascade layer. Reason: no page rule can silently remove a glow or an
  arrival, whatever its specificity.
- D18. The top-right nebula is starlight, not aurora teal. Reason: teal means live; the brief wins over the
  boards.
- D19. The selected star's halo twinkles, not the star. Reason: the star never dims below its neighbours, and
  hover and group dimming keep owning its opacity.
- D20. The satellite has four states (working, idle, away, done) and one transient landing, entered only from
  working to done. Reason: the Agents board draws a working, a ready and an away agent; a thread turn needs one
  more, an answered turn with no ring, and only a turn the viewer watched should land.
- D21. A copy button reserves the width of its wider state. Reason: "Copied" must not push its neighbours.
- D22. Layout shift is gated from settle to rest here; the placeholder-to-content shift is each page
  package's gate. Reason: only the page's owner can shape its skeleton.
- D23. `--agent-1` moves from teal to apricot in both themes. Reason: RULINGS moves it off aurora teal, which
  means live; apricot is the one hue the statuses, the auditor and the other five models leave free, and the
  light theme had the same clash.
- D24. M17 moves the bars and interval lines as one group and leaves every text still. Reason: text scaled
  from zero is squashed while someone reads the figure; the marks alone carry "drawn from the logs".
- D25. Any surface may carry `data-reading`, not only the shell root. Reason: the write-up, the blind
  transcript and the run frame also appear inside pages that are not reading pages.

## 12. Open questions

None. The questions that touched this spec (the `--agent-1` hue, clean stars in starlight, the veil and Home's
doors, the run aside's thread card) were settled in RULINGS and are written into the sections above.
