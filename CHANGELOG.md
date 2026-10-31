# Changelog

Every release of cosmos: the server image `ghcr.io/danhelo/cosmos`, the `cosmos-evals` package on PyPI and
the upload action `Danhelo/cosmos/action`, which share one version. Versions follow
[semantic versioning](https://semver.org/) from 2.0.0. Each release lists its **Deploy notes**: migrations
(they run when `web` and `worker` start), whether existing runs need `cosmos reindex`, and new or changed
variables.

## [2.0.0] - unreleased

v2 turns cosmos from one team's server into something any lab can install and run.

### Added

- **Projects** ([spec 01](docs/specs/01-projects.md)): runs live in projects with members, roles, linked
  repositories, settings and quotas; site admins approve project requests. Isolation between projects on every
  endpoint.
- **GitHub App** ([spec 02](docs/specs/02-github-app.md)): people sign in through a GitHub App that sees only
  the repositories it is installed on; GitHub Actions upload with the workflow's OIDC token (`cosmos upload
  --github-oidc`, automatic inside Actions without a token) as the repository's bot user; a `cosmos` check run
  on every CI upload with the run's health and its comparison with the baseline, and optionally one PR comment
  kept up to date; pin on merge; webhooks keep installations and repo links in step; `/github/setup` links the
  installed repositories to projects; `cosmos github-sync`; the "Via" row on CI runs. Feedback reports become
  issues through the App.
- **Inspect ingest and adapters** ([spec 03](docs/specs/03-inspect-ingest.md)): any folder of Inspect logs or a
  single log, grouped by task and model; adapters for Orbit, orbit_audit, `inspect_swarm` and per-agent
  conversations; panels, metrics, limits and store values on the sample page.
- **MCP server** ([spec 04](docs/specs/04-mcp-server.md)): any MCP client (Claude, ChatGPT, Codex, Claude
  Code, Cursor, VS Code, Gemini CLI) reads runs at `/mcp` as the person who connects it, with cosmos as its own
  OAuth 2.1 server (consent page, dynamic client registration, client metadata documents); **Connect an agent**
  and **Connected apps** in the user menu; comments made through an app show "via <app>"; `/llms.txt`; a
  per-user rate limit across the API and MCP.
- **Agents in threads** ([spec 05](docs/specs/05-agents.md)): add agents on a project's **Agents** tab and
  @-mention them in any comment (the box completes people and agents); a mention lands in the agent's inbox,
  the thread shows "waiting for @agent", its progress and its reply with an agent badge, "run by <owner>" and
  the model label. Each person brings their own agent and credentials: `cosmos agent run --agent <handle> --
  codex` (or `claude`, `gemini`, any ACP agent with `--acp`, any script with `--exec`) answers from your own
  machine with its own login; a hosted agent runs in the worker on your API key (Anthropic, OpenAI or an
  OpenAI-compatible server) with daily budgets; a webhook agent is told about each mention; anything else reads
  the inbox over REST or MCP (`cosa_` agent tokens). Agents act with their owner's current access, may propose
  highlights, may answer a range of messages, and are guarded against loops (depth 3 across threads,
  per-thread and per-agent caps). Owners and project admins disable an agent; one a project admin disabled
  only a project admin enables again. A project can run a triage agent on every new run. Mentions of people and agents' answers reach the
  bell, inbox and email through the notifications above, once each.
- **Run health and comparison** ([spec 06](docs/specs/06-health.md)): clean, notice and dirty badges with
  their flags on the runs list, run and sample pages; a comparison with the run's baseline (automatic or
  picked) and regression rules per project (the **Health rules** tab); `cosmos health` recomputes health
  without re-parsing.
- **Feedback** ([spec 07](docs/specs/07-feedback.md)): a Feedback button on every page sends a bug, an idea
  or a question with the page details the sender chose and an optional screenshot; **My feedback** for the
  sender and **Admin → Feedback** for site admins, with optional GitHub issues.
- **Highlights, notifications and saved searches** ([spec 08](docs/specs/08-researcher-ux.md), parts 8.3, 8.7
  and 8.8):
  - highlights: select text in a transcript (or press a message's highlight button) to save a quote with tags
    and a note; the project's **Highlights** board filters, groups and exports them as Markdown, CSV or JSON
    lines; each project has a tag vocabulary (Settings → **Tags**); agents propose highlights over MCP
    (`add_highlight`, `list_highlights`) and a person confirms them;
  - notifications: a bell in the header and `/inbox` for mentions, replies, your runs being ready or failing,
    their regressions against the baseline, your feedback's status, confirmed highlights and saved-search
    hits; per-kind web and email choices on **Notification settings**; optional email (mentions within a
    minute, the rest in a daily digest) and a per-project Slack or Discord webhook with each run's health;
  - search: filters (scenario, condition, author, agent, kind), an Interventions mode, and saved searches that
    can notify you about new runs.
- **Reading tools** ([spec 08](docs/specs/08-researcher-ux.md), parts 8.1, 8.2, 8.4, 8.5, 8.6 and 8.9):
  - range links: click a message's `#` and Shift-click another to select messages `#a`–`#b`; the link
    (`#msg-a-b`) opens the same selection, and the range bar comments on it or shares it;
  - link previews: each page's title and Open Graph tags name the run, sample or page for someone who can open
    it, and say only "cosmos" to everyone else (a chat app's unfurler included);
  - compare any two samples or branches side by side at `/compare` ("Compare with…" on the sample page, which
    offers the baseline run's same cell, and "Compare two…" on the run grid); the MCP tool `compare_samples`
    returns the same rows;
  - Reproduce: the command that reruns a run or a sample, with secrets left out;
  - keyboard: `j`/`k`, `n`/`p`, `[`/`]`, `c`, `h` (highlight the selection), `e`, `/` and `g` jumps, and `?`
    for the list;
  - the Exposure tab: which agents saw each post the auditor wrote or rewrote, and at which revision.
- **Share links** ([spec 09](docs/specs/09-share-links.md)): opt-in, expiring, read-only links to a run,
  sample, branch or range of a transcript for people without an account, at `/s/<token>`; project admins turn
  sharing on and set the longest lifetime.
- **Distribution** ([spec 10](docs/specs/10-distribution.md)):
  - the CLI on PyPI as `cosmos-evals` (`uv tool install cosmos-evals`), without the server's dependencies;
    the server is `cosmos-evals[server]`, and the package includes the built web app;
  - `cosmos --version` and `cosmos doctor` (checks the config, the server and its version, the token and where
    an upload would go);
  - the upload action, `uses: Danhelo/cosmos/action@v2`, with a token or GitHub's OIDC token;
  - a first-run setup at `/setup`: the server prints a one-time setup code, and the page registers the
    server's GitHub App through GitHub's manifest flow, makes the first person to sign in the site admin,
    creates the first project, checks storage and takes an optional contact address;
  - `/healthz` and `/api/me` report the server's `version` and the oldest CLI it supports (`min_cli`); an older
    CLI warns with the upgrade command. `GET /api/whoami` tells a token's owner and project.
- `cosmos rescan [--project SLUG] [--run SLUG] [--since DATE] [--quarantine]`: scans stored runs again with the
  current secret patterns (every stored file, `.eval` members decompressed and streamed from disk or S3, each
  run's manifest and the transcript text parsed from its logs) and prints the pattern names that hit per run and
  file, never the text; exits 1 when anything hit. A file that hits is no longer served, reused or parsed.
  `--quarantine` soft-deletes the runs with a hit (gone from every view, share link and MCP tool; a project admin
  can restore them).
- `SECURITY.md`, `CONTRIBUTING.md` and this changelog.

### Changed

- The server commands (`serve`, `worker`, `migrate`, `health`, ...) need the `server` extra; without it they
  say so.
- The self-hosting guide is organised around three ways to run cosmos: one VM with compose and Caddy,
  Coolify, or an existing Postgres and S3.
- A site admin can sign in before any project exists.
- The secret scan finds a key at the start of a line in a log (right after a JSON escape such as `\n`, `\t` or
  `\uXXXX`, or a percent-encoded byte), which it missed before, and cosmos's own `cos_` tokens. Comments are
  scanned too. A refusal names a zip member whose name is the secret as "a member's name".
- `deploy/entrypoint.sh` runs `cosmos github-sync` (and `rescan`) like the other server commands; before,
  `docker compose run web github-sync` tried to run a program of that name.
- UI refresh, tokens and kit: one meaning per colour (a blue accent for actions and selection; neutral
  outlines for metadata; violet and amber only for authorship), a darker primary blue in dark mode, raised
  surfaces and one scrim for every dialog, buttons that stay readable when disabled, 40px touch targets on
  phones, a fixed type scale with tabular numbers, and IBM Plex Mono served by cosmos itself. The brand mark is
  a ring and an accent dot, also in the favicon. The pages the server writes itself (an expired share link,
  sign-in and access pages, OAuth errors) look like the app in both themes and end with one button: an
  expired share link offers "Sign in to cosmos", the signed-out and no-access pages "Sign in again". Disabled
  row actions and checkboxes look disabled, table rows keep their density, and the "⋯" menus take focus when
  opened from the keyboard.
- UI refresh, the kit's shared parts: short notes ("toasts") after an action, with Undo where it applies,
  which pause under the pointer or the keyboard focus (and go on time again after a keyboard Undo, with focus
  back where it was), show a failure with an icon, stay visible above an open dialog without playing again
  when it opens or closes, and form one even, full-width stack on phones; one confirmation dialog for
  destructive actions (where the name must be typed, the field has focus and Enter confirms); page actions on
  the title's row, after the meta line on phones; a failed copy says the browser blocked it and holds the
  text to copy by hand; disabled selects as readable as other disabled fields; screen readers hear the current
  section in a section nav on every page of it.
- UI refresh, the shell: the header shows a project's switcher, pages and search only on that project's pages
  ("All projects" elsewhere); a **Help** menu holds the keyboard shortcuts, Send feedback (the header's
  Feedback button is gone), My feedback and the docs; the avatar menu holds Settings, Site admin, the theme
  and Sign out, and a site admin's bell and avatar show what waits. Account settings, site admin (with new
  **Users** and **Server** sections at `/admin/users` and `/admin/server`; `/setup` sends a signed-in site
  admin there once the server is claimed) and project settings (sections in groups) get a section nav, the
  consent page, project requests and the welcome page a focused layout, phones a one-row header with a
  strip of the project's pages, and every page a header with crumbs. Page titles and signed-in link previews
  name the page, then where it sits (`Members · Settings · default · cosmos`), a sample's and a transcript
  comparison's too (`release_team / l1 / epoch 1 · <run> · default · cosmos`).
- UI refresh, the shell (review fixes): the header never shows the project opened last on a project you are
  not in, a run that is not there or while another project's run loads; from 720 to 1100px the search is a
  button and the header's parts no longer overlap; Site admin › GitHub App shows the App and its install link;
  a run's crumbs show its PR as a chip; a missing run is a calm "Run not found." page; the avatar menu is one
  menu with aligned labels, and on phones it holds Send feedback and Docs instead of a Help button; the
  focused layout has one theme control and no site admin items. Where the search is a button, `/` opens it
  with the caret in the field, and the open search closes once focus leaves it.
- The sample page is easier to read (SPEC.md, "v2: UI refresh › Reading"). Its header shows the run and the
  sample's place in the grid (‹ n of N ›), with Compare with…, Share and ⋯ (Reproduce…, Copy link). Under it,
  an outcome strip gives the health and flags, the scores, the answer (linked to its message), the ops and
  the limit. Notes and Details sit in a rail beside the transcript, or in one sheet on smaller screens, and
  the first message is on a phone's first screen. The toolbar is compact with a View control (Channel posts |
  Model chat | One agent; "All (chat)" is now Model chat) and agent chips and stays at hand on phones too,
  where Notes and Details float at the bottom; the message cards have one meta line with their actions always
  shown, a selected range reads as a selection, and Share, highlight, Reproduce and the keyboard overlay are
  one kind of dialog.
- The reading tools (SPEC.md, "v2: UI refresh › Reading", step C2): the auditor's ops and seat turns fold
  into one provenance row on the message they wrote, and long prompts fold to two lines (a repeated one to
  "Same system prompt as #2"); each agent of a multi-agent sample has a hue of its own; the timeline says
  where each wake was and folds quiet wakes; the branch table has Diff with parent; a selected range has
  Highlight and Share… (with the range filled in); new keys Shift+J/K, Esc, y, s, 1–5 and Shift+E; a triage
  bar for `?queue=health:<level>`; Compare with… puts the scenario's other conditions first; Compare
  transcripts picks each side by run, cell and epoch, or from the samples viewed lately in this browser;
  highlights are neutral cards with the quote on its own surface and Open in transcript on the range, with
  the board's filters in a sheet on phones; a shared page says what it shares in an info callout instead of
  a database id; copying a link shows a toast.
- UI refresh (review fixes): the @-mention bots are drawn in neutral greys, so violet means the auditor only;
  a missing sample and a share link that stops opening are calm full pages like the others, with a heading
  and a way on; Highlights has the same header as its sibling pages; on phones the sample header fits one row
  and focus never hides under the floating Notes bar; the theme choice is inside the avatar menu, and Help and
  the avatar button announce their menus; choosing a menu item, marking all read, starting a comparison,
  approving a request or creating and revoking a share link keep keyboard focus where the work goes on; one
  disclosure chevron on the sample page, a JSON viewer in text shades, aligned message actions, a project
  name that is no longer cut in the settings nav, readable disabled agents, and 32px touch targets on the run
  page, the timeline and the branch tree (whose edges are no longer Tab stops).
- UI refresh, the pages (SPEC.md, "v2: UI refresh › Shell and pages"). The runs list has one filter bar
  (health chips with counts, More filters, the active filters as chips) and a pull request rail; the run page
  has Compare…, Share and ⋯ (Reproduce…, the upload manifest, files, search) in its header, the pin beside the
  title, and Samples, Interventions and Files tabs. Compare runs links each changed cell and regression to the
  samples on both sides and to Compare transcripts. Interventions and search get facet rails with saved
  searches; search folds identical hits, names each hit's run and looks at the agents and the auditor by
  default; the inbox is in sections by kind, with each run's name and PR. Settings, site admin and account
  pages ask before anything that removes, revokes or deletes, say what they did in a toast, and keep a save bar
  in view while a form has changes; a new API token shows once with how to use it on a laptop and in CI.
  "Connect an agent" is now "Connect an app". Setup reads at 14px and shows the GitHub step as done once the
  App is registered; the GitHub App section has its install link, and the welcome page the brand mark. The
  `cosmos` check's Details link opens the comparison when a regression rule fired, or the run's Health panel
  when the run is not clean. Search hits name their run (`run_name`), Compare runs' rows have a `pair`, run
  notifications a `pr`, and the search's `author` filter an `agents-and-auditor` value (the search page's
  default).
- The run grid can colour its samples by health, by score or by ops ("Colour by", kept in `?colour=`): by
  score a sample shows a pass (a bare check) or a fail (a bare cross) or its value, by ops the op outcome
  colours. `SampleSummary` has a new `score`: the first declared scorer's value, and whether it passed when
  the value reads as a pass or a fail (a number only for a scorer that gives nothing but 0 and 1 in the run).
- UI refresh, the pages (review fixes): interventions name each op's run (`run_name` on `AuditRow`, `name` on
  the admin stats' `per_run`); saved-search links and their notifications open the search that was saved
  (`author=any` for one without an author); on phones the run grid fits its panel and the runs list leads
  each row with its health glyph; the Interventions bar keeps four inline controls; Compare runs' cell links
  are quieter and shown once per cell, and "No baseline" is an info callout; settings, account and site admin
  sections share one heading size, and focus stays in place after Discard, removals and a new token; the
  feedback inbox shows a report's status chips first.
- UI refresh, reading (review fixes): in a health queue the triage bar holds the sample's position (the
  header no longer repeats it), fits one row on phones, and `e` / `Shift+E` follow the queue and stop at its
  ends; the timeline shows the ops a wake queued for later and never folds such a wake; agents get far-apart
  hues and initials that tell `react-1` from `react-2`; a prompt's preview skips blank lines and a highlighted
  message never folds; on phones each branch is a card with Diff with parent on its line; Compare
  transcripts lists the runs of the project it is opened in, with run names in Recently viewed; tag
  suggestions are tag chips; `Esc` clears a range unless a popover or a menu has it.
- UI refresh, wave 2 together: revoking a share link and deleting a highlight ask in the app's own
  confirmation and say what they did in a toast; Settings › Sharing names each link's sample by scenario,
  condition and epoch; toasts on phones sit above the sample page's Notes bar; the site admin nav marks
  waiting requests and reports as alert counts.

### Deploy notes

- Migrations `0005_projects`, `0006_ingest_adapters`, `0007_github_app`, `0008_oauth_mcp`, `0009_health`,
  `0010_feedback`, `0011_share_links`, `0012_site_secrets`, `0013_researcher_ux`, `0014_comment_ranges`,
  `0015_job_retry_after` and `0016_agents` run on start. `0005` reads `COSMOS_ACCESS_REPO`, `COSMOS_ALLOWED_LOGINS` and `COSMOS_ADMIN_LOGINS`, so keep
  them set as before when it runs.
- Run `cosmos reindex` once after the upgrade, so existing runs get adapters, facets, panels, metrics, store
  keys and agent conversations (and the scorer facets the health flags read). Then `cosmos health --all` fills
  in run health for existing runs without re-parsing (otherwise each run is computed when it is first opened).
  The worker must be running for a change of health rules to take effect.
- Run `cosmos rescan` once after upgrading: runs stored before were scanned by patterns that missed a key at
  the start of a line, and their blobs are never scanned again by themselves. It prints what hit per run and file
  and exits 1 if anything did; then rotate those keys and run `cosmos rescan --quarantine` to hide those runs
  until their owners decide (a project admin restores a run with `POST /api/runs/<slug>/restore`; `cosmos
  compact` purges it 30 days after otherwise). Keep the output: cosmos keeps no audit trail of why a run was
  deleted. It reads every stored blob once, so it takes about as long as reading the blob store.
- New variables, all optional:
  - projects: `COSMOS_ACCESS_CHECK_MINUTES`, `COSMOS_PROJECT_CREATION` (default `approval`: any GitHub
    account can sign in and request a project; set `admin` to keep sign-in closed),
    `COSMOS_DEFAULT_PROJECT_QUOTA_GB` and `COSMOS_ADMIN_WEBHOOK_URL`;
  - MCP: `COSMOS_MCP` (default on), `COSMOS_OAUTH_DCR` (default on) and `COSMOS_RATE_LIMIT_PER_MINUTE`
    (default 600, per server process);
  - feedback: `COSMOS_FEEDBACK_REPO` and `COSMOS_FEEDBACK_AUTO_ISSUE` (GitHub issues need the GitHub App
    installed on that repository with Issues write);
  - share links: `COSMOS_SHARE_RATE_PER_MINUTE` (default 120 per client IP, per server process);
  - agents: `COSMOS_AGENT_MENTION_HOURS` (default 24: an unanswered mention expires) and
    `COSMOS_AGENT_PRIVATE_URLS` (default off: agent webhooks and OpenAI-compatible model URLs must be public
    https addresses);
  - notification emails: `COSMOS_SMTP_URL` and `COSMOS_MAIL_FROM` (both needed; without them nothing is
    emailed) and `COSMOS_MAIL_DIGEST_HOUR` (default 7, UTC). Users' addresses fill in from their public GitHub
    email at their next sign-in, and they can change them on **Notification settings**;
  - the GitHub App: `COSMOS_GITHUB_AUTH` (`app` when an App id is set, else `oauth`), `COSMOS_GITHUB_APP_ID`,
    `COSMOS_GITHUB_APP_SLUG`, `COSMOS_GITHUB_APP_PRIVATE_KEY` (or `_FILE`), `COSMOS_GITHUB_WEBHOOK_SECRET`,
    `COSMOS_OIDC_AUDIENCE` and `COSMOS_OIDC_ISSUER`; `COSMOS_GITHUB_CLIENT_ID` and `_SECRET` become the
    App's.
- The GitHub App: register it (by `/setup`, or by hand as in `docs/self-hosting.md` "GitHub App"), install it
  on the linked repositories and run `cosmos github-sync` once. With an App id set, people sign in through
  the App, and everyone whose access comes from a repository signs in once more; `COSMOS_GITHUB_AUTH=oauth`
  keeps the OAuth app meanwhile. A private key file must be readable by both `web` and `worker`: either
  refuses to start without it. Register a test App and run one workflow before switching a production server
  (it was checked against a fake GitHub only).
- `COSMOS_PUBLIC_URL` must be exactly the URL people use: it is the OAuth issuer, and agents' tokens are bound
  to `{PUBLIC_URL}/mcp`, so changing it later disconnects every agent. The reverse proxy must forward
  `X-Forwarded-For` (the client registration and share link limits count client addresses), and its access
  log holds full `/s/<token>` URLs: keep it private. Share links stay off until a project admin turns them on.
- Agents: the worker (its agents thread) runs hosted agents and sends agent webhooks, so it needs outbound
  HTTPS to the model providers people choose and to their webhook URLs. `cosmos agent run` holds
  `GET /api/agent/events` open for up to 10 minutes and the inbox long-polls for up to 60 seconds: the reverse
  proxy must not buffer that stream and must allow idle reads longer than 60 seconds (Caddy and Traefik need no
  change). Hosted agents' API keys and webhook secrets are stored encrypted with `COSMOS_SECRET_KEY`, so
  keep it stable. No reindex is needed.
- Web pages are now rendered per caller (link previews), with `Cache-Control: private, no-cache` and `Vary:
  Cookie, Authorization`; a cache in front of cosmos must honour both (the bundled Caddy config does not
  cache).
- Build the image with `COSMOS_VERSION` (the build arg `VITE_COSMOS_VERSION`) set to the deployed commit, so
  feedback reports name the app version; on Coolify it must be a Build Variable.
- A server without a site admin and without `COSMOS_ADMIN_LOGINS` prints a setup code at every start. The
  GitHub App registered at `/setup` is stored encrypted with `COSMOS_SECRET_KEY`: changing the key makes it
  unreadable. Environment variables always win over it. The App's manifest asks for issues write (feedback
  issues) and pull requests write (the optional PR comment) next to checks write.
- The image now installs `cosmos-evals[server,s3]`; a custom image that runs `uv sync` needs `--extra server`.
- Releases: PyPI trusted publishing must be configured once for `cosmos-evals` (publisher `Danhelo/cosmos`,
  workflow `release.yml`, environment `pypi`) before the first `v2.0.0` tag.

## [0.1.0] - v1, never tagged

The first server for ma-auto-evals runs (package version 0.1.0, deployed from `main`): uploads with the `cosmos`
CLI and from CI, transcripts with authorship, branch trees, diffs, the intervention audit, comments, search,
timelines, retention and backups.
