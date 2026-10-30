# Web UI: tokens, kit and styles

How the web app's styles are organised, and who owns what during the v2 UI refresh (SPEC.md, "v2: UI
refresh"). The refresh fills in the section marked *to come*.

## Stylesheets and cascade layers

`web/src/main.tsx` imports `web/src/styles/index.css`, which declares the layers once and imports every file:

```css
@layer tokens, base, ui, shell, pages;
```

A later layer wins over an earlier one whatever the selectors' specificity, so a page rule beats a kit rule
and a kit rule beats a base rule. Each file wraps all of its rules in its layer (`@layer pages { ... }`).

| Layer | Files | What goes there |
|---|---|---|
| `tokens` | `tokens.css` | custom properties per theme; the only file with literal colours |
| `base` | `base.css` | element defaults, focus, code, small utilities (`.muted`, `.small`, `.sr-only`, `.show-sm`) |
| `ui` | `ui/*.css` | the kit: button, badge, chip, avatar, overlay, page, forms, tabs, panel, table, states, icon, toast |
| `shell` | `shell.css` | topbar, nav, project switcher, user menu, bell, feedback button and dialog |
| `pages` | `pages/*.css` | one file per page or area; `vendor/xyflow.css` (React Flow, loaded with the branch tree) |

A rule goes in the file of the thing it styles. Do not fix a cascade problem with `!important` or a longer
selector: move the rule to the right layer.

`pages/dev-kit.css` is imported by `pages/DevKitPage.tsx` only, so it ships with that page's chunk.

## Tokens

`tokens.css` is the only file with literal colours. It has three tiers:

1. **Semantic roles**, with a value per theme: surfaces, text, borders, the accent, the status quads and the
   overlays. Use these.
2. **Domain aliases**, which name a meaning: authorship (`--author-*`), health (`--health-*`), op outcomes
   (`--op-*`), branch statuses (`--st-*`), the diff, tag dots (`--tag-*-dot`), agent hues (`--agent-1..6`),
   timeline kinds (`--timeline-*`) and the brand mark (`--brand-ring`, `--brand-dot`). Most point at a role.
3. **Deprecated names** (`--text`, `--text-2`, `--muted`, `--link`, `--accent-text`, `--ok`, `--warn`,
   `--warn-bg`, `--danger`, `--shadow`, `--agent-*`, `--amber-*`, `--violet-*`, `--muted-*`), aliases of the new
   names until the end of the refresh (A3). Do not use them in new CSS.

The dark values are written twice, under `@media (prefers-color-scheme: dark)` for `:root:not([data-theme=
"light"])` and under `:root[data-theme="dark"]` for the theme someone picked; `styles.test.ts` fails when the
two blocks differ. Change both.

| Role | Light | Dark | For |
|---|---|---|---|
| `--bg` | `#f6f7f9` | `#111418` | the page |
| `--surface` / `-2` / `-3` | `#ffffff` `#f0f2f5` `#e6e9ee` | `#171b21` `#1d222a` `#262c35` | panels; hover, table heads, disabled; tracks, skeletons |
| `--surface-raised` | `#ffffff` | `#1e232b` | dialogs, sheets, popovers, menus (with `--border-raised`) |
| `--surface-selected` / `--surface-hover` | `#eff2fc` `#f0f2f5` | `#1f2741` `#272d36` | the selected row or item; hover on raised layers |
| `--border` / `--border-strong` | `#dde1e7` `#c5cbd4` | `#2a313b` `#3a434f` | hairlines; buttons, chips |
| `--border-field` | `#858e9c` | `#677180` | the edge of inputs, selects and textareas (3:1) |
| `--fg` / `--fg-2` / `--fg-muted` | `#1c2129` `#4a5361` `#5f6977` | `#e3e7ed` `#b9c1cc` `#9099a6` | text; secondary text; metadata (4.5:1 on every surface) |
| `--accent` / `--accent-hover` | `#3b5bdb` `#3450c1` | `#4a67e8` `#415bcc` | primary buttons, selection edges; hover darkens |
| `--accent-fg` / `--accent-soft` | `#2459c2` `#e8eefc` | `#8db1ff` `#1b2440` | links and selected text; selected fills |
| `--focus` | `#3b6fe0` | `#7aa2ff` | the 2px focus outline |
| `--ok-*`, `--notice-*`, `--danger-*` | `fg` `bg` `solid` `on-solid` | | status: text, soft fill, solid fill, text on the solid fill |
| `--info-*`, `--neutral-*` | aliases | | info is the accent; neutral is the grey of `--fg-muted` |
| `--shadow-1` / `-pop` / `-overlay` | | | cards on hover; popovers and menus; dialogs and sheets |
| `--scrim` | `rgb(15 20 30 / 40%)` | `rgb(0 0 0 / 60%)` | every dialog's `::backdrop` (one rule, `ui/overlay.css`) |

Notice solid fills take dark text (`--notice-on-solid`, 5:1): white on amber is 3.6:1.

**One colour, one meaning.**

| Colour | Means | Never |
|---|---|---|
| accent (blue) | an action, a link, the current selection | a status |
| ok (green) | clean, applied, approved, done | decoration |
| notice (amber) | needs a look: notice health, stalled, pending, off-seat, a limit | a label for metadata |
| danger (red) | dirty, failed, rejected, destructive actions | emphasis |
| neutral (grey) | metadata: adapters, layouts, models, roles, mock, triaged, won't fix | a state that needs action |
| amber and violet edges | authorship only: the auditor writing as an agent, the auditor | anything else |
| tag dots, agent hues | the colour someone gave a tag; telling agents apart | status |

Metadata badges are neutral outlines; status badges are soft fills; solid badges are counts that need action.
Selection is a soft accent fill with an accent edge, never a ring: a ring only ever means keyboard focus.

**Type.** The system sans at 400, 500 and 600, and IBM Plex Mono 400 and 500 (self-hosted from
`web/src/assets/fonts`, Latin subset, OFL licence in `OFL.txt`) for identifiers, code and keys. Sizes are
`--text-11` to `--text-24` with matching `--lh-*` line heights (11/16, 12/16, 13/18, 14/20, 16/22, 20/28,
24/32); the body is 14/20, tables and controls 13, the page title 20/600. `--text-code` (0.92em) sizes inline
mono to its text. Numbers that line up (counts, sizes, durations) use `.num` (tabular figures).

**Space and size.** Spacing is `--s-2` to `--s-48`; radii `--r-3`, `--r-4`, `--r-6`, `--r-10` (overlays) and
`--r-full`; control heights `--h-sm` 26, `--h-md` 30, `--h-lg` 36, and under `(hover: none)` `--h-touch` 40 for
buttons and `--h-touch-sm` 32 for small buttons and chips; widths `--w-wide` 1440, `--w-reading` 960,
`--w-form` 560, `--w-rail` 320, `--w-nav` 200. Breakpoints are 480, 720 (phone layout, sheets) and 1100 only.

**Brand.** The mark is a ring in `--fg` with a dot in `--accent` (`--brand-ring`, `--brand-dot`), in the top
bar, the favicon (`web/index.html`, which follows the system theme) and the server's own pages.

## The kit

Every primitive lives in `web/src/components/ui/` and is exported from `components/ui/index.ts`:

- **Actions**: `Button`, `ButtonLink`, `buttonClass`, `IconToggle`
- **Labels**: `Badge`, `IdentityChip`, `FilterChip`, `Kbd`, `Avatar`, `Icon` (`ICON_NAMES`)
- **Navigation**: `Tabs`, `Segmented`, `SectionNav`, `FacetList`, `PageHeader`, `Crumbs`
- **Containers**: `Panel`, `Card`, `Callout`, `EmptyState`, `Skeleton`
- **Forms**: `Field`, `Input`, `Select`, `Textarea`, `Checkbox`, `FilterBar`
- **Overlays**: `Dialog`, `Sheet`, `ConfirmDialog`, `Popover`, `Menu`, `OverflowMenu`, `ToastProvider`,
  `useToast`, `useConfirm`

The domain wrappers keep their files and names: `HealthBadge`, `HealthGlyph` and `HealthBar` (`compact`) in
`components/Health.tsx`; `OutcomeBadge`, `RunStatusBadge`, `BranchStatus`, `MetaBadge` and `CountBadge` in
`components/Badges.tsx`; `RoleBadge` and `ProjectAvatar` in `components/Projects.tsx`.

Their props are a contract: after A0 they only grow. `/dev/kit` (in `npm run dev` and in mock builds) shows
each one in its variants and states.

Every primitive is styled in `ui/*.css` at its final look (A1). The old class names the pages still use
(`.notice`, `.notice-ok`, `.notice-warn`, `.error-box`, `.empty`, `.field`, `.btn-danger`, `.menu`,
`.popover-panel`, the badge classes) get the same look, so a page changes when its package moves it to the
kit, not before it looks right; A3 removes them.

What the kit adds for pages:

- **Badge**: tones `neutral`, `info`, `ok`, `notice`, `danger`; variants `soft` (status), `outline`
  (metadata) and `solid` (counts that need action); sizes `sm` and `md`.
- **Button**: `primary`, `secondary`, `ghost`, `danger` (solid, for confirmations) and `danger-ghost` (row
  actions: muted until hover). Disabled is one look for every variant (grey, no opacity).
- **Field**: label, control, hint and error stacked (`.ui-field`); two fields in a row keep 16px apart.
  `Input` and `Select` take `size="sm" | "lg"`.
- **FilterBar**: on a wide screen a "Filters" label, the query, up to four controls, "More filters (n)" and
  "Clear" at the row's end, with the active filters as removable FilterChips under it. Under 720px it is the
  query and a "Filters (n)" button that opens a Sheet with the controls (`count` sets n when the caller knows
  better than the active chips). `useMediaQuery(PHONE_QUERY)` is the same switch for pages.
- **Tables** (CSS): `.table` rows are at least 40px (`.table-dense` 32), `.num` cells are right-aligned and
  tabular, `.row-selected` is the selected row, `.row-actions` is a last cell of ghost buttons that shows on
  hover or focus (always on touch screens), and `.table-stack` turns rows into cards under 720px, each cell
  labelled by its `data-label`.
- **Forms** (CSS): `.form-section-title` (16/600 with a hairline above) separates the sections of a long form.
- **Tag colours**: `FilterChip`'s `dot` draws `<span class="chip-dot tag-dot-<name>">`; use the same classes
  for a tag's dot elsewhere.
- **Overlays**: Dialog, Sheet and ConfirmDialog are raised (radius 10, `--shadow-overlay`) over the `--scrim`;
  under 720px every dialog is a bottom sheet with a sticky footer of 40px buttons. A Sheet is 680 wide and
  bottom-anchored on larger screens.

Two details of the contract:

- `Badge` has no outer margin (today's `.badge` has `margin-left: 6px`); its parent sets the gap.
  `PageHeader` keeps today's 8px between the title and its badges.
- Button `Tabs` give each tab the id `tabId(panelId, id)` (`${panelId}-tab-${id}`), for the panel's
  `aria-labelledby`; without a `panelId` the prefix is unique to the list, so two tab lists never share an id.

*To come (A2):* each component's use, do and don't.

## Checks

- `web/src/lib/styles.test.ts` checks the style rules: literal colours only in `tokens.css`; no
  `--violet-*` or `--amber-*` outside it; `--author-*` only in the authorship files; font sizes only
  `--text-*`; weights 400, 500 and 600; radii `--r-*`, `0` or `50%`; spacing `--s-*`, `0`, `auto`, a 1px
  hairline, or `calc()`, `min()` and `max()` of those; the three breakpoints; no `filter: brightness`, no
  opacity on `:disabled`, one `::backdrop` rule; no `dangerouslySetInnerHTML`; inline styles only for values
  from data (bar widths, a project's hue) and never a colour. In package A's files (`tokens.css`, `base.css`,
  `index.css`, `ui/*.css`, `pages/dev-kit.css`, `components/ui/*` and the generic components) a break fails
  the test. Elsewhere it is a warning until A3: the test prints the count per rule and file, and fails only on
  a new literal colour (against `BASELINE`). It also fails when the two dark token blocks differ or
  `package.json`'s dependencies change.
- `scripts/browser_checks/{kit,shell,reading,contrast}.cjs` run inside `scripts/browser_check.cjs`, once per
  configuration (light and dark, 1280 and 390), with the tour's page list in `ctx.pages`.
  - `kit.cjs` checks that the server's build does not serve `/dev/kit`, then, when a mock build is there
    (`npm run build:mock`, or `KIT_DIST`), serves it on a free loopback port and checks `/dev/kit`: no console
    error and no request to another host, unique ids, the tabs, the section nav, no sideways scroll with each
    dialog, sheet, popover and menu open, every dialog's radius, shadow and backdrop, Esc and focus return,
    bottom sheets under 720px, the filter bar's sheet, a 2px focus outline on a button, link, tab, FilterChip
    and menu item, the touch heights, the toasts, and contrast with zero failures. It saves `kit-<config>.png`.
  - `contrast.cjs` audits text (4.5:1, 3:1 when large; disabled controls included; text hidden with
    `aria-hidden` is decoration), field edges (3:1 against the fill and the background around; disabled fields
    are exempt) and the health, status, chip and tag graphics (3:1). At 1280 in both themes it audits the
    pages of the contrast list and writes `contrast-<config>.txt` (page › kind › selector › ratio): warnings
    until A3.
- The server writes a few pages itself (the share link's 404, sign-in and access pages, the OAuth error page).
  `src/cosmos/api/page_style.py` gives them the app's colours per theme, the brand and the EmptyState layout,
  all inline; `tests/test_page_style.py` checks the colours against `tokens.css` and that nothing is fetched.

## Ownership during the refresh

| Package | Owns |
|---|---|
| A: tokens, kit, checks | `styles/index.css`, `tokens.css`, `base.css`, `ui/*.css`, `pages/dev-kit.css`; `components/ui/*` and the generic components (`Badges`, `Health`, `States`, `Forms`, `CopyButton`, `Command`, `Pager`, `DebouncedInput`, `Projects`, `Popover`); `pages/DevKitPage.tsx`; `lib/theme.ts`, `lib/wrap.tsx`, `lib/format.ts`, `lib/styles.test.ts`; `scripts/browser_checks/kit.cjs` and `contrast.cjs`; this file |
| B: shell, lists, run, settings, admin, account | `shell.css`; `pages/{home,runs,run,run-compare,interventions,search,inbox,settings,admin,account,setup}.css`; `App.tsx`, `hooks.ts`, `api.ts`, `mock/*`, `Layout.tsx` and the pages of those areas; `scripts/browser_checks/shell.cjs` |
| C: reading | `pages/{sample,transcript,diff,branches,timeline,exposure,highlights,share,comments}.css` and `vendor/xyflow.css`; the sample page, its tabs, the transcript compare, highlights and shared pages and their components; `scripts/browser_checks/reading.cjs` |

Shared files have one owner; the others ask for an additive change: `api.ts`, `hooks.ts`, `mock/*` and
`App.tsx` (B), `lib/links.ts` (C), `lib/format.ts`, `lib/wrap.tsx` and `components/ui/*` (A).
