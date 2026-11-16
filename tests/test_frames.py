"""Frame tokens (docs/specs/16-reports.md, 4.2): `cosmos.reports.frames`, without a database."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from cosmos.logs import redact
from cosmos.reports import frames
from cosmos.scan import scan_text

SECRET = "frame-test-secret"
NOW = datetime(2026, 11, 12, 9, 30, tzinfo=UTC)


def mint(**fields) -> str:
    return frames.mint(SECRET, **{"run_id": 7, "project_id": 3, "now": NOW, **fields})[0]


def test_round_trip_carries_the_user():
    token, minted = frames.mint(SECRET, run_id=7, project_id=3, user_id=42, now=NOW)
    assert token.startswith("cosf_") and frames.TOKEN_PATTERN.fullmatch(token)
    read = frames.read(SECRET, token)
    assert read == minted
    assert (read.run_id, read.project_id, read.user_id, read.link_id) == (7, 3, 42, None)
    assert read.expires_at == NOW + timedelta(hours=8)


def test_link_token_carries_the_link_and_no_user():
    read = frames.read(SECRET, mint(link_id=5))
    assert read is not None and (read.user_id, read.link_id) == (None, 5)


def test_expiry():
    read = frames.read(SECRET, mint(user_id=1))
    assert read is not None
    assert not read.expired(NOW + timedelta(hours=8) - timedelta(seconds=1))
    assert read.expired(NOW + timedelta(hours=8))


def test_share_link_expiry_caps_the_token():
    soon = NOW + timedelta(minutes=20)
    read = frames.read(SECRET, mint(link_id=5, link_expires=soon))
    assert read is not None and read.expires_at == soon
    later = frames.read(SECRET, mint(link_id=5, link_expires=NOW + timedelta(days=3)))
    assert later is not None and later.expires_at == NOW + timedelta(hours=8)


def test_tampered_tokens_are_refused():
    token = mint(user_id=42)
    payload, mac = token.removeprefix("cosf_").split(".")
    other = mint(user_id=43).removeprefix("cosf_").split(".")[0]
    flipped = mac[:-1] + ("A" if mac[-1] != "A" else "B")
    for bad in (
        f"cosf_{other}.{mac}",  # another payload under this MAC
        f"cosf_{payload}.{flipped}",
        f"cosf_{payload}.{mac[:-1]}",
        token + "x",
        token.replace("cosf_", "cos_"),
        "",
    ):
        assert frames.read(SECRET, bad) is None, bad
    assert frames.read("another-secret", token) is None


@pytest.mark.parametrize("user_id", [1, 2**31 - 1])
def test_token_is_a_scanned_secret_and_redacted_in_logs(user_id: int):
    token = mint(user_id=user_id)
    assert scan_text(f"see {token} here") == "cosf_"
    line = f'"GET /api/frames/{token}/figures/a.png HTTP/1.1" 200'
    redacted = redact(line)
    assert token.removeprefix("cosf_") not in redacted
    assert redacted == '"GET /api/frames/cosf_…/figures/a.png HTTP/1.1" 200'
