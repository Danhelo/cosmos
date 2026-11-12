# cosmos v2 specs

Proposed with Daniel on 2026-10-29 (brainstorm doc "cosmos: next features brainstorm"). Built so far: 01 and
03 (wave 1), 02, 04, 06, 07, 09 and 10 (wave 2), 05 and 08 (wave 3, 08 as 08a and 08b). 11 to 13
(wave 4, approved 2026-11-07) are not built yet. Each
file is one feature, written so it can be built as its own pull request by one agent or person, against
`docs/SPEC.md` (the v1 contract) and `docs/design.md` (the agreed design). When a spec lands, its contract moves into SPEC.md in the same PR, as AGENTS.md requires.

## Why v2

cosmos started as the team's place to share ma-auto-evals runs. Three things changed:

1. **Audience.** Other researchers will come, and they will bring any Inspect logs, not only ma-auto-evals runs.
   Orbit may also be folded into Meridian's `inspect_swarm`. cosmos has to read Inspect logs in general and
   treat orbit_audit, Orbit and inspect_swarm as adapters on top.
2. **Hosting.** One server keeps running on helos-cloud, and it now hosts several teams ("projects"). Other
   organisations can still self-host the same image.
3. **Agents.** Researchers want their own agents (Claude, Codex, ChatGPT, Gemini, home-made ones) in the loop:
   reading runs through MCP, and answering when someone @-mentions them in a comment thread, the way agents
   work in Buzz.

## Decisions taken on 2026-10-29

| Topic | Decision (Daniel) | Spec |
| --- | --- | --- |
| Who the other researchers are | Anyone with Inspect logs; Orbit may become part of `inspect_swarm` | [03](03-inspect-ingest.md) |
| Hosting | Multi-team as a software feature; keep running on helos-cloud; other orgs may self-host later | [01](01-projects.md), [10](10-distribution.md) |
| Agents | Buzz-style: agents are members you @-mention; each person brings their own agent and credentials | [05](05-agents.md) |
| Agent access | One MCP server that works with Claude, ChatGPT, Codex and general agents, not Claude-only | [04](04-mcp-server.md) |
| CI upload | Wait for the GitHub App; no token-based upload in ma-auto-evals meanwhile | [02](02-github-app.md) |
| Feedback | A bug report and feedback button | [07](07-feedback.md) |
| Repository | `Danhelo/cosmos` becomes public; the upload action lives in it | [10](10-distribution.md) |
| New projects | Teams request a project; Daniel or another site admin approves it | [01](01-projects.md), [02](02-github-app.md) |
| GitHub App owner | Daniel's account; site admins manage what it links to | [02](02-github-app.md) |

These change three decisions in `docs/design.md` (audience, login, privacy). The amendment is listed at the end
of design.md and takes effect when this PR is approved.

## Decisions taken on 2026-11-06 (specs 11 to 13)

Informed by Shi, Christ et al., "Towards Human-AI Complementarity for AI Safety" (arXiv 2610.24969), which found
that showing raters the AI's answer made them catch fewer of its mistakes. The wireframes are in
[12-l2-review-ux.md](12-l2-review-ux.md).

| Topic | Decision (Daniel) | Spec |
| --- | --- | --- |
| Reading L2's claims | Read is the default: verdicts, recounts, p and citations side by side, disagreements first | [12](12-l2-review.md) |
| Blind review | Opt-in per study, with a per-user preference; nobody is blind by default; no assignments | [12](12-l2-review.md) |
| Measuring reviewers | q₀, q₁ and time per claim count only blind answers on recountable claims; no adjudicator role | [12](12-l2-review.md) |
| p-values | Hidden only inside blind review, for unanswered claims; shown everywhere else | [11](11-l2-studies.md), [12](12-l2-review.md) |
| Judge audits | Any member creates one; results print "audited n · agree x% · κ y"; no "validated" label; reveal when you stop | [12](12-l2-review.md) |
| Agent proposals | "Not right" next to Confirm for any member; the agent's note stays visible; totals only, no personal warnings | [12](12-l2-review.md) |
| Kit | No new components; only the `--rate-0…4` tokens | [11](11-l2-studies.md) |
| Citations | Read `citations` when a claim has it, else `evidence` (confirm with Sarah) | [12](12-l2-review.md) |
| Exporting human labels to ma-auto-evals | Later, with pseudonyms | [12](12-l2-review.md) |

## Decisions taken on 2026-11-11 and 2026-11-12 (specs 14 to 19, the "night sky" redesign)

The design brief is [redesign/DESIGN-BRIEF.md](redesign/DESIGN-BRIEF.md), the boards are in
[redesign/boards/](redesign/boards/), and [redesign/RULINGS.md](redesign/RULINGS.md) settles what the six
specs share; a ruling wins over spec text.

| Topic | Decision (Daniel) | Spec |
| --- | --- | --- |
| Scope | Redesign every page, keep every feature, fewer controls on each page | 14 to 19 |
| Look | Night sky, dark by default; daylight stays; details and motion with restraint | [19](19-motion-detail.md) |
| Words on screen | Cosmos writes no sentences: authored text has a byline, the rest is counts and labels | all |
| Agent traces | Every runner posts step events to cosmos; shown live in the thread; keys stay with the owner | [15](15-threads-agents.md) |
| Formatted text | Comments and agent answers render a safe subset of Markdown (changes the text-only rule) | [15](15-threads-agents.md) |
| Ask | Conversations in the Ask tab are private until moved into a thread | [15](15-threads-agents.md) |
| Uploaded HTML reports | Scripts run by default in a sandboxed frame with no network; a project admin can switch them off | [16](16-reports.md) |
| Run outputs | Write-ups, images and HTML reports are first-class; what cosmos does not recognise still shows | [16](16-reports.md) |
| Human first | Blind review is offered before conclusions; one press shows them and is recorded | [17](17-study-review.md) |

## The specs

| # | Spec | One line |
| --- | --- | --- |
| 01 | [Projects](01-projects.md) | Several teams on one server: projects, members, repo-based access, quotas |
| 02 | [GitHub App](02-github-app.md) | Narrow-permission login, secretless CI uploads (OIDC), check runs, webhooks |
| 03 | [Inspect ingest and adapters](03-inspect-ingest.md) | Any Inspect log; adapters for orbit_audit, Orbit, inspect_swarm; per-agent views |
| 04 | [MCP server](04-mcp-server.md) | Remote MCP with cosmos as OAuth server; works in Claude, ChatGPT, Codex, Cursor, Gemini CLI |
| 05 | [Agents in threads](05-agents.md) | Agents as project members, @-mentions, inbox, bridge and hosted runners |
| 06 | [Run health and comparison](06-health.md) | Clean/dirty badges, baseline comparison, regressions |
| 07 | [Feedback](07-feedback.md) | Feedback button with page context, admin inbox, optional GitHub issue |
| 08 | [Researcher experience](08-researcher-ux.md) | Range links, highlights board, compare, reproduce, keyboard, notifications, saved searches |
| 09 | [Share links](09-share-links.md) | Opt-in, expiring, read-only links for people without an account |
| 10 | [Distribution](10-distribution.md) | Published CLI, public upload action, first-run setup, self-host docs |
| 11 | [L2 studies](11-l2-studies.md) | Per-target results, factor grids and chance checks for ma-auto-evals L2 experiments |
| 12 | [L2 review](12-l2-review.md) | Study page, L2's claims with citations and a recount, opt-in blind review, judge audits, "Not right" on proposals |
| 13 | [Tags](13-tags.md) | Tags on runs, samples, branches and messages, tag filters, and L2's annotations imported |
| 14 | [Shell, Home and command palette](14-shell-home-palette.md) | Left sidebar, Home, a Studies list, the command palette, the side panel (Threads, Ask, Details) |
| 15 | [Threads and agents](15-threads-agents.md) | Resolvable threads, Markdown answers, agent traces shown live, private Ask, the Agents page |
| 16 | [Reports](16-reports.md) | The reports shelf, image and Markdown uploads, HTML reports in a sandboxed frame, the write-up page |
| 17 | [Study and blind review](17-study-review.md) | The study page, the veil, blind review with evidence shaped to the claim |
| 18 | [Run, sample and list pages](18-run-sample-pages.md) | The run page and its constellation, the reading-first transcript, the lists |
| 19 | [Motion and detail](19-motion-detail.md) | Motion tokens, the few shared movements, empty and loading states, the reduced-motion check |

## Build order

Specs depend on each other as shown. Anything in the same wave can be built in parallel.

```
wave 1   01 projects ─────────────┐        03 inspect ingest (pure parser, parallel)
                                  │
wave 2   02 github app   04 mcp   06 health   07 feedback   09 share links   10 distribution
            │              │        │
wave 3      └──────────────┴────────┴──> 05 agents        08 researcher UX

wave 4   11 L2 studies (11.1 → 11.2 and 11.3) ──> 12 L2 review (12.1 → 12.2; R10 after 11.3)   13 tags
         12's R12 ("Not right" on proposals) depends only on 08 and can go any time
```

- **01 first**: it adds `project_id` to most tables and changes every list endpoint, so everything after it
  builds on it. 03 touches only `ingest/` and the sample page, so it can run alongside.
- **02, 04, 06, 07, 09, 10** depend on 01 only (07's GitHub forwarding uses 02 if it is there and degrades
  without it; 02's check run uses 06's health if it is there).
- **05** needs 04 (its tools are the MCP tools) and 08's notifications for human mentions (it can ship first
  with in-app notifications from 05 itself; see 05).
- **08** is several small features; its parts can be split across agents once 01 and 06 are in.
- **11, 12, 13** (proposed 2026-11-02, approved 2026-11-07) are built on one branch in this order: 11.1, 11.2,
  11.3, 12.1, 12.2, 13, R10, R12. 12.1 needs ma-auto-evals' export to upload the audit folder (agreed with
  Sarah); 13's annotations import needs L2's `annotations.jsonl` (also Sarah's). Both degrade to nothing
  without them.

### Migration numbers

Parallel PRs must not pick the same Alembic revision. Reserve them up front; if a spec lands out of order,
renumber its migration (and `down_revision`) before merging.

| Revision | Spec |
| --- | --- |
| `0005_projects` | 01 |
| `0006_ingest_adapters` | 03 |
| `0007_github_app` | 02 |
| `0008_oauth_mcp` | 04 |
| `0009_health` | 06 |
| `0010_feedback` | 07 |
| `0011_share_links` | 09 |
| `0012_site_secrets` | 10 |
| `0013_researcher_ux` | 08b |
| `0014_comment_ranges` | 08a |
| `0015_job_retry_after` | cross-feature fixes (02, 06, 08) |
| `0016_agents` | 05 |
| `0017_highlight_message_author` | highlight authors (after v2) |
| `0018_l2_results` | 11.1 |
| `0019_studies` | 12.1 |
| `0020_claims` | 12.2 |
| `0021_tags` | 13 |
| `0022_judge_audits` | 12, R10 |
| `0023_highlight_rejections` | 12, R12 |
| `0024_project_visits` | 14 |
| `0025_threads` | 15 |
| `0026_agent_steps` | 15 |
| `0027_asks` | 15 |
| `0028_report_files` | 16 |
| `0029_report_docs` | 16 |
| `0030_pages` | 16 |
| `0031_study_reveals` | 17 |

`0005` to `0017` are final; `0018` to `0023` are reserved, in build order. Each revision's `down_revision` is the one above it: `0005` to `0017` are
merged, one unbroken chain (`0007_github_app` revises `0006`, `0008_oauth_mcp` revises `0007`,
`0013_researcher_ux` revises `0012`, `0014_comment_ranges` revises `0013`, `0015_job_retry_after` revises
`0014`, `0016_agents` revises `0015` and `0017_highlight_message_author` revises `0016`). Spec 10 was renumbered from `0014` and 08a from `0015` when they
merged; `0015` went to the retry delay of jobs that the cross-feature review added, and 05 was renumbered to
`0016` when it merged (its branch used `0012`).

## Rules for whoever builds these

- Follow `AGENTS.md`: SPEC.md, `web/src/api.ts`, the mock in `web/src/mock/`, `scripts/smoke_stack.py` and the
  config lists move with every contract change. Each spec's "Contract" section is what goes into SPEC.md.
- One spec, one PR (08 may be several). Each PR runs the full CI locally: ruff, pytest against Postgres, web
  lint/test/build, and the compose check when `deploy/` changes.
- Each spec's "Acceptance" list is the definition of done. Add the tests it names.
- Keep the security rules: text rendering, or the safe Markdown subset where spec 15 allows it, secret
  scanning on both sides, no tokens in logs or output, the parser never raises on unknown shapes.
- Keep cosmos independent of `orbit`, `orbit_audit` and `inspect_swarm`: it reads their records from the logs,
  it never imports them (fixture scripts excepted).
- No deploys. A spec that needs a deploy-time step (a new variable, a GitHub App registration, a reindex) says
  so under "Deploy notes", and the PR description repeats it.
- No AI or tool attribution in commits, PR descriptions, code comments or docs.

## Open questions

Resolved on 2026-10-29: the repository goes public, site admins approve new projects, the GitHub App belongs
to Daniel's account. Still open, with the default each spec assumes:

| # | Question | Default assumed |
| --- | --- | --- |
| 1 | PyPI name for the CLI (`cosmos` is taken) | `cosmos-evals`, command still `cosmos` |
| 2 | Storage quota per project on helos-cloud | 20 GB default, a site admin can change it per project |
| 3 | Share links: on or off by default per project | Off; a project admin turns them on |
| 4 | Hosted agents: allowed providers | Anthropic, OpenAI, OpenRouter, and any OpenAI-compatible URL, all with the owner's own API key |
