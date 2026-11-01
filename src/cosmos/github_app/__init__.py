"""The cosmos GitHub App (docs/specs/02-github-app.md).

- `credentials`: the App's and the OAuth app's secrets, read through one accessor, and the login mode.
- `jwt`: RS256 JSON Web Tokens by hand (`cryptography`): the App's own JWT and the check of CI OIDC tokens.
- `client`: GitHub's REST API as the App: installation tokens (cached) and the calls the App makes.
- `login`: user tokens of the App's login: code exchange, storage and refresh.
- `installations`: installations and repo links kept in step, the repos' CI settings, the per-repo bot user.
- `webhooks`: signature check, delivery dedupe and the `github_event` jobs that handle them.
- `oidc`: uploads from GitHub Actions with an OIDC token, and the short upload token.
- `checks`: the `cosmos` check run and the PR comment of a CI run.
- `issues`: open an issue on a repo as the App (for feedback forwarding).

Tokens, keys and secrets are never logged: messages name what failed and GitHub's status code only.
"""
