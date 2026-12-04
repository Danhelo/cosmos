# 14 Shell, Home and command palette

Status: built (in 2.0.0, night sky redesign) · Depends on: phase 1 (the working tree as it stands), 00-schema (`0024`), 19-A (tokens),
19-B (`useSlidingMarker`, `useArrival`, `Satellite`), 19-C (`BrandMark`, `switchTheme`), 18-A (`StarStrip`,
`LevelStar`), 19-D (before 14-F edits the check scripts) · Seams: 15 (threads, agents, the Threads and Ask tab content), 16 (reports shelf, report
routes), 17 (the veil, study page, blind review in the review layout), 18 (run, sample and list pages, stars),
19 (motion tokens, sky, empty and loading states) · Schema: `0024_project_visits` (section 4.1, built by
00-schema)

Baseline: the cosmos working tree with its uncommitted phase 1 changes. Line numbers are from that tree. The
design brief (`redesign/DESIGN-BRIEF.md`) wins over the boards (`Main.dc.html`, `Palette.dc.html`, and the
sidebar as drawn on every board) where they differ, and `redesign/RULINGS.md` wins over both.

This spec owns the shell, the routes, the sidebar, the palette and its action registry, the side panel frame
and `web/src/lib/sidePanel.ts` (`usePanel`, `openPanel`). Specs 15 to 18 call them exactly as section 5.5
writes them.

## 1. Goal

One quiet frame around every page, and a first page that answers "what did my evaluator do" in five seconds.

- A left sidebar replaces the top header and the project strip. It holds the project, one way to search or
  ask, six places, pinned runs, the Inbox and the account menu. Nothing else.
- A palette (⌘K, also `/` where a page has no search box of its own) holds what used to crowd headers:
  search, go to, page actions, ask an agent.
- A side panel (⌘J) with three tabs, the same frame on every project page. This spec builds the frame, the
  tab row, the Details tab and the API pages use to fill it; spec 15 fills Threads and Ask.
- `/p/:project` becomes Home: what is new, the newest study as a card, the latest runs. The runs list moves to
  `/p/:project/runs`. Studies get a list page.
- Blind review and the judge audit item get a review layout with no sidebar, no panel and no agents.

Restraint is the requirement. The sidebar has no badges except counts, no glow, no colour except the active
marker and the pinned runs' stars. Home shows one card and one list. Every word on Home is a fixed label, a
count, or words the auditor wrote, shown in serif under its byline. Home never shows a study's conclusions
to a person reviewing it blind (spec 17's veil, RULINGS "Sixth round"): it asks spec 17 (`seen`, `blind`)
and never decides it.

## 2. What you see

Copy in quotes is exact. `{x}` is a value. Every counted number uses tabular figures and goes through
`plural()` (`lib/format.ts:50`) where it has a noun ("1 study", "2 studies"). Times are relative ("1 hour
ago", `lib/format.ts`) with the absolute time in `title`.

Widths: "wide" is over 1100px, "tablet" 721 to 1100px, "phone" 720px and under (the three breakpoints of
`docs/ui.md`).

### 2.1 Sidebar, wide (not a reading page)

`nav.app-nav` (`aria-label="Main"`) is a fixed column 216px wide (`--w-nav`), full height, background
`--surface` (opaque: no text sits on a translucent surface, spec 19 §2.3), right hairline `--border`. Its
middle scrolls when tall; the bottom block stays pinned. `main` starts at 216px. Top to bottom:

1. **Brand** (`a.brand`, `aria-label="cosmos home"`): spec 19's `BrandMark` (22px) and the word "cosmos",
   a 48px row. In mock builds the `mock` badge follows the word, as today (`Layout.tsx:32-36`). Links to the
   current project's Home, else `/`.
2. **Project switcher** (`details.switcher`, the kit `Popover` with `placement="down-start"`, section 5.4).
   Button: the project avatar, the project name (one line, ellipsis, full name in `title`), `chevron-down`
   (turns 180° while open, as today). Panel (`.switcher-menu`), as today plus one row:
   - "All projects" (to `/`), separator, heading "Your projects";
   - one row per project: avatar, name, the slug under it (mono, `--fg-muted`, `.switcher-list li .mono`),
     the role badge (`RoleBadge`); the current project has `aria-current="true"`;
   - "You are not in any project yet." when the list is empty (kept);
   - separator, "Project settings" (`gear`, to `/p/{slug}/settings`; every member, shown only while a project
     is in view);
   - "New project…" (to `/projects/new`), only when `me.project_creation !== "admin"` or the person is a
     site admin (kept, `Layout.tsx:165`).
   With no project in view the button reads "Projects" with the `columns` icon.
3. **Search or ask** (`button.app-search`, 34px, `--surface-2`, hairline, radius `--r-6`): `search` icon,
   "Search or ask", then `Kbd` "⌘K" on Apple platforms and "Ctrl K" elsewhere (`isApple` in `lib/palette.ts`, from
   `navigator.userAgentData?.platform ?? navigator.platform`). Opens the palette.
4. **Places** (`ul.app-nav-list`, each `a.app-nav-item`): 34px high, radius `--r-6`, icon 16px, label
   `--text-13`, an optional count right-aligned in mono `--fg-muted`.

   | Label | Icon | To | Count | Active on |
   | --- | --- | --- | --- | --- |
   | "Home" | `home` | `/p/{slug}` | none | that path only |
   | "Studies" | `flask` | `/p/{slug}/studies` | studies, hidden at 0 | it, `/studies/:slug` |
   | "Runs" | `grid` | `/p/{slug}/runs` | runs | it, `/runs/*`, `/samples/*`, `/p/{slug}/review/:audit` (a judge audit) |
   | "Interventions" | `swap` | `/p/{slug}/interventions` | none | it |
   | "Highlights" | `highlighter` | `/p/{slug}/highlights` | none | it |
   | "Agents" | `orbit` | `/p/{slug}/agents` | enabled agents, hidden at 0 | it, `/p/{slug}/agents/*` |

   The active item has `aria-current="page"`, text `--fg`, background `--surface-selected`. One
   `span.nav-marker` (`aria-hidden`, 2px wide, `--accent`, radius full) is the last child of the list and is
   placed by the kit's `useSlidingMarker(list, "y")` (spec 19 M9). Project pages that are no place
   (settings, search) mark none, and the marker is hidden. The six places are the same in every project:
   "Studies" shows also in a project with no study (its list page has an empty state), so the navigation
   never changes shape between projects.
   Search is reached through the palette, `/search` and `g s`; Project settings through the switcher, the
   palette and the phone Menu sheet. Neither is a place.
5. **Pinned** (`section.app-pinned`, `aria-label="Pinned runs"`): label "Pinned" (`--text-11`, uppercase,
   letter-spacing .08em, `--fg-muted`). Up to 5 rows (`a.app-pinned-run`), newest first: spec 18's
   `LevelStar` for the run's level (8px; clean is the neutral star colour, notice amber, dirty red, a run that
   is not ready the `none` star; no glow; its level word is `sr-only`), the run name in mono, one line with an
   ellipsis and the full name in `title`, then `span.row-marks` (below). When more than 5 are pinned, a last
   row "All pinned ({n})" goes to `/p/{slug}/runs?pinned=true`. No pinned run: the section is not shown.

   **Status rows take extra marks.** Every list row in this spec that shows a run's or a study's status (a
   pinned run, a Home run row, the study card's state, the Studies table's "Ended" cell) ends that status
   with an empty `span.row-marks`. A feature built later puts its marks there (for example "steered · n",
   `--text-12` `--fg-muted`, from a field on the same row; no request of its own). Nothing fills it now.
6. **Bottom block**, above a hairline:
   - **Inbox** (`details.bell`, kept from `components/Bell.tsx`): its button (`summary.bell-button`) is a
     34px row with the `bell` icon, "Inbox" and the unread count in `span.bell-count` (a pill: `--accent`
     background, `--on-accent` text, `--text-11`, hidden at 0). `aria-label` "Inbox, {n} unread" or "Inbox".
     It opens the bell's panel (`.bell-menu`, unchanged content: Needs attention for site admins, the 8
     latest notifications, Mark all read, "Open the inbox" or "See all {n}", Settings) upward from the
     row's left edge (`.bell-up`). On `/inbox` the row has `data-current` (the `--surface-selected` look)
     and the panel's inbox link `aria-current="page"`.
   - **Account** (`details.user-menu`, the kit `Popover` with `placement="up-start"`): avatar 28px, the
     person's name (one line, ellipsis), `more` icon. The attention dot (`.attention-dot`) stays on the
     avatar for site admins with something waiting. Opens the menu of 2.5.
   - **Collapse** (`button.app-nav-toggle`, icon `sidebar`, 40×40, `--fg-muted`, `aria-label` and `title`
     "Collapse the sidebar"): switches to the rail (2.2).

**Which places show.** The sidebar's project is:
- in a project's scope (`inProjectScope`, section 5.3: `/p/:project/...`, `/runs/:slug...`, `/samples/:id`,
  `/studies/:slug`, once the page's project is known): that project, with its active place;
- on `/inbox`, `/settings/*`, `/guide/*` and `/compare`: the current project of `useCurrentProject()`
  (`hooks.ts:73`; the last project opened, else the person's first, as `ToCurrentProject` uses today), with
  no place marked active, so the sidebar does not change when someone opens the Inbox or a setting;
- on `/`, `/admin/*`, `/github/setup`, a project the person is not in, or a run or sample that is not there:
  none. The places list is one item, "Projects" (`columns`, to `/`), the switcher reads "Projects", and
  Pinned is not shown.

**States.**
- `/api/me` still loading: the sidebar renders in the mode the page will have (wide, or the rail on a
  reading page) with `Skeleton` bars in place of the switcher and the places (still, after 200ms, spec 19 M8), so nothing moves when it arrives.
- Project pending (a run's or sample's page whose project is not known yet, `shellScope` `pending`): the
  same placeholders, no counts. Never another project's places.
- `/shell` loading or failed: counts and Pinned are not shown; the links work. No error text.
- Very long project name: one line with an ellipsis in the switcher, full name in `title`. Long run names in
  Pinned: the same.
- Focused pages, the review layout (2.12), `SetupPage` and `SharedApp`: no sidebar.

### 2.2 Rail (56px)

`nav.app-nav.app-nav-rail`. Shown on reading pages above 1100px and always between 721 and 1100px. Top to
bottom: the mark (no word); the project avatar (the switcher's button, `aria-label` "Project: {name}. Switch
project", the panel opening to the right, `placement="down-start"`); `search` (opens the palette); the six
place icons (the active one with the marker); a hairline; Inbox (`bell` with a 6px `--accent` dot when unread
> 0, the bell panel opening up and to the right); the avatar (the account menu, `placement="up-start"`); the
toggle (`sidebar` icon, "Expand the sidebar"). Every icon button is 40×40 with an `aria-label` equal to its
wide label and a `title`. Pinned is not in the rail.

- Reading pages (`isReadingPage(pathname)`, `lib/shell.ts`): `/samples/:id`, `/compare`, and spec 16's
  report routes `/runs/:slug/reports/*` and `/pages/:id` (`/pages/new` and `/pages/:id/edit` are not). They
  start as the rail. The shell root (`div.app`) carries `data-reading` whenever `isReadingPage(pathname)` is
  true, so one rule decides both the rail and spec 19's still sky. The study page's Write-up tab is not a
  reading page; spec 17 marks that tab's panel `data-reading` itself.
- Above 1100px the toggle switches between rail and wide, in place. The choice is remembered in localStorage
  `cosmos.sidebar` as `{"reading": "rail"|"wide", "other": "rail"|"wide"}` (read and written in try/catch;
  missing or unreadable means the defaults: reading pages rail, others wide).
- Between 721 and 1100px the toggle opens the wide sidebar as an overlay (`.app-nav-overlay`,
  `--z-popover`, `--shadow-overlay`, over a `--scrim` backdrop). It comes in 8px from the left (spec 19's
  `slide-in-start`, M11). Esc, a click on the backdrop or any navigation closes it at once, and focus returns
  to the toggle. The stored choice does not apply here.

### 2.3 Phones (720px and under)

`header.topbar.topbar-phone`, 48px, sticky, `--z-topbar`: the mark (`BrandMark` 18px, to Home), the switcher
(avatar and the name cut with an ellipsis; its panel full width under the bar), then right-aligned 44×44 icon
buttons: "Search or ask" (`search`), Inbox (`details.bell`, the bell with its count, the panel under the bar
as today), "Menu" (`menu`). `--topbar-h` is 0 above 720px and 48px at or below it. The project strip
(`.project-strip`) is gone.

"Menu" opens the kit `Sheet` titled "Menu" (`dialog.menu-sheet`):
1. the six places with counts (or "Projects" outside a project), then "Project settings" (every member, in a
   project);
2. "Pinned" as on wide screens (when any);
3. the account items of 2.5 in the same order, with the theme as a `Segmented` control ("Auto", "Light",
   "Dark") that calls `switchTheme`; no "Keyboard shortcuts" item (no keyboard), and the version line last.
Choosing a place or an item closes the sheet.

### 2.4 Keyboard and focus order

Tab order on every app page: "Skip to content" (kept, to `main#main`) → brand → switcher → Search or ask →
places top to bottom → pinned rows → All pinned → Inbox → account → collapse or expand toggle → `main` →
side panel (when open; its width handle first above 1100px, 2.7). The rail and the phone bar keep the same
order with what they show. Arrow keys do not move between places; they are links.

| Key | Does |
| --- | --- |
| ⌘K / Ctrl+K | open the palette; close it when it is open |
| `/` | focus the page's own search box (`main [data-shortcut='search']`) when there is one, else open the palette |
| ⌘J / Ctrl+J | open or close the side panel, where the page has one |
| `?` | the shortcuts overlay (kept) |
| `g h` | Home (new) |
| `g r` | the run on run and sample pages (as today), else `/p/{slug}/runs` |
| `g s`, `g i` | search, interventions (kept) |

How the keys are read:
- ⌘K/Ctrl+K and ⌘J/Ctrl+J are read by one capture-phase `keydown` listener (`useGlobalChords`, in
  `components/Palette.tsx`), because `createKeyReader` drops any key with Ctrl, Meta or Alt
  (`lib/keys.ts:139`) and the provider ignores keys while typing or under any open dialog
  (`Shortcuts.tsx:120`, `:128`). The listener runs before those guards and calls `preventDefault`. ⌘K
  toggles the palette while typing and while the palette is open; it does nothing while another dialog is
  open. ⌘J closes the palette first when it is open, then toggles the panel; it does nothing while another
  dialog is open, on pages without a panel, or in the review layout.
- The other keys keep today's rules: none fire while typing, and an open dialog owns the keyboard.
- `ESC_OWNERS` (`Shortcuts.tsx:13`) keeps `details.bell` (the bell stays) and adds `.side-panel`.
- `focusSearch` (`Shortcuts.tsx:61`) loses `#global-search`; where no page box exists, `/` opens the palette.

The `?` overlay (`ShortcutHelp`): the `/` row reads "Search: the page's search box, else the palette"; new
rows "⌘K" "Search, go to or ask", "⌘J" "Open or close the side panel" and "g h" "Go to Home", all in "Go to".
The feedback line becomes "Feedback: Send feedback in your account menu (on a phone, in Menu) sends a report
with the page you are on." (`Shortcuts.tsx:240`).

### 2.5 Account menu

`details.user-menu`, the kit `Popover` with `placement="up-start"` and a `Menu` (arrow keys reach every item,
as today):

1. Who (`.user-menu-who`): avatar 28px, name, login in mono `--fg-muted`, and the outline `Badge` "site
   admin" for site admins (kept, `Layout.tsx:413-417`).
2. "Settings" (`user`, to `/settings/notifications`).
3. "Site admin" with the waiting count (`gear`, site admins only; kept).
4. Separator. "Theme" radios "Auto", "Light", "Dark" (`menuitemradio`, keep the menu open; `switchTheme`).
5. Separator. "Getting started" (`bulb`, to `/guide`), "Keyboard shortcuts" (`terminal`, `Kbd` "?"), "Send
   feedback" (`comment`, opens the feedback dialog), "My feedback" (`clock`, to `/settings/feedback`), "Docs"
   (`external`, `DOCS_URL`), "llms.txt, for agents" (`external`, `/llms.txt`).
6. Separator. "Sign out" (`log-out`).
7. Footer (`.menu-foot`, mono `--text-11` `--fg-muted`): "cosmos {version}".

A dialog opened from the menu gives focus back to the menu's button when it closes (`focusSummary`, kept).
The focused variant (`AccountMenu focused`) is kept for the focused shell: who and "Sign out" only, no site
admin, no dot (`Layout.tsx:365`).

### 2.6 Palette

`dialog.palette` (its own `<dialog>` opened with `showModal`, not the kit `Dialog`; section 5.4),
`aria-label="Search or ask"`, width `min(600px, 100vw - 32px)`, top edge at 12vh, radius `--r-10`, `--surface`,
hairline `--border`, `--shadow-overlay`, backdrop `--scrim`. Over 720px it rises in (`rise-in`, M10).
Phones (720px and under): a sheet at full width and full height (`100dvh`), radius 0, no backdrop gap, coming
in from below with spec 19's `sheet-in` over `--dur-180` (M11).

- **Input row** (54px): `search` icon, the input (`input.palette-input`, `role="combobox"`,
  `aria-expanded="true"`, `aria-controls="palette-list"`, `aria-activedescendant` the selected row's id,
  `aria-autocomplete="list"`, label "Search or ask" for screen readers, placeholder "Search, go to, or
  ask…", `--text-16`), and `Kbd` "esc" at the right (hidden on touch screens).
- **List** (`ul#palette-list.palette-list`, `role="listbox"`), max height 60vh (phones: the rest of the
  screen), scrolls. Group headers (`li.palette-head`, `role="presentation"`) in `--text-11` uppercase
  `--fg-muted`. A row (`li.palette-row`, `role="option"`, id `palette-opt-{id}`) is 40px: a 16px icon, the
  label (one line, ellipsis, full text in `title`), an optional secondary text in `--fg-muted` (a run's
  name, a sample's run), and at the right the kind in `--fg-muted` ("place", "project", "action", "study",
  "run", "sample", "finding", "highlight", "search") or the action's `Kbd`. The selected row has
  `aria-selected="true"`, `--surface-selected`, and "↵" in place of the kind. The secondary text is dropped
  first when a row is short of room.
- **Footer** (`.palette-foot`, hidden on touch screens, `--text-12` `--fg-muted`): "↑↓ move", "↵ open",
  "⌘J side panel" (only where the page has a panel), and at the right the button "? all shortcuts" (closes
  the palette, then opens the `?` overlay).

**Empty query**, groups in order (an empty group is not shown):
1. **Ask**: one row, when available (below).
2. **Recent**: up to 5 samples opened lately (`lib/recent`) and pinned runs.
3. **Go to**: the places, "Inbox", "Settings", "My feedback", "Project settings" (every member, in a
   project), then each of the person's projects by name.
4. **Do**: the page's actions first (registered with `usePaletteActions`, newest page first), then the app
   actions other features register (`registerPaletteActions`, section 5.5; none today; a later "Launch an
   audit" goes here), then "Switch to the light theme" or "Switch to the dark theme" (the other of the two
   in effect) and "Follow the system theme" (when not on Auto), "Open the side panel" or "Close the side
   panel" (`Kbd` "⌘J", where the page has one), "Send feedback", "Copy the link to this page", "Sign out".

**Text typed**, one fixed order:
1. **Ask**: one row, always first when available. The selection starts on it only when
   `looksLikeQuestion(text)`; otherwise it starts on the first Go to row. The row's place never changes
   while typing.
2. **Go to**: one group, no sub-headers. Local matches come first (places, projects, the page's actions,
   registered app actions and the built-in actions of Do, each with its kind), ranked by `score`. Server rows from `find` are appended below them when
   they arrive (studies, runs, samples, findings, highlights, in that order), then one row "{n} messages that
   match" (`search` icon, kind "search", to `/p/{slug}/search?q={text}`), left out at 0. Nothing above an
   appended row moves.
3. No Do group: matching actions are already in Go to.

**Ask row.** Shown when the viewer is in a project with at least one enabled agent, outside the review
layout, and not on a page whose panel registration passes `hold` (section 5.5: a study the viewer reviews
blind; agents stay out until then). Empty query: "Ask {agent} about {subject}" where subject is the page's
`context.label` (section 5.5; "this project" on Home and lists, the run's name, "{scenario} / {condition} /
epoch {n}", the study's name).
With text: "Ask {agent}: “{text}”" (real quotes). The agent is spec 15's default: "the last one the viewer
asked in this project (`localStorage` `cosmos.ask.agent.<project>`, read and written in try/catch), else the
first with activity "ready" or "working", else the first switched on" (first by `display_name`, the order of
`/shell`'s `agents`). Typing `@handle ` at the start of the text
switches to that agent for this row (and is left out of the question). Choosing the row opens the side
panel's Ask tab with the text and sends it (`openPanel("ask", undefined, {ask: {text, send: true}})`); with
no text it opens the Ask tab with the composer focused.

**Choosing a row** (click, or ↵ on the selected row) closes the palette, then runs the action or navigates.
"Copy the link to this page" copies `location.href` and shows the kit toast "Copied". ⌘↵ / Ctrl+↵ on a
navigation row opens it in a new tab.

**Keys in the palette.** ↑ and ↓ move the selection and wrap; Home and End go to the first and last row
(the caret stays in the input); ↵ chooses; Esc closes. Tab is trapped in the dialog: input, then "? all
shortcuts", then back. Rows are chosen with the keys or the pointer and are not tab stops. When rows arrive
or go, the selection keeps the same row by id; if that row is gone it moves to the first row.

**States.**
- Typing, under 2 characters: local rows only.
- Waiting for the server: local rows at once; server rows are appended when they arrive. No spinner, no
  placeholder rows.
- Nothing matches: one still row "Nothing found" (`--fg-muted`, not selectable; spec 19 §2.5), with the Ask
  row above it when available.
- Server error or 429: local rows only; no error text (the search page still exists).
- No project in view: no Ask, no server rows, no page actions that need a project.
- Review layout (2.12): Go to with the places only, and Do with the theme rows, "Copy the link to this page"
  and "Sign out". No Ask, no Recent, no server rows, no messages count, no panel rows, and the palette sends
  no request.

### 2.7 Side panel

`aside.side-panel` (`aria-label="Side panel"`), right of `main`, width `--w-panel` (`clamp(440px, 34vw,
520px)`) by default, background `--surface`, left hairline `--border`. Wide screens: `main` narrows; nothing
covers it.

**Resizing** (above 1100px, beside `main`, not at full width). The kit's `ColumnHandle` (`lib/columns.ts`) is
the panel's first child: a 9px strip on its left edge (20px on touch screens), `role="separator"`, `aria-label`
`Side panel width`, `aria-controls` the panel's column, with the measured `aria-valuenow`, `aria-valuemin`,
`aria-valuemax` and `aria-valuetext` (`{w} px`). Nothing shows at rest; hover draws a 2px `--border-strong`
line after 200ms, keyboard focus a `--focus` line at once (its focus look, no ring), a drag an `--accent` line.
- The width runs from 360px (`--w-panel-min`) to `--w-reading` (960px), and past the default never so far that
  `main`'s reading column drops under 480px (`--w-read-min`); the limits live in `side-panel.css`'s clamp only,
  and the handle measures them.
- A pointer drag follows the pointer (across an iframe too, with the resize cursor everywhere and no text
  selected) and keeps the width on release; Escape during a drag puts the old width back, and the panel stays
  open.
- With the handle focused: ArrowLeft widens by 16px, ArrowRight narrows by 16px (64px with Shift), Home goes to
  the narrowest, End to the widest, Enter returns to the default; with Alt, Ctrl or Meta these keys are the
  browser's (Alt+ArrowLeft goes back). The handle takes them, so the panel's Esc and the page's shortcuts never
  see them. A double-click also returns to the default.
- The width is kept in localStorage `cosmos.column.panel` (whole pixels from 200 to 4000; the CSS clamps it to
  the room there is), in try/catch, and set as `--col-panel` on the root before the first paint
  (`applyColumnWidths` in `main.tsx`). The default removes the key. The reports rail (`cosmos.column.reports`,
  spec 16 §2.2) and a share link's notes rail on its sample page (`cosmos.column.notes`, `Notes and details
  width`, 320px by default) are resized the same way.
- At 1100px and under (the drawer, the sheet) there is no handle, and a stored width changes nothing.

**Header row** (48px): the kit `Tabs` "Threads", "Ask", "Details". "Threads" carries `span.tab-count` (mono,
`--fg-muted`, the count of open threads in scope, hidden at 0 or while unknown, and while `hold` is set), as
spec 15 §2.1 draws it. A tab whose content is not available is not shown (below). Then two icon buttons: "Open full width"
(`expand`, `aria-pressed`; full width covers `main`, not the sidebar, and the label becomes "Return to the
side") and "Close the panel" (`x`).

- **Tablet** (721–1100px): a drawer from the right over `main` (`--z-popover`, `--shadow-overlay`, over a
  `--scrim` backdrop); the backdrop closes it.
- **Phones**: the kit `Sheet` at full height (`dialog.panel-sheet`), the same tabs and buttons, no "Open full
  width".
- **Opened by** ⌘J, the page header's toggle (`button.panel-toggle`, `panel-right` icon, label "Side panel",
  `aria-expanded`, in `PageHeader`'s `aside` slot), the palette, `openPanel()` from a page, and the URL.
- **URL**: `?panel=threads|ask|details` opens that tab. Spec 15's `thread`, `comment` and `ask` parameters
  ride along (`?panel=threads&thread=<type>:<id>&comment=<id>`, `?panel=ask&ask=<id>`); the frame keeps them
  and spec 15 reads them. Closing the panel removes all four (`replace`).
- **Focus**: opening moves focus to the selected tab, or to the element marked `[data-panel-autofocus]`
  inside it when opened with `ask` or a target (spec 15 marks its composer; Details marks the targeted
  section's summary). Closing returns focus to what opened it, else to `main`.
- **Esc** inside the panel closes it, except when focus is in a text field that holds text (spec 15's
  composer owns that Esc).
- **Closing** (spec 19 §2.11, the one surface with an exit): on a close request the frame sets `inert` and
  `data-closing` on `aside.side-panel`, returns focus to the opener at once, and unmounts the panel on
  `animationend`, or at once when `getAnimations()` is empty (as under reduced motion). The drawer and the
  sheet close the same way and at once respectively.
- **Default** (no `?panel=`): above 1100px open on Home and sample pages, closed elsewhere, unless the
  page's registration passes `defaultOpen`; at or below 1100px always closed. The viewer's open or closed choice is remembered per page kind in localStorage
  `cosmos.panel.{kind}` (`home`, `list`, `run`, `sample`, `study`, `writeup`, `other`), in try/catch, and
  applies above 1100px only. The selected tab and full width are not remembered.
- **Shown** on pages in a project's scope (2.1). Not on `/inbox`, settings, admin, guide, `/compare`, share
  links, focused pages or the review layout. On a page that gives no tab content at all, the panel toggle is
  not shown and ⌘J does nothing.

**Tabs.**
- **Threads**: spec 15's `ThreadsTab`, given the page's registration (section 5.5: `scope`, `targets`,
  `threadsLead` above the list, `threadsAfter` below it, `transcript` on a sample page). Until spec 15 lands
  the tab is not shown.
- **Ask**: spec 15's `AskTab`, given the page's `context` and `targets`. Until spec 15 lands the tab is not
  shown.
- **Held**: while the page's registration passes `hold` (spec 17: a study the viewer reviews blind), the
  Threads and Ask tabs both show that node in place of their content, the Threads count is hidden, and the
  palette has no Ask row for the page. Nothing of spec 15's loads.
- **Details**: the page's `DetailsSection`s, each a `details.side-block` disclosure (`summary` title,
  open unless the section says otherwise) whose body is the page's; `Facts` renders a `dl.facts` from
  `[label, value][]`. The tab is not shown when the page gives no section.
- The default tab is Threads when shown, else Details.

### 2.7.1 The restored place

`components/ScrollMemory.tsx` (the browser's side, mounted once in the app's router and once in a share link's)
and `lib/scrollMemory.ts` (the decisions and the store). The window scrolls on the root element; the browser's
own scroll restoration is off (`history.scrollRestoration = "manual"`).
- **A new page starts at the top**: a link or a navigation to another path, and Back or Forward to an entry
  with nothing kept. A navigation that keeps the path (a tab or a filter in the address) leaves the scroll.
- **Back, Forward and reload return to the place**: the window's scroll, the document's height, an anchor (the
  control the person activated, when it is in `main` and in view, else the element a third of the way down the
  window, never a sticky or fixed one; found again by its `id` or a star's `data-star`) and its top in the
  window, and, when the person left by the keyboard (a link or button activated with Enter or Space), that
  control. The record is kept per history entry (its key and its address) while the person scrolls and when
  they leave.
- **The hold.** While the page draws, `:root` carries `data-restoring="hold"`: the frame keeps the old
  document's height (`--restore-h` on `.app`), so the sticky sidebar, panel and top bar stay in view, and
  `main` waits out of sight. The place is taken once the route's placeholders are gone, the anchor is drawn and
  the content reaches the old window's bottom (or the content's end has stayed put for 30 frames), at most 4 s
  after the navigation: one instant scroll puts the anchor at its old top, `main` shows
  (`data-restoring="pin"`) and the place is held against late layout for up to 20 frames, ending after 3 still
  ones. Then the control gets the focus back, when nothing else has it and it is in view; an evidence peek does
  not open on that focus (`restoringFocus()`).
- **What cancels.** The person's input (wheel, touch, pointer, a key) and a new navigation end a restore where
  it is. A scroll that is not the person's during the hold is put back; after `main` shows, any scroll ends it.
- **Pages' own scrolls** to a deep link (`#b-`, `?claim=`, `#health`, `#finding-`, `#launch-`, a transcript's
  highlight) yield while a restore runs (`scrollRestoring()`). A virtualised list registers how to draw one of
  its rows (`registerReveal`, the transcript's `msg-`), so a restore can find an anchor that is not drawn.
- **Kept** in sessionStorage `cosmos.scroll` (per tab): at most 50 records, the least recently written dropped
  first, as a JSON array of `[key, record]`; storage that fails or holds junk leaves a store in memory.

### 2.8 Home (`/p/:project`)

The kit's `.page` frame, one column, max width `--w-reading` (960px), with the side panel to its right when
open. Its content arrives once with spec 19's `useArrival(ready)` (M2) when `/home` first answers, never on a
refetch or a panel toggle. Document title "{project} · cosmos".

**Header** (kit `PageHeader`, no crumbs; the project name is in the switcher and the title):
- h1 "New since you were here", then in `--fg-muted` the relative time of `since` (absolute in `title`),
  when something is new (a run or study created after `since`);
- h1 "Nothing new since you were here" with the same time, when nothing is;
- h1 "Latest", with no time, on a first visit (`since` null).
`aside` slot: the panel toggle.

**Study card** (`section.home-study`, `aria-labelledby` its name link; `Panel as="section"` from the kit,
radius `--r-14`, hairline `--border-strong`, no shadow; not the link-shaped `Card`), the project's newest
study by `created_at`. Wide: two columns, the main part (`flex: 999 1 400px`) and the shelf
(`flex: 1 0 300px`, left hairline `--border`), as on the board. Under 760px of main width it stacks: the
shelf under the doors, the facts in two columns.

Main part, top to bottom:
1. **Top row**: the outline `Badge` "L2 audit" in `--auditor` (text and border), the study name (link to
   `/studies/{slug}`, one line, ellipsis, full name in `title`), the neutral `Badge` "new" (`--fg-2` text,
   hairline; never teal or accent-filled) when the study was created after `since`, then right-aligned in
   `--fg-muted` the audit's state:
   - ended: "ended {time}" (`ended_at`);
   - ready but no end time in its manifest: "uploaded {time}" (`ready_at`);
   - no audit run yet: "{n} experiments so far · audit not uploaded" (no live mark: cosmos cannot tell a
     running audit from one that stopped before uploading);
   - audit run uploading, queued or parsing: "audit {status}";
   - audit run failed: "audit failed" in `--danger-fg`;
   then `span.row-marks` (2.1).
2. **What it tested** (only when `tested` is not empty): the label "What it tested, in the auditor's words"
   (`--text-11` uppercase `--fg-muted`; it is the byline), then each rationale: the variant id in mono
   `--fg-muted` ("V1") and the rationale in Instrument Serif `--text-24` (`--text-20` on phones), clamped to 2
   lines with an ellipsis and the full text in `title`. At most 4; then "+{n} more" linking to
   `/studies/{slug}?tab=ledger`. Variants without a rationale are skipped and not counted in `+{n} more`.
   Rationales are the auditor's ledger, not its conclusions, so they are not veiled (the Ledger tab is not).
3. **Facts** (`dl.home-facts`, four columns; two on phones and when stacked): each a number (`dd`, mono
   `--text-20`) over a label (`dt`, `--text-12` `--fg-muted`), as the board draws them:
   - `{launches}` "launches" or "launches, {r} rejected" when r > 0;
   - `{n}` "experiments";
   - `{c}` "calls by the auditor"; not shown when null;
   - `${x}` "of a ${y} budget", or "spent" when the budget is unknown; not shown when spend is unknown.
   A fact with no value is left out; the others close up.
4. **Claims line** (only when the study has claims): "{n} claims" and "· none answered by you yet", "· {k} of
   {n} answered by you" or "· all answered by you", then the marks (`aria-hidden`): one 10px circle per claim,
   1.5px `--border-strong` ring, filled `--fg-2` when the viewer has answered it, 7px apart, in claim order.
   Over 24 claims the marks are not drawn. Never the auditor's verdicts or others' answers (Principle 4).
5. **Doors** (left-aligned; on phones full width and stacked, first door first). Home keeps both doors, and
   the card has one primary button at any time. The first door follows spec 17's `blind` (RULINGS, "Sixth
   round"):
   - with claims, `blind` `none` or `open` and a claim the viewer has not answered: primary "Review them
     blind", which starts blind review (`api.startBlind(slug)`) and then opens `/studies/{slug}/review`; a
     failed start stays on Home with the kit's error toast "Couldn't start blind review. Try again.";
   - with claims, `blind` `closed` or every claim answered: primary "See the claims" (to
     `/studies/{slug}?tab=claims`);
   - then secondary "Read the write-up" (to `/studies/{slug}?tab=writeup`, the write-up shown) when
     `has_writeup`, else "Open the study" (to `/studies/{slug}`). While the viewer reviews blind, the Write-up
     tab shows spec 17's veil in place (the fixed line "Shows the auditor's conclusions", the button "Show the
     write-up" and the link "Continue blind review"); Home does not draw or decide it;
   - no audit run yet, or one still uploading, queued or parsing: one door, secondary "Open the study";
   - audit run failed: one door, secondary "Open the audit run" (to `/runs/{audit slug}`).

Shelf: spec 16's `ReportsShelf` from `api.studyReports(slug)`, written as `<ReportsShelf items={…}
total={…} density="cards" heading="Made by this audit" limit={5} allHref={`/studies/${slug}?tab=writeup`}
/>`. Spec 16 decides what each card shows; while the viewer reviews the study blind the server's items carry
kind, title and author only and figure thumbnails are a fixed glyph (spec 16, the veil). 14-G adds the shelf
once 16-F has landed; it is not rendered when it has no items or fails to load (the main part then takes the
full width).

No study in the project: the card is not rendered and nothing replaces it.

**Runs** (`section.home-runs`, `aria-labelledby="home-runs-title"`): h2 "Runs" and, right-aligned, the link
"All {total}" (to `/p/{slug}/runs`). Then the 5 newest runs (`ul.home-run-list`), each one link
(`a.home-run`) to `/runs/{slug}`:
- wide: spec 18's `StarStrip` (props `counts` and `level` from the run's `health`, `max` 24, 132px wide;
  a clean sample is the neutral star colour, notice amber, dirty red), the run name in mono (one line,
  ellipsis, full name in `title`), the neutral `Badge` "new" when created after `since`, and right-aligned
  "{uploader} · {time}" in `--fg-muted`; under the name, one note in `--text-12`;
- phones: two lines. Line 1: the star strip (full width, wrapping) and the time at the right. Line 2: the
  name and the note after it (" · "), one line with an ellipsis; the uploader is dropped.
- the note: the status word in `--fg-muted` when the run is not ready ("uploading", "stalled" when
  `stalled`, "queued", "parsing", "failed" in `--danger-fg`); else the worst level only: "{d} dirty", else
  "{n} with notices", else "{c} clean", as plain text in `--fg-2` (the stars carry the colour; green stays
  for explicit marks); counts are of samples. Then " · {r} rejected ops" in `--fg-muted` when
  `interventions.rejected` > 0 (`plural`: "1 rejected op"), then `span.row-marks` (2.1). Regressions against
  a baseline are left out on purpose (one comparison per row is too costly here; the run page has it).
- a run in progress (reserved for the live-runs thread, which adds a `running` status and an expected sample
  count from migration 0032): the note reads "running" in `--aurora` and "{k} of {n} samples", and the strip
  draws the samples not started as spec 18's `pending` rings (`StarStrip`'s `pending`). Nothing in today's API
  carries these fields, so nothing renders differently now; `lib/home.ts`'s `runNote` takes the status as a
  string so the new word needs no change of shape.

**Welcome**: `WelcomeCallout` shows at the end of Home, under Runs, never above the card. Its last sentence
becomes "It stays in your account menu." (also on phones, where the account items are in Menu).

**Empty project** (no runs and no study): no header time; h1 "No runs yet"; then `FirstRun`
(`components/FirstRun.tsx`, the content of `RunsPage.tsx:203-245` moved as it is: the upload command, the
GitHub App path, the apps line; it has no label of its own, so each page puts its own above it, as spec 18's
runs list does with "No runs yet"). No `WelcomeCallout` goes with it: its own line already points to Getting
started. The panel stays available.

**Loading**: still placeholders (spec 19 M8) shaped like the header line, the card (three bars and a row of
four) and five run rows. **Error**: the kit `Callout` tone danger "Home did not load." with the button "Try
again" (refetches).

**Panel on Home** (`usePanel({kind: "home", scope: {project: slug}, context: {type: "project", id: slug,
url: "/p/{slug}", label: "this project"}, threadsLead: <AgentsBlock/>, details})`, no targets):
- Threads: `threadsLead` is the **Agents block** (`components/home/AgentsBlock.tsx`, `section.home-agents`,
  h3 "Agents" and the link "All" to `/p/{slug}/agents`), then spec 15's list of the project's open threads.
  Data: spec 15's `GET /api/projects/{slug}/agents`; words and states: spec 15's `web/src/lib/agents.ts`. Up
  to 3 agents that are not switched off, in activity order (working, ready, away, needs an API key), then by
  name. Each row (`a.home-agent`, to `/p/{slug}/agents/{handle}`): the kit `Avatar` 28 (spec 15's agent tile)
  inside spec 19's `<Satellite avatarSize={28} state={satelliteState(activity)}>`, where spec 15's
  `satelliteState` maps `working` to `"working"`, `ready` to `"idle"`, and `away`, `needs_key` and `off` to
  `"away"` (M12, M13; the satellite orbits only while it holds the live slot), the display name (600), `activityLabel(agent)` ("working" in `--aurora`,
  the others in `--fg-muted`), and one `--text-12` `--fg-2` line: `nowLine(agent)` while working, else
  `answeredLine(agent)`, else `seenLine(agent)`. No agent switched on: the block is not rendered. Until 15-G
  lands, the Threads tab (and so the block) is not shown on Home.
- Ask: Home's Ask box is spec 15's Ask tab itself, with the project as context.
- Details: one section "Project" with `Facts`: "Repositories" ({n}), "Members" ({n}), "Storage" ("{used} of
  {quota}", or "{used}" when unlimited, `formatBytes`), "Created" (date). From `/home`'s `project` block.

### 2.9 Studies (`/p/:project/studies`)

The kit's `.page` frame; the table arrives once with `useArrival(ready)` (M2). `PageHeader` title "Studies",
meta "{n} studies" (`plural`), `aside` the panel toggle. Document title "Studies · {project} · cosmos". A
table (`table.table.studies-table`), newest first:

| Column | Value |
| --- | --- |
| "Study" | the name (link to `/studies/{slug}`, one line, ellipsis, full name in `title`) and the "new" badge as on Home |
| "Experiments" | count |
| "Claims" | count, "—" while the audit is not ready |
| "Answered by you" | "{k} of {n}", "—" with no claims |
| "Spent" | `${x}`, "—" when unknown |
| "Ended" | "{time}" (`ended_at`), else the audit state word of 2.8 in `--fg-muted` ("not uploaded", "parsing", …; "failed" in `--danger-fg`); then `span.row-marks` (2.1) |

No column shows an outcome: the list rows carry none (spec 17 §4.2), whether or not the viewer has seen the
study.

Phones: rows become stacked cards (`.studies-card`): the name, then one `--fg-muted` line "{e} experiments ·
{c} claims · {k} of {c} answered by you", then the end time.

- Empty: kit `EmptyState` with spec 19's drawing `first` and label "No studies yet", the line "A study shows
  here once an L2 audit's runs are uploaded.", a `Command` with `cosmos upload <audit-folder> --project
  {slug}`, and the link "Getting started" (to `/guide`).
- Loading: five still rows. Error: kit `Callout` tone danger "Studies did not load." with "Try again".
- Panel: kind `list`, scope `{project}`, context project; no Details.

### 2.10 Inbox and the shell's other empty places

The bell's panel stays (2.1); the Inbox row is its button. `/inbox` keeps everything (Mark all read, Settings,
the Admin section, filters). Its empty states use spec 19's labels: "Clear sky" (drawing `clear`, nothing at
all), "Nothing unread" (`clear`, filtered to unread), "Nothing here" (`nomatch`, filtered by kind); the bell
panel's "Nothing yet." becomes "Clear sky" (text only, no drawing: the panel is a small menu). Site admins'
"Needs attention" links stay in the bell panel and in the Inbox's Admin section (`InboxPage.tsx:40-63`).

The other empty places this spec builds, with spec 19's labels and drawings (labels never end in a full
stop):
- Project not found (`ProjectNotFound`, `App.tsx:57-70`): kit `EmptyState`, drawing `away`, label "Project
  not found", body "It does not exist, or you are not a member." (today's first sentence; the second goes, as
  spec 19 §2.5 asks) and today's button "Back to your projects" (to `/`). The sidebar shows "Projects" only
  (2.1).
- Projects page with no project (`HomePage.tsx:188`, now `ProjectsPage.tsx`): label "No projects yet",
  drawing `first`.
- Studies list: "No studies yet" (2.9).
The side panel's Details tab is hidden when a page gives no section, and Home shows nothing in place of a
missing study, so spec 19's rows "Details tab of the side panel" and "Home, no study yet" are not used.

### 2.11 Themes

Both themes use only tokens; motion is the same in both; the sky is dark only (spec 19).

| Surface | Night | Daylight |
| --- | --- | --- |
| Sidebar, rail, phone bar | opaque `--surface` over the sky, `--border` hairline | white `--surface` on paper, `--border` hairline |
| Active place | `--surface-selected`, marker `--accent` (starlight) | `--surface-selected`, marker `--accent` (ink-navy) |
| Palette | `--surface`, `--shadow-overlay`, backdrop `--scrim` | the same tokens: white, soft shadow, light scrim |
| Overlay sidebar, drawer | `--shadow-overlay` over `--scrim` | the same tokens |
| Side panel (wide) | `--surface`, left `--border` hairline, no shadow | white, left `--border` hairline, no shadow |
| Study card | `--surface`, `--border-strong`, no shadow | white `--surface`, `--border-strong`, no shadow |
| Claim marks | ring `--border-strong`, fill `--fg-2` | the same tokens |
| Health dots, inbox pill, "L2 audit" badge | `--ok-fg`/`--notice-fg`/`--danger-fg`, `--accent`/`--on-accent`, `--auditor` | the same tokens |

Every pairing passes AA in both themes (`contrast.cjs`, section 6).

### 2.12 Review layout

For `/studies/:slug/review`, `/studies/:slug/review/samples/:id` and `/p/:project/review/:audit/:item`
(`shellLayout(pathname) === "review"`, section 5.3). Its name is "the review layout" in every spec. `Layout`
picks it from the path; the routes stay ordinary rows of `App.tsx`, with no wrapper route. Spec 17 draws each
page's header (brand mark, title, progress, "Leave"). The judge audit page `/p/:project/review/:audit` is not
in it: it is an app page that marks "Runs".

- No sidebar, rail, phone bar or side panel. The skip link and a full-width `main#main` only. Agents stay
  out entirely: no Ask, no agent rows, no threads.
- The palette works, in its review state (2.6): ⌘K, and `/` where the page has no box. ⌘J does nothing.
- The shell makes no request of its own there: no `/shell`, `/visit`, notifications or `find` (spec 17
  §7.2).
- Theme and sign-out are in the palette's Do group; spec 17's header holds the way out.

## 3. Where every existing feature goes

| Today | Where | Goes to |
| --- | --- | --- |
| Brand link and mark | `components/Layout.tsx:24-39` | Sidebar, rail, phone bar, focused chrome with spec 19's `BrandMark`; `Brand` still exported for `pages/SharedApp.tsx` (renders `BrandMark`) |
| `mock` badge next to the name | `Layout.tsx:32-36` | Kept after the word "cosmos" in the sidebar, under the mark in the rail, after the mark in the phone bar (`MockBadge`) |
| Theme toggle button | `Layout.tsx:43-57` | Kept for the focused chrome and `pages/SharedApp.tsx`; calls `switchTheme` |
| Theme radios | `Layout.tsx:61-79` | Account menu (2.5) and Menu sheet (`Segmented`); palette "Switch to…" rows; all call `switchTheme` |
| Header search field, `/` focus, ≤1100 toggle, Esc and blur close | `Layout.tsx:86-156` | Removed. "Search or ask" and the palette; the "{n} messages that match" row opens `/p/{slug}/search?q=`; `/search` page unchanged (spec 18) |
| Project switcher (all projects, list with avatar, name, slug, role; current marked; "New project…" when allowed; chevron turns) | `Layout.tsx:160-220`, SPEC.md:640 | Sidebar and rail, same `.switcher` and rows, plus "Project settings"; panel opens `down-start` |
| "You are not in any project yet." in the switcher | `Layout.tsx:205` | Kept |
| Project pages Runs, Highlights, Interventions, Settings | `Layout.tsx:222-227`, `ProjectNav` `:254-278` | Sidebar places; Settings moves to the switcher, the palette and the Menu sheet |
| Runs active on run and sample pages | `Layout.tsx:272` | "Runs" active on `/runs/*`, `/samples/*` and a judge audit page |
| "Project not found." page | `App.tsx:57-70` | Same page, spec 19's label and `away` drawing (2.10) |
| "No projects." on the projects page | `HomePage.tsx:188` | "No projects yet", drawing `first` (2.10) |
| Strip edge fades, scroll into view | `Layout.tsx:230-267` | Removed with the strip (nothing scrolls sideways) |
| Help menu: Getting started, Keyboard shortcuts, Send feedback, My feedback, Docs, "llms.txt, for agents", version | `Layout.tsx:288-336` | Account menu (2.5), same labels and order |
| Focus back to the menu button after a dialog | `focusSummary`, `Layout.tsx:282` | Kept in `AccountMenu.tsx` |
| User menu: who, "site admin" badge, Settings, Site admin count, Theme, Sign out, attention dot | `Layout.tsx:353-425` | Account menu (2.5) |
| User menu, phone items (Getting started, feedback, Docs, version) | `Layout.tsx:383-385`, `:420` | Menu sheet (2.3) |
| User menu, focused variant (Sign out only) | `Layout.tsx:365-366` | `AccountMenu focused` in `FocusedChrome` |
| Focused chrome (mark, theme toggle, person menu, `--w-form` column) | `Layout.tsx:428-449` | Unchanged except `BrandMark`; `/oauth/consent`, `/projects/new`, `/` with no projects |
| Skip link, `main#main` | `Layout.tsx:451-508` | Unchanged |
| Bell button, count, panel (8 latest, Needs attention, Mark all read, Open the inbox, Settings), polling (60 s, focus, `cosmos:notifications-read`), close after following one | `components/Bell.tsx:105-193` | Kept as the sidebar's Inbox row (2.1), the rail's bell, the phone bar's bell; panel opens upward in the sidebar |
| `NotificationRow`, `useOpenNotification`, `AttentionLinks` | `Bell.tsx:21`, `:49`, `:94` | Unchanged (InboxPage uses them) |
| `/` focuses search | `components/Shortcuts.tsx:61-69`, `:103` | Page search box first, else the palette |
| `g r` to the runs list | `Shortcuts.tsx:106` | `/p/{slug}/runs` |
| Overlay footer "Help (?) menu" | `Shortcuts.tsx:240` | "Feedback: Send feedback in your account menu (on a phone, in Menu) sends a report with the page you are on." |
| Copy that names the Help menu | `pages/AdminFeedbackPage.tsx:300`, `pages/MyFeedbackPage.tsx:145`, `components/WelcomeCallout.tsx:23` | "in your account menu" (Admin: "Reports sent with Send feedback, in the account menu, land here."; My feedback: "…Send feedback, in your account menu, sends it with the page you are on.") |
| Guide "Find your way" paragraph and the switcher shot | `pages/GuidePage.tsx:140-148`, `scripts/make_guide_shots.cjs:60-67` | Rewritten for the sidebar (section 5.2); the `switcher` shot retaken around `nav.app-nav`; "your runs" links with `runsPath` |
| Projects page `/` (cards, requests, welcome, redirect to the only project, "last opened") | `pages/HomePage.tsx` | Renamed `pages/ProjectsPage.tsx`, same route and behaviour; its stylesheet `pages/home.css` renamed `pages/projects.css` |
| Old `/?pr=` redirect | `HomePage.tsx:155` | To `/p/{slug}/runs?pr=` |
| Runs list at `/p/:project` with every filter | `App.tsx:111`, `pages/RunsPage.tsx` | `/p/:project/runs`; any runs filter key on `/p/:project` redirects there with the same query |
| "No runs yet" first-run panel | `RunsPage.tsx:203-245` | `components/FirstRun.tsx`, on Home; 18-G switches RunsPage to it |
| Welcome callout | `RunsPage.tsx:381`, `HomePage.tsx:177` | Home (end of page; not with FirstRun when empty) and the projects page; 18-G removes it from RunsPage |
| Studies, no list page | `App.tsx:130` | `/p/:project/studies` list page and the "Studies" place |
| Study list API | `api/studies.py:76-88` | Same, plus `ended_at`, `ready_at`, `audit_status`, `claims_answered` (14-A); spec 17 then adds `question` and `seen` |
| `ToCurrentProject` for interventions, search, highlights | `App.tsx:73-80`, `:135-137` | Also `/runs`, `/studies`, `/agents` |
| Project crumb links to `projectPath(slug)` | `components/Projects.tsx:84`, `ProjectSettingsPage.tsx:850` and others | Unchanged: the project now opens Home, which is right for a project crumb |
| Links that mean the runs list | `ProjectSettingsPage.tsx:584` (`?tag=`), `GuidePage.tsx:148` | `runsPath()` (14-B); the `?tag=` link also works through the redirect |
| Links that mean the runs list, on spec 18's pages | `RunPage.tsx:890-923`, `:518`, `SamplePage.tsx:161`, `:290`, `TranscriptComparePage.tsx:207`, `JudgeAuditPage.tsx:49`, `HighlightsPage.tsx:260`, `StudyPage.tsx:272` | `runsPath()` from `lib/projects.ts`, by spec 18 (18-C, 18-D, 18-H), spec 17 (JudgeAuditPage, StudyPage's "Studies" crumb to the new list). Until then a bare `/p/{slug}` link opens Home |
| Runs list filter keys `KEYS` | `RunsPage.tsx:25` | `RUNS_KEYS` in `lib/projects.ts` (14-B); 18-G imports it and deletes `KEYS` |
| Interventions link in the header used from a run page | `browser_check.cjs:784` | Sidebar place "Interventions" |
| Run overflow actions (compare, reproduce, share, manifest, download, tags) | `RunPage.tsx:679-691` | Stay in the overflow; also palette actions registered by spec 18 |
| Sample side rail Notes and Details | `pages/sample/SideRail.tsx`, `rail.ts` | Panel tabs through `usePanel` and `openPanel` (spec 18 wires them) |
| Project settings nav "Agents" entry | `lib/shell.ts:116-129` | Kept; links to `/p/{slug}/agents` and stays marked on `settings/agents` (`also`) |
| Project settings sections (`SETTINGS_TABS`, `SETTINGS_SECTIONS`) | `lib/shell.ts:116-129` | Kept as a list: a feature built later (a "Runners" section) adds one entry to each and one branch in `ProjectSettingsPage.tsx`; nothing else in the shell changes |
| Account settings sections (`ACCOUNT_SECTIONS`: Notifications, Connected apps, API tokens, My feedback) | `lib/shell.ts:95-100` | Kept as a list: a feature built later adds one entry and one route row under `/settings`; nothing else in the shell changes |
| Agents settings route `/p/:project/settings/agents` | `App.tsx:118` | Unchanged until 15-I, which in one commit replaces 14's interim `/p/:project/agents` route and adds its redirect the other way |
| Link previews for project pages | `api/previews.py` `PROJECT_PAGES` | "" Home, `runs` Runs, `studies` Studies, `agents` Agents; `/p/x?pr=` still titled Runs |
| MCP tag URL | `mcp/tools.py:2320` | `/p/{slug}/runs?tag=` |
| llms.txt project lines | `api/connect.py:104` | Adds "A project's runs: {base}/p/<project slug>/runs" and "A project's studies: {base}/p/<project slug>/studies" |
| `--topbar-h`, `.topbar`, `.project-strip`, `.topbar-nav`, `.header-search`, `.help-menu` | `styles/tokens.css`, `styles/shell.css` | `--topbar-h` 0 wide, 48px on phones; `.topbar` only on phones, the focused chrome and `SharedApp`; the rest removed |

## 4. API, database, CLI and config

### 4.1 Schema (built by package 00-schema)

This spec's whole schema change. Package 00-schema writes it into `src/cosmos/models.py` and the migration
below, with `test_migration_matches_models` passing; no package of this spec edits either file. It is the
first link of the redesign's chain: 0024 (14), 0025 to 0027 (15), 0028 to 0030 (16), 0031 (17), each revising
the one before; live runs take 0032 and up.

**Table `project_visits`** (new). One row per person and project: when they were last there, and the start
of "since you were here".

| Column | Type | Null | Default | Constraint |
| --- | --- | --- | --- | --- |
| `user_id` | `integer` | not null | none | FK `users.id` `ON DELETE CASCADE`, name `fk_project_visits_user_id_users`; primary key, first column |
| `project_id` | `integer` | not null | none | FK `projects.id` `ON DELETE CASCADE`, name `fk_project_visits_project_id_projects`; primary key, second column |
| `seen_at` | `timestamptz` (`sa.DateTime(timezone=True)`) | not null | none (always written by the app) | |
| `since` | `timestamptz` (`sa.DateTime(timezone=True)`) | null | null | |

- Primary key `pk_project_visits` on `(user_id, project_id)`, in that order.
- Index `ix_project_visits_project_id` on `(project_id)`, not unique. It serves the cascade from `projects`
  (the primary key leads with `user_id`, which serves the cascade from `users` and every lookup).
- No enum, no check constraint, no other table or column changes.
- Names follow `NAMING` in `models.py` (`pk_%(table_name)s`, `fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s`,
  `ix_%(table_name)s_%(column_0_N_name)s`), so `op.f(...)` gives the same names as the model.

**Model** `ProjectVisit` in `models.py`, placed after `ProjectMember`:

```python
class ProjectVisit(Base):
    """When a person last opened a project, and the start of their "since you were here" (`since`). Written
    only for session callers by `cosmos.visits.record` (spec 14 §4.2)."""

    __tablename__ = "project_visits"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
```

No relationship attributes (nothing navigates from a user or project to its visits).

**Migration** `src/cosmos/migrations/versions/0024_project_visits.py`: `revision = "0024"`, `down_revision =
"0023"`, `branch_labels = None`, `depends_on = None`. Docstring: "`project_visits`: when each person last
opened a project and the start of their "since you were here", for Home (docs/specs/14 §4.1)", then
`Revision ID: 0024`, `Revises: 0023`, `Create Date: 2026-11-12`.
- `upgrade()`: `op.create_table("project_visits", ...)` with the four columns, the two
  `sa.ForeignKeyConstraint`s (`ondelete="CASCADE"`, names by `op.f`) and `sa.PrimaryKeyConstraint("user_id",
  "project_id", name=op.f("pk_project_visits"))`; then `op.create_index(op.f("ix_project_visits_project_id"),
  "project_visits", ["project_id"], unique=False)`.
- `downgrade()`: `op.drop_index(op.f("ix_project_visits_project_id"), table_name="project_visits")`, then
  `op.drop_table("project_visits")`.
- No data migration: an empty table means every person's next visit is a first visit (Home reads "Latest").
- Deploy note: migration 0024 runs on start; no reindex.

Projects are soft-deleted (`projects.deleted_at`): their rows stay and are never read, because every endpoint
of 4.2 resolves the project through `Caller`, which does not open a deleted project.

### 4.2 Endpoints

The visit rule (`src/cosmos/visits.py`, `record(db, user_id, project_id, now)`, pure apart from the session),
on a visit at time `now`:
- no row: insert `seen_at = now`, `since = null`;
- `now - seen_at` under 60 s: no write;
- `now - seen_at` over 30 min: `since = seen_at`, `seen_at = now`;
- otherwise: `seen_at = now`.

`since` is "since you were here". A tab left open keeps the same `since`.

Access for all four endpoints: `caller.project(slug)` (viewer). 404 otherwise, which covers a project the caller is
not in, a token bound to another project and share links (`Caller.find` returns None for them). Site admins
open every project, as everywhere. 401 signed out; 403 for a disabled account (as every endpoint); 429 from
the per-user rate limit (`auth.py:465-478`). The web treats 429 like any other failure. None returns another
person's data beyond what the project's members already see.

**`POST /api/projects/{slug}/visit`** → `204`. Applies the rule. Sessions only (`AuthContext.via ==
"session"`); a token caller gets `204` and nothing is written, so a CLI or MCP read never moves a person's
`since`. The shell calls it on entering a project, every 5 minutes while the tab is visible, and on window
focus (at most once a minute).

**`GET /api/projects/{slug}/home`** → `200`. Writes nothing; computes `since` as the rule would for `now`
without saving.

```json
{
  "since": "2026-11-10T09:12:00Z",
  "new": {"runs": 3, "studies": 1},
  "study": HomeStudy | null,
  "runs": [RunSummary + {"new": true}],
  "runs_total": 16,
  "project": {"repos": 2, "members": 5, "bytes": 123456, "quota_bytes": 21474836480, "created_at": "..."}
}
```

- `since`: null on a first visit. `new.runs` and `new.studies` count rows with `created_at > since`
  (non-deleted runs); 0 when `since` is null.
- `runs`: `deleted_at IS NULL`, ordered by `created_at DESC, id DESC`, limit 5. Pinned runs are not put
  first and study runs are listed one by one. Each item is the `RunSummary` of `GET /api/runs` (same
  serializer) plus `new` (`created_at > since`). `runs_total`: the project's non-deleted runs.
- `project`: linked repositories, members (`project_members` rows), `bytes` and the quota that applies
  (`effective_quota_bytes`, null when unlimited), `created_at`.
- `HomeStudy` (the newest study by `created_at DESC, id DESC`, or null):

  | Field | From |
  | --- | --- |
  | `slug`, `name`, `created_at`, `experiment_count`, `spent_usd`, `budget_usd` | `studies.study_summary` (`studies.py:134`) |
  | `audit` | `{slug, status, stalled}` of the study's audit run, or null when none is uploaded; once 16-L lands, the study's current audit run (`studies.current_audit`, spec 16 §4.5) |
  | `ended_at` | the audit run's `manifest.finished_at` when it parses as an ISO time, else null |
  | `ready_at` | the audit run's `ready_at`, else null |
  | `launches` | `{total, rejected}` over every variant of `studies.timeline(...)`: `total` counts status `launched`, `warned` or `rejected`; `rejected` counts `rejected`; `proposed` is not a launch |
  | `auditor_calls` | the sum of the whole-number `calls` of `ledger.l2_by_model.*`; null when the ledger has none |
  | `tested` | `[{id, text}]`: variants with status `launched` or `warned` and a string `rationale`, in timeline order, at most 4, `text` cut to 600 characters |
  | `more` | how many more such variants there are |
  | `claims` | `{total, answered_by_you}`: the study's claims, and those the caller has a `claim_reviews` row for |
  | `marks` | `[bool]` in claim `idx` order: answered by the caller |
  | `seen` | spec 17's `studies.has_seen(db, user_id, study)`: the conclusions show to the caller (no blind review open, RULINGS "Sixth round"; `blind` beside it). 14-A writes the line as "every claim answered by the caller" (false with no claims); 17-A replaces that one line with the call |
  | `blind` | spec 17's blind review of the caller: `none` (never started), `open` (started, not seen), `closed` (started and seen) |
  | `has_writeup` | `reports.service.has_writeup` (spec 16); 14-A writes `False`, 16-D replaces that one line |
  | `new` | `created_at > since` |

  Built on `_data(audit)` (`studies.py:196`); an audit that is not ready gives empty `tested`, zero
  launches, null `auditor_calls`, zero claims. Nothing in `HomeStudy` is veiled: it holds no claim outcome,
  no verdict, no recount and nobody else's answers, so it is the same whether or not `seen` is true.

**`GET /api/projects/{slug}/shell`** → `200`:

```json
{"counts": {"studies": 2, "runs": 16, "agents": 3},
 "agents": [{"handle": "vera", "display_name": "Vera", "avatar_url": null, "activity": "ready"}],
 "pinned": [{"slug": "...", "name": "...", "status": "ready", "level": "clean"}],
 "pinned_total": 7}
```

- `counts.runs`: non-deleted runs. `counts.agents` and `agents`: the project's agents with `disabled_at`
  null, ordered by `display_name`, `handle` (any member may mention them). `activity` is spec 15's
  `Agent.activity` (`"working"|"ready"|"away"|"needs_key"|"off"`, computed in `agents/service.py` by 15-C);
  14-A returns null, and 15-C replaces that one line in `api/home.py` with spec 15's value. The palette's
  default agent reads it (2.6).
- `counts.studies`: the project's studies (0 shows no count; the place stays, 2.1).
- `pinned`: non-deleted pinned runs, newest `created_at` first, at most 5; `level` is `health.level` or
  null when not ready. `pinned_total`: all of them.

**`GET /api/projects/{slug}/find?q=&run=`** → `200`. `q` is trimmed; over 200 characters: 422; under 2: 200
with every group empty. `run` (optional, a run slug) ranks that run's samples first. Matching is a
case-insensitive substring (`ILIKE '%q%'` with `%`, `_` and `\` escaped); a prefix match ranks first.

```json
{"studies":    [{"slug", "name", "url"}],
 "runs":       [{"slug", "name", "status", "samples", "url"}],
 "samples":    [{"id", "run", "run_name", "scenario", "condition", "epoch", "sample_id", "url"}],
 "findings":   [{"run", "run_name", "index", "title", "url"}],
 "highlights": [{"id", "quote", "sample", "branch_key", "seq_from", "seq_to", "message_kind", "agent"}]}
```

| Group | Searched | Only | Order | Limit |
| --- | --- | --- | --- | --- |
| studies | `name` | the project's | prefix, `created_at DESC`, `id DESC` | 3 |
| runs | `name`, `slug` | `deleted_at IS NULL` | prefix on name, `created_at DESC`, `id DESC` | 5 |
| samples | `sample_id`, `scenario`, `condition`; `samples.id` when `q` is all digits | runs ready and not deleted | the `run` parameter's first, exact id, prefix on scenario, run `created_at DESC`, `samples.id` | 5 |
| findings | each `runs.summary["findings"][i]` that is a dict: its `title` when a string, else its `summary` when a string, else skipped | the newest 200 ready, non-deleted runs | run `created_at DESC`, then index | 3 |
| highlights | `quote`, `note` | `deleted_at` and `rejected_at` null, run not deleted | `created_at DESC`, `id DESC` | 3 |

Each SQL query carries its `LIMIT`; findings are matched in Python over at most 200 summaries, of at most
`load.MAX_SUMMARY_FINDINGS` (200) findings each: the loader keeps that many in `runs.summary` (a run with more
gets one warning naming how many there were), and the find slices a run parsed before that in SQL. `url` is an
in-app path: `/studies/{slug}`, `/runs/{slug}`, `/samples/{id}`, `/runs/{slug}#finding-{index}`. A highlight's
link is built in the web with `rangeHref` (`lib/links.ts:26`). `quote` is cut to 140 characters. No trigram
index: the expected size is up to about 100,000 samples and 2,000 runs per project, where the filtered
`ILIKE` over the samples takes about 45 ms and the whole answer about 65 ms on a four-core machine (a CI
runner measured more than twice that). A later migration adds a `pg_trgm` index when a project outgrows it.
`test_find.py` holds the cost, not the clock: on a 100,000-sample project, each run's samples stored together
as the loader writes them, it times one unindexed pass over the samples and each answer on the same machine,
the best of five each, and fails when an answer takes more than three such passes and 20 ms. The messages
count comes from the existing `GET
/api/search?project=&q=&limit=1` `total`.

**`GET /api/projects/{slug}/studies`** adds to each row: `audit_status` (the status of the audit run that
`HomeStudy.audit` names, or null when none), `ended_at`, `ready_at` (as in `HomeStudy`), `claims_answered`
(the caller's). This lands before spec 17's backend (14-A before 17-A); 17-A then adds `question` and `seen`
to the same rows.

### 4.3 CLI and config

No change. No new `COSMOS_*` variable.

## 5. Web

### 5.1 Routes and redirects (`App.tsx`)

```
/                          ProjectsPage (was HomePage)
/p/:project                HomePage (new); a runs filter key (RUNS_KEYS) in the query → Navigate replace to /p/:project/runs?<same query>
/p/:project/runs           RunsPage
/p/:project/studies        StudiesPage (new)
/p/:project/agents         interim: Navigate replace to /p/:project/settings/agents
/runs, /studies, /agents   ToCurrentProject (as /interventions)
/?pr=…, /?sha=…            to /p/{current}/runs?… (was /p/{current}?…)
```

`RUNS_KEYS` (`pr`, `sha`, `scenario`, `condition`, `adapter`, `status`, `health`, `has_rejected`, `pinned`,
`tag`, `q`, `offset`) and `runsPath(slug, query?)` live in `lib/projects.ts` (14-B is their only owner);
18-G imports `RUNS_KEYS` and deletes `KEYS` (`RunsPage.tsx:25`), 18-C and others import `runsPath`. Old
bookmarks `/p/x?pr=12` keep working.

Interim agents route: 15-I replaces the `/p/:project/agents` row in the same commit that adds its own pages
and the `/p/:project/settings/agents` → `/p/:project/agents` redirect, so the two redirects never both
exist.

Project not found keeps its route gate; its page changes as 2.10 says.

`App.tsx` and `pages/SharedApp.tsx` route rows are a shared ledger (section 10): 15-I, 16-F, 17-D and 17-G
add their rows in their own hunks after 14-B. Spec 17's review routes are ordinary rows of the app's `Routes`
(no layout wrapper route); `Layout` picks the review layout from the path with `shellLayout` (5.3), so 17-D
and 17-G only add or keep rows.

### 5.2 Components and files

New:
- `components/Sidebar.tsx`: `Sidebar` (wide and rail), `NavPlaces`, `PinnedRuns`, `SidebarToggle`,
  `SidebarOverlay`. The marker uses `useSlidingMarker` (no inline style).
- `components/AccountMenu.tsx`: `AccountMenu` (2.5, with `focused`), `ThemeToggle`, `useThemeChoices`,
  `Version`; moved from `Layout.tsx`.
- `components/PhoneBar.tsx`: the phone bar and the Menu sheet.
- `components/Palette.tsx`: `PaletteProvider`, `Palette`, `useGlobalChords`.
- `components/SidePanel.tsx`, `components/panel/Details.tsx` (`Details`, `Facts`).
- `components/FirstRun.tsx` (from `RunsPage.tsx:203-245`).
- `components/home/StudyCard.tsx`, `components/home/RunRow.tsx`, `components/home/AgentsBlock.tsx` (its data
  and words from spec 15's `lib/agents.ts`).
- `pages/HomePage.tsx` (new content), `pages/StudiesPage.tsx`.
- `lib/palette.ts`, `lib/sidePanel.ts`, `lib/home.ts`.
- `styles/palette.css`, `styles/side-panel.css` (both `@layer shell`), `styles/pages/home.css` (Home; the
  old file of that name is renamed, below), `styles/pages/studies.css`.
- `mock/home.ts`.

**`styles/index.css` scaffold.** 14-B adds, in one hunk after 19-A's, the import line of every stylesheet
the redesign creates, and creates each missing file empty with its layer wrapper, so no later package edits
`index.css`: `palette.css`, `side-panel.css` (shell layer; 14); `pages/projects.css` (the rename),
`pages/studies.css` (14); `ui/markdown.css` (ui layer), `pages/agents.css`, `pages/ask.css` (15);
`pages/reports.css`, `pages/writeup.css` (16); `pages/review.css` (17); `pages/stars.css`, `pages/grid.css`
(18). Each file then belongs to its spec's package, which fills it. `pages/home.css` keeps its line (now
Home's).

Renamed: `pages/HomePage.tsx` → `pages/ProjectsPage.tsx`; `styles/pages/home.css` → `styles/pages/projects.css`
(the projects page and welcome; spec 19's §3 blocks for `.hero-mark` and the card hover move with it).

Changed: `App.tsx` (routes, `ProjectNotFound`), `pages/SharedApp.tsx` (`BrandMark`, `switchTheme`),
`components/Layout.tsx` (frame only: skip link, `div.app` with `data-reading`, `Sidebar` or `PhoneBar`,
`main`, `SidePanel`, the providers, the three layouts), `components/Bell.tsx`
(the row look, `.bell-up`, "Clear sky"), `components/Shortcuts.tsx`, `lib/keys.ts`, `lib/shell.ts`,
`lib/scope.ts`, `lib/projects.ts`, `hooks.ts` (`useShell`, `useVisit`), `api.ts`, `pages/InboxPage.tsx`
(empty states), `components/WelcomeCallout.tsx`, `pages/AdminFeedbackPage.tsx`, `pages/MyFeedbackPage.tsx`,
`pages/GuidePage.tsx`, `pages/ProjectSettingsPage.tsx` (one link), `styles/shell.css`, `styles/tokens.css`,
`styles/index.css`, `components/ui/Popover.tsx`, `components/ui/Icon.tsx`, `components/ui/PageHeader.tsx`,
`styles/ui/overlay.css`, `styles/ui/page.css`.

Guide "Find your way" (`GuidePage.tsx:140-148`), new text: "The sidebar on the left holds everything: the
project switcher at the top, Search or ask (<Kbd>⌘K</Kbd>), the project's places (Home, Studies, Runs,
Interventions, Highlights, Agents), your pinned runs, and at the bottom your Inbox and your account menu. On a
phone they are under Menu." Shot alt: "The sidebar with the project switcher open, listing your projects with
their roles and a New project item."

### 5.3 State and data flow

- **Layout** (`lib/shell.ts`): `shellLayout(pathname, me)` returns `"app"`, `"focused"` or `"review"`.
  Focused: `/oauth/consent`, `/projects/new`, and `/` for someone in no project (as today). Review:
  `/^\/studies\/[^/]+\/review(\/samples\/[^/]+)?\/?$/` and `/^\/p\/[^/]+\/review\/[^/]+\/[^/]+\/?$/`.
  `isFocusedPage` stays (true for "focused"). `isReadingPage(pathname)` as in 2.2.
- **Scope**: `inProjectScope` (`lib/shell.ts:10`) gains `/studies/` (`/^\/(p|runs|samples|studies)\/./`).
  `scopeKey` (`lib/scope.ts:12`) gains `study:{slug}` for `/studies/:slug` (not its review paths). New
  `noteStudyProject(slug, project)` in `lib/scope.ts`; `api.studies` notes each row's project and
  `api.study` notes its study's (with `noting`, as `api.run`), and a study that could not be read notes null
  (edits to `api.ts:2021-2022`, 14-B). `shellScope` gains `sticky?: string`: the `useCurrentProject()` slug
  on `/inbox`, `/settings/*`, `/guide/*` and `/compare` (2.1).
- **Shell data**: `useShell(slug)` (`hooks.ts`) fetches `/shell` when the sidebar's project changes and on
  the window event `cosmos:pins-changed`. `api.pin` (`api.ts:2074`) dispatches
  `window.dispatchEvent(new Event("cosmos:pins-changed"))` once its call resolves, so every pin control
  (RunPage's `PinToggle`, spec 18's palette action) updates the sidebar with no change of its own.
- **Visits**: `useVisit(slug)` (`hooks.ts`) posts `/visit` as in 4.2; not in the review layout.
- **Panel**: `PanelProvider` in `Layout`; state `{open, tab, full, opener, ask}` (`ask` is the pending
  question of `openPanel`, taken once by spec 15's Ask tab); the page's registration (`usePanel`); the URL
  (2.7); storage per kind.
- **Palette**: `PaletteProvider` in `Layout` (app and review layouts); the page action stack and the app
  action registry (5.5); `open`.
- **Reading and scrolling**: `div.app` carries `data-reading` from `isReadingPage(pathname)` (2.2). The page
  scrolls on the root element; `shell.css` sets `scrollbar-gutter: stable` on `:root`, so a page that grows a
  scrollbar while loading does not jump sideways (spec 19 §2.6 asks the shell to name this element). The
  sidebar and the rail are opaque `--surface` (no text on a translucent surface, spec 19 §2.3).
- **Sidebar mode**: `cosmos.sidebar` (2.2). Every storage read and write is in try/catch with the defaults
  on failure.

### 5.4 The kit

- `Popover` gains `placement?: "down-end" | "down-start" | "up-start"` (default `"down-end"`, today's). `-start`
  lines the panel up with the button's left edge, still clamped to the 12px gutter; `up-start` adds
  `.popover-up` (`styles/ui/overlay.css`: `top: auto; bottom: calc(100% + var(--s-4))`). `kit.test.ts`
  covers the placement math (a pure `placeLeft(anchor, width, room, placement)`).
- `Icon` gains `home`, `flask`, `grid`, `orbit`, `panel-right`, `sidebar`, `expand` (16-unit viewBox, 1.5
  stroke, as the set; `home`, `flask`, `grid` and `orbit` follow the board's paths). `ICON_NAMES` grows.
- `PageHeader` gains `aside?: ReactNode`, rendered after `.head-actions` in `span.head-aside`
  (`styles/ui/page.css`), for the panel toggle, so it never mixes with page actions.
- The palette is not the kit `Dialog`: `Dialog` requires a title rendered as an `h2` with a Close button,
  offers widths 480, 560 and 680 only, and is a bottom sheet under 720px (`Dialog.tsx:6-28`, `:74-92`).
  `Palette.tsx` uses its own `<dialog>` with `showModal()`
  (the page behind is inert), `cancel` → close, a backdrop click → close, and focus back to the opener.
- Used as they are: `Sheet`, `Tabs`, `Menu`, `Segmented`, `Kbd`, `Badge`, `Panel`, `EmptyState`, `Skeleton`,
  `Callout`, `Button`, `ButtonLink`, `Toast`, `Avatar`; spec 19's `useSlidingMarker`, `useArrival`,
  `Satellite`, `BrandMark`; spec 18's `StarStrip` and `LevelStar`.
- `/dev/kit` gets a section with the three placements and the new icons.

### 5.5 Palette and panel contracts

```ts
// lib/palette.ts
export interface PaletteAction {
  id: string; label: string; keywords?: string[]; icon?: IconName; kbd?: string;
  run?: () => void; to?: string; href?: string; disabled?: boolean;
  overflow?: boolean;   // also listed in the page's ⋯ menu (usePageOverflowActions)
}
export function usePaletteActions(actions: PaletteAction[]): void;   // a stack, newest page first
export function registerPaletteActions(source: string, actions: PaletteAction[]): () => void;   // app-wide; returns unregister
export function usePageOverflowActions(): PaletteAction[];           // registered actions with overflow, page then app
export function openPalette(text?: string): void;
export function looksLikeQuestion(q: string): boolean;
export function score(label: string, q: string): number;             // 3 prefix, 2 word prefix, 1 substring, 0
export function askAgent(project: string, agents: ShellAgent[]): ShellAgent | undefined;
export function parseAsk(text: string, agents: ShellAgent[]): { agent?: ShellAgent; text: string };
export const isApple: boolean;
```

- `looksLikeQuestion`: true when the trimmed text ends with "?", or its first word is one of why, how, what,
  which, who, when, where, does, do, did, is, are, was, were, can, could, should, would, will and it has at
  least 3 words. No fuzzy matching.
- The `find` call waits 120 ms after typing stops (2+ characters); the messages count 250 ms (3+). A newer
  query aborts older requests (`AbortController`).
- `href` actions are http(s) or in-app only.
- **Actions from features built later.** The registry is open: any page registers its actions with
  `usePaletteActions`, and any feature registers app-wide actions with `registerPaletteActions(source,
  actions)` (keyed by `source`; registering the same source again replaces its actions). Neither needs a
  change in this spec. An action with `overflow: true` is also offered in the page's ⋯ menu: the pages that
  own a ⋯ menu (spec 17's study page, spec 18's run and sample pages, spec 16's report views) render
  `usePageOverflowActions()` after their own items, under a separator, and render nothing extra when it is
  empty. None sets `overflow` today; a later "Launch" or "Steer" action does.

```ts
// lib/sidePanel.ts
export type PanelTab = "threads" | "ask" | "details";
export type PanelKind = "home" | "list" | "run" | "sample" | "study" | "writeup" | "other";
export type PanelScope = { project: string } | { run: string } | { sample: number } | { study: string };
export interface AskContext { type: string; id: string; url: string; label: string }   // spec 15's nine types
export interface ThreadTarget { target_type: string; target_id: string; label: string }
export interface DetailsSection { id: string; title: string; open?: boolean; body: ReactNode }
export interface TranscriptFacts {   // the sample page's transcript, handed to spec 15's ThreadsTab as it is
  messages: Map<number, Message>; kind: MessageKind; loaded: boolean; transcriptSize?: number;
  agent?: string | null; onJump: (seq: number, to?: number) => void;
}
export type PendingAsk = { text: string; send: boolean };

export function usePanel(p: {
  kind: PanelKind; scope: PanelScope; context: AskContext; targets?: ThreadTarget[];
  details?: DetailsSection[]; threadsLead?: ReactNode; threadsAfter?: ReactNode;
  transcript?: TranscriptFacts; hold?: ReactNode; defaultOpen?: boolean;
}): void;
export function openPanel(tab: PanelTab, target?: string, opts?: { ask?: PendingAsk }): void;
export function closePanel(): void;
export function takeAsk(): PendingAsk | null;                         // returns the pending question once, then null
export function setTabCount(tab: "threads", n: number | null): void;
export function usePanelState(): { open: boolean; tab: PanelTab; full: boolean; available: PanelTab[];
  held: boolean; ask: PendingAsk | null };
export function defaultOpen(kind: PanelKind, width: number, stored: boolean | null, page?: boolean): boolean;   // pure
export function readPanelParams(search: string): { tab?: PanelTab; keep: Record<string, string> };   // pure
```

`Message` and `MessageKind` are `api.ts`'s. The fields of `usePanel`:
- `kind`: the storage key of 2.7 and the default open state. `scope`: what spec 15's `ThreadsTab` lists.
  `context`: what spec 15's `AskTab` asks about; its `label` is also the palette's Ask row subject. `targets`:
  spec 15's "New thread" menu and Move dialog (none on project-wide pages).
- `details`: the Details tab's sections, in order.
- `threadsLead` and `threadsAfter`: nodes the Threads tab renders above and below spec 15's list (Home's
  Agents block; spec 18's "Highlights here" on the sample page, `#sample-highlights`).
- `transcript`: on a sample page only, the facts spec 15's `ThreadsTab` needs to place message and range
  threads and to jump to them (today's `CommentPanel` props of the same names, `CommentPanel.tsx:117-150`).
- `hold`: when set, the node shown in place of the Threads and Ask content; the Threads count is hidden,
  spec 15's tabs do not mount (so nothing of theirs loads), and the palette has no Ask row for the page
  (spec 17's `Veil` on a study the viewer reviews blind; spec 16's report view of a veiled document).
- `defaultOpen`: overrides the kind's default above 1100px (spec 17's study page passes `false`); the stored
  choice per kind still wins.

`openPanel(tab, target?, opts?)`. `target` is a Details section id or a thread key; there are no separate
section or thread arguments:
- `openPanel("details", id)`: the Details tab opens, the section `id` (a `details.side-block`) opens and
  scrolls into view, and its summary takes focus.
- `openPanel("threads", key)` with a thread key `<target_type>:<target_id>` (it holds a `:`): the Threads tab
  opens and the URL gains `thread=<key>` (`encodeURIComponent`, `replace`); spec 15 resolves the key. A target
  without `:` is an element id inside the tab (spec 18's `sample-highlights`): it scrolls into view.
- `openPanel("ask", undefined, {ask})`: the Ask tab opens with `ask` pending; spec 15's Ask tab calls
  `takeAsk()` on mount and on each change of `ask`, puts the text in its composer and sends it when `send`.
- An unknown target opens the tab only. While `hold` is set, `openPanel("threads" | "ask", …)` opens the tab
  on the held node and drops the target and the pending ask.

A page that calls `usePanel` sets its own content; a page in scope that does not call it gets kind `other`,
scope `{project}`, the project context and no Details. Exactly one registration is live at a time (the newest
mounted); unmounting it restores the previous one.

`SidePanel.tsx` holds two marked lines where the Threads and Ask tabs render. Two hunks replace them, both
after 14-D: 15-G replaces the Threads line with spec 15's `<ThreadsTab scope targets lead={threadsLead}
after={threadsAfter} transcript />`, and 15-H replaces the Ask line with `<AskTab context targets />` (prop
names are spec 15's). `ThreadsTab` calls `setTabCount`. Until each lands, its tab is not available. Specs 15 to 18 call these functions exactly as
written here; 18-D and 18-E may build against 14-B's stubs of the same signatures until 14-D lands.

## 6. Contracts and checks

### 6.1 Class names

New: `nav.app-nav`, `.app-nav-rail`, `.app-nav-overlay`, `.app-nav-list`, `.app-nav-item`, `.nav-marker`,
`.app-search`, `.app-pinned`, `.app-pinned-run`, `.app-nav-toggle`, `.bell-up`, `.topbar-phone`,
`.menu-sheet`, `dialog.palette`, `.palette-input`, `.palette-list`, `.palette-head`, `.palette-row`,
`.palette-foot`, `aside.side-panel`, `.panel-sheet`, `.panel-toggle`, `.side-block`, `.head-aside`,
`.home-study`, `.home-facts`, `.home-runs`, `.home-run`, `.home-agents`, `.home-agent`, `.studies-table`,
`.studies-card`, `.popover-up`, `.row-marks`, `div.app[data-reading]`. Kept: `.switcher`, `.switcher-menu`, `.switcher-list`, `.user-menu`,
`.attention-dot`, `.bell`, `.bell-button`, `.bell-count`, `.bell-menu`, `.bell-attention`, `.brand`,
`.brand-mark`, `.skip-link`, `.topbar` (phones, focused chrome, share pages), `.first-run`. Removed:
`.project-strip`, `.topbar-nav`, `.topbar-start`, `.topbar-end` (app shell), `.header-search`,
`.header-search-open`, `.search-toggle`, `#global-search`, `.help-menu`.

### 6.2 Checks that change

Every row below, the two new files included, is 14-F's: no other package of this spec edits a check script,
`docs/SPEC.md` or `CHANGELOG.md`. Existing hunks are edits, not appends. The check scripts and contract docs
are edited at the end, one package after another, in the ruling's order: 19-D (the context and
reduced-motion harness), 14-F, 18-J, 15-L, 16-K, 17-F, 19-E. Each keeps to its own hunks.

| Check (file:line) | Today | After |
| --- | --- | --- |
| `browser_check.cjs:594-597` `pages()` | "runs" `/p/${id}`, "runs-pr" `?pr=22`, "runs-old-link" `/?pr=22`, all on `table.table tbody tr`; "project-empty" `/p/${SECOND}` | "home" `/p/${id}` on `main .home-runs`; "runs" `/p/${id}/runs`; "runs-pr" `/p/${id}?pr=22` (the redirect) and "runs-old-link" `/?pr=22`, both on the table with the URL ending `/runs?pr=22`; "studies" `/p/${id}/studies` on `.studies-table, main .empty-title`; "project-empty" unchanged (`EMPTY_PROJECT` matches `main .first-run` on Home) |
| `browser_check.cjs:728`, `:1713`, `:2187`, `:2278` | `goto /p/${project}`, wait for the runs table | `goto /p/${project}/runs` |
| `browser_check.cjs:750-790` `switcher()` | opens from the header; switches to `/p/${SECOND}$`; `nav.nav` "Interventions" from a run page | opens `nav.app-nav .switcher > summary`; same slugs (`.switcher-list li .mono`), current, on-screen and no-sideways checks; after switching, `/p/${SECOND}$` shows Home (`EMPTY_PROJECT`); back to the project waits for `main .home-runs`; from a run page, `nav.app-nav` link "Interventions"; asserts the panel stays inside the viewport with `placement="down-start"` at 1280 and in the rail at 1000 |
| `browser_check.cjs:1113` `openFeedback` | `.help-menu`, `.user-menu` on phones | `.user-menu` on wide screens; on phones the Menu button, then the sheet's "Send feedback" |
| `browser_check.cjs:1540-1561` bell flow | `/p/${project}` then `.bell-count`, `.bell-button`, `.bell-menu`; closes after a notification opens | `/p/${project}/runs`; the same selectors inside `nav.app-nav` (the Inbox row); the panel opens upward and on screen; it closes after a notification opens (unchanged) |
| `browser_check.cjs:2465-2472` keyboard | `/` focuses `#global-search` | on the sample page `/` opens `dialog.palette[open]` with focus in `.palette-input`; Esc closes it and focus returns to `body` or the opener; ⌘K/Ctrl+K opens it while a comment box has focus |
| `browser_check.cjs:346` share link scope | `${base}/p/${project}` is outside the link | unchanged (still outside) |
| `browser_check.cjs` readOnly (share pages) | `.topbar a, .topbar nav, .switcher` absent | also `nav.app-nav`, `.side-panel`, `dialog.palette`, `.bell` absent |
| `browser_check.cjs` setup leak list | `.feedback-button, .switcher, .user-menu, .nav` | adds `nav.app-nav`, `.app-search` |
| `browser_check.cjs` tour (`pages()` consumers) | | adds "home" and "studies" screenshots at each width |
| `browser_check.cjs` `studyFlow` (`:728-731`) | groups on `/p/${project}` | on `/p/${project}/runs` |
| `shell.cjs:106-112` `header()` | `.topbar-nav, .project-strip`, `.header-search` | pages: `nav.app-nav .app-nav-list a.app-nav-item` count; search: `.app-search` (or the phone bar's search button) count |
| `shell.cjs:116-131` `scope` | project pages have the header; `/`, `/inbox`, `/settings/tokens`, `/admin` say "All projects" | project pages: six places and an active one; `/` and `/admin`: "Projects" only; `/inbox` and `/settings/tokens`: the current project's places with none active (`aria-current` absent) |
| `shell.cjs:134-151` `missing` | "All projects" on a missing project and run | "Projects" only, no Pinned |
| `shell.cjs:154-190` `menus` | switcher, Help, avatar, bell open on screen; no Help on phones | switcher, account menu (opens upward, on screen), Inbox's bell panel (upward); phones: switcher, bell and the Menu sheet |
| `shell.cjs:200-226` `helpMenu` | Help's Keyboard shortcuts and Send feedback | the account menu's (phones: Menu sheet's Send feedback) |
| `shell.cjs:228-251` `overlayFeedback` | opens the overlay from Help | from the account menu |
| `shell.cjs:253-268` `attention` | avatar dot; bell's Needs attention row | unchanged selectors (`.user-menu > summary .attention-dot`, `.bell-menu .bell-attention`) |
| `shell.cjs:270-282` `focusedShell` | theme toggle and Sign out only | unchanged; also: no `nav.app-nav` |
| `shell.cjs:284-302` `skipLink` | `/p/${project}` waits for a table | waits for `main h1` |
| `shell.cjs:304-345` `themeSwitch` | `/p/${project}` | Home and `/p/${project}/settings`; also with the palette open |
| `shell.cjs:413-441` `phoneTopbar` | topbar ≤ 56, strip ≤ 44 with its open page in view, `.search-toggle` opens `#global-search` | `header.topbar-phone` ≤ 56; no `.project-strip`; Menu opens `dialog.menu-sheet` listing the six places with the active one marked; the search button opens the palette and Esc returns focus to it |
| `shell.cjs:443-463` `slashOpensSearch` | `/` opens the header field | replaced by `slashOpensPalette`: `/` on a page without a box opens the palette; on `/p/${project}/search` it focuses the page's box |
| `shell.cjs:478-503` `touchTargets` | `header.topbar` controls ≥ 40px | `header.topbar-phone` controls and `dialog.menu-sheet` items ≥ 44px |
| `shell.cjs:505-537` `titleEdge` | the title's left edge against the topbar | against `main`'s left edge (216px wide, 56px rail, 16px phone gutter) |
| `shell.cjs:539-572` `tabletTopbar` | one header row at 768 and 1024, no overlaps | renamed `tabletRail`: at 768 and 1024 the rail is 56px, `main` starts at 56px, the toggle opens `.app-nav-overlay`, Esc closes it and focus returns to the toggle; `slashOpensPalette` at both widths |
| `shell.cjs:636` `healthAnchor` | subtracts `header.topbar` height | no top bar above 720px (the bar height is 0); spec 18 owns the rest of this check |
| `shell.cjs:860-870` `guideLink` | Help › Getting started | account menu › Getting started (phones: Menu sheet) |
| `shell.cjs:872-895` `welcomeCallout` | on the runs page | on Home and the projects page; copy "It stays in your account menu." |
| `contrast.cjs:109-129` `OPENED` | `switcher-open`, `help-menu-open`, `avatar-menu-open`, `bell-open`, `feedback-dialog` via `.help-menu` | `switcher-open` from "home"; `help-menu-open` removed; `avatar-menu-open` from "home"; `bell-open` from "home"; `feedback-dialog` via `.user-menu` (1280) and the Menu sheet (390); new `palette-open` (⌘K, root `dialog.palette`), `panel-open` (on "home", root `.side-panel`), `menu-sheet-open` (390, root `dialog.menu-sheet`), `sidebar-overlay` (1000 only, root `.app-nav-overlay`) |
| `contrast.cjs:33` `PAGES` and `:161` `MOCK_PAGES` | "runs" first project page | add "home" and "studies" |
| `contrast.cjs:234-238` `OWNED` | B: `shell.css` and page sheets incl. `home` | B adds `palette.css`, `side-panel.css`, `pages/projects.css`, `pages/studies.css` (`pages/home.css` stays in B, now Home's) |
| `reading.cjs:255-264` sticky toolbar | under `header.topbar` when sticky | above 720px no top bar: the toolbar sticks at 0; on phones under `header.topbar-phone` |
| `make_guide_shots.cjs:60-67` `switcher` | clip around `.topbar-start` and the menu | clip around `nav.app-nav` and `.switcher-menu`; all shots retaken in both themes |
| new `browser_checks/palette.cjs` (14-F, for 14-C) | | ⌘K and `/` open it; groups and their order for an empty query and for text; the Ask row stays first and is selected only for a question; server rows append without moving earlier rows; ↑↓ wrap, Home/End, Tab trap, Esc returns focus; keyboard only; the review state sends no request; Copy shows the toast |
| new `browser_checks/panel.cjs` (14-F, for 14-D) | | ⌘J opens and closes; tabs and the hidden Details tab; `openPanel("details", id)` opens and scrolls the section; `?panel=details` and `?panel=threads&thread=x` survive and are removed on close; full width; Esc (and not with text in a field); closing sets `inert` and `data-closing` and focus is back on the opener at once; a held page (the mock's unseen study) shows the hold node in Threads and Ask and the palette has no Ask row; drawer at 1000 with backdrop; sheet at 390; default open only above 1100; remembered per kind; pin a run and the sidebar lists it without a reload; `div.app` has `data-reading` on a sample page and not on Home |

### 6.3 `web/src/lib/styles.test.ts`

No change: `PACKAGES` unchanged; no new inline style (the marker uses `style.setProperty` through
`useSlidingMarker`; `Popover` already sets `left` from code); new CSS uses only `--text-*`, `--r-*`, `--s-*`,
the three breakpoints and tokens; durations only spec 19's `--dur-*` tokens.

Tokens (`styles/tokens.css`, a "shell (spec 14)" block appended after 19-A's): `--w-nav` 216px,
`--w-rail-nav` 56px, `--w-panel` `clamp(440px, 34vw, 520px)`, `--topbar-h` 0 and 48px at 720px and under.
No new colours.

`docs/ui.md`: the layer table's `shell` row lists `shell.css`, `palette.css`, `side-panel.css` and says what
they hold; Ownership B adds them and `pages/projects.css`, `pages/studies.css`.

### 6.4 Mock, smoke test, SPEC.md

- Mock (`web/src/mock/`): `home.ts` with a project that has a study (ended, 9 claims, 3 answered by the mock
  viewer, shown with blind review never started, 2 rationales, a rejected launch; `?mock_blind=1` opens blind
  review, `?mock_seen=1` closes it) and one that has none; a study whose audit is not uploaded; a second
  project whose newest study is reviewed (all claims answered blind, `blind` `closed`); `server.ts` routes `/home`,
  `/shell` (three agents with `activity`, seven pinned), `/find` (each group), `POST /visit` (204) and the
  four new study list fields, in its own appended block. Delays as the mock's other routes, so loading states
  show.
- `scripts/smoke_stack.py`: the four endpoints with the shapes of 4.2, 404 for a non-member, 422 for `q`
  over 200, 204 for `visit`, and the study list fields.
- `docs/SPEC.md`: "v2: Projects › Frontend routes" (the `/` and `/p/:project` bullets, **Scope**, **Header**,
  **Help**, **Avatar menu**, **Bell**, **Phones**, **Shells › Focused**) rewritten as one "Shell" part (the
  sidebar, rail, phone bar, account menu, Inbox, palette, side panel, the review layout); a new section "v2:
  Home, palette and side panel" with the API of 4.2 and `project_visits`; "Link previews"; "v2: Researcher
  experience" header and bell bullets; "v2: UI refresh" checks list; "v2: L2 studies" list fields;
  "Document titles" (Home "{project} · cosmos", Runs "Runs · {project} · cosmos", Studies "Studies ·
  {project} · cosmos"). `docs/specs/README.md`: migration row `0024_project_visits` | 14. `CHANGELOG.md`:
  "The sidebar, Home, palette and side panel", Deploy notes "Migration 0024 (`project_visits`)".

## 7. Security and privacy

- Everything renders as text. Rationales, names, quotes, finding titles and agent lines are React text
  nodes; no `dangerouslySetInnerHTML`, no Markdown on Home or in the palette.
- `home`, `shell`, `find` and `visit` resolve the project through `caller.project(slug)`; share links get
  404 and never see the sidebar, palette or panel. `find` returns only what the project's members can
  already open (ready, non-deleted runs; highlights not deleted or rejected).
- Principle 4 and the veil: Home shows only the viewer's own answers and the auditor's ledger words; no
  response of this spec carries a claim outcome, a verdict, a recount or a teammate's answer, so nothing here
  needs veiling (spec 17's `studies.has_seen` decides the doors only). The shelf's items and the Write-up tab
  are veiled by specs 16 and 17 on the server. A held panel mounts no spec 15 content and the palette offers
  no Ask for that page. In the review layout the palette has no Ask, no server search and no recent items,
  the panel does not exist, and the shell sends no request.
- `project_visits` is per person: nobody sees another's `since`; it is in no export, admin page or MCP tool.
  Deleting a user or a project deletes the rows (cascade). Token callers never write it.
- Palette queries go in the query string as `/api/search` does today, are never stored, and are not logged
  beyond the access log's path.
- `href` actions are http(s) or in-app only; "Docs" and "llms.txt" keep `rel="noopener noreferrer"`.
- localStorage holds UI choices only (sidebar mode, panel state per kind, the Ask agent key spec 15 writes),
  never data; all access in try/catch.
- No new uploadable file type; the secret scan is unchanged.

## 8. Motion and details

Only items from the brief's list, with spec 19's tokens and ids.

- **Navigation (M9)**: the sidebar's `.nav-marker` slides to the new place (`translateY` and `scaleY` from
  `--marker-pos` and `--marker-size`, `--dur-180`, `--ease`); the first placement does not slide. The
  panel's tab underline is the kit Tabs' marker.
- **Overlays (M10)**: the palette, the account menu, the switcher and the bell panel rise 4px
  (`--travel-4`) and fade in over `--dur-140`; the palette's backdrop fades in; closing is instant. The kit
  does menus; spec 19's `motion.css` applies `rise-in` to `dialog.palette[open]` over 720px and `sheet-in`
  (`--dur-180`, M11) at 720px and under; 14 only creates the element.
- **Panel and sheets (M11)**: the side panel and the tablet drawer slide 8px (`--travel-8`) from the right
  and fade over `--dur-180` (`slide-in-end`, `slide-out-end` on `.side-panel` and `.side-panel[data-closing]`,
  spec 19's rules); the Menu sheet and the phone panel sheet are kit sheets (8px from below, closing at once).
  Focus moves at the start; a closing panel is `inert` and focus is back on its opener at once (2.7). Full
  width on or off is instant. The tablet overlay sidebar (`.app-nav-overlay`) comes in 8px from the left
  (`slide-in-start`, `--dur-180`) and closes at once.
- **Loading (M7, M8)**: `BrandMark` in the sidebar, rail, phone bar, focused chrome and share pages; its star
  orbits during a slow route load (`BrandMark` sets `.brand-mark[data-loading]` itself; the shell only places
  it). Home and Studies placeholders are still, dim shapes (delayed `Skeleton`).
- **Arrival (M2)**: Home and Studies call `useArrival(ready)`: their content rises once when its data first
  lands, never on refetch, polling or a panel toggle.
- **Agents (M12, M13)**: the Agents block on Home's panel wraps avatars in `Satellite`
  (`satelliteState(activity)`); only the live slot's holder orbits.
- **Sky (M1)**: the shell root's `data-reading` (2.2) keeps the sky still on reading pages.
- **Resizing**: the panel's width follows the pointer and the keys at once, with no transition; only the
  handle's line eases its colour (M20).
- **Back, Forward, reload** (2.7.1): one instant scroll to the old place, never a smooth one; `main` is out of
  sight while the page draws and appears at its place, so nothing slides into view.
- **Theme (M18)**: the account menu, the Menu sheet, the palette and `ThemeToggle` call `switchTheme`.
- **Copied (M19)**: "Copy the link to this page" closes the palette and shows the kit toast "Copied".
- **Details that do not move**: the starlight focus ring on every place, palette row, panel button and door;
  tabular figures in every count; icons optically aligned with their labels; real quotes in the Ask row; the
  rationales' serif under their byline; empty Inbox "Clear sky", palette "Nothing found".
- No glow on places, counts, the inbox pill, the pinned runs' stars, the card or the doors. Under
  `prefers-reduced-motion` all of the above is instant.

## 9. Tests

Python (`tests/`):
- `test_visits.py`: the rule at 59 s, 60 s, 30 min and 30 min + 1 s; a token caller writes nothing; cascade on
  user and project delete; a soft-deleted project's endpoint is 404. (`test_migration_matches_models` with
  `0024` is 00-schema's.)
- `test_home.py`: no study; a ready study: `tested` takes launched and warned variants with a rationale and
  skips one without, `more`, `launches` counts launched, warned and rejected and not proposed,
  `auditor_calls` from the ledger (and null without `l2_by_model`), `ended_at` from the manifest (and null
  when absent or malformed), `claims.answered_by_you` and `marks` count only the caller's answers; an audit
  not uploaded and one parsing; `seen` false until every claim is answered and true after (17-A then
  tests its own rule); `has_writeup` false; `new` against `since`; runs order (not pinned first), deleted runs left out,
  `runs_total`; `project` facts; 404 for a non-member, a bound token of another project and a share link;
  `home` writes nothing.
- `test_shell_api.py`: counts (disabled agents and deleted runs left out, studies at 0), `agents` order and
  `activity` null, pinned order, the cap of 5 and `pinned_total`.
- `test_find.py`: each group; ranking (prefix, `run` first, digits match the id); limits; 422 over 200;
  empty under 2; `%` and `_` in `q` match literally; deleted and non-ready runs' samples and findings left
  out; deleted and rejected highlights left out; a finding without a string `title` uses `summary`, and one
  with neither is skipped; membership; the 100,000-sample timing.
- `test_studies.py`: the four new list fields.
- `test_reading_tools.py` (link previews): Home, Runs (also `?pr=`), Studies, Agents titles. `test_mcp.py`: the
  tag URL. `test_oauth.py` (llms.txt): the two project lines.

Web (vitest):
- `lib/palette.test.ts`: `looksLikeQuestion` ("why" with 3 words, "is" alone, two words, a trailing "?");
  `score`; group order for an empty query, for text and for the review state; the Ask row stays first and
  is selected only for a question; selection kept by id when server rows arrive; `askAgent` (stored key,
  ready or working, first by name); `parseAsk` with `@handle `; the action stack (newest first,
  unregister); `registerPaletteActions` (a source replaces its own actions, unregister removes them, app
  actions follow page actions in Do); `usePageOverflowActions` lists only `overflow` actions; no Ask row while
  a page holds the panel.
- `lib/sidePanel.test.ts`: `defaultOpen` per kind and width (closed at 1100 and under, stored choice above,
  the page's `defaultOpen` over the kind's); `readPanelParams` keeps `thread`, `comment`, `ask`; storage
  failure falls back; `openPanel` with a Details target, a thread key and an element id; `takeAsk` returns the
  pending question once; `hold` hides the count, drops targets and the pending ask; tabs without content are
  not available; the newest registration wins and unmounting restores the previous one.
- `misc.test.ts` (`lib/shell.ts`, `lib/scope.ts`, `lib/projects.ts`): `shellLayout` for the two focused
  paths, the welcome, the three review paths, the judge audit page (app) and ordinary pages; `isReadingPage`
  (sample, compare, report routes; not `/pages/new` or `/pages/:id/edit`); the places' active rules (Runs on a
  judge audit page); `inProjectScope` with
  `/studies/`; `scopeKey` and `noteStudyProject`; the sticky project on `/inbox` and none on `/admin`;
  `runsPath`; `RUNS_KEYS` redirect test; settings nav "Agents" links to `/agents`.
- `lib/home.test.ts`: the run note (every status word, `stalled`, worst level only, rejected ops plural, an
  unknown status word passed through); the claims line copy; the doors for `blind` `none` and `open`
  ("Review them blind" primary, starting blind review), `closed` or every claim answered ("See the claims"
  primary), no claims, no write-up, no audit and a failed audit, with exactly
  one primary door in each; the header rule (first visit, nothing new, something new); the audit
  state words; facts left out when null.
- `keys.test.ts`: `g h`; `createKeyReader` still ignores modified keys.
- `kit.test.ts` (a new block): `Popover` placement math for the three placements; the new icons in
  `ICON_NAMES`.
- `styles.test.ts`: passes unchanged.

Browser (all written by 14-F): `palette.cjs`, `panel.cjs`, and the edited `browser_check.cjs`, `shell.cjs`,
`contrast.cjs` and `reading.cjs` (section 6.2), at 1280, 1000 and 390, both themes, keyboard only, and once
with reduced motion (spec 19's `motion.cjs` covers the movements).

## 10. Work packages

The schema of section 4.1 is built by package 00-schema (it writes `models.py` and every migration of the
redesign, 0024 to 0031, before any backend package starts). No package below edits `src/cosmos/models.py` or
adds a migration. Paths under `web/src/` are written from there.

| Id | Title | Layer | Owns (creates, or is the main editor of) | Hunks in shared files | Depends on | Verified by | Size |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 14-A | Backend | backend | `src/cosmos/visits.py` (new), `src/cosmos/api/home.py` (new: visit, home, shell, find), `src/cosmos/api/previews.py`, `src/cosmos/api/connect.py`, `tests/test_visits.py`, `tests/test_home.py`, `tests/test_shell_api.py`, `tests/test_find.py` | `src/cosmos/api/app.py`: one `ROUTERS` line (`home`); `src/cosmos/api/studies.py`: the four list fields (first; 17-A after); `src/cosmos/mcp/tools.py`: the tag URL at `:2320` (15-B's hunk is separate); `tests/test_studies.py`, `tests/test_reading_tools.py`, `tests/test_oauth.py`, `tests/test_mcp.py`: new cases | 00-schema | `uv run pytest -q`, `uv run ruff check src tests scripts` | M |
| 14-K | Kit additions | web | `components/ui/Popover.tsx`, `components/ui/PageHeader.tsx`, `components/ui/Icon.tsx` (seven icons; first, 17-E adds `lock` after), `styles/ui/page.css` | `styles/ui/overlay.css`: `.popover-up` (first; 15-A and 18-I after); `components/ui/kit.test.ts`: a new block (after 19-B); `pages/DevKitPage.tsx`: a new section (after 19-B) | 19-A; 19-B (before the `kit.test.ts` and `DevKitPage.tsx` hunks) | `npm run lint`, `npm run test`; `node scripts/browser_checks/kit.cjs` on the mock build; `/dev/kit` in both themes | S |
| 14-B | Frame | web | `App.tsx`, `pages/SharedApp.tsx` (`BrandMark`, `switchTheme`), `components/Layout.tsx`, `components/Sidebar.tsx` (new), `components/AccountMenu.tsx` (new), `components/PhoneBar.tsx` (new), `components/Bell.tsx`, `components/WelcomeCallout.tsx`, `pages/ProjectsPage.tsx` (rename of `pages/HomePage.tsx`), `styles/pages/projects.css` (rename of `pages/home.css`, after 19-A's blocks), `pages/InboxPage.tsx`, `pages/AdminFeedbackPage.tsx`, `pages/MyFeedbackPage.tsx`, `pages/GuidePage.tsx` (18-J's prose hunk after), `lib/shell.ts`, `lib/scope.ts`, `lib/projects.ts`, `styles/shell.css` (after 19-A's section 3 blocks), `mock/home.ts` (new); stubs with the section 5.5 signatures that 14-C, 14-D and 14-E take over: `pages/HomePage.tsx`, `pages/StudiesPage.tsx`, `components/Palette.tsx`, `components/SidePanel.tsx`, `lib/palette.ts`, `lib/sidePanel.ts`; the empty stylesheets of 5.2 (14's, and 15's, 16's, 17's and 18's, each then owned by its spec) | `api.ts`: types and calls of 4.2, the `api.pin` event, `noteStudyProject` in `api.studies` and `api.study` (the only edits to existing lines), then an appended block; `mock/server.ts`: an appended block; `styles/tokens.css`: the "shell (spec 14)" block after 19-A's; `styles/index.css`: the scaffold hunk of 5.2; `hooks.ts`: `useShell`, `useVisit`; `pages/ProjectSettingsPage.tsx`: the `:584` link; `lib/misc.test.ts`: the shell cases | 14-K; 19-A, 19-B, 19-C (`useSlidingMarker`, `BrandMark`, `switchTheme`); 14-A's shapes as written in 4.2 (the mock serves until 14-A lands) | `npm run lint`, `npm run test`, `npm run build`, `npm run build:mock`; `kit.cjs`, `theme.cjs` and `motion.cjs` on the mock build; a manual pass of 2.1 to 2.5, 2.10 and 2.12 at 1280, 1000 and 390 in both themes. Knowingly breaks, until 14-F lands: `browser_check.cjs`'s runs pages, `switcher()`, bell flow, `openFeedback` and `/` steps; `shell.cjs`'s header, scope, missing, menus, Help, phone, tablet, title-edge and welcome checks; `contrast.cjs`'s Help-menu states; `reading.cjs`'s sticky toolbar; the guide's switcher shot | L |
| 14-C | Palette | web | `components/Palette.tsx`, `lib/palette.ts`, `lib/palette.test.ts`, `styles/palette.css`, `components/Shortcuts.tsx` and `lib/keys.ts` (first; 15, 16-G, 17 and 18-B add their rows after) | `lib/keys.test.ts`: the `g h` case | 14-B | `npm run lint`, `npm run test`; the palette by hand on the mock build at 1280 and 390, keyboard only. Its browser check (`browser_checks/palette.cjs`, the row of 6.2) is written by 14-F; until then `browser_check.cjs`'s `/` step stays broken | M |
| 14-D | Side panel | web | `components/SidePanel.tsx`, `components/panel/Details.tsx` (new), `lib/sidePanel.ts`, `lib/sidePanel.test.ts`, `styles/side-panel.css` | none | 14-B | `npm run lint`, `npm run test`; the panel by hand on the mock build at 1280, 1000 and 390. Its browser check (`browser_checks/panel.cjs`, the row of 6.2) is written by 14-F | M |
| 14-E | Home and Studies | web | `pages/HomePage.tsx`, `pages/StudiesPage.tsx`, `components/FirstRun.tsx` (new), `components/home/StudyCard.tsx` (new), `components/home/RunRow.tsx` (new), `lib/home.ts`, `lib/home.test.ts`, `styles/pages/home.css`, `styles/pages/studies.css` | `components/Sidebar.tsx`: the pinned rows' `LevelStar` (one hunk; no other package edits the file then) | 14-B; 14-D (`usePanel`; 14-B's stub until it lands); 18-A (`StarStrip`, `LevelStar`); 14-A for live data | `npm run lint`, `npm run test`; Home and Studies on the mock in every state of 2.8 and 2.9, both themes, 1280 and 390. The "home" and "studies" pages of the check scripts are added by 14-F | M |
| 14-G | Home: agents block and shelf | web | `components/home/AgentsBlock.tsx` (new) | `pages/HomePage.tsx`: `threadsLead`; `components/home/StudyCard.tsx`: the shelf column; `styles/pages/home.css`: the `.home-agents` rules | 14-E; 15-G (`lib/agents.ts`, `ThreadsTab`); 15-K (`Agent` fields in `api.ts`); 16-F (`ReportsShelf`, `api.studyReports`); 19-B (`Satellite`) | `npm run lint`, `npm run test`; Home on the mock with agents in each activity, one working, and a study with shelf items, both themes, 1280 and 390 | S |
| 14-F | Checks and contract docs | checks-docs | `scripts/browser_checks/palette.cjs` (new), `scripts/browser_checks/panel.cjs` (new), `scripts/make_guide_shots.cjs` and `web/src/lib/guide-shots.json` (first; 18-J adds the comments shot after), the retaken `web/public/guide/*.webp` | every hunk of 6.2 in `scripts/browser_check.cjs` (with `palette.cjs` and `panel.cjs` in its `REFRESH_CHECKS`), `scripts/browser_checks/shell.cjs`, `contrast.cjs`, `reading.cjs` (after 19-D; 18-J, 15-L, 16-K, 17-F and 19-E after); `scripts/smoke_stack.py`: its block; `docs/SPEC.md`: the sections of 6.4; `docs/ui.md`: the layer and Ownership rows; `docs/specs/README.md`: the migration row `0024_project_visits` \| 14; `CHANGELOG.md`: its entry and Deploy note | 19-D; 14-A, 14-B, 14-C, 14-D, 14-E, 14-G | `node scripts/browser_check.cjs` and each `browser_checks/*.cjs` on the mock build and against a stack, one at a time; `uv run python scripts/smoke_stack.py` | L |

Order: 14-A starts when 00-schema has merged. 14-K starts after 19-A and 19-B. 14-B starts at once and
merges after 14-K and 19-A to 19-C. 14-C, 14-D and 14-E start when 14-B lands and run together; they own
disjoint files (14-B's stubs pass to them; 14-E's one hunk in `Sidebar.tsx` touches a file neither of the
others edits). 14-G follows 14-E once 15-G and 16-F have landed. 14-F is last of this spec, and in the
ruling's chain of check and contract edits it comes after 19-D and before 18-J, 15-L, 16-K, 17-F and 19-E.

Check scripts and contract docs. No page package of this spec (14-A to 14-E, 14-G, 14-K) edits
`scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md` or
`CHANGELOG.md`. 14-F owns all of this spec's hunks in them (section 6.2, 6.4), including the two new checks
`palette.cjs` and `panel.cjs`. Each page package runs the existing checks it can and names, in its "Verified
by" cell, the ones it knowingly breaks until 14-F lands.

Shared files. Each package edits only its own hunks, in its own commit:
- `web/src/api.ts`, `web/src/mock/server.ts`: appended blocks per package; 14-B's three edits above are the
  only edits to existing lines.
- `web/src/App.tsx`, `web/src/pages/SharedApp.tsx`: 14-B first; 15-I, 16-F, 17-D and 17-G add route rows.
- `web/src/styles/tokens.css`: 19-A first, then 14-B's block, then 16-F, 17-E and 18-A.
- `web/src/styles/index.css`: 19-A first, then 14-B's scaffold hunk; no later package edits it.
- `components/Shortcuts.tsx`, `lib/keys.ts`, `lib/keys.test.ts`: 14-C first; then 15 (its `@` line), 16-G
  ("Write-up" group: `j`, `k`, `c`), 17 (`1, 2, 3`, `e`) and 18-B ("Run grid" rows).
- `components/ui/Icon.tsx`: 14-K first, then 17-E (`lock`).
- `components/ui/kit.test.ts`: 19-B first, then 14-K, then 17-E. `pages/DevKitPage.tsx`: 19-B first (19-C
  after it), then 14-K, then 15-A, 17-E and 18-I in their hunks.
- `styles/ui/overlay.css`: 14-K first, then 15-A and 18-I. No package of spec 19 edits it or
  `components/ui/Dialog.tsx`.
- `pages/ProjectSettingsPage.tsx`: 14-B's one link; 16-J, 15-I and 18-I their own hunks.
- `src/cosmos/api/home.py`: 14-A creates it; 15-C (`activity` on `/shell`), 16-D (`has_writeup`) and 17-A
  (`seen`) each replace one line.
- `src/cosmos/api/app.py`: one `ROUTERS` line per package.
- `scripts/browser_check.cjs`, `scripts/browser_checks/*.cjs`, `scripts/smoke_stack.py`, `docs/SPEC.md`,
  `docs/ui.md`, `docs/specs/README.md`, `CHANGELOG.md`: only checks-docs packages edit them, one after
  another in the ruling's order: 19-D (context creation and the reduced-motion harness), 14-F, 18-J, 15-L,
  16-K, 17-F, 19-E. Each keeps to its own hunks or rows.

Seams:
- 15: 15-G replaces `SidePanel.tsx`'s Threads marked line with its `ThreadsTab` and 15-H replaces the Ask
  marked line with its `AskTab`, two hunks after 14-D (5.5); `ThreadsTab` calls `setTabCount`; it reads
  the registration's `scope`, `targets`, `threadsLead`, `threadsAfter` and `transcript`; the Ask tab takes the pending question with `takeAsk()`. 15 marks its
  composer `[data-panel-autofocus]` and owns Esc there; reads `thread`, `comment` and `ask` from the URL the
  frame keeps; writes `cosmos.ask.agent.<project>`, whose rule the palette's Ask row repeats. 15-C replaces
  `/shell`'s `activity` line in `api/home.py`. 15's `lib/agents.ts` gives the Agents block its words and
  states (14-G). 15 adds "Comments take Markdown." to the `?` overlay's `@` line after 14-C. 15-I replaces
  the interim `/p/:project/agents` route in the commit that adds its redirect.
- 16: 16-D replaces `has_writeup`'s line in `api/home.py`; `ReportsShelf` and `api.studyReports` for Home
  (14-G); 16-F adds its route rows to `App.tsx` and `pages/SharedApp.tsx` (its report routes are reading
  pages, 2.2); report views register the panel with `hold` while veiled; 16-G adds the "Write-up" keys after
  14-C; its stylesheets' import lines come from 14-B.
- 17: its review routes use the review layout (2.12); 17-A replaces `seen`'s line in `api/home.py` and adds
  `question` and `seen` to the list rows after 14-A; the study page registers `usePanel` with `hold` and
  `defaultOpen: false`; StudyPage's "Studies" crumb links to `/p/{project}/studies`; 17-E adds `lock` to
  `Icon.tsx` after 14-K; 17 adds its `?` overlay rows after 14-C; 17-D and 17-G add `App.tsx` rows; 17 marks
  the Write-up tab's panel `data-reading`.
- 18: imports `runsPath` and `RUNS_KEYS` (18-G deletes `KEYS`); calls `usePanel`, `openPanel(tab, target?,
  opts?)` and `usePaletteActions` as 5.5 writes them, with `threadsAfter` and `transcript` on the sample
  page; owns the run page's Details section ids (`run-health`, `run-warnings`, `run-findings`, `run-meta`,
  `run-factors`) and handles `#finding-{index}` itself (the aside's finding for the first two, else
  `openPanel("details", "run-findings")` and a scroll to `#finding-{index}`); switches RunsPage to `FirstRun`
  and removes `WelcomeCallout` there; supplies `StarStrip` and `LevelStar` (18-A); 18-B adds keys after
  14-C; 18-J edits check hunks and `make_guide_shots.cjs` after 14-F.
- 15, 16, 17, 18: a page with a ⋯ menu renders `usePageOverflowActions()` after its own items (5.5).
- 19: `BrandMark`, `switchTheme`, `useSlidingMarker`, `useArrival`, `Satellite`, the `--dur-*` and
  `--travel-*` tokens, `rise-in`, `sheet-in`, `slide-in-start`, `slide-in-end`, `slide-out-end`, the empty
  drawings. The
  sidebar's marker class is `.nav-marker`. `pages/home.css` becomes `pages/projects.css`: 19-A's
  `.hero-mark` and card blocks move with it.

## 11. Decisions

1. `/p/:project` is Home; any runs filter key on it redirects to `/p/:project/runs` with the same query, so
   old links work.
2. The sidebar is the only navigation; the header and strip go; phones get a 48px bar and a Menu sheet.
3. The six places show in every project, "Studies" included when a project has none, so the navigation never
   changes shape.
4. Project settings moves from the strip to the switcher, the palette and the Menu sheet, for every member
   as today. Its sections, and the account settings sections, stay lists a later feature adds to.
5. The Help menu merges into the account menu with all its items, "My feedback" included.
6. The bell stays: its button becomes the sidebar's Inbox row and keeps its panel (the brief's "inbox and
   bell" must not break, and Needs attention lives there).
7. On `/inbox`, settings, guide and `/compare` the sidebar keeps the current project's places with none
   active, so opening the Inbox does not rip the places away; `/` and admin show "Projects".
8. Blind review and the judge audit item use the review layout with no chrome of their own: spec 17 draws
   the header, the palette is navigation only, agents are absent, and the shell sends no request
   (Principle 4).
9. The palette is its own `<dialog>`, not the kit `Dialog`: no title bar, and its own width and phone sheet.
10. While typing, the palette's order is fixed (Ask, then one Go to group with server rows appended), so the
    row under the selection never moves.
11. `find` searches names and titles; message text stays with `/api/search`, shown as one count row. No
    trigram index until a project outgrows the timing test.
12. "New since you were here" comes from `project_visits` with a 30-minute gap, per person, sessions only.
13. "Calls by the auditor" is the ledger's `l2_by_model.*.calls` (the number the board shows); the end time
    is the audit run's manifest `finished_at`.
14. Home keeps both doors, with one primary button on the card at any time. "Review them blind" is the
    primary door while the viewer may still review the study blind (RULINGS, "Sixth round"), then "See the
    claims" is; "Read the write-up" is always second and opens the write-up, shown (spec 17's veil only while
    the viewer reviews blind). Home shows only the viewer's own answers and the auditor's ledger words; no live mark for an
    audit cosmos cannot see running.
15. At or under 1100px the panel never opens by itself, so a tablet never opens covered.
16. `Command.tsx` keeps its name; the new component is `Palette`.
17. The panel contract is one `usePanel` registration with a `hold` that replaces Threads and Ask, and one
    `openPanel(tab, target?, opts?)` whose target is a Details section id or a thread key.
18. The palette's registry and the pages' ⋯ menus take actions from features built later
    (`registerPaletteActions`, `overflow`), and status rows carry an empty `.row-marks`, so a later "steered ·
    n" or "Launch" needs no change here.
19. A clean run's star is the neutral star colour; counted labels are plain `--fg-2` text; the stars carry
    the colour.
20. The Agents block on Home is this spec's component with spec 15's data and words; the rest of the
    Threads tab is spec 15's.
21. 14-B lands every redesign stylesheet's import line at once, so `index.css` has one editor after 19-A.

No question is open.
