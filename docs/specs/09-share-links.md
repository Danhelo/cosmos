# 09 Share links

Status: built (in 2.0.0; contract in [SPEC.md](../SPEC.md)) · Depends on: [01](01-projects.md) · Migration: `0011_share_links`

## Goal

Show one run, sample or moment to someone without a cosmos account (a reviewer, a collaborator at another lab,
a paper's readers) through a read-only link that expires and can be revoked. This changes design.md's "no public
share links in v1"; it stays off unless a project admin turns it on.

## Contract

### Database (`0011_share_links`)

`share_links(id, project_id, token_hash, prefix, target_type enum run|sample|branch|range, target_id,
created_by, created_at, expires_at null, revoked_at null, include_comments bool default false,
include_files bool default false, views int default 0, last_viewed_at null, note text null)`.

Token: `css_<prefix8>_<secret32>` in the URL `/s/<token>`; only the hash is stored; added to `scan.py`.

### Rules

- The project's `settings.sharing.enabled` (default false) must be true; `settings.sharing.max_days` (default
  30, at most 365, or `null` for no expiry when the admin allows it) caps `expires_at`.
- Who can create: project uploaders and admins. Who can revoke: the creator and project admins.
- What a link reaches: exactly its target and what is under it. A run link opens the run page and its samples; a
  sample link opens that sample (all branches); a branch link opens one branch; a range link opens that sample's
  transcript scrolled to the range, with the rest of the sample visible. Nothing else of the project: no runs
  list, no search, no interventions page, no other runs, no user list.
- Comments are hidden unless `include_comments`; uploaded files (reports, raw `.eval`) unless `include_files`.
  Author logins on shared comments are shown as GitHub logins, avatars hidden.
- A deleted run, a deleted project, an expired or revoked link: 404 with a plain "This link is no longer
  available" page.

### API

| Method + path | Who | Purpose |
| --- | --- | --- |
| POST `/api/share-links` | uploader | `{target_type, target_id, expires_in_days?, include_comments?, include_files?, note?}` → 201 `{url, token}` (token shown once) |
| GET `/api/share-links?project=&target_type=&target_id=` | uploader | the project's links (no tokens) with views |
| DELETE `/api/share-links/{id}` | creator or admin | revoke |
| GET `/api/shared/{token}` | anyone | `{target_type, target_id, project: {name}, expires_at}` |
| GET `/api/shared/{token}/runs/{slug}`, `/samples/{id}`, `/samples/{id}/branches/{key}/messages`, `/events`, `/timelines`, `/diff`, `/comments`, `/files/{path}` | anyone | the same shapes as the private endpoints, limited to the target |

- Shared endpoints send `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, `Cache-Control:
  private, no-store`, and are rate-limited per IP (`COSMOS_SHARE_RATE_PER_MINUTE`, default 120).
- Views are counted (at most once per IP per hour).

### Frontend

- "Share" button on run, sample, branch and range (from [08](08-researcher-ux.md)): expiry choice, include
  comments, include files, note; then the link with a copy button. Hidden when sharing is off, with a hint for
  admins.
- `/s/:token` renders the run or sample pages in a "shared" mode: a banner ("Shared by <login> · expires <date> ·
  read-only"), no header navigation, no comment box, no links outside the target.
- Project settings "Sharing" tab: on/off, max days, and the list of live links with views and Revoke.

## Acceptance

- Tests: creation rules (sharing off, role, max days), every shared endpoint limited to its target (a run link
  cannot open another run's sample by id; a sample link cannot list the run; a branch link cannot read another
  branch), comments and files flags, expiry, revoke, deleted run, rate limit, headers, token never stored or
  logged in clear.
- `browser_check.cjs` opens a shared sample logged out at 1280 and 390 and finds no link leading outside it.

## Deploy notes

None. Sharing stays off until a project admin enables it.

## Open questions

- Allow links without expiry? Default: only if the project admin sets `max_days: null`.
- Should `include_files` on a sample, branch or range link share the run's files? Default (as built): no,
  run links only. A `.eval` holds every sample of its eval and the run's reports cover all of them, so serving
  them through a sample link would reach past its target ("exactly its target and what is under it"); such a
  link with `include_files` shares the sample's store values instead.
