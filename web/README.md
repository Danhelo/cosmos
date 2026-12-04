# cosmos web

React 18 + React Router 7 + Vite 7 + TypeScript SPA for cosmos. `npm run build` writes `dist/`, which the API serves. Needs
Node 22.
Route pages load on first use: `src/pages/lazy.ts` lists them, and `App.tsx` and `SharedApp.tsx` take every
page from there (importing a page directly elsewhere puts it back in the first download). Layout's outlet
(`PageOutlet` in `src/components/ErrorBoundary.tsx`) shows the loading rows while a page's code arrives and an
error notice if the page crashes, keeping the sidebar; `PartBoundary` does the same for a part of a page.
`useAsync` (`src/hooks.ts`) aborts a superseded load through the signal it passes to the loader, and returns
no data for new deps unless the call passes `{ keepPrevious: true }`.

```sh
npm ci
npm run dev        # http://localhost:5173, proxies /api and /auth to http://localhost:8000 (override with COSMOS_BACKEND)
npm run dev:mock   # same UI against in-browser fixtures (src/mock/), no backend needed; ?mock_slow=1 delays
                   # every request 800 ms (the brand star's loading turn); ?mock_jitter=SEED delays each
                   # 40 to 1500 ms from a seeded generator, so answers land one by one in an order the
                   # seed repeats (a layout shift that depends on that order); the mock study shows its
                   # conclusions by default, ?mock_blind=1 opens blind review (the veil), ?mock_seen=1
                   # closes it, ?mock_answered=all answers every claim
npm run test       # vitest: pure helpers in src/lib/, the kit, and the style rules (src/lib/styles.test.ts)
npm run lint       # tsc --noEmit, then ESLint (typescript-eslint, react-hooks) with no warnings allowed
npm run format     # Prettier (.prettierrc.json); format:check only reports
npm run build
npm run build:mock # dist-mock/: the mock app, which the screenshot, kit and contrast checks serve
```

Layout: `src/api.ts` (typed client for the SPEC HTTP API), `src/lib/` (pure helpers with tests),
`src/components/ui/` (the kit: Button, Badge, Dialog, Sheet, Menu, PageHeader, SectionNav, FilterBar, Toast,
… exported from `index.ts`, shown at `/dev/kit` in dev and mock builds by `src/pages/DevKitPage.tsx`),
`src/components/` (the app's shared components: the shell's sidebar, phone bar, palette and side panel, and
`threads/`, `ask/`, `home/`, `panel/` and `reports/`), `src/pages/` (one file per route; `pages/sample/` holds
the transcript, branch tree and diff tabs, `run/`, `study/` and `agents/` the parts of those pages),
`src/styles/` (`index.css` imports `tokens.css`, `base.css`, `ui/`, `shell.css`, `pages/`, `print.css` (the
paper) and `motion.css`, every animation, last, each in its cascade layer; see
[`../docs/ui.md`](../docs/ui.md)), `src/mock/` (fixtures + request router used when `VITE_MOCK=1`).

Keyboard: `?` lists every key; `j` / `k` step through transcript messages, `1`–`5` switch the sample's tabs.
Ctrl+F (⌘F) in a transcript opens its find box, which searches every loaded message, not only the rows on
screen (Enter and Shift+Enter step through the matches; Ctrl+F inside the box is the browser's own find).
On a write-up, a report or a page, `f` enters or leaves reading mode. The write-up, a Markdown report, an
image and a page offer Print in the ⋯ menu and the palette; the browser's own ⌘P or Ctrl+P prints the same
paper (`styles/print.css`).
