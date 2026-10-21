# cosmos web

React 18 + Vite + TypeScript SPA for cosmos. `npm run build` writes `dist/`, which the API serves.

```sh
npm install
npm run dev        # http://localhost:5173, proxies /api and /auth to http://localhost:8000 (override with COSMOS_BACKEND)
npm run dev:mock   # same UI against in-browser fixtures (src/mock/), no backend needed
npm run test       # vitest: pure helpers in src/lib/
npm run lint       # tsc --noEmit
npm run build
```

Layout: `src/api.ts` (typed client for the SPEC HTTP API), `src/lib/` (pure helpers with tests),
`src/components/`, `src/pages/` (one file per route; `pages/sample/` holds the transcript, branch tree and diff tabs),
`src/mock/` (fixtures + request router used when `VITE_MOCK=1`).

Keyboard: `j` / `k` step through transcript messages; arrow keys move between sample tabs.
