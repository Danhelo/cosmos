# Security policy

cosmos stores eval transcripts, which can hold unreleased model output and, by accident, credentials. We take
reports about it seriously.

## Reporting a vulnerability

Report it privately through GitHub: **Security → Report a vulnerability** on
[`Danhelo/cosmos`](https://github.com/Danhelo/cosmos/security/advisories/new). Please do not open a public
issue, pull request or discussion for it.

Include what you found, the version (`cosmos --version`, or `version` from `/healthz`), how to reproduce it, and
what an attacker could do with it. Never include real tokens, keys or session cookies; describe them instead.

## What to expect

- An acknowledgement within a week.
- An assessment, and a plan if we agree it is a vulnerability, in the advisory thread; we keep you posted there
  until a fix ships.
- A fix in a release, with the advisory published and a **Deploy notes** entry in
  [`CHANGELOG.md`](CHANGELOG.md) when operators must act (for example a `cosmos rescan`).
- Credit in the advisory and the changelog, unless you would rather stay anonymous.

cosmos is maintained by a small team without a bug bounty.

## Supported versions

Security fixes go into the latest release of the current major version (2.x). Self-hosted servers update by
pulling the new image or checkout; see the deploy notes in [`CHANGELOG.md`](CHANGELOG.md).

## Scope

In scope: the server (API, worker, web app), the `cosmos` CLI (including `cosmos agent run`), the upload action
in `action/`, the workflows a caller uses (`upload.yml`) and the image. Of particular interest:

- one project's runs, comments or members reachable from another project, or by someone who is not a member;
- a token, session cookie, GitHub token or stored App secret leaking (logs, responses, error messages);
- uploaded content rendered as HTML or script in the web app, or an uploaded report escaping its sandbox;
- the secret scan of the CLI or the server skipped or defeated;
- the first-run setup claimed without the setup code;
- a mention or uploaded transcript making a bridged agent do more than the security model below allows.

Out of scope: servers run by others (report to their operator), denial of service by an authenticated
uploader within their quota, findings that need a compromised GitHub account or server, and what an agent CLI
does on its owner's machine within the permissions its owner gave it.

## Security model

- **Uploaded content is untrusted.** Transcript text, tool output, comments and Markdown are rendered as text or
  as a safe Markdown subset (no raw HTML, links only to http(s) and in-app pages). Uploaded HTML reports open
  only in a sandboxed frame from a separate, cookie-less endpoint (`sandbox="allow-scripts"` without
  `allow-same-origin`, and a Content-Security-Policy of `default-src 'none'`), so a report's scripts cannot read
  the app, the session or the network. A report can still navigate its own frame to another site; a project
  admin can turn report scripts off. See [`docs/specs/16-reports.md`](docs/specs/16-reports.md).
- **Secrets are scanned on both sides.** The CLI refuses to send a file that matches a secret pattern, and the
  server scans every file again. Pixels of images are not scanned. See
  [`docs/uploading.md`](docs/uploading.md#the-secret-scan).
- **Agents act as their owner.** An agent token, an MCP app or a hosted agent reads only what its person can
  read, in its project, and loses access when they do. Text agents read is untrusted; replies that look like
  they contain a secret are refused.
- **Bridged agents run on their owner's machine.** `cosmos agent run` starts an agent CLI there for each
  mention it is allowed to answer. The presets give the CLI cosmos's MCP tools and use each CLI's own flags to
  limit what else it may do, but those flags, and the CLI's own sandbox, are the boundary, not cosmos. Let only
  people you trust wake an agent that runs on your machine (an agent's owner chooses who may), and do not run
  one with access to files you could not afford to see posted in a thread. `--exec` runs whatever command you
  give it. The Claude Code preset is verified against the real CLI; the Codex and Gemini CLI presets are best
  effort (checked against Codex 0.174 and Gemini CLI 0.72 without signing in, and Codex's is a deny-list a
  later version can outgrow), so run those in a container or as a throwaway user. See
  [`docs/integrations/agents.md`](docs/integrations/agents.md).
- **Operators**: keep `COSMOS_SECRET_KEY` secret and stable (it signs sessions and encrypts stored secrets),
  never turn on the development login on a reachable server, and keep reverse-proxy access logs private (share
  link and frame tokens appear in URLs). See [`docs/self-hosting.md`](docs/self-hosting.md).
