"""CLI tests: the server is mocked with respx; run dirs are small copies of the mock fixture."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from inspect_ai.log import read_eval_log, write_eval_log
from support import images
from typer.testing import CliRunner

from cosmos import cli, filetypes, scan

ZSTD = 93  # zipfile compression type of Inspect's .eval members
FIXTURE = Path(__file__).parent / "fixtures" / "mockrun"
SERVER = "https://cosmos.test"
TOKEN = "cos_abcdefgh_" + "x" * 32
FAKE_KEY = "sk-ant-" + "A1b2C3d4" * 6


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
        "GITHUB_REF",
        "GITHUB_HEAD_REF",
        "GITHUB_TOKEN",
        "GH_TOKEN",
    ):
        monkeypatch.delenv(var, raising=False)
    nogit = tmp_path / "nogit"
    nogit.mkdir()
    monkeypatch.chdir(nogit)
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path))


@pytest.fixture
def run_dir(tmp_path: Path) -> Path:
    """One scenario with two conditions plus their results files."""
    dest = tmp_path / "run"
    for cond in ("baseline", "l0"):
        shutil.copytree(FIXTURE / "mfa_rumor" / cond, dest / "mfa_rumor" / cond)
        shutil.copy(FIXTURE / f"results-mfa_rumor-{cond}.json", dest)
    return dest


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _mock_server(
    router: respx.MockRouter, missing: list[str] | None = None, same_as: dict[str, str] | None = None
) -> dict[str, list]:
    calls: dict[str, list] = {"create": [], "put": [], "finish": []}

    def create(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls["create"].append(body)
        hashes = sorted({f["sha256"] for f in body["files"]})
        return httpx.Response(
            201,
            json={
                "run_slug": "abcd2345",
                "missing": hashes if missing is None else missing,
                "url": f"{SERVER}/runs/abcd2345",
                "same_as": same_as,
            },
        )

    def put(request: httpx.Request, sha: str) -> httpx.Response:
        data = request.read()
        assert hashlib.sha256(data).hexdigest() == sha
        calls["put"].append(sha)
        return httpx.Response(204)

    def finish(request: httpx.Request) -> httpx.Response:
        calls["finish"].append(True)
        return httpx.Response(
            200, json={"run_slug": "abcd2345", "status": "queued", "url": f"{SERVER}/runs/abcd2345"}
        )

    router.post(f"{SERVER}/api/uploads").mock(side_effect=create)
    router.put(url__regex=rf"{SERVER}/api/uploads/abcd2345/blobs/(?P<sha>[0-9a-f]{{64}})").mock(
        side_effect=put
    )
    router.post(f"{SERVER}/api/uploads/abcd2345/finish").mock(side_effect=finish)
    return calls


def _upload(runner: CliRunner, run_dir: Path, *extra: str):
    return runner.invoke(cli.app, ["upload", str(run_dir), "--url", SERVER, "--token", TOKEN, *extra])


# --- upload ---------------------------------------------------------------------------------


def test_upload_happy_path(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "manifest.json").write_text(json.dumps({"sha": "20c9798abc", "branch": "feat", "pr": 22}))
    (run_dir / "notes.txt").write_text("not uploaded")
    with respx.mock(assert_all_called=True) as router:
        calls = _mock_server(router)
        result = _upload(runner, run_dir, "--name", "my run")
        assert router.calls[0].request.headers["Authorization"] == f"Bearer {TOKEN}"

    assert result.exit_code == 0, result.output
    assert result.stdout.strip() == f"{SERVER}/runs/abcd2345"
    body = calls["create"][0]
    assert body["manifest"]["sha"] == "20c9798abc"
    assert body["manifest"]["pr"] == 22
    assert body["manifest"]["name"] == "my run"
    paths = {f["path"] for f in body["files"]}
    assert "notes.txt" not in paths
    assert "manifest.json" in paths
    assert "results-mfa_rumor-l0.json" in paths
    evals = sorted(run_dir.rglob("*.eval"))
    assert {e.relative_to(run_dir).as_posix() for e in evals} <= paths
    for f in body["files"]:
        assert f["sha256"] == _sha(run_dir / f["path"])
        assert f["size"] == (run_dir / f["path"]).stat().st_size
    assert sorted(calls["put"]) == sorted({f["sha256"] for f in body["files"]})
    assert calls["finish"] == [True]


def test_upload_only_sends_missing_blobs(runner: CliRunner, run_dir: Path) -> None:
    only = _sha(run_dir / "results-mfa_rumor-l0.json")
    with respx.mock() as router:
        calls = _mock_server(router, missing=[only])
        result = _upload(runner, run_dir, "--sha", "abc1234")
    assert result.exit_code == 0, result.output
    assert calls["put"] == [only]
    assert "1 of 4 blob(s)" in result.stderr


def test_uploading_the_same_files_again_says_so_and_goes_ahead(runner: CliRunner, run_dir: Path) -> None:
    same = {"slug": "zzzz9999", "url": f"{SERVER}/runs/zzzz9999"}
    with respx.mock(assert_all_called=False) as router:
        calls = _mock_server(router, missing=[], same_as=same)
        result = _upload(runner, run_dir, "--sha", "abc1234")
    assert result.exit_code == 0, result.output
    assert f"run zzzz9999 already has exactly these files ({SERVER}/runs/zzzz9999)" in result.stderr
    assert calls["finish"] == [True]  # a CI job that uploads the same folder twice still works


def test_a_folder_without_inspect_logs_is_uploaded_with_a_warning(runner: CliRunner, tmp_path: Path) -> None:
    folder = tmp_path / "notinspect"
    folder.mkdir()
    (folder / "hello.json").write_text('{"hello": "world"}')
    with respx.mock() as router:
        _mock_server(router)
        result = _upload(runner, folder, "--sha", "abc1234")
    assert result.exit_code == 0, result.output
    assert "warning: no Inspect logs" in result.stderr and "no samples" in result.stderr


def test_options_override_manifest(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "manifest.json").write_text(
        json.dumps({"sha": "aaaa111", "branch": "x", "pr": 1, "epochs": 2})
    )
    with respx.mock() as router:
        calls = _mock_server(router)
        result = _upload(runner, run_dir, "--pr", "7", "--sha", "bbbb222", "--branch", "y")
    assert result.exit_code == 0, result.output
    manifest = calls["create"][0]["manifest"]
    assert (manifest["pr"], manifest["sha"], manifest["branch"], manifest["epochs"]) == (7, "bbbb222", "y", 2)


def _git(cwd: Path, *args: str) -> str:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@t",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@t",
    }
    return subprocess.run(
        ["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True
    ).stdout.strip()


@pytest.fixture
def unversioned_logs(monkeypatch: pytest.MonkeyPatch) -> None:
    """The run's logs name no git commit (``eval.revision``), as when Inspect ran outside a checkout."""
    monkeypatch.setattr(cli, "log_revision", lambda logs: None)


@pytest.mark.usefixtures("unversioned_logs")
def test_git_fallback_without_manifest(
    runner: CliRunner, run_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "feature/x")
    (repo / "a.txt").write_text("a")
    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-q", "-m", "add the thing")
    head = _git(repo, "rev-parse", "HEAD")
    monkeypatch.chdir(repo)
    monkeypatch.setenv("GITHUB_REF", "refs/pull/31/merge")

    with respx.mock() as router:
        calls = _mock_server(router)
        result = _upload(runner, run_dir)
    assert result.exit_code == 0, result.output
    manifest = calls["create"][0]["manifest"]
    assert manifest["sha"] == head
    assert manifest["branch"] == "feature/x"
    assert manifest["message"] == "add the thing"
    assert manifest["dirty"] is False
    assert manifest["pr"] == 31


def test_git_fallback_skips_commit_details_for_another_sha(
    runner: CliRunner, run_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    (repo / "a.txt").write_text("a")
    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-q", "-m", "local head")
    head = _git(repo, "rev-parse", "HEAD")
    monkeypatch.chdir(repo)

    with respx.mock() as router:
        calls = _mock_server(router)
        assert _upload(runner, run_dir, "--sha", "20c9798").exit_code == 0
        assert _upload(runner, run_dir, "--sha", head[:7]).exit_code == 0
    other, same = (c["manifest"] for c in calls["create"])
    assert other["sha"] == "20c9798"
    # the checkout's branch, message and dirty flag describe another commit
    assert "branch" not in other and "message" not in other and "dirty" not in other
    assert (same["sha"], same["message"], same["dirty"]) == (head[:7], "local head", False)


@pytest.mark.usefixtures("unversioned_logs")
def test_no_git_no_manifest_warns(runner: CliRunner, run_dir: Path) -> None:
    result = _upload(runner, run_dir, "--dry-run")
    assert result.exit_code == 0, result.output
    assert "no commit sha" in result.stderr


LOG_SHA, LOG_ORIGIN = "6560a1f", "https://github.com/wlanderson0/ma-auto-evals"
"""The git revision every mockrun log records."""
INSPECT_LOGS = Path(__file__).parent / "fixtures" / "inspect"


def test_sha_and_origin_from_the_logs(runner: CliRunner, run_dir: Path) -> None:
    result = _upload(runner, run_dir, "--dry-run")
    assert result.exit_code == 0, result.output
    manifest = json.loads(result.stdout[: result.stdout.rindex("}") + 1])["manifest"]
    assert manifest["schema"] == "cosmos.manifest/2"
    assert (manifest["sha"], manifest["origin"]) == (LOG_SHA, LOG_ORIGIN)
    # Inspect's own version, and ma-auto-evals' solver (`orbit_audit/audit_solver`), whose version it does not record
    assert manifest["framework"] == [{"name": "inspect_ai", "version": "0.3.263"}, {"name": "orbit_audit"}]
    assert "no commit sha" not in result.stderr


def test_frameworks_name_the_packages_of_the_solvers_a_log_ran(tmp_path: Path) -> None:
    swarm = next((FIXTURE.parent / "swarm").glob("*.eval"))
    as_json = tmp_path / "swarm.json"
    write_eval_log(read_eval_log(str(swarm)), str(as_json), format="json")
    expected = [{"name": "inspect_ai", "version": "0.3.286"}, {"name": "inspect_swarm"}]
    assert cli.log_frameworks([swarm]) == expected
    assert cli.log_frameworks([as_json]) == expected
    # built-in solvers name no package; a package Inspect recorded keeps its version
    assert cli.log_frameworks(sorted(INSPECT_LOGS.glob("*.eval"))) == [
        {"name": "inspect_ai", "version": "0.3.263"}
    ]


def test_logs_revision_loses_to_options_and_manifest(runner: CliRunner, run_dir: Path) -> None:
    explicit = _upload(runner, run_dir, "--dry-run", "--sha", "abc1234")
    assert '"sha": "abc1234"' in explicit.stdout and LOG_ORIGIN not in explicit.stdout
    (run_dir / "manifest.json").write_text(json.dumps({"schema": "cosmos.manifest/1", "sha": "20c9798"}))
    declared = _upload(runner, run_dir, "--dry-run")
    assert '"sha": "20c9798"' in declared.stdout and '"cosmos.manifest/1"' in declared.stdout


def test_logs_that_disagree_give_no_sha(
    runner: CliRunner, run_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shutil.copy(next(INSPECT_LOGS.glob("*.eval")), run_dir / "other.eval")  # another repository's commit
    assert cli.log_revision(sorted(run_dir.rglob("*.eval"))) is None
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    (repo / "a.txt").write_text("a")
    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-q", "-m", "local head")
    monkeypatch.chdir(repo)
    result = _upload(runner, run_dir, "--dry-run")
    assert f'"sha": "{_git(repo, "rev-parse", "HEAD")}"' in result.stdout  # then git, as before


def test_log_revision_rules(tmp_path: Path) -> None:
    logs = sorted(FIXTURE.rglob("*.eval"))
    assert cli.log_revision(logs) == {"sha": LOG_SHA, "origin": LOG_ORIGIN}
    assert cli.log_revision([]) is None
    plain = tmp_path / "results.json"
    plain.write_text("{}")
    assert cli.log_revision([*logs, plain]) is None  # a log without a revision: no agreement
    assert cli._without_userinfo("https://user:tok@github.com/o/r") == "https://github.com/o/r"
    assert cli._without_userinfo("git@github.com:o/r.git") == "git@github.com:o/r.git"


def test_upload_a_single_log(runner: CliRunner) -> None:
    log = next(INSPECT_LOGS.glob("*.eval"))
    with respx.mock() as router:
        calls = _mock_server(router)
        result = _upload(runner, log, "--pr", "5")
    assert result.exit_code == 0, result.output
    body = calls["create"][0]
    assert [f["path"] for f in body["files"]] == [log.name]
    assert body["manifest"]["pr"] == 5 and body["manifest"]["sha"]
    assert body["manifest"]["origin"] == "https://github.com/danhelo/cosmos"


def test_single_file_must_be_a_log(runner: CliRunner, run_dir: Path, tmp_path: Path) -> None:
    results = _upload(runner, run_dir / "results-mfa_rumor-l0.json", "--dry-run")
    assert results.exit_code == 1 and "not an Inspect log" in results.stderr
    other = tmp_path / "notes.html"
    other.write_text("<p>hi</p>")
    assert "not an Inspect log" in _upload(runner, other, "--dry-run").stderr


def test_dry_run_makes_no_requests(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / ".DS_Store").write_bytes(b"\0")
    with respx.mock(assert_all_mocked=True) as router:
        result = runner.invoke(cli.app, ["upload", str(run_dir), "--dry-run", "--sha", "abc1234"])
        assert not router.calls
    assert result.exit_code == 0, result.output
    assert '"sha": "abc1234"' in result.stdout
    assert "results-mfa_rumor-baseline.json" in result.stdout
    assert "skipped     .DS_Store" in result.stdout
    assert "dry run" in result.stderr


@pytest.mark.parametrize(
    ("filename", "content", "label"),
    [
        ("results-x.json", json.dumps({"note": FAKE_KEY}), "sk-ant-"),
        ("results-y.json", '{"k": "sk-or-v1-' + "f" * 40 + '"}', "sk-or-v1-"),
        ("findings.json", '{"k": "sk-proj_' + "Z" * 30 + '"}', "sk-…"),
        ("mfa_rumor/report.html", "<p>AKIA" + "ABCDEFGHIJKLMNOP" + "</p>", "AKIA…"),
        ("r.json", '{"t": "ghp_' + "q" * 36 + '"}', "ghp_"),
        ("r.json", '{"t": "github_pat_' + "q" * 50 + '"}', "github_pat_"),
    ],
)
def test_secret_in_file_aborts_without_printing_it(
    runner: CliRunner, run_dir: Path, filename: str, content: str, label: str
) -> None:
    target = run_dir / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content)
    secret = content.split('"')[-2] if '"' in content else content[3:-4]
    with respx.mock(assert_all_called=False) as router:
        _mock_server(router)
        result = _upload(runner, run_dir)
        assert not router.calls
    assert result.exit_code == 1
    assert filename in result.stderr
    assert label in result.stderr
    assert secret not in result.output
    assert secret[8:] not in result.output


def test_secret_straddling_chunk_boundary(run_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scan, "CHUNK", 64)
    target = run_dir / "results-big.json"
    target.write_text(json.dumps({"pad": "p" * 50, "k": FAKE_KEY}))
    assert cli.scan_for_secrets(target) == "pattern sk-ant-"


def test_secret_inside_eval_log_is_refused(run_dir: Path) -> None:
    """.eval logs are zips with zstd members: they are scanned after decompression."""
    log = run_dir / "mfa_rumor" / "extra.eval"
    with zipfile.ZipFile(log, "w") as archive:
        archive.writestr("_journal/start.json", "{}")
        archive.writestr(
            zipfile.ZipInfo("samples/1_epoch_1.json"),
            json.dumps({"messages": [{"content": "my key is sk-or-v1-" + "a" * 40}]}),
            compress_type=ZSTD,
        )
    with pytest.raises(cli.CliError, match=r"extra\.eval: .*sk-or-v1- \(in samples/1_epoch_1\.json\)") as err:
        cli.collect_files(run_dir)
    assert "a" * 40 not in str(err.value)


def test_manifest_with_a_secret_is_refused(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "manifest.json").write_text(json.dumps({"sha": "abc1234", "argv": ["--key", FAKE_KEY]}))
    result = _upload(runner, run_dir, "--dry-run")
    assert result.exit_code == 1
    assert "manifest" in result.stderr and FAKE_KEY not in result.output


@pytest.mark.parametrize("filename", [".env.json", "server.pem", "api_key.html", "openai-key.html"])
def test_secret_looking_names_abort_or_skip(runner: CliRunner, run_dir: Path, filename: str) -> None:
    (run_dir / filename).write_text("{}")
    result = _upload(runner, run_dir, "--dry-run")
    if filename.endswith(cli.ALLOWED_SUFFIXES):
        assert result.exit_code == 1
        assert filename in result.stderr
    else:  # .pem is not on the allowlist: never uploaded
        assert result.exit_code == 0
        assert f"skipped     {filename}" in result.stdout


@pytest.mark.parametrize(
    "filename", ["2026-10-21T05-29-10+00-00_mfa-rumor_e7j7eSUEtnsH6TaKeYcXLvC.eval", "monkey.eval"]
)
def test_eval_logs_whose_name_spells_key_are_uploaded(run_dir: Path, filename: str) -> None:
    (run_dir / filename).write_bytes(b"not a zip")
    assert filename in {f.path for f in cli.collect_files(run_dir).files}


def test_a_file_name_holding_a_secret_is_refused_naming_only_the_pattern(run_dir: Path) -> None:
    name = "sk-ant-api03-" + "a" * 40 + ".md"
    (run_dir / "notes").mkdir()
    (run_dir / "notes" / name).write_text("# harmless")
    with pytest.raises(cli.CliError, match=r"a file's name matches secret pattern sk-ant-") as err:
        cli.collect_files(run_dir)
    assert name not in str(err.value) and "a" * 40 not in str(err.value)


@pytest.mark.parametrize("name", [".env.{key}.json", "{key}.pem", "{key}.txt", "api_key.{key}.html"])
def test_no_message_shows_a_name_that_holds_a_secret(runner: CliRunner, run_dir: Path, name: str) -> None:
    """A name that holds a secret is never written out: not by the refusal of a secret-looking name, and not
    by the dry run's list of the files it skips, which names it by a fixed label."""
    key = "ghp_" + "a" * 36
    (run_dir / name.format(key=key)).write_text("{}")
    result = _upload(runner, run_dir, "--dry-run")
    assert key not in result.output and "a" * 36 not in result.output
    if name.endswith(cli.ALLOWED_SUFFIXES):
        assert result.exit_code == 1 and "a file's name matches secret pattern ghp_" in result.stderr
    else:
        assert result.exit_code == 0 and f"skipped     {cli.SECRET_NAME}" in result.stdout


def test_ordinary_names_pass_the_name_scan(run_dir: Path) -> None:
    (run_dir / "figures").mkdir()
    (run_dir / "figures" / "plot.md").write_text("# plot")
    assert "figures/plot.md" in {f.path for f in cli.collect_files(run_dir).files}


def test_key_named_json_is_allowed(run_dir: Path) -> None:
    (run_dir / "keys_summary.json").write_text("{}")
    assert "keys_summary.json" in {f.path for f in cli.collect_files(run_dir).files}


def test_dotenv_is_never_uploaded(run_dir: Path) -> None:
    (run_dir / ".env").write_text("OPENAI_API_KEY=" + FAKE_KEY)
    collected = cli.collect_files(run_dir)
    assert ".env" in collected.skipped
    assert ".env" not in {f.path for f in collected.files}


def test_empty_dir_fails(runner: CliRunner, tmp_path: Path) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    result = _upload(runner, empty, "--dry-run")
    assert result.exit_code == 1
    assert "no .eval" in result.stderr


def test_missing_dir_fails(runner: CliRunner, tmp_path: Path) -> None:
    result = _upload(runner, tmp_path / "nope")
    assert result.exit_code == 1
    assert "not a directory" in result.stderr


def test_server_error_detail_is_shown(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        router.post(f"{SERVER}/api/uploads").respond(507, json={"detail": "server disk is 93% full"})
        result = _upload(runner, run_dir, "--sha", "abc1234")
    assert result.exit_code == 1
    assert "HTTP 507" in result.stderr and "93% full" in result.stderr


def test_unauthorized_hint(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        router.post(f"{SERVER}/api/uploads").respond(401, json={"detail": "not authenticated"})
        result = _upload(runner, run_dir)
    assert result.exit_code == 1
    assert "cosmos login" in result.stderr
    assert TOKEN not in result.output


def test_finish_conflict_fails(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        _mock_server(router)
        router.post(f"{SERVER}/api/uploads/abcd2345/finish").respond(
            409, json={"detail": "2 blob(s) still missing"}
        )
        result = _upload(runner, run_dir)
    assert result.exit_code == 1
    assert "still missing" in result.stderr
    assert "run abcd2345 is kept: run the same command again to resume it" in result.stderr


def test_connection_error(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        router.post(f"{SERVER}/api/uploads").mock(side_effect=httpx.ConnectError("refused"))
        result = _upload(runner, run_dir)
    assert result.exit_code == 1
    assert "cannot reach" in result.stderr
    assert "resume" not in result.stderr


@pytest.mark.parametrize(
    ("put", "said"),
    [
        (
            lambda request: httpx.Response(502, text="Bad Gateway"),
            "uploading results-mfa_rumor-l0.json failed: HTTP 502",
        ),
        (httpx.ReadTimeout("timed out"), "the upload was interrupted: ReadTimeout: timed out"),
    ],
)
def test_interrupted_upload_says_it_resumes(runner: CliRunner, run_dir: Path, put: Any, said: str) -> None:
    only = _sha(run_dir / "results-mfa_rumor-l0.json")
    with respx.mock() as router:
        router.post(f"{SERVER}/api/uploads").respond(
            201, json={"run_slug": "abcd2345", "missing": [only], "url": f"{SERVER}/runs/abcd2345"}
        )
        router.put(f"{SERVER}/api/uploads/abcd2345/blobs/{only}").mock(side_effect=put)
        result = _upload(runner, run_dir, "--sha", "abc1234")
    assert result.exit_code == 1
    assert said in result.stderr
    assert "cannot reach" not in result.stderr
    assert "run abcd2345 is kept: run the same command again to resume it" in result.stderr


def test_missing_credentials(runner: CliRunner, run_dir: Path) -> None:
    result = runner.invoke(cli.app, ["upload", str(run_dir)])
    assert result.exit_code == 1
    assert "no server URL" in result.stderr


def test_credentials_from_env(runner: CliRunner, run_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("COSMOS_URL", SERVER + "/")
    monkeypatch.setenv("COSMOS_TOKEN", TOKEN)
    with respx.mock() as router:
        _mock_server(router)
        result = runner.invoke(cli.app, ["upload", str(run_dir)])
    assert result.exit_code == 0, result.output


def test_comment_pr(runner: CliRunner, run_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GITHUB_TOKEN", "gh-test")
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setenv("GITHUB_API_URL", "https://gh.test")
    with respx.mock() as router:
        _mock_server(router)
        gh = router.post("https://gh.test/repos/o/r/issues/12/comments").respond(201, json={})
        result = _upload(runner, run_dir, "--pr", "12", "--comment-pr")
    assert result.exit_code == 0, result.output
    assert f"{SERVER}/runs/abcd2345" in json.loads(gh.calls[0].request.content)["body"]


# --- import-drive ---------------------------------------------------------------------------


def test_import_drive_ignores_git_and_requires_pr_sha(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "desktop.ini").write_text("x")
    result = runner.invoke(cli.app, ["import-drive", str(run_dir), "--sha", "abc1234"])
    assert result.exit_code == 2
    with respx.mock() as router:
        calls = _mock_server(router)
        result = runner.invoke(
            cli.app,
            [
                "import-drive",
                str(run_dir),
                "--pr",
                "5",
                "--sha",
                "abc1234",
                "--url",
                SERVER,
                "--token",
                TOKEN,
            ],
        )
    assert result.exit_code == 0, result.output
    body = calls["create"][0]
    assert body["manifest"]["pr"] == 5 and body["manifest"]["sha"] == "abc1234"
    assert body["manifest"]["uploaded_with"] == "import-drive"
    assert body["manifest"]["name"] == "drive: run"
    assert "desktop.ini" not in {f["path"] for f in body["files"]}


# --- projects -------------------------------------------------------------------------------


def _sent_project(runner: CliRunner, run_dir: Path, *extra: str) -> str | None:
    with respx.mock() as router:
        calls = _mock_server(router)
        result = runner.invoke(cli.app, ["upload", str(run_dir), *extra])
    assert result.exit_code == 0, result.output
    return calls["create"][0]["manifest"].get("project")


def test_upload_project_precedence(runner: CliRunner, run_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cli.save_config({"url": SERVER, "token": TOKEN})
    assert _sent_project(runner, run_dir) is None  # the server picks: the token's or the only one
    cli.save_config({"url": SERVER, "token": TOKEN, "project": "from-config"})
    assert _sent_project(runner, run_dir) == "from-config"
    (run_dir / "manifest.json").write_text(json.dumps({"sha": "abc1234", "project": "from-manifest"}))
    assert _sent_project(runner, run_dir) == "from-manifest"
    monkeypatch.setenv("COSMOS_PROJECT", "from-env")
    assert _sent_project(runner, run_dir) == "from-env"
    assert _sent_project(runner, run_dir, "--project", "from-option") == "from-option"


def test_import_drive_takes_a_project(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        calls = _mock_server(router)
        result = runner.invoke(
            cli.app,
            ["import-drive", str(run_dir), "--pr", "3", "--sha", "abc1234", "--project", "lab"]
            + ["--url", SERVER, "--token", TOKEN],
        )
    assert result.exit_code == 0, result.output
    assert calls["create"][0]["manifest"]["project"] == "lab"


def test_ambiguous_project_error_is_shown(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock() as router:
        router.post(f"{SERVER}/api/uploads").respond(
            422, json={"detail": "say which project: --project (you can upload to a, b)"}
        )
        result = _upload(runner, run_dir)
    assert result.exit_code == 1
    assert "say which project: --project" in result.output


def test_login_saves_a_default_project(runner: CliRunner) -> None:
    me = {"login": "ada", "projects": [{"slug": "lab", "name": "Lab", "role": "uploader"}]}
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(200, json=me)
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN, "--project", "lab"])
    assert result.exit_code == 0, result.output
    assert "(project lab)" in result.stdout
    assert json.loads(cli.config_path().read_text()) == {"url": SERVER, "token": TOKEN, "project": "lab"}


def test_login_refuses_a_project_the_token_cannot_open(runner: CliRunner) -> None:
    me = {"login": "ada", "projects": [{"slug": "lab", "name": "Lab", "role": "uploader"}]}
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(200, json=me)
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN, "--project", "other"])
    assert result.exit_code == 1
    assert "cannot open project other" in result.output
    assert not cli.config_path().exists()


# --- login ----------------------------------------------------------------------------------


def test_login_writes_private_config(runner: CliRunner) -> None:
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(200, json={"login": "ada", "role": "admin"})
        result = runner.invoke(cli.app, ["login", "--url", SERVER + "/"], input=TOKEN + "\n")
    assert result.exit_code == 0, result.output
    assert "as ada" in result.stdout
    assert TOKEN not in result.output
    path = cli.config_path()
    assert json.loads(path.read_text()) == {"url": SERVER, "token": TOKEN}
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_login_accepts_upload_only_token(runner: CliRunner) -> None:
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(403, json={"detail": "upload-only token"})
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN])
    assert result.exit_code == 0, result.output
    assert "upload-only" in result.stdout


def test_login_rejected_token_not_saved(runner: CliRunner) -> None:
    with respx.mock() as router:
        router.get(f"{SERVER}/api/me").respond(401, json={"detail": "bad token"})
        result = runner.invoke(cli.app, ["login", "--url", SERVER, "--token", TOKEN])
    assert result.exit_code == 1
    assert not cli.config_path().exists()


def test_saved_config_is_used_by_upload(runner: CliRunner, run_dir: Path) -> None:
    cli.save_config({"url": SERVER, "token": TOKEN})
    with respx.mock() as router:
        _mock_server(router)
        result = runner.invoke(cli.app, ["upload", str(run_dir)])
        assert router.calls[0].request.headers["Authorization"] == f"Bearer {TOKEN}"
    assert result.exit_code == 0, result.output


# --- images and Markdown (spec 16 §4.1) -----------------------------------------------------


def _healthz(router: respx.MockRouter, uploads: tuple[str, ...] | None = filetypes.UPLOAD_SUFFIXES) -> None:
    body: dict[str, Any] = {"ok": True, "version": "1.0.0", "min_cli": "0.1.0"}
    if uploads is not None:
        body["uploads"] = list(uploads)
    router.get(f"{SERVER}/healthz").mock(return_value=httpx.Response(200, json=body))


def _sent_paths(calls: dict[str, list]) -> set[str]:
    return {f["path"] for f in calls["create"][0]["files"]}


def test_images_and_markdown_are_collected(run_dir: Path) -> None:
    (run_dir / "figures").mkdir()
    (run_dir / "figures" / "a.png").write_bytes(images.png())
    (run_dir / "figures" / "b.JPG").write_bytes(images.jpeg())
    (run_dir / "c.jpeg").write_bytes(images.jpeg())
    (run_dir / "d.webp").write_bytes(images.webp_lossless())
    (run_dir / "writeup.md").write_text("# Write-up\n")
    (run_dir / "e.gif").write_bytes(b"GIF89a")
    (run_dir / "f.svg").write_text("<svg/>")
    collected = cli.collect_files(run_dir)
    paths = {f.path for f in collected.files}
    assert {"figures/a.png", "figures/b.JPG", "c.jpeg", "d.webp", "writeup.md"} <= paths
    assert {"e.gif", "f.svg"} <= set(collected.skipped)
    assert collected.left_out == []


def test_an_invalid_image_is_left_out_and_the_rest_uploads(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "good.png").write_bytes(images.png())
    (run_dir / "bad.png").write_bytes(images.png(trailing=b"PK\x05\x06"))
    (run_dir / "photo.png").write_bytes(images.jpeg())
    with respx.mock(assert_all_called=True) as router:
        _healthz(router)
        calls = _mock_server(router)
        result = _upload(runner, run_dir)
    assert result.exit_code == 0, result.output
    assert "bad.png: not a valid PNG: data after IEND; left out" in result.stderr
    assert "photo.png: not a valid JPEG: suffix says .png; left out" in result.stderr
    assert "1 images: their pixels are not scanned for secrets" in result.stderr
    paths = _sent_paths(calls)
    assert "good.png" in paths and "bad.png" not in paths and "photo.png" not in paths
    assert "results-mfa_rumor-l0.json" in paths


def test_files_over_their_size_limit_are_left_out(run_dir: Path) -> None:
    (run_dir / "big.png").write_bytes(images.png(trailing=b"\x00" * filetypes.MAX_IMAGE_BYTES))
    (run_dir / "big.md").write_text("x" * (filetypes.MAX_MARKDOWN_BYTES + 1))
    (run_dir / "fits.md").write_text("x" * filetypes.MAX_MARKDOWN_BYTES)
    collected = cli.collect_files(run_dir)
    assert collected.left_out == [
        "big.md: a Markdown file over 1 MB; left out",
        "big.png: an image over 10 MB; left out",
    ]
    assert "fits.md" in {f.path for f in collected.files}


def test_images_past_400_and_markdown_past_50_are_left_out(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "figures").mkdir()
    for i in range(401):
        (run_dir / "figures" / f"{i:03}.png").write_bytes(images.png(1 + i % 7, 1 + i // 7))
    (run_dir / "notes").mkdir()
    for i in range(52):
        (run_dir / "notes" / f"{i:02}.md").write_text(f"note {i}")
    collected = cli.collect_files(run_dir)
    paths = {f.path for f in collected.files}
    assert "figures/399.png" in paths and "figures/400.png" not in paths
    assert "notes/49.md" in paths and "notes/50.md" not in paths and "notes/51.md" not in paths
    assert collected.left_out == [
        "left out 1 images past 400 per run",
        "left out 2 Markdown files past 50 per run",
    ]
    result = _upload(runner, run_dir, "--dry-run")
    assert result.exit_code == 0, result.output
    assert "left out 1 images past 400 per run" in result.stderr
    assert "400 images: their pixels are not scanned for secrets" in result.stderr


def test_a_secret_in_an_image_still_fails_the_upload(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "a.png").write_bytes(images.png(extra=(images.ztxt(b"Comment", FAKE_KEY.encode()),)))
    with respx.mock(assert_all_called=False) as router:
        _healthz(router)
        _mock_server(router)
        result = _upload(runner, run_dir)
        assert not router.calls
    assert result.exit_code == 1
    assert "a.png: contains something matching secret pattern sk-ant-" in result.stderr
    assert FAKE_KEY not in result.output


def test_a_secret_in_an_invalid_image_fails_too(run_dir: Path) -> None:
    (run_dir / "a.png").write_bytes(b"not a png " + FAKE_KEY.encode())
    with pytest.raises(cli.CliError, match="a.png: contains something matching secret pattern sk-ant-"):
        cli.collect_files(run_dir)


def test_an_older_server_gets_no_images(runner: CliRunner, run_dir: Path) -> None:
    (run_dir / "a.png").write_bytes(images.png())
    (run_dir / "writeup.md").write_text("# Notes\n")
    with respx.mock(assert_all_called=True) as router:
        _healthz(router, uploads=None)
        calls = _mock_server(router)
        result = _upload(runner, run_dir)
    assert result.exit_code == 0, result.output
    assert (
        "skipped 2 files this server does not take (.md, .png); a newer cosmos server shows them"
        in result.stderr
    )
    assert "pixels" not in result.stderr
    assert not {"a.png", "writeup.md"} & _sent_paths(calls)


def test_healthz_is_read_only_for_new_kinds(runner: CliRunner, run_dir: Path) -> None:
    with respx.mock(assert_all_called=True) as router:
        calls = _mock_server(router)
        result = _upload(runner, run_dir)
    assert result.exit_code == 0, result.output
    assert all(call.request.url.path != "/healthz" for call in router.calls)
    assert calls["finish"] == [True]
    assert "pixels" not in result.stderr


def test_dry_run_marks_images(runner: CliRunner, run_dir: Path) -> None:
    data = images.png()
    (run_dir / "a.png").write_bytes(data)
    (run_dir / "b.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    with respx.mock(assert_all_mocked=True) as router:
        result = _upload(runner, run_dir, "--dry-run")
        assert not router.calls
    assert result.exit_code == 0, result.output
    sha = hashlib.sha256(data).hexdigest()[:12]
    assert f"  {sha}  {len(data):>10}  image  a.png" in result.stdout
    assert "b.png: not a valid PNG: truncated; left out" in result.stderr
    assert "1 images: their pixels are not scanned for secrets" in result.stderr


# --- boundaries -----------------------------------------------------------------------------


def test_client_does_not_import_server_modules() -> None:
    code = (
        "import sys, cosmos.cli\n"
        "bad = [m for m in sys.modules if m.split('.')[:2] in (['cosmos','api'],['cosmos','db'],"
        "['cosmos','models'],['cosmos','worker'],['cosmos','auth']) or m in ('sqlalchemy','fastapi')]\n"
        "assert not bad, bad\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


def test_help_lists_all_commands(runner: CliRunner) -> None:
    result = runner.invoke(cli.app, ["--help"])
    assert result.exit_code == 0
    for command in (
        "upload",
        "import-drive",
        "login",
        "serve",
        "worker",
        "migrate",
        "reindex",
        "create-admin",
        "create-project",
        "compact",
        "backup",
    ):
        assert command in result.stdout


# --- against the real app (needs the throwaway Postgres from conftest) -----------------------


def test_upload_against_real_server(
    runner: CliRunner,
    run_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    make_app,
    make_user,
    make_token,
    settings,
) -> None:
    from fastapi.testclient import TestClient

    token = make_token(make_user("uli", role="uploader"), scope="upload")
    client = TestClient(
        make_app(settings.model_copy(update={"allowed_hosts": "cosmos.test"})), base_url=SERVER
    )
    client.headers["Authorization"] = f"Bearer {token}"
    monkeypatch.setattr(cli, "_client", lambda url, tok: client)

    result = _upload(runner, run_dir, "--pr", "3", "--sha", "abc1234")
    assert result.exit_code == 0, result.output
    slug = result.stdout.strip().rsplit("/", 1)[-1]

    again = _upload(runner, run_dir, "--pr", "3", "--sha", "abc1234")
    assert again.exit_code == 0, again.output
    assert "0 of 4 blob(s)" in again.stderr
    assert again.stdout.strip().rsplit("/", 1)[-1] != slug
