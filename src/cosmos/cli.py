"""`cosmos` command line: upload runs to a cosmos server, and run/administer the server itself.

`upload`, `import-drive`, `login`, `doctor` and `agent run` are plain HTTP clients and never import server
modules, so they work from the plain `cosmos-evals` install (httpx, typer and the scanner). The server
commands import the server lazily and need `cosmos-evals[server]`; without it they say so instead of failing
on an import.
"""

from __future__ import annotations

import functools
import hashlib
import importlib.metadata
import importlib.util
import json
import os
import platform
import re
import subprocess
import sys
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, NoReturn
from urllib.parse import urlencode, urlsplit, urlunsplit

import httpx
import typer

from cosmos import __version__, filetypes, signing, trust
from cosmos.images import ImageError, validate
from cosmos.logfiles import eval_spec, is_log, log_head, solvers
from cosmos.scan import (
    LIVE_SLUG,
    MetadataTooLarge,
    live_slug_problem,
    scan_file,
    scan_text,
    secret_like_name,
)

app = typer.Typer(
    name="cosmos",
    help="Share and browse Inspect eval runs.",
    no_args_is_help=True,
    add_completion=False,
    pretty_exceptions_enable=False,
)

ALLOWED_SUFFIXES = filetypes.UPLOAD_SUFFIXES
LOG_SUFFIXES = (".eval", ".json")
MANIFEST_SCHEMA = "cosmos.manifest/2"
"""What the CLI writes when it builds a manifest; `cosmos.manifest/1` (ma-auto-evals) stays valid."""
SKIPPED_DIRS = frozenset({".git", "__pycache__", "node_modules", ".venv"})
SECRET_NAME = "(a file whose name matches a secret pattern)"
"""What the list of skipped files shows instead of a path that matches a pattern: the path would show the
secret."""
CHUNK = 1024 * 1024
TIMEOUT = httpx.Timeout(30.0, read=300.0, write=300.0)
OIDC_REQUEST_URL = "ACTIONS_ID_TOKEN_REQUEST_URL"
OIDC_REQUEST_TOKEN = "ACTIONS_ID_TOKEN_REQUEST_TOKEN"
"""Set by GitHub Actions in a job with `permissions: id-token: write`."""


SERVER_MODULES = (
    "fastapi",
    "uvicorn",
    "sqlalchemy",
    "psycopg",
    "alembic",
    "pydantic_settings",
    "inspect_ai",
    "mcp",
    "jsonschema",
)
"""What the server commands import; the `server` extra installs them."""
SERVER_PANEL = "Server commands (need the server extra)"
UPGRADE_HINT = "uv tool upgrade cosmos-evals, or pip install -U cosmos-evals"
"""How to upgrade a CLI installed from PyPI; `upgrade_hint` says it for the other kinds of install."""


class CliError(Exception):
    """A user-facing failure: printed as `error: <message>` and exits 1."""


def _fail(message: str) -> NoReturn:
    raise CliError(message)


def _echo_err(message: str) -> None:
    typer.echo(message, err=True)


# --- versions -------------------------------------------------------------------------------


def release(version: str) -> tuple[int, ...] | None:
    """The release numbers of a version (`2.1.0rc1` -> (2, 1, 0)); pre-release and dev parts are ignored,
    so a development build counts as the release it leads to."""
    match = re.match(r"v?(\d+(?:\.\d+)*)", version.strip())
    return tuple(int(part) for part in match.group(1).split(".")) if match else None


def older_than(version: str, minimum: str) -> bool:
    """Whether `version` is an older release than `minimum` (unparseable versions never are)."""
    mine, oldest = release(version), release(minimum)
    if mine is None or oldest is None:
        return False
    width = max(len(mine), len(oldest))
    return mine + (0,) * (width - len(mine)) < oldest + (0,) * (width - len(oldest))


def upgrade_hint() -> str:
    """How to upgrade this CLI. One installed from git is reinstalled from that repository (its default branch:
    a pinned ref would give the same version again), and one installed from a checkout is updated there;
    anything else, or an install whose record cannot be read, gets UPGRADE_HINT."""
    try:
        record = importlib.metadata.distribution("cosmos-evals").read_text("direct_url.json")
        direct = json.loads(record) if record else {}
    except (importlib.metadata.PackageNotFoundError, ValueError):
        return UPGRADE_HINT
    if not isinstance(direct, dict) or not isinstance(url := direct.get("url"), str):
        return UPGRADE_HINT
    vcs = direct.get("vcs_info")
    if isinstance(vcs, dict) and isinstance(kind := vcs.get("vcs"), str):
        source = f"cosmos-evals @ {kind}+{url}"
        return f'uv tool install --force "{source}", or pip install -U "{source}"'
    dir_info = direct.get("dir_info")
    if isinstance(dir_info, dict) and dir_info.get("editable"):
        return f"update the checkout it runs from ({url})"
    return UPGRADE_HINT


@functools.cache
def _warn_outdated(minimum: str) -> None:
    """Once per process: this CLI is older than the server supports."""
    if older_than(__version__, minimum):
        _echo_err(
            f"warning: this cosmos CLI ({__version__}) is older than the server supports ({minimum} or "
            f"newer); upgrade it: {upgrade_hint()}"
        )


def _print_version(value: bool) -> None:
    if value:
        typer.echo(f"cosmos {__version__}")
        raise typer.Exit()


@app.callback()
def main(
    version: Annotated[
        bool,
        typer.Option("--version", callback=_print_version, is_eager=True, help="Print the version and exit."),
    ] = False,
) -> None:
    """Share and browse Inspect eval runs: upload them with `cosmos upload`, or run the server."""


# --- config ---------------------------------------------------------------------------------


def config_path() -> Path:
    if env := os.environ.get("COSMOS_CONFIG"):
        return Path(env).expanduser()
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "cosmos" / "config.json"


def load_config() -> dict[str, str]:
    path = config_path()
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as exc:
        _fail(f"cannot read {path}: {exc}")
    return {k: str(v) for k, v in data.items() if isinstance(v, str)} if isinstance(data, dict) else {}


def save_config(data: dict[str, str]) -> Path:
    """Write the config atomically with mode 0600 (the directory gets 0700)."""
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    return path


def resolve_url(url: str | None) -> str:
    url = url or os.environ.get("COSMOS_URL") or load_config().get("url")
    if not url:
        _fail("no server URL: pass --url, set COSMOS_URL or run `cosmos login --url URL`")
    return url.rstrip("/")


def configured_token(token: str | None) -> str | None:
    return token or os.environ.get("COSMOS_TOKEN") or load_config().get("token") or None


def resolve_server(url: str | None, token: str | None) -> tuple[str, str]:
    server, token = resolve_url(url), configured_token(token)
    if not token:
        _fail("no API token: pass --token, set COSMOS_TOKEN or run `cosmos login`")
    return server, token


# --- GitHub Actions OIDC ----------------------------------------------------------------------


def use_github_oidc(github_oidc: bool | None, token: str | None) -> bool:
    """--github-oidc / --no-github-oidc, else automatic: inside a GitHub Actions job that may request an
    OIDC token (`permissions: id-token: write`) when no cosmos token is configured."""
    if github_oidc is not None:
        return github_oidc
    return bool(os.environ.get(OIDC_REQUEST_URL)) and configured_token(token) is None


def fork_pull_request() -> bool:
    """Whether this GitHub Actions run is for a pull request from a fork, which gets no OIDC token."""
    path = os.environ.get("GITHUB_EVENT_PATH")
    if not os.environ.get("GITHUB_ACTIONS") or not path:
        return False
    if not os.environ.get("GITHUB_EVENT_NAME", "").startswith("pull_request"):
        return False
    try:
        event = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    pull = event.get("pull_request") if isinstance(event, dict) else None
    head = pull.get("head") if isinstance(pull, dict) else None
    repo = head.get("repo") if isinstance(head, dict) else None
    name = repo.get("full_name") if isinstance(repo, dict) else None
    return isinstance(name, str) and name != os.environ.get("GITHUB_REPOSITORY")


def skip_fork(github_oidc: bool | None, token: str | None) -> bool:
    """A fork's pull request job would upload with GitHub OIDC (`--github-oidc`, or no cosmos token
    configured) but gets no token: the upload is skipped, not failed, as the token-based workflow does."""
    if github_oidc is False or (github_oidc is None and configured_token(token) is not None):
        return False
    return not os.environ.get(OIDC_REQUEST_URL) and fork_pull_request()


def github_oidc_token(audience: str) -> str:
    """An OIDC token for `audience` from GitHub Actions; the server checks it and finds the project that
    links this repository. Never printed."""
    request_url, request_token = os.environ.get(OIDC_REQUEST_URL), os.environ.get(OIDC_REQUEST_TOKEN)
    if not request_url or not request_token:
        _fail(
            "--github-oidc needs a GitHub Actions job with `permissions: id-token: write` "
            f"({OIDC_REQUEST_URL} is not set)"
        )
    separator = "&" if "?" in request_url else "?"
    try:
        response = httpx.get(
            f"{request_url}{separator}{urlencode({'audience': audience})}",
            headers={"Authorization": f"bearer {request_token}", "Accept": "application/json"},
            timeout=TIMEOUT,
        )
    except httpx.HTTPError as exc:
        _fail(f"cannot get a GitHub OIDC token: {exc.__class__.__name__}")
    if not response.is_success:
        _fail(f"GitHub refused an OIDC token: HTTP {response.status_code}")
    try:
        value = response.json().get("value")
    except (ValueError, AttributeError):
        value = None
    if not isinstance(value, str) or not value:
        _fail("GitHub returned no OIDC token")
    return value


def resolve_project(
    project: str | None, manifest: dict[str, Any], config: dict[str, Any] | None = None
) -> str | None:
    """The project to upload to: --project, else COSMOS_PROJECT, else manifest.json's `project`, else the
    config's (`cosmos login --project`; `config`: the file as already read). None lets the server pick (the
    token's or the only one)."""
    for value in (
        project,
        os.environ.get("COSMOS_PROJECT"),
        manifest.get("project"),
        (load_config() if config is None else config).get("project"),
    ):
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


# --- collecting and checking files ----------------------------------------------------------


@dataclass(frozen=True)
class LocalFile:
    path: str  # POSIX path relative to the run dir
    abspath: Path
    size: int
    sha256: str


@dataclass
class Collected:
    files: list[LocalFile] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    left_out: list[str] = field(default_factory=list)
    """One line per image or Markdown file left out (invalid, too large, past a per-run limit)."""

    @property
    def total_bytes(self) -> int:
        return sum(f.size for f in self.files)


def scan_for_secrets(path: Path) -> str | None:
    """Where and which secret pattern the file contains (`.eval` members decompressed), or None.

    Never returns the matched text.
    """
    hit = scan_file(path)
    return hit.describe() if hit else None


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def _walk(root: Path) -> Iterator[Path]:
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIPPED_DIRS)
        for name in sorted(filenames):
            yield Path(dirpath) / name


def collect_files(run_dir: Path) -> Collected:
    """Pick uploadable files, refuse secret-looking names and scan text files for provider keys.

    ``run_dir`` may be a single log (``.eval`` or ``.json``): it is uploaded under its own name.
    Raises CliError naming the file and the pattern; the secret itself is never included. A path that holds
    a secret is refused naming the pattern only, and listed as `SECRET_NAME` when it is only skipped.
    """
    result = Collected()
    single = run_dir.is_file()
    base = run_dir.parent if single else run_dir
    for abspath in [run_dir] if single else _walk(run_dir):
        rel = abspath.relative_to(base).as_posix()
        label = scan_text(os.fsencode(rel))
        shown = rel if label is None else SECRET_NAME
        if abspath.is_symlink() or not abspath.is_file():
            result.skipped.append(shown)
            continue
        suffix = abspath.suffix.lower()
        if label is not None and suffix in ALLOWED_SUFFIXES:
            _fail(f"a file's name matches secret pattern {label}; refusing to upload")
        if secret_like_name(abspath.name):
            if suffix in ALLOWED_SUFFIXES:
                _fail(f"{rel}: file name looks like a secret (.env*, *.pem, a key file); refusing to upload")
            result.skipped.append(shown)
            continue
        if suffix not in ALLOWED_SUFFIXES:
            result.skipped.append(shown)
            continue
        try:
            found = scan_for_secrets(abspath)
        except MetadataTooLarge as exc:
            _fail(f"{rel}: its {exc}; refusing to upload")
        if found is not None:
            _fail(f"{rel}: contains something matching secret {found}; refusing to upload")
        size = abspath.stat().st_size
        if (reason := _leave_out(rel, abspath, size)) is not None:
            result.left_out.append(f"{rel}: {reason}; left out")
            continue
        result.files.append(LocalFile(rel, abspath, size, sha256_file(abspath)))
    _keep_within(result, filetypes.is_image, filetypes.MAX_IMAGES, "images")
    _keep_within(result, filetypes.is_markdown, filetypes.MAX_MARKDOWN, "Markdown files")
    return result


def _leave_out(rel: str, abspath: Path, size: int) -> str | None:
    """Why an image or Markdown file is left out of the upload (over its size limit, or an image that
    `cosmos.images` refuses), or None. The server would refuse it; the rest of the run still uploads."""
    if filetypes.is_image(rel):
        if size > filetypes.MAX_IMAGE_BYTES:
            return f"an image over {filetypes.MAX_IMAGE_BYTES // filetypes.MB} MB"
        try:
            validate(abspath.read_bytes(), filetypes.suffix(rel))
        except ImageError as exc:
            return str(exc)
    elif filetypes.is_markdown(rel) and size > filetypes.MAX_MARKDOWN_BYTES:
        return f"a Markdown file over {filetypes.MAX_MARKDOWN_BYTES // filetypes.MB} MB"
    return None


def _keep_within(result: Collected, matches: Callable[[str], bool], limit: int, what: str) -> None:
    """Leave out the files `matches` picks past the first `limit` of them, by path."""
    picked = sorted(f.path for f in result.files if matches(f.path))[limit:]
    if picked:
        dropped = set(picked)
        result.files = [f for f in result.files if f.path not in dropped]
        result.left_out.append(f"left out {len(picked)} {what} past {limit} per run")


def server_suffixes(client: httpx.Client) -> tuple[str, ...]:
    """The suffixes the server takes (`/healthz` `uploads`); a server that does not say takes the old three."""
    health = _check(client.get("/healthz"), "reading the server's /healthz").json()
    uploads = health.get("uploads") if isinstance(health, dict) else None
    if not isinstance(uploads, list):
        return filetypes.OLDER_SERVER_SUFFIXES
    return tuple(str(item).lower() for item in uploads)


def drop_untaken(client: httpx.Client, files: list[LocalFile]) -> list[LocalFile]:
    """`files` without those whose suffix the server does not take, with a line saying so. `/healthz` is read
    only when there is a file a server older than images and Markdown would not take."""
    if all(filetypes.suffix(f.path) in filetypes.OLDER_SERVER_SUFFIXES for f in files):
        return files
    taken = server_suffixes(client)
    untaken = [f for f in files if filetypes.suffix(f.path) not in taken]
    if untaken:
        suffixes = ", ".join(sorted({filetypes.suffix(f.path) for f in untaken}))
        _echo_err(
            f"skipped {len(untaken)} files this server does not take ({suffixes}); a newer cosmos server shows them"
        )
    return [f for f in files if filetypes.suffix(f.path) in taken]


# --- manifest -------------------------------------------------------------------------------


def _git(args: list[str], cwd: Path) -> str | None:
    try:
        out = subprocess.run(
            ["git", *args], cwd=cwd, capture_output=True, text=True, timeout=15, check=True
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return out or None


def git_info(cwd: Path) -> dict[str, Any]:
    """sha/branch/message/dirty of the git checkout at `cwd`; {} when it isn't one."""
    sha = _git(["rev-parse", "HEAD"], cwd)
    if sha is None:
        return {}
    info: dict[str, Any] = {"sha": sha}
    branch = _git(["rev-parse", "--abbrev-ref", "HEAD"], cwd)
    if branch and branch != "HEAD":
        info["branch"] = branch
    if message := _git(["log", "-1", "--format=%s"], cwd):
        info["message"] = message
    status = _git(["status", "--porcelain", "--untracked-files=no"], cwd)
    info["dirty"] = bool(status)
    return info


def github_env_info() -> dict[str, Any]:
    """PR number and head branch from GitHub Actions' environment, when present."""
    info: dict[str, Any] = {}
    if match := re.fullmatch(r"refs/pull/(\d+)/(?:merge|head)", os.environ.get("GITHUB_REF", "")):
        info["pr"] = int(match.group(1))
    if head := os.environ.get("GITHUB_HEAD_REF"):
        info["branch"] = head
    return info


def read_manifest(run_dir: Path) -> dict[str, Any] | None:
    path = run_dir / "manifest.json"
    if not run_dir.is_dir() or not path.is_file():
        return None
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError) as exc:
        _fail(f"manifest.json is not valid JSON: {exc}")
    if not isinstance(data, dict):
        _fail("manifest.json must contain a JSON object")
    return data


def _same_commit(a: str, b: str) -> bool:
    """Whether two (possibly abbreviated) SHAs name the same commit."""
    a, b = a.strip().lower(), b.strip().lower()
    return bool(a and b) and (a.startswith(b) or b.startswith(a))


def _without_userinfo(url: str) -> str:
    """A remote URL without any user or token in it (``https://user:token@host/...``)."""
    parts = urlsplit(url)
    if not parts.netloc or "@" not in parts.netloc:
        return url
    return urlunsplit(parts._replace(netloc=parts.netloc.rsplit("@", 1)[1]))


def log_revision(logs: list[Path]) -> dict[str, str] | None:
    """``{sha, origin?}`` from the logs' ``eval.revision`` when every log names the same git commit."""
    commits: set[str] = set()
    origins: set[str] = set()
    for log in logs:
        revision = (eval_spec(log) or {}).get("revision")
        commit = revision.get("commit") if isinstance(revision, dict) else None
        if not isinstance(commit, str) or not commit.strip():
            return None
        commits.add(commit.strip())
        if isinstance(origin := revision.get("origin"), str) and origin:
            origins.add(_without_userinfo(origin))
    if not commits or any(not _same_commit(a, b) for a in commits for b in commits):
        return None
    found = {"sha": max(commits, key=len)}
    if len(origins) == 1:
        found["origin"] = origins.pop()
    return found


def log_frameworks(logs: list[Path]) -> list[dict[str, str]]:
    """``[{name, version?}]``: the packages Inspect recorded in the logs (``eval.packages``: Inspect and the
    task's package), and the package of any solver they ran from another one (``inspect_swarm/swarm``),
    which has no ``version`` unless Inspect recorded that package too."""
    versions: dict[str, set[str]] = {}
    for log in logs:
        head = log_head(log) or {}
        packages = head["eval"].get("packages") if head else None
        for package, version in (packages if isinstance(packages, dict) else {}).items():
            versions.setdefault(str(package), set()).add(str(version))
        for solver in solvers(head):
            if "/" in solver:
                versions.setdefault(solver.split("/", 1)[0], set())
    return [
        {"name": package, "version": version} if version is not None else {"name": package}
        for package in sorted(versions)
        for version in sorted(versions[package]) or [None]
    ]


def build_manifest(
    run_dir: Path,
    *,
    pr: int | None,
    sha: str | None,
    branch: str | None,
    name: str | None,
    use_git: bool = True,
    source: str = "cli",
    logs: list[Path] | None = None,
) -> dict[str, Any]:
    """manifest.json if present, else (and to fill gaps) the logs' git revision, then git in the cwd;
    explicit options always win.

    ``logs``: the Inspect logs being uploaded. When they all name one commit (``eval.revision``) and
    nothing else gives a sha, it becomes the run's ``sha`` and ``origin``; their packages become
    ``framework`` when the manifest names none.
    """
    manifest = read_manifest(run_dir) or {}
    if not manifest:
        manifest["schema"] = MANIFEST_SCHEMA
    if logs and not (sha or manifest.get("sha")) and (revision := log_revision(logs)):
        manifest.update(revision)
    if logs and not manifest.get("framework") and (frameworks := log_frameworks(logs)):
        manifest["framework"] = frameworks
    fallback: dict[str, Any] = {}
    if use_git and not (manifest.get("sha") and manifest.get("branch")):
        fallback = git_info(Path.cwd())
        wanted = sha or manifest.get("sha")
        if fallback and wanted and not _same_commit(str(wanted), fallback["sha"]):
            # The checkout is at another commit: its branch, message and dirty flag describe the wrong
            # one. In CI the PR and head branch still come from GitHub's environment.
            fallback = {}
        if fallback or wanted:
            fallback = {**fallback, **github_env_info()}
    for key, value in fallback.items():
        if manifest.get(key) in (None, ""):
            manifest[key] = value
    for key, value in (("pr", pr), ("sha", sha), ("branch", branch), ("name", name)):
        if value is not None:
            manifest[key] = value
    manifest.setdefault("uploaded_with", source)
    return manifest


# --- HTTP -----------------------------------------------------------------------------------


def _detail(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return response.text.strip()[:500] or response.reason_phrase
    if isinstance(body, dict) and "detail" in body:
        detail = body["detail"]
        return detail if isinstance(detail, str) else json.dumps(detail)
    return str(body)[:500]


def _check(response: httpx.Response, action: str, then: str = "") -> httpx.Response:
    if minimum := response.headers.get("x-cosmos-min-cli"):
        _warn_outdated(minimum)
    if response.is_success:
        return response
    hint = {401: " (is your token valid? run `cosmos login`)", 403: " (your token lacks permission)"}
    _fail(
        f"{action} failed: HTTP {response.status_code}: {_detail(response)}"
        f"{hint.get(response.status_code, '')}{then}"
    )


def _client(url: str, token: str) -> httpx.Client:
    return httpx.Client(
        base_url=url,
        headers={"Authorization": f"Bearer {token}", "User-Agent": f"cosmos-cli/{__version__}"},
        timeout=TIMEOUT,
        follow_redirects=False,
    )


def _stream(path: Path, bar: Any) -> Iterator[bytes]:
    with path.open("rb") as fh:
        while chunk := fh.read(CHUNK):
            bar.update(len(chunk))
            yield chunk


def upload_files(client: httpx.Client, manifest: dict[str, Any], files: list[LocalFile]) -> dict[str, Any]:
    response = _check(
        client.post(
            "/api/uploads",
            json={
                "manifest": manifest,
                "files": [{"path": f.path, "sha256": f.sha256, "size": f.size} for f in files],
            },
        ),
        "creating the upload",
    )
    created = response.json()
    slug = created["run_slug"]
    if upload_token := created.get("upload_token"):  # an OIDC upload continues with this token
        client.headers["Authorization"] = f"Bearer {upload_token}"
    by_hash = {f.sha256: f for f in files}
    missing = [by_hash[h] for h in created.get("missing", []) if h in by_hash]
    unknown = [h for h in created.get("missing", []) if h not in by_hash]
    if unknown:
        _fail(f"server asked for {len(unknown)} blob(s) this upload does not contain")

    total = sum(f.size for f in missing)
    resumed = " (resuming its unfinished upload)" if created.get("resumed") else ""
    _echo_err(f"run {slug}{resumed}: {len(missing)} of {len(by_hash)} blob(s) to send ({_human(total)})")
    if same := created.get("same_as"):
        _echo_err(
            f"note: run {same.get('slug')} already has exactly these files ({same.get('url')}); "
            "uploading them again makes another run"
        )
    # The run exists from here on: a failure leaves it unfinished, and the same command resumes it.
    then = f"; run {slug} is kept: run the same command again to resume it"
    try:
        if missing:
            with typer.progressbar(length=total, label="uploading", file=sys.stderr) as bar:
                for item in missing:
                    _check(
                        client.put(
                            f"/api/uploads/{slug}/blobs/{item.sha256}",
                            content=_stream(item.abspath, bar),
                            headers={
                                "Content-Type": "application/octet-stream",
                                "Content-Length": str(item.size),
                            },
                        ),
                        f"uploading {item.path}",
                        then,
                    )
        return _check(client.post(f"/api/uploads/{slug}/finish"), "finishing the upload", then).json()
    except httpx.HTTPError as exc:
        _fail(f"the upload was interrupted: {exc.__class__.__name__}: {exc}{then}")


def comment_on_pr(pr: int, run_url: str) -> None:
    """Comment the run URL on the PR via the GitHub API (GITHUB_TOKEN + GITHUB_REPOSITORY)."""
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not token or not repo:
        _echo_err("warning: --comment-pr needs GITHUB_TOKEN and GITHUB_REPOSITORY; not commenting")
        return
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    try:
        response = httpx.post(
            f"{api}/repos/{repo}/issues/{pr}/comments",
            json={"body": f"cosmos run uploaded: {run_url}"},
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"},
            timeout=TIMEOUT,
        )
    except httpx.HTTPError as exc:
        _echo_err(f"warning: could not comment on PR #{pr}: {exc}")
        return
    if not response.is_success:
        _echo_err(f"warning: could not comment on PR #{pr}: HTTP {response.status_code}")


def _human(n: int) -> str:
    size = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{n} B"


def do_upload(
    run_dir: Path,
    *,
    pr: int | None,
    sha: str | None,
    branch: str | None,
    name: str | None,
    url: str | None,
    token: str | None,
    dry_run: bool,
    comment_pr: bool,
    use_git: bool = True,
    source: str = "cli",
    project: str | None = None,
    github_oidc: bool | None = None,
    live_run: str | None = None,
) -> None:
    if run_dir.is_file():
        if run_dir.suffix.lower() not in LOG_SUFFIXES or eval_spec(run_dir) is None:
            _fail(f"{run_dir} is not an Inspect log (.eval or .json)")
    elif not run_dir.is_dir():
        _fail(f"{run_dir} is not a directory or an Inspect log")
    run_dir = run_dir.resolve()
    collected = collect_files(run_dir)
    if not collected.files:
        _fail(f"no {', '.join(ALLOWED_SUFFIXES)} files found under {run_dir}")
    logs = [f.abspath for f in collected.files if is_log(f.abspath)]
    if not logs:
        _echo_err(
            f"warning: no Inspect logs (.eval, or .json that starts like an Inspect log) under {run_dir}: "
            "the run will have no samples"
        )
    manifest = build_manifest(
        run_dir, pr=pr, sha=sha, branch=branch, name=name, use_git=use_git, source=source, logs=logs
    )
    if (chosen := resolve_project(project, manifest)) is not None:
        manifest["project"] = chosen
    adopt_live_run(manifest, live_run)
    if label := scan_text(json.dumps(manifest, default=str)):
        _fail(f"the manifest contains something matching secret pattern {label}; refusing to upload")
    if not manifest.get("sha"):
        _echo_err("warning: no commit sha (no manifest.json sha, no git checkout, no --sha)")

    for line in collected.left_out:
        _echo_err(line)
    if dry_run:
        _say_counts(collected.files, collected)
        typer.echo(json.dumps({"manifest": manifest}, indent=2, default=str))
        for f in collected.files:
            image = "  image" if filetypes.is_image(f.path) else ""
            typer.echo(f"  {f.sha256[:12]}  {f.size:>10}{image}  {f.path}")
        for rel in collected.skipped:
            typer.echo(f"  skipped     {rel}")
        _echo_err("dry run: nothing uploaded")
        return

    if skip_fork(github_oidc, token):
        _echo_err("notice: pull requests from forks get no GitHub OIDC token; not uploading")
        return
    if use_github_oidc(github_oidc, token):
        server = resolve_url(url)
        api_token = github_oidc_token(os.environ.get("COSMOS_OIDC_AUDIENCE") or server)
        _echo_err("authenticating with the GitHub Actions OIDC token")
    else:
        server, api_token = resolve_server(url, token)
    try:
        with _client(server, api_token) as client:
            files = drop_untaken(client, collected.files)
            if not files:
                _fail("this server takes none of the files found")
            _say_counts(files, collected)
            finished = upload_files(client, manifest, files)
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {server}: {exc.__class__.__name__}: {exc}")
    run_url = finished.get("url") or f"{server}/runs/{finished['run_slug']}"
    _echo_err(f"run {finished['run_slug']} is {finished.get('status', 'queued')}")
    typer.echo(run_url)
    if comment_pr:
        if manifest.get("pr") in (None, ""):
            _echo_err("warning: --comment-pr without a PR number; not commenting")
        else:
            comment_on_pr(int(manifest["pr"]), run_url)


def _say_counts(files: list[LocalFile], collected: Collected) -> None:
    _echo_err(f"{len(files)} file(s), {_human(sum(f.size for f in files))}; skipped {len(collected.skipped)}")
    if images := sum(filetypes.is_image(f.path) for f in files):
        _echo_err(f"{images} images: their pixels are not scanned for secrets")


def _run(fn: Any, *args: Any, **kwargs: Any) -> None:
    try:
        fn(*args, **kwargs)
    except CliError as exc:
        _echo_err(f"error: {exc}")
        raise typer.Exit(1) from None


# --- client commands ------------------------------------------------------------------------

UrlOpt = Annotated[str | None, typer.Option("--url", help="Server URL (default: COSMOS_URL or config).")]
TokenOpt = Annotated[
    str | None,
    typer.Option("--token", help="API token (default: COSMOS_TOKEN or config).", show_default=False),
]
ProjectOpt = Annotated[
    str | None,
    typer.Option(
        "--project",
        help="Project slug (default: COSMOS_PROJECT, manifest.json, config, or the token's project).",
    ),
]


@app.command()
def upload(
    run_dir: Annotated[
        Path,
        typer.Argument(
            help="Run folder (any folder of Inspect logs, eval sets included) or one .eval/.json log."
        ),
    ],
    pr: Annotated[int | None, typer.Option("--pr", help="Pull request number.")] = None,
    sha: Annotated[str | None, typer.Option("--sha", help="Commit sha (default: manifest or git).")] = None,
    branch: Annotated[str | None, typer.Option("--branch", help="Branch (default: manifest or git).")] = None,
    name: Annotated[str | None, typer.Option("--name", help="Display name of the run.")] = None,
    url: UrlOpt = None,
    token: TokenOpt = None,
    project: ProjectOpt = None,
    dry_run: Annotated[bool, typer.Option("--dry-run", help="Check and list files; upload nothing.")] = False,
    comment_pr: Annotated[
        bool, typer.Option("--comment-pr", help="Comment the run URL on the PR (GITHUB_TOKEN).")
    ] = False,
    github_oidc: Annotated[
        bool | None,
        typer.Option(
            "--github-oidc/--no-github-oidc",
            help="In GitHub Actions, authenticate with the job's OIDC token (needs `id-token: write` and the "
            "server's GitHub App). Default: on when ACTIONS_ID_TOKEN_REQUEST_URL is set and no token is.",
            show_default=False,
        ),
    ] = None,
    live_run: Annotated[
        str | None,
        typer.Option(
            "--live-run",
            help="Continue this live run (default: manifest.json's live_run, else COSMOS_LIVE_RUN).",
            show_default=False,
        ),
    ] = None,
) -> None:
    """Upload a run folder or a single Inspect log and print its URL."""
    _run(
        do_upload,
        run_dir,
        pr=pr,
        sha=sha,
        branch=branch,
        name=name,
        url=url,
        token=token,
        dry_run=dry_run,
        comment_pr=comment_pr,
        project=project,
        github_oidc=github_oidc,
        live_run=live_run,
    )


@app.command("import-drive")
def import_drive(
    directory: Annotated[
        Path, typer.Argument(help="Run folder copied from shared storage: <scenario>/... + results-*.json.")
    ],
    pr: Annotated[int, typer.Option("--pr", help="Pull request number.")],
    sha: Annotated[str, typer.Option("--sha", help="Commit sha the run was made from.")],
    branch: Annotated[str | None, typer.Option("--branch", help="Branch the run was made from.")] = None,
    name: Annotated[
        str | None, typer.Option("--name", help="Display name of the run (default: drive: <folder>).")
    ] = None,
    url: UrlOpt = None,
    token: TokenOpt = None,
    project: ProjectOpt = None,
    dry_run: Annotated[bool, typer.Option("--dry-run", help="Check and list files; upload nothing.")] = False,
) -> None:
    """Upload a run folder copied from shared storage (no git checkout or manifest needed)."""
    _run(
        do_upload,
        directory,
        pr=pr,
        sha=sha,
        branch=branch,
        name=name or f"drive: {directory.name}",
        url=url,
        token=token,
        dry_run=dry_run,
        comment_pr=False,
        use_git=False,
        source="import-drive",
        project=project,
    )


def do_login(url: str, token: str | None, project: str | None = None) -> None:
    url = url.rstrip("/")
    if not re.match(r"https?://", url):
        _fail("--url must start with http:// or https://")
    token = (
        token
        or os.environ.get("COSMOS_TOKEN")
        or typer.prompt(f"API token (create one at {url}/settings/tokens)", hide_input=True)
    )
    token = token.strip()
    if not token:
        _fail("empty token")
    try:
        with _client(url, token) as client:
            response = client.get("/api/me")
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {url}: {exc.__class__.__name__}: {exc}")
    if minimum := response.headers.get("x-cosmos-min-cli"):
        _warn_outdated(minimum)
    if response.status_code == 401:
        _fail("the server rejected this token (HTTP 401)")
    if response.status_code == 403:
        who = "an upload-only token"
    else:
        _check(response, "checking the token")
        me = response.json()
        who = me.get("login", "?")
        visible = [p.get("slug") for p in me.get("projects") or [] if isinstance(p, dict)]
        if project and isinstance(me.get("projects"), list) and project not in visible:
            _fail(f"{who} cannot open project {project} (projects: {', '.join(visible) or 'none'})")
    config = {"url": url, "token": token}
    if project:
        config["project"] = project
    path = save_config(config)
    where = f" (project {project})" if project else ""
    typer.echo(f"logged in to {url} as {who}{where}; saved {path}")


@app.command()
def login(
    url: Annotated[str, typer.Option("--url", help="cosmos server URL.")],
    token: TokenOpt = None,
    project: Annotated[
        str | None, typer.Option("--project", help="Default project for `cosmos upload`.")
    ] = None,
) -> None:
    """Store the server URL, an API token and a default project in ~/.config/cosmos/config.json (0600)."""
    _run(do_login, url, token, project)


@dataclass
class Checklist:
    """`cosmos doctor`'s report: one line per check, `ok`, `warn` or `fail`."""

    failed: int = 0

    def line(self, status: str, what: str, text: str) -> None:
        typer.echo(f"{status:<5} {what:<8} {text}")
        self.failed += status == "fail"

    def stop(self) -> NoReturn:
        _fail(f"{self.failed} check(s) failed")


def _source(option: str | None, env: str, config: dict[str, str], key: str) -> str:
    if option:
        return "the command line"
    if os.environ.get(env):
        return env
    return "the config file" if config.get(key) else "nowhere"


def _json_object(response: httpx.Response) -> dict[str, Any]:
    try:
        data = response.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def do_doctor(url: str | None, token: str | None, project: str | None) -> None:
    report = Checklist()
    typer.echo(f"cosmos {__version__} (Python {platform.python_version()})")
    path = config_path()
    try:
        config = load_config()
    except CliError as exc:
        report.line("fail", "config", str(exc))
        config = {}
    else:
        if not path.is_file():
            report.line("ok", "config", f"no {path} (`cosmos login` writes one)")
        elif (mode := path.stat().st_mode & 0o777) & 0o077:
            report.line("warn", "config", f"{path} can be read by other users (mode {mode:o}): chmod 600 it")
        else:
            report.line("ok", "config", str(path))
    _check_stream(report, config)
    _check_trust(report)
    url_from = _source(url, "COSMOS_URL", config, "url")
    token_from = _source(token, "COSMOS_TOKEN", config, "token")
    url = (url or os.environ.get("COSMOS_URL") or config.get("url") or "").rstrip("/")
    token = token or os.environ.get("COSMOS_TOKEN") or config.get("token")

    if not url:
        report.line(
            "fail", "server", "no server URL: pass --url, set COSMOS_URL or run `cosmos login --url URL`"
        )
        report.stop()
    try:
        with httpx.Client(base_url=url, timeout=httpx.Timeout(15.0), follow_redirects=False) as anon:
            health = anon.get("/healthz")
    except httpx.HTTPError as exc:
        report.line(
            "fail", "server", f"cannot reach {url} (from {url_from}): {exc.__class__.__name__}: {exc}"
        )
        report.stop()
    info = _json_object(health) if health.is_success else {}
    if not info.get("ok"):
        report.line(
            "fail", "server", f"{url} does not answer like a cosmos server (/healthz: {health.status_code})"
        )
        report.stop()
    version, minimum = info.get("version"), info.get("min_cli")
    if not isinstance(version, str):
        report.line("warn", "server", f"{url} (from {url_from}) runs a cosmos too old to tell its version")
    elif isinstance(minimum, str) and older_than(__version__, minimum):
        report.line(
            "warn",
            "server",
            f"{url} runs cosmos {version}, which wants CLI {minimum} or newer: {upgrade_hint()}",
        )
    else:
        report.line("ok", "server", f"{url} (from {url_from}) runs cosmos {version}")

    if not token:
        report.line("fail", "token", "no API token: pass --token, set COSMOS_TOKEN or run `cosmos login`")
        report.stop()
    try:
        with _client(url, token) as client:
            response = client.get("/api/whoami")
    except httpx.HTTPError as exc:
        report.line("fail", "token", f"cannot reach {url}: {exc.__class__.__name__}: {exc}")
        report.stop()
    if response.status_code == 401:
        report.line("fail", "token", f"the server refuses the token from {token_from} (HTTP 401)")
        report.stop()
    if response.status_code == 404:
        report.line("warn", "token", "the server is too old to say whose token this is")
        return
    if not response.is_success:
        report.line(
            "fail", "token", f"checking the token failed: HTTP {response.status_code}: {_detail(response)}"
        )
        report.stop()
    who = _json_object(response)
    bound = who.get("project")
    access = "upload-only" if who.get("scope") == "upload" else "full access"
    reach = f"bound to project {bound}" if bound else "every project you can open"
    report.line("ok", "token", f"{who.get('login')}, {access}, {reach} (from {token_from})")
    _check_project(report, who, project, config)
    if report.failed:
        report.stop()


def _check_project(
    report: Checklist, who: dict[str, Any], project: str | None, config: dict[str, Any]
) -> None:
    """Where `cosmos upload` would send a run, as the server will decide it. `config`: the config file as
    `do_doctor` read it (empty when it could not), so an unreadable file is reported once, not raised."""
    roles = {p.get("slug"): p.get("role") for p in who.get("projects") or [] if isinstance(p, dict)}
    uploadable = [slug for slug, role in roles.items() if role in ("uploader", "admin")]
    chosen = resolve_project(project, {}, config)
    bound = who.get("project")
    if chosen:
        if bound and chosen != bound:
            report.line("fail", "project", f"{chosen}: this token uploads only to project {bound}")
        elif chosen not in roles:
            opened = ", ".join(str(slug) for slug in roles) or "none"
            report.line("fail", "project", f"cannot open project {chosen} (projects: {opened})")
        elif chosen not in uploadable:
            report.line("fail", "project", f"{chosen}: your role there ({roles[chosen]}) cannot upload")
        else:
            report.line("ok", "project", f"uploads go to {chosen} ({roles[chosen]})")
    elif bound:
        report.line("ok", "project", f"uploads go to {bound}, the token's project")
    elif len(uploadable) == 1:
        report.line("ok", "project", f"uploads go to {uploadable[0]}, the only project you can upload to")
    elif not uploadable:
        report.line(
            "fail", "project", "you cannot upload to any project (a project admin can make you uploader)"
        )
    else:
        choices = ", ".join(str(slug) for slug in uploadable)
        report.line("warn", "project", f"pass --project or set COSMOS_PROJECT: you can upload to {choices}")


@app.command()
def doctor(url: UrlOpt = None, token: TokenOpt = None, project: ProjectOpt = None) -> None:
    """Check the configuration, the server and its version, the token and where an upload would go."""
    _run(do_doctor, url, token, project)


# --- live runs (docs/specs/21-live-runs.md §4) ---------------------------------------------

LIVE_NAME = re.compile(r"[A-Za-z0-9_-]+")
"""What a run key looks like: `cosmos live open` prints it unquoted. A slug has its own, stricter shape
(`cosmos.scan.LIVE_SLUG`), so a key in the slug's place is refused before it is printed or sent."""
INSPECT_PLUGIN_MIN = "0.3.263"
"""The oldest inspect-ai the live-run plugin (`cosmos.inspect_plugin`) works with."""


class EndState(StrEnum):
    finished = "finished"
    cancelled = "cancelled"
    error = "error"


live_app = typer.Typer(
    name="live",
    help="Live runs: open one for a runner that starts its evals in subprocesses, and end it.",
    no_args_is_help=True,
)
app.add_typer(live_app)


def adopt_live_run(manifest: dict[str, Any], live_run: str | None) -> None:
    """`manifest.live_run`: the folder's manifest.json's when it has one, else --live-run, else COSMOS_LIVE_RUN;
    the upload then continues that live run instead of making a new one."""
    if manifest.get("live_run"):
        if isinstance(manifest["live_run"], str) and (
            problem := live_slug_problem(manifest["live_run"], "manifest.json's live_run")
        ):
            _fail(problem)
        return
    name = "--live-run" if live_run else "COSMOS_LIVE_RUN"
    slug = (live_run or os.environ.get("COSMOS_LIVE_RUN") or "").strip()
    if not slug:
        return
    if problem := live_slug_problem(slug, name):
        _fail(problem)  # never quoted: a key in the slug's place is printed nowhere (R10)
    manifest["live_run"] = slug
    _echo_err(f"continuing live run {slug}")


def inspect_version() -> str | None:
    """The installed inspect-ai's version, read from its metadata (inspect_ai is not imported)."""
    try:
        return importlib.metadata.version("inspect-ai")
    except importlib.metadata.PackageNotFoundError:
        return None


def do_live_open(
    manifest_path: Path, samples_total: int | None, url: str | None, token: str | None, project: str | None
) -> None:
    try:
        manifest = json.loads(manifest_path.read_text())
    except (OSError, ValueError) as exc:
        _fail(f"cannot read {manifest_path}: {exc}")
    if not isinstance(manifest, dict):
        _fail(f"{manifest_path} must contain a JSON object")
    if (chosen := resolve_project(project, manifest)) is not None:
        manifest["project"] = chosen
    if label := scan_text(json.dumps(manifest, default=str)):
        _fail(f"the manifest contains something matching secret pattern {label}; refusing to open a live run")
    server, api_token = resolve_server(url, token)
    body: dict[str, Any] = {
        "manifest": manifest,
        "client": {"inspect": inspect_version(), "plugin": __version__},
    }
    if samples_total is not None:
        body["samples_total"] = samples_total
    try:
        with _client(server, api_token) as client:
            opened = _check(client.post("/api/live-runs", json=body), "opening a live run").json()
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {server}: {exc.__class__.__name__}")  # its message may quote the token
    except ValueError:
        _fail("the server's answer is not JSON")
    slug, key = opened.get("run_slug"), opened.get("run_key")
    if not (
        isinstance(slug, str)
        and isinstance(key, str)
        and LIVE_SLUG.fullmatch(slug)
        and LIVE_NAME.fullmatch(key)
    ):
        _fail("the server's answer has no run slug and run key")
    _echo_err(f"cosmos: live at {opened.get('url') or f'{server}/runs/{slug}'}")
    # the only place a run key is ever printed (spec 21 §4): for the runner that parses or evals these lines
    typer.echo(f"export COSMOS_LIVE_RUN={slug}")
    typer.echo(f"export COSMOS_RUN_KEY={key}")


def do_live_end(state: str, url: str | None) -> None:
    slug = (os.environ.get("COSMOS_LIVE_RUN") or "").strip()
    key = (os.environ.get("COSMOS_RUN_KEY") or "").strip()
    if not slug or not key:
        _fail("COSMOS_LIVE_RUN and COSMOS_RUN_KEY must be set (from `cosmos live open`)")
    if problem := live_slug_problem(slug, "COSMOS_LIVE_RUN"):
        _fail(problem)  # never quoted, never sent: it may be the run key (R10)
    if not LIVE_NAME.fullmatch(key):
        _fail("COSMOS_RUN_KEY is not a run key (from `cosmos live open`)")  # never quoted (R10)
    server = resolve_url(url)
    try:
        with _client(server, key) as client:
            response = client.post(f"/api/live-runs/{slug}/end", json={"state": state})
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {server}: {exc.__class__.__name__}")  # its message may quote the key
    if minimum := response.headers.get("x-cosmos-min-cli"):
        _warn_outdated(minimum)
    if not response.is_success:
        # the run key answers for this request, not the API token: `cosmos login` cannot help
        hint = {
            401: " (COSMOS_RUN_KEY is unknown or has expired: a key works until 24 hours after its run ends)",
            403: " (COSMOS_RUN_KEY belongs to another run, or whoever opened the run can no longer upload "
            "to its project)",
        }
        _fail(
            f"ending the run failed: HTTP {response.status_code}: {_detail(response)}"
            f"{hint.get(response.status_code, '')}"
        )
    answer = _json_object(response)
    status = answer.get("status", "?")
    # the state the run keeps: the first end wins (a server before 2.0 does not say, and keeps it too)
    kept = answer.get("end_state")
    kept = kept if kept in ("finished", "cancelled", "error") else state
    if status == "running" and kept != state:
        typer.echo(
            f"run {slug} had already ended ({kept}), so it was left as it is; it is running until its files "
            "are uploaded"
        )
    elif status == "running":
        typer.echo(f"run {slug} ended ({state}); it is running until its files are uploaded")
    else:
        typer.echo(f"run {slug} is already {status}, so it was left as it is")


@live_app.command("open")
def live_open(
    manifest: Annotated[
        Path, typer.Option("--manifest", help="The run's manifest.json (as `cosmos upload` will send it).")
    ],
    samples_total: Annotated[
        int | None, typer.Option("--samples-total", min=0, help="How many samples the run will have.")
    ] = None,
    url: UrlOpt = None,
    token: TokenOpt = None,
    project: ProjectOpt = None,
) -> None:
    """Open a live run and print `export COSMOS_LIVE_RUN=...` and `export COSMOS_RUN_KEY=...` on stdout.

    Processes started with both variables join the run: the Inspect plugin streams their samples into it.
    Everything else goes to stderr. The run key is printed here only."""
    _run(do_live_open, manifest, samples_total, url, token, project)


@live_app.command("end")
def live_end(
    state: Annotated[EndState, typer.Option("--state", help="How the run ended.")] = EndState.finished,
    url: UrlOpt = None,
) -> None:
    """End the live run that COSMOS_LIVE_RUN and COSMOS_RUN_KEY name (for the wrapper that opened it)."""
    _run(do_live_end, state.value, url)


def _check_stream(report: Checklist, config: dict[str, str]) -> None:
    """`cosmos doctor`'s lines on the live-run plugin: installed, and what switches it on. No secret printed."""
    version = inspect_version()
    if version is None:
        report.line(
            "ok", "plugin", "inspect-ai is not installed (cosmos-evals[inspect] adds the live-run plugin)"
        )
    elif older_than(version, INSPECT_PLUGIN_MIN):
        report.line(
            "warn", "plugin", f"inspect-ai {version} is older than the plugin needs ({INSPECT_PLUGIN_MIN})"
        )
    else:
        try:
            from importlib.metadata import entry_points

            registered = any(ep.value == "cosmos.inspect_plugin" for ep in entry_points(group="inspect_ai"))
        except Exception:  # noqa: BLE001 - unreadable metadata: say it is not registered
            registered = False
        found = importlib.util.find_spec("cosmos.inspect_plugin") is not None
        if found and registered:
            report.line("ok", "plugin", f"cosmos.inspect_plugin, registered with inspect-ai {version}")
        else:
            report.line(
                "warn",
                "plugin",
                f"inspect-ai {version}, but the plugin is not registered: reinstall cosmos-evals",
            )
    if os.environ.get("COSMOS_LIVE_RUN") and os.environ.get("COSMOS_RUN_KEY"):
        slug = os.environ["COSMOS_LIVE_RUN"].strip()
        if problem := live_slug_problem(slug, "COSMOS_LIVE_RUN"):
            report.line("fail", "stream", problem)
        else:
            report.line("ok", "stream", f"evals here join live run {slug} (COSMOS_RUN_KEY is set)")
        return
    on = os.environ.get("COSMOS_STREAM", "").strip() == "1"
    url_from = (
        "COSMOS_URL" if os.environ.get("COSMOS_URL") else ("the config file" if config.get("url") else None)
    )
    token_from = (
        "COSMOS_TOKEN"
        if os.environ.get("COSMOS_TOKEN")
        else ("the config file" if config.get("token") else None)
    )
    if not on:
        report.line("ok", "stream", "off: set COSMOS_STREAM=1 to stream evals as they run")
    elif url_from and token_from:
        report.line("ok", "stream", f"on: COSMOS_STREAM=1, URL from {url_from}, token from {token_from}")
    else:
        missing = " and ".join(
            what for what, found in (("a URL", url_from), ("a token", token_from)) if not found
        )
        report.line("warn", "stream", f"COSMOS_STREAM=1 but no {missing}: evals will not stream")


def _check_trust(report: Checklist) -> None:
    """The trust file of signed requests (spec 26 §4.1): where it is, whether it is used, and the keys it
    trusts per server (fingerprints only)."""
    found = trust.load()
    if found.state == "missing":
        report.line("ok", "trust", f"no {found.path} (`cosmos keys trust` writes one): no key is trusted")
        return
    if found.state == "refused":
        report.line("fail", "trust", found.reason or f"{found.path} is refused")
        return
    report.line("ok", "trust", f"{found.path}: {found.count()} key(s) trusted")
    for origin, logins in found.servers.items():
        held = "; ".join(
            f"{login} {', '.join(key.fingerprint for key in keys)}" for login, keys in logins.items() if keys
        )
        if held:
            report.line("ok", "keys", f"{origin}: {held}")


# --- keys (the trust file of signed requests, cosmos.trust) ---------------------------------

keys_app = typer.Typer(
    name="keys",
    help="Trust the passkeys whose signed requests runs and runners on this machine accept (spec 26).",
    no_args_is_help=True,
)
app.add_typer(keys_app)

MAX_LISTED_KEYS = 50
"""Items of the server's list of a member's keys looked at; the server sends at most 10."""


def _interactive() -> bool:
    """Whether a person can answer a question: stdin is a terminal."""
    try:
        return sys.stdin.isatty()
    except (AttributeError, ValueError):
        return False


def _origin(server: str) -> str:
    try:
        return trust.origin_of(server)
    except trust.TrustError as exc:
        _fail(f"{server}: {exc}")


def _login(login: str) -> str:
    try:
        return trust.normal_login(login)
    except trust.TrustError:
        _fail(f"{trust.plain_text(login, 40)!r} is not a GitHub login")


def _usable_trust_file() -> trust.TrustFile:
    found = trust.load()
    if found.state == "refused":
        _fail(f"{found.reason}; fix or remove it first")
    return found


def _member_project(project: str | None, who: dict[str, Any]) -> str:
    """The project whose member list is asked: --project, COSMOS_PROJECT or the config's (as for an upload),
    else the token's project, else the only project the caller can open."""
    chosen = resolve_project(project, {})
    if chosen:
        return chosen
    if isinstance(bound := who.get("project"), str) and bound:
        return bound
    slugs = [p.get("slug") for p in who.get("projects") or [] if isinstance(p, dict)]
    slugs = [slug for slug in slugs if isinstance(slug, str)]
    if len(slugs) == 1:
        return slugs[0]
    _fail(f"pass --project or set COSMOS_PROJECT: you are a member of {', '.join(slugs) or 'no project'}")


def _received_keys(items: Any) -> list[trust.PublicKey]:
    """The keys the server listed, each with the fingerprint computed here from its bytes (the server's own
    `fingerprint` field is never read); items that are not P-256 public keys are left out, said once."""
    if not isinstance(items, list):
        _fail("the server's answer is not a list of keys")
    keys: dict[str, trust.PublicKey] = {}
    skipped = 0
    for item in items[:MAX_LISTED_KEYS]:
        try:
            key = trust.PublicKey.from_server(item)
        except trust.TrustError:
            skipped += 1
            continue
        keys.setdefault(key.fingerprint, key)
    if skipped:
        _echo_err(f"warning: left out {skipped} item(s) the server sent that are not P-256 public keys")
    return list(keys.values())


def _typed(words: list[str] | None) -> str | None:
    """A fingerprint as typed after the login: one word (`76T6-9PPS-NHDD-HFNY`, or quoted with spaces) or its
    groups as separate words (`76t6 9pps nhdd hfny`), joined. None when nothing was typed."""
    return " ".join(words) if words else None


def _describe(key: trust.PublicKey | trust.TrustedKey) -> str:
    return f"{key.fingerprint} ({key.name})" if key.name else key.fingerprint


def _no_key_beside(unlisted: list[trust.TrustedKey], member: str, asked: str, origin: str) -> None:
    """Refuse to trust another key for a login that has a key trusted here which the server does not list
    for the account asked about: that key was removed there, or it is the key of another account whose login
    differs only in case. Trust on this machine goes by the login in lower case, so a request signed with it
    would count as this account's; it is untrusted first."""
    if not unlisted:
        return
    _echo_err(f"trusted here for {member}, but not among the keys {origin} lists for {asked}:")
    for key in unlisted:
        _echo_err(f"  {_describe(key)}")
    _fail(
        "they were removed there, or are the keys of another account whose login differs only in case; a "
        f"request signed with one would count as {member}'s. Untrust them first (`cosmos keys untrust "
        f"{member} <fingerprint>`): nothing was trusted"
    )


def do_keys_trust(
    login: str | None,
    fingerprint: str | None,
    *,
    url: str | None,
    token: str | None,
    project: str | None,
    note: str | None,
) -> None:
    wanted = None
    if fingerprint is not None:
        try:
            wanted = signing.parse_fingerprint(fingerprint)
        except signing.SigningError:
            _fail(trust.whole_fingerprint_needed(fingerprint))
    server, token = resolve_server(url, token)
    origin = _origin(server)
    found = _usable_trust_file()
    try:
        with _client(server, token) as client:
            who = _json_object(_check(client.get("/api/whoami"), "asking whose token this is"))
            asked = (login if login else str(who.get("login") or "")).strip()
            member = _login(asked)  # the label the keys are filed under here; the server gets it as spelled
            response = client.get(
                f"/api/users/{asked}/passkeys", params={"project": _member_project(project, who)}
            )
            _check(response, f"listing {member}'s keys")
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {server}: {exc.__class__.__name__}")
    received = _received_keys(_json_object(response).get("items"))
    kept = found.keys_for(origin, member)
    trusted = {key.fingerprint for key in kept}
    if not received:
        _fail(f"{member} has no passkeys on {origin}: they add one under Account, Keys")
    listed = {key.fingerprint for key in received}
    unlisted = [key for key in kept if key.fingerprint not in listed]

    if wanted is not None:
        match = next((key for key in received if signing.same_fingerprint(key.fingerprint, wanted)), None)
        if match is None:
            _echo_err(f"the keys of {member} on {origin}, fingerprints computed here:")
            for key in received:
                _echo_err(f"  {_describe(key)}")
            _fail(f"none of {member}'s keys has the fingerprint {wanted}: nothing was trusted")
        if match.fingerprint not in trusted:
            _no_key_beside(unlisted, member, asked, origin)
        chosen = [match]
    else:
        typer.echo(f"the keys of {member} on {origin}, fingerprints computed here:")
        for key in received:
            typer.echo(f"  {_describe(key)}{'  (trusted)' if key.fingerprint in trusted else ''}")
        if not _interactive():
            _fail(
                "not asking without a terminal: compare the fingerprint, then run "
                f"`cosmos keys trust {member} <fingerprint>`"
            )
        if listed - trusted:
            _no_key_beside(unlisted, member, asked, origin)
        chosen = [
            key
            for key in received
            if key.fingerprint not in trusted
            and typer.confirm(f"Trust {_describe(key)} for {member}?", default=False)
        ]
        if not chosen:
            typer.echo("nothing was trusted")
            return
    changed = False
    for key in chosen:
        try:
            entry, added = trust.trust(origin, member, key, note=note)
        except trust.TrustError as exc:
            _fail(str(exc))
        changed |= added
        state = "trusted" if added else "already trusted"
        typer.echo(f"{state} {_describe(entry)} for {member} on {origin}")
    if changed:
        typer.echo(trust.TRUST_HINT)


@keys_app.command("trust")
def keys_trust(
    login: Annotated[
        str | None, typer.Argument(help="Whose keys (default: your own, the token's login).")
    ] = None,
    fingerprint: Annotated[
        list[str] | None,
        typer.Argument(
            help="The whole fingerprint you compared (K7QM-2XPA-9RTD-HW4C, or its groups apart); without it, asks.",
            show_default=False,
        ),
    ] = None,
    note: Annotated[
        str | None, typer.Option("--note", help="Kept with the key: who you compared it with, and how.")
    ] = None,
    url: UrlOpt = None,
    token: TokenOpt = None,
    project: ProjectOpt = None,
) -> None:
    """Trust a person's passkey on this machine, for this server.

    The fingerprints are computed here from the public keys the server sends. With FINGERPRINT, the key whose
    fingerprint is exactly that is trusted; without it, each key is asked about on the terminal.
    """
    _run(do_keys_trust, login, _typed(fingerprint), url=url, token=token, project=project, note=note)


def do_keys_list() -> None:
    found = _usable_trust_file()
    if found.state == "missing":
        typer.echo(f"no key is trusted: {found.path} does not exist")
        return
    typer.echo(str(found.path))
    if not found.count():
        typer.echo("no key is trusted")
    for origin, logins in found.servers.items():
        typer.echo(origin)
        for login, keys in logins.items():
            typer.echo(f"  {login}")
            for key in keys:
                note = f"  ({trust.plain_text(key.note, 80)})" if key.note else ""
                typer.echo(f"    {key.fingerprint}  {key.name or '-'}  trusted {key.trusted_at}{note}")


@keys_app.command("list")
def keys_list() -> None:
    """List the keys trusted on this machine, per server and login."""
    _run(do_keys_list)


def do_keys_untrust(login: str, fingerprint: str | None, *, url: str | None) -> None:
    origin = _origin(resolve_url(url))
    member = _login(login)
    try:
        removed = trust.untrust(origin, member, fingerprint)
    except trust.TrustError as exc:
        _fail(str(exc))
    if not removed:
        which = f"with the fingerprint {signing.parse_fingerprint(fingerprint)} " if fingerprint else ""
        _fail(f"no key of {member} {which}is trusted for {origin}: nothing was changed")
    for key in removed:
        typer.echo(f"untrusted {_describe(key)} for {member} on {origin}")
    typer.echo(trust.TRUST_HINT)


@keys_app.command("untrust")
def keys_untrust(
    login: Annotated[str, typer.Argument(help="Whose key.")],
    fingerprint: Annotated[
        list[str] | None,
        typer.Argument(
            help="The key's whole fingerprint, or its groups apart (default: all of LOGIN's keys).",
            show_default=False,
        ),
    ] = None,
    url: UrlOpt = None,
) -> None:
    """Stop trusting a person's key (or all their keys) on this machine, for this server."""
    _run(do_keys_untrust, login, _typed(fingerprint), url=url)


# --- agent run (the bridge runner, cosmos.agents.bridge) ------------------------------------

agent_app = typer.Typer(
    name="agent",
    help="Run an agent of a project on this machine: it answers the agent's @-mentions.",
    no_args_is_help=True,
)
app.add_typer(agent_app)


def do_agent_run(
    handle: str,
    command: list[str],
    *,
    url: str | None,
    token: str | None,
    acp: bool,
    exec_: bool,
    template: str | None,
    model_label: str | None,
    timeout: float,
    max_per_hour: int,
    concurrency: int,
    once: bool,
    client: httpx.Client | None = None,
) -> int:
    """Run the bridge (`cosmos agent run`); returns how many mentions it answered (with --once)."""
    import signal
    import threading

    from cosmos.agents.bridge import Bridge, BridgeError, make_runner_factory
    from cosmos.agents.prompt import TEMPLATES

    url = (url or os.environ.get("COSMOS_URL") or load_config().get("url") or "").rstrip("/")
    token = (token or os.environ.get("COSMOS_AGENT_TOKEN") or "").strip()
    if not url:
        _fail("no server URL: pass --url, set COSMOS_URL or run `cosmos login --url URL`")
    if not token:
        _fail("no agent token: pass --token or set COSMOS_AGENT_TOKEN (the Agents page shows it once)")
    if not token.startswith("cosa_"):
        _fail("that is not an agent token (cosa_...): make one on the project's Agents page")
    if template is not None and template not in TEMPLATES:
        _fail(f"--template must be one of {', '.join(TEMPLATES)}")
    stop = threading.Event()
    try:
        make_runner = make_runner_factory(command, acp=acp, exec_=exec_, url=url)
        own = client is None
        client = client or httpx.Client(
            base_url=url,
            headers={"Authorization": f"Bearer {token}", "User-Agent": "cosmos-agent-run"},
            timeout=TIMEOUT,
            follow_redirects=False,
        )
        bridge = Bridge(
            client,
            make_runner,
            handle=handle,
            token=token,
            template=template,
            model_label=model_label,
            concurrency=concurrency,
            timeout=timeout,
            max_per_hour=max_per_hour,
            say=typer.echo,
            stop=stop,
        )
        try:
            if once:
                outcomes = bridge.run_once()
                return sum(1 for o in outcomes if o.status == "answered")
            if threading.current_thread() is threading.main_thread():
                for sig in (signal.SIGTERM, signal.SIGINT):
                    signal.signal(sig, lambda *_: stop.set())
            bridge.serve()
            return 0
        finally:
            if own:
                client.close()
    except BridgeError as exc:
        _fail(str(exc))
    except httpx.HTTPError as exc:
        _fail(f"cannot reach {url}: {exc.__class__.__name__}")


@agent_app.command("run")
def agent_run(
    command: Annotated[
        list[str],
        typer.Argument(
            help="The agent's command, after --: claude, codex, gemini, or any command with --acp or --exec."
        ),
    ],
    agent: Annotated[str, typer.Option("--agent", help="The agent's handle (the token must be its own).")],
    url: UrlOpt = None,
    token: Annotated[
        str | None,
        typer.Option(
            "--token", help="Agent token cosa_... (default: COSMOS_AGENT_TOKEN).", show_default=False
        ),
    ] = None,
    acp: Annotated[bool, typer.Option("--acp", help="Speak the Agent Client Protocol over stdio.")] = False,
    exec_: Annotated[
        bool,
        typer.Option(
            "--exec", help="Run the command with the mention JSON on stdin; its stdout is the reply."
        ),
    ] = False,
    template: Annotated[
        str | None, typer.Option("--template", help="Instructions to add: triage, explain, diff or judge.")
    ] = None,
    model_label: Annotated[
        str | None, typer.Option("--model-label", help='Shown on the replies, e.g. "Codex · gpt-5".')
    ] = None,
    timeout: Annotated[float, typer.Option("--timeout", help="Seconds one answer may take.", min=1)] = 600.0,
    max_per_hour: Annotated[
        int, typer.Option("--max-per-hour", help="Answers an hour, at most.", min=1)
    ] = 20,
    concurrency: Annotated[
        int, typer.Option("--concurrency", help="Mentions answered at the same time.", min=1, max=16)
    ] = 1,
    once: Annotated[bool, typer.Option("--once", help="Answer the mentions waiting now, then exit.")] = False,
) -> None:
    """Answer an agent's @-mentions with a local agent CLI, using its own login.

    \b
    cosmos agent run --agent my-codex -- codex
    cosmos agent run --agent my-claude -- claude
    cosmos agent run --agent gem -- gemini
    cosmos agent run --agent mine --acp -- my-acp-agent --stdio
    cosmos agent run --agent script --exec -- ./answer.sh
    """
    _run(
        do_agent_run,
        agent,
        command,
        url=url,
        token=token,
        acp=acp,
        exec_=exec_,
        template=template,
        model_label=model_label,
        timeout=timeout,
        max_per_hour=max_per_hour,
        concurrency=concurrency,
        once=once,
    )


# --- server commands (lazy imports) ---------------------------------------------------------


def server_command(name: str | None = None) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Register a server command: listed under its own heading, and refused with a hint (not an import
    error) when the `server` extra is not installed."""

    def register(fn: Callable[..., Any]) -> Callable[..., Any]:
        command = name or fn.__name__

        @functools.wraps(fn)
        def checked(*args: Any, **kwargs: Any) -> Any:
            if missing := [m for m in SERVER_MODULES if importlib.util.find_spec(m) is None]:
                _echo_err(
                    f"error: `cosmos {command}` is a server command, and this install has no server "
                    f"(missing {', '.join(missing)}): pip install 'cosmos-evals[server]'"
                )
                raise typer.Exit(1)
            try:
                return fn(*args, **kwargs)
            except Exception as exc:
                if (message := setup_problem(exc)) is None:
                    raise
                _echo_err(f"error: {message}")
                raise typer.Exit(1) from None

        return app.command(name, rich_help_panel=SERVER_PANEL)(checked)

    return register


def setup_problem(exc: BaseException) -> str | None:
    """A short message for a server command that failed because of its configuration (a COSMOS_* variable
    with a bad value) or a database it cannot reach; None for any other error (shown with its traceback)."""
    from pydantic import ValidationError
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError, OperationalError

    if isinstance(exc, ValidationError):
        problems = []
        for error in exc.errors():
            message = str(error.get("msg", "")).removeprefix("Value error, ")
            field = ".".join(str(part) for part in error.get("loc", ()))
            problems.append(f"COSMOS_{field.upper()}: {message}" if field else message)
        return "the configuration is not valid:\n  " + "\n  ".join(problems)
    if isinstance(exc, ArgumentError):
        return f"COSMOS_DATABASE_URL is not a database URL ({exc})"
    if isinstance(exc, OperationalError):
        try:
            url = make_url(_settings().database_url)
            where = f"{url.host or 'localhost'}:{url.port or 5432}/{url.database or ''}"
        except Exception:  # noqa: BLE001 - the message must not fail in turn
            where = "COSMOS_DATABASE_URL"
        reason = str(exc.orig or exc).strip().splitlines()[0][:300] if (exc.orig or exc) else ""
        return (
            f"cannot reach the database at {where}: {reason}\n"
            "  Check that Postgres is running and that COSMOS_DATABASE_URL points at it "
            "(the default, host `db`, only works inside the compose stack)."
        )
    return None


def _settings() -> Any:
    from cosmos.config import get_settings

    return get_settings()


def check_store(settings: Any) -> None:
    """At start: exit with a clear message when the blob store cannot keep a file (an unwritable
    COSMOS_BLOB_DIR, a missing bucket), instead of failing every upload later."""
    from cosmos.storage import make_blob_store, probe

    where = f"bucket {settings.s3_bucket}" if settings.storage == "s3" else str(settings.blob_dir)
    if (problem := probe(make_blob_store(settings))) is not None:
        hint = (
            "check COSMOS_S3_BUCKET, COSMOS_S3_ENDPOINT and the AWS credentials"
            if settings.storage == "s3"
            else "set COSMOS_BLOB_DIR to a folder this user can write (the default, /data/blobs, is the "
            "compose stack's volume)"
        )
        _echo_err(f"error: the blob store ({where}) cannot keep files: {problem}\n  {hint}")
        raise typer.Exit(1)


def announce_setup(settings: Any) -> None:
    """At start: on a server without a site admin, print a new first-run setup code (docs/specs/10)."""
    from sqlalchemy.exc import SQLAlchemyError

    from cosmos.db import session_scope
    from cosmos.setup import TTL, new_code

    try:
        with session_scope(settings.database_url) as db:
            code = new_code(db, settings)
    except SQLAlchemyError as exc:
        _echo_err(
            f"warning: cannot check the first-run setup ({exc.__class__.__name__}); run `cosmos migrate`"
        )
        return
    if code is not None:
        hours = int(TTL.total_seconds() // 3600)
        _echo_err(
            "\ncosmos: this server has no site admin yet. To set it up, open\n"
            f"    {settings.public_url}/setup\n"
            f"and enter the setup code  {code}\n"
            f"It works once and expires in {hours} hours; every start prints a new one.\n"
        )


def warn_site_admins(settings: Any) -> None:
    """At start: name the site admins COSMOS_ADMIN_LOGINS does not cover, so an operator reviews them (a
    recycled admin login taken over under 1.x keeps its stored role; `cosmos site-admins` lists them all)."""
    from sqlalchemy.exc import SQLAlchemyError

    from cosmos.db import session_scope
    from cosmos.projects import site_admins

    try:
        with session_scope(settings.database_url) as db:
            uncovered = [admin for admin in site_admins(db, settings) if not admin.covered]
    except SQLAlchemyError:
        return  # announce_setup has said so
    suspect = [admin.login for admin in uncovered if admin.suspect]
    if suspect:
        _echo_err(
            "\nWARNING: site admin(s) "
            + ", ".join(suspect)
            + " sign in with a login COSMOS_ADMIN_LOGINS lists,\n"
            "but from another GitHub account than the one first seen with it: possibly a recycled login\n"
            "taken over before 2.0. Review them with `cosmos site-admins`.\n"
        )
    elif uncovered:
        _echo_err(
            f"note: {len(uncovered)} site admin(s) not listed in COSMOS_ADMIN_LOGINS (promoted by hand?); "
            "`cosmos site-admins` lists them."
        )


@server_command("site-admins")
def site_admins_command() -> None:
    """List the site admins: whether COSMOS_ADMIN_LOGINS covers each, and which look like a recycled login.
    Changes nothing; demote one on the Admin page."""
    from cosmos.db import session_scope
    from cosmos.projects import site_admins

    settings = _settings()
    with session_scope(settings.database_url) as db:
        admins = site_admins(db, settings)
    if not admins:
        typer.echo("no site admins")
        return
    for admin in admins:
        account = f"GitHub id {admin.github_id}" if admin.github_id is not None else "no GitHub account yet"
        if admin.covered:
            source = "COSMOS_ADMIN_LOGINS"
        elif admin.suspect:
            source = "SUSPECT: listed login, but not the GitHub account first seen with it"
        else:
            source = "stored role only (not in COSMOS_ADMIN_LOGINS)"
        typer.echo(f"{admin.login}\t{account}\t{source}")


@server_command()
def serve(
    host: Annotated[str, typer.Option("--host", help="Address to listen on.")] = "0.0.0.0",
    port: Annotated[int, typer.Option("--port", help="Port to listen on.")] = 8000,
    workers: Annotated[int, typer.Option("--workers", help="Server processes.")] = 1,
    reload: Annotated[bool, typer.Option("--reload", help="Development auto-reload.")] = False,
) -> None:
    """Run the web server (uvicorn). A server without a site admin prints a first-run setup code."""
    import uvicorn

    from cosmos.api.app import web_dist

    settings = _settings()
    if web_dist(settings) is None:
        _echo_err(
            "warning: no web app found, so the API works but every page answers 404. Set COSMOS_WEB_DIST "
            "to a built web/dist (cd web && npm ci && npm run build), or install a cosmos-evals release, "
            "which includes it."
        )
    check_store(settings)
    announce_setup(settings)
    warn_site_admins(settings)
    if settings.dev_login_enabled:
        _echo_err(
            "\nWARNING: COSMOS_DEV_LOGIN is on. /auth/dev-login signs anyone in as any user, site admins\n"
            "included, with no password. It answers only loopback and private-network addresses, but never\n"
            "run it on a server others can reach.\n"
        )
    uvicorn.run(
        "cosmos.api.app:create_app",
        factory=True,
        host=host,
        port=port,
        workers=workers,
        reload=reload,
        proxy_headers=True,
        forwarded_allow_ips=settings.forwarded_allow_ips,
    )


@server_command()
def worker(
    once: Annotated[bool, typer.Option("--once", help="Process queued jobs, then exit.")] = False,
    check: Annotated[
        bool,
        typer.Option(
            "--check",
            help="Healthcheck: exit 0 when a worker on this machine reached the database in the last "
            "2 minutes, 1 otherwise.",
        ),
    ] = False,
) -> None:
    """Run the background worker (parses uploaded runs)."""
    import logging

    from cosmos import worker as worker_mod
    from cosmos.github_app.credentials import CredentialsError
    from cosmos.worker import run_worker

    if check:
        age = worker_mod.heartbeat_age(worker_mod.HEARTBEAT_FILE)
        if age is None:
            _echo_err(f"unhealthy: no heartbeat at {worker_mod.HEARTBEAT_FILE}; is `cosmos worker` running?")
            raise typer.Exit(1)
        if age > worker_mod.HEARTBEAT_MAX_AGE:
            _echo_err(
                f"unhealthy: the worker last reached the database {age:.0f} seconds ago "
                "(is the database up? see the worker's log)"
            )
            raise typer.Exit(1)
        typer.echo(f"ok: the worker reached the database {age:.0f} seconds ago")
        return

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = _settings()
    check_store(settings)
    try:
        processed = run_worker(settings, once=once)
    except CredentialsError as exc:
        _echo_err(f"error: {exc}")
        raise typer.Exit(1) from None
    if once:
        typer.echo(f"processed {processed} job(s)")


@server_command()
def migrate() -> None:
    """Upgrade the database schema to the latest version."""
    from cosmos.migrations import upgrade

    applied = upgrade(_settings().database_url)
    if applied:
        plural = "" if len(applied) == 1 else "s"
        typer.echo(
            f"applied {len(applied)} migration{plural} ({applied[0]} to {applied[-1]}); the database is up to date"
        )
    else:
        typer.echo("the database was already up to date")


def do_reindex(slug: str | None) -> None:
    from cosmos.worker import reindex as reindex_runs

    try:
        count = reindex_runs(_settings(), slug=slug)
    except LookupError as exc:
        _fail(str(exc))
    typer.echo(f"queued {count} run(s) for reindexing; a running `cosmos worker` parses them")


@server_command()
def reindex(run: Annotated[str | None, typer.Option("--run", help="Only this run slug.")] = None) -> None:
    """Re-parse stored runs (all, or one with --run) into the derived index."""
    _run(do_reindex, run)


def do_health(all_runs: bool, slug: str | None, project: str | None) -> None:
    from cosmos.worker import recompute_health

    if not (all_runs or slug or project):
        _fail("say which runs: --all, --project SLUG or --run SLUG")
    try:
        count = recompute_health(_settings(), slug=slug, project=project)
    except LookupError as exc:
        _fail(str(exc))
    typer.echo(f"recomputed the health of {count} run(s)")


@server_command()
def health(
    all_runs: Annotated[bool, typer.Option("--all", help="Every ready run.")] = False,
    run: Annotated[str | None, typer.Option("--run", help="Only this run slug.")] = None,
    project: Annotated[str | None, typer.Option("--project", help="Only this project's runs.")] = None,
) -> None:
    """Recompute run health from the derived index, without re-parsing (fills it in for older runs)."""
    _run(do_health, all_runs, run, project)


def do_rescan(project: str | None, slug: str | None, since: datetime | None, quarantine: bool) -> None:
    from cosmos.rescan import rescan as rescan_runs

    if since is not None and since.tzinfo is None:
        since = since.replace(tzinfo=UTC)
    try:
        result = rescan_runs(
            _settings(), project=project, run=slug, since=since, quarantine=quarantine, progress=_echo_err
        )
    except LookupError as exc:
        _fail(str(exc))
    for report in result.reports:
        typer.echo("\n".join(report.lines()))
    hit, quarantined = len(result.hit), sum(report.quarantined for report in result.reports)
    found = f"{hit} run(s) with a hit" if hit else "no pattern hit"
    if quarantined:
        found += f", {quarantined} quarantined"
    if result.unreadable:
        found += f"; {result.unreadable} file(s) could not be read"
    typer.echo(
        f"scanned {result.runs} run(s): {result.blobs} blob(s) ({_human(result.bytes)}) and "
        f"{result.rows} row(s) of parsed text; {found}"
    )
    if hit and not quarantine:
        _echo_err(
            "rotate the keys these patterns name; --quarantine hides those runs until an admin restores them"
        )
    if result.reports:
        raise typer.Exit(1)


@server_command()
def rescan(
    project: Annotated[str | None, typer.Option("--project", help="Only this project's runs.")] = None,
    run: Annotated[str | None, typer.Option("--run", help="Only this run slug.")] = None,
    since: Annotated[
        datetime | None,
        typer.Option(
            "--since",
            metavar="DATE",
            help="Only runs uploaded at or after this time: YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS, UTC unless it "
            "names a zone.",
            formats=["%Y-%m-%d", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S"],
        ),
    ] = None,
    quarantine: Annotated[
        bool,
        typer.Option(
            "--quarantine",
            help="Soft-delete each run with a hit (hidden everywhere, share links revoked) until a project "
            "admin restores it.",
        ),
    ] = False,
) -> None:
    """Scan stored runs again with the current secret patterns: blobs (.eval members decompressed), manifests
    and parsed text. Prints the pattern names per run and file, never the text; exits 1 when anything hit or
    a file could not be read."""
    _run(do_rescan, project, run, since, quarantine)


@server_command("create-admin")
def create_admin(login: Annotated[str, typer.Argument(help="GitHub login.")]) -> None:
    """Create a user (or promote an existing one) with the site admin role."""
    from cosmos.auth import upsert_user
    from cosmos.db import session_scope

    settings = _settings()
    with session_scope(settings.database_url) as db:
        user = upsert_user(db, settings, login, role="site_admin")
        user.disabled = False
    typer.echo(f"{login} is a site admin")


def do_create_project(slug: str, name: str | None, repos: list[str], description: str) -> None:
    from sqlalchemy import func, select

    from cosmos.db import session_scope
    from cosmos.github import RepoAccess
    from cosmos.models import Project, ProjectRepo
    from cosmos.projects import normalise_repo, slug_problem

    if problem := slug_problem(slug):
        _fail(problem)
    try:
        names = list(dict.fromkeys(normalise_repo(repo) for repo in repos))
    except ValueError as exc:
        _fail(str(exc))
    settings = _settings()
    with session_scope(settings.database_url) as db:
        if db.scalar(select(Project.id).where(Project.slug == slug)) is not None:
            _fail(f"the project slug {slug} is taken")
        for repo in names:
            other = db.scalar(
                select(Project.slug)
                .join(ProjectRepo, ProjectRepo.project_id == Project.id)
                .where(
                    func.lower(ProjectRepo.full_name) == repo.lower(),
                    ProjectRepo.active.is_(True),
                    Project.deleted_at.is_(None),
                )
            )
            if other is not None:
                _fail(f"{repo} is already linked to project {other}")
        from cosmos.api.projects import complete_links
        from cosmos.api.projects import create_project as insert_project

        project = insert_project(
            db,
            slug=slug,
            name=name or slug,
            description=description,
            repos={repo: RepoAccess(repo) for repo in names},
        )
        complete_links(db, settings, project)
    typer.echo(f"created project {slug}: {settings.project_url(slug)}")


@server_command("setup-code")
def setup_code() -> None:
    """Print a new first-run setup code for /setup (the previous one stops working), while the server has no
    site admin."""
    from cosmos.db import session_scope
    from cosmos.setup import new_code

    settings = _settings()
    with session_scope(settings.database_url) as db:
        code = new_code(db, settings)
    if code is None:
        _echo_err("error: this server has a site admin already; `cosmos create-admin LOGIN` adds more")
        raise typer.Exit(1)
    typer.echo(code)
    _echo_err(f"enter it on {settings.public_url}/setup within 24 hours; it works once")


@server_command("create-project")
def create_project(
    slug: Annotated[str, typer.Argument(help="URL name: lower-case letters, digits and dashes.")],
    name: Annotated[str | None, typer.Option("--name", help="Display name (default: the slug).")] = None,
    repo: Annotated[
        list[str] | None, typer.Option("--repo", help="Link a GitHub repo (owner/name); repeatable.")
    ] = None,
    description: Annotated[str, typer.Option("--description", help="Short description of the project.")] = "",
) -> None:
    """Create a project; readers of its linked repos become members. Invite others on its settings page."""
    _run(do_create_project, slug, name, repo or [], description)


def do_github_sync() -> None:
    from cosmos.db import session_scope
    from cosmos.github import GitHubError
    from cosmos.github_app.installations import sync_all
    from cosmos.site_secrets import overlay

    settings = _settings()
    with session_scope(settings.database_url) as db:
        settings = overlay(db, settings)  # an App registered through /setup is stored, not in the environment
        try:
            found = sync_all(db, settings)
        except (GitHubError, httpx.HTTPError) as exc:
            _fail(f"GitHub did not answer: {exc}")
    typer.echo(f"synced {found} installation(s) of the GitHub App and the repo links they cover")


@server_command("github-sync")
def github_sync() -> None:
    """Bring the GitHub App's installations and the repo links they cover in step with GitHub (after
    registering the App, or when webhooks were missed)."""
    _run(do_github_sync)


@server_command()
def compact() -> None:
    """Retention: compact old unpinned non-main runs, delete abandoned uploads, purge deleted runs and
    projects."""
    from cosmos.worker import compact as compact_runs

    result = compact_runs(_settings())
    typer.echo(
        f"compacted {result.runs_compacted} run(s) ({result.samples_compacted} samples); "
        f"deleted {result.uploads_removed} abandoned upload(s); "
        f"purged {result.runs_purged} deleted run(s) and {result.projects_purged} deleted project(s); "
        f"removed {result.blobs_deleted} unused blob(s), {_human(result.bytes_freed)}"
    )


def _libpq_url(database_url: str) -> str:
    return re.sub(r"^postgresql\+\w+://", "postgresql://", database_url)


def pg_dump_command(database_url: str, dump: Path) -> tuple[list[str], dict[str, str]]:
    """`pg_dump`'s command line and the environment it adds: the password goes in PGPASSWORD, never on the
    command line, where anyone on the machine could read it in the process list."""
    from sqlalchemy.engine import URL, make_url

    url = make_url(_libpq_url(database_url))
    env = {"PGPASSWORD": url.password} if url.password else {}
    plain = URL.create(
        url.drivername, url.username, None, url.host, url.port, url.database, url.query
    ).render_as_string(hide_password=False)
    return ["pg_dump", "--format=custom", "--no-owner", f"--file={dump}", plain], env


def do_backup(out_dir: Path) -> None:
    from sqlalchemy import select

    from cosmos.db import session_scope
    from cosmos.models import Blob

    settings = _settings()
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    dump = out_dir / f"cosmos-{stamp}.dump"
    argv, env = pg_dump_command(settings.database_url, dump)
    # the dump holds users, encrypted tokens and every transcript: readable by its owner only
    old_umask = os.umask(0o077)
    try:
        try:
            subprocess.run(argv, check=True, env={**os.environ, **env})
        except FileNotFoundError:
            _fail("pg_dump not found on PATH")
        except subprocess.CalledProcessError as exc:
            _fail(f"pg_dump failed with exit code {exc.returncode}")
        blob_list = out_dir / f"blobs-{stamp}.tsv"
        with session_scope(settings.database_url) as db, blob_list.open("w") as fh:
            fh.write("sha256\tsize\tstorage_key\n")
            for blob in db.scalars(select(Blob).order_by(Blob.sha256)):
                fh.write(f"{blob.sha256}\t{blob.size}\t{blob.storage_key or ''}\n")
    finally:
        os.umask(old_umask)
    for path in (dump, blob_list):
        path.chmod(0o600)
    typer.echo(f"wrote {dump} and {blob_list}")
    if settings.storage == "disk":
        typer.echo(f"copy blobs from {settings.blob_dir} (e.g. rsync -a) to complete the backup")


@server_command()
def backup(out_dir: Annotated[Path, typer.Argument(help="Directory for the dump and blob list.")]) -> None:
    """pg_dump the database and write the list of blobs to OUT_DIR."""
    _run(do_backup, out_dir)


if __name__ == "__main__":
    app()
