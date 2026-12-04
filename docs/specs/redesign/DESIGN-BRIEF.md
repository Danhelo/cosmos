# Cosmos "night sky" redesign: design brief

The brief every spec writer, builder and reviewer of the redesign read first. It records what the owner
asked for, what was decided, and the design. The eight design boards it mentions were HTML mock-ups that
needed a support script not kept in the repository; they were removed once the redesign was built and remain
in the git history. Where this brief and a board differed, this brief won.

## What the owner asked for (2026-11-11 and 11-12)

- Redesign all of cosmos with a beautiful, modern, agent-native UI that keeps every feature.
- Audience: his team daily, and any outside research team once the repo is public.
- First five seconds: "know exactly what my automated evaluator did and the hypotheses it tested, in a very
  easy way". Then navigate transcripts himself or through agents to learn why behaviours emerge, why results
  are negative, how the swarms work.
- Biggest complaint about today's UI: "too many buttons, too many interactions. I don't even understand what
  the software does, or how I'm supposed to get the insights I need out of it."
- Look: night sky, dark first, cosmic, small beautiful animations and details; semi-dense but
  wonder-inducing.
- Agents: a persistent assistant panel AND bigger threads on the "Claude in Slack" model. Today the agent's
  reply box is too small, has no formatting, threads can't be closed, and other people can't join in.
- Bring-your-own-agent stays. Backend work is allowed.
- "De-AIify" the opening: no AI-sounding summary prose written by cosmos. Integrate what L2 runs really
  produce (HTML reports, images) tightly, "like Claude artifacts", generative-UI style, while keeping
  human-first review. "Make sure it's flexible and smart too."

## Decisions the owner has made

1. Agent traces: every runner (bridge CLI, hosted, external) posts step events to cosmos as it works; cosmos
   stores them and shows them live to everyone in the thread. Keys and model calls stay with the agent's
   owner. Not local-only traces, not full hosted sessions.
2. Formatted answers are allowed: comments and agent answers render a safe subset of Markdown. This changes
   the old "text only" rule in AGENTS.md, docs/design.md and docs/specs/README.md. Still no raw HTML, no
   `dangerouslySetInnerHTML`: Markdown is parsed to React elements by our own small parser (no new npm
   dependency unless a spec argues for it and updates the pinned package list in `web/src/lib/styles.test.ts`).
   Links: http(s) and in-app only. Transcript text stays plain text.
3. Conversations in the Ask tab are private to the person until they move one into a thread.
4. Uploaded HTML reports run their scripts by default, inside a sandboxed frame with no network and no access
   to cosmos (opaque origin: `sandbox="allow-scripts"` without `allow-same-origin`, and a CSP on the file
   response that blocks every connection). A project admin can switch scripts off for the project.
5. Dark is the default theme. Light ("daylight") stays and must be good. Auto stays selectable.
6. Navigation may change freely. Routes may change if old URLs keep working (redirects).
7. The build runs on a separate branch and ends in a pull request for his review. No deploys.

## Principles

1. **Cosmos never writes sentences.** Words on screen are either written by somebody (the auditor, an agent,
   a person, the run's own files) and shown with a byline, or they are counts, labels and marks that cosmos
   computed from the logs. No generated summaries, no narration. Short fixed UI labels are fine.
2. **Serif means somebody wrote this.** Instrument Serif is used only for authored statements: an auditor's
   claim or rationale, a finding from `findings.json`, the lead of an agent's answer, headings inside a
   write-up. Geist is the UI. IBM Plex Mono is for identifiers and counted numbers.
3. **Evidence one step away.** Every number, claim, figure and quote opens the runs or messages behind it.
4. **Human first.** A person's independent judgement is offered first. Home's first door is blind review, and
   a person reviewing blind sees no conclusion and no agent until they are done.
5. **Fewer controls.** A page shows the one or two actions that matter there. Everything else lives in the
   command palette (⌘K) and in one overflow menu. No feature is removed: it moves.
6. **Agents are teammates you can see.** Who is working, on what, right now; what they read; what they
   concluded, with links to the exact messages.
7. **Flexible and smart.** Anything a run uploads shows up. Where cosmos recognises something it becomes a
   live block; where it does not, it stays the image, link or frame it is. Nothing is hidden because it was
   not understood.

## Visual system

Dark ("night sky"):
- ground `#070A14`; surfaces `#0F1528` (panel), `#131A30`, `#161E38` (raised), `#1A2340`;
  hairlines periwinkle at low strength (about `#1E2742`, stronger `#313C63`).
- text `#ECEFFA`, secondary `#B7BFD9`, muted `#8D97B7`.
- starlight accent `#C7D6FF`; the primary button is a near-white starlight fill with ink text.
- status: ok `#63D69A`, notice `#F0B95B`, danger `#FF8791`. Auditor violet `#C9A8FF`. "As" amber stays.
- aurora teal `#6FE7DD` is reserved for project agents (the @-mentionable ones) and for anything live.
  The models being evaluated keep their own six hues.
- two faint nebula glows behind the app (dark only); a faint fixed starfield, a few of its stars twinkling
  slowly, only in open layouts, never behind text or data.
- motion: an agent that is working has a small satellite orbiting its avatar; the selected star twinkles.
  All motion stops under `prefers-reduced-motion`.
- samples are stars: colour is health, size is the number of branches. A run's health bar becomes a strip
  of small stars, one per sample.
Light ("daylight"): paper `#F5F6FA`, white surfaces, ink text, ink-navy primary button, no starfield.

Shape: radius 8 for controls, 14 to 16 for panels and cards, 10 for dialogs (the kit and shell checks
hard-code 10). Hairline borders; shadows only on things that float.

## Motion and detail (owner, 2026-11-12)

The owner's words: "own it in a beautiful way: details like animations, polish, little delights", and then
"nothing too maximalist. high taste". Both hold. The taste is restraint: a quiet, exact sky; a few movements
that each mean something; care spent on type, spacing, alignment and states before anything moves. When in
doubt, leave it out. A reviewer who finds a page busy, glowing or cute sends it back.

Each page spec has a short "Motion and details" section; spec 19 owns the shared tokens, the list below and
the checks. It is part of every build package, not a last pass.

Rules:
- Motion means something: live, selected, arrived, done. Nothing moves to decorate, nothing loops for
  attention, and nothing moves over or beside text someone is reading.
- Short and soft: 120 to 200ms for controls with one easing token; no bounce, no overshoot, no spring.
  Travel is small (4 to 8px). Only `transform` and `opacity` animate. No layout shift. Durations and easings
  are tokens in `tokens.css`.
- Numbers are facts: they never count up. Content never types itself out.
- At rest a page is still, apart from the sky's slow twinkle in an open layout and at most one live indicator (a working
  agent's satellite, or the selected star).
- Glow is rare: the brand star, the selected star, the focus ring. Never on cards, buttons or text.
- Everything stops under `prefers-reduced-motion` (state still changes, instantly); a browser check proves it.
- No sound, confetti, sparkles, shooting stars, parallax, cursor effects or gradient text.

The whole list (a spec may propose one more only by arguing what it tells the reader):
- Sky (dark only): two low nebula glows behind every page. A fixed, faint starfield, with a handful of stars
  twinkling slowly and out of phase, shows only in open layouts (the focused and review shells, a page not
  found in the focused or review shells, `/setup`) and only above 1100px; decorative stars never sit behind
  text or data, since the stars are the samples. It must be possible not to notice it.
- Arrival: a page's content fades in once (opacity, 4px), never again on re-render. A run's sample stars
  come out in one short stagger (under 300ms in total).
- Stars: hover brightens a star and shows its facts; the selected star twinkles; hovering a scenario or
  condition lifts its samples and dims the rest (no lines drawn).
- Loading: the brand mark's star makes a slow orbit while a route loads; placeholders are still, dim shapes
  of the content to come. No spinner pages, no shimmer.
- Navigation: the sidebar's active marker and a tab row's underline slide to the new place.
- Palette, menus, dialogs: fade and rise a few pixels in about 140ms. Side panel and sheets slide about 180ms.
- Agents: a working agent's satellite orbits its avatar; when the answer lands the satellite stops and the
  avatar's ring brightens once. Trace steps appear as they arrive.
- Threads: resolving folds the thread to one line with a drawn check; reopening unfolds it.
- Blind review: the answered claim's mark fills, and the next claim cross-fades in. After the last answer
  the results fade in. That is all.
- Write-up: a figure "drawn from the logs" draws once the first time it is seen (marks rise from the
  baseline in about 300ms). Margin notes are simply there.
- Theme: night and daylight cross-fade (a view transition where the browser has one), never a flash.
- Details that do not move: a starlight focus ring; hairlines that meet exactly; tabular figures in every
  counted number; optical alignment of icons and text; real typographic quotes and dashes in authored text;
  empty places with a small drawn constellation and a short fixed label (an empty inbox reads "Clear sky");
  a copied control that shows a check for a moment.
- Daylight has the same motion without the sky.

Polish bar every builder and reviewer holds: both themes, 1280 and 390 wide, keyboard only, empty, loading,
error and very long content, no jump on load, hover and focus on everything clickable, nothing clipped,
nothing that draws the eye without a reason.

## Structure

- **Left sidebar** (216px, collapses to a 56px icon rail on reading pages and below 1100px; a bottom bar or
  sheet on phones): brand, project switcher, "Search or ask ⌘K", then Home, Studies, Runs, Interventions,
  Highlights, Agents; pinned runs; at the bottom Inbox (count) and the account menu (settings, site admin,
  theme, help, feedback, shortcuts, sign out).
- **Command palette (⌘K, also `/`)**: one input that searches (runs, samples, studies, messages,
  highlights), navigates, runs actions for the current page (compare, reproduce, share, download, theme,
  manifest…) and asks an agent about what is on screen.
- **Side panel (⌘J)**, the same on every page, with three tabs: **Threads** (every comment thread on the
  thing you are looking at; resolvable; wide), **Ask** (private conversation with a project agent about
  the current page), **Details** (the facts that used to crowd the page: scores, health flags, metrics,
  store, manifest). 440 to 520px wide by default, resizable by its left edge from 360 to 960px while
  main keeps 480px, can open full width, a sheet on phones (the drawer and the sheet do not resize).
- **Home** (`/p/:project` becomes Home; the runs list moves to `/p/:project/runs`): "New since you were
  here": the newest study as a card (what the auditor tested in its own words, counted facts, claim marks,
  two doors: "Review them blind" and "Read the write-up", and the "Made by this audit" shelf), the latest
  runs with star strips, and in the panel: agents with what they are doing, open threads, an Ask box.
- **Studies** gets a list page (today studies have none).
- **Study page**: tabs Write-up, Claims, Search, Ledger, Transcript, Brief. Claims are grouped by recount
  outcome only after the viewer has answered or chosen to see them; one claim open at a time with the
  auditor's numbers, the recount and people's answers side by side.
- **Blind review**: a focused page, one claim at a time. The evidence takes the shape of the claim kind:
  a difference shows every run of both sides as a dot (filled where the behaviour was scored) that opens
  the run; a rate shows one row of dots; a quote claim shows the quoted post in its transcript context with
  earlier duplicates; anything else shows its citations. Keys 1/2/3 answer, e skips.
- **Write-up page**: the auditor's `writeup.md` rendered as a real page with a byline. Margin notes are
  cosmos's checks: a number that differs from the logs, a quote found (or not) in the transcript, an earlier
  duplicate. A figure whose comparison cosmos can compute gets a twin "drawn from the logs" beside "the
  auditor's image", with a note when they differ. Blocks can carry threads.
- **Reports shelf ("Made by this audit" / "Made by this run")**: write-ups (Markdown), images, uploaded HTML
  pages (shown in a frame on the page), and pages added by agents or people.
- **Run page**: counted header (samples, clean, notice, dirty, ops applied/rejected), one line for the
  baseline comparison, tabs Samples / Results / Interventions / Files, the sample grid as a constellation,
  and on the right "Needs a look" (health flags in words with their samples), findings, and the newest
  thread.
- **Sample page**: one header band (crumb, mono title, one line of outcome facts with links), tabs
  Transcript / Branches / Diff / Exposure / Timeline, the branch path drawn as nodes on a line with the fork
  reason, a reading-first transcript (no box per message, larger text, actions appear on hover or focus and
  are always reachable by keyboard), the side panel for threads.
- **Agents** is a place in the navigation: each project agent as a teammate (status, what it is doing now,
  where it runs, today's work), "Add an agent" with three paths (use the app you already have over MCP, run
  one on your machine, host one here), the viewer's connected apps, and the auto-triage setting. Agent
  settings stay reachable for owners and admins.
- **Threads**: any comment thread can be resolved and reopened; anyone with access can reply; an agent's
  answer renders Markdown (headings, lists, tables, code, links), citations to messages as chips that jump
  there, a collapsible trace of what it read (steps, time, tokens), "Ask again" and "Save as a highlight";
  a working agent shows its current step live and can be stopped.

## Live runs and steering (planned separately, cosmos PR #18, 2026-11-12)

The owner asked that live run streaming "work optimally with the UI redesign". It is a proposal, not built
here, but the redesign must leave room for it:
- One shared append-only live stream in the backend (write a batch, read after a cursor, one SSE endpoint)
  and one web hook serve both agent trace steps (spec 15) and, later, live run events. Spec 15 defines that
  stream generically (a stream is named by kind and id; events have a sequence number) so live runs reuse it
  and no second mechanism is added.
- A run may be in progress: a `running` status is proposed. Status marks and sample stars must allow three
  states: not started (dim outline), running (aurora teal, the colour for anything live), done (health
  colour). Counted headers must read correctly while numbers are still rising ("12 of 18 samples").
- Home's "latest runs" and the run page are where a live run shows; no new navigation entry is needed.
- That work takes migration numbers from 0032.
- The live-runs requirements for the shared stream were in a separate note, now removed (it is in the git
  history). Spec 15 had to read it and define the stream so those needs fit without a redesign (other writers than agents,
  writer-sent sequence numbers that make a retried batch safe, opaque payloads, the secret scan on every
  batch, SSE that only says "stream X moved to sequence N"). Spec 15 builds only what agent traces need.
- Live steering (cosmos PR #18, docs/specs/20 to 25 on an unmerged branch, specs only, not
  approved to build): the redesign leaves room, builds none of it. See its
  docs/specs/20-live-steering-security.md, "Fit with the redesign". (a) The thread composer of spec 15 can take
  a second destination later ("To the auditor": violet frame, ⌘/Ctrl+Enter only), so the composer's
  destination is a prop, not hard-wired; `@` never addresses the auditor. (b) A "steered · n" mark can sit
  next to a run's or study's status wherever one is listed (specs 14, 17, 18): status rows take extra marks.
  (c) Spec 17's blind state must be recordable per person and study by something other than answering (a
  person who opens a live audit is "not blind"). (d) Project settings can gain a section ("Runners"), the
  study page a tab after Claims ("Hypotheses"); launch and steering actions go in the palette and overflow
  menu, so the palette's action registry (spec 14) must accept actions from features built later. (e) Names:
  their client variable is COSMOS_STREAM; their events go through spec 15's `cosmos.live.emit` with kinds
  run_live, sample_live, run_request, run_ask, launch, so stream kinds are an open set.
- Passkey signing for notes to the auditor (owner approved 2026-11-12 17:01, same PR #18): a browser passkey
  signs each steering note. It needs a setup walkthrough and a signing moment in this design's language, built
  with that feature, not in this build. Shape to keep room for: the walkthrough is a focused page in the
  review layout (no sidebar; one step at a time; fixed labels only; the same marks-in-a-row progress as blind
  review), reached from the account menu's settings and from the first attempt to send a note; the signing
  moment is the composer's send in the violet "To the auditor" frame, with the browser's own passkey sheet
  and then a drawn check (M15), nothing more. Account settings sections are a list a later feature adds to.

## What must not break

- Every feature in the inventory keeps working and stays reachable: runs list with PR rail and filters,
  run page (health, grid with colour-by and axes, results with Fisher/Holm, interventions, files, findings,
  comments, pin, compare, share, reproduce, manifest, download, tags), sample page (all five tabs, range
  links, highlights, tags, comments on sample/branch/message/range, compare-with, triage queue, share
  branch, keyboard shortcuts), transcript compare, run compare, interventions page with facets and saved
  searches, search, highlights board with export, studies (claims, timeline, ledger, transcript, brief,
  blind review, reviewer accuracy), judge audits, inbox and bell, notification settings, connected apps,
  connect-an-app flow, consent page, tokens, feedback, guide pages, project settings (8 sections), admin
  pages, setup, share-link pages, dev kit, mock mode.
- docs/SPEC.md is the contract and moves with every change; `web/src/api.ts`, the mock in `web/src/mock/`,
  `scripts/smoke_stack.py` too.
- The style rules of docs/ui.md and `web/src/lib/styles.test.ts` (colours only in tokens.css, token scales,
  three breakpoints, the pinned package list), AA contrast in both themes at 1280 and 390
  (`scripts/browser_checks/contrast.cjs`), the kit, shell and reading checks, and
  `scripts/browser_check.cjs`. About 300 class names are a contract for those scripts: a spec that changes
  structure lists the checks it changes and why. Checks are updated on purpose, never weakened or skipped.
- Security: uploaded or user-written text is never injected as HTML; both sides keep the secret scan (a new
  uploadable file type, such as images, is scanned or explicitly reasoned about); no tokens in logs.
- cosmos never imports orbit, orbit_audit or inspect_swarm; ma-auto-evals never imports cosmos.
- No AI or tool attribution in commits, PR text, code comments or docs.

## Facts found in the code (2026-11-12, cosmos main@c574579, ma-auto-evals main@9a98765)

- No command palette exists. `web/src/components/Command.tsx` is a copyable shell command.
- "Agent" means three things: the models in a transcript (AgentDot, AgentLanes, `--agent-1..6`), project
  agents (spec 05: bridge, hosted, external), and OAuth MCP "apps" (spec 04). Keep the words apart.
- Agent runs today: one overwritten progress line, the browser polls every 4s, no trace, no stop or retry,
  no per-answer tokens. `MentionState.answer_id`, notification `author_kind` and other fields are returned
  by the API but unused by the UI.
- L2 writes `writeup.md` and `figures/*.png` (matplotlib; `experiments/l2/figures.py`), `report.md`, and for
  cosmos a `report.html`. `cosmos upload` sends only `.eval`, `.json` and `.html`, so figures never reach
  cosmos, and the report opens in a new tab under `Content-Security-Policy: sandbox; default-src 'none';
  style-src 'unsafe-inline'; img-src data:`.
- ma-auto-evals PR #37 (draft, branch `l2/study-export`) uploads an L2 audit as one study with
  `study/*.json`; the write-up and figures are not part of it yet.
- The next free Alembic revision is `0024`.
