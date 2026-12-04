"""`cosmos live open` and `cosmos live end`, `cosmos upload` continuing a live run, and `cosmos doctor`'s lines on
the live-run plugin (docs/specs/21-live-runs.md §4, work package 21-C)."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from typer.testing import CliRunner

from cosmos import __version__, cli
from cosmos.config import Settings


@pytest.fixture
def settings(settings: Settings) -> Settings:
    """Live runs on: a server has them off unless COSMOS_LIVE_RUNS is set (spec 20, R16)."""
    return settings.model_copy(update={"live_runs": True})


SERVER = "https://cosmos.test"
TOKEN = "cos_abcdefgh_" + "y" * 32
SLUG = "abcdefgh"
KEY = "cosk_abcdefgh_" + "k" * 32
EXPORT = re.compile(r"^export (COSMOS_LIVE_RUN|COSMOS_RUN_KEY)=([A-Za-z0-9_-]+)$")
"""The two lines ma-auto-evals' experiments/run.py reads from `cosmos live open`."""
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


@pytest.fixture
def runner() -> CliRunner:
    return CliRunner()


@pytest.fixture(autouse=True)
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COSMOS_CONFIG", str(tmp_path / "config" / "cosmos" / "config.json"))
    for var in (
        "COSMOS_URL",
        "COSMOS_TOKEN",
        "COSMOS_PROJECT",
        "COSMOS_STREAM",
        "COSMOS_LIVE_RUN",
        "COSMOS_RUN_KEY",
        "COSMOS_LIVE_ROOT",
    ):
        monkeypatch.delenv(var, raising=False)
    cli._warn_outdated.cache_clear()


def manifest_file(tmp_path: Path, **fields: Any) -> Path:
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps({"schema": "cosmos.manifest/1", "sha": "a" * 40, "branch": "main", **fields}))
    return path


def opened(**overrides: Any) -> dict[str, Any]:
    return {"run_slug": SLUG, "url": f"{SERVER}/runs/{SLUG}", "run_key": KEY} | overrides


# --- live open ------------------------------------------------------------------------------------


def test_live_open_prints_exactly_the_two_export_lines(runner: CliRunner, tmp_path: Path) -> None:
    path = manifest_file(tmp_path, project="lab")
    with respx.mock() as router:
        route = router.post(f"{SERVER}/api/live-runs").respond(201, json=opened())
        result = runner.invoke(
            cli.app,
            [
                "live",
                "open",
                "--manifest",
                str(path),
                "--samples-total",
                "36",
                "--url",
                SERVER,
                "--token",
                TOKEN,
            ],
        )
    assert result.exit_code == 0, result.output
    lines = result.stdout.splitlines()
    assert lines == [f"export COSMOS_LIVE_RUN={SLUG}", f"export COSMOS_RUN_KEY={KEY}"]
    assert [EXPORT.match(line).groups() for line in lines] == [  # type: ignore[union-attr]
        ("COSMOS_LIVE_RUN", SLUG),
        ("COSMOS_RUN_KEY", KEY),
    ]
    assert f"cosmos: live at {SERVER}/runs/{SLUG}" in result.stderr
    assert KEY not in result.stderr and TOKEN not in result.output
    request = route.calls[0].request
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"
    body = json.loads(request.content)
    assert body["manifest"]["sha"] == "a" * 40 and body["manifest"]["project"] == "lab"
    assert body["samples_total"] == 36
    assert body["client"]["plugin"] == __version__
    assert body["client"]["inspect"] == cli.inspect_version()


def test_live_open_reads_the_url_and_token_as_upload_does(
    runner: CliRunner, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cli.save_config({"url": SERVER, "token": TOKEN, "project": "lab"})
    with respx.mock() as router:
        route = router.post(f"{SERVER}/api/live-runs").respond(201, json=opened())
        result = runner.invoke(cli.app, ["live", "open", "--manifest", str(manifest_file(tmp_path))])
    assert result.exit_code == 0, result.output
    body = json.loads(route.calls[0].request.content)
    assert body["manifest"]["project"] == "lab" and "samples_total" not in body


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(403, json={"detail": "uploading to lab needs the uploader role"}),
        httpx.Response(409, json={"detail": "live runs are turned off on this server (COSMOS_LIVE_RUNS)"}),
        httpx.Response(201, json=opened(run_key="cosk_bad key with spaces")),
        httpx.Response(201, json={"run_slug": SLUG}),
        httpx.ConnectError("refused"),
    ],
    ids=["403", "409", "odd-key", "no-key", "unreachable"],
)
def test_live_open_failing_prints_nothing_on_stdout(runner: CliRunner, tmp_path: Path, answer: Any) -> None:
    with respx.mock() as router:
        route = router.post(f"{SERVER}/api/live-runs")
        if isinstance(answer, Exception):
            route.mock(side_effect=answer)
        else:
            route.mock(return_value=answer)
        result = runner.invoke(
            cli.app,
            ["live", "open", "--manifest", str(manifest_file(tmp_path)), "--url", SERVER, "--token", TOKEN],
        )
    assert result.exit_code == 1
    assert result.stdout == ""
    assert result.stderr.startswith("error: ")
    assert "cosk_bad" not in result.stderr


def test_live_open_refuses_a_manifest_with_a_secret(runner: CliRunner, tmp_path: Path) -> None:
    path = manifest_file(tmp_path, note="token " + "ghp_" + "x" * 36)
    with respx.mock(assert_all_called=False) as router:
        route = router.post(f"{SERVER}/api/live-runs").respond(201, json=opened())
        result = runner.invoke(
            cli.app, ["live", "open", "--manifest", str(path), "--url", SERVER, "--token", TOKEN]
        )
    assert result.exit_code == 1 and result.stdout == ""
    assert "secret pattern ghp_" in result.stderr and "x" * 36 not in result.stderr
    assert not route.called


def test_live_open_needs_a_readable_manifest(runner: CliRunner, tmp_path: Path) -> None:
    result = runner.invoke(cli.app, ["live", "open", "--manifest", str(tmp_path / "missing.json")])
    assert result.exit_code == 1 and result.stdout == ""
    (tmp_path / "list.json").write_text("[]")
    result = runner.invoke(cli.app, ["live", "open", "--manifest", str(tmp_path / "list.json")])
    assert result.exit_code == 1 and "must contain a JSON object" in result.stderr


# --- live end -------------------------------------------------------------------------------------


@pytest.mark.parametrize("state", [None, "cancelled", "error"])
def test_live_end_sends_the_state_with_the_run_key(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, state: str | None
) -> None:
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock() as router:
        route = router.post(f"{SERVER}/api/live-runs/{SLUG}/end").respond(200, json={"status": "running"})
        args = ["live", "end", "--url", SERVER, *(["--state", state] if state else [])]
        result = runner.invoke(cli.app, args)
    assert result.exit_code == 0, result.output
    request = route.calls[0].request
    assert request.headers["Authorization"] == f"Bearer {KEY}"
    assert json.loads(request.content) == {"state": state or "finished"}
    assert KEY not in result.output


def test_live_end_needs_both_variables(runner: CliRunner, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and "COSMOS_RUN_KEY must be set" in result.stderr
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    result = runner.invoke(cli.app, ["live", "end", "--url", SERVER, "--state", "done"])
    assert result.exit_code != 0  # not a state


@pytest.mark.parametrize(
    ("code", "hint"),
    [
        (401, "COSMOS_RUN_KEY is unknown or has expired: a key works until 24 hours after its run ends"),
        (403, "COSMOS_RUN_KEY belongs to another run, or whoever opened the run can no longer upload"),
    ],
)
def test_live_end_refused_names_the_run_key_not_the_token(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, code: int, hint: str
) -> None:
    """`live end` authenticates with the run key: logging in again cannot fix a refusal, so the hint is about
    the key."""
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock() as router:
        router.post(f"{SERVER}/api/live-runs/{SLUG}/end").respond(code, json={"detail": "refused"})
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and f"HTTP {code}: refused" in result.stderr
    assert hint in " ".join(result.stderr.split())
    assert "cosmos login" not in result.stderr and "token" not in result.stderr
    assert "k" * 32 not in result.output


@pytest.mark.parametrize(
    ("status", "said"),
    [
        ("running", f"run {SLUG} ended (finished); it is running until its files are uploaded"),
        ("queued", f"run {SLUG} is already queued, so it was left as it is"),
        ("ready", f"run {SLUG} is already ready, so it was left as it is"),
    ],
)
def test_live_end_says_what_the_run_is(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, status: str, said: str
) -> None:
    """Only a run that is still `running` waits for its files; one an upload adopted (or the sweep closed) is
    left as it is."""
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock() as router:
        router.post(f"{SERVER}/api/live-runs/{SLUG}/end").respond(200, json={"status": status})
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 0, result.output
    assert result.stdout.strip() == said


@pytest.mark.parametrize(
    ("answer", "said"),
    [
        (
            {"status": "running", "end_state": "cancelled"},
            (
                f"run {SLUG} had already ended (cancelled), so it was left as it is; it is running until "
                "its files are uploaded"
            ),
        ),
        (
            {"status": "running", "end_state": "error"},
            f"run {SLUG} ended (error); it is running until its files are uploaded",
        ),
        (  # a server that does not say what it kept
            {"status": "running"},
            f"run {SLUG} ended (error); it is running until its files are uploaded",
        ),
    ],
)
def test_live_end_says_the_state_the_run_kept(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, answer: dict[str, Any], said: str
) -> None:
    """A second end changes nothing on the server: the CLI says the state the run kept, not the one it sent."""
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock() as router:
        router.post(f"{SERVER}/api/live-runs/{SLUG}/end").respond(200, json=answer)
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER, "--state", "error"])
    assert result.exit_code == 0, result.output
    assert " ".join(result.stdout.split()) == said


@pytest.mark.parametrize("value", [KEY, TOKEN, "cosk_" + "k" * 32, "cos_" + "k" * 32])
def test_live_end_refuses_a_key_in_the_slugs_place_before_sending_it(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """The two variables swapped (or a token pasted): the value would go into the request's path, which proxies
    and access logs keep, and into the output. It is refused unquoted, and nothing is sent (R10)."""
    monkeypatch.setenv("COSMOS_LIVE_RUN", value)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock(assert_all_called=False) as router:
        route = router.post(url__regex=rf"{SERVER}/api/live-runs/.*").respond(200, json={"status": "running"})
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and not route.called
    assert (
        "COSMOS_LIVE_RUN is not a live run's slug (it looks like a key: check that COSMOS_LIVE_RUN and "
        "COSMOS_RUN_KEY are not swapped)" in " ".join(result.stderr.split())
    )
    assert "k" * 32 not in result.output and "y" * 32 not in result.output


@pytest.mark.parametrize("value", ["a b", "ABCDEFGH", "abcdefg", "abcdefghi", "abc_defg"])
def test_live_end_refuses_a_slug_of_the_wrong_shape_unquoted(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("COSMOS_LIVE_RUN", value)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock(assert_all_called=False) as router:
        route = router.post(url__regex=rf"{SERVER}/api/live-runs/.*").respond(200, json={"status": "running"})
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and not route.called
    assert (
        "COSMOS_LIVE_RUN is not a live run's slug" in result.stderr
        and "looks like a key" not in result.stderr
    )
    assert value not in result.stderr


@pytest.mark.parametrize("tail", ["\nx", " y"])  # os.environ refuses a NUL itself
def test_live_end_refuses_a_malformed_key_without_showing_it(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch, tail: str
) -> None:
    """A run key that is not `[A-Za-z0-9_-]+` (one an httpx header error would quote whole) is refused before
    anything is sent, and never shown (spec 20, R10)."""
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY + tail)
    with respx.mock(assert_all_called=False) as router:
        route = router.post(f"{SERVER}/api/live-runs/{SLUG}/end").respond(200, json={"status": "running"})
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and "COSMOS_RUN_KEY is not a run key" in result.stderr
    assert not route.called
    assert KEY not in result.output and "k" * 32 not in result.output


def test_live_end_names_a_network_error_by_its_class_only(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    with respx.mock() as router:
        router.post(f"{SERVER}/api/live-runs/{SLUG}/end").mock(
            side_effect=httpx.LocalProtocolError(f"Illegal header value b'Bearer {KEY}'")
        )
        result = runner.invoke(cli.app, ["live", "end", "--url", SERVER])
    assert result.exit_code == 1 and "cannot reach https://cosmos.test: LocalProtocolError" in result.stderr
    assert "k" * 32 not in result.output


# --- upload continues a live run ------------------------------------------------------------------


def _dry_run_manifest(runner: CliRunner, run_dir: Path, *args: str) -> dict[str, Any]:
    result = runner.invoke(cli.app, ["upload", str(run_dir), "--dry-run", "--sha", "b" * 40, *args])
    assert result.exit_code == 0, result.output
    return json.loads(result.stdout[: result.stdout.rindex("}") + 1])["manifest"]


@pytest.fixture
def run_dir(tmp_path: Path) -> Path:
    folder = tmp_path / "run"
    folder.mkdir()
    (folder / "results.json").write_text('{"results": []}')
    return folder


def test_upload_continues_the_live_run_the_manifest_names(
    runner: CliRunner, run_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert "live_run" not in _dry_run_manifest(runner, run_dir)
    monkeypatch.setenv("COSMOS_LIVE_RUN", "fromenv1")
    assert _dry_run_manifest(runner, run_dir)["live_run"] == "fromenv1"
    assert _dry_run_manifest(runner, run_dir, "--live-run", "option12")["live_run"] == "option12"
    (run_dir / "manifest.json").write_text(
        json.dumps({"schema": "cosmos.manifest/1", "live_run": "manifes1"})
    )
    assert _dry_run_manifest(runner, run_dir, "--live-run", "option12")["live_run"] == "manifes1"
    (run_dir / "manifest.json").write_text(json.dumps({"schema": "cosmos.manifest/1", "live_run": "a/b"}))
    result = runner.invoke(cli.app, ["upload", str(run_dir), "--dry-run", "--sha", "b" * 40])
    assert result.exit_code == 1 and "manifest.json's live_run is not a live run's slug" in result.stderr


def test_upload_refuses_a_live_run_that_is_not_a_slug(runner: CliRunner, run_dir: Path) -> None:
    result = runner.invoke(cli.app, ["upload", str(run_dir), "--dry-run", "--live-run", "a b"])
    assert result.exit_code == 1 and "--live-run is not a live run's slug" in result.stderr
    assert "'a b'" not in result.stderr


@pytest.mark.parametrize("where", ["option", "env", "manifest"])
def test_upload_refuses_a_run_key_as_the_live_run_without_printing_it(
    runner: CliRunner, run_dir: Path, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """A run key given as the live run is refused before anything prints it ("continuing live run ...") or the
    manifest scan names it; the refusal says where it came from and never quotes it (R10)."""
    args = []
    if where == "option":
        args, name = ["--live-run", KEY], "--live-run"
    elif where == "env":
        monkeypatch.setenv("COSMOS_LIVE_RUN", KEY)
        name = "COSMOS_LIVE_RUN"
    else:  # the manifest's own scan refuses it first, naming the pattern only
        (run_dir / "manifest.json").write_text(json.dumps({"schema": "cosmos.manifest/1", "live_run": KEY}))
        name = "manifest.json: contains something matching secret pattern cosk_"
    result = runner.invoke(cli.app, ["upload", str(run_dir), "--dry-run", "--sha", "b" * 40, *args])
    assert result.exit_code == 1
    assert (name if where == "manifest" else f"{name} is not a live run's slug (it looks like a key") in (
        result.stderr
    )
    assert "continuing live run" not in result.stderr and "k" * 32 not in result.output


# --- doctor ---------------------------------------------------------------------------------------


def _doctor_lines(runner: CliRunner) -> tuple[dict[str, str], str]:
    with respx.mock(assert_all_called=False) as router:
        router.get(f"{SERVER}/healthz").respond(
            200, json={"ok": True, "version": "2.0.0", "min_cli": "2.0.0"}
        )
        router.get(f"{SERVER}/api/whoami").respond(
            200, json={"login": "ada", "scope": "full", "project": None, "projects": []}
        )
        result = runner.invoke(cli.app, ["doctor", "--url", SERVER, "--token", TOKEN])
    lines = {}
    for line in result.stdout.splitlines()[1:]:
        status, what, text = line.split(maxsplit=2)
        lines[what] = f"{status} {text}"
    return lines, result.output


def test_doctor_says_whether_the_plugin_is_there_and_what_switches_it_on(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch
) -> None:
    lines, _ = _doctor_lines(runner)
    if cli.inspect_version() is None:
        assert lines["plugin"].startswith("ok inspect-ai is not installed")
    else:
        assert (
            lines["plugin"] == f"ok cosmos.inspect_plugin, registered with inspect-ai {cli.inspect_version()}"
        )
    assert lines["stream"] == "ok off: set COSMOS_STREAM=1 to stream evals as they run"

    monkeypatch.setenv("COSMOS_STREAM", "1")
    lines, _ = _doctor_lines(runner)
    assert lines["stream"] == "warn COSMOS_STREAM=1 but no a URL and a token: evals will not stream"
    monkeypatch.setenv("COSMOS_URL", SERVER)
    monkeypatch.setenv("COSMOS_TOKEN", TOKEN)
    lines, output = _doctor_lines(runner)
    assert lines["stream"] == "ok on: COSMOS_STREAM=1, URL from COSMOS_URL, token from COSMOS_TOKEN"
    assert TOKEN not in output

    monkeypatch.setenv("COSMOS_LIVE_RUN", SLUG)
    monkeypatch.setenv("COSMOS_RUN_KEY", KEY)
    lines, output = _doctor_lines(runner)
    assert lines["stream"] == f"ok evals here join live run {SLUG} (COSMOS_RUN_KEY is set)"
    assert KEY not in output and "k" * 32 not in output


def test_doctor_fails_on_a_run_key_in_cosmos_live_run_without_printing_it(
    runner: CliRunner, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("COSMOS_LIVE_RUN", KEY)
    monkeypatch.setenv("COSMOS_RUN_KEY", SLUG)
    lines, output = _doctor_lines(runner)
    assert lines["stream"] == (
        "fail COSMOS_LIVE_RUN is not a live run's slug (it looks like a key: check that COSMOS_LIVE_RUN and "
        "COSMOS_RUN_KEY are not swapped)"
    )
    assert "k" * 32 not in output


def test_doctor_on_an_old_inspect(runner: CliRunner, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cli, "inspect_version", lambda: "0.3.100")
    lines, _ = _doctor_lines(runner)
    assert lines["plugin"] == "warn inspect-ai 0.3.100 is older than the plugin needs (0.3.263)"


# --- the CLI-only install -------------------------------------------------------------------------


def _cli_without_server(
    *args: str, cwd: Path, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    code = (
        "import sys\n"
        f"for name in {BLOCKED!r}:\n"
        "    sys.modules[name] = None\n"
        "from cosmos.cli import app\n"
        f"app({list(args)!r}, prog_name='cosmos')\n"
    )
    base = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
    base["COSMOS_CONFIG"] = str(cwd / "config.json")
    return subprocess.run(
        [sys.executable, "-c", code],
        check=False,
        cwd=cwd,
        env=base | (env or {}),
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_cosmos_live_needs_no_server_module_and_no_inspect(tmp_path: Path) -> None:
    unreachable = "http://127.0.0.1:9"
    path = manifest_file(tmp_path)
    done = _cli_without_server(
        "live", "open", "--manifest", str(path), "--url", unreachable, "--token", TOKEN, cwd=tmp_path
    )
    assert done.returncode == 1, done.stderr
    assert done.stdout == "" and "cannot reach" in done.stderr and "Traceback" not in done.stderr

    done = _cli_without_server(
        "live",
        "end",
        "--url",
        unreachable,
        cwd=tmp_path,
        env={"COSMOS_LIVE_RUN": SLUG, "COSMOS_RUN_KEY": KEY},
    )
    assert done.returncode == 1 and "cannot reach" in done.stderr and "Traceback" not in done.stderr
    assert KEY not in done.stdout + done.stderr

    done = _cli_without_server("live", "--help", cwd=tmp_path)
    assert done.returncode == 0 and "open" in done.stdout and "end" in done.stdout

    done = _cli_without_server("doctor", "--url", unreachable, "--token", TOKEN, cwd=tmp_path)
    assert "plugin" in done.stdout and "stream" in done.stdout and "Traceback" not in done.stderr


# --- the runner's flow, end to end ----------------------------------------------------------------


def test_a_runner_opens_its_processes_join_it_ends_and_the_upload_adopts(
    runner: CliRunner,
    cosmos_server: str,
    make_user: Callable[..., Any],
    make_token: Callable[..., str],
    db: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """What ma-auto-evals' experiments/run.py does: `cosmos live open`, parse the two lines, start the evals
    with them, `cosmos live end`, then `cosmos upload` of the folder (whose manifest names the run)."""
    pytest.importorskip("inspect_ai")
    from sqlalchemy import func, select

    from cosmos.inspect_plugin import live
    from cosmos.models import LiveSample, Run

    token = make_token(make_user("uli", "uploader"))
    root = tmp_path / "run"
    root.mkdir()
    manifest = manifest_file(root, name="runner flow")
    result = runner.invoke(
        cli.app, ["live", "open", "--manifest", str(manifest), "--url", cosmos_server, "--token", token]
    )
    assert result.exit_code == 0, result.output
    exported = dict(EXPORT.match(line).groups() for line in result.stdout.splitlines())  # type: ignore[union-attr]
    assert set(exported) == {"COSMOS_LIVE_RUN", "COSMOS_RUN_KEY"}

    tests = str(Path(__file__).parent)
    child = (
        "import sys\nfrom pathlib import Path\n"
        f"sys.path.insert(0, {tests!r})\n"
        "from test_inspect_plugin import run_eval\n"
        f"print(run_eval(Path({str(root / 'cities' / 'l1')!r})).status)\n"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("COSMOS_")}
    env |= exported | {
        "COSMOS_URL": cosmos_server,
        "COSMOS_LIVE_ROOT": str(root),
        "COSMOS_CONFIG": "/nonexistent",
    }
    done = subprocess.run(
        [sys.executable, "-c", child], check=False, env=env, capture_output=True, text=True, timeout=300
    )
    assert done.returncode == 0, done.stderr
    assert exported["COSMOS_RUN_KEY"] not in done.stdout + done.stderr

    run = db.scalar(select(Run).where(Run.slug == exported["COSMOS_LIVE_RUN"]))
    assert run.status == "running" and run.live["end_state"] is None  # the process joined: it did not end it
    samples = db.scalars(select(LiveSample).where(LiveSample.run_id == run.id)).all()
    assert len(samples) == 4 and {s.state for s in samples} == {"done"}
    assert {s.eval_path.rsplit("/", 1)[0] for s in samples} == {"cities/l1"}

    monkeypatch.setenv("COSMOS_LIVE_RUN", exported["COSMOS_LIVE_RUN"])
    monkeypatch.setenv("COSMOS_RUN_KEY", exported["COSMOS_RUN_KEY"])
    result = runner.invoke(cli.app, ["live", "end", "--url", cosmos_server])
    assert result.exit_code == 0, result.output
    db.expire_all()
    assert db.scalar(select(Run).where(Run.id == run.id)).live["end_state"] == "finished"

    monkeypatch.delenv("COSMOS_LIVE_RUN")
    monkeypatch.delenv("COSMOS_RUN_KEY")
    data = json.loads(manifest.read_text()) | {"live_run": run.slug}
    manifest.write_text(json.dumps(data))
    result = runner.invoke(cli.app, ["upload", str(root), "--url", cosmos_server, "--token", token])
    assert result.exit_code == 0, result.output
    assert result.stdout.strip().endswith(f"/runs/{run.slug}")
    db.expire_all()
    assert db.scalar(select(func.count()).select_from(Run)) == 1
    assert db.scalar(select(Run.status).where(Run.id == run.id)) == "queued"
    live.LIVE.reset()
