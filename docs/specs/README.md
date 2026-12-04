# Feature specs

The design record of cosmos 2.0: one spec per feature, each written before it was built, with its goal, its
contract, its acceptance list and its deploy notes. Every spec below is built. When a spec landed, its contract
moved into [`docs/SPEC.md`](../SPEC.md), which is the current reference; where a spec and SPEC.md differ,
SPEC.md wins. Read a spec for why a feature works the way it does.

## Status

| # | Spec | What it adds | Status |
| --- | --- | --- | --- |
| 01 | [Projects](01-projects.md) | Several teams on one server: projects, members, repo-based access, quotas | built |
| 02 | [GitHub App](02-github-app.md) | Narrow-permission sign-in, CI uploads without a stored secret (OIDC), check runs, webhooks | built |
| 03 | [Inspect ingest and adapters](03-inspect-ingest.md) | Any Inspect log; adapters for orbit_audit, Orbit and inspect_swarm; per-agent views | built |
| 04 | [MCP server](04-mcp-server.md) | A remote MCP server with cosmos as its OAuth server, for Claude, ChatGPT, Codex, Cursor, Gemini CLI | partly built: the 2026-07-28 protocol revision is not supported yet |
| 05 | [Agents in threads](05-agents.md) | Agents as project members, @-mentions, an inbox, local and hosted runners | built |
| 06 | [Run health and comparison](06-health.md) | Clean, notice and dirty levels, baseline comparison, regressions | built |
| 07 | [Feedback](07-feedback.md) | A feedback button with page context, an admin inbox, optional GitHub issues | built |
| 08 | [Researcher experience](08-researcher-ux.md) | Range links, highlights, compare, reproduce, keyboard, notifications, saved searches | built |
| 09 | [Share links](09-share-links.md) | Opt-in, expiring, read-only links for people without an account | built |
| 10 | [Distribution](10-distribution.md) | The packaged CLI, the upload action, the first-run setup, the self-hosting docs | built; the release workflow publishes on the first version tag |
| 11 | [L2 studies](11-l2-studies.md) | Per-target results, factor grids and chance checks for L2 experiments | built |
| 12 | [L2 review](12-l2-review.md), [design](12-l2-review-ux.md) | The study page, L2's claims with citations and a recount, opt-in blind review, judge audits | built |
| 13 | [Tags](13-tags.md) | Tags on runs, samples, branches and messages; L2's annotations imported | built |
| 14 | [Shell, Home and command palette](14-shell-home-palette.md) | The sidebar, Home, the Studies list, the command palette, the side panel | built |
| 15 | [Threads and agents](15-threads-agents.md) | Resolvable threads, Markdown answers, agent traces shown live, private Ask, the Agents page | built; live runs are not part of it |
| 16 | [Reports](16-reports.md) | The reports shelf, image and Markdown uploads, HTML reports in a sandboxed frame, the write-up page | built |
| 17 | [Study and blind review](17-study-review.md) | The study page, the veil, blind review with evidence shaped to the claim | built, without the board's step row (its decision 9) |
| 18 | [Run, sample and list pages](18-run-sample-pages.md) | The run page, the reading-first transcript, the lists | built |
| 19 | [Motion and detail](19-motion-detail.md) | Motion tokens, empty and loading states, the reduced-motion check | built |

Specs 14 to 19 are the "night sky" redesign of the web app. Its design brief and the rulings that settled
disagreements between those specs are in [`redesign/`](redesign/).

Live runs and live steering of an audit (watching and steering a run while it is still going) are being
designed separately and are not described here.

## Why 2.0

cosmos started as one team's place to share ma-auto-evals runs. Three things changed:

1. **Audience.** Other researchers bring any Inspect logs, not only ma-auto-evals runs. cosmos reads Inspect
   logs in general and treats orbit_audit, Orbit and inspect_swarm as adapters on top.
2. **Hosting.** One server hosts several teams ("projects"), and other organisations self-host the same image.
3. **Agents.** Researchers want their own agents (Claude, Codex, ChatGPT, Gemini, home-made ones) in the loop:
   reading runs through MCP, and answering when someone @-mentions them in a comment thread.

## Decisions

### 2026-10-29 (specs 01 to 10)

| Topic | Decision | Spec |
| --- | --- | --- |
| Who the other researchers are | Anyone with Inspect logs | [03](03-inspect-ingest.md) |
| Hosting | Multi-team as a software feature; other organisations self-host | [01](01-projects.md), [10](10-distribution.md) |
| Agents | Agents are members you @-mention; each person brings their own agent and credentials | [05](05-agents.md) |
| Agent access | One MCP server that works with Claude, ChatGPT, Codex and general agents, not one vendor only | [04](04-mcp-server.md) |
| CI upload | Through the GitHub App, without a stored secret; tokens remain for other setups | [02](02-github-app.md) |
| Feedback | A bug report and feedback button | [07](07-feedback.md) |
| Repository | The repository is public and holds the upload action | [10](10-distribution.md) |
| New projects | Teams request a project; a site admin approves it | [01](01-projects.md), [02](02-github-app.md) |
| GitHub App owner | Each server registers its own App; site admins manage what it links to | [02](02-github-app.md) |

These changed three decisions in [`docs/design.md`](../design.md) (audience, login, privacy); the amendment is
listed at the end of design.md.

### 2026-11-06 (specs 11 to 13)

Informed by Shi, Christ et al., "Towards Human-AI Complementarity for AI Safety" (arXiv 2610.24969), which found
that showing raters the AI's answer made them catch fewer of its mistakes. The wireframes are in
[12-l2-review-ux.md](12-l2-review-ux.md).

| Topic | Decision | Spec |
| --- | --- | --- |
| Reading L2's claims | Read is the default: verdicts, recounts, p and citations side by side, disagreements first | [12](12-l2-review.md) |
| Blind review | Opt-in per study, with a per-user preference; nobody is blind by default; no assignments | [12](12-l2-review.md) |
| Measuring reviewers | q₀, q₁ and time per claim count only blind answers on recountable claims; no adjudicator role | [12](12-l2-review.md) |
| p-values | Hidden only inside blind review, for unanswered claims; shown everywhere else | [11](11-l2-studies.md), [12](12-l2-review.md) |
| Judge audits | Any member creates one; results print "audited n · agree x% · κ y"; no "validated" label; reveal when you stop | [12](12-l2-review.md) |
| Agent proposals | "Not right" next to Confirm for any member; the agent's note stays visible; totals only, no personal warnings | [12](12-l2-review.md) |
| Kit | No new components; only the `--rate-0…4` tokens | [11](11-l2-studies.md) |
| Citations | Read `citations` when a claim has it, else `evidence` | [12](12-l2-review.md) |
| Exporting human labels to ma-auto-evals | Later, with pseudonyms | [12](12-l2-review.md) |

### 2026-11-11 and 2026-11-12 (specs 14 to 19, the redesign)

| Topic | Decision | Spec |
| --- | --- | --- |
| Scope | Redesign every page, keep every feature, fewer controls on each page | 14 to 19 |
| Look | Night sky, dark by default; daylight stays; details and motion with restraint | [19](19-motion-detail.md) |
| Words on screen | cosmos writes no sentences: authored text has a byline, the rest is counts and labels | all |
| Agent traces | Every runner posts step events to cosmos; shown live in the thread; keys stay with the owner | [15](15-threads-agents.md) |
| Formatted text | Comments and agent answers render a safe subset of Markdown (changes the text-only rule) | [15](15-threads-agents.md) |
| Ask | Conversations in the Ask tab are private until moved into a thread | [15](15-threads-agents.md) |
| Uploaded HTML reports | Scripts run by default in a sandboxed frame with no network; a project admin can switch them off | [16](16-reports.md) |
| Run outputs | Write-ups, images and HTML reports are first-class; what cosmos does not recognise still shows | [16](16-reports.md) |
| Human first | Blind review is offered before conclusions; one press shows them and is recorded | [17](17-study-review.md) |

## Writing a new spec

A bigger feature starts as a spec here, discussed in an issue or a draft pull request before the code (see
[`CONTRIBUTING.md`](../../CONTRIBUTING.md)). Give it the next number and these sections: goal, contract,
acceptance, deploy notes, open questions. When it is built, its contract moves into SPEC.md in the same pull
request, and its row above says so. Keep the rules of [`AGENTS.md`](../../AGENTS.md): text rendering (or the
safe Markdown subset), the secret scan on both sides, no tokens in logs or output, a parser that never raises
on unknown shapes, and cosmos independent of `orbit`, `orbit_audit` and `inspect_swarm`.
