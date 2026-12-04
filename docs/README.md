# cosmos documentation

Start with the [README](../README.md) for what cosmos is and a local quick start. The documents below are
grouped by who they are for.

## Using cosmos

For people who upload runs and read them.

| Document | What it covers |
| --- | --- |
| [Uploading runs](uploading.md) | What `cosmos upload` sends, file types and limits, the secret scan, re-uploads, the manifest, the run-folder contract for frameworks |
| [Inspect compatibility](compatibility.md) | Which Inspect versions' logs parse, and what happens with a newer one |
| [Glossary](glossary.md) | Every term cosmos shows: run, sample, branch, intervention, health, study, claim, recount, blind review... |
| [Known limitations](known-limitations.md) | What cosmos does not do yet, or does with caveats |
| [Live runs](live-runs.md) | Watch an eval while it runs: the Inspect plugin (`COSMOS_STREAM=1`), `cosmos live open` and `end` for runners, what is sent and what never is (off unless the server sets `COSMOS_LIVE_RUNS`) |
| [Steering keys](steering-keys.md) | Which passkeys your machine trusts for signed requests: `cosmos keys` (steering itself is not built yet) |

Once signed in to a server, **Getting started** in the account menu (`/guide`) walks through the web app.

## Running a server

For operators.

| Document | What it covers |
| --- | --- |
| [Self-hosting](self-hosting.md) | What you need, who can sign in, four ways to deploy, the first-run setup, bringing your team in, the GitHub App, projects and access, configuration, storage, backups, upgrades, troubleshooting |
| [`deploy/.env.example`](../deploy/.env.example) | Every configuration variable, with its default and meaning |
| [CI uploads](ci-upload.md) | Uploading from GitHub Actions (the action, the reusable workflow, OIDC without a stored secret) or any CI |
| [Security policy](../SECURITY.md) | Reporting a vulnerability, and the security model |

## Building on cosmos

For integrators.

| Document | What it covers |
| --- | --- |
| [HTTP API and tokens](integrations/api.md) | Tokens, authentication, the OpenAPI schema, `/llms.txt`, conventions, a worked example |
| [MCP server](integrations/mcp.md) | Connecting Claude, ChatGPT, Codex, Cursor, VS Code, Gemini CLI and other clients; the tools |
| [Agents in threads](integrations/agents.md) | `cosmos agent run`, hosted and external agents, the `--exec` contract, webhooks, who can wake an agent |

## Working on cosmos

For contributors and maintainers.

| Document | What it covers |
| --- | --- |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Prerequisites, the checks, fixtures, how changes are proposed |
| [Releasing](releasing.md) | The maintainer's steps to cut a release |
| [AGENTS.md](../AGENTS.md) | The repository's layout, commands and rules, written for coding agents and useful to everyone |
| [Build contract](SPEC.md) | The contract the code is built against: configuration, database, HTTP API, CLI, routes (a base plus amendments; later sections win) |
| [Design decisions](design.md) | The agreed design and why things are the way they are |
| [Feature specs](specs/README.md) | One spec per feature of 2.0, with its status and the decisions behind it |
| [UI guide](ui.md) | The web app's tokens, component kit and style checks |
| [Verification](verification.md) | How cosmos is checked, the manual checks against a real server, and the known gaps |
| [Changelog](../CHANGELOG.md) | Releases, with deploy notes |
