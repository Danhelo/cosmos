# cosmos web

React 18 + Vite + TypeScript SPA for cosmos. `npm run build` writes `dist/`, which the API serves.

```sh
npm install
npm run dev        # http://localhost:5173, proxies /api and /auth to http://localhost:8000 (override with COSMOS_BACKEND)
npm run dev:mock   # same UI against in-browser fixtures (src/mock/), no backend needed
npm run test       # vitest: pure helpers in src/lib/, the kit, and the style rules (src/lib/styles.test.ts)
npm run lint       # tsc --noEmit
npm run build
npm run build:mock # dist-mock/: the mock app, which the screenshot, kit and contrast checks serve
```

Layout: `src/api.ts` (typed client for the SPEC HTTP API), `src/lib/` (pure helpers with tests),
`src/components/ui/` (the kit: Button, Badge, Dialog, Sheet, Menu, PageHeader, SectionNav, FilterBar, Toast,
… exported from `index.ts`, shown at `/dev/kit` in dev and mock builds by `src/pages/DevKitPage.tsx`),
`src/components/` (the app's shared components), `src/pages/` (one file per route; `pages/sample/` holds the
transcript, branch tree and diff tabs), `src/styles/` (`index.css` imports `tokens.css`, `base.css`, `ui/`,
`shell.css` and `pages/`, each in its cascade layer; see [`../docs/ui.md`](../docs/ui.md)), `src/mock/`
(fixtures + request router used when `VITE_MOCK=1`).

Keyboard: `?` lists every key; `j` / `k` step through transcript messages, `1`–`5` switch the sample's tabs.
