"""Distribution (docs/specs/10-distribution.md): the CLI-only package, `cosmos --version` and `cosmos doctor`,
the minimum CLI version, the upload action and the release workflow.

The installed-wheel check itself (`uv build`, then a clean venv) runs in CI's `cli` job and the release
workflow; here the server's modules are blocked in a subprocess instead, which fails the same way when the
CLI imports one of them.
"""

from __future__ import annotations

import contextlib
import http.server
import json
import os
import re
import subprocess
import sys
import threading
import tomllib
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
import respx
import yaml
from typer.testing import CliRunner

from cosmos import MIN_CLI_VERSION, __version__, cli

ROOT = Path(__file__).resolve().parents[1]
ROLLBACK = ROOT / "tests" / "fixtures" / "rollback"
SERVER = "https://cosmos.test"
TOKEN = "cos_abcdefgh_" + "y" * 32
# Typer forces a colour terminal inside GitHub Actions, and Rich styles "-" and "-acp" separately
ANSI = re.compile(r"\x1b\[[0-9;]*m")
BLOCKED = (
    "fastapi",
    "starlette",
    "uvicorn",
    "sqlalchemy",
    "psycopg",
    "alembic",
    "pydantic",
    "pydantic_settings",
    "cryptography",
    "inspect_ai",
    "mcp",
    "jsonschema",
    "boto3",
)
"""The server's dependencies: a CLI-only install has none of them."""


@pytest.fixture
def runner() -> CliRunner:
    return CliRunner()


@pytest.fixture(autouse=True)
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "config" / "cosmos" / "config.json"))
    for var in ("COSMOS_URL", "COSMOS_TOKEN", "COSMOS_PROJECT"):
        monkeypatch.delenv(var, raising=False)
    cli._warn_outdated.cache_clear()


# --- the package split ----------------------------------------------------------------------


def _pyproject() -> dict:
    return tomllib.loads((ROOT / "pyproject.toml").read_text())


def test_base_package_is_the_cli_and_the_server_is_an_extra() -> None:
    project = _pyproject()["project"]
    assert project["name"] == "cosmos-evals"
    assert project["scripts"] == {"cosmos": "cosmos.cli:app"}
    base = {re.split(r"[\[<>=;! ]", dep, maxsplit=1)[0] for dep in project["dependencies"]}
    assert base <= {"httpx", "typer", "zipfile-zstd"}
    server = {
        re.split(r"[\[<>=;! ]", dep, maxsplit=1)[0] for dep in project["optional-dependencies"]["server"]
    }
    assert {
        "fastapi",
        "sqlalchemy",
        "psycopg",
        "alembic",
        "inspect-ai",
        "cryptography",
        "mcp",
        "jsonschema",
    } <= server
    # `uv sync` (the dev group) still installs the server, so development needs no extra flags.
    assert "cosmos-evals[server]" in _pyproject()["dependency-groups"]["dev"]


def test_the_licences_ship_with_the_package_the_app_and_the_image() -> None:
    pyproject = _pyproject()
    assert pyproject["project"]["license-files"] == ["LICENSE", "THIRD_PARTY_NOTICES.md"]
    assert "/THIRD_PARTY_NOTICES.md" in pyproject["tool"]["hatch"]["build"]["targets"]["sdist"]["include"]
    # Each self-hosted font family has its licence in web/public/, which the build copies into the app (and so
    # into the wheel and the image), and the notices name it.
    families = {"geist-sans": "Geist", "ibm-plex-mono": "IBMPlexMono", "instrument-serif": "InstrumentSerif"}
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text()
    for font in (ROOT / "web/src/assets/fonts").glob("*.woff2"):
        family = next((name for prefix, name in families.items() if font.name.startswith(prefix)), None)
        assert family, f"{font.name}: a font with no licence in web/public/licenses"
        assert (ROOT / f"web/public/licenses/OFL-{family}.txt").is_file()
        assert f"licenses/OFL-{family}.txt" in notices
    dockerfile = (ROOT / "deploy/Dockerfile").read_text()
    assert "COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/cosmos/" in dockerfile


def test_version_is_pep440_and_min_cli_is_a_release() -> None:
    assert re.fullmatch(r"\d+\.\d+\.\d+((a|b|rc)\d+)?(\.dev\d+)?", __version__)
    assert re.fullmatch(r"\d+\.\d+\.\d+", MIN_CLI_VERSION)
    assert not cli.older_than(MIN_CLI_VERSION, MIN_CLI_VERSION)


def _cli_without_server(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    """Run the CLI in a fresh interpreter in which none of the server's modules can be imported."""
    code = (
        "import sys\n"
        f"for name in {BLOCKED!r}:\n"
        "    sys.modules[name] = None\n"
        "from cosmos.cli import app\n"
        f"app({list(args)!r}, prog_name='cosmos')\n"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
    env["COSMOS_CONFIG"] = str(cwd / "config.json")
    env["GIT_CEILING_DIRECTORIES"] = str(cwd.parent)
    return subprocess.run(
        [sys.executable, "-c", code],
        check=False,
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_cli_works_without_the_server_modules(tmp_path: Path) -> None:
    version = _cli_without_server("--version", cwd=tmp_path)
    assert version.returncode == 0, version.stderr
    assert version.stdout.strip() == f"cosmos {__version__}"

    dry = _cli_without_server("upload", "--dry-run", str(ROLLBACK), cwd=tmp_path)
    assert dry.returncode == 0, dry.stderr
    assert "dry run" in (dry.stdout + dry.stderr).lower()

    helped = _cli_without_server("--help", cwd=tmp_path)
    assert helped.returncode == 0, helped.stderr
    text = ANSI.sub("", helped.stdout)
    assert "doctor" in text and "Server commands" in text


def test_file_types_and_images_import_without_the_server_modules() -> None:
    """The CLI validates images before it uploads (docs/specs/16-reports.md, 4.1): `cosmos.filetypes` and
    `cosmos.images` are standard library only."""
    code = (
        "import sys\n"
        f"for name in {BLOCKED!r}:\n"
        "    sys.modules[name] = None\n"
        "from cosmos import filetypes, images, scan\n"
        "assert '.png' in filetypes.UPLOAD_SUFFIXES and images.sniff(images.PNG_SIGNATURE) == 'png'\n"
    )
    imported = subprocess.run(
        [sys.executable, "-c", code], check=False, capture_output=True, text=True, timeout=60
    )
    assert imported.returncode == 0, imported.stderr


def test_the_agent_bridge_works_without_the_server_modules(tmp_path: Path) -> None:
    """`cosmos agent run` (docs/specs/05-agents.md) is a client command: the bridge, its ACP client and the
    templates import no server module, so it runs from the CLI-only install."""
    helped = _cli_without_server("agent", "run", "--help", cwd=tmp_path)
    assert helped.returncode == 0, helped.stderr
    text = ANSI.sub("", helped.stdout)
    assert "--acp" in text and "--exec" in text
    # it gets as far as the network: the server at port 9 does not answer
    token = "cosa_abcd1234_" + "z" * 32
    args = (
        "agent",
        "run",
        "--agent",
        "x",
        "--url",
        "http://127.0.0.1:9",
        "--token",
        token,
        "--once",
        "--exec",
    )
    tried = _cli_without_server(*args, "--", sys.executable, "-c", "print('hi')", cwd=tmp_path)
    assert tried.returncode == 1 and "Traceback" not in tried.stderr, tried.stderr
    assert "cannot reach the server" in tried.stderr
    code = (
        "import sys\n"
        f"for name in {BLOCKED!r}:\n"
        "    sys.modules[name] = None\n"
        "from cosmos.agents import acp, bridge, prompt\n"
        "assert prompt.template('triage').startswith('# Triage')\n"
    )
    imported = subprocess.run(
        [sys.executable, "-c", code], check=False, capture_output=True, text=True, timeout=60
    )
    assert imported.returncode == 0, imported.stderr


@contextlib.contextmanager
def _keys_server(items: list[dict]) -> Iterator[str]:
    """A loopback HTTP server answering `/api/whoami` (daniel, one project) and daniel's passkeys."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/api/whoami":
                body = {"login": "daniel", "project": None, "projects": [{"slug": "lab", "role": "viewer"}]}
            elif self.path == "/api/users/daniel/passkeys?project=lab":
                body = {"items": items}
            else:
                self.send_error(404)
                return
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args: object) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def test_cosmos_keys_works_without_cryptography(tmp_path: Path) -> None:
    """`cosmos keys trust`, `list` and `untrust` (spec 26 §6) need only the plain install: fingerprints come
    from hashlib, and the P-256 key is checked by hand. A key that is not exactly a P-256 key is refused."""
    vectors = json.loads((ROOT / "tests" / "fixtures" / "signing" / "vectors.json").read_text())
    key = vectors["keys"]["daniel-mac"]
    good = {"public_key": key["public_key"], "alg": -7, "name": "MacBook", "fingerprint": "ignored"}
    bad = {"public_key": key["public_key"][:-2] + "AA", "alg": -7, "name": "off the curve"}
    with _keys_server([good, bad]) as url:
        trusted = _cli_without_server(
            "keys", "trust", "daniel", key["fingerprint"], "--url", url, "--token", TOKEN, cwd=tmp_path
        )
    assert trusted.returncode == 0, trusted.stderr
    assert f"trusted {key['fingerprint']} (MacBook) for daniel on http://127.0.0.1:" in trusted.stdout
    assert "left out 1 item(s)" in trusted.stderr and "Traceback" not in trusted.stderr
    assert (tmp_path / "trusted_keys.json").stat().st_mode & 0o777 == 0o600

    listed = _cli_without_server("keys", "list", cwd=tmp_path)
    assert listed.returncode == 0 and key["fingerprint"] in listed.stdout, listed.stderr
    gone = _cli_without_server("keys", "untrust", "daniel", "--url", url, cwd=tmp_path)
    assert gone.returncode == 0 and f"untrusted {key['fingerprint']}" in gone.stdout, gone.stderr


def test_verification_says_it_needs_cryptography(tmp_path: Path) -> None:
    code = (
        "import sys\n"
        f"for name in {BLOCKED!r}:\n"
        "    sys.modules[name] = None\n"
        "from datetime import timedelta\n"
        "from cosmos import trust\n"
        "lines = []\n"
        "v = trust.Verifier('https://cosmos.example', {'run': 'r-1'}, owner='daniel',\n"
        "                   max_lifetime=timedelta(minutes=15), say=lines.append)\n"
        "assert v.off == 'signed requests are off: ' + trust.CRYPTOGRAPHY_MISSING, v.off\n"
        "assert lines == [v.off] and v.declared() == {}\n"
        "assert v.check({'id': 'x'}) == 'key not trusted'\n"
        "print(v.off)\n"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
    env["COSMOS_TRUST_FILE"] = str(tmp_path / "trusted_keys.json")
    ran = subprocess.run(
        [sys.executable, "-c", code], check=False, env=env, capture_output=True, text=True, timeout=60
    )
    assert ran.returncode == 0, ran.stderr
    assert "cosmos-evals[inspect]" in ran.stdout


@pytest.mark.parametrize("command", ["migrate", "serve", "setup-code", "create-admin", "health"])
def test_server_commands_explain_the_missing_extra(tmp_path: Path, command: str) -> None:
    args = [command, "ada"] if command == "create-admin" else [command]
    result = _cli_without_server(*args, cwd=tmp_path)
    assert result.returncode == 1
    assert "Traceback" not in result.stderr
    assert f"`cosmos {command}` is a server command" in result.stderr
    assert "pip install 'cosmos-evals[server]'" in result.stderr


def test_the_image_entrypoint_runs_every_cosmos_command(tmp_path: Path) -> None:
    """`deploy/entrypoint.sh` hands a cosmos command to `cosmos` and execs anything else as a program, so
    `docker compose run --rm web <command>` works for each command (`serve` and `worker` migrate first)."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "cosmos"
    fake.write_text('#!/bin/sh\necho "cosmos $*"\n')
    fake.chmod(0o755)
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"}

    def entrypoint(*args: str) -> subprocess.CompletedProcess[str]:
        script = str(ROOT / "deploy" / "entrypoint.sh")
        return subprocess.run(
            ["sh", script, *args], env=env, capture_output=True, text=True, timeout=30, check=False
        )

    named = (c.name or c.callback.__name__ for c in cli.app.registered_commands)
    commands = sorted(name for name in named if name not in ("serve", "worker"))
    assert "rescan" in commands and "github-sync" in commands
    for command in [*commands, "--version"]:
        ran = entrypoint(command, "--flag")
        assert ran.returncode == 0 and ran.stdout == f"cosmos {command} --flag\n", (command, ran.stderr)
    assert entrypoint("echo", "hi").stdout == "hi\n"


def test_the_spec_lists_every_server_command_and_router() -> None:
    """SPEC.md names the server commands twice (the layout block and "v2: Distribution") and the API routers
    once; they follow the code."""
    spec = (Path(__file__).parent.parent / "docs" / "SPEC.md").read_text()
    commands = sorted(
        c.name or c.callback.__name__
        for c in cli.app.registered_commands
        if c.rich_help_panel == cli.SERVER_PANEL
    )
    distribution = re.search(r"- Server commands \(([^)]*)\) are listed", spec)
    assert distribution is not None
    assert sorted(re.findall(r"`([a-z-]+)`", distribution[1])) == commands
    layout = re.search(r"server commands: (.*?)\n(?!\s+#)", spec, re.DOTALL)
    assert layout is not None
    assert sorted(re.findall(r"[a-z][a-z-]+", re.sub(r"\s*#\s*", " ", layout[1]))) == commands
    routers = re.search(r"routers: (.*?)\n    deps\.py", spec, re.DOTALL)
    assert routers is not None
    api = Path(cli.__file__).parent / "api"
    expected = {p.name for p in api.glob("*.py")} - {
        "__init__.py",
        "app.py",
        "body_limit.py",
        "deps.py",
        "shapes.py",
    }
    assert set(re.findall(r"[a-z_]+\.py", routers[1])) == expected


# --- versions -------------------------------------------------------------------------------


def test_version_option(runner: CliRunner) -> None:
    result = runner.invoke(cli.app, ["--version"])
    assert result.exit_code == 0
    assert result.stdout == f"cosmos {__version__}\n"


@pytest.mark.parametrize(
    ("version", "minimum", "older"),
    [
        ("1.9.9", "2.0.0", True),
        ("2.0.0", "2.0.0", False),
        ("2.0.0.dev0", "2.0.0", False),
        ("2.0.0rc1", "2.0.1", True),
        ("2.1", "2.0.5", False),
        ("2", "2.0.1", True),
        ("v2.3.0", "2.3.0", False),
        ("unknown", "2.0.0", False),
        ("2.0.0", "", False),
    ],
)
def test_older_than(version: str, minimum: str, older: bool) -> None:
    assert cli.older_than(version, minimum) is older


def test_old_cli_warns_once_when_the_server_wants_a_newer_one(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(cli, "__version__", "1.4.0")
    me = {"login": "ada", "projects": []}
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(200, json=me, headers={"x-cosmos-min-cli": "2.0.0"})
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN])
    assert result.exit_code == 0, result.output
    assert result.stderr.count("older than the server supports (2.0.0 or newer)") == 1
    assert cli.upgrade_hint() in result.stderr


def test_current_cli_does_not_warn(runner: CliRunner) -> None:
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(
            200, json={"login": "ada"}, headers={"x-cosmos-min-cli": MIN_CLI_VERSION}
        )
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN])
    assert result.exit_code == 0, result.output
    assert "warning" not in result.stderr


# --- doctor ---------------------------------------------------------------------------------


def _health(version: str = "2.0.0", min_cli: str = MIN_CLI_VERSION) -> dict:
    return {"ok": True, "version": version, "min_cli": min_cli}


def _whoami(**overrides) -> dict:
    who = {
        "login": "ada",
        "via": "token",
        "scope": "full",
        "project": None,
        "projects": [{"slug": "lab", "name": "Lab", "role": "uploader"}],
        "version": "2.0.0",
        "min_cli": MIN_CLI_VERSION,
    }
    return who | overrides


def _doctor(runner: CliRunner, *args: str, health=None, whoami=None, status: int = 200):
    with respx.mock(assert_all_called=False) as router:
        if isinstance(health, Exception):
            router.get(f"{SERVER}/healthz").mock(side_effect=health)
        else:
            router.get(f"{SERVER}/healthz").respond(200, json=health or _health())
        route = router.get(f"{SERVER}/api/whoami").respond(status, json=whoami or _whoami())
        result = runner.invoke(cli.app, ["doctor", *args])
        sent = route.calls[0].request.headers if route.calls else None
    return result, sent


def _lines(result) -> dict[str, str]:
    lines = {}
    for line in result.stdout.splitlines()[1:]:
        status, what, text = line.split(maxsplit=2)
        lines[what] = f"{status} {text}"
    return lines


def test_doctor_all_good(runner: CliRunner) -> None:
    result, sent = _doctor(runner, "--url", SERVER, "--token", TOKEN)
    assert result.exit_code == 0, result.output
    assert result.stdout.startswith(f"cosmos {__version__} (Python ")
    lines = _lines(result)
    assert lines["config"].startswith("ok no ")
    assert lines["server"] == f"ok {SERVER} (from the command line) runs cosmos 2.0.0"
    assert lines["token"] == "ok ada, full access, every project you can open (from the command line)"
    assert lines["project"] == "ok uploads go to lab, the only project you can upload to"
    assert sent["Authorization"] == f"Bearer {TOKEN}"
    assert sent["User-Agent"] == f"cosmos-cli/{__version__}"
    assert TOKEN not in result.output


def test_doctor_reads_the_saved_config_and_the_environment(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch
) -> None:
    cli.save_config({"url": SERVER, "token": TOKEN})
    monkeypatch.setenv("COSMOS_PROJECT", "lab")
    result, _ = _doctor(runner)
    assert result.exit_code == 0, result.output
    lines = _lines(result)
    assert lines["config"] == f"ok {cli.config_path()}"
    assert "(from the config file)" in lines["server"]
    assert "(from the config file)" in lines["token"]
    assert lines["project"] == "ok uploads go to lab (uploader)"


def test_doctor_upload_token_bound_to_a_project(runner: CliRunner) -> None:
    who = _whoami(scope="upload", project="lab")
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, whoami=who)
    assert result.exit_code == 0, result.output
    lines = _lines(result)
    assert lines["token"].startswith("ok ada, upload-only, bound to project lab")
    assert lines["project"] == "ok uploads go to lab, the token's project"

    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, "--project", "other", whoami=who)
    assert result.exit_code == 1
    assert _lines(result)["project"] == "fail other: this token uploads only to project lab"


def test_doctor_several_projects_asks_for_one(runner: CliRunner) -> None:
    projects = [
        {"slug": "lab", "name": "Lab", "role": "uploader"},
        {"slug": "evals", "name": "Evals", "role": "admin"},
        {"slug": "notes", "name": "Notes", "role": "viewer"},
    ]
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, whoami=_whoami(projects=projects))
    assert result.exit_code == 0, result.output
    assert (
        _lines(result)["project"] == "warn pass --project or set COSMOS_PROJECT: you can upload to lab, evals"
    )

    result, _ = _doctor(
        runner, "--url", SERVER, "--token", TOKEN, "--project", "notes", whoami=_whoami(projects=projects)
    )
    assert result.exit_code == 1
    assert _lines(result)["project"] == "fail notes: your role there (viewer) cannot upload"

    result, _ = _doctor(
        runner, "--url", SERVER, "--token", TOKEN, "--project", "secret", whoami=_whoami(projects=projects)
    )
    assert result.exit_code == 1
    assert _lines(result)["project"] == "fail cannot open project secret (projects: lab, evals, notes)"


def test_doctor_viewer_only_cannot_upload(runner: CliRunner) -> None:
    who = _whoami(projects=[{"slug": "lab", "name": "Lab", "role": "viewer"}])
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, whoami=who)
    assert result.exit_code == 1
    assert _lines(result)["project"].startswith("fail you cannot upload to any project")
    assert "1 check(s) failed" in result.stderr


def test_doctor_rejected_token(runner: CliRunner) -> None:
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, status=401, whoami={"detail": "nope"})
    assert result.exit_code == 1
    assert _lines(result)["token"] == "fail the server refuses the token from the command line (HTTP 401)"
    assert "project" not in _lines(result)
    assert TOKEN not in result.output


def test_doctor_unreachable_server(runner: CliRunner) -> None:
    result, sent = _doctor(runner, "--url", SERVER, "--token", TOKEN, health=httpx.ConnectError("refused"))
    assert result.exit_code == 1
    assert _lines(result)["server"].startswith(f"fail cannot reach {SERVER} (from the command line)")
    assert sent is None  # the token is never sent to a server that did not answer


def test_doctor_not_a_cosmos_server(runner: CliRunner) -> None:
    result, sent = _doctor(runner, "--url", SERVER, "--token", TOKEN, health={"hello": "world"})
    assert result.exit_code == 1
    assert "does not answer like a cosmos server" in _lines(result)["server"]
    assert sent is None


def test_doctor_old_cli_and_old_server(runner: CliRunner, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cli, "__version__", "1.0.0")
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, health=_health("2.3.0", "2.1.0"))
    assert result.exit_code == 0, result.output
    assert _lines(result)["server"] == (
        f"warn {SERVER} runs cosmos 2.3.0, which wants CLI 2.1.0 or newer: {cli.upgrade_hint()}"
    )

    monkeypatch.setattr(cli, "__version__", __version__)
    with respx.mock() as router:
        router.get(f"{SERVER}/healthz").respond(200, json={"ok": True})
        router.get(f"{SERVER}/api/whoami").respond(404, json={"detail": "Not Found"})
        result = runner.invoke(cli.app, ["doctor", "--url", SERVER, "--token", TOKEN])
    assert result.exit_code == 0, result.output
    lines = _lines(result)
    assert lines["server"].startswith("warn") and "too old to tell its version" in lines["server"]
    assert lines["token"] == "warn the server is too old to say whose token this is"


class _Installed:
    """A stand-in for the cosmos-evals distribution, with the direct_url.json an installer wrote (or none)."""

    def __init__(self, direct_url: str | None) -> None:
        self.direct_url = direct_url

    def read_text(self, name: str) -> str | None:
        return self.direct_url if name == "direct_url.json" else None


@pytest.mark.parametrize(
    ("direct_url", "hint"),
    [
        (None, cli.UPGRADE_HINT),
        ("not json", cli.UPGRADE_HINT),
        (
            json.dumps(
                {"url": "https://files.example/cosmos_evals-2.0.0-py3-none-any.whl", "archive_info": {}}
            ),
            cli.UPGRADE_HINT,
        ),
        (
            json.dumps(
                {
                    "url": "https://github.com/Danhelo/cosmos",
                    "vcs_info": {"vcs": "git", "requested_revision": "v2.0.0", "commit_id": "0" * 40},
                }
            ),
            'uv tool install --force "cosmos-evals @ git+https://github.com/Danhelo/cosmos", or pip install -U '
            + '"cosmos-evals @ git+https://github.com/Danhelo/cosmos"',
        ),
        (
            json.dumps({"url": "file:///home/me/cosmos", "dir_info": {"editable": True}}),
            "update the checkout it runs from (file:///home/me/cosmos)",
        ),
    ],
    ids=["pypi-no-record", "unreadable", "wheel-url", "git", "checkout"],
)
def test_upgrade_hint_fits_how_the_cli_was_installed(
    monkeypatch: pytest.MonkeyPatch, direct_url: str | None, hint: str
) -> None:
    monkeypatch.setattr(cli.importlib.metadata, "distribution", lambda name: _Installed(direct_url))
    assert cli.upgrade_hint() == hint


def test_upgrade_hint_without_the_distribution(monkeypatch: pytest.MonkeyPatch) -> None:
    def missing(name: str) -> None:
        raise cli.importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(cli.importlib.metadata, "distribution", missing)
    assert cli.upgrade_hint() == cli.UPGRADE_HINT


def test_doctor_without_url_or_token(runner: CliRunner) -> None:
    result = runner.invoke(cli.app, ["doctor"])
    assert result.exit_code == 1
    assert _lines(result)["server"].startswith("fail no server URL")

    with respx.mock() as router:
        router.get(f"{SERVER}/healthz").respond(200, json=_health())
        result = runner.invoke(cli.app, ["doctor", "--url", SERVER])
    assert result.exit_code == 1
    assert _lines(result)["token"].startswith("fail no API token")


@pytest.mark.skipif(os.name != "posix", reason="file modes")
def test_doctor_warns_about_a_readable_config(runner: CliRunner) -> None:
    path = cli.save_config({"url": SERVER, "token": TOKEN})
    path.chmod(0o644)
    result, _ = _doctor(runner)
    assert _lines(result)["config"].startswith(f"warn {path} can be read by other users (mode 644)")


def test_doctor_unreadable_config(runner: CliRunner) -> None:
    path = cli.config_path()
    path.parent.mkdir(parents=True)
    path.write_text("{not json")
    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN)
    assert result.exit_code == 1
    lines = _lines(result)
    assert lines["config"].startswith(f"fail cannot read {path}")
    assert lines["token"].startswith("ok ada")
    # Every check still reports (the file is not read again), and the summary counts the one failure.
    assert lines["project"] == "ok uploads go to lab, the only project you can upload to"
    assert result.stderr == "error: 1 check(s) failed\n"

    result, _ = _doctor(runner, "--url", SERVER, "--token", TOKEN, "--project", "lab")
    assert _lines(result)["project"] == "ok uploads go to lab (uploader)"


# --- the upload action and the release workflow ---------------------------------------------


def _yaml(path: str) -> dict:
    return yaml.safe_load((ROOT / path).read_text())


def test_action_contract() -> None:
    action = _yaml("action/action.yml")
    assert set(action["inputs"]) == {
        "run-dir",
        "url",
        "project",
        "name",
        "pr",
        "sha",
        "token",
        "cosmos-version",
    }
    assert action["inputs"]["run-dir"]["required"] is True
    assert not any(spec.get("required") for name, spec in action["inputs"].items() if name != "run-dir")
    assert set(action["outputs"]) == {"run-url"}
    assert action["runs"]["using"] == "composite"
    steps = action["runs"]["steps"]
    for step in steps:
        # Inputs reach the scripts through env only, so an input cannot inject shell.
        assert "${{" not in step.get("run", ""), step.get("name")
        if "uses" in step:
            assert re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", step["uses"]), step["uses"]
    upload = next(step for step in steps if step.get("id") == "upload")
    assert upload["env"]["INPUT_TOKEN"] == "${{ inputs.token }}"
    assert 'uv tool install --force "cosmos-evals==$version"' in (ROOT / "action/install.sh").read_text()
    for script in ("install.sh", "upload.sh"):
        path = ROOT / "action" / script
        assert os.access(path, os.X_OK), script
        assert subprocess.run(["bash", "-n", str(path)], check=False, capture_output=True).returncode == 0


def test_action_test_workflow_uses_the_local_action_with_a_token() -> None:
    workflow = _yaml(".github/workflows/action-test.yml")
    steps = workflow["jobs"]["action"]["steps"]
    uses = [step for step in steps if step.get("uses") == "./action"]
    assert len(uses) == 2
    assert uses[0]["with"]["token"] == "${{ steps.token.outputs.token }}"
    assert "token" not in uses[1]["with"]
    assert workflow["permissions"] == {"contents": "read"}


def _workflows() -> dict[str, dict]:
    return {
        path.name: _yaml(f".github/workflows/{path.name}")
        for path in (ROOT / ".github/workflows").glob("*.yml")
    }


def test_every_workflow_pins_its_actions_and_keeps_expressions_out_of_shell() -> None:
    """Third-party actions by full commit SHA; inputs reach shell through env only; each job least-privilege."""
    for name, workflow in _workflows().items():
        if set(workflow[True]) != {
            "workflow_call"
        }:  # only a reusable workflow's caller grants its permissions
            assert workflow["permissions"] == {"contents": "read"}, name
        for job_name, job in workflow["jobs"].items():
            for step in job.get("steps", []):
                assert "${{" not in step.get("run", ""), f"{name}: {job_name}: {step.get('name')}"
                uses = step.get("uses", "")
                if uses and not uses.startswith("./"):
                    assert re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", uses), f"{name}: {uses}"
            if "uses" not in job:  # a called workflow's jobs set their own
                assert "timeout-minutes" in job, f"{name}: {job_name}"


def test_ci_runs_once_per_commit_and_tests_every_python() -> None:
    ci = _yaml(".github/workflows/ci.yml")
    assert ci[True]["push"] == {"branches": ["main"]}
    assert "pull_request" in ci[True]
    # a newer push cancels a pull request's older run; main's runs always finish
    assert ci["concurrency"]["cancel-in-progress"] == "${{ github.event_name == 'pull_request' }}"
    jobs = ci["jobs"]
    lint = _runs(jobs["lint"])
    assert "ruff check src tests scripts" in lint and "ruff format --check ." in lint
    python = jobs["python"]
    supported = [
        c.rsplit(" :: ", 1)[1] for c in _pyproject()["project"]["classifiers"] if "Python :: 3." in c
    ]
    assert python["strategy"]["matrix"]["python"] == supported == ["3.11", "3.12", "3.13"]
    assert python["timeout-minutes"] >= 25
    assert "pytest -q --tb=short --durations=10 -n auto" in _runs(python)
    assert "COSMOS_TEST_DATABASE_URL" in python["env"]
    assert "npm run lint" in _runs(jobs["web"])
    assert "scripts/e2e_checks.sh" in _runs(jobs["e2e"])
    assert jobs["browser"]["strategy"]["matrix"]["check"] == [
        "kit",
        "contrast",
        "reading",
        "routes",
        "print",
    ]
    # motion, the longest, is one job per configuration
    assert jobs["browser"]["strategy"]["matrix"]["include"] == [
        {"check": "motion", "configs": name} for name in ("light-1280", "dark-1280", "light-390", "dark-390")
    ]
    assert '--configs "$CONFIGS"' in _runs(jobs["browser"])
    assert 'scripts/browser_checks/$CHECK.cjs" --dist web/dist-mock' in _runs(jobs["browser"])
    assert re.fullmatch(r"\d+\.\d+\.\d+", jobs["browser"]["env"]["PLAYWRIGHT_VERSION"])


def test_pytest_is_strict_and_times_out() -> None:
    options = _pyproject()["tool"]["pytest"]["ini_options"]
    assert {"--strict-markers", "--strict-config"} <= set(options["addopts"])
    assert options["timeout"] > 0
    assert "error::DeprecationWarning:cosmos" in options["filterwarnings"]
    dev = _pyproject()["dependency-groups"]["dev"]
    assert any(d.startswith("pytest-timeout") for d in dev) and any(d.startswith("pytest-xdist") for d in dev)


def test_compat_opens_an_issue_when_the_weekly_run_fails() -> None:
    compat = _yaml(".github/workflows/compat.yml")
    assert compat[True]["schedule"]
    report = compat["jobs"]["report"]
    assert report["needs"] == ["latest"] and report["permissions"] == {"issues": "write"}
    assert "failure()" in report["if"] and "schedule" in report["if"]
    runs = _runs(compat["jobs"]["latest"])
    for fixture in ("swarm", "swarm-0.3", "swarm-0.4"):
        assert f"--swarm tests/fixtures/{fixture} " in runs + " "


def test_the_server_extra_takes_a_range_of_inspect_releases() -> None:
    server = _pyproject()["project"]["optional-dependencies"]["server"]
    [inspect] = [d for d in server if d.startswith("inspect-ai")]
    assert "==" not in inspect and ">=" in inspect and "<" in inspect
    assert inspect.split(">=")[1].split(",")[0] in (ROOT / "docs/compatibility.md").read_text()


def _runs(job: dict) -> str:
    return "\n".join(step.get("run", "") for step in job["steps"])


def test_release_publishes_with_trusted_publishing_and_moves_the_major_tag() -> None:
    workflow = _yaml(".github/workflows/release.yml")
    # PyYAML reads the `on` key as True.
    assert workflow[True]["push"]["tags"] == ["v*.*.*"]
    jobs = workflow["jobs"]
    assert jobs["pypi"]["permissions"] == {"id-token": "write"}
    assert jobs["pypi"]["environment"]["name"] == "pypi"
    # PyPA's action publishes with trusted publishing and PEP 740 attestations (its defaults).
    publish = jobs["pypi"]["steps"][-1]
    assert publish["uses"].split("@")[0] == "pypa/gh-action-pypi-publish"
    assert publish["with"] == {"packages-dir": "dist/"}
    assert "secrets." not in json.dumps(jobs["pypi"])  # no stored PyPI token
    assert jobs["major-tag"]["needs"] == ["check", "image", "pypi"]
    assert jobs["major-tag"]["if"] == "needs.check.outputs.newest == 'true'"
    assert jobs["major-tag"]["permissions"] == {"contents": "write"}
    # Everything else in the workflow stays read-only.
    assert workflow["permissions"] == {"contents": "read"}


def test_release_publishes_nothing_until_every_check_passed() -> None:
    """The tag check and the whole of CI gate the image and the package alike: a forgotten version bump or a
    red check publishes neither, and the package goes out only once the image did."""
    jobs = _yaml(".github/workflows/release.yml")["jobs"]
    check = _runs(jobs["check"])
    assert "__version__" in check and "CHANGELOG.md" in check and "exit 1" in check
    assert jobs["tests"]["uses"] == "./.github/workflows/ci.yml"
    assert "workflow_call" in _yaml(".github/workflows/ci.yml")[True]
    assert jobs["build"]["needs"] == ["check", "tests"]
    assert jobs["image"]["needs"] == ["check", "tests", "build"]
    assert jobs["pypi"]["needs"] == ["check", "build", "image"]
    assert jobs["pypi"]["if"] == "needs.check.outputs.release == 'true'"


def test_release_image_tags() -> None:
    """X.Y.Z always; X.Y, X and latest only for the newest stable release of its major version; nothing pushed
    by a run by hand, which only builds."""
    image = _yaml(".github/workflows/release.yml")["jobs"]["image"]
    steps = {
        step.get("id") or step.get("name") or step["uses"].split("@")[0]: step for step in image["steps"]
    }
    tags = steps["meta"]["with"]["tags"].strip().splitlines()
    newest = "enable=${{ needs.check.outputs.newest == 'true' }}"
    assert tags == [
        "type=pep440,pattern={{version}}",
        f"type=pep440,pattern={{{{major}}}}.{{{{minor}}}},{newest}",
        f"type=pep440,pattern={{{{major}}}},{newest}",
        "type=sha,format=short,enable=${{ needs.check.outputs.release != 'true' }}",
    ]
    assert steps["meta"]["with"]["flavor"].strip() == "latest=${{ needs.check.outputs.newest == 'true' }}"
    assert steps["Build and push"]["with"]["push"] == "${{ needs.check.outputs.release == 'true' }}"
    assert steps["docker/login-action"]["if"] == "needs.check.outputs.release == 'true'"
    # Only a stable tag (no pre-release part) can be the newest of its major version.
    check = _runs(_yaml(".github/workflows/release.yml")["jobs"]["check"])
    assert r"^v([0-9]+)\.[0-9]+\.[0-9]+$" in check and "sort -V" in check


def test_only_the_publish_step_can_mint_the_pypi_token() -> None:
    """Building runs third-party code (the build backend, the CLI's dependencies), so it happens in a job
    without `id-token`; the publishing job only downloads the files and uploads them."""
    jobs = _yaml(".github/workflows/release.yml")["jobs"]
    minting = [name for name, job in jobs.items() if "id-token" in (job.get("permissions") or {})]
    assert minting == ["pypi"]
    build = _runs(jobs["build"])
    assert "uv build" in build and "uv pip install" in build and "cosmos upload --dry-run" in build
    assert "cp -R web/dist src/cosmos/web" in build  # the server extra serves the pages too
    publish = jobs["pypi"]["steps"]
    assert [step.get("uses", "").split("@")[0] for step in publish] == [
        "actions/download-artifact",
        "pypa/gh-action-pypi-publish",
    ]
    assert not any("run" in step for step in publish)
    for job in jobs.values():
        for step in job.get("steps", []):
            if "uses" in step:
                assert re.fullmatch(r"[\w./-]+@[0-9a-f]{40}", step["uses"]), step["uses"]


def test_the_upload_workflow_installs_the_newest_release_by_default() -> None:
    install = next(
        step
        for step in _yaml(".github/workflows/upload.yml")["jobs"]["upload"]["steps"]
        if step.get("name") == "Install the cosmos CLI"
    )["run"]
    assert "git ls-remote --tags --refs" in install and "sort -V" in install
    assert 'COSMOS_REF="${COSMOS_REF:-main}"' in install  # before the first release


def test_changelog_has_the_current_release() -> None:
    changelog = (ROOT / "CHANGELOG.md").read_text()
    release = re.sub(r"\.dev\d+$", "", __version__)
    assert re.search(rf"^## \[{re.escape(release)}\]", changelog, re.MULTILINE)
    assert "### Deploy notes" in changelog
