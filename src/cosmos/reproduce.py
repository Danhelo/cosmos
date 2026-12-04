"""How to run a run, or one of its samples, again: the commands behind the "Reproduce" button
(docs/specs/08-researcher-ux.md, 8.5).

`command(run, sample)` is pure: it builds shell lines from what cosmos stored about the run (its upload
manifest, layout, scenarios and conditions) and the eval specs of its Inspect logs, which the caller reads.

- An ma-auto-evals run (its manifest has `argv`): `git checkout <sha>`, then the ma-auto-evals runner
  (`uv run python -m experiments.run`) with the recorded `argv`; for one sample narrowed to its scenario and
  condition with `--epochs 1`. A run uploaded without that manifest whose logs come from the ma-auto-evals
  repository gets the same runner command, built from the run's scenarios and conditions.
- Any other Inspect run: `git checkout <revision.commit>` when the log has one, then `inspect eval` with the
  task (file and name), model, model roles, task arguments, solver and solver arguments and the eval's
  limits from the log's eval spec; for one sample `--sample-id <id> --epochs 1`.

Model arguments, base URLs and environment variables are never included (they can hold secrets), nor is a
task or solver argument whose name, or the name of a key inside it, says it is a secret, or that holds a
secret-looking parameter (`?api_key=`, `password=`) or bearer token; URLs lose any user and password, and a line
that matches a secret pattern is left out.
"""

from __future__ import annotations

import json
import re
import shlex
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from cosmos.scan import scan_text

RUNNER = ("uv", "run", "python", "-m", "experiments.run")
"""The Rover runner; `argv` in its manifest is what followed these words."""
RUNNER_REPO = "ma-auto-evals"  # Rover's GitHub repository keeps its old name; the logs name it
NARROWED = ("--scenario", "--conditions", "--condition", "--epochs")
"""Runner flags a sample's command sets itself."""
DROPPED = ("--out", "--results-name", "--no-manifest")
"""Runner flags left out: a run folder path (redacted in the manifest, and a new run should not overwrite
the old one) and the runner's own flags for its subprocesses."""
VALUE_FLAGS = frozenset(
    {"--scenario", "--conditions", "--condition", "--epochs", "--out", "--pr", "--results-name"}
)
"""Runner flags followed by a value (when it is not given as `--flag=value`)."""
LIMITS = (
    ("message_limit", "--message-limit"),
    ("token_limit", "--token-limit"),
    ("time_limit", "--time-limit"),
    ("working_limit", "--working-limit"),
)
"""Limits of the eval (`eval.config`) that `inspect eval` takes as flags: a sample stopped by one is only
reproduced with it."""
SECRET_NAME = re.compile(
    r"key|token|secret|passw|passphrase|pwd|credential|auth|bearer|cookie|jwt|dsn|signature|model_args"
    r"|(?:^|[_-])pass(?:$|[_-])",
    re.IGNORECASE,
)
"""A task or solver argument, or a key inside one, whose name says it may hold a secret."""
PARAM = re.compile(r"(?:^|[?&;,\s])([A-Za-z_][\w.-]*)\s*=")
"""A `name=` parameter inside a string: of a URL's query (`?api_key=`) or of a DSN (`password=`)."""
BEARER = re.compile(r"\bbearer\s+\S", re.IGNORECASE)
USERINFO = re.compile(r"(\b[A-Za-z][A-Za-z0-9+.-]*://)[^/?#\s\"']*@")
"""The user and password of a URL (`https://alice:pw@host`): up to the last `@` before the host's end."""
MAX_EVALS = 20
"""At most this many `inspect eval` lines for a run; the rest are counted in a note."""
SPEC_KEYS = (
    "task",
    "task_file",
    "task_registry_name",
    "task_args",
    "task_args_passed",
    "solver",
    "solver_args",
    "solver_args_passed",
    "model",
)
"""What `command` reads of an eval spec, besides the models of its roles, its revision and its config."""
NO_ARGV_NOTE = (
    "The run was uploaded without the manifest experiments.run writes, so its exact command line is unknown: "
    "this is the Rover runner for the run's scenarios and conditions."
)
KEY_NOTE = (
    "Set your model API keys yourself: cosmos never shows model arguments or environment variables, "
    "which can hold secrets."
)


@dataclass(frozen=True)
class RunInfo:
    """What `command` needs of a run: its upload manifest and layout, the scenarios and conditions of its
    samples and their highest epoch, and the eval specs of its logs (for a run-wide command; path order;
    only when `reads_logs`), with the number of logs that could not be read this time."""

    manifest: dict[str, Any] | None
    layout: str = "mae"
    scenarios: list[str] = field(default_factory=list)
    conditions: list[str] = field(default_factory=list)
    epochs: int = 1
    evals: list[dict[str, Any] | None] = field(default_factory=list)
    unread: int = 0
    """Logs left out of `evals` for now: the store failed, or reading took too long."""


@dataclass(frozen=True)
class SampleInfo:
    """One sample: where it sits in the run and its log's eval spec (None when the log could not be read)."""

    scenario: str
    condition: str
    epoch: int
    sample_id: str
    eval: dict[str, Any] | None = None


def eval_essentials(spec: dict[str, Any] | None) -> dict[str, Any] | None:
    """The part of a log's eval spec `command` reads: never model arguments, base URLs or metadata."""
    if not isinstance(spec, dict):
        return None
    out = {key: spec[key] for key in SPEC_KEYS if key in spec}
    roles = spec.get("model_roles")
    if isinstance(roles, dict):
        out["model_roles"] = {role: _role_models(config) for role, config in roles.items()}
    revision = _revision(spec)
    out["revision"] = {key: revision[key] for key in ("commit", "origin", "dirty") if key in revision}
    config = spec.get("config") if isinstance(spec.get("config"), dict) else {}
    out["config"] = {key: config[key] for key in (*(k for k, _ in LIMITS), "epochs") if key in config}
    return out


def reads_logs(manifest: dict[str, Any] | None) -> bool:
    """Whether `command` reads the eval specs of the run's logs: not when the manifest's `argv` decides it."""
    return _argv(manifest) is None


def command(run: RunInfo, sample: SampleInfo | None = None) -> dict[str, list[str]]:
    """`{lines, notes}`: shell lines to run in order, and what to know before running them."""
    argv = _argv(run.manifest)
    specs = [sample.eval] if sample is not None else run.evals
    if argv is not None:
        lines, notes = _runner(run, sample, argv)
    elif run.layout == "mae" and any(_runner_repo(spec) for spec in specs if spec):
        lines, notes = _runner_from_logs(run, sample, [spec for spec in specs if spec])
    else:
        lines, notes = _inspect(run, sample)
    if sample is None and argv is None and run.unread:
        notes.append(
            f"{run.unread} of the run's logs could not be read just now, so their evals are left out: open "
            "Reproduce again for them."
        )
    return _without_secrets(lines, [*notes, KEY_NOTE])


# --- ma-auto-evals ---------------------------------------------------------------------------


def _argv(manifest: dict[str, Any] | None) -> list[str] | None:
    argv = (manifest or {}).get("argv")
    if isinstance(argv, list) and all(isinstance(arg, str) for arg in argv):
        return argv
    return None


def _strip(argv: list[str], flags: Iterable[str]) -> list[str]:
    """`argv` without `flags` and their values (`--flag value` and `--flag=value` alike)."""
    drop = set(flags)
    out: list[str] = []
    skip = False
    for arg in argv:
        if skip:
            skip = False
            continue
        name, eq, _ = arg.partition("=")
        if name in drop:
            skip = not eq and name in VALUE_FLAGS
            continue
        out.append(arg)
    return out


def _runner(run: RunInfo, sample: SampleInfo | None, argv: list[str]) -> tuple[list[str], list[str]]:
    manifest = run.manifest or {}
    lines: list[str] = []
    notes: list[str] = []
    sha = manifest.get("sha")
    if isinstance(sha, str) and sha.strip():
        lines.append(shlex.join(["git", "checkout", sha.strip()]))
        if manifest.get("dirty") is True:
            notes.append(
                "The run was made from a working tree with uncommitted changes, so the commit alone may not "
                "reproduce it."
            )
    else:
        notes.append("The manifest names no commit: run this in the checkout the run was made from.")
    args = _strip(argv, DROPPED)
    if sample is not None:
        conditions = (
            "--condition" if any(a.partition("=")[0] == "--condition" for a in argv) else "--conditions"
        )
        args = [*_strip(args, NARROWED), "--scenario", sample.scenario, conditions, sample.condition]
        args += ["--epochs", "1"]
        notes.append(_epoch_note(sample))
    lines.append(shlex.join([*RUNNER, *args]))
    notes.append(_cost_note("--mock" in args))
    if any(a.partition("=")[0] == "--out" for a in argv):
        notes.append("--out is left out: the runner writes a new run folder under logs/live/.")
    return lines, notes


def _runner_from_logs(
    run: RunInfo, sample: SampleInfo | None, specs: list[dict[str, Any]]
) -> tuple[list[str], list[str]]:
    """ma-auto-evals' runner for a run uploaded without its manifest (the logs name the repository)."""
    lines = _checkouts(specs)
    mock = all(_models(spec) and all(m.startswith("mockllm/") for m in _models(spec)) for spec in specs)
    flags = ["--mock"] if mock else []
    if sample is not None:
        commands = [["--scenario", sample.scenario, "--conditions", sample.condition, "--epochs", "1"]]
    else:
        conditions = ",".join(run.conditions)
        commands = [
            ["--scenario", scenario, "--conditions", conditions, "--epochs", str(max(run.epochs, 1))]
            for scenario in run.scenarios
        ]
    notes = [NO_ARGV_NOTE]
    if not lines:
        notes.append("The logs name no single git commit: run this in the checkout the run was made from.")
    lines += [shlex.join([*RUNNER, *args, *flags]) for args in commands]
    if sample is not None:
        notes.append(_epoch_note(sample))
    notes.append(_cost_note(mock))
    return lines, notes


def _cost_note(mock: bool) -> str:
    if mock:
        return "--mock runs offline with scripted mockllm models: no key, no network, no cost."
    return "This is a live run: it calls real models and costs money."


def _epoch_note(sample: SampleInfo) -> str:
    if sample.epoch > 1:
        return (
            f"Runs one epoch of this cell (this sample was epoch {sample.epoch}); models sample anew, so the "
            "transcript can differ."
        )
    return "Runs one epoch of this cell; models sample anew, so the transcript can differ."


def _runner_repo(spec: dict[str, Any]) -> bool:
    origin = _revision(spec).get("origin")
    return (
        isinstance(origin, str) and origin.rstrip("/").removesuffix(".git").rsplit("/", 1)[-1] == RUNNER_REPO
    )


# --- generic Inspect -------------------------------------------------------------------------


def _inspect(run: RunInfo, sample: SampleInfo | None) -> tuple[list[str], list[str]]:
    if sample is not None:
        if not sample.eval:
            return [], ["The eval spec of this sample's log could not be read, so there is no command."]
        lines, notes = _eval_lines([sample.eval], sample)
        return lines, [*notes, _epoch_note(sample)]
    specs = [spec for spec in run.evals if spec]
    if not specs:
        return [], ["The eval specs of this run's logs could not be read, so there is no command."]
    return _eval_lines(specs, None)


def _eval_lines(specs: list[dict[str, Any]], sample: SampleInfo | None) -> tuple[list[str], list[str]]:
    """`git checkout` and `inspect eval` lines for each distinct eval, grouped by commit."""
    notes: list[str] = []
    seen: dict[str, str | None] = {}
    for spec in specs:
        line = shlex.join(_inspect_eval(spec, sample, notes))
        seen.setdefault(line, _commit(spec))
    lines: list[str] = []
    current: str | None = None
    shown = list(seen.items())[:MAX_EVALS]
    for line, commit in shown:
        if commit is not None and commit != current:
            lines.append(shlex.join(["git", "checkout", commit]))
            current = commit
        lines.append(line)
    if len(seen) > MAX_EVALS:
        notes.append(f"…and {len(seen) - MAX_EVALS} more evals, left out here.")
    if not any(_commit(spec) for spec in specs):
        notes.append("The logs name no git commit: run this in the checkout the run was made from.")
    if any(_revision(spec).get("dirty") is True for spec in specs):
        notes.append(
            "The logs were written from a working tree with uncommitted changes, so the commit alone may not "
            "reproduce them."
        )
    origins = sorted({origin for spec in specs if (origin := _origin(spec))})
    if origins:
        notes.append(f"In a clone of {', '.join(origins)}.")
    return lines, list(dict.fromkeys(notes))


def _inspect_eval(spec: dict[str, Any], sample: SampleInfo | None, notes: list[str]) -> list[str]:
    task = _str(spec.get("task_registry_name")) or _str(spec.get("task")) or "task"
    task_file = _str(spec.get("task_file"))
    words = ["inspect", "eval", f"{task_file}@{task}" if task_file else task]
    if not task_file and "/" not in task:
        notes.append(
            f"The log names no task file: `inspect eval {task}` finds the task only if it is registered under "
            "that name; it may have been built in code."
        )
    if model := _str(spec.get("model")):
        words += ["--model", model]
    roles = spec.get("model_roles")
    for role, models in roles.items() if isinstance(roles, dict) else ():
        for model in _role_models(models):
            words += ["--model-role", f"{role}={model}"]
    words += _args("-T", _passed(spec, "task_args"), "task", notes)
    if solver := _str(spec.get("solver")):
        words += ["--solver", solver]
        words += _args("-S", _passed(spec, "solver_args"), "solver", notes)
    config = spec.get("config") if isinstance(spec.get("config"), dict) else {}
    for key, flag in LIMITS:
        value = config.get(key)
        if isinstance(value, int | float) and not isinstance(value, bool):
            words += [flag, _number(value)]
    if sample is not None:
        words += ["--sample-id", sample.sample_id, "--epochs", "1"]
    elif isinstance(config.get("epochs"), int) and config["epochs"] > 1:
        words += ["--epochs", str(config["epochs"])]
    return words


def _args(flag: str, values: dict[str, Any], what: str, notes: list[str]) -> list[str]:
    words: list[str] = []
    for key, value in values.items():
        if reason := _secret(key, value):
            notes.append(f"The {what} argument {key} is left out: {reason}.")
            continue
        text = value if isinstance(value, str) else json.dumps(value, default=str)
        bare = USERINFO.sub(r"\1", text)
        if bare != text:
            notes.append(f"The user and password in the URLs of the {what} argument {key} are left out.")
        words += [flag, f"{key}={bare}"]
    return words


def _secret(name: str, value: Any) -> str | None:
    """Why an argument may hold a secret (its name, a key inside its value, a parameter or a bearer token in
    one of its strings), or None."""
    if SECRET_NAME.search(name):
        return "its name says it may hold a secret"
    for kind, text in _inside(value):
        if kind == "key" and SECRET_NAME.search(text):
            return f"the name of a key inside it ({text[:40]}) says it may hold a secret"
        if kind == "text" and (
            BEARER.search(text)
            or any(SECRET_NAME.search(p) or p.lower() == "sig" for p in PARAM.findall(text))
        ):
            return "it holds what looks like a password, token or key"
    return None


def _inside(value: Any) -> Iterator[tuple[str, str]]:
    """`("key", name)` for each key of a dict and `("text", string)` for each string inside `value`, at any
    depth (without recursion: a log's JSON can nest deeper than the stack)."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str):
            yield "text", item
        elif isinstance(item, dict):
            for key, inner in item.items():
                yield "key", str(key)
                stack.append(inner)
        elif isinstance(item, list | tuple):
            stack.extend(item)


def _passed(spec: dict[str, Any], key: str) -> dict[str, Any]:
    """The arguments as passed (`<key>_passed`, Inspect 0.3.50+), else as recorded with their defaults."""
    passed = spec.get(f"{key}_passed")
    values = passed if isinstance(passed, dict) else spec.get(key)
    return values if isinstance(values, dict) else {}


def _role_models(config: Any) -> list[str]:
    """The model of a role (or of each config of a role bound to several), never its args or base URL."""
    configs = config if isinstance(config, list) else [config]
    models = [c.get("model") if isinstance(c, dict) else c for c in configs]
    return [m for m in models if isinstance(m, str) and m]


def _models(spec: dict[str, Any]) -> list[str]:
    models = [_str(spec.get("model"))]
    roles = spec.get("model_roles")
    for config in roles.values() if isinstance(roles, dict) else ():
        models += _role_models(config)
    return [m for m in models if m and m != "none/none"]


def _revision(spec: dict[str, Any] | None) -> dict[str, Any]:
    revision = (spec or {}).get("revision")
    return revision if isinstance(revision, dict) else {}


def _commit(spec: dict[str, Any]) -> str | None:
    commit = _str(_revision(spec).get("commit"))
    return commit if commit and re.fullmatch(r"[0-9a-fA-F]{4,40}", commit) else None


def _checkouts(specs: list[dict[str, Any]]) -> list[str]:
    commits = list(dict.fromkeys(c for spec in specs if (c := _commit(spec))))
    return [shlex.join(["git", "checkout", commits[0]])] if len(commits) == 1 else []


def _origin(spec: dict[str, Any]) -> str | None:
    """The repository the log was written in, without any user or token in the URL."""
    origin = _str(_revision(spec).get("origin"))
    if not origin:
        return None
    parts = urlsplit(origin)
    if parts.scheme and parts.hostname:
        return urlunsplit((parts.scheme, parts.hostname, parts.path, "", ""))
    return origin.rsplit("@", 1)[-1] if "@" in origin else origin


def _str(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _number(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else str(value)


def _without_secrets(lines: list[str], notes: list[str]) -> dict[str, list[str]]:
    """Leave out every line (and note) that matches a secret pattern; the note says so without naming the
    pattern, which would match itself."""
    kept = [line for line in lines if scan_text(line) is None]
    if len(kept) < len(lines):
        notes.append(
            f"{len(lines) - len(kept)} line(s) left out: they contain something that looks like a secret."
        )
    return {"lines": kept, "notes": [note for note in notes if note and scan_text(note) is None]}
