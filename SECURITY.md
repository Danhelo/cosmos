# Security policy

cosmos stores eval transcripts, which can hold unreleased model output and, by accident, credentials. We take
reports about it seriously.

## Reporting a vulnerability

Report it privately through GitHub: **Security → Report a vulnerability** on
[`Danhelo/cosmos`](https://github.com/Danhelo/cosmos/security/advisories/new). Please do not open a public
issue, pull request or discussion for it.

Include what you found, the version (`cosmos --version`, or `version` from `/healthz`), how to reproduce it, and
what an attacker could do with it. Never include real tokens, keys or session cookies; describe them instead.

You can expect an acknowledgement within a week, and we will keep you posted in the advisory until a fix ships.
We credit reporters in the advisory and the changelog unless you would rather stay anonymous.

## Supported versions

Fixes go into the latest release (the current `v2` line). Self-hosted servers update by pulling the new image or
checkout; see the deploy notes in [`CHANGELOG.md`](CHANGELOG.md).

## Scope

In scope: the server (API, worker, web app), the `cosmos` CLI, the upload action in `action/`, the workflows a
caller uses (`upload.yml`) and the image. Of particular interest:

- one project's runs, comments or members reachable from another project, or by someone who is not a member;
- a token, session cookie, GitHub token or stored App secret leaking (logs, responses, error messages);
- uploaded content rendered as HTML or script in the web app;
- the secret scan of the CLI or the server skipped or defeated;
- the first-run setup claimed without the setup code.

Out of scope: servers run by others (report to their operator), denial of service by an authenticated
uploader within their quota, and findings that need a compromised GitHub account or server.
