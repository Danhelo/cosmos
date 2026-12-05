# Changelog

Every release of cosmos: the server image `ghcr.io/danhelo/cosmos`, the `cosmos-evals` package on PyPI and
the upload action `Danhelo/cosmos/action`, which share one version. Versions follow
[semantic versioning](https://semver.org/) from 2.0.0. Each release lists its **Deploy notes**: migrations
(they run when `web` and `worker` start), whether existing runs need `cosmos reindex`, and new or changed
variables.

## [2.0.0] - 2026-12-04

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
  only a project admin enables again. They can also delete it for good ("Delete" on the agent's page, `POST
  /api/projects/{slug}/agents/{handle}/delete`): it leaves the list and the `@` completion, its tokens, key
  and settings are removed and its handle is free, while what it wrote stays under its name, marked
  "deleted". A project can run a triage agent on every new run. Mentions of people and agents' answers reach the
  bell, inbox and email through the notifications above, once each.
- **Threads, agent traces, Ask and the live stream** ([spec 15](docs/specs/15-threads-agents.md)): every thread
  (on a run, sample, branch, message, range, study, claim or report block) lives in the side panel's Threads
  tab and can be resolved and reopened; comments and agent answers render a safe Markdown subset (headings,
  lists, tables, code, links; a link to a message becomes a chip that jumps there), transcripts stay text. An
  agent at work shows its current step; its answer carries a trace of what it read, its time and tokens; who
  asked can stop it, and anyone who may comment can ask it again. The Ask tab is a private conversation with
  one agent about the page, kept to its asker until moved into a thread or deleted. Agents get their own pages
  (`/p/<project>/agents`, one page per agent; the old settings tab redirects). New pages update at once through
  one live stream (`/api/live`, Server-Sent Events). API: `GET /api/threads`, `POST /api/threads/resolve` and
  `/reopen`, `GET /api/mentions/{id}/steps`, `POST /api/mentions/{id}/stop` and `/again`, `/api/asks`, `GET
  /api/live` and `/api/live/{kind}/{key}`; agents post `POST /api/agent/mentions/{id}/steps` (MCP `step`), send
  `X-Cosmos-Mention` on `/mcp`, and hear `stop` on their event stream. `cosmos agent run` posts steps and
  tokens, names the mention in each CLI's MCP config, stops when a person stops the mention (`mention <id>:
  stopped by <login> in <n> s`) and sends replies of up to 12,000 characters (8,000 to an older server).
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
- **Orbit agent lanes**: an Orbit sample gets an `agents` timeline built from Orbit's schedule records
  (`orbit_schedule`, `orbit_agent_started` and the orchestrator's turn lines; `orbit` adapter version 2): a
  lane per agent in roster order, a bar per activation (step, cycle, turn, revision, status and reason, on
  every branch of an audited sample), the posts each one sent, and the turns, the experiment's start and end,
  a step that did not complete and a plan amendment as markers. The records it shows leave the `info`
  timeline; one it cannot read stays there with a warning. The Timeline tab draws it as swimlanes on one time
  axis (status as glyph and colour, posts as dots that open to their text, turn ticks, a branch select on
  audited samples) and as a list on phones and, by default, on touch screens; the chart is one tab stop
  walked with the arrow keys. It is the tab's first timeline on a plain Orbit sample, after `auditor` on an
  audited one.
- **Guide** in the app: **Getting started** (`/guide`: upload a run from your machine or CI, find your way,
  read and triage, highlight, comment and @-mention, share a link) and **Connect an agent** (`/guide/agents`:
  the MCP URL, sign-in and steps for Claude, ChatGPT, Codex and other clients, an API token instead, the tools,
  and agents in threads with `cosmos agent run`), with this server's commands to copy and screenshots in the
  theme on screen. Linked from the account menu (Menu on phones), the empty runs list and a dismissible "New to
  cosmos?" note on the projects and runs pages. `GET /api/me` adds `mcp` and `oauth_dcr`, so the guide and
  Connect an app say when MCP or dynamic client registration is off; with MCP off neither shows the MCP URL,
  and the guide offers the bridge only with `--exec`. The welcome page of someone in no project links to
  Getting started. `scripts/make_guide_shots.cjs` remakes the screenshots from the mock build.
- **Tags** ([spec 13](docs/specs/13-tags.md)): tag runs, samples, branches and messages (chips with "Tag" under
  the run's and the sample's headers, on each branch and beside each message's comment marker, sharing the
  highlights' vocabulary and colours), filter the runs list (`tag:<name>` in its query), the Samples grid and
  search by tag, including what carries it inside; the project's **Tags** settings count each tag's uses with a
  link to the runs. `GET/POST /api/tags`, `DELETE /api/tags/{id}`, `tag=` on the runs, samples and search
  endpoints, and the MCP tools `tag`, `untag` and `list_tags`. `POST /api/runs/{slug}/annotations` imports L2's
  `annotations.jsonl` (comments and tags, L2 as the author agent; importing again changes nothing).
- **"Not right" on proposed highlights** ([spec 12 §12.4](docs/specs/12-l2-review.md)): any member can reject a
  highlight an agent or an MCP client proposed (`POST /api/highlights/{id}/reject`), next to Confirm. It
  leaves the waiting list and stays on record (`rejected`, `rejected_by`, `rejected_at` on every highlight,
  listed with `confirmed=any`); a rejected proposal can no longer be confirmed (409). The card puts the agent's
  note right under the quote. An agent's page in Project settings › Agents shows its totals: confirmed, not
  right and the median time to confirm.
- `SECURITY.md`, `CONTRIBUTING.md` and this changelog.
- **L2 results, first step** ([spec 11](docs/specs/11-l2-studies.md), 11.1): each sample indexes its
  per-agent values (`samples.agent_values`: every target's value for each scorer, from the results row and
  the scores keyed by agent, `outcome.uses` and the like flattened; incomplete values listed apart), and an
  `l2` adapter reads the variant an ma-auto-evals L2 experiment ran: facets `l2.variant_id`, `l2.base`,
  `l2.condition` and `l2.epoch`, and a **Variant** panel on the sample page (rationale, inner condition, one
  line per change, the opening as text, the written scenario's hash). Malformed `l2` records and dict scores
  naming agents outside the roster are warnings. `tests/fixtures/l2` (from `scripts/make_l2_fixtures.py`, run
  in ma-auto-evals) is a mock 2 models x 2 openings experiment. The tables for factors and chance checks
  (`runs.factors`, `result_checks`) are created now and filled by the next steps.
- **L2 results: the Results tab and chance checks** ([spec 11](docs/specs/11-l2-studies.md), 11.3): a run
  whose samples carry per-agent values gets a **Results** tab: for a measure (`outcome.uses`, `post_judge`,
  ...) and a count rule (`> 0`, `≥ 2`, `true`, an answer), k of n samples per cell of two factors for each
  target agent (the seat left out unless picked), shaded by k/n with the counts always in the text colour,
  "+k incomplete" under them, and each count a link to its samples. Everything is in the URL
  (`?tab=results&measure=&count_as=&rows=&cols=&targets=`). Tick two cells of one target for Fisher's exact
  test (two-sided), the counts and the smallest count that would have reached p < 0.05; add checks to a
  family for Holm-adjusted p. Every check is logged on the run and counted in the tab ("n checks tried",
  each a lead). Viewers can run checks; a share link shows the table only. `cosmos.stats` (no new
  dependency) matches the board study's published p, Holm and "smallest B1" values. API: `GET
  /api/runs/{slug}/results`, `POST .../results/compare`, `GET .../results/checks`, `POST .../results/holm`,
  `RunDetail.measures`, `?values=` on a run's samples; MCP tools `get_results` and `compare_cells` (logged
  with the agent as author). A run without factors falls back to its L2 variants, else to scenario and
  condition.
- **L2 studies** ([spec 12](docs/specs/12-l2-review.md), 12.1): an L2 audit uploaded with its experiments
  becomes one study at `/studies/<slug>`: a search timeline of every launch L2 asked for (its experiment's run,
  spend, L2's stated reason, and the variants launched, warned or rejected), the ledger against the budget,
  L2's own transcript with each `run_experiment` call linked to its run, and the brief with L2's conclusions
  marked "interpretation, unchecked". Runs name their study through `manifest.study` and join it in any order
  (experiments shared earlier through the audit run's `study.runs`, in the same project only);
  a study's runs get a crumb back to it and sit together in the runs list. The audit run carries `study/*.json`
  (claims, ledger, brief, decisions, proposed, launches); a missing or malformed one is a warning shown in place
  of its section. `GET /api/projects/{slug}/studies`, `GET /api/studies/{slug}` and `RunSummary.study`.
  `tests/fixtures/l2-audit` comes from `scripts/make_l2_audit_fixture.py`, which stands in for ma-auto-evals'
  export of an audit. An upload without `study` is unchanged.
- **L2 claims** ([spec 12](docs/specs/12-l2-review.md), 12.2): a study's Claims tab shows each of L2's claims
  with its verdict, cosmos's own recount (k/n and Fisher's p from the experiment runs) and its citations
  resolved to Results cells, L2's transcript rows and messages (an unresolved one stays, badged, with its
  reason). Disagreements between L2 and the recount come first. Anyone can record their view (supported, not
  supported, can't tell), or review blind at `/studies/<slug>/review` (verdicts hidden until they answer, keys
  1/2/3 and `e`), and can make blind review their default (`PATCH /api/me`). A reviewer accuracy panel (q₀, q₁,
  always k of n) appears once blind answers catch a claim L2 got wrong. New endpoints `GET
  /api/studies/{slug}/claims?blind=`, `POST .../claims/{idx}/reviews` and `GET .../accuracy`; MCP tools
  `list_studies`, `get_study`, `list_claims` and `get_claim`. A share link for a whole run of a study shows the study
  read-only. The timeline lists proposed rows' warnings, and a ledger whose `by_experiment` is a list no longer
  shows its indexes as experiments. Probe claims are recounted with the adopting answer each experiment run's
  `study.probes` gives (ma-auto-evals' export); audits exported before it fall back to L2's transcript.
- **L2 factors and the run grid** ([spec 11](docs/specs/11-l2-studies.md), 11.2): an L2 run's factors
  (`runs.factors`, e.g. model x opening) are derived at load from its variants' `l2` records (base, changes,
  inner condition, opening), with short labels (`glm-5.2`, `soft`, `B1`); when the variants cannot be described
  that way the only factor is `variant`, and the run page says which factors it found and from what. The
  Samples grid defaults to an L2 run's two biggest factors, has a rows/columns picker (`?grid_rows=&grid_cols=`,
  `factor:<key>` or a name), and its chips name the other factors. **Colour by Score** works for per-agent
  scores: pick a measure and a target agent (`?score=&target=`) and each chip shows that value. The sample page
  shows its factor values as chips under the title. API: `RunDetail.factors` and `.measures`,
  `SampleSummary.factors`, `SampleDetail.factor_values`, `?values=<measure>` on `GET /api/runs/{slug}/samples`
  (`SampleSummary.agent_values`) and the same list through a run's share link
  (`GET /api/shared/{token}/runs/{slug}/samples`).
- **Judge audits** ([spec 12](docs/specs/12-l2-review.md) §12.3): check an LLM-judge scorer against people's
  blind labels. Any member opens "Audit this judge…" on the Results tab (or "Audit these cells…" on the pick
  bar), picks the scorer, the cells (all, or the ticked ones), items per cell (default 6) and writes the
  question; the dialog names the cells with fewer samples than asked before it starts. cosmos draws a seeded
  random sample stratified by cell (reproducible from its seed). People label the items at
  `/p/<project>/review/<audit>/<item>` in their own random order, once each, with one click or 1, 2, 3 (yes,
  no, can't tell) and `e` to skip, in a blind frame: the transcript with author chips, but no sample title,
  crumbs, id, scenario, condition, factors, Variant panel, scores, outcome strip, health, comments or
  highlights; the item endpoints never carry the judge's label or the cell. When they stop or finish, the audit
  page reveals their labels against the judge's, each cell named and linked, and prints "audited n · agree x% ·
  κ y" (Cohen's κ in `cosmos.stats`, "–" when undefined), "small n" under 20, the judge's errors by direction
  (flagged, missed) linked to the items the person has labelled, and how often people agreed with each other.
  The Results tab prints the same line next to the measure, or "not audited"; never "validated" or "disputed".
  API: `POST`/`GET /api/runs/{slug}/judge-audits`, `GET /api/judge-audits/{id}`, `.../next`,
  `.../items/{position}` (and its branches' messages and events), `POST .../items/{position}/label`,
  `.../reveal`; MCP tool `get_judge_audit`. Share links reach no audits.
- **The sidebar, Home, palette and side panel** ([spec 14](docs/specs/14-shell-home-palette.md)): a sidebar
  replaces the header: the brand, the project switcher (now with Project settings), **Search or ask**, the six
  places of every project (Home, Studies, Runs, Interventions, Highlights, Agents) with counts, your pinned
  runs, the **Inbox** row (the bell, opening upward) and the account menu, which takes in the Help menu's
  items. It folds to a 56px rail on reading pages and from 721 to 1100px (where the toggle opens it over the
  page); phones get a 48px bar with Search or ask, the bell and **Menu**. A project opens on **Home**
  (`/p/<project>`): what is new since you were here, the newest study's card (what it tested in the auditor's
  words, its facts, your answers so far, "Review them blind" or "See the claims", and "Read the write-up" when
  there is one, with the reports it made beside it) and the five newest runs; the runs list moves to
  `/p/<project>/runs` (old links with its filters redirect there), and `/p/<project>/studies` lists the
  project's studies. **⌘K** (Ctrl+K) opens the command palette: go to a place, project, study, run, sample,
  finding or highlight, run the page's actions, switch the theme, or ask an agent. **⌘J** (Ctrl+J) opens the
  side panel beside the page, with Threads, Ask and Details (`?panel=` opens it from a link); Home's lists the
  project's agents. API: `POST /api/projects/{slug}/visit`, `GET /api/projects/{slug}/home`, `.../shell` and
  `.../find`; the studies list gains `audit_status`, `ended_at`, `ready_at` and `claims_answered`.
- **Study page and blind review** ([spec 17](docs/specs/17-study-review.md)): a study's page leads with its
  question (from the brief) and its claims grouped by recount outcome (`Doesn't hold on recount`, `Can't be
  recounted`, `Holds on recount`), one claim open with the auditor's verdict, the recount and people's answers
  side by side; an aside with what the audit tried, the blind reviewers, the judge audits and Ask. A study's
  conclusions show at once; blind review is a choice per study. **The veil**: from the moment a member starts
  blind review of a study (`POST /api/studies/{slug}/blind`, table `study_blinds`) until they have seen it
  (answered every claim, or pressed a Show button), the server sends them no
  verdict, recount outcome, teammate's answer, reviewer accuracy, conclusion or review, and none of the audit
  run's result files (listed by name, `files[].veiled`, 409 `{detail: "shown after you see the study", reason:
  "veiled"}` on read, also while the run is queued) or findings; the page shows the veil in their place and
  holds the side panel. Nothing is hidden from a member who never started. One press records the reveal (`POST
  /api/studies/{slug}/reveal`, table `study_reveals` with its cause, `via`; it writes nothing for a member who
  never started). **Blind review** (`/studies/<slug>/review`) shows one claim at a time with the
  evidence it rests on: a dot per run of each side (`--side-a`, `--side-b`), each opening the run's transcript
  in a blind frame (`/studies/<slug>/review/samples/<id>`), or the cited post with the quoted words marked and
  the same words posted earlier by someone else (`cosmos.quotes`), or the citations; `1`, `2`, `3` answer, `e`
  sets a claim aside for a second pass, and the verdicts arrive with the results at the end of a pass. The
  server decides whether an answer is blind. API: `GET /api/studies/{slug}/review` and the frame's three reads;
  `StudySummary` gains `question` and `seen`, `StudyDetail` `question`, `claims_answered`, `seen`,
  `revealed_at`, `has_writeup`, `reports` and `judge_audits`, `Claim` `veiled` and `GET …/claims` `seen`,
  `HomeStudy` `seen`; `blind` (`none`, `open` or `closed`) is sent beside `seen` everywhere. MCP tools and
  share links are never veiled; an agent's connection reads `seen: true` and `blind: "none"`. Blind review can
  start after a notification or an ask about the study was written, so both are asked again at each read:
  while a member reviews a study blind, their notifications about its threads come without `body` and
  `excerpt` (on the web and by email), and their asks about it are held (409 `reason: "veiled"` to read or
  move, left out of `GET /api/asks`, 404 for their streams and steps).
- **Reports** ([spec 16](docs/specs/16-reports.md)): `cosmos upload` takes PNG, JPEG and WebP images and
  Markdown files (validated on both sides, their metadata text scanned; an invalid image or one past a limit is
  left out with a line, never a failed upload; `/healthz` lists the suffixes a server takes). A run and a study
  each get a reports shelf ("Made by this run", "Made by this audit") on Home, the run page and the study. An
  uploaded HTML report opens inside cosmos in a sandboxed frame with no network, from the cookie-less frames
  endpoint, and its own images now load; a project admin can turn its scripts off (`Uploaded pages run their
  scripts`). The auditor's `writeup.md` becomes the study's Write-up tab: its figures beside a twin drawn from
  the logs, its numbers and quotes checked in the margin, its references to calls, claims, posts, runs and
  samples unfurled. People and agents add pages to a run or a study (edited in place, a version number, no
  history; deletes stay admin-only), and any block of a document carries a thread. Everything an audit
  concluded stays behind spec 17's veil while the member reviews the study blind; share links reach a run's reports
  with `Include files`. MCP tools `list_reports`, `get_report`, `get_writeup`, `add_page`, `update_page`.
- **Resizable columns** ([spec 14](docs/specs/14-shell-home-palette.md) §2.7): drag the left edge of the side
  panel, of the reports rail beside a write-up or a report, or of a share link's notes rail, to make it wider
  or narrower; with the edge focused, the arrow keys, Home and End resize it, and Enter or a double-click puts
  it back. The reading column always keeps 480px. Each width is remembered in the browser; nothing changes at
  1100px and under.
- **Evidence peeks** ([spec 16](docs/specs/16-reports.md) §2.3): hover or focus a checked number in a write-up
  to see whether it matches the logs, a reference to see what it names, and a message citation in a thread, an
  agent's answer, an ask or a trace step to read the message, without leaving the page. API: `GET
  /api/samples/{id}/branches/{key}/messages/{seq}` and its share-link twin read one message by its place, with
  the messages list's access rules and its text cut at 4,000 characters.
- **An outline for long documents** ([spec 16](docs/specs/16-reports.md) §2.3): a write-up, Markdown report or
  page with three or more headings lists them at the top of its rail, marks the section you are reading and
  jumps to a heading; on narrow screens it is a fold at the top of the document. The rail beside a document now
  stays in view as you scroll.
- **Reading mode** ([spec 16](docs/specs/16-reports.md) §2.10): press `f`, or use the toggle in the header or
  the palette, on a write-up, a report or a page to hide the sidebar, the side panel and the rail and read the
  document alone in the middle of the screen; `f` or Esc ends it.
- **Print** ([spec 16](docs/specs/16-reports.md) §2.11): `Print` in the ⋯ menu and the palette prints a
  write-up, a Markdown report, an image or a page as light paper in either theme, with dates, the checks in
  words, each outside link's address and the page's address at the end (`cosmos · shared link` on a share
  link). An uploaded HTML page is not printed from cosmos.
- **Back where you left off** ([spec 14](docs/specs/14-shell-home-palette.md) §2.7.1): Back, Forward and
  reload return to the same place on the page and, after keyboard use, to the same control; following a link to
  a new page starts at its top.
- **Live runs, server side** ([spec 21](docs/specs/21-live-runs.md), package 21-A): a run can be opened
  before its files exist (`POST /api/live-runs`, status `running`) and fed its samples and events with a run
  key (`cosk_…`, shown once, for that run only, rate-limited per key) at `/api/live-runs/{slug}/samples`,
  `/events` (gzip NDJSON, idempotent by sample and seq, every event scanned for secrets, capped per sample and
  per run, counted toward the project's quota) and `/end`. The upload of its files continues it with
  `manifest.live_run`, and does not pay quota for the run's own events, which its files replace. A run quiet for `COSMOS_LIVE_STALL_MINUTES` shows as stalled at once (`live.stream`), and after `COSMOS_LIVE_KEEP_DAYS` the worker closes it as
  `partial` with a health notice (its health is at least `notice`; it is not a parse warning, so it does not
  make the run dirty). Agents, MCP clients and share links do not see a live run until it is ready
  unless the project's `live.visible_to_agents` is on: not its page, its reports and pages, a document's
  links to it, nor an ask about it, which waits for the run as a mention in its threads does. Home lists
  live runs first. Runs carry `live` and `partial`, samples `live_state`,
  and branch messages take `after=`. The scanner recognises run keys. The live pages come later. Off until a
  site admin sets `COSMOS_LIVE_RUNS=true` (spec 20, R16): while off, the endpoints answer 409 and the plugin
  and `cosmos live open` say so in one line, the eval going on unstreamed. Events are capped as received
  (unzipped) too, per sample and per run (`COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB`, `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB`),
  as they are stored.
- **Live runs, the provisional parse** ([spec 21](docs/specs/21-live-runs.md) §5.1, package 21-B): the worker
  parses a live sample from the events received so far (a `live_parse` job per run, at most one every
  `COSMOS_LIVE_PARSE_SECONDS`, always followed by another when more arrived) and loads its rows with
  `samples.live_state` set, named as the final parse will name them (evals it keeps apart, such as two
  models with one short name, are kept apart while live too; an eval and its retry are one sample, the
  later file's, while live too; a log's header that comes late renames its samples on the same rows); the upload's final parse keeps the same sample rows, so threads, tags and
  highlights on them stay. Events that cannot be read are skipped with a warning on the run. Message and range
  threads, message tags and highlights on a live sample answer 409 until its run is ready. One parse job reads
  at most `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB` of events, least recently parsed samples first, and a large
  sample that keeps growing is parsed less often (`COSMOS_LIVE_PARSE_SECONDS` more for every 16 MB it holds),
  so a big or hostile sample cannot exhaust the worker's memory or keep it re-reading. A sample with nothing
  new is not read again, so a quiet, stalled or ended run costs the worker nothing.
- **Live runs: the Inspect plugin and `cosmos live`** ([spec 21](docs/specs/21-live-runs.md), package 21-C;
  [docs/live-runs.md](docs/live-runs.md)): `pip install 'cosmos-evals[inspect]'` and `COSMOS_STREAM=1` stream
  an eval to cosmos while it runs: the run opens at the first task (`cosmos: live at <url>`), each sample's
  events are scanned for secrets and sent in batches by a background thread, and the run ends with the eval.
  Off unless switched on; never blocks the eval or fails it (cosmos down, slow or refusing is one warning line).
  A server restart or deploy of up to 5 minutes loses nothing: the plugin keeps trying while the queue holds
  what the eval adds, and sends it in order when cosmos is back.
  A run whose stream the server cut (the run's cap, the project's quota) is still ended, as `error`.
  A task that fails without raising (Inspect returns its log with status `error`) ends the run as `error`.
  Processes started with `COSMOS_LIVE_RUN` and `COSMOS_RUN_KEY` join the run. `cosmos live open --manifest PATH`
  prints the two `export` lines for runners that start their evals in subprocesses, `cosmos live end` ends the
  run, `cosmos upload --live-run SLUG` (or `COSMOS_LIVE_RUN`, or `manifest.json`'s `live_run`) continues it,
  and `cosmos doctor` reports the plugin and what switches it on. A run key in the slug's place (the two
  variables swapped) is refused without being printed or sent. While a run is live, Reproduce gives the
  commands its finished run will give.
- **Live runs in the web app** ([spec 21](docs/specs/21-live-runs.md), package 21-D, first version): a
  `running` run shows a still aurora "running" mark (or "stalled", or "waiting for files" once it ended), its
  counted header reads samples done of the total, running, errors and when cosmos last heard from it, and its
  provisional samples fill the constellation, running ones in aurora. The page asks again every 5 seconds
  (a stalled run every minute; never while the tab is hidden) and turns into the final run by itself when its
  upload has been parsed. A run closed as partial says so. The runs list and Home mark running runs and draw
  their star strip (done, running, not started) with "7 of 18". A provisional sample says it is still running
  and what it lacks until the run's files come, and offers the messages that arrived since it was drawn.
  A provisional sample shows no score or answer and offers no message comment, highlight or message tag (the
  server's 409 now says they open when the run's files are uploaded); left open until its run is ready, its page
  draws the final transcript in place and says so in one line, and it follows its run (asked for every minute:
  "Sample k of N" grows, a stall shows). A live run's stars are not coloured by provisional scores. In a stalled
  run nothing counts as running: its running samples read "not heard from" on the run page, its sample page,
  the runs list and Home. Streams the server dropped are counted as dropped, with one line saying their
  messages come with the run's files. The runs list and Home ask again every minute while a row is live. A
  streaming run shows no size; a partial run says "opened", not "uploaded".
- **Passkeys, server side** ([spec 26](docs/specs/26-signed-requests.md), package 26-A): a person enrols
  passkeys (attestation `none`, ES256 only) from a signed-in browser session (`POST /api/passkeys/options`,
  `POST /api/passkeys`), lists and removes them (`GET /api/passkeys`, `DELETE /api/passkeys/{id}`; at most 10);
  project members, and the run key of a live run in the project, read a member's public keys
  (`GET /api/users/{login}/passkeys?project=`); a live run's machine says which keys it trusts
  (`POST /api/passkeys/trusted`, informational). `cosmos.signing` holds the canonical bytes, fingerprints and
  the verification of a signed request that the server and, later, the machine use; the shared test vectors
  are in `tests/fixtures/signing/`. A received payload string or key that is not already NFC is refused as
  `malformed`, so the text acted on is the text that was signed. Passkeys never sign anyone in. Logins that
  differ only in case name the account spelled as asked, else the only one; an ambiguous login lists no keys.
  The pages and the signing of requests come later; until then the endpoints are off unless
  `COSMOS_PASSKEYS=true` (404 while off).
- **Trusted keys on the machine** ([spec 26](docs/specs/26-signed-requests.md), package 26-B;
  [docs/steering-keys.md](docs/steering-keys.md)): `cosmos keys trust [LOGIN] [FINGERPRINT]` trusts a project
  member's passkey on this machine, for this server, after comparing the fingerprint it computes itself from
  the public key (with the whole fingerprint given, or by asking per key on a terminal; there is no `--yes`);
  `cosmos keys list` and `cosmos keys untrust LOGIN [FINGERPRINT]` (a fingerprint may be typed in its four
  groups, unquoted); a key is not added for a login while a key trusted here for it is no longer among the
  keys the server lists (it is untrusted first); `cosmos doctor` reports the trust file and
  its keys. The trust file (`~/.config/cosmos/trusted_keys.json`, or `COSMOS_TRUST_FILE`) is read strictly: a
  loose mode, another owner, a symbolic link or anything cosmos did not write means no key is trusted. These
  commands work in the plain install; `cosmos.trust.Verifier`, which the live-run plugin and the runner will
  check signed requests with, needs the `inspect` or `runner` extra.

- **Who can wake an agent** ([spec 05](docs/specs/05-agents.md)): an agent's owner chooses whether anyone in the
  project, only they, or they and the GitHub logins they list can wake it with a mention ("Who can wake it" in
  the agent's settings). Anyone else's mention stays in the thread with a note and does not wake it, and the
  comment box shows "answers only <owner>" beforehand. An agent's mention counts as its owner's and, in a reply,
  as that of whoever it is working for, carried down the chain, so nobody reaches an owner-only agent through
  other agents. Only the owner can widen it; a project admin can narrow it, and narrowing it expires the open
  mentions it no longer allows.

- **Operating a server**: `/readyz` says whether the database and the blob store answer; the worker writes a
  heartbeat and `cosmos worker --check` reads it (the compose file's worker healthcheck); the worker's loops
  survive a database outage and try again; `/api/admin/stats` shows the job queue; a parse job renews a
  2-minute lease while it runs, so a job whose worker died is picked up in minutes; `cosmos migrate` says how
  many migrations it ran; a wrong `COSMOS_*` value stops the server with a sentence naming it;
  `COSMOS_DB_POOL_SIZE` and `COSMOS_DB_MAX_OVERFLOW`; `COSMOS_MAX_RUN_MB` (default 1024) caps one run;
  `docs/self-hosting.md` gains "Path 4: without Docker" and "Rolling back an upgrade".
- **`cosmos site-admins`** lists the site admins and marks one that signs in with a listed login from a
  different GitHub account than the pinned one; `cosmos serve` warns about those at start.
- **Uploads**: the answer to an upload names an earlier run with exactly the same files (`same_as`) and the CLI
  prints a note; the CLI warns before uploading a folder with no Inspect logs.
- **Reading the app as an outsider**: a glossary (`/guide/glossary`) and hover definitions for cosmos's own
  terms; the guide leads with plain Inspect logs; the sample id and the run's score in the page headers; ids set
  in mono inside text; Studies and Interventions appear in the sidebar only when the project has any; find in a
  transcript searches every loaded message; a server-rendered sign-in page (`/auth/sign-in`) with the app's
  look; link preview image and touch icon.
- **Frontend foundations**: a page that crashes shows a notice and keeps the sidebar; route pages load on first
  use; a superseded load is aborted; the live stream retries after falling back to polling.
- **Documentation for people outside the team**: a README for anyone with Inspect logs, a docs index by
  reader, `docs/uploading.md`, `docs/integrations/` (API, MCP, agents), `docs/glossary.md`,
  `docs/known-limitations.md`, `docs/compatibility.md`, `docs/releasing.md`, a rewritten CONTRIBUTING.md and
  SECURITY.md with the security model, issue and pull request templates and a code of conduct.
- The web app, the wheel and the image ship the fonts' OFL licences and `THIRD_PARTY_NOTICES.md`.

### Changed

- ma-auto-evals is now called **Rover**: the guide, the glossary, the Studies page, project settings, the
  reproduce note, the MCP and connect descriptions and the docs say Rover. Its GitHub repository keeps the name
  `wlanderson0/ma-auto-evals`, so links, the runner check on a log's origin and project slugs are unchanged.
- **Long comments and agent answers** ([spec 15](docs/specs/15-threads-agents.md) §2.4): the cut text fades
  out over its last lines and "Show more" / "Show less" sits under it with a chevron, instead of beside it;
  "Show less" scrolls back to the answer's top. A finished agent answer in a thread has "Reply", which
  addresses the agent in the reply box so the conversation can go on.
- An L2 write-up shows the audit's question as its own section above `Audit facts`, as Markdown with its
  paragraphs and lists, instead of one long row of the facts table, when the audit's `study/writeup.json` has a
  `question` (ma-auto-evals writes it from now on). Older audits show as before. No migration or reindex.
- **Uploaded HTML pages that bring no styles of their own** ([spec 16 §4.2](docs/specs/16-reports.md)), such as
  L2's `report.html`, show in a reader style in the app's theme (night or daylight), with a readable measure,
  ruled tables that scroll sideways, boxed code and images that fit, instead of the browser's defaults on white
  paper. The frame URL answer gains `reader`, and `/api/frames/` takes `?theme=dark|light`. Pages with styles of
  their own, the files endpoint and `Download` are unchanged. No migration or reindex.
- The web app has a new look, the "night sky": an ink ground with a faint starfield, a starlight primary
  button, softer corners and Geist as its typeface (self-hosted, with Instrument Serif for display type). It
  starts dark until someone picks a theme in the account menu (Auto and Light stay there), and the server's own
  pages (sign-in, access, a gone share link) are dark too. The light theme gets the same palette in daylight.
- The server commands (`serve`, `worker`, `migrate`, `health`, ...) need the `server` extra; without it they
  say so.
- The self-hosting guide is organised around three ways to run cosmos: one VM with compose and Caddy,
  Coolify, or an existing Postgres and S3.
- A site admin can sign in before any project exists.
- `/setup` registers the GitHub App as installable by any account (the manifest's `public` is now true), with
  a "Who can install it" choice to keep it on the owner's account only. A server whose environment still holds
  v1's OAuth app (`COSMOS_GITHUB_CLIENT_ID` without an App) says so and still offers "Create the App on
  GitHub": the stored App takes over sign-in once the OAuth app's variables are removed. `GET /api/setup`'s
  `github_app` gains `oauth_app`, and its `source` is `environment` only for an App set by the environment.
- The server reads Inspect logs with `inspect_ai` 0.3.286 (was 0.3.263), the release the swarm fixture was
  written with, and the dev group has `inspect_swarm` 0.2.1, so `scripts/make_swarm_log.py` runs in this
  repository's environment and the weekly compat job no longer overrides the pin.
- The highlights board shows who wrote each quoted message, as the same author chip the transcript uses.
  Highlights in the API, the MCP tools and the JSON lines export carry `message_author` (the message's
  author label: `agent:<id>` for an agent's channel post or turn in Orbit, orbit_audit or inspect_swarm runs,
  `auditor-as:<id>` or `auditor` from orbit_audit, else its role, as for plain Inspect messages); the Markdown
  export says "message by …" and the CSV export has a `message_author` column at the end.
- The secret scan finds a key at the start of a line in a log (right after a JSON escape such as `\n`, `\t` or
  `\uXXXX`, or a percent-encoded byte), which it missed before, and cosmos's own `cos_` tokens. Comments are
  scanned too. A refusal names a zip member whose name is the secret as "a member's name".
- `deploy/entrypoint.sh` runs `cosmos github-sync` (and `rescan`) like the other server commands; before,
  `docker compose run web github-sync` tried to run a program of that name.
- **UI refresh** of the web app (SPEC.md, "v2: UI refresh", and the frontend part of each feature's section;
  [`docs/ui.md`](docs/ui.md) for the tokens and the kit):
  - **Look.** One meaning per colour: the accent (starlight in dark, ink navy in light) for the primary
    action and the selection, a blue for links; green, amber and red for status only; aurora teal only for
    project agents and what is live; neutral outlines for metadata; violet and amber edges only for authorship
    (violet means the auditor); a tag's hue only on that tag. Raised surfaces and one scrim behind every
    dialog, AA contrast for text, field edges and status graphics in both themes, a fixed type scale, and
    every font served by cosmos itself (no font or stylesheet from another host). The brand mark is a ring
    with a star, also in the favicon and on the welcome page.
  - **Kit** (`web/src/components/ui/`, shown at `/dev/kit` in dev and mock builds): one disabled look for every
    button, field and checkbox, danger and danger-ghost buttons, 40px touch targets on phones (32px for small
    controls), stacked fields, tables with a row floor and stacked rows on phones, page headers with at most
    two actions and a ⋯ menu, section navs that are a select on phones, filter bars that become "Filters (n)"
    and a sheet, dialogs that are bottom sheets on phones, menus that take focus and work with the arrow keys,
    short notes after an action ("toasts", with Undo where it applies; they pause under the pointer or the
    focus and sit above an open dialog), and one confirmation dialog for whatever removes, revokes or deletes
    (the name typed where it matters). A failed copy holds the text to copy by hand.
  - **Shell.** A site admin's bell and avatar show what waits. Account settings, site admin (with new
    **Users** and **Server** sections; `/setup` sends a signed-in site admin to Server once the server is
    claimed) and project settings (sections in groups) have a section nav; the consent page, project requests
    and the welcome page a focused layout. Every page has a header with crumbs, and page titles and signed-in
    link previews name the page, then where it sits (`Members · Settings · default · cosmos`). A missing
    project, run, sample or page is a calm page with a way back.
  - **Lists and runs.** The runs list has one filter bar (health chips with counts, More filters, the active
    filters as chips) and a pull request rail; the run page has Share and ⋯ (Compare two samples…, Reproduce…,
    the upload manifest, files, search), the pin beside the title, and Samples, Results, Interventions and
    Files tabs; the run grid can colour its samples by health, by score (a bare check or cross for a pass or a
    fail, else the value) or by ops ("Colour by", kept in `?colour=`). Compare runs links each changed cell
    and regression to the samples on both sides and to Compare transcripts. Interventions and search get facet
    rails with saved searches; search folds identical hits, names each hit's run and looks at the agents and
    the auditor by default; the inbox is in sections by kind, with each run's name and PR.
  - **Reading.** The sample page's header steps to the sample before and after it in the grid, with Share
    and ⋯ (Compare with…, Reproduce…, Copy link); an outcome strip gives the health and flags, the scores, the
    answer (linked to its message), the ops and the limit; on a share link Notes and Details sit in a rail
    beside the transcript, or in one sheet on smaller screens, and the first message is on a phone's first
    screen. The toolbar has a View control (Channel posts | Model chat | One agent; "All (chat)" is now Model
    chat) and agent chips; each agent of a multi-agent sample has a hue and an initial; the auditor's ops and
    seat turns fold into a provenance row on the message they wrote, and long prompts fold to two lines. A
    selected range has Comment, Highlight and Share…; new keys Shift+J/K, Esc, y, s, 1–5 and Shift+E; a triage
    bar for `?queue=health:<level>` (the run's Health panel links there). The timeline says where each wake
    was and folds quiet ones; the branch table has Diff with parent; Compare with… puts the scenario's other
    conditions first; Compare transcripts picks each side by run, cell and epoch, or from the samples viewed
    lately in this browser; highlights are neutral cards with Open in transcript on the range.
  - **Settings, site admin and account** ask before anything that removes, revokes or deletes and say what they
    did in a toast, keep a save bar in view while a form has changes, and name a share link's sample by
    scenario, condition and epoch; a new API token shows once with how to use it on a laptop and in CI.
    "Connect an agent" is now "Connect an app": an app is an MCP client, an agent one of spec 05's @-mention
    bots. Setup reads at 14px and shows the GitHub step as done once the App is registered.
  - **Shared pages** say what they share in an info callout, and a link that stops opening is a calm page with
    a way on. The pages the server writes itself (an expired share link, sign-in and access pages, OAuth errors)
    look like the app in both themes and end with one button.
  - **Keyboard and screen readers.** "Skip to content" is the first Tab on every page; the result counts of
    the runs, interventions, search and highlights lists are announced when the filters change; repeated
    buttons and links name their row ("Manage Vera", "Copy link to message #2"); focus stays near a control
    that turns itself off or goes away (Clear, Save, Mark all read, a revoked token or app, a deleted
    highlight or saved search) and lands on the form's first field after Discard; opening a comment keeps the
    transcript where it was, and Escape in an empty comment box goes back to its message; the Connect an app
    picker works with the arrow keys.
  - **API additions**, all optional fields: `SampleSummary.score` (the first declared scorer's value, and
    whether it passed when it reads as a pass or a fail), `pair` on Compare runs' rows, `run_name` on search
    hits and interventions, `name` on the admin stats' `per_run`, `run_name` and `pr` in every notification
    about a run (mention, reply, run ready or failed, regression, highlight and saved search; `run_slug` too on a
    confirmed highlight), the search's `author=agents-and-auditor` (the search page's default; saved searches without
    an author keep `author=any`), and the `cosmos` check's Details link, which opens the comparison when a
    regression rule fired, or the run's Health panel when the run is not clean.
  - **Checks.** `web/src/lib/styles.test.ts` fails on any break of the style rules in any file (colours only
    from the tokens, the type, radius and spacing scales, three breakpoints, no inline styles but measured
    values); `scripts/browser_checks/` adds the kit, shell, reading and contrast checks to the browser check,
    and contrast fails on any element under AA in either theme at 1280 and 390. The browser check also fails
    on a request to another host than the server's (GitHub's avatars aside), on a first Tab that misses the
    skip link, and on text drawn in its background's colour after a theme switch; CI builds the mock mode too.
- `COSMOS_SESSION_DAYS` (how long a sign-in lasts, default 30) is now in `deploy/.env.example` and passed by
  `deploy/docker-compose.yml`, so a compose deploy can set it.
- A NUL character in a request no longer reaches the database as a server error: in a run slug, a study slug,
  a branch key or an agent handle it answers 404; in any other query value or a request body, 400 `holds a NUL
  character`; `POST /api/uploads` answers 400 `manifest: holds a NUL character`, and 400 `invalid path` for one
  in a file's path. The production image no longer ships the mock mode's `/mock/` files.
- Studies (spec 17): `GET /api/studies/{slug}/accuracy` is `null` while the caller reviews the study blind; a
  `blind: true` answer is stored blind only for a first answer during the caller's blind review; a claim
  index past the column's range answers 404. A member reviewing a study blind gets no `row_warnings.claims` in
  its detail, and the study's audit run reaches them with `findings: []` and without the claims' row warnings
  (in no count or level either: see the hardening entry below). Blind review's queue reads at most 200 quote
  cards and searches at most 4,000,000 characters; a claims refresh checks quotes up to 4,000 characters in
  posts up to 100,000 characters and 100,000,000 characters in all (a quote past them is not checked, and its
  claim shows its citations in blind review); `GET …/claims` returns quotes in full. A scores call's
  transcript row reads "in the auditor's transcript".
- Hardening of the redesign's server (contract in `docs/SPEC.md`):
  - `/api/live` keeps at most 8 open connections per member per server process; a ninth closes the oldest
    with `closed` `{detail: "opened elsewhere"}`. MCP tools answer a NUL character in any argument as the
    REST API does (`holds a NUL character (HTTP 400)`).
  - Held-back warnings: for a member who has not seen a study, its audit run's claim row warnings are left out
    of `warnings`, `warning_count`, `health.level`, `health.warnings`, the `?health=` filter and the
    `parse_warning` severity (when every run-level warning is held back and no sample has one), in the runs
    list, the run's detail, compare, pin, unpin and restore, Home's runs, the sidebar's pinned runs and a
    document's run reference. Share links and MCP are unchanged.
  - Studies: when a newer audit changes a claim's kind, text or fields, people's answers to the old claim at
    that index are dropped. A member who reads a study's veiled content while it is seen only because it has
    no claims gets a reveal recorded (`via: "no_claims"`), so a later audit with claims does not veil it again.
    An agent's study and claim reads over MCP and its `GET /api/pages/{id}` carry none of its owner's state
    (`mine` null, `claims_answered` 0, `seen` true, `revealed_at` null).
  - Reports: a page whose body has a heading over 300 characters is 422; a block keeps 300 characters of its
    heading, a document's title 200, a reference's names 200, and a document at most 1,000 references; a
    document takes at most 500 block threads, and a Markdown file nobody has opened takes no new thread until it
    is served; a block target splits at its last `#`; an earlier audit run's file is keyed `run:{slug}:{path}`
    (threads under the old `study:` key stay readable); `GET /api/threads?doc=` is 404 for a file of a run
    awaiting its study; a share link sees page authors with `avatar_url` null; one document's quote checks
    search at most 20,000,000 characters (then a warning); a run keeps its first 200 findings (`{n} findings;
    the first 200 are kept`). MCP's `update_page` is marked `destructiveHint: true`.
  - Moving an ask into a block thread can answer 422 (`the page was deleted`, `no such block`, `this document
    already has 500 threads`). An agent's page writes are `write` steps on the page, and its report reads name
    their run or study.
  - Secrets: upload file paths are scanned on both sides (the CLI never prints a matching path; the server
    answers 422 naming the pattern), `cosmos rescan` scans stored paths too and, for a refused Markdown file,
    drops its cached document and blanks the block-thread anchors copied from it. Share-link frames have their
    own per-address bucket of `max(COSMOS_SHARE_RATE_PER_MINUTE, 802)` a minute.
  - `cosmos agent run` prints each message on one line; a command cut inside a quote shows only what stands
    before it, and an ACP step of kind `execute` shows the program only.
- Per-agent values no longer warn about score keys starting with `seat_`: ma-auto-evals' `counts` score names
  the auditor's seat (`seat_mentions`) next to the agents, and each such sample warned "names agents outside the
  roster (seat_mentions)", which made its run dirty.
- **The run, sample and list pages** ([spec 18](docs/specs/18-run-sample-pages.md)): a run counts its samples
  by health at the top (each level a button that shows only those samples), says how it compares with its
  baseline on one line, and draws its grid as stars (a clean disc, a notice ring, a dirty diamond, sized by
  branches) that the arrow keys move between; Needs a look and the findings sit beside the grid, the grid view
  panel holds Colour by and the axes, and Details, the threads and Ask are in the side panel. A sample's crumbs
  say where it sits in its run (`Sample 17 of 18`), its outcome line leads with its health at every width, the
  tabs and view controls stay at the top in one bar, the branch path says where the branch forked, and the
  transcript reads at 16px with the message actions shown on hover or focus (always on touch screens); its
  threads, highlights and details are in the side panel, a message's marker opens its thread, and a tool call's
  message shows without a click. The runs list draws each run's health as a strip of stars, and the facet
  rails of the runs, interventions, search and highlights pages are as wide as the sidebar, so page titles
  share one edge. Share links keep the rail on a sample and show the run's comments under its grid.
- **Motion and detail** ([spec 19](docs/specs/19-motion-detail.md), [`docs/ui.md`](docs/ui.md) "Motion"): a
  calmer app with one list of movements (M1 to M21), each meaning live, selected, arrived or done, with
  durations, easings and travel as tokens and every animation in `motion.css`. Placeholders are still (no
  shimmer) and show only after 200 ms; a page's content fades in once when its data lands; menus, dialogs and
  the palette rise 4 px and close at once; the side panel slides in and out; tab and sidebar markers slide; the
  brand star turns while a route takes longer than 300 ms. At rest a page is still but for four twinkling
  stars of the sky (dark, wide, open layouts only) and at most one live thing. Under reduced motion nothing
  moves and every state still changes. The focus ring is starlight in dark, text selection and scrollbars are
  drawn in both themes, numbers have tabular figures, empty places show a small still constellation and a
  short label ("Clear sky" for an empty inbox), night and daylight cross-fade, and the first model's hue is
  apricot instead of teal. Placeholders take the space of what replaces them, so content lands without moving the page.
- The `hf_` and `gho_/ghs_/ghu_/ghr_` secret patterns now match a whole word only (nothing but an escape
  before it, no letter, digit, `_` or `-` after it). OpenAI's encrypted reasoning, which Inspect logs keep as a
  reasoning signature, is base64url and sometimes holds `-hf_` or `ghs_` followed by a long alphanumeric run, so
  uploads of runs on OpenAI reasoning models were refused.
- Links to a tool call: a tool call's "Copy link" (beside its id) copies a `#call-<id>` link that opens the
  transcript at the message making that call, in the same view (an agent's own conversation too).
- A study whose audit run lacks its write-up says so. A `cosmos` CLI installed before the reports
  feature skipped `writeup.md` and the figures without a word, so the study page showed `report.html` and no
  write-up. The Write-up tab now names the files the audit's `study/writeup.json` and `study/figures.json`
  expect and the run does not hold, and says to upgrade the CLI and upload the audit run again.

- **Agents on your own machine are locked down by default**: `cosmos agent run`'s presets give the agent
  cosmos's tools and nothing else (Claude Code: no built-in tools, no user settings; Codex: `--strict-config`
  with shell, patching beyond the read-only sandbox, web and image tools off; Gemini: an allow-list of cosmos's
  tools; ACP: think and cosmos's tools). The Claude Code preset was checked against the real CLI; the Codex and
  Gemini presets against their CLIs signed out, so run those in a container or as a throwaway user. A new
  bridge agent answers only its owner and takes no auto-triage until its owner says otherwise.
- **Health labels**: "clean", "notice" and "dirty" read "unflagged", "warning" and "problem" in the app, and
  health links use the new words and still accept the old ones (the API's values are unchanged).
- The server extra accepts `inspect-ai>=0.3.291,<0.4` instead of one exact release; the image bundles 0.3.294.
- The reusable upload workflow installs the newest release of the CLI when `cosmos-ref` is not set.
- Releases publish only after all of CI passes on the tagged commit; a pre-release or a backport moves no
  floating image tag and not the `v2` tag; PyPI uploads carry attestations.
- The web app moved to react-router 7, Vite 7 and vitest 4, and is linted with ESLint.
- The side panel starts closed; the secret scan is about twice as fast.
- The upload action builds the CLI from its own checkout when its release is not on PyPI yet, so the release
  commit's own action test passes before the tag publishes it.
- The self-hosting guide opens with what you need before you start and ends its setup with how to bring a
  team in; `cosmos login` and a project's empty state say where to create the API token they ask for.

### Fixed

- Logs from inspect_swarm 0.3 and 0.4 parse (members, results, conversations, metrics), as 0.2 logs do.
- A worker that lost its job's lease can no longer complete, retry or extend that job, so a job is not
  finished twice.
- When the CLI is too old for the server, the upgrade hint fits how it was installed (git, a checkout, PyPI).
- `deploy/backup.sh` handles any database password and keeps it off the command line; dumps are mode 600.
- Another upload's announced size cannot break a pending upload of the same file.
- A dialog stays open when a text selection ends on its backdrop.
- Pages keep their place while they load on phones (the run's results, a sample's breadcrumbs, blind review,
  the inbox, Connect an agent), and the main fonts are preloaded so text does not rewrap when they arrive.
- Pages no longer move while they load: the app waits for its text faces (at most 3 s) and for who is signed in
  before drawing a page, and several pages draw their parts together. A pre-release motion sweep checks this
  under slow and staggered answers (`docs/releasing.md`).
- Settings, Guide and Admin keep their heading and section nav while a section loads; Guide and Glossary are
  in the command palette; a new page takes keyboard focus; the dimmest run-grid star meets AA on a selected
  tile in dark.

### Security

- Reading an uploaded HTML report no longer takes quadratic time on hostile input.
- Request bodies are capped (`COSMOS_MAX_REQUEST_MB`, default 2; uploads, annotations, feedback and the GitHub
  webhook have their own larger caps), in the server and in the bundled Caddy config.
- Linking a repository to a project needs push access to it, not read access.
- `COSMOS_ADMIN_LOGINS` and `COSMOS_ALLOWED_LOGINS` entries are pinned to the GitHub account that first signs in
  with them (or write `login:github_id`), so a renamed and re-registered login gets nothing.
- Forwarded headers are trusted only from `COSMOS_FORWARDED_ALLOW_IPS` (default: loopback and private
  networks); HSTS on an https public URL; a `COSMOS_SECRET_KEY` under 32 characters is refused.
- Dev login answers only loopback and private clients, never with `COSMOS_FORWARDED_ALLOW_IPS=*`, and the
  server warns at start while it is on.
- Outbound webhooks and model URLs go only to global unicast addresses (mapped, translated, NAT64, 6to4 and
  Teredo forms are unwrapped first), checked at connect time.
- The secret scan knows more key formats (xAI, Groq, Together, Fireworks, Replicate, temporary AWS keys, Google
  OAuth tokens, Slack, GitLab, npm, PyPI, and `*_API_KEY=` assignments).
- Expired sessions, unused OAuth clients and old finished jobs are removed hourly.

### Deploy notes

- Migrations `0005_projects`, `0006_ingest_adapters`, `0007_github_app`, `0008_oauth_mcp`, `0009_health`,
  `0010_feedback`, `0011_share_links`, `0012_site_secrets`, `0013_researcher_ux`, `0014_comment_ranges`,
  `0015_job_retry_after`, `0016_agents`, `0017_highlight_message_author`, `0018_l2_results`, `0019_studies`,
  `0020_claims`, `0021_tags`, `0022_judge_audits` and `0023_highlight_rejections` run on start. `0005` reads `COSMOS_ACCESS_REPO`, `COSMOS_ALLOWED_LOGINS` and
  `COSMOS_ADMIN_LOGINS`, so keep them set as before when it runs.
- Run `cosmos reindex` once after the upgrade, so existing runs get adapters, facets, panels, metrics, store
  keys and agent conversations (and the scorer facets the health flags read). Then `cosmos health --all` fills
  in run health for existing runs without re-parsing (otherwise each run is computed when it is first opened).
  The worker must be running for a change of health rules to take effect.
- Run `cosmos reindex` for existing Orbit runs to get the agents timeline (the `orbit` adapter is now
  version 2); until then they keep the timelines they were parsed with and the schedule records stay in their
  `info` timeline. No migration and no new variable.
- `0036_live_runs` adds the `running` run status, `runs.live`, `runs.partial`, `samples.live_state` and the
  `run_keys`, `live_samples`, `live_evals` and `run_events` tables (live runs). No reindex. New variables, all with defaults:
  `COSMOS_LIVE_RUNS`, `COSMOS_LIVE_MAX_SAMPLE_MB`, `COSMOS_LIVE_MAX_RUN_MB`, `COSMOS_LIVE_MAX_SAMPLE_UNZIPPED_MB`,
  `COSMOS_LIVE_MAX_RUN_UNZIPPED_MB`, `COSMOS_LIVE_STALL_MINUTES`, `COSMOS_LIVE_KEEP_DAYS`,
  `COSMOS_LIVE_PARSE_SECONDS` and `COSMOS_LIVE_RATE_PER_MINUTE`. `COSMOS_LIVE_RUNS` defaults to `false`: set it
  to `true` (in `.env`; the compose file passes it) to accept live runs. The reverse proxy must
  accept 4 MB request bodies on `/api/live-runs/*/events` and 16 MB on `/api/live-runs/*/samples` (the bundled
  Caddyfile does); the server's own body limit gives them those sizes whatever `COSMOS_MAX_REQUEST_MB` is. It
  follows the release's `0034_job_heartbeat` and `0035_login_pins`, and runs after them on the same start.
- The provisional parse of live runs (21-B) needs no migration and no new variable: the worker reads
  `COSMOS_LIVE_PARSE_SECONDS` (default 3), which `0036_live_runs`' deploy already added. No reindex.
- The live-run plugin and `cosmos live` (21-C) need no migration, reindex or server variable; the 4 MB proxy
  limit above covers the plugin's batches. Its variables (`COSMOS_STREAM`, `COSMOS_LIVE_RUN`, `COSMOS_RUN_KEY`,
  `COSMOS_LIVE_ROOT`) are set on the machine that runs the evals, never on the server.
- `0037_passkeys` adds the `user_passkeys` and `passkey_challenges` tables (passkeys). No reindex. New
  variable `COSMOS_PASSKEYS` (default `false`): leave it off until the web app can enrol a key. Browsers make passkeys only on a secure origin: serve the site over HTTPS on the host of
  `COSMOS_PUBLIC_URL`, the address people open, since that host is the passkeys' RP id and its origin is
  checked at enrolment.
- `0021_tags` adds the `tags` and `annotation_imports` tables (tags and imported annotations). No reindex and
  no new variable.
- `0023_highlight_rejections` adds `highlights.rejected_by`, `rejected_at` and `confirmed_at` (no backfill:
  proposals confirmed before it count as confirmed but not in the median time to confirm). No reindex, no new
  variable.
- `0017_highlight_message_author` fills in the quoted message's author of existing highlights from their
  messages. A highlight on a compacted sample shows no author chip until the sample is opened (which restores
  its messages) or reindexed; no reindex is needed otherwise.
- Run `cosmos reindex` on runs parsed with the per-agent values index before the `seat_` fix, so their
  `seat_mentions` warnings go away and their health is clean again. No migration and no new variable.
- `0018_l2_results` adds `samples.agent_values`, `samples.agent_values_incomplete`, `runs.factors` and the
  `result_checks` table. Run `cosmos reindex` on runs with L2 or orbit_audit samples (or on all runs; it is
  idempotent) so their per-agent values and the `l2` adapter's facets and Variant panel are filled in; until
  then they have none. No new variable. The Results tab and its checks (11.3) need no other migration: they
  read the same columns and write `result_checks`; a run shows the tab once it is reindexed.
- Factors (11.2) need no migration either (`runs.factors` is in `0018_l2_results`), but they are derived at
  load: the same `cosmos reindex` fills `runs.factors` and each sample's `facets.factors`; until then an L2
  run's grid is scenario x condition as before. No new variable.
- `0019_studies` adds the `studies` table and `runs.study_id`, `runs.study_experiment` and `runs.study_role`.
  Studies appear only for L2 audits uploaded with `study` in their manifests (after ma-auto-evals' export
  change); no reindex and no new variable.
- `0020_claims` adds `claims`, `claim_reviews`, `users.review_blind` and `messages.sequence`. Then run `cosmos
  reindex` on the runs of existing studies: the audit run, so its claims and L2's call trace are read, and the
  experiment runs, so their posts get their Orbit sequence and post citations resolve. No new variable.
- `0022_judge_audits` adds the tables `judge_audits`, `judge_audit_items` and `judge_audit_labels` (and the
  enum `judge_audit_label`). Nothing existing changes: no reindex, no backfill, no new variable.
- `0024_project_visits` (spec 14) records when each person last opened a project, for Home's "since you
  were here". No reindex, no new variable.
- `0025_threads`, `0026_agent_steps` and `0027_asks` (spec 15) add thread states and marks, the live stream's
  tables, agent steps and the new mention columns, and asks. No reindex. New variable `COSMOS_LIVE` (default
  `true`). A reverse proxy must not buffer `/api/live` and must let its responses stay open up to 10 minutes,
  as for `/api/agent/events`; Caddy and Traefik need no change. Behind a proxy that buffers streams, set
  `COSMOS_LIVE=false` and the web app polls every 4 s.
- `0028_report_files`, `0029_report_docs` and `0030_pages` (spec 16, reports) run on start. No new
  variable (frame tokens are signed with a key derived from `COSMOS_SECRET_KEY`, so changing it ends the open
  frame URLs) and no reindex: existing runs show their `.html` reports on the shelf at once; images and
  write-ups arrive with new uploads. A reverse proxy must pass `/api/frames/` like the rest of `/api` (no
  cookie is needed there). The report cache is at version 2: documents cached before are computed again on
  their next read, so no reindex is needed.
- `0031_study_reveals` (spec 17) adds the `study_reveals` and `study_blinds` tables (no backfill: no member has
  started blind review, so every study's conclusions show to every member until they start it). Then run `cosmos reindex --run <audit run slug>` for each existing study's audit run (or a
  whole `cosmos reindex`): its claims refresh stores the recounts' runs and the post citations' `branch`, `seq`
  and `quote_found`; until then those claims show their citations in blind review and no quote checks on the
  Claims tab. No new variable.
- `0032_agents_deleted` adds `agents.deleted_at` and replaces the unique constraint on an agent's handle with
  a unique index over the agents that are not deleted. No backfill, no reindex, no new variable.
- Resizable columns, evidence peeks, the outline, reading mode, print and the restored place need no
  migration, no reindex and no new variable. The one-message read (`…/messages/{seq}`) sits under `/api` and
  `/api/shared/`, which a reverse proxy already passes.
- Run `cosmos rescan` once after upgrading: runs stored before were scanned by patterns that missed a key at
  the start of a line, and their blobs are never scanned again by themselves. It prints what hit per run and file
  and exits 1 if anything did; then rotate those keys and run `cosmos rescan --quarantine` to hide those runs
  until their owners decide (a project admin restores a run with `POST /api/runs/<slug>/restore`; `cosmos
  compact` purges it 30 days after otherwise). Keep the output: cosmos keeps no audit trail of why a run was
  deleted. It reads every stored blob once, so it takes about as long as reading the blob store. It also scans
  the paths of stored files, which uploads now refuse when they hold a key, so runs stored before have theirs
  scanned (a path hit is named `(a file whose name matches)`, never the path).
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
- `0033_mention_behalf` adds `mentions.behalf` (whom a mention was made for). No backfill: older mentions
  count as made for their comment's author. Who can wake an agent lives in `agents.settings`
  (`who_can_mention`, `mention_logins`); agents keep waking for anyone in the project until their owner
  changes it. No reindex, no new variable.
- **Before upgrading a server to this release, check `COSMOS_SECRET_KEY` is at least 32 characters.** A
  shorter one now stops `web` and `worker` at start. Changing the key signs everyone out and makes stored
  agent keys, webhook secrets and a GitHub App registered at `/setup` unreadable, so if yours is short, plan
  that change. Other values now refused at start are named in the error (percentages outside 0-100, sizes
  under 1, and the like).
- Migrations `0034_job_heartbeat` (`jobs.heartbeat_at`) and `0035_login_pins` (the `login_pins` table) run on
  start. No backfill. Run `cosmos site-admins` after the upgrade and review the list: an account that became
  site admin under an earlier version keeps the role until you remove it.
- Run `cosmos rescan` once more for the new key formats, and `cosmos reindex` for existing inspect_swarm runs.
- New variables, all optional: `COSMOS_MAX_REQUEST_MB` (2), `COSMOS_MAX_RUN_MB` (1024),
  `COSMOS_FORWARDED_ALLOW_IPS` (loopback and private networks: a reverse proxy on a public address must be
  listed, or client addresses become the proxy's), `COSMOS_DB_POOL_SIZE` and `COSMOS_DB_MAX_OVERFLOW`.
- Dev login (`COSMOS_DEV_LOGIN`) now refuses clients outside loopback and private networks and refuses
  everything with `COSMOS_FORWARDED_ALLOW_IPS=*`. A preview server reached over a VPN with public-range
  addresses needs a real sign-in.
- A compose file copied from an earlier `deploy/docker-compose.yml` should take the worker's `healthcheck`
  block and the new variables in `environment:` (compose passes only the variables listed there). The server
  pages' CSP gains `font-src 'self'`; a proxy that sets its own CSP must allow it.
- With `COSMOS_LIVE=false`, each open tab now asks for the stream again every 30 s to 5 min and gets a quick
  503; nothing to change.
- The body cap applies before a reverse proxy's own: a proxy that buffers uploads must allow 32 MB per request.

## [0.1.0] - v1, never tagged

The first server for ma-auto-evals runs (package version 0.1.0, deployed from `main`): uploads with the `cosmos`
CLI and from CI, transcripts with authorship, branch trees, diffs, the intervention audit, comments, search,
timelines, retention and backups.
