"""`deploy/backup.sh` with a local pg_dump: the password reaches pg_dump only in PGPASSWORD, decoded, whatever
characters it holds. pg_dump and pg_restore are fakes on PATH that record what they were given."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "deploy" / "backup.sh"

FAKE_PG_DUMP = """#!/usr/bin/env bash
python3 - "$@" <<'EOF'
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "w") as f:
    json.dump({"argv": args, "password": os.environ.get("PGPASSWORD")}, f)
out = next(a.split("=", 1)[1] for a in args if a.startswith("--file="))
open(out, "w").write("dump")
EOF
"""

pytestmark = pytest.mark.skipif(
    shutil.which("bash") is None or shutil.which("flock") is None, reason="needs bash and flock"
)


def run_backup(tmp_path: Path, url: str) -> tuple[subprocess.CompletedProcess[str], dict]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    (bin_dir / "pg_dump").write_text(FAKE_PG_DUMP)
    (bin_dir / "pg_restore").write_text("#!/usr/bin/env bash\nexit 0\n")
    for tool in ("pg_dump", "pg_restore"):
        (bin_dir / tool).chmod(0o755)
    log = tmp_path / "pg_dump.json"
    env = {
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "BACKUP_DATABASE_URL": url,
        "BACKUP_DIR": str(tmp_path / "backups"),
        "BACKUP_SKIP_BLOBS": "true",
        "FAKE_LOG": str(log),
    }
    ran = subprocess.run(
        ["bash", str(SCRIPT)], check=False, env=env, capture_output=True, text=True, timeout=60
    )
    return ran, json.loads(log.read_text()) if log.exists() else {}


@pytest.mark.parametrize(
    ("raw", "password"),
    [
        ("plain", "plain"),
        ("back\\slash\\c\\n", "back\\slash\\c\\n"),  # printf '%b' used to read these as escapes
        ("sl/ash", "sl/ash"),
        ("at@sign", "at@sign"),
        ("p%40ss%2Fword", "p@ss/word"),
        ("with space", "with space"),
        ("100%off", "100%off"),  # a raw % not followed by two hex digits stays
        ("%5Cx41", "\\x41"),
        ("caf%C3%A9", "café"),
    ],
)
def test_the_password_goes_only_to_pgpassword(tmp_path: Path, raw: str, password: str):
    ran, seen = run_backup(tmp_path, f"postgresql+psycopg://cosmos:{raw}@db.example:5432/cosmos")
    assert ran.returncode == 0, ran.stderr + ran.stdout
    assert seen["password"] == password
    assert seen["argv"][-1] == "postgresql://cosmos@db.example:5432/cosmos"
    assert raw not in " ".join(seen["argv"]) and password not in " ".join(seen["argv"])
    assert list((tmp_path / "backups").glob("cosmos-*.dump"))


def test_a_url_without_a_password_is_passed_as_it_is(tmp_path: Path):
    ran, seen = run_backup(tmp_path, "postgresql://cosmos@db.example/cosmos?sslmode=require")
    assert ran.returncode == 0, ran.stderr + ran.stdout
    assert seen["password"] is None
    assert seen["argv"][-1] == "postgresql://cosmos@db.example/cosmos?sslmode=require"
