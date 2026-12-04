# 07 Feedback button

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [01](01-projects.md); forwards to GitHub with [02](02-github-app.md) when
present · Migration: `0010_feedback`

## Goal

Anyone using cosmos can report a bug, suggest an idea or ask a question in two clicks, from any page, without
leaving it. The report carries the context needed to act on it, so nobody has to ask "which run? which page?
which browser?". Admins see every report in one inbox, and reports can become GitHub issues on the cosmos repo.

## Contract

### Database (`0010_feedback`)

`feedback(id, project_id null, user_id, kind enum bug|idea|question, body, context jsonb, screenshot_sha256
null fk blobs, status enum new|triaged|planned|done|wontfix, admin_note text null, github_issue_url null,
created_at, updated_at)`.

### What the context holds

Collected in the browser, shown to the user before sending, each part removable:

- `path` and `query` of the page (no hash beyond `#msg-N`, or `#msg-N-M` from a range link), the project, run
  slug, sample id, branch, message seq (and the last seq of a range) and tab when on those pages;
- app version (git sha baked into the build as `VITE_COSMOS_VERSION`) and server version (from `/api/me`);
- user agent, viewport size, device pixel ratio, theme;
- the last 5 client errors: messages and the first stack frame of `window.onerror` / `unhandledrejection` and of
  failed API calls (method, path, status), kept in a small ring buffer in memory; message texts truncated to 300
  characters;
- an optional screenshot of the current page, taken only when the user ticks "attach a screenshot"
  (`html-to-image`, lazy-loaded so it does not grow the main bundle), uploaded as a PNG blob, at most 5 MB.

### API

| Method + path | Who | Body / query | Response |
| --- | --- | --- | --- |
| POST `/api/feedback` | any logged-in user | `{kind, body≤5000, context, screenshot?: base64 PNG}` | 201 `{id}` |
| GET `/api/feedback/mine` | any user | | the user's reports with status |
| GET `/api/admin/feedback` | site admin | `?status=&kind=&project=` | `{items, total, facets}` |
| PATCH `/api/admin/feedback/{id}` | site admin | `{status?, admin_note?}` | the report |
| POST `/api/admin/feedback/{id}/issue` | site admin | | creates the GitHub issue, returns its URL |

- `body` and `context` are secret-scanned (422 naming the pattern); the screenshot is not scanned as text, so it
  is never forwarded anywhere (below).
- 10 reports per user per hour (429).
- The reporter is notified (bell, [08](08-researcher-ux.md)) when the status changes.

### GitHub forwarding

With `COSMOS_FEEDBACK_REPO=Danhelo/cosmos` and the App installed there with Issues write
([02](02-github-app.md)):

- Automatic for `bug` when `COSMOS_FEEDBACK_AUTO_ISSUE=true` (default false), otherwise by the admin button.
- Issue title: the first line of the body (≤ 80 chars), labels `feedback` and the kind. Body: the text, then a
  "Context" table with path, version, browser and the error lines, then a link to the report in cosmos. It never
  includes transcript text, comment text, run names or the screenshot, because the issue may be readable by
  people outside the project. Project slugs are included only when the project's `settings.feedback_share_slug`
  is true.
- Without the App, the button is hidden and `/issue` answers 409.

### Frontend

- A "Feedback" button in the header (an icon with a label on wide screens, in the user menu on phones), and the
  `?` help overlay of [08](08-researcher-ux.md) lists it. Shortcut: none (to avoid accidental opens).
- The dialog: kind (Bug / Idea / Question), text, "Include page details" (expanded list of what will be sent,
  each with a remove button), "Attach a screenshot" (preview shown), Send. After sending: "Thanks, we got it"
  with a link to "My feedback".
- `/settings/feedback`: the user's reports and their status.
- `/admin/feedback`: the inbox with filters, the context rendered as a table, the screenshot, status and note
  editing, "Create GitHub issue".
- Mock mode: the fixtures and `server.ts` handle the new endpoints.

## Acceptance

- API tests: create, rate limit, secret scan on body and context, admin listing, status change notifies,
  issue creation through a fake GitHub with the exact body (no transcript text even when the context points at
  a run), 409 without the App.
- Vitest for the context collector (ring buffer, truncation, removal).
- `browser_check.cjs`: open the dialog from a sample page at 1280 and 390, send, see it in `/admin/feedback`.

## Deploy notes

Optional: set `COSMOS_FEEDBACK_REPO` once the App is installed on the cosmos repo.

## Open questions

- Should non-admins see each other's feedback (a public board with votes)? Default: no, only their own.
