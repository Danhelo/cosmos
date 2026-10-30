# Web UI: tokens, kit and styles

How the web app's styles are organised, and who owns what during the v2 UI refresh (SPEC.md, "v2: UI
refresh"). The refresh fills in the sections marked *to come*.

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

*To come (A1, A2):* the semantic names, their values per theme, and the "one colour, one meaning" table.
Until then the semantic names in `tokens.css` (`--fg`, `--fg-muted`, `--accent-fg`, `--surface-raised`, the
status quads `--ok-*`, `--notice-*`, `--danger-*`, `--info-*`, `--neutral-*`, the authorship, health, op, tag,
agent and timeline names, `--text-*`, `--s-*`, `--r-*`, `--h-*`, `--z-*`, `--w-*`) point at today's values.
Use them in new CSS rather than the old names (`--text`, `--muted`, `--link`, `--info-bg`, `--agent-*`,
`--amber-*`, `--violet-*`), which go away at the end of the refresh.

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

Every primitive is styled in `ui/*.css` with the semantic token names, so B and C can adopt it now: the
dialog and sheet, menus, toasts, filter chips, SectionNav (a list, or a native select under 720px), FacetList,
FilterBar, PageHeader, Panel and Card, Callout, EmptyState and Skeleton. The kit's classes are its own
(`dialog-*`, `filter-chip-*`, `section-nav-*`, ...), so styling them changes no page. Where a look is today's,
the primitive borrows today's class: Button variants, Badge tones (`badge-new`, `outcome-*`, `badge-warn`; its
soft, outline and solid variants look alike until A1), Callout tones (`notice`, `error-box`), MetaBadge
(`adapter-*`, `layout-badge`, `model-badge`) and the author chips. A1 sets the final token values and looks,
those classes included.

Two details of the contract:

- `Badge` has no outer margin (today's `.badge` has `margin-left: 6px`); its parent sets the gap.
  `PageHeader` keeps today's 8px between the title and its badges.
- Button `Tabs` give each tab the id `tabId(panelId, id)` (`${panelId}-tab-${id}`), for the panel's
  `aria-labelledby`; without a `panelId` the prefix is unique to the list, so two tab lists never share an id.

*To come (A2):* each component's use, do and don't.

## Checks

- `web/src/lib/styles.test.ts` prints, per rule and file, the places that break the refresh's style rules,
  and fails on a new literal colour outside `tokens.css`. It becomes strict file by file during the refresh.
- `scripts/browser_checks/{kit,shell,reading,contrast}.cjs` run inside `scripts/browser_check.cjs`, once per
  configuration (light and dark, 1280 and 390).

## Ownership during the refresh

| Package | Owns |
|---|---|
| A: tokens, kit, checks | `styles/index.css`, `tokens.css`, `base.css`, `ui/*.css`, `pages/dev-kit.css`; `components/ui/*` and the generic components (`Badges`, `Health`, `States`, `Forms`, `CopyButton`, `Command`, `Pager`, `DebouncedInput`, `Projects`, `Popover`); `pages/DevKitPage.tsx`; `lib/theme.ts`, `lib/wrap.tsx`, `lib/format.ts`, `lib/styles.test.ts`; `scripts/browser_checks/kit.cjs` and `contrast.cjs`; this file |
| B: shell, lists, run, settings, admin, account | `shell.css`; `pages/{home,runs,run,run-compare,interventions,search,inbox,settings,admin,account,setup}.css`; `App.tsx`, `hooks.ts`, `api.ts`, `mock/*`, `Layout.tsx` and the pages of those areas; `scripts/browser_checks/shell.cjs` |
| C: reading | `pages/{sample,transcript,diff,branches,timeline,exposure,highlights,share,comments}.css` and `vendor/xyflow.css`; the sample page, its tabs, the transcript compare, highlights and shared pages and their components; `scripts/browser_checks/reading.cjs` |

Shared files have one owner; the others ask for an additive change: `api.ts`, `hooks.ts`, `mock/*` and
`App.tsx` (B), `lib/links.ts` (C), `lib/format.ts`, `lib/wrap.tsx` and `components/ui/*` (A).
